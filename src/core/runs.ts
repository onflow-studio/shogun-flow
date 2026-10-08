// The run lifecycle, the same for every tracker, agent and workspace: start a session on an
// issue, follow what it reports, bring what it needs to the inbox, and end on a green pull
// request that a reviewer has read, handed to the owner. A pull request that turns red while it
// waits for the owner goes to a ci-fixer.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { branchFor, classifyMessage, classifyPlan, classifyReview, firstLine, issueRef, RUN_BRANCH, screenChoices, screenExcerpt, type Plan, type Review } from "./outcome.ts";
import { fillPrompt, type Role } from "./roles.ts";
import { LIVE, type Agent, type AgentSignal, type Card, type CardKind, type Choice, type Checks, type CodeHost, type Issue, type MergeMethod, type Notifier, type Permissions, type PrState, type Run, type RunStatus, type Sessions, type Tracker, type Workspace } from "./types.ts";

export interface RunDeps {
  db: Db;
  /** The repository's slug: every run, card and event carries it. */
  project: string;
  baseBranch: string;
  /** Where run directories are written. */
  dataDir: string;
  tracker: Tracker;
  /** Where the run's pull requests live: the tracker is asked about issues, this about pull requests. */
  codeHost: CodeHost;
  workspace: Workspace;
  /** The agent a role runs on unless its frontmatter names another. */
  agent: Agent;
  /** The other agents a role may name, by kind. */
  agents?: Record<string, Agent>;
  sessions: Sessions;
  notifiers: Notifier[];
  roles(): Role[];
  /**
   * `review`: whether a reviewer reads a green pull request before it is handed over.
   * `merge.auto`: whether a pull request the reviewer passed is merged instead of handed over.
   * `ciFixer`: whether a ci-fixer takes a handed-over pull request that turns red or stops merging.
   */
  settings(): { permissions: Permissions; model: string | null; review: boolean; ciFixer: boolean; merge: { auto: boolean; method: MergeMethod } };
  /**
   * Whether the monitor may start a run of its own now: false in a dry run, when live runs fill
   * the cap, or while the machine is held. Asked before each start.
   */
  mayStart(): boolean;
  hookCommand(event: string): string;
  guardCommand: string;
  /** Prints a secret set on the board that a session starts with; see `LaunchRequest`. */
  secretCommand?(name: string): string;
  /** The project's environment file, read at each launch; throws, with what to do, when it cannot be used. Null when there is none. */
  envFile?(): { path: string; command: string } | null;
  env(runId: string): Record<string, string>;
  /** Called after anything the board shows has changed. */
  changed(): void;
  /** How long a finished run's session stays readable before it is cleaned up. */
  cleanupDelayMs?: number;
  /** How often a handed-over pull request is asked about until it is merged or closed. */
  followEveryMs?: number;
}

const BUILDER = "builder";
/** Reads a builder's pull request before the owner does. Its session changes no code. */
const REVIEWER = "reviewer";
/** Brings a handed-over pull request that turned red or conflicting back to green. */
const CI_FIXER = "ci-fixer";
/** Writes a rough issue up for a builder. Its session changes no code. */
const PLANNER = "planner";
/** Roles whose sessions read and report only: their own checkout, no tool that changes files, no push. */
const READ_ONLY = [REVIEWER, PLANNER];
/** The choices on a plan's card: the first one labels the issue ready. */
const PLAN_CHOICES: Choice[] = [{ label: "build it", description: "the issue is labelled ready and a builder takes it" }, { label: "not yet", description: "the issue stays as it is" }];
/** A pull request gets one ci-fixer run in this long; red again within it is the owner's. */
const FIX_EVERY_MS = 86_400_000;
/** How the outcome of a run whose session never started begins. */
const NOT_STARTED = "the session did not start";
/** A turn that ended without an outcome becomes a card once the session has stayed quiet this long. */
const IDLE_CARD_MS = 60_000;
/** A session that has reported nothing for this long is checked for a prompt on its screen. */
const START_QUIET_MS = 20_000;
const WORK_QUIET_MS = 90_000;
/** A working session this quiet that is not busy on its screen waits for input nobody gives it. */
const INPUT_QUIET_MS = 180_000;
const WAITING_FOR_INPUT = "the session is waiting for input";
/** How many delivered signal ids are remembered, so one read again from the spool is not applied twice. */
const HEARD_MAX = 2000;
/** Times a builder is sent back to fix its pull request before the owner is asked. */
const MAX_NUDGES = 2;
/** Times a run whose session died gets a new one before it fails. */
const MAX_RESUMES = 2;
/** A session resumed from a conversation that dies this soon never found it: the next one starts fresh. */
const RESUME_LOST_MS = 30_000;
/** Sent once to a session that stopped on an API error, when the API answers again. */
const CARRY_ON = "The connection to the API is back. Carry on where you left off.";
/** Added to the role's prompt when a new session takes a run over. */
const IN_PROGRESS = "Work on this branch is already in progress: an earlier session on this issue ended unexpectedly. Check `git log` and the open pull request first, then carry on from there.";

/**
 * Why a pull request the reviewer passed is left to the owner; null when it may be merged.
 * `reviewed` is the commit the reviewer read. One the code host cannot yet say merges cleanly is
 * tried: the code host refuses the merge if it does not.
 */
export function keptForOwner(pr: PrState, reviewed: string | null): string | null {
  if (!pr.branch.startsWith(RUN_BRANCH)) return `its branch \`${pr.branch}\` is not a run's`;
  if (!reviewed) return "the commit that was reviewed is not known";
  if (pr.head !== reviewed) return "it changed after the review";
  if (pr.held) return "it carries the hold label";
  if (pr.checks !== "green") return pr.checks === "none" ? "it has no checks" : `its checks are ${pr.checks}`;
  if (pr.mergeable === false) return "it conflicts with its base branch";
  return null;
}

/**
 * Why the owner's merge button cannot merge a pull request; null when it may. Unlike auto-merge,
 * the owner may merge what was not reviewed, changed after the review or carries the hold label:
 * only red or missing checks and conflicts refuse it. One the code host cannot yet say merges
 * cleanly is tried: the code host refuses the merge if it does not.
 */
export function mergeRefused(pr: PrState): string | null {
  if (pr.state !== "open") return `it is ${pr.state}`;
  if (pr.checks !== "green") return pr.checks === "none" ? "it has no checks" : `its checks are ${pr.checks}`;
  if (pr.mergeable === false) return "it conflicts with its base branch";
  return null;
}

/** A pull request handed to the owner, as the Merge page shows it. */
export interface MergeItem {
  issue: string;
  title: string;
  /** The issue's address. */
  url: string;
  /** The run that handed it over last: it speaks for the pull request. */
  run: string;
  role: string;
  pr: number;
  /** Null when the code host did not answer. */
  prUrl: string | null;
  /** The last reviewer's verdict; `none` when no reviewer read it. */
  review: { verdict: "ok" | "changes" | "none"; reason: string | null };
  checks: Checks | null;
  mergeable: boolean | null;
  held: boolean;
  /** What auto-merge does with it, in a line. */
  auto: string;
  /** Why the merge button cannot merge it; null when it can. */
  refused: string | null;
  /** When it was handed over. */
  at: number;
}

