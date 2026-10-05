// The run lifecycle, the same for every tracker, agent and workspace: start a session on an
// issue, follow what it reports, bring what it needs to the inbox, and end on a green pull
// request handed to the owner.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { branchFor, classifyMessage, firstLine, screenChoices, screenExcerpt } from "./outcome.ts";
import { fillPrompt, type Role } from "./roles.ts";
import { LIVE, type Agent, type AgentSignal, type Card, type CardKind, type Choice, type Issue, type Notifier, type Permissions, type Run, type RunStatus, type Sessions, type Tracker, type Workspace } from "./types.ts";

export interface RunDeps {
  db: Db;
  /** The repository's slug: every run, card and event carries it. */
  project: string;
  baseBranch: string;
  /** Where run directories are written. */
  dataDir: string;
  tracker: Tracker;
  workspace: Workspace;
  agent: Agent;
  sessions: Sessions;
  notifiers: Notifier[];
  roles(): Role[];
  settings(): { permissions: Permissions; model: string | null };
  hookCommand(event: string): string;
  guardCommand: string;
  env(runId: string): Record<string, string>;
  /** Called after anything the board shows has changed. */
  changed(): void;
  /** How long a finished run's session stays readable before it is cleaned up. */
  cleanupDelayMs?: number;
  /** How often a handed-over pull request is asked about until it is merged or closed. */
  followEveryMs?: number;
}

const BUILDER = "builder";
/** A turn that ended without an outcome becomes a card once the session has stayed quiet this long. */
const IDLE_CARD_MS = 60_000;
/** A session that has reported nothing for this long is checked for a prompt on its screen. */
const START_QUIET_MS = 20_000;
const WORK_QUIET_MS = 90_000;
/** Times a builder is sent back to fix its pull request before the owner is asked. */
const MAX_NUDGES = 2;
/** Times a run whose session died gets a new one before it fails. */
const MAX_RESUMES = 2;
/** A session resumed from a conversation that dies this soon never found it: the next one starts fresh. */
const RESUME_LOST_MS = 30_000;
/** Added to the role's prompt when a new session takes a run over. */
const IN_PROGRESS = "Work on this branch is already in progress: an earlier session on this issue ended unexpectedly. Check `git log` and the open pull request first, then carry on from there.";

export class RunManager {
  private lastTool = new Map<string, string>();
  private idleSince = new Map<string, number>();
  private nudges = new Map<string, number>();
  /** Runs whose new session is being started, so two passes of the monitor never resume one twice. */
  private resuming = new Set<string>();

  /** Runs saved but whose session is not started yet: the monitor must not take them for dead. */
  private launching = new Set<string>();
  private followedAt = 0;

  constructor(private d: RunDeps) {}

  // ---- start ----

