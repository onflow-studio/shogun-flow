// The chats with an agent on the board, one class for both: HR on the Team page and the product
// manager on the Plan page. Each is a session of the project's agent on the repository that only
// reads (no tool that writes), started by the owner's first message, its lines kept in
// `hr_messages` under its own name, its state in the setting `<project>:<chat>`.
//
// HR changes the team: it reads the repository, asks in the chat when it needs to, and makes the
// change through `shogun-hr`, a command that reaches the daemon: role files in `.shogun/roles/` and
// settings through the same checks as the board's. The guard lets it run no command but `shogun-hr`.
//
// The product manager runs no command at all: its prompt carries the goal, the open issues and the
// open suggestions, and a turn that ends with `PROPOSE …` lines makes suggestions the owner accepts
// or rejects beside the chat (`proposals.ts`). Questions in either chat are the one exception to the
// inbox: they belong to the conversation the owner is having.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { firstLine } from "./outcome.ts";
import { withoutProposals } from "./proposals.ts";
import { makeRunDir, writeLaunch, writePrivate } from "./rundir.ts";
import { fillPrompt, parseRole, placeOf, SINGLE_PLACES, type Place, type Role } from "./roles.ts";
import { claudeLaunchModel } from "./tiers.ts";
import type { Agent, AgentSignal, ChatKind, HrMessage, Sessions } from "./types.ts";

/** Where a chat's session is: `none` before the first message, `ended` once its session is gone. */
export type HrStatus = "none" | "starting" | "working" | "waiting" | "idle" | "ended";

interface HrState {
  id: string;
  session: string;
  agent: string;
  status: Exclude<HrStatus, "none">;
  started_at: number;
  /** Since when the session has waited on the owner (idle or asking), when it does. */
  quiet_since?: number;
  /** When the session ended, once it has. */
  ended_at?: number;
}

export interface HrView {
  status: HrStatus;
  messages: HrMessage[];
  /** How to watch the session from a terminal; null when there is none. */
  attach: string | null;
  /** Since when a live session has waited on the owner; null while it works or when there is none. */
  quietSince: number | null;
}

export interface ChatDeps {
  db: Db;
  project: string;
  /** The repository the session starts in. */
  repo: string;
  /** Where the sessions' directories are written, under the chat's name. */
  dataDir: string;
  /** The project's agent, as the config names it now. */
  agent(): Agent;
  /** The project's model, for its agent. */
  model(): string | null;
  sessions: Sessions;
  /** The chat's prompt, `{{repo}}` and what `fill` gives to fill. */
  prompt(): string;
  /** The prompt's other placeholders, read when a session starts (the product manager's goal and issues). */
  fill?(): Promise<Record<string, string>>;
  hookCommand(event: string): string;
  guardCommand: string;
  env(id: string): Record<string, string>;
  /** The session's hook secret, written to its folder for `shogun-hr` and the hook forwarder (`SECRET_FILE`). */
  hookSecret?(id: string): string;
  /** Files no tool of the session may read: the project's environment file. */
  unreadable(): string[];
  changed(): void;
}

export interface HrDeps extends ChatDeps {
  /** The shell command that runs `shogun-hr`, the one command HR's session may run. */
  hrCommand: string;
}

export interface PmDeps extends ChatDeps {
  /** A turn's last message, its `PROPOSE …` lines made suggestions: the proposals' words, one each (`queue #12 to build`). */
  propose(message: string): Promise<string[]>;
}

/** How HR's session ids begin: the hooks endpoint tells them from a run's by it. */
export const HR_PREFIX = "hr-";
/** How the product manager's chat session ids begin. */
export const PM_PREFIX = "pm-";
/** A session that has waited on the owner this long is let go: the conversation stays. */
export const HR_IDLE_END_MS = 60 * 60 * 1000;

/** What tells one chat from the other: its ids, its folder, its name in the chat's lines, its events. */
interface ChatSpec {
  prefix: string;
  /** The agent's name in a sentence: `HR`, `the product manager`. */
  name: string;
  /** Its possessive at the start of a line: `HR's`, `The product manager's`. */
  owns: string;
  /** What stays when the owner ends the conversation. */
  stays: string;
  /** How the conversation so far reads in a new session's prompt. */
  says: string;
}