export class RunManager {
  private lastTool = new Map<string, string>();
  private idleSince = new Map<string, number>();
  private nudges = new Map<string, number>();
  /** Runs whose new session is being started, so two passes of the monitor never resume one twice. */
  private resuming = new Set<string>();

  /** Runs saved but whose session is not started yet: the monitor must not take them for dead. */
  private launching = new Set<string>();
  /** Runs whose reviewer is being started, so a second look at the checks never starts two. */
  private reviewing = new Set<string>();
  /** Pull requests whose ci-fixer is being started, so two passes of the monitor never start two. */
  private fixing = new Set<number>();
  /** Runs stopped on an API error: told to carry on once when the API answers, a card if the same error stops them again. */
  private apiErrors = new Map<string, { error: string; carriedOn: boolean }>();
  /** Starts preparing their workspace, not yet saved as live runs. */
  private preparing = 0;
  private followedAt = 0;
  /** The ids of the signals delivered so far, oldest first. */
  private heard = new Set<string>();
  /** Runs whose spool is being read. */
  private spooling = new Set<string>();
  /** Where each run's transcript is, as last written to its directory. */
  private transcripts = new Map<string, string>();
  /** Whether the first monitor pass, the one after a start of the daemon, has run. */
  private caughtUp = false;

  constructor(private d: RunDeps) {}

  /** The agent of that kind; a run started on one that is no longer known reports through the configured one. */
  private agentOf(kind: string | null): Agent {
    return (kind && kind !== this.d.agent.kind ? this.d.agents?.[kind] : null) ?? this.d.agent;
  }

  // ---- start ----

  async start(issue: Issue, via: string): Promise<Run> {
    if (this.d.db.liveRuns(this.d.project).some((r) => r.issue === issue.id)) throw new Error(`${issueRef(issue.id)} already has a run`);
    return this.launch(issue, BUILDER, via);
  }

  /** Starts a planner on a rough issue: it writes the plan into the issue, and the owner decides whether to build it. */
  async plan(issue: Issue, via: string): Promise<Run> {
    if (this.d.db.liveRuns(this.d.project).some((r) => r.issue === issue.id)) throw new Error(`${issueRef(issue.id)} already has a run`);
    return this.launch(issue, PLANNER, via);
  }

  /** Starts that have not yet become live runs: they hold a place under the cap all the same. */
  startsInProgress(): number {
    return this.preparing;
  }

  /** Starts a run in a role. `after` is set when it follows another run on the same pull request. */
  private async launch(issue: Issue, roleName: string, via: string, after?: { branch: string; pr: number; note?: string }): Promise<Run> {
    const { db, project } = this.d;
    const role = this.d.roles().find((r) => r.name === roleName);
    if (!role) throw new Error(`no ${roleName} role`);
    if (role.agent && role.agent !== this.d.agent.kind && !this.d.agents?.[role.agent]) throw new Error(`the ${roleName} role names the agent ${role.agent}, which shogun-flow does not know`);
    const id = randomBytes(4).toString("hex");
    // A planner reads the base branch: there is no run branch yet.
    const branch = after?.branch ?? (roleName === PLANNER ? this.d.baseBranch : branchFor(issue.id, issue.title));
    this.preparing++;
    let workdir: string;
    // The commit a reviewer reads is the one its checkout is at, whatever the code host says the head is.
    let head: string | null = null;
    try {
      workdir = await this.d.workspace.prepare(issue.id, branch, READ_ONLY.includes(roleName));
      if (roleName === REVIEWER) head = await this.d.workspace.head(workdir).catch(() => null);
    } finally {
      this.preparing--;
    }
    const runDir = join(this.d.dataDir, "runs", id);
    mkdirSync(runDir, { recursive: true });

    const settings = this.d.settings();
    const promptFile = join(runDir, "prompt.txt");
    const prompt = fillPrompt(role.prompt, { number: issue.id, issue: issueRef(issue.id), title: issue.title, body: issue.body || "(no description)", url: issue.url, repo: project, branch, base: this.d.baseBranch, pr: after?.pr ?? "" });
    writeFileSync(promptFile, after?.note ? `${prompt.trimEnd()}\n\n${after.note}\n` : prompt);
    const now = Date.now();
    const run: Run = {
      id,
      project,
      issue: issue.id,
      title: issue.title,
      url: issue.url,
      role: role.name,
      role_version: role.version,
      agent: role.agent ?? this.d.agent.kind,
      status: "starting",
      stage: null,
      pr: after?.pr ?? null,
      branch,
      workdir,
      session: `sf-${id}`,
      session_id: null,
      resumes: 0,
      resumed_at: null,
      last_message: null,
      outcome: null,
      started_at: now,
      ended_at: null,
      last_event_at: now,
      cleaned_at: null,
      merged_at: null,
      pr_closed_at: null,
      head,
      tokens_in: 0,
      tokens_out: 0,
      tokens_cache_read: 0,
      tokens_cache_write: 0,
      model: null,
    };
    db.insertRun(run);
    this.launching.add(id);
    this.event(run, via, "run.start", `${issueRef(issue.id)} ${issue.title} · ${role.name}@${role.version} · ${settings.permissions === "auto" ? "prompts off" : "prompts on"}`);
    // The issue is claimed once: a run that follows another works on what is already taken.
    if (!after) await this.d.tracker.claim(issue.id, `shogun-flow started run ${id} on branch \`${branch}\`.`).catch((e) => this.event(run, "tracker", "tracker.warn", `claim failed: ${(e as Error).message}`));
    try {
      await this.d.sessions.start(run.session, workdir, this.launchScript(run, promptFile));
    } catch (e) {
      this.launching.delete(id);
      const reason = `${NOT_STARTED}: ${(e as Error).message}`;
      // The run before it decides what happens to the pull request, so this one ends without a card.
      if (after) {
        this.setStatus(run, "failed", { outcome: reason.slice(0, 200) });
        this.cleanup(run);
      } else await this.fail(run, reason);
      throw e;
    }
    this.launching.delete(id);
    this.d.changed();
    return run;
  }

