// HR: a chat on the Team page with a session of the project's agent that changes the team. The
// owner says how the team should change; HR reads the repository, asks in the chat when it needs
// to, and makes the change through `shogun-hr`, a command that reaches the daemon: role files in
// `.shogun/roles/` and settings through the same checks as the board's. HR's session only reads:
// it has no tool that writes, and the guard lets it run no command but `shogun-hr`. Its questions
// are the one exception to the inbox: they belong to the conversation the owner is having.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { firstLine } from "./outcome.ts";
import { makeRunDir, writeLaunch, writePrivate } from "./rundir.ts";
import { fillPrompt, parseRole, placeOf, SINGLE_PLACES, type Place, type Role } from "./roles.ts";
import type { Agent, AgentSignal, HrMessage, Sessions } from "./types.ts";

/** Where HR's session is: `none` before the first message, `ended` once its session is gone. */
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

export interface HrDeps {
  db: Db;
  project: string;
  /** The repository HR's session starts in. */
  repo: string;
  /** Where HR's session directories are written. */
  dataDir: string;
  /** The project's agent, as the config names it now. */
  agent(): Agent;
  /** The project's model, for its agent. */
  model(): string | null;
  sessions: Sessions;
  /** The `hr` prompt, `{{repo}}` to fill. */
  prompt(): string;
  hookCommand(event: string): string;
  guardCommand: string;
  /** The shell command that runs `shogun-hr`, the one command HR's session may run. */
  hrCommand: string;
  env(id: string): Record<string, string>;
  /** The session's hook secret, written to its folder for `shogun-hr` and the hook forwarder (`SECRET_FILE`). */
  hookSecret?(id: string): string;
  /** Files no tool of HR's may read: the project's environment file. */
  unreadable(): string[];
  changed(): void;
}

/** How HR's session ids begin: the hooks endpoint tells them from a run's by it. */
export const HR_PREFIX = "hr-";
/** A session that has waited on the owner this long is let go: the conversation stays. */
export const HR_IDLE_END_MS = 60 * 60 * 1000;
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
export const OWNERS_SETTINGS = ["merge.auto", "merge.method", "agent.permissions", "agent.mcpServers", "agent.hosts", "roles.review", "tracker.holdLabel", "tracker.skipLabels"];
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

export class HrChat {
  constructor(private d: HrDeps) {}

  private state(): HrState | null {
    const raw = this.d.db.setting(`${this.d.project}:hr`);
    return raw ? (JSON.parse(raw) as HrState) : null;
  }

  private save(state: HrState): void {
    if (state.status === "ended") state = { ...state, ended_at: state.ended_at ?? Date.now() };
    this.d.db.setSetting(`${this.d.project}:hr`, JSON.stringify(state));
  }

  private setStatus(status: HrState["status"]): void {
    const s = this.state();
    if (!s || s.status === status) return;
    const quiet = status === "idle" || status === "waiting";
    this.save({ ...s, status, quiet_since: quiet ? (s.quiet_since ?? Date.now()) : undefined });
    this.d.changed();
  }

  /** The id of this project's latest HR session, live or not. */
  id(): string | null {
    return this.state()?.id ?? null;
  }

  /** Whether `id` is this project's HR session, live or not. */
  owns(id: string): boolean {
    return this.state()?.id === id;
  }