const SPECS: Record<ChatKind, ChatSpec> = {
  hr: { prefix: HR_PREFIX, name: "HR", owns: "HR's", stays: "the changes HR made stay.", says: "hr" },
  pm: { prefix: PM_PREFIX, name: "the product manager", owns: "The product manager's", stays: "its suggestions stay.", says: "product manager" },
};
/** The lines of the chat a new session is told, when the one before it ended. */
const HISTORY = 20;
/** A role file HR writes is at most this long. */
const ROLE_MAX = 50_000;
const ROLE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Why HR may not write this role file, or the role it makes. `roles` are the project's roles now:
 * a step of the pipeline one role at most holds may not be taken from another. `agents`: the
 * agents a role may name.
 */
export function checkRole(name: string, content: string, roles: Role[], agents: readonly string[]): { role: Role } | { error: string } {
  if (!ROLE_NAME.test(name)) return { error: `"${name.slice(0, 64)}" is not a role name: lowercase letters, digits and dashes` };
  if (content.length > ROLE_MAX) return { error: `the file is longer than ${ROLE_MAX} characters` };
  if (!/^---\n[\s\S]*?\n---\n/.test(content)) return { error: "a role file starts with its frontmatter between two --- lines" };
  const role = parseRole(`${name}.md`, content, "repository");
  if (role.name !== name) return { error: `the frontmatter names ${role.name}: the file's name and the role's must agree` };
  if (role.error) return { error: role.error };
  if (!role.trigger) return { error: "on: says when the role runs: a place (plan, before-build, build, after-build, red, after-merge) or a schedule (every 30m)" };
  if (role.agent && !agents.includes(role.agent)) return { error: `agent: ${role.agent} is not an agent shogun-flow knows (${agents.join(", ")})` };
  if (!role.prompt) return { error: "the role has no prompt after its frontmatter" };
  const place = placeOf(role);
  const holder = place && SINGLE_PLACES.includes(place) ? roles.find((r) => r.name !== name && !r.error && placeOf(r) === place) : null;
  if (holder) return { error: `on: ${place} is ${holder.name}'s place: one role at most runs there. replace ${holder.name}, or pick another place` };
  return { role };
}

/** A setting by its dotted key as a patch on the config: `agent.model` and `"opus"` make `{ agent: { model: "opus" } }`. */
export function settingPatch(key: string, value: unknown): Record<string, unknown> {
  const parts = key.split(".");
  if (!parts.every((p) => /^[A-Za-z][A-Za-z0-9]*$/.test(p))) throw new Error(`"${key.slice(0, 80)}" is not a setting: use its dotted key, such as agent.model`);
  return parts.reduceRight<unknown>((inner, part) => ({ [part]: inner }), value) as Record<string, unknown>;
}

/**
 * The settings only the owner decides: HR proposes them, and the owner applies them from the inbox.
 * A key covers everything under it: `agent.mcpServers` is every server, its command and its arguments.
 */
export const OWNERS_SETTINGS = ["merge.auto", "merge.method", "agent.permissions", "agent.mcpServers", "agent.hosts", "agent.localStack", "roles.review", "tracker.holdLabel", "tracker.skipLabels"];
/** The places whose roles only the owner changes: the one that writes the code, the ones that pass it, the one that fixes it. */
export const OWNERS_PLACES: Place[] = ["build", "after-build", "red"];

/**
 * Which of HR's setting changes are the owner's: the owner's settings it changes, and a role at
 * one of the owner's places it turns off. `changed`: each touched key with its value before and
 * after (as JSON); `offBefore`, `offAfter`: the roles turned off before and after.
 */
export function ownersSettings(changed: Map<string, [string, string]>, offBefore: string[], offAfter: string[], roles: Role[]): string[] {
  const out = [...changed].filter(([k, [a, b]]) => OWNERS_SETTINGS.includes(k) && a !== b).map(([k]) => k);
  for (const name of offAfter.filter((n) => !offBefore.includes(n))) {
    const role = roles.find((r) => r.name === name);
    const place = role && placeOf(role);
    if (place && OWNERS_PLACES.includes(place)) out.push(`turning off ${name}`);
  }
  return out;
}

/** Whether a change to role `name` is the owner's: the role runs, or would run, at one of the owner's places. `next`: the role it becomes, null when it goes. */
export function ownersRole(name: string, next: Role | null, roles: Role[]): boolean {
  const now = roles.find((r) => r.name === name);
  return [now, next].some((r) => {
    const place = r && placeOf(r);
    return !!place && OWNERS_PLACES.includes(place);
  });
}