  /** Writes what the agent needs into the run's directory; returns the script that starts its session. */
  private launchScript(run: Run, promptFile: string, resume?: { sessionId: string | null }): string {
    const runDir = join(this.d.dataDir, "runs", run.id);
    const settings = this.d.settings();
    const readOnly = READ_ONLY.includes(run.role);
    const role = this.d.roles().find((r) => r.name === run.role);
    const agent = this.agentOf(run.agent);
    const envFile = this.d.envFile?.() ?? null;
    const launch = agent.launch({
      runId: run.id,
      name: `${issueRef(run.issue)} ${run.title}`.slice(0, 60),
      runDir,
      workdir: run.workdir,
      promptFile,
      permissions: settings.permissions,
      // The configured model is the configured agent's: another agent takes its own default.
      model: role?.model ?? (agent === this.d.agent ? settings.model : null),
      env: { ...this.d.env(run.id), SHOGUN_RUN_DIR: runDir, ...(readOnly ? { SHOGUN_READ_ONLY: "1" } : {}), ...(envFile ? { SHOGUN_ENV_FILE: envFile.path } : {}) },
      hookCommand: this.d.hookCommand,
      guardCommand: this.d.guardCommand,
      ...(this.d.secretCommand ? { secretCommand: this.d.secretCommand } : {}),
      ...(envFile ? { envFile } : {}),
      readOnly,
      ...(resume ? { resume } : {}),
    });
    for (const [name, content] of Object.entries(launch.files)) writeFileSync(join(runDir, name), content);
    const script = join(runDir, "launch.sh");
    writeFileSync(script, launch.script);
    chmodSync(script, 0o755);
    return script;
  }

  /** The run's session died: a new one takes over in the same workspace, on the same branch. */
  private async resume(run: Run, why: string): Promise<void> {
    const runDir = join(this.d.dataDir, "runs", run.id);
    const n = run.resumes + 1;
    const now = Date.now();
    const lost = run.session_id !== null && run.resumed_at !== null && now - run.resumed_at < RESUME_LOST_MS;
    const sessionId = lost ? null : run.session_id;
    const how = sessionId ? `conversation ${sessionId}` : lost ? `fresh start, conversation ${run.session_id} did not resume` : "fresh start, no conversation to resume";
    this.resuming.add(run.id);
    this.d.db.updateRun(run.id, { resumes: n, session_id: sessionId, resumed_at: sessionId ? now : null, last_event_at: now });
    this.event(run, "shogun", "run.resume", `${why} · resume ${n} of ${MAX_RESUMES} · ${how}`);
    this.closeCards(run, ["idle", "screen", "ask", "permission"], "dismissed", "the session was resumed");
    for (const m of [this.lastTool, this.idleSince]) m.delete(run.id);
    try {
      const promptFile = join(runDir, "resume.txt");
      writeFileSync(promptFile, `${readFileSync(join(runDir, "prompt.txt"), "utf8").trimEnd()}\n\n${IN_PROGRESS}\n`);
      const script = this.launchScript(run, promptFile, { sessionId });
      await this.d.sessions.kill(run.session);
      await this.d.sessions.start(run.session, run.workdir, script);
    } catch (e) {
      return this.fail(run, `the session did not start again: ${(e as Error).message}`);
    } finally {
      this.resuming.delete(run.id);
    }
    this.setStatus(run, "starting");
  }

  // ---- what the agent reports ----

  /**
   * One of the agent's hooks. `signalId` is the forwarder's id for it, the same in the spool, so a
   * signal is applied once. What the spool kept from while the daemon was away goes first.
   */
  async onHook(runId: string, event: string, payload: Record<string, unknown>, signalId?: string, spooled = false): Promise<void> {
    const started = this.d.db.getRun(runId);
    if (!started) return;
    if (signalId) {
      if (this.heard.has(signalId)) return;
      this.heard.add(signalId);
      if (this.heard.size > HEARD_MAX) this.heard.delete(this.heard.values().next().value!);
    }
    if (!spooled) await this.readSpool(runId);
    if (typeof payload.transcript_path === "string" && this.transcripts.get(runId) !== payload.transcript_path) {
      this.transcripts.set(runId, payload.transcript_path);
      try {
        writeFileSync(join(this.d.dataDir, "runs", runId, "transcript"), payload.transcript_path);
      } catch {
        /* the run's directory is gone */
      }
    }
    const agent = this.agentOf(started.agent);
    // Kept after the run ends too: the session's last turn and its end still count.
    const usage = agent.usage?.(payload);
    if (usage) {
      this.d.db.recordUsage(runId, usage);
      this.d.changed();
    }
    for (const signal of agent.signals(event, payload)) {
      const run = this.d.db.getRun(runId);
      if (!run || !LIVE.includes(run.status)) return;
      await this.onSignal(run, signal);
    }
  }

  /**
   * The signals the hook forwarder kept while the daemon was down, applied in the order they were
   * sent. The spool is moved aside before it is read, so what is appended meanwhile waits for the
   * next read, and removed before it is applied, so nothing in it is applied twice.
   */
  private async readSpool(runId: string): Promise<void> {
    if (this.spooling.has(runId)) return;
    const dir = join(this.d.dataDir, "runs", runId);
    const spool = join(dir, "spool.jsonl");
    const taken = join(dir, "spool.taken.jsonl");
    if (!existsSync(spool) && !existsSync(taken)) return;
    this.spooling.add(runId);
    try {
      const lines: string[] = [];
      // A spool taken by a daemon that stopped before reading it is older than the current one.
      for (const _ of [taken, spool]) {
        try {
          if (!existsSync(taken)) renameSync(spool, taken);
          lines.push(...readFileSync(taken, "utf8").split("\n"));
          unlinkSync(taken);
        } catch {
          /* nothing (more) to read */
        }
      }
      const entries = lines.flatMap((line) => {
        try {
          const e = JSON.parse(line) as { id?: unknown; event?: unknown; payload?: unknown };
          return typeof e.event === "string" ? [{ id: typeof e.id === "string" ? e.id : undefined, event: e.event, payload: (e.payload ?? {}) as Record<string, unknown> }] : [];
        } catch {
          return [];
        }
      });
      if (entries.length) this.d.db.addEvent(this.d.project, runId, "shogun", "spool.read", `${entries.length} signal${entries.length === 1 ? "" : "s"} sent while the daemon was away`);
      for (const e of entries) await this.onHook(runId, e.event, e.payload, e.id, true);
    } finally {
      this.spooling.delete(runId);
    }
  }

  /**
   * After a start of the daemon: a turn that ended while it was away, with an outcome the run has
   * not heard, is read from the agent's transcript and applied as that turn's end.
   */
  private async catchUp(run: Run): Promise<void> {
    if (!["starting", "working", "idle"].includes(run.status)) return;
    const agent = this.agentOf(run.agent);
    let path: string;
    try {
      path = readFileSync(join(this.d.dataDir, "runs", run.id, "transcript"), "utf8").trim();
    } catch {
      return;
    }
    const message = (path && agent.lastMessage?.(path)) || "";
    if (!message.trim() || message.slice(-4000) === run.last_message) return;
    const outcome = run.role === REVIEWER ? classifyReview(message) : run.role === PLANNER ? classifyPlan(message) : classifyMessage(message).kind === "none" ? null : classifyMessage(message);
    if (!outcome) return;
    this.event(run, "shogun", "turn.recovered", "the turn ended while the daemon was away: its outcome is read from the transcript");
    await this.onSignal(run, { kind: "turn-end", message });
  }