  /** Whether `id` is this project's HR session and it ended before `at`: its secret is no good any more. */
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
    this.note("HR's session ended. what you say next starts a new one, told the conversation so far.");
    return null;
  }

  async view(): Promise<HrView> {
    const live = await this.alive().catch(() => this.state());
    const s = this.state();
    return {
      status: s?.status ?? "none",
      messages: this.d.db.hrMessages(this.d.project),
      attach: live ? this.d.sessions.attachCommand(live.session) : null,
      quietSince: live && s?.quiet_since ? s.quiet_since : null,
    };
  }

  /** The owner says something: to the session when it runs, or to a new one. An open question takes it as its answer in words. */
  async say(text: string): Promise<void> {
    const live = await this.alive();
    const history = this.d.db.hrMessages(this.d.project, HISTORY);
    this.d.db.addHrMessage({ project: this.d.project, who: "owner", text });
    if (!live) {
      await this.start(text, history);
    } else {
      const open = history.some((m) => m.who === "ask" && m.status === "open");
      if (open) {
        await this.d.sessions.sendKeys(live.session, this.d.agent().cancelKeys());
        this.d.db.closeHrQuestions(this.d.project, "answered");
      }
      await this.d.sessions.sendText(live.session, text);
      this.setStatus("working");
    }
    this.d.changed();
  }

  /** The owner picks one of the choices of HR's open question. */
  async answer(messageId: number, option: number): Promise<void> {
    const m = this.d.db.hrMessages(this.d.project, 1, messageId)[0];
    if (!m || m.who !== "ask" || m.status !== "open") throw new Error("that question is not open");
    const choice = m.choices[option];
    if (!choice) throw new Error("no such choice");
    const live = await this.alive();
    if (!live) throw new Error("HR's session ended: say it in words");
    await this.d.sessions.sendKeys(live.session, this.d.agent().selectKeys(option));
    this.d.db.closeHrQuestions(this.d.project, "answered");
    this.d.db.addHrMessage({ project: this.d.project, who: "owner", text: choice.label });
    this.setStatus("working");
    this.d.changed();
  }

  /** Ends the conversation: the session is let go, and the next message starts a new one. */
  async end(): Promise<void> {
    const s = this.state();
    if (!s || s.status === "ended") return;
    await this.d.sessions.kill(s.session);
    this.save({ ...s, status: "ended" });
    this.d.db.closeHrQuestions(this.d.project, "dismissed");
    this.note("you ended the conversation. the changes HR made stay.");
    this.d.changed();
  }

  /** Lets a session go that has waited on the owner for an hour; what the owner says next starts a new one. */
  async endIfIdle(now = Date.now()): Promise<boolean> {
    const s = this.state();
    if (!s || (s.status !== "idle" && s.status !== "waiting") || !s.quiet_since || now - s.quiet_since < HR_IDLE_END_MS) return false;
    await this.d.sessions.kill(s.session);
    this.save({ ...s, status: "ended", quiet_since: undefined });
    this.d.db.closeHrQuestions(this.d.project, "dismissed");
    this.d.db.addEvent(this.d.project, null, "shogun", "hr.idle-end", "HR's session ended after an hour idle");
    this.note("HR's session ended after an hour idle. the conversation stays: what you say next starts a new one, told it.");
    this.d.changed();
    return true;
  }

  /** A line in the chat on a change whose event is written elsewhere (the owner's note, through the run manager). */
  said(summary: string): void {
    this.d.db.addHrMessage({ project: this.d.project, who: "change", text: summary });
    this.d.changed();
  }

  /** A change HR made: a line in the chat and an event, so the activity feed is complete. */
  changedByHr(type: string, summary: string): void {
    this.d.db.addEvent(this.d.project, null, "hr", type, summary);
    this.d.db.addHrMessage({ project: this.d.project, who: "change", text: summary });
    this.d.changed();
  }

  private note(text: string): void {
    this.d.db.addHrMessage({ project: this.d.project, who: "note", text });
  }

  private async start(first: string, history: HrMessage[]): Promise<void> {
    const id = `${HR_PREFIX}${randomBytes(6).toString("hex")}`;
    const agent = this.d.agent();
    const runDir = join(this.d.dataDir, "hr", id);
    const bin = join(runDir, "bin");
    makeRunDir(runDir);
    makeRunDir(bin);
    // `shogun-hr` on the session's PATH: the one command its guard lets through.
    writePrivate(join(bin, "shogun-hr"), `#!/bin/sh\nexec ${this.d.hrCommand} "$@"\n`, 0o700);
    const said = history.filter((m) => m.who !== "note").map((m) => `${m.who === "owner" ? "owner" : m.who === "change" ? "change made" : "hr"}: ${m.text}`);
    const before = said.length ? `The conversation so far, from a session of yours that has ended:\n\n${said.join("\n\n")}\n\nThe owner now says:\n\n` : "";
    const promptFile = join(runDir, "prompt.txt");
    writePrivate(promptFile, `${fillPrompt(this.d.prompt(), { repo: this.d.project }).trimEnd()}\n\n${before}${first}\n`);
    const launch = agent.launch({
      runId: id,
      name: `HR ${this.d.project}`.slice(0, 60),
      runDir,
      workdir: this.d.repo,
      promptFile,
      // HR's session cannot write a file and runs no command but `shogun-hr`: nothing is left to ask about.
      permissions: "auto",
      model: this.d.model(),
      env: { ...this.d.env(id), SHOGUN_RUN_DIR: runDir, SHOGUN_READ_ONLY: "1", SHOGUN_HR: "1", PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` },
      hookCommand: this.d.hookCommand,
      guardCommand: this.d.guardCommand,
      readOnly: true,
      unreadable: this.d.unreadable(),
      closedDirs: [join(this.d.dataDir, "runs"), join(this.d.dataDir, "hr")],
    });
    const script = writeLaunch(runDir, launch, this.d.hookSecret?.(id));
    const state: HrState = { id, session: `sf-${id}`, agent: agent.kind, status: "starting", started_at: Date.now() };
    this.save(state);
    try {
      await this.d.sessions.start(state.session, this.d.repo, script);
    } catch (e) {
      this.save({ ...state, status: "ended" });
      this.note(`HR's session did not start: ${(e as Error).message}`);
      throw e;
    }
    this.d.db.addEvent(this.d.project, null, "owner", "hr.start", `talking to HR: ${firstLine(first)}`);
  }

  /** One of the agent's hooks from HR's session. */
  onHook(id: string, event: string, payload: Record<string, unknown>): void {
    const s = this.state();
    if (!s || s.id !== id || s.status === "ended") return;
    for (const signal of this.d.agent().signals(event, payload)) this.onSignal(signal);
  }

  private onSignal(s: AgentSignal): void {
    const { db, project } = this.d;
    switch (s.kind) {
      case "started":
      case "prompt":
        this.setStatus("working");
        break;
      case "ask": {
        const one = s.questions.length === 1 && !s.questions[0]!.multiSelect ? s.questions[0]! : null;
        const text = one ? one.question : s.questions.map((q) => `${q.question}\n${q.options.map((o) => `  - ${o.label}`).join("\n")}`).join("\n\n") || "HR asks a question";
        db.closeHrQuestions(project, "dismissed");
        db.addHrMessage({ project, who: "ask", text, choices: one?.options ?? [], status: "open" });
        this.setStatus("waiting");
        this.d.changed();
        break;
      }
      case "ask-answered":
        db.closeHrQuestions(project, "answered");
        this.setStatus("working");
        break;
      case "turn-end":
        db.closeHrQuestions(project, "dismissed");
        if (s.message.trim()) db.addHrMessage({ project, who: "hr", text: s.message.trim() });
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
}