  async start(issue: Issue, via: string): Promise<Run> {
    const { db, project } = this.d;
    if (db.liveRuns().some((r) => r.issue === issue.number)) throw new Error(`#${issue.number} already has a run`);
    const role = this.d.roles().find((r) => r.name === BUILDER);
    if (!role) throw new Error(`no ${BUILDER} role`);
    const id = randomBytes(4).toString("hex");
    const branch = branchFor(issue.number, issue.title);
    const workdir = await this.d.workspace.prepare(issue.number, branch);
    const runDir = join(this.d.dataDir, "runs", id);
    mkdirSync(runDir, { recursive: true });

    const settings = this.d.settings();
    const promptFile = join(runDir, "prompt.txt");
    writeFileSync(promptFile, fillPrompt(role.prompt, { number: issue.number, title: issue.title, body: issue.body || "(no description)", url: issue.url, repo: project, branch, base: this.d.baseBranch }));
    const now = Date.now();
    const run: Run = {
      id,
      project,
      issue: issue.number,
      title: issue.title,
      url: issue.url,
      role: role.name,
      role_version: role.version,
      agent: this.d.agent.kind,
      status: "starting",
      stage: null,
      pr: null,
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
    };
    db.insertRun(run);
    this.launching.add(id);
    this.event(run, via, "run.start", `#${issue.number} ${issue.title} · ${role.name}@${role.version} · ${settings.permissions === "auto" ? "prompts off" : "prompts on"}`);
    await this.d.tracker.claim(issue.number, `shogun-flow started run ${id} on branch \`${branch}\`.`).catch((e) => this.event(run, "tracker", "tracker.warn", `claim failed: ${(e as Error).message}`));
    try {
      await this.d.sessions.start(run.session, workdir, this.launchScript(run, promptFile));
    } catch (e) {
      this.launching.delete(id);
      await this.fail(run, `the session did not start: ${(e as Error).message}`);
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
    const launch = this.d.agent.launch({
      runId: run.id,
      name: `#${run.issue} ${run.title}`.slice(0, 60),
      runDir,
      workdir: run.workdir,
      promptFile,
      permissions: settings.permissions,
      model: this.d.roles().find((r) => r.name === run.role)?.model ?? settings.model,
      env: this.d.env(run.id),
      hookCommand: this.d.hookCommand,
      guardCommand: this.d.guardCommand,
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

  async onHook(runId: string, event: string, payload: Record<string, unknown>): Promise<void> {
    for (const signal of this.d.agent.signals(event, payload)) {
      const run = this.d.db.getRun(runId);
      if (!run || !LIVE.includes(run.status)) return;
      await this.onSignal(run, signal);
    }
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
        if (!run.pr) {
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
    this.event(run, "agent", "turn.end", outcome.kind === "none" ? firstLine(message) : outcome.kind === "ready" ? `READY PR ${outcome.pr}` : `BLOCKED: ${outcome.reason}`);
    if (outcome.kind === "ready") {
      await this.verify(run, outcome.pr);
    } else if (outcome.kind === "blocked") {
      this.setStatus(run, "idle");
      await this.openCard(run, "blocked", outcome.reason, { detail: message.slice(-1500) });
    } else {
      // A turn can end while background work goes on: the monitor opens the card if it stays quiet.
      this.setStatus(run, "idle");
      this.idleSince.set(run.id, Date.now());
    }
  }

  /** The builder says its pull request is ready: the tracker's view of the checks decides. */
  private async verify(run: Run, prNumber: number): Promise<void> {
    const pr = await this.d.tracker.pr(prNumber).catch(() => null);
    if (!pr) return this.nudge(run, `Pull request #${prNumber} was not found. Open the pull request, then end with READY PR <number>.`, `pull request #${prNumber} was not found`);
    this.d.db.updateRun(run.id, { pr: pr.number });
    run.pr = pr.number;
    if (pr.state !== "open" || pr.checks === "green" || pr.checks === "none") return this.finishReady(run, pr.number, pr.url, pr.state === "open" ? (pr.checks === "none" ? "it has no checks" : "its checks are green") : `it is ${pr.state}`);
    if (pr.checks === "pending") return this.setStatus(run, "checking");
    return this.nudge(run, `Checks are failing on pull request #${pr.number}. Read the failures (gh pr checks ${pr.number}), fix them, push, wait for green, then end with READY PR ${pr.number}.`, `checks are red on pull request #${pr.number}`);
  }

  private async nudge(run: Run, text: string, why: string): Promise<void> {
    const n = (this.nudges.get(run.id) ?? 0) + 1;
    this.nudges.set(run.id, n);
    if (n > MAX_NUDGES) {
      this.setStatus(run, "idle");
      await this.openCard(run, "blocked", `#${run.issue}: ${why}, after ${MAX_NUDGES} attempts to fix it`, { detail: run.last_message?.slice(-1500) ?? null, choices: [{ label: "try again" }, { label: "stop the run" }] });
      return;
    }
    this.event(run, "shogun", "nudge", why);
    await this.d.sessions.sendText(run.session, text);
    this.setStatus(run, "working");
  }

  private async finishReady(run: Run, pr: number, url: string, why: string): Promise<void> {
    this.setStatus(run, "done", { outcome: "ready", pr });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    await this.d.tracker.handOver(run.issue, pr, `Pull request #${pr} is ready for review (${why}).`).catch((e) => this.event(run, "tracker", "tracker.warn", `hand-over failed: ${(e as Error).message}`));
    await this.openCard(run, "report", `#${run.issue} ${run.title}: pull request #${pr} is ready, ${why}`, { detail: `${url}\n\n${run.last_message?.slice(-1200) ?? ""}`.trim() });
    this.cleanup(run);
  }

  private async fail(run: Run, reason: string, detail?: string): Promise<void> {
    this.setStatus(run, "failed", { outcome: reason.slice(0, 200) });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run failed");
    await this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} failed: ${reason}`).catch(() => {});
    await this.openCard(run, "failed", `#${run.issue} ${run.title}: ${reason}`, { detail: detail ?? null, choices: [{ label: "retry" }, { label: "leave it" }] });
    this.cleanup(run);
  }

  /** The session stays readable for a while; the monitor lets it go, even after a restart of the daemon. */
  private cleanup(run: Run): void {
    for (const m of [this.lastTool, this.idleSince, this.nudges]) m.delete(run.id);
    if (this.cleanupDelay() === 0) void this.tidy(run);
  }

  private cleanupDelay(): number {
    return this.d.cleanupDelayMs ?? 60_000;
  }

  /** Kills a finished run's session and drops its workspace, unless a newer run on the issue works in it. */
  private async tidy(run: Run): Promise<void> {
    this.d.db.updateRun(run.id, { cleaned_at: Date.now() });
    await this.d.sessions.kill(run.session);
    const note = this.d.db.liveRuns().some((r) => r.issue === run.issue)
      ? "kept the worktree: a newer run on the issue works in it"
      : await this.d.workspace.release(run.issue).catch((e) => `kept: ${(e as Error).message}`);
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

    if (card.kind === "failed") {
      close();
      if (a.option === 0) {
        const issue = await this.d.tracker.issue(run.issue);
        if (!issue) throw new Error(`#${run.issue} was not found`);
        await this.start(issue, "retry");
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
      await this.d.sessions.sendKeys(run.session, this.d.agent.selectKeys(a.option));
    } else if (a.text) {
      if (onScreen) await this.d.sessions.sendKeys(run.session, this.d.agent.cancelKeys());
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
    this.event(run, by, "run.stop", `#${run.issue} stopped`);
    await this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} was stopped.`).catch(() => {});
    for (const m of [this.lastTool, this.idleSince, this.nudges]) m.delete(run.id);
    await this.tidy(run);
  }

  // ---- the monitor ----

  /** A handed-over pull request is followed until it is merged or closed; then the tracker is not asked again. */
  private async follow(run: Run): Promise<void> {
    const pr = await this.d.tracker.pr(run.pr!).catch(() => null);
    if (!pr || pr.state === "open") return;
    const now = Date.now();
    if (pr.state === "merged") {
      this.d.db.updateRun(run.id, { merged_at: pr.mergedAt ?? now });
      this.event(run, "tracker", "pr.merged", `pull request #${pr.number} merged`);
    } else {
      this.d.db.updateRun(run.id, { pr_closed_at: now });
      this.event(run, "tracker", "pr.closed", `pull request #${pr.number} closed without merging`);
    }
    this.d.changed();
  }

  /** What hooks cannot tell: a session that died (it is resumed, up to a limit), one held on a prompt, a turn left idle, checks that finished, a pull request that merged. */
  async monitor(): Promise<void> {
    const sessions = await this.d.sessions.list();
    const now = Date.now();
    for (const run of this.d.db.uncleanedRuns()) if (now - (run.ended_at ?? 0) >= this.cleanupDelay()) await this.tidy(run);
    for (const run of this.d.db.liveRuns()) {
      if (this.launching.has(run.id)) continue;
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
      if (run.status === "checking" && run.pr) {
        await this.verify(run, run.pr);
      } else if (run.status === "idle" && !open.length && now - (this.idleSince.get(run.id) ?? run.last_event_at) >= IDLE_CARD_MS) {
        const text = run.last_message ?? "";
        await this.openCard(run, "idle", firstLine(text) || "the agent stopped without saying it is done", { detail: text.slice(-1500) || null });
      } else if (!open.length && ((run.status === "starting" && now - run.started_at >= START_QUIET_MS) || (run.status === "working" && now - run.last_event_at >= WORK_QUIET_MS))) {
        const screen = await this.d.sessions.capture(run.session, 40);
        const choices = screenChoices(screen);
        if (choices.length) {
          this.setStatus(run, "waiting");
          await this.openCard(run, "screen", "the session is held on a prompt", { detail: screenExcerpt(screen), choices });
        }
      }
    }
    if (now - this.followedAt >= (this.d.followEveryMs ?? 180_000)) {
      this.followedAt = now;
      for (const run of this.d.db.followedRuns()) await this.follow(run);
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
    for (const n of this.d.notifiers) await n.cardOpened(card, run).catch(() => {});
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