  async onSignal(run: Run, s: AgentSignal): Promise<void> {
    const { db } = this.d;
    db.updateRun(run.id, { last_event_at: Date.now() });
    switch (s.kind) {
      case "started":
        db.updateRun(run.id, { session_id: s.sessionId });
        this.closeCards(run, ["screen"], "dismissed", "the session started");
        if (run.status === "starting") this.setStatus(run, "working");
        break;

      case "prompt":
        this.event(run, "agent", "prompt", firstLine(s.text));
        this.idleSince.delete(run.id);
        this.closeCards(run, ["idle", "screen"], "dismissed", "the session is working again");
        if (["idle", "waiting", "starting"].includes(run.status)) this.setStatus(run, "working");
        break;

      case "ask": {
        const q = s.questions.length === 1 && !s.questions[0]!.multiSelect ? s.questions[0]! : null;
        const question = s.questions.map((x) => x.question).join(" / ") || "the agent asks a question";
        const recommended = q ? q.options.findIndex((o) => /\(recommended\)/i.test(o.label)) : -1;
        this.setStatus(run, "waiting");
        await this.openCard(run, "ask", question, {
          detail: q ? null : s.questions.map((x) => `${x.question}\n${x.options.map((o) => `  - ${o.label}`).join("\n")}`).join("\n\n"),
          choices: q?.options ?? [],
          recommended: recommended >= 0 ? recommended : null,
        });
        break;
      }

      case "ask-answered":
        this.closeCards(run, ["ask", "permission"], "answered", "(answered in the terminal)");
        if (run.status === "waiting") this.setStatus(run, "working");
        break;

      case "tool":
        // A permission card opens after its tool's own signal, so the next tool means it was answered.
        if (this.closeCards(run, ["permission"], "answered", "(answered in the terminal)") && run.status === "waiting") this.setStatus(run, "working");
        this.lastTool.set(run.id, s.summary);
        break;

      case "permission": {
        if (db.openCards(run.id).some((c) => c.kind === "ask" || c.kind === "permission")) break;
        const screen = await this.d.sessions.capture(run.session, 40);
        this.setStatus(run, "waiting");
        await this.openCard(run, "permission", `allow: ${this.lastTool.get(run.id) ?? s.message}`, { detail: screenExcerpt(screen), choices: screenChoices(screen) });
        break;
      }

      case "progress":
        db.updateRun(run.id, { stage: s.stage.slice(0, 200) });
        this.d.changed();
        break;

      case "pr":
        // An agent also looks at other pull requests: only the one on the run's own branch is its own.
        if (!run.pr && (await this.d.codeHost.prForBranch(run.branch).catch(() => null)) === s.number) {
          db.updateRun(run.id, { pr: s.number });
          this.event(run, "agent", "pr", `pull request #${s.number}`);
          this.d.changed();
        }
        break;

      case "turn-end":
        await this.onTurnEnd(run, s.message);
        break;

      case "ended":
        this.event(run, "agent", "session.end", s.reason);
        break;
    }
  }

  private async onTurnEnd(run: Run, message: string): Promise<void> {
    this.d.db.updateRun(run.id, { last_message: message.slice(-4000) });
    run.last_message = message.slice(-4000);
    const outcome = classifyMessage(message);
    const review = run.role === REVIEWER ? classifyReview(message) : null;
    const plan = run.role === PLANNER ? classifyPlan(message) : null;
    const apiError = !review && !plan && outcome.kind === "none" ? this.agentOf(run.agent).apiError(message) : null;
    if (!apiError) this.apiErrors.delete(run.id);
    this.event(run, "agent", "turn.end", review ? (review.kind === "ok" ? "REVIEW OK" : `REVIEW CHANGES: ${review.reason}`) : plan ? (plan.kind === "ready" ? "PLAN READY" : `PLAN BLOCKED: ${plan.reason}`) : outcome.kind === "none" ? firstLine(message) : outcome.kind === "ready" ? `READY PR ${outcome.pr}` : `BLOCKED: ${outcome.reason}`);
    if (review) {
      await this.reviewed(run, review);
    } else if (plan) {
      await this.planned(run, plan, message);
    } else if (outcome.kind === "ready" && !READ_ONLY.includes(run.role)) {
      await this.verify(run, outcome.pr);
    } else if (outcome.kind === "blocked") {
      this.setStatus(run, "idle");
      await this.openCard(run, "blocked", outcome.reason, { detail: message.slice(-1500) });
    } else if (apiError) {
      await this.stoppedOnApiError(run, apiError, message.slice(-1500));
    } else {
      // A turn can end while background work goes on: the monitor opens the card if it stays quiet.
      this.setStatus(run, "idle");
      this.idleSince.set(run.id, Date.now());
    }
  }

  /** The builder says its pull request is ready: the code host's view of the checks decides. */
  private async verify(run: Run, prNumber: number): Promise<void> {
    const pr = await this.d.codeHost.pr(prNumber).catch(() => null);
    if (!pr) return this.nudge(run, `Pull request #${prNumber} was not found. Open the pull request, then end with READY PR <number>.`, `pull request #${prNumber} was not found`);
    this.d.db.updateRun(run.id, { pr: pr.number });
    run.pr = pr.number;
    if (pr.state !== "open") return this.finishReady(run, pr.number, pr.url, `it is ${pr.state}`);
    if (run.role === CI_FIXER && pr.mergeable === false) {
      return this.nudge(run, `Pull request #${pr.number} still does not merge cleanly with ${this.d.baseBranch}. Merge origin/${this.d.baseBranch} into the branch, resolve the conflicts, push, wait for green, then end with READY PR ${pr.number}.`, `pull request #${pr.number} still conflicts with ${this.d.baseBranch}`);
    }
    if (pr.checks === "green" || pr.checks === "none") {
      const why = pr.checks === "none" ? "it has no checks" : "its checks are green";
      // What a ci-fixer brought back was reviewed before it was first handed over.
      return this.d.settings().review && run.role !== CI_FIXER ? this.review(run, pr, why) : this.finishReady(run, pr.number, pr.url, why);
    }
    if (pr.checks === "pending") return this.setStatus(run, "checking");
    return this.nudge(run, `Checks are failing on pull request #${pr.number}. Read the failures (gh pr checks ${pr.number}), fix them, push, wait for green, then end with READY PR ${pr.number}.`, `checks are red on pull request #${pr.number}`);
  }

  /**
   * A network outage is not the owner's to answer: the monitor tells the session to carry on once
   * the API answers again. The same error after that is a card.
   */
  private async stoppedOnApiError(run: Run, error: string, detail: string): Promise<void> {
    const seen = this.apiErrors.get(run.id);
    this.setStatus(run, "idle");
    this.idleSince.set(run.id, Date.now());
    if (seen?.carriedOn && seen.error === error) {
      this.apiErrors.delete(run.id);
      await this.openCard(run, "idle", `the session stopped again on: ${error}`, { detail });
      return;
    }
    this.apiErrors.set(run.id, { error, carriedOn: false });
    this.event(run, "agent", "api.error", `${error} · it carries on once the API answers`);
  }