/** The lines that differ between two texts, the same ones around them left out: `- ` before, `+ ` after. */
export function lineDiff(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const gone = a.slice(head, a.length - tail).map((l) => `- ${l}`);
  const come = b.slice(head, b.length - tail).map((l) => `+ ${l}`);
  if (!gone.length && !come.length) return "(no change)";
  return [...(head ? [`@@ line ${head + 1}`] : []), ...gone, ...come].join("\n");
}

/**
 * One chat with an agent: HR's or the product manager's (`HrChat`, `PmChat` say which). The owner's
 * first message starts a session; what it says, asks and ends on are the chat's lines.
 */
export class Chat {
  private spec: ChatSpec;

  constructor(
    readonly kind: ChatKind,
    private d: ChatDeps & { hrCommand?: string; propose?: PmDeps["propose"] },
  ) {
    this.spec = SPECS[kind];
  }

  private get key(): string {
    return `${this.d.project}:${this.kind}`;
  }

  private state(): HrState | null {
    const raw = this.d.db.setting(this.key);
    return raw ? (JSON.parse(raw) as HrState) : null;
  }

  private save(state: HrState): void {
    if (state.status === "ended") state = { ...state, ended_at: state.ended_at ?? Date.now() };
    this.d.db.setSetting(this.key, JSON.stringify(state));
  }

  private setStatus(status: HrState["status"]): void {
    const s = this.state();
    if (!s || s.status === status) return;
    const quiet = status === "idle" || status === "waiting";
    this.save({ ...s, status, quiet_since: quiet ? (s.quiet_since ?? Date.now()) : undefined });
    this.d.changed();
  }

  private messages(limit?: number, id?: number): HrMessage[] {
    return this.d.db.hrMessages(this.d.project, limit, id, this.kind);
  }

  private add(who: HrMessage["who"], text: string, extra: { choices?: HrMessage["choices"]; status?: HrMessage["status"] } = {}): void {
    this.d.db.addHrMessage({ project: this.d.project, who, text, chat: this.kind, ...extra });
  }

  private closeQuestions(status: "answered" | "dismissed"): void {
    this.d.db.closeHrQuestions(this.d.project, status, this.kind);
  }

  /** The id of this project's latest session of the chat, live or not. */
  id(): string | null {
    return this.state()?.id ?? null;
  }

  /** Whether `id` is this project's session of the chat, live or not. */
  owns(id: string): boolean {
    return id.startsWith(this.spec.prefix) && this.state()?.id === id;
  }

  /** Whether `id` is this project's session of the chat and it ended before `at`: its secret is no good any more. */
  endedBefore(id: string, at: number): boolean {
    const s = this.state();
    return s?.id === id && s.status === "ended" && (s.ended_at ?? 0) < at;
  }

  /** Whether the session is still there; one that is gone is marked ended. */
  private async alive(): Promise<HrState | null> {
    const s = this.state();
    if (!s || s.status === "ended") return null;
    const pane = (await this.d.sessions.list()).get(s.session);
    if (pane && !pane.dead) return s;
    this.save({ ...s, status: "ended" });
    this.note(`${this.spec.owns} session ended. what you say next starts a new one, told the conversation so far.`);
    return null;
  }

  async view(): Promise<HrView> {
    const live = await this.alive().catch(() => this.state());
    const s = this.state();
    return {
      status: s?.status ?? "none",
      messages: this.messages(),
      attach: live ? this.d.sessions.attachCommand(live.session) : null,
      quietSince: live && s?.quiet_since ? s.quiet_since : null,
    };
  }

  /** The owner says something: to the session when it runs, or to a new one. An open question takes it as its answer in words. */
  async say(text: string): Promise<void> {
    const live = await this.alive();
    const history = this.messages(HISTORY);
    this.add("owner", text);
    if (!live) {
      await this.start(text, history);
    } else {
      const open = history.some((m) => m.who === "ask" && m.status === "open");
      if (open) {
        await this.d.sessions.sendKeys(live.session, this.d.agent().cancelKeys());
        this.closeQuestions("answered");
      }
      await this.d.sessions.sendText(live.session, text, this.d.agent().typing);
      this.setStatus("working");
    }
    this.d.changed();
  }