  /** Tells a session stopped on an API error to carry on, once the API answers. */
  private async carryOn(run: Run): Promise<void> {
    const seen = this.apiErrors.get(run.id)!;
    if (!(await this.agentOf(run.agent).reachable())) return;
    seen.carriedOn = true;
    await this.d.sessions.sendText(run.session, CARRY_ON);
    this.event(run, "shogun", "carry.on", `the API answers again after: ${seen.error}`);
    this.idleSince.delete(run.id);
    this.setStatus(run, "working");
  }

  private async nudge(run: Run, text: string, why: string): Promise<void> {
    const n = (this.nudges.get(run.id) ?? 0) + 1;
    this.nudges.set(run.id, n);
    if (n > MAX_NUDGES) {
      this.setStatus(run, "idle");
      await this.openCard(run, "blocked", `${why}, after ${MAX_NUDGES} attempts to fix it`, { detail: run.last_message?.slice(-1500) ?? null, choices: [{ label: "try again" }, { label: "stop the run" }] });
      return;
    }
    this.event(run, "shogun", "nudge", why);
    await this.d.sessions.sendText(run.session, text);
    this.setStatus(run, "working");
  }

  /** The issue a run works on, as the tracker has it now; what the run knows of it when the tracker does not answer. */
  private async issueOf(run: Run): Promise<Issue> {
    return (await this.d.tracker.issue(run.issue).catch(() => null)) ?? { id: run.issue, title: run.title, body: "", url: run.url, labels: [] };
  }

  /** The builder's pull request is green: a reviewer reads it before the owner. Without one, it is handed over as it is. */
  private async review(run: Run, pr: PrState, why: string): Promise<void> {
    if (this.reviewing.has(run.id)) return;
    this.reviewing.add(run.id);
    try {
      const reviewer = await this.launch(await this.issueOf(run), REVIEWER, "shogun", { branch: run.branch, pr: pr.number });
      this.event(run, "shogun", "review.start", `pull request #${pr.number} goes to review (${why}) · run ${reviewer.id}`);
    } catch (e) {
      this.event(run, "shogun", "review.skipped", `the review did not start: ${(e as Error).message}`);
      return this.finishReady(run, pr.number, pr.url, `${why}; it was not reviewed`);
    } finally {
      this.reviewing.delete(run.id);
    }
    this.setStatus(run, "done", { outcome: "review", pr: pr.number });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.cleanup(run);
  }