  /** The owner picks one of the choices of the agent's open question. */
  async answer(messageId: number, option: number): Promise<void> {
    const m = this.messages(1, messageId)[0];
    if (!m || m.who !== "ask" || m.status !== "open") throw new Error("that question is not open");
    const choice = m.choices[option];
    if (!choice) throw new Error("no such choice");
    const live = await this.alive();
    if (!live) throw new Error(`${this.spec.owns} session ended: say it in words`);
    await this.d.sessions.sendKeys(live.session, this.d.agent().selectKeys(option));
    this.closeQuestions("answered");
    this.add("owner", choice.label);
    this.setStatus("working");
    this.d.changed();
  }

  /** Ends the conversation: the session is let go, and the next message starts a new one. */
  async end(): Promise<void> {
    const s = this.state();
    if (!s || s.status === "ended") return;
    await this.d.sessions.kill(s.session);
    this.save({ ...s, status: "ended" });
    this.closeQuestions("dismissed");
    this.note(`you ended the conversation. ${this.spec.stays}`);
    this.d.changed();
  }

  /**
   * Clears the conversation: the session is let go and every line forgotten, so the next message starts a new
   * session told nothing of what was said. What the chat changed stays changed, and its events stay in the activity.
   */
  async clear(): Promise<void> {
    const s = this.state();
    if (s && s.status !== "ended") {
      await this.d.sessions.kill(s.session);
      this.save({ ...s, status: "ended", quiet_since: undefined });
    }
    const lines = this.d.db.clearHrMessages(this.d.project, this.kind);
    if (lines > 0 || (s && s.status !== "ended")) this.d.db.addEvent(this.d.project, null, "owner", `${this.kind}.cleared`, `cleared the conversation with ${this.spec.name}`);
    this.d.changed();
  }

  /** Lets a session go that has waited on the owner for an hour; what the owner says next starts a new one. */
  async endIfIdle(now = Date.now()): Promise<boolean> {
    const s = this.state();
    if (!s || (s.status !== "idle" && s.status !== "waiting") || !s.quiet_since || now - s.quiet_since < HR_IDLE_END_MS) return false;
    await this.d.sessions.kill(s.session);
    this.save({ ...s, status: "ended", quiet_since: undefined });
    this.closeQuestions("dismissed");
    this.d.db.addEvent(this.d.project, null, "shogun", `${this.kind}.idle-end`, `${this.spec.owns} session ended after an hour idle`);
    this.note(`${this.spec.owns} session ended after an hour idle. the conversation stays: what you say next starts a new one, told it.`);
    this.d.changed();
    return true;
  }

  /** A line in the chat on a change whose event is written elsewhere (the owner's note, through the run manager). */
  said(summary: string): void {
    this.add("change", summary);
    this.d.changed();
  }

  /** A change the chat's agent made: a line in the chat and an event, so the activity feed is complete. */
  changedByHr(type: string, summary: string): void {
    this.d.db.addEvent(this.d.project, null, this.kind, type, summary);
    this.add("change", summary);
    this.d.changed();
  }

  private note(text: string): void {
    this.add("note", text);
  }

  private async start(first: string, history: HrMessage[]): Promise<void> {
    const id = `${this.spec.prefix}${randomBytes(6).toString("hex")}`;
    const agent = this.d.agent();
    const runDir = join(this.d.dataDir, this.kind, id);
    makeRunDir(runDir);
    const env: Record<string, string> = { ...this.d.env(id), SHOGUN_RUN_DIR: runDir, SHOGUN_READ_ONLY: "1" };
    if (this.d.hrCommand) {
      // `shogun-hr` on the session's PATH: the one command its guard lets through.
      const bin = join(runDir, "bin");
      makeRunDir(bin);
      writePrivate(join(bin, "shogun-hr"), `#!/bin/sh\nexec ${this.d.hrCommand} "$@"\n`, 0o700);
      Object.assign(env, { SHOGUN_HR: "1", PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` });
    } else {
      // A chat with no command of its own runs none: the guard refuses every one.
      env.SHOGUN_NO_COMMANDS = "1";
    }
    const said = history.filter((m) => m.who !== "note").map((m) => `${m.who === "owner" ? "owner" : m.who === "change" ? "change made" : this.spec.says}: ${m.text}`);
    const before = said.length ? `The conversation so far, from a session of yours that has ended:\n\n${said.join("\n\n")}\n\nThe owner now says:\n\n` : "";
    const promptFile = join(runDir, "prompt.txt");
    const vars = { ...(this.d.fill ? await this.d.fill() : {}), repo: this.d.project };
    writePrivate(promptFile, `${fillPrompt(this.d.prompt(), vars).trimEnd()}\n\n${before}${first}\n`);
    const launch = agent.launch({
      runId: id,
      name: `${this.kind === "hr" ? "HR" : "PM"} ${this.d.project}`.slice(0, 60),
      runDir,
      workdir: this.d.repo,
      promptFile,
      // The session cannot write a file and runs no command but its own: nothing is left to ask about.
      permissions: "auto",
      model: agent.kind === "claude" ? claudeLaunchModel({ base: this.d.model() }) : this.d.model(),
      env,
      hookCommand: this.d.hookCommand,
      guardCommand: this.d.guardCommand,
      readOnly: true,
      unreadable: this.d.unreadable(),
      closedDirs: [join(this.d.dataDir, "runs"), join(this.d.dataDir, "hr"), join(this.d.dataDir, "pm")],
    });
    const script = writeLaunch(runDir, launch, this.d.hookSecret?.(id));
    const state: HrState = { id, session: `sf-${id}`, agent: agent.kind, status: "starting", started_at: Date.now() };
    this.save(state);
    try {
      await this.d.sessions.start(state.session, this.d.repo, script);
    } catch (e) {
      this.save({ ...state, status: "ended" });
      this.note(`${this.spec.owns} session did not start: ${(e as Error).message}`);
      throw e;
    }
    this.d.db.addEvent(this.d.project, null, "owner", `${this.kind}.start`, `talking to ${this.spec.name}: ${firstLine(first)}`);
  }

  /** One of the agent's hooks from the chat's session. */
  onHook(id: string, event: string, payload: Record<string, unknown>): void {
    const s = this.state();
    if (!s || s.id !== id || s.status === "ended") return;
    for (const signal of this.d.agent().signals(event, payload)) this.onSignal(signal);
  }

  private onSignal(s: AgentSignal): void {
    switch (s.kind) {
      case "started":
      case "prompt":
        this.setStatus("working");
        break;
      case "ask": {
        const one = s.questions.length === 1 && !s.questions[0]!.multiSelect ? s.questions[0]! : null;
        const text = one ? one.question : s.questions.map((q) => `${q.question}\n${q.options.map((o) => `  - ${o.label}`).join("\n")}`).join("\n\n") || `${this.spec.name} asks a question`;
        this.closeQuestions("dismissed");
        this.add("ask", text, { choices: one?.options ?? [], status: "open" });
        this.setStatus("waiting");
        this.d.changed();
        break;
      }
      case "ask-answered":
        this.closeQuestions("answered");
        this.setStatus("working");
        break;
      case "turn-end":
        this.closeQuestions("dismissed");
        this.turnEnded(s.message.trim());
        this.setStatus("idle");
        this.d.changed();
        break;
      case "ended":
        this.setStatus("ended");
        break;
      default:
        break;
    }
  }

  /** The agent's turn ended on `message`: its line in the chat, and with the product manager, its `PROPOSE …` lines made suggestions. */
  private turnEnded(message: string): void {
    const propose = this.d.propose;
    if (!propose) {
      if (message) this.add(this.kind, message);
      return;
    }
    const words = withoutProposals(message);
    if (words) this.add(this.kind, words);
    if (words === message) return;
    void propose(message)
      .then((made) => {
        if (!made.length) return;
        this.add("change", `${made.length === 1 ? "a suggestion" : `${made.length} suggestions`} to accept or reject: ${made.join("; ")}`);
        this.d.changed();
      })
      .catch((e) => this.note(`the suggestions were not made: ${(e as Error).message}`));
  }
}

/** HR: the chat on the Team page that changes the team through `shogun-hr`. */
export class HrChat extends Chat {
  constructor(d: HrDeps) {
    super("hr", d);
  }
}

/** The product manager: the chat on the Plan page that reads the backlog with the owner and suggests moves. */
export class PmChat extends Chat {
  constructor(d: PmDeps) {
    super("pm", d);
  }
}