  /**
   * The reviewer's verdict. Changes go back to a builder once per pull request; the review after
   * that is handed to the owner whatever it says, so agents never loop.
   */
  private async reviewed(run: Run, review: Review): Promise<void> {
    const pr = run.pr!;
    if (review.kind === "changes" && !this.d.db.prRuns(run.project, pr).some((r) => r.role === REVIEWER && r.outcome === "changes")) {
      const note = [
        `A reviewer read pull request #${pr} and asks for changes: ${review.reason}`,
        `Its findings:\n\n${run.last_message?.trim() ?? ""}`,
        `The pull request is already open on this branch, and the full review is on it (\`gh pr view ${pr} --comments\`). Fix what the review asks, push, wait for the checks, then end with READY PR ${pr}.`,
      ].join("\n\n");
      try {
        const builder = await this.launch(await this.issueOf(run), BUILDER, "shogun", { branch: run.branch, pr, note });
        this.event(run, "shogun", "review.changes", `pull request #${pr} goes back to a builder · run ${builder.id}`);
        this.setStatus(run, "done", { outcome: "changes" });
        this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
        return this.cleanup(run);
      } catch (e) {
        this.event(run, "shogun", "review.warn", `no builder started on the review's findings: ${(e as Error).message}`);
      }
    }
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    const url = state?.url ?? "";
    if (review.kind !== "ok") return this.finishReady(run, pr, url, `the reviewer asks for changes: ${review.reason}`);
    const why = "reviewed, nothing must change";
    const { merge } = this.d.settings();
    if (!merge.auto) return this.finishReady(run, pr, url, why);
    if (!state) {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: the code host did not answer`);
      return this.finishReady(run, pr, url, `${why}; not merged on its own: the code host did not answer`);
    }
    if (state.state !== "open") {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: it is ${state.state}`);
      return this.finishReady(run, pr, url, why);
    }
    const kept = keptForOwner(state, run.head);
    if (kept) {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: ${kept}`);
      return this.finishReady(run, pr, url, `${why}; not merged on its own: ${kept}`);
    }
    try {
      await this.d.codeHost.merge(pr, merge.method, run.head!);
    } catch (e) {
      const reason = (e as Error).message;
      this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: ${reason}`);
      return this.finishReady(run, pr, url, `${why}; merging it failed: ${reason}`);
    }
    return this.finishMerged(run, pr, url, merge.method, why);
  }

  /**
   * The planner's verdict. A blocked plan waits on the owner like a blocked builder. A ready one
   * ends the run on a card: nothing is built from a plan until the owner chooses to.
   */
  private async planned(run: Run, plan: Plan, message: string): Promise<void> {
    if (plan.kind === "blocked") {
      this.setStatus(run, "idle");
      await this.openCard(run, "blocked", plan.reason, { detail: message.slice(-1500) });
      return;
    }
    this.setStatus(run, "done", { outcome: "plan" });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    await this.d.tracker.release(run.issue, `shogun-flow's planner wrote the plan into this issue (run ${run.id}). It is built once the owner says so.`).catch((e) => this.event(run, "tracker", "tracker.warn", `release failed: ${(e as Error).message}`));
    await this.openCard(run, "plan", `${issueRef(run.issue)} ${run.title}: the plan is written, build it?`, { detail: `${run.url}\n\n${message.slice(-1500)}`.trim(), choices: PLAN_CHOICES });
    this.cleanup(run);
  }

  /** The daemon merged the pull request: the card tells the owner, it does not ask for a review. */
  private async finishMerged(run: Run, pr: number, url: string, method: MergeMethod, why: string): Promise<void> {
    this.setStatus(run, "done", { outcome: "ready", pr, merged_at: Date.now() });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.event(run, "shogun", "pr.merged", `pull request #${pr} merged (${method}): ${why}, green, no conflicts`);
    await this.d.tracker.merged(run.issue, pr, `Pull request #${pr} was merged by shogun-flow (${why}).`).catch((e) => this.event(run, "tracker", "tracker.warn", `the issue was not updated: ${(e as Error).message}`));
    await this.openCard(run, "report", `${issueRef(run.issue)} ${run.title}: pull request #${pr} was merged, ${why}`, { detail: `${url}\n\n${run.last_message?.slice(-1200) ?? ""}`.trim() });
    this.cleanup(run);
  }

  private async finishReady(run: Run, pr: number, url: string, why: string): Promise<void> {
    this.setStatus(run, "done", { outcome: "ready", pr });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    await this.d.tracker.handOver(run.issue, pr, `Pull request #${pr} is ready for review (${why}).`).catch((e) => this.event(run, "tracker", "tracker.warn", `hand-over failed: ${(e as Error).message}`));
    await this.openCard(run, "report", `${issueRef(run.issue)} ${run.title}: pull request #${pr} is ready, ${why}`, { detail: `${url}\n\n${run.last_message?.slice(-1200) ?? ""}`.trim() });
    this.cleanup(run);
  }

  private async fail(run: Run, reason: string, detail?: string): Promise<void> {
    this.setStatus(run, "failed", { outcome: reason.slice(0, 200) });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run failed");
    await this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} failed: ${reason}`).catch(() => {});
    await this.openCard(run, "failed", reason, { detail: detail ?? null, choices: [{ label: "retry" }, { label: "leave it" }] });
    this.cleanup(run);
  }

  /** The session stays readable for a while; the monitor lets it go, even after a restart of the daemon. */
  private cleanup(run: Run): void {
    for (const m of [this.lastTool, this.idleSince, this.nudges, this.apiErrors]) m.delete(run.id);
    if (this.cleanupDelay() === 0) void this.tidy(run);
  }

  private cleanupDelay(): number {
    return this.d.cleanupDelayMs ?? 60_000;
  }

  /** Kills a finished run's session and drops its workspace, unless a newer run on the issue works in it. */
  private async tidy(run: Run): Promise<void> {
    this.d.db.updateRun(run.id, { cleaned_at: Date.now() });
    await this.d.sessions.kill(run.session);
    const readOnly = READ_ONLY.includes(run.role);
    const note = this.d.db.liveRuns(this.d.project).some((r) => r.issue === run.issue && READ_ONLY.includes(r.role) === readOnly)
      ? "kept the worktree: a newer run on the issue works in it"
      : await this.d.workspace.release(run.issue, readOnly).catch((e) => `kept: ${(e as Error).message}`);
    this.event(run, "shogun", "cleanup", note);
  }

  // ---- what the owner does ----

  async answer(cardId: number, a: { option?: number; text?: string }, by = "owner"): Promise<void> {
    const card = this.d.db.getCard(cardId);
    if (!card || card.status !== "open") return;
    const run = this.d.db.getRun(card.run_id);
    if (!run) return;
    const label = a.option !== undefined ? (card.choices[a.option]?.label ?? `option ${a.option + 1}`) : (a.text ?? "acknowledged");
    const close = () => {
      this.d.db.closeCard(card.id, "answered", label);
      this.event(run, by, "answer", `${card.kind}: ${label}`.slice(0, 300));
      this.d.changed();
    };

    if (card.kind === "plan") {
      close();
      if (a.option === 0) await this.d.tracker.markReady(run.issue, `The owner chose to build the plan: shogun-flow marked this issue ready.`);
      return;
    }
    if (card.kind === "failed") {
      close();
      if (a.option === 0) {
        const issue = await this.d.tracker.issue(run.issue);
        if (!issue) throw new Error(`${issueRef(run.issue)} was not found`);
        // A failed planner plans again: nothing is built from an issue whose plan the owner has not answered.
        await (run.role === PLANNER ? this.plan(issue, "retry") : this.start(issue, "retry"));
      }
      return;
    }
    if (!LIVE.includes(run.status)) return close();
    if (card.kind === "blocked" && card.choices.length && a.option !== undefined) {
      close();
      if (a.option === 1) return this.stop(run.id, by);
      this.nudges.delete(run.id);
      await this.d.sessions.sendText(run.session, "Try again: fix what is failing, then end with READY PR <number>.");
      return this.setStatus(run, "working");
    }
    const onScreen = card.kind === "ask" || card.kind === "permission" || card.kind === "screen";
    if (a.option !== undefined && onScreen) {
      await this.d.sessions.sendKeys(run.session, this.agentOf(run.agent).selectKeys(a.option));
    } else if (a.text) {
      if (onScreen) await this.d.sessions.sendKeys(run.session, this.agentOf(run.agent).cancelKeys());
      await this.d.sessions.sendText(run.session, a.text);
    } else if (onScreen) {
      return;
    }
    close();
    this.idleSince.delete(run.id);
    this.setStatus(run, "working");
  }

  dismiss(cardId: number, by = "owner"): void {
    const card = this.d.db.getCard(cardId);
    if (!card || card.status !== "open") return;
    this.d.db.closeCard(card.id, "dismissed", null);
    this.d.db.addEvent(card.project, card.run_id, by, "card.dismissed", card.question.slice(0, 200));
    this.d.changed();
  }

  async reply(runId: string, text: string, by = "owner"): Promise<void> {
    const run = this.live(runId);
    await this.d.sessions.sendText(run.session, text);
    this.event(run, by, "reply", firstLine(text));
    this.idleSince.delete(run.id);
    this.closeCards(run, ["idle"], "answered", "(replied in the run)");
    if (run.status === "idle") this.setStatus(run, "working");
  }

  async keys(runId: string, keys: string[], by = "owner"): Promise<void> {
    const run = this.live(runId);
    await this.d.sessions.sendKeys(run.session, keys);
    this.event(run, by, "keys", keys.join(" "));
  }

  async stop(runId: string, by = "owner"): Promise<void> {
    const run = this.live(runId);
    this.setStatus(run, "stopped", { outcome: `stopped by ${by}` });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run was stopped");
    this.event(run, by, "run.stop", `${issueRef(run.issue)} stopped`);
    await this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} was stopped.`).catch(() => {});
    for (const m of [this.lastTool, this.idleSince, this.nudges, this.apiErrors]) m.delete(run.id);
    await this.tidy(run);
  }

  // ---- the owner's merge ----

  /** Every pull request handed to the owner and neither merged nor closed, oldest first, each as the code host has it now. */
  async mergeQueue(): Promise<MergeItem[]> {
    const groups = this.handedOver();
    const working = new Set(this.d.db.liveRuns(this.d.project).map((r) => r.pr).filter((pr) => pr != null));
    const { merge } = this.d.settings();
    return Promise.all(
      [...groups.values()].map(async (group) => {
        const run = group.at(-1)!;
        const pr = await this.d.codeHost.pr(run.pr!).catch(() => null);
        const parsed = run.role === REVIEWER ? classifyReview(run.last_message ?? "") : null;
        const review: MergeItem["review"] = !parsed ? { verdict: "none", reason: null } : parsed.kind === "ok" ? { verdict: "ok", reason: null } : { verdict: "changes", reason: parsed.reason };
        const kept = pr && review.verdict === "ok" ? keptForOwner(pr, run.head) : null;
        const auto = !merge.auto ? "auto-merge is off" : review.verdict !== "ok" ? "auto-merge takes only what a reviewer passed" : kept ? `auto-merge leaves it to you: ${kept}` : "auto-merge does not come back to a pull request already handed over";
        const refused = working.has(run.pr!) ? "a run is working on it" : !pr ? "the code host did not answer" : mergeRefused(pr);
        return { issue: run.issue, title: run.title, url: run.url, run: run.id, role: run.role, pr: run.pr!, prUrl: pr?.url ?? null, review, checks: pr?.checks ?? null, mergeable: pr?.mergeable ?? null, held: pr?.held ?? false, auto, refused, at: run.ended_at ?? run.started_at };
      }),
    );
  }

  /**
   * The owner pressed merge: the daemon merges the pull request through the code host when it is
   * green and has no conflicts, and closes its runs' cards as an auto-merge does. Throws with the
   * reason when it does not.
   */
  async mergeByOwner(pr: number): Promise<void> {
    const group = this.handedOver().get(pr);
    if (!group) throw new Error(`pull request #${pr} is not waiting for you`);
    const run = group.at(-1)!;
    if (this.d.db.liveRuns(this.d.project).some((r) => r.pr === pr)) throw new Error(`pull request #${pr} was not merged: a run is working on it`);
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    if (!state) throw new Error(`pull request #${pr} was not merged: the code host did not answer`);
    const refused = mergeRefused(state);
    if (refused) {
      this.event(run, "owner", "merge.refused", `pull request #${pr} was not merged: ${refused}`);
      throw new Error(`pull request #${pr} was not merged: ${refused}`);
    }
    const { method } = this.d.settings().merge;
    try {
      await this.d.codeHost.merge(pr, method, state.head);
    } catch (e) {
      const reason = (e as Error).message;
      this.event(run, "owner", "merge.failed", `pull request #${pr} was not merged: ${reason}`);
      throw new Error(`pull request #${pr} was not merged: ${reason}`);
    }
    const now = Date.now();
    for (const r of group) {
      this.d.db.updateRun(r.id, { merged_at: now });
      this.closeCards(r, ["idle", "blocked", "screen", "ask", "permission", "report", "failed"], "answered", "merged by the owner");
    }
    this.event(run, "owner", "pr.merged", `pull request #${pr} merged (${method}) by the owner, green, no conflicts`);
    await this.d.tracker.merged(run.issue, pr, `Pull request #${pr} was merged from shogun-flow's board by the owner.`).catch((e) => this.event(run, "tracker", "tracker.warn", `the issue was not updated: ${(e as Error).message}`));
    this.d.changed();
  }

  /** The runs that handed each open pull request over, by pull request, oldest first. */
  private handedOver(): Map<number, Run[]> {
    const byPr = new Map<number, Run[]>();
    for (const run of this.d.db.followedRuns(this.d.project)) byPr.set(run.pr!, [...(byPr.get(run.pr!) ?? []), run]);
    return byPr;
  }

  // ---- the monitor ----

  /**
   * A handed-over pull request is followed until it is merged or closed; then the code host is not
   * asked again. `group` is every run that handed it over, oldest first: the last one speaks for it.
   */
  private async follow(group: Run[]): Promise<void> {
    const run = group.at(-1)!;
    const pr = await this.d.codeHost.pr(run.pr!).catch(() => null);
    if (!pr) return;
    if (pr.state === "open") {
      this.noteChecks(run, pr);
      return this.mend(run, pr);
    }
    const now = Date.now();
    for (const r of group) this.d.db.updateRun(r.id, pr.state === "merged" ? { merged_at: pr.mergedAt ?? now } : { pr_closed_at: now });
    if (pr.state === "merged") this.event(run, "code-host", "pr.merged", `pull request #${pr.number} merged`);
    else this.event(run, "code-host", "pr.closed", `pull request #${pr.number} closed without merging`);
    for (const r of group) this.closeReport(r, pr.state);
    this.d.changed();
  }

  /** When a handed-over pull request's checks turn red or back, so Home can tell one red for hours. */
  private noteChecks(run: Run, pr: PrState): void {
    const red = pr.checks === "red";
    const last = this.d.db.latestEvent(run.id, ["pr.red", "pr.green"]);
    if (red === (last?.type === "pr.red")) return;
    if (red) this.event(run, "code-host", "pr.red", `checks on pull request #${pr.number} turned red`);
    else if (last) this.event(run, "code-host", "pr.green", `checks on pull request #${pr.number} are ${pr.checks}`);
  }

  /** A report whose pull request merged or closed needs nobody: shogun-flow answers it, so it is not a touch. */
  private closeReport(run: Run, how: "merged" | "closed"): void {
    for (const card of this.d.db.openCards(run.id).filter((c) => c.kind === "report")) {
      this.d.db.closeCard(card.id, "answered", how);
      this.event(run, "shogun", "card.closed", `report: pull request #${run.pr} ${how}`);
      this.d.changed();
    }
  }

  /** Reports left open on pull requests already recorded as merged or closed, from before they were closed with them. */
  private closeSettledReports(): void {
    for (const card of this.d.db.openCards(undefined, this.d.project).filter((c) => c.kind === "report")) {
      const run = this.d.db.getRun(card.run_id);
      if (run?.merged_at != null) this.closeReport(run, "merged");
      else if (run?.pr_closed_at != null) this.closeReport(run, "closed");
    }
  }

  /**
   * A handed-over pull request whose checks fail or that no longer merges goes to a ci-fixer, once
   * a day at most: red again within the day is a card, so a check that is broken on the base
   * branch never starts runs in a loop. A dry run starts none and says nothing: the pull request is
   * looked at again once the owner goes live.
   */
  private async mend(run: Run, pr: PrState): Promise<void> {
    const red = pr.checks === "red";
    const conflicting = pr.mergeable === false;
    if (!this.d.settings().ciFixer || (!red && !conflicting)) return;
    // Waiting for the owner to go live, for a free place or for the machine is silent: the next pass looks again.
    if (!this.d.mayStart()) return;
    if (this.fixing.has(pr.number) || this.d.db.liveRuns(this.d.project).some((r) => r.issue === run.issue)) return;
    const base = this.d.baseBranch;
    const what = !conflicting ? "has failing checks" : red ? `no longer merges cleanly with ${base} and has failing checks` : `no longer merges cleanly with ${base}`;
    const since = Date.now() - FIX_EVERY_MS;
    // A ci-fixer whose session never started did not run: its card already says why.
    const last = this.d.db.prRuns(run.project, pr.number).findLast((r) => r.role === CI_FIXER && r.started_at >= since && !r.outcome?.startsWith(NOT_STARTED));
    // Told once per ci-fixer run, and once a day when none could start.
    const type = last ? "pr.broken" : "fix.skipped";
    if (this.d.db.runEvents(run.id).some((e) => e.type === type && e.ts >= (last?.started_at ?? since))) return;
    const tell = async (why: string) => {
      this.event(run, "shogun", type, `pull request #${pr.number} ${what}, ${why}`);
      await this.openCard(run, "blocked", `pull request #${pr.number} ${what}, ${why}`, { detail: pr.url });
    };
    if (last) return tell("and a ci-fixer already ran on it today");
    this.fixing.add(pr.number);
    try {
      const note = `Right now pull request #${pr.number} ${what}.`;
      const issue = await this.issueOf(run);
      // A dispatch may have taken the place while the tracker answered; `launch` holds it from its first line.
      if (!this.d.mayStart()) return;
      const fixer = await this.launch(issue, CI_FIXER, "shogun", { branch: run.branch, pr: pr.number, note });
      this.event(run, "shogun", "fix.start", `pull request #${pr.number} ${what} · run ${fixer.id}`);
    } catch (e) {
      await tell(`and no ci-fixer started: ${(e as Error).message}`);
    } finally {
      this.fixing.delete(pr.number);
    }
  }

  /** What hooks cannot tell: a session that died (it is resumed, up to a limit), one held on a prompt, a turn left idle, checks that finished, a pull request that merged or turned red. */
  async monitor(): Promise<void> {
    const sessions = await this.d.sessions.list();
    const now = Date.now();
    if (!this.followedAt) this.closeSettledReports();
    for (const run of this.d.db.uncleanedRuns(this.d.project)) if (now - (run.ended_at ?? 0) >= this.cleanupDelay()) await this.tidy(run);
    const first = !this.caughtUp;
    this.caughtUp = true;
    for (const listed of this.d.db.liveRuns(this.d.project)) {
      if (this.launching.has(listed.id)) continue;
      // What the run said while the daemon was away comes before any judgement of it.
      await this.readSpool(listed.id);
      let run = this.d.db.getRun(listed.id);
      if (!run || !LIVE.includes(run.status)) continue;
      if (first && sessions.get(run.session) && !sessions.get(run.session)!.dead) {
        await this.catchUp(run);
        run = this.d.db.getRun(listed.id);
        if (!run || !LIVE.includes(run.status)) continue;
      }
      const session = sessions.get(run.session);
      if (!session || session.dead) {
        const screen = session ? screenExcerpt(await this.d.sessions.capture(run.session, 40)) : "";
        const why = session ? `the session ended${session.exitStatus === null ? "" : ` (exit ${session.exitStatus})`}` : "the session is gone";
        if (this.resuming.has(run.id)) continue;
        if (run.resumes < MAX_RESUMES) await this.resume(run, why);
        else await this.fail(run, `${why}, after ${MAX_RESUMES} resumes`, screen || undefined);
        continue;
      }
      const open = this.d.db.openCards(run.id);
      // Read off a quiet screen, so taken back as soon as the screen shows the agent at work.
      if (run.status === "idle" && open.some((c) => c.kind === "idle" && c.question === WAITING_FOR_INPUT)) {
        if (this.agentOf(run.agent).busy(await this.d.sessions.capture(run.session, 40)) && this.closeCards(run, ["idle"], "dismissed", "the session is working")) {
          this.d.db.updateRun(run.id, { last_event_at: now });
          this.setStatus(run, "working");
        }
        continue;
      }
      if (run.status === "checking" && run.pr) {
        await this.verify(run, run.pr);
      } else if (run.status === "idle" && !open.length && this.apiErrors.get(run.id)?.carriedOn === false) {
        await this.carryOn(run);
      } else if (run.status === "idle" && !open.length && now - (this.idleSince.get(run.id) ?? run.last_event_at) >= IDLE_CARD_MS) {
        const text = run.last_message ?? "";
        await this.openCard(run, "idle", firstLine(text) || "the agent stopped without saying it is done", { detail: text.slice(-1500) || null });
      } else if (!open.length && ((run.status === "starting" && now - run.started_at >= START_QUIET_MS) || (run.status === "working" && now - run.last_event_at >= WORK_QUIET_MS))) {
        const screen = await this.d.sessions.capture(run.session, 40);
        const choices = screenChoices(screen);
        if (choices.length) {
          this.setStatus(run, "waiting");
          await this.openCard(run, "screen", "the session is held on a prompt", { detail: screenExcerpt(screen), choices });
        } else if (run.status === "working" && now - run.last_event_at >= INPUT_QUIET_MS && !this.agentOf(run.agent).busy(screen)) {
          const error = this.agentOf(run.agent).apiError(screenExcerpt(screen));
          if (error) {
            await this.stoppedOnApiError(run, error, screenExcerpt(screen));
          } else {
            this.setStatus(run, "idle");
            await this.openCard(run, "idle", WAITING_FOR_INPUT, { detail: screenExcerpt(screen) });
          }
        }
      }
    }
    if (now - this.followedAt >= (this.d.followEveryMs ?? 180_000)) {
      this.followedAt = now;
      for (const group of this.handedOver().values()) await this.follow(group);
    }
  }

  // ---- helpers ----

  private live(runId: string): Run {
    const run = this.d.db.getRun(runId);
    if (!run) throw new Error(`run ${runId} not found`);
    if (!LIVE.includes(run.status)) throw new Error(`run ${runId} is ${run.status}`);
    return run;
  }

  private setStatus(run: Run, status: RunStatus, patch: Partial<Run> = {}): void {
    // The caller's copy can be stale after an await: a finished run stays finished.
    const current = this.d.db.getRun(run.id)?.status ?? run.status;
    if (!LIVE.includes(current)) return;
    const ended = LIVE.includes(status) ? {} : { ended_at: Date.now() };
    this.d.db.updateRun(run.id, { status, ...ended, ...patch });
    if (current !== status) this.d.db.addEvent(run.project, run.id, "shogun", "status", `${current} → ${status}`);
    Object.assign(run, { status, ...ended, ...patch });
    this.d.changed();
  }

  private event(run: Run, actor: string, type: string, summary: string): void {
    this.d.db.addEvent(run.project, run.id, actor, type, summary);
  }

  private async openCard(run: Run, kind: CardKind, question: string, extra: { detail?: string | null; choices?: Choice[]; recommended?: number | null } = {}): Promise<Card> {
    const card = this.d.db.openCard({ project: run.project, run_id: run.id, kind, question: question.slice(0, 600), ...extra });
    this.event(run, "shogun", "card", `${kind}: ${question}`.slice(0, 300));
    this.d.changed();
    // Not awaited: a slow or failed send never holds the run or the hook that reported.
    for (const n of this.d.notifiers) void n.cardOpened(card, run).catch((e) => this.event(run, n.kind, "notify.warn", `the ${kind} card was not sent: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
    return card;
  }

  /** Closes the run's open cards of these kinds; true when there was one. */
  private closeCards(run: Run, kinds: CardKind[], status: "answered" | "dismissed", note: string): boolean {
    const cards = this.d.db.openCards(run.id).filter((c) => kinds.includes(c.kind));
    for (const c of cards) this.d.db.closeCard(c.id, status, note);
    if (cards.length) this.d.changed();
    return cards.length > 0;
  }
}
