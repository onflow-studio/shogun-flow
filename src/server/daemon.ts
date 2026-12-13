// Wiring: one daemon for every repository on the user's list. Per project: its tracker, code host,
// workspace, roles, run manager and dispatch mode. Shared: the database, the tmux socket, the
// machine guard and the cap over every project. Bound to 127.0.0.1 only.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import { AGENT_KINDS, type AgentKind, agentsInUse, makeAgents } from "../adapters/agents.ts";
import { agentKinds, baseAgent } from "../core/auto.ts";
import { type ClaudeAgent, ownerScript, sandboxFingerprint } from "../adapters/claude.ts";
import { onPath, shq } from "../adapters/exec.ts";
import { machineGauge, workCores } from "../adapters/machine.ts";
import { Phone, phoneConfig } from "../adapters/ntfy.ts";
import { Tmux } from "../adapters/tmux.ts";
import { makeCodeHost, makeTracker } from "../adapters/trackers.ts";
import { githubGate } from "../adapters/gh-backoff.ts";
import { endProcess, listProcesses } from "../adapters/processes.ts";
import { WorktreeWorkspace } from "../adapters/worktree.ts";
import { GitTrainYard } from "../adapters/train-yard.ts";
import { baseAttribution } from "../adapters/attribution.ts";
import { attributionOf } from "../core/attribution.ts";
import { LoopHealth, stuckLine } from "../core/loops.ts";
import { apart, inPass, Pass, PassCancelled, passStep } from "../core/pass.ts";
import { SleepWatch } from "../core/clock.ts";
import { deploySource, ensureDataDir, loadConfig, rolesOff } from "../config.ts";
import { Db } from "../core/db.ts";
import { HrChat, PmChat } from "../core/hr.ts";
import { emptyPlan, heldReason, partsOn, placesOf, planDispatch, shareCap, unservedPlaces, type Mode, type ProjectPlan, stuckOn } from "../core/dispatcher.ts";
import { type Account, type AccountState, accountViews, anyOpen, atCap, dispatchPool, headroomOf, nextReset, readSamples, readUsage, reported, samplesKey, used5Of, used7Of, usageChanged, usageKey, withSample } from "../core/accounts.ts";
import { bedrockSpend } from "../core/bedrock.ts";
import { SAMPLE_MS, sampleOf } from "../core/metrics.ts";
import { workerCap, workerEnv } from "../core/workers.ts";
import { pullDecision, pullTarget, rankNext, type PullInput } from "../core/pull.ts";
import { skipLabel } from "../core/dispatcher.ts";
import type { Agent, Issue } from "../core/types.ts";
import { auditIssues, issueFlags, newIssue } from "../audit.ts";
import { pmBrief } from "../whatsnext.ts";
import { DECISIONS_AT_SETTING, DECISIONS_SLOT_SETTING, DECISIONS_WINDOW_MS, decisionLines, decisionsDue, DIGEST_AT_SETTING, DIGEST_SLOT_SETTING, DIGEST_WINDOW_MS, digestDue, digestEventText, type DigestLine, type DigestStall, digestText, digestView } from "../digest.ts";
import { scoreLines } from "../core/scorecard.ts";
import { scorecardOf } from "../scorecard.ts";
import { apartFor, noteApart, TouchedCache } from "../apart.ts";
import type { Apart } from "../core/areas.ts";
import { limitLine, limitsByAgent, type LimitState } from "../core/limit.ts";
import { issueRef } from "../core/outcome.ts";
import { loadRoles, rolesAt } from "../core/roles.ts";
import { RunManager } from "../core/runs.ts";
import { aliveDaemon, balanceOf, ctoOf, homePaths, loadHome, saveHome } from "../home.ts";
import { freeHue, slugHash } from "../hues.ts";
import { envFileLaunch, envFilePath } from "../envfile.ts";
import { projectGrants } from "../grants.ts";
import { dispatchLine, eventLine, FileLog, isQuiet, type Log } from "../log.ts";
import { BUILT_IN_ROLES, GUARD_BIN, HOOK_BIN, HR_BIN, HR_PROMPT, ISSUE_BIN, packageVersion, PM_PROMPT, repoPaths, SECRET_BIN, STATUS_BIN } from "../paths.ts";
import { fileToolChecks, probeSession, SandboxProbe } from "../probe.ts";
import { SECRET_NAMES } from "../secretfiles.ts";
import { SecretStore } from "../secrets.ts";
import { serviceEnv, serviceFile } from "../service.ts";
import { autoMergeHere, isStarted, localStackHere, permissionsHere } from "../setup.ts";
import { BoardKeys, daemonToken, runSecret, TOKEN_HEADER } from "../token.ts";
import { boardLink } from "../remote.ts";
import { makeApi, type Served } from "./api.ts";
import { holdMusic } from "../music.ts";

const MONITOR_SEC = 15;
/** How often the machine is measured between dispatches. */
const MEASURE_SEC = 10;
/** How often the dispatcher asks whether a project's interval has passed. */
const TICK_SEC = 5;
/** A dispatch pass with no progress for this long is stuck: a start waits on one command (a fetch, a submodule) for minutes. */
const DISPATCH_STUCK_MS = 10 * 60_000;
/** A monitor pass with no progress for this long is stuck: longer than one command's own time limit (a minute), so a slow `gh` ends by itself first. */
const MONITOR_STUCK_MS = 90_000;
/** How often an account's windows are read from its agent's CLI (Codex) between turns. */
const WINDOWS_EVERY_MS = 5 * 60_000;
/** The tmux socket sessions live on; tests point it elsewhere. */
const TMUX_SOCKET = process.env.SHOGUN_TMUX_SOCKET || "shogun";

export interface Daemon {
  url: string;
  /** The board's address with a one-time key that lets the browser opening it in (`BoardKeys`). */
  link(): string;
  /** The projects served, with their dispatch mode and whether they were started; a new one is set up on the board first. */
  projects: Array<{ project: string; repo: string; mode: Mode; started: boolean }>;
  /** Repositories on the list that could not be served, and why. */
  problems: Array<{ repo: string; error: string }>;
  stop(): Promise<void>;
}

/** shogun-flow's own labels, for the guard (`SHOGUN_LABELS`): no command a session runs adds or takes one off. */
export function guardLabels(t: { readyLabel: string; planLabel: string; workingLabel: string; reviewLabel: string; holdLabel: string }): string {
  return [t.readyLabel, t.planLabel, t.workingLabel, t.reviewLabel, t.holdLabel].join(",");
}

/** The daemon already serving this machine, when its process is alive. */
export function runningDaemon(home?: string): { port: number; pid: number; token?: string } | null {
  return aliveDaemon(homePaths(home).daemon);
}

/** A daemon of the kind that served one repository, still running in it. */
export function oldDaemon(repo: string): { port: number; pid: number } | null {
  return aliveDaemon(repoPaths(repo).daemon);
}

export function moveHint(repo: string, old: { port: number; pid: number }): string {
  return `an older shogun-flow still serves ${repo} on port ${old.port} (pid ${old.pid}). one daemon now serves every repository: stop that one (ctrl-c in its terminal, or kill ${old.pid}), then run shogun-flow start. its runs, cards and settings move over on their own.`;
}

/** Asks a running daemon to read the list of projects again; false when it did not answer. */
export async function reloadDaemon(daemon: { port: number; token?: string }): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${daemon.port}/api/projects/reload`, { method: "POST", headers: { "content-type": "application/json", [TOKEN_HEADER]: daemon.token ?? "" }, body: "{}", signal: AbortSignal.timeout(30_000) });
    return r.ok;
  } catch {
    return false;
  }
}

/** The board's address with a one-time key the running daemon mints (`POST /api/board/key`) for the token in its file. */
export async function linkFromDaemon(daemon: { port: number; token?: string }): Promise<string> {
  const r = await fetch(`http://127.0.0.1:${daemon.port}/api/board/key`, { method: "POST", headers: { "content-type": "application/json", [TOKEN_HEADER]: daemon.token ?? "" }, body: "{}", signal: AbortSignal.timeout(30_000) });
  const body = (await r.json().catch(() => ({}))) as { key?: string; error?: string };
  if (!r.ok || !body.key) throw new Error(body.error ?? `the daemon answered ${r.status}`);
  return boardLink(`http://127.0.0.1:${daemon.port}`, body.key);
}

/** Sets (or clears, with null) the owner's note to every agent of the repository at `repo`, through the running daemon; the line it answers. */
export async function noteToDaemon(daemon: { port: number; token?: string }, repo: string, text: string | null): Promise<string> {
  const headers = { "content-type": "application/json", [TOKEN_HEADER]: daemon.token ?? "" };
  const base = `http://127.0.0.1:${daemon.port}`;
  const list = (await (await fetch(`${base}/api/projects`, { headers, signal: AbortSignal.timeout(30_000) })).json()) as { projects: Array<{ project: string; repo: string }> };
  const served = list.projects.find((p) => p.repo === repo);
  if (!served) throw new Error(`${repo} is not served: add it with shogun-flow add`);
  const r = await fetch(`${base}/api/p/${encodeURIComponent(served.project)}/notes`, { method: "POST", headers, body: JSON.stringify(text === null ? { clear: true } : { text }), signal: AbortSignal.timeout(30_000) });
  const body = (await r.json().catch(() => ({}))) as { sent?: number; skipped?: number; error?: string };
  if (!r.ok) throw new Error(body.error ?? `the daemon answered ${r.status}`);
  return text === null ? `cleared the note for ${served.project}: later sessions get none` : `noted for ${served.project}: typed into ${body.sent ?? 0} live ${body.sent === 1 ? "session" : "sessions"}${body.skipped ? `, ${body.skipped} skipped (waiting on a prompt)` : ""}; every new session is told`;
}

/**
 * What changed on this machine since the daemon last started, written to every project served: a new version
 * (`version.started`), the service installed or removed. The last ones seen are settings, so each is said once.
 */
export function noteStart(db: Db, projects: string[], now: { version: string; service: boolean }): void {
  const was = db.setting("daemon:version");
  if (was !== now.version) {
    for (const p of projects) db.addEvent(p, null, "shogun", "version.started", `shogun-flow ${now.version} started${was ? `, was ${was}` : ""}`);
    db.setSetting("daemon:version", now.version);
  }
  const service = now.service ? "installed" : "removed";
  const before = db.setting("daemon:service");
  // No service before and none now says nothing.
  if (before !== service && (before !== null || now.service)) {
    for (const p of projects) db.addEvent(p, null, "shogun", `service.${service}`, now.service ? "shogun-flow starts at login now" : "shogun-flow no longer starts at login");
    db.setSetting("daemon:service", service);
  }
}

/** `log`: where the daemon's lines go (`log.ts`); the home's `daemon.log` without it, or nothing (`noLog`) in a test. */
export async function startDaemon(opts: { home?: string; port?: number; log?: Log } = {}): Promise<Daemon> {
  const homeFiles = homePaths(opts.home);
  const home = () => loadHome(homeFiles.home);
  const db = new Db(homeFiles.db);
  // Every event written is a line in the log too, but the agent's chatter: one place, every decision.
  const log = opts.log ?? new FileLog(homeFiles.log);
  // The roles on events (`on deploy.failed`) hang here too, once the projects are served (below).
  let onEventRoles: ((project: string, runId: string | null, actor: string, type: string, summary: string) => void) | null = null;
  db.onEvent = (project, runId, actor, type, summary) => {
    const text = eventLine(project, runId, actor, type, summary);
    if (text) log.line(text);
    onEventRoles?.(project, runId, actor, type, summary);
  };
  const secrets = new SecretStore(homeFiles.secrets);
  const token = daemonToken(homeFiles.token);
  // The one-time keys that let a browser in: the API swaps one for the cookie, and `link` mints one in process.
  const keys = new BoardKeys();
  const sessions = new Tmux(TMUX_SOCKET);
  const agents = makeAgents();
  const node = shq(process.execPath);
  const gauge = await machineGauge();
  const cores = await workCores();
  const startedAt = Date.now();
  /** The port the board listens on once it does, the configured one before: no run's range of ports may hold it (`portRange`). */
  let boardPort: number | null = null;
  // Proven again only when what decides it changed: the sandbox settings with every Claude Code project's hosts among them,
  // and whether one of them opens its local stack here, which the probe then proves in the opened sandbox.
  const claudeServed = () => [...served.values()].filter((s) => agentsInUse(s.config.agent.kind, s.roles()).includes("claude"));
  const stackOpen = () => claudeServed().some((s) => localStackHere(db, s.project, s.config));
  const probe = new SandboxProbe(db, {
    sandbox: () => sandboxFingerprint(claudeServed().flatMap((s) => s.config.agent.hosts ?? []), stackOpen()),
    localStack: stackOpen,
    files: () => fileToolChecks(`${node} ${shq(GUARD_BIN)}`),
  });

  // ---- live updates ----
  const listeners = new Set<() => void>();
  let pending: NodeJS.Timeout | null = null;
  const changed = () => {
    pending ??= setTimeout(() => {
      pending = null;
      for (const l of listeners) l();
    }, 100);
  };

  // ---- projects ----
  const served = new Map<string, Served & { wasHolding: boolean; dispatchedAt: number }>();
  // A role on the event starts in that project; the writer never waits for it.
  onEventRoles = (project, runId, actor, type, summary) => {
    for (const s of served.values()) {
      if (s.project !== project) continue;
      void s.runs.onEvent({ runId, actor, type, summary }).catch((e: Error) => log.error(`a role on ${type} did not start: ${e.message}`, e));
    }
  };
  let problems: Array<{ repo: string; error: string }> = [];
  const mode = (project: string): Mode => (db.setting(`${project}:mode`) === "live" ? "live" : "dry");
  const limits = (p: Served) => ({ maxCpuBusy: p.config.dispatch.maxCpuBusy, maxLoadPerCore: p.config.dispatch.maxLoadPerCore, minFreeMemory: p.config.dispatch.minFreeMemory });
  /** What the score knows of an account: its usage, the live runs on it over every project, its samples. */
  const accountState = (name: string): AccountState => {
    const spend = home().accounts.find((a) => a.name === name)?.provider === "bedrock" ? bedrockSpend(db.bedrockTokens(name), Date.now()) : null;
    return { usage: readUsage(db.setting(usageKey(name))), live: db.liveRuns().filter((r) => r.account === name).length, samples: readSamples(db.setting(samplesKey(name))), spent: spend?.spent, burnPerDay: spend?.burnPerDay, unknownSpend: spend?.unknown };
  };
  /**
   * The usage limit a project's agent is stopped on, from every served project's runs: the limit is the
   * account's, so one project's sessions hitting it holds every project on that agent. With a pool of
   * accounts for the agent, the verdicts (`ok`, `pacing`, `full`, `busy`, `held`) say it instead: a run
   * that hit the limit moved on and new runs take the account the score picks, so the agent is stopped
   * only while no account is open and none is merely busy (every one full or held), with the earliest
   * reset among them; a pool at its cap of live runs is at work, not stalled (`dispatchHold`). Null when none.
   */
  /** The agent kinds the project's builders may take (`agentKinds`): the configured one, or under `auto` every agent with an account, the base one first. */
  const buildKinds = (p: Served): string[] => agentKinds(p.config.agent.kind, "build", AGENT_KINDS);
  const limitOf = (p: Served): LimitState | null => {
    const kinds = buildKinds(p);
    const byAgent = limitsByAgent([...served.values()].flatMap((s) => s.runs.limits()));
    const now = Date.now();
    const balance = balanceOf(home());
    const pool = dispatchPool(home().accounts, accountState, kinds, now, balance);
    // No pool (or only Bedrock credit that is spent): the runs are on the owner's own login of the base agent, and its limit is the hold.
    if (!pool.length) return byAgent.get(baseAgent(p.config.agent.kind)) ?? null;
    if (anyOpen(pool, accountState, kinds, now, balance) || atCap(pool, accountState, kinds, now, balance)) return null;
    const l = kinds.map((k) => byAgent.get(k)).find((x) => x) ?? null;
    const named = kinds.join(" or ");
    return l ?? { agent: named, what: `every ${named} account is full or at its limit`, resetsAt: nextReset(pool, accountState, kinds, now, balance), account: null, since: now, runs: 0 };
  };
  /** Why nothing new starts for the project's agent: its limit's line, or a pool whose every account is at its cap of live runs. Null when something may. */
  const dispatchHold = (p: Served, now: number): string | null => {
    const l = limitOf(p);
    if (l) return limitLine(l, now);
    const kinds = buildKinds(p);
    const pool = dispatchPool(home().accounts, accountState, kinds, now, balanceOf(home()));
    return pool.length && atCap(pool, accountState, kinds, now, balanceOf(home())) ? `every ${kinds.join(" or ")} account is at its cap of live runs (a weight on the Machine page takes more)` : null;
  };
  /**
   * An account's windows read from its agent's own CLI (Codex's app-server, with the account's home;
   * an agent without `rateLimits` is measured from its sessions' status lines alone): from the monitor
   * loop every `WINDOWS_EVERY_MS`, and at once after each turn of a run on it (`force`). One read at a
   * time per account. The reading replaces the usage kept and leaves one sample for the burn rate.
   */
  const windowsReadAt = new Map<string, number>();
  const windowsReading = new Set<string>();
  const readWindows = async (a: Account, now: number, force = false): Promise<void> => {
    const agent = (agents as Record<string, Agent | undefined>)[a.agent];
    if (!agent?.rateLimits || windowsReading.has(a.name)) return;
    if (!force && now - (windowsReadAt.get(a.name) ?? 0) < WINDOWS_EVERY_MS) return;
    windowsReading.add(a.name);
    windowsReadAt.set(a.name, now);
    try {
      const report = await agent.rateLimits(a);
      if (!report) return;
      const at = Date.now();
      const before = readUsage(db.setting(usageKey(a.name)));
      const after = reported(before, at, report, "agent");
      db.setSetting(usageKey(a.name), JSON.stringify(after));
      db.usageSample(a.name, at, after.fiveHour.used, after.sevenDay.used);
      if (usageChanged(before, after)) changed();
    } catch (e) {
      log.error(`account ${a.name}: its windows could not be read`, e);
    } finally {
      windowsReading.delete(a.name);
    }
  };
  /** A project's issues with a live run: those that hold a place, and those whose runs all wait for the owner, which hold none. */
  const places = (p: Served) => placesOf(db.liveRuns(p.project), db.waitingRuns(p.project));
  /** Places a project holds: one per issue with a live run at work, and one per start still preparing. */
  const holds = (p: Served) => places(p).held.length + p.runs.startsInProgress();
  const unserved = () => {
    const waiting = new Set(db.waitingRuns().map((r) => r.id));
    return unservedPlaces(db.liveRuns().filter((r) => !waiting.has(r.id)), new Set([...served.values()].map((p) => p.project)));
  };
  const holdsAll = () => [...served.values()].reduce((n, p) => n + holds(p), 0) + unserved();
  let dispatching = false;
  /** The latest dispatch pass: one the watchdog gave up on never clears the guard of the pass after it. */
  let dispatchPass = 0;
  /** The machine's last wake from a sleep, for the status line. */
  let woke: { at: number; ms: number } | null = null;
  /** The last dispatch pass's line in the log: a pass that found the same writes nothing. */
  let lastDispatch = "";

  async function serveProject(repo: string): Promise<void> {
    const old = oldDaemon(repo);
    if (old) throw new Error(moveHint(repo, old));
    if (!existsSync(repo)) throw new Error("the folder is gone: shogun-flow remove it, or put it back");
    const { config, exists } = loadConfig(repo);
    // How agents may act may still be unset (a repository added from the board): its setup page asks, and nothing starts before.
    if (!exists) throw new Error(`not set up: run shogun-flow init in ${repo}`);
    const paths = repoPaths(repo);
    ensureDataDir(repo);
    const tracker = makeTracker(repo, config, secrets);
    const codeHost = makeCodeHost(repo, config);
    const info = await codeHost.repoInfo();
    const project = info.slug;
    const twin = [...served.values()].find((p) => p.project === project && p.repo !== repo);
    if (twin) throw new Error(`${project} is served already, from ${twin.repo}`);
    // A repository's own database from before is brought in once, then left where it is.
    if (existsSync(paths.db)) {
      const moved = db.importFrom(paths.db, project);
      if (moved) db.addEvent(project, null, "shogun", "import", `moved ${moved.runs} runs, ${moved.cards} cards and ${moved.events} events in from ${paths.db}`);
    }
    const baseBranch = config.workspace.baseBranch ?? info.baseBranch;
    const roles = () => loadRoles(BUILT_IN_ROLES, paths.roles, { project: config.roles.overrides, machine: home().roles });
    const phone = new Phone(() => phoneConfig(home().phone, config.notify.ntfy.enabled), secrets);
    const hookCommand = (event: string) => `${node} ${shq(HOOK_BIN)} ${event}`;
    const guardCommand = `${node} ${shq(GUARD_BIN)}`;
    const statusCommand = `${node} ${shq(STATUS_BIN)}`;
    // A run's `shogun-issue`, handed the file names it never reads a body from, as the guard is handed them.
    const issueCommand = `${node} ${shq(ISSUE_BIN)} --names ${shq(JSON.stringify(SECRET_NAMES))}`;
    // A session gets the port alone, never the daemon's token; its run's own secret is a file in its folder, for the hook forwarder.
    const env = (id: string) => ({ SHOGUN_RUN_ID: id, SHOGUN_PORT_FILE: homeFiles.port, SHOGUN_BASE_BRANCH: baseBranch, SHOGUN_PROJECT: project, SHOGUN_LABELS: guardLabels(config.tracker) });
    const hookSecret = (id: string) => runSecret(token, id);
    const self: Served & { wasHolding: boolean; dispatchedAt: number } = {
      project,
      repo,
      baseBranch,
      config,
      tracker,
      codeHost,
      roles,
      rolesDir: paths.roles,
      phone,
      plan: null,
      wasHolding: false,
      dispatchedAt: 0,
      runs: new RunManager({
        db,
        project,
        baseBranch,
        processes: listProcesses,
        endProcess,
        dataDir: paths.data,
        tracker,
        codeHost,
        workspace: new WorktreeWorkspace(repo, baseBranch, paths.worktrees),
        // The merge train's own checkout, beside the worktrees and never one of them.
        yard: new GitTrainYard(repo, join(paths.data, "train")),
        agent: agents[baseAgent(config.agent.kind) as AgentKind],
        agents,
        sessions,
        notifiers: [phone],
        roles,
        rolesDirs: { repo: paths.roles, builtIn: BUILT_IN_ROLES },
        settings: () => ({ permissions: permissionsHere(db, project, config) ?? "ask", model: config.agent.model, off: rolesOff(config, roles()), merge: { ...config.merge, auto: autoMergeHere(db, project, config) }, review: config.review, hosts: config.agent.hosts, mcpServers: config.agent.mcpServers, lanes: config.dispatch.lanes, tiers: config.tiers, agent: config.agent.kind, localStack: localStackHere(db, project, config) }),
        daemonPort: () => boardPort ?? opts.port ?? home().port,
        deploySource: () => deploySource(config),
        // A run the monitor starts (a ci-fixer, a role on a trigger or a schedule) is a new start like
        // the dispatcher's: same mode, same caps (the project's and the machine's), same machine
        // guard. It waits while a dispatch runs.
        mayStart: (): boolean => !dispatching && mode(project) === "live" && holds(self) < config.dispatch.maxAgents && holdsAll() < home().maxAgents && heldReason(gauge.last(), limits(self)) === null,
        live: (): boolean => mode(project) === "live",
        // A role `when idle` runs only while the dispatcher's plan would start nothing.
        idle: (): boolean => (self.plan?.start.length ?? 0) === 0,
        // A project still on its setup page opens no task cards for the owner.
        started: (): boolean => isStarted(db, project),
        // The machine's CTO (`cto.on` in the home config), for every project; a project turns the role off to opt out.
        cto: (): boolean => ctoOf(home()).on,
        attribution: async () => attributionOf(config.agent.attribution, await baseAttribution(repo, baseBranch)),
        hookCommand,
        guardCommand,
        issueCommand,
        issueLabels: () => config.tracker,
        statusCommand,
        // A turn ended on an account: its windows are read from the agent's CLI at once, when the agent has one to ask.
        afterTurn: (run) => {
          const a = run.account ? home().accounts.find((x) => x.name === run.account) : null;
          if (a) void readWindows(a, Date.now(), true);
        },
        secretCommand: (name) => `${node} ${shq(SECRET_BIN)} ${shq(homeFiles.secrets)} ${shq(name)}`,
        envFile: () => envFileLaunch(config.agent.envFile, repo, node),
        // Each session's test runners take a share of the cores, so every agent testing at once does not take them all.
        envDefaults: () => workerEnv(workerCap(config.dispatch.testWorkers, cores, home().maxAgents)),
        // The secrets the owner grants to one blocked run: the project's own entries in the store, or its environment file.
        grants: projectGrants(secrets, project, () => (config.agent.envFile ? envFilePath(config.agent.envFile, repo) : null), node),
        // "I'll do it" on a secret card: the owner's own Claude Code in the run's worktree, whatever agent the run is.
        ownerSession: { installed: () => onPath("claude"), script: ownerScript },
        env,
        hookSecret,
        probe: (id, agent, runDir, localStack) => probe.want(id, project, agent, runDir, localStack),
        probeOutput: (id, text, toolUseId) => {
          if (probe.offer(id, text, toolUseId)) changed();
        },
        changed,
        keepRunsDays: () => config.dispatch.keepRunsDays,
        accounts: () => home().accounts,
        balance: () => balanceOf(home()),
      }),
      hr: new HrChat({
        db,
        project,
        repo,
        dataDir: paths.data,
        agent: () => agents[baseAgent(config.agent.kind) as AgentKind],
        model: () => config.agent.model,
        sessions,
        prompt: () => readFileSync(HR_PROMPT, "utf8"),
        hookCommand,
        guardCommand,
        hrCommand: `${node} ${shq(HR_BIN)}`,
        env,
        hookSecret,
        unreadable: () => (config.agent.envFile ? [envFilePath(config.agent.envFile, repo)] : []),
        changed,
      }),
      pm: new PmChat({
        db,
        project,
        repo,
        dataDir: paths.data,
        agent: () => agents[baseAgent(config.agent.kind) as AgentKind],
        model: () => config.agent.model,
        sessions,
        prompt: () => readFileSync(PM_PROMPT, "utf8"),
        // The goal, the open issues as the tracker has them now and the suggestions open, read when a session starts.
        fill: async () => {
          const t = config.tracker;
          const proposals = self.runs.proposals().map((x) => x.proposal);
          const canFile = typeof tracker.create === "function";
          try {
            const [issues, ready, next] = await Promise.all([tracker.open(), t.kind === "linear" && t.readyState ? tracker.ready() : Promise.resolve([]), tracker.next()]);
            const audit = auditIssues({ tracker: t, issues, live: db.liveRuns(project).map((r) => r.issue), ready: ready.map((i) => i.id), next: next.map((i) => i.id), canPlan: true, newIssue: newIssue(t, project) });
            const rank = JSON.parse(db.setting(`${project}:next.rank`) ?? "[]") as string[];
            return pmBrief({ goal: self.runs.goal(), issues, audit: audit.issues, next: rankNext(next, rank).map((i) => i.id), proposals, canFile, parked: t, decided: self.runs.decided() });
          } catch (e) {
            return { ...pmBrief({ goal: self.runs.goal(), issues: [], audit: [], next: [], proposals, canFile, decided: self.runs.decided() }), issues: `(the tracker did not answer: ${(e as Error).message}. say so to the owner, and talk about the goal meanwhile)` };
          }
        },
        // A turn that ends with PROPOSE lines makes suggestions, on no run.
        propose: async (message) => (await self.runs.propose(message, null)).map((p) => p.what),
        hookCommand,
        guardCommand,
        env,
        hookSecret,
        unreadable: () => (config.agent.envFile ? [envFilePath(config.agent.envFile, repo)] : []),
        changed,
      }),
    };
    served.set(repo, self);
    db.addEvent(project, null, "shogun", "project.serve", `serving ${project} from ${repo}`);
    // A label a later version uses is made in a repository set up before it: a write naming a missing label fails.
    tracker
      .setup()
      .then((made) => made.length && db.addEvent(project, null, "shogun", "tracker", `made the missing labels: ${made.join(", ")}`))
      .catch((e: Error) => db.addEvent(project, null, "shogun", "tracker.setup-failed", `could not make the missing labels: ${e.message}`));
    try {
      self.runs.closeFolders();
    } catch (e) {
      db.addEvent(project, null, "shogun", "runs.close-failed", `could not make the run folders private: ${(e as Error).message}`);
    }
  }

  /** The served projects in the order of the list, which the owner sets on the board. */
  const ordered = () => {
    const list = home().projects;
    return [...served.values()].sort((a, b) => list.indexOf(a.repo) - list.indexOf(b.repo));
  };

  /** Gives each served project without a hue the one it asks for when free, or the next free one, and keeps it on the list. */
  function keepHues(): void {
    const config = home();
    const missing = ordered().filter((p) => config.hues[p.repo] === undefined);
    if (!missing.length) return;
    for (const p of missing) config.hues[p.repo] = freeHue(config.projects.flatMap((r) => (config.hues[r] === undefined ? [] : [config.hues[r]])), slugHash(p.project));
    config.hues = Object.fromEntries(Object.entries(config.hues).filter(([r]) => config.projects.includes(r)));
    saveHome(config, homeFiles.home);
  }

  /** Serves the repositories on the list that are not served yet, and lets go of those taken off it. Runs keep going in tmux either way. */
  async function reload(): Promise<void> {
    const list = home().projects;
    for (const repo of [...served.keys()]) if (!list.includes(repo)) served.delete(repo);
    problems = problems.filter((p) => list.includes(p.repo) && !served.has(p.repo));
    for (const repo of list) {
      if (served.has(repo)) continue;
      try {
        await serveProject(repo);
        problems = problems.filter((p) => p.repo !== repo);
      } catch (e) {
        problems = [...problems.filter((p) => p.repo !== repo), { repo, error: (e as Error).message }];
      }
    }
    keepHues();
  }

  /** Serves a project again from its config: a new tracker, code host and agent. Its sessions go on in tmux. */
  async function reserve(project: string): Promise<void> {
    const p = [...served.values()].find((x) => x.project === project);
    if (!p) return;
    // The project stays served as it was until the new one is ready: a failure leaves its runs watched.
    try {
      await serveProject(p.repo);
    } catch (e) {
      problems = [...problems.filter((x) => x.repo !== p.repo), { repo: p.repo, error: (e as Error).message }];
    }
  }

  // ---- loops ----

  /** Plans every project under its own cap, shares the machine's cap between them, then starts what was given a place. */
  const pullOn = (project: string) => db.setting(`${project}:pull`) === "on";
  const rankOf = (project: string): string[] => {
    try {
      const v = JSON.parse(db.setting(`${project}:next.rank`) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  /** What the pull decides for a project, from the lists this pass read; `next` is read only when the queue is short. */
  async function pull(p: Served, ready: Issue[], toPlan: Issue[]): Promise<void> {
    const live = new Set(db.liveRuns(p.project).map((r) => r.issue));
    const queued = [...ready, ...toPlan].filter((i) => !live.has(i.id)).length;
    const target = pullTarget(p.config.dispatch.pull, p.config.dispatch.maxAgents);
    if (queued >= target) return;
    const next = await p.tracker.next();
    const canPlan = rolesAt(p.roles(), "plan", rolesOff(p.config)).length > 0;
    const input: PullInput = {
      on: true, target, queued, next, rank: rankOf(p.project), canPlan,
      planned: (i) => !issueFlags(i).includes("no-done-when"),
      exclude: [...live, ...ready.map((i) => i.id), ...toPlan.map((i) => i.id), ...next.filter((i) => skipLabel(i, p.config.tracker.skipLabels)).map((i) => i.id)],
    };
    const d = pullDecision(input);
    if (!d) return;
    await p.tracker.mark(d.issue.id, d.as, d.as === "plan" ? "shogun-flow pulled this issue from the next list to be planned: the queue was short." : "shogun-flow pulled this issue from the next list to be built: the queue was short.");
    db.addEvent(p.project, null, "dispatcher", "issues.pull", `pulled ${issueRef(d.issue.id)} to ${d.as === "plan" ? "plan" : "build"}: ${d.why}`);
  }

  const touched = new TouchedCache();
  async function dispatch(due: (p: Served & { dispatchedAt: number }) => boolean = () => true): Promise<void> {
    if (dispatching) return;
    const now = Date.now();
    const projects = [...served.values()];
    if (!projects.some(due)) return;
    dispatching = true;
    const pass = ++dispatchPass;
    try {
      passStep("measuring the machine");
      const machine = await gauge.refresh();
      const own: ProjectPlan[] = [];
      const errors = new Map<string, string>();
      const stuck = new Map<string, { unblock: Record<string, string[]>; onTheWay: Set<string> }>();
      const aparts = new Map<string, Apart | undefined>();
      for (const p of projects) {
        p.dispatchedAt = now;
        try {
          passStep(`${p.project}: reading its queue`);
          // A project with a run on it is read at its usual pace; a quiet one less often.
          if (db.liveRuns(p.project).length) p.tracker.active?.();
          const ready = await p.tracker.ready();
          const toPlan = rolesAt(p.roles(), "plan", rolesOff(p.config, p.roles())).length ? await p.tracker.toPlan() : [];
          // A start still preparing on an issue holds that issue as a live run does; the other starts hold only a place.
          const claimed = p.runs.issuesStarting();
          const starting = Math.max(0, p.runs.startsInProgress() - claimed.length);
          const unblock = p.runs.unblock();
          const lanes = p.config.dispatch.lanes.length ? { lanes: p.config.dispatch.lanes, held: await p.runs.laneHolds() } : undefined;
          // Builders kept apart: the areas the live builders are in, from their issues and what their worktrees changed.
          const building = rolesAt(p.roles(), "build").map((r) => r.name);
          const apart = await apartFor({ db, project: p.project, config: p.config.dispatch.apart, lanes: p.config.dispatch.lanes, baseBranch: p.baseBranch, ready, builders: db.liveRuns(p.project).filter((r) => building.includes(r.role)), held: [...db.liveRuns(p.project).map((r) => r.issue), ...claimed], cache: touched, now });
          aparts.set(p.project, apart);
          const plan = planDispatch({ apart, mode: mode(p.project), cap: p.config.dispatch.maxAgents, ready, toPlan, live: [...new Set([...db.liveRuns(p.project).map((r) => r.issue), ...claimed])], waiting: places(p).waiting.filter((id) => !claimed.includes(id)), skipLabels: p.config.tracker.skipLabels, starting, machine, limits: limits(p), unblock, limit: dispatchHold(p, now), lanes });
          // The pull: while the queue is short, the top of the next list joins it, one issue a pass, live only.
          if (mode(p.project) === "live" && pullOn(p.project)) await pull(p, ready, toPlan).catch((e) => db.addEvent(p.project, null, "dispatcher", "pull.error", (e as Error).message));
          // What moves on its own, as the pipeline counts it: queued, with a run, or with a pull request waiting for the owner.
          const onTheWay = new Set([...ready, ...toPlan].map((i) => i.id).concat(db.liveRuns(p.project).map((r) => r.issue), db.followedRuns(p.project).map((r) => r.issue)));
          stuck.set(p.project, { unblock, onTheWay });
          own.push({ project: p.project, live: holds(p), plan, unblock });
        } catch (e) {
          if (e instanceof PassCancelled) throw e;
          // It starts nothing, but its live runs still count against the machine's cap.
          errors.set(p.project, (e as Error).message);
          log.error(`dispatch: ${p.project}`, e);
          own.push({ project: p.project, live: holds(p), plan: emptyPlan(mode(p.project)) });
        }
      }
      // What projects not served hold leaves fewer places for the rest.
      const shared = shareCap(home().maxAgents, [...own, { project: "", live: unserved(), plan: emptyPlan("dry") }]);
      // One line for the pass, when it starts something or finds a different reason not to than the last one.
      const seen = projects.flatMap((p) => (shared.get(p.project) ? [{ project: p.project, plan: shared.get(p.project)!, live: holds(p), waiting: places(p).waiting.length, cap: p.config.dispatch.maxAgents, error: errors.get(p.project) ?? null }] : []));
      const line = dispatchLine(seen);
      if (line !== lastDispatch || seen.some((s) => s.plan.mode === "live" && s.plan.start.length)) log.line(line);
      lastDispatch = line;
      for (const p of projects) {
        const next = shared.get(p.project);
        if (!next) continue;
        p.plan = { ...next, at: now, error: errors.get(p.project) ?? null };
        noteApart(db, p.project, next, aparts.get(p.project), now);
        // Only new starts are held: nothing here touches a session that already runs.
        const holding = next.mode === "live" && next.held !== null && next.waiting.some((w) => w.wait?.now.kind === "hold");
        if (holding && !p.wasHolding) db.addEvent(p.project, null, "dispatcher", "dispatch.held", next.held!);
        if (!holding && p.wasHolding) db.addEvent(p.project, null, "dispatcher", "dispatch.resumed", "the machine has room again");
        p.wasHolding = holding;
      }
      for (const p of projects) {
        const next = shared.get(p.project);
        if (next?.mode !== "live") continue;
        for (const issue of next.start) {
          passStep(`${p.project}: starting ${issueRef(issue.id)}`);
          await (next.planning.includes(issue.id) ? p.runs.plan(issue, "dispatcher") : p.runs.start(issue, "dispatcher")).catch((e) => {
            db.addEvent(p.project, null, "dispatcher", "start.error", `${issueRef(issue.id)}: ${(e as Error).message}`);
            log.error(`start: ${p.project} ${issueRef(issue.id)}`, e);
          });
        }
        // A ready issue stuck on blockers nobody queued is the owner's question, asked once from the inbox.
        const seen = stuck.get(p.project);
        passStep(`${p.project}: its stuck issues, parts and blockers`);
        if (seen) await p.runs.stuck(stuckOn(next, seen.onTheWay, seen.unblock), now).catch((e) => db.addEvent(p.project, null, "dispatcher", "stuck.error", (e as Error).message));
        // The parts of an issue the owner queued are queued with it: to build when written up, else to plan.
        if (seen) {
          const canPlan = rolesAt(p.roles(), "plan", rolesOff(p.config, p.roles())).length > 0;
          const queueAs = (part: Issue) => (skipLabel(part, [...p.config.tracker.skipLabels, p.config.tracker.holdLabel]) ? null : canPlan && issueFlags(part).includes("no-done-when") ? "plan" : "ready");
          await p.runs.queueParts(partsOn(next, seen.onTheWay), queueAs).catch((e) => db.addEvent(p.project, null, "dispatcher", "parts.error", (e as Error).message));
          // What an issue shogun-flow parked waits for is queued too, the same way, when nobody did.
          await p.runs.queueBlockers(seen.onTheWay, queueAs).catch((e) => db.addEvent(p.project, null, "dispatcher", "blockers.error", (e as Error).message));
        }
      }
    } catch (e) {
      if (!(e instanceof PassCancelled)) log.error("dispatch", e);
      throw e;
    } finally {
      if (pass === dispatchPass) dispatching = false;
      changed();
    }
  }

  /**
   * The sandbox probe in a throwaway session, when one is due (`SandboxProbe.due`) or the owner asked (`force`): for `project`, or
   * the first project whose roles run on Claude Code, with its sandbox settings.
   */
  const probeEagerly = (project?: string, force = false) => {
    if (force ? probe.running() : !probe.due()) return;
    const p = [...served.values()].find((s) => (!project || s.project === project) && agentsInUse(s.config.agent.kind, s.roles()).includes("claude"));
    if (!p) return;
    const data = repoPaths(p.repo).data;
    void probe
      .eager(p.project, () =>
        probeSession({
            agent: agents.claude as ClaudeAgent,
            repo: p.repo,
            project: p.project,
            portFile: homeFiles.port,
            guardCommand: `${node} ${shq(GUARD_BIN)}`,
            permissions: permissionsHere(db, p.project, p.config) ?? "ask",
            model: p.config.agent.model ?? null,
            envFile: envFileLaunch(p.config.agent.envFile, p.repo, node),
            closedDirs: [join(data, "runs"), join(data, "hr"), join(data, "pm")],
            ...(p.config.agent.hosts?.length ? { hosts: p.config.agent.hosts } : {}),
            ...(stackOpen() ? { localStack: true } : {}),
        }),
        force,
      )
      .then(() => changed())
      .catch(() => {});
  };

  await reload();
  const file = serviceFile(serviceEnv());
  noteStart(db, [...served.values()].map((p) => p.project), { version: packageVersion(), service: !!file && existsSync(file) });
  // GitHub's calls paused on a rate limit or an outage, and going on again: once each, for every project.
  githubGate.onChange = (type, line) => {
    const first = ordered()[0];
    if (first) db.addEvent(first.project, null, "daemon", type, line);
    else log.line(line);
  };
  const monitorFailed = (project: string, e: unknown) => {
    // A pass the watchdog gave up on ends this way: the `loop.restarted` event says it.
    if (e instanceof PassCancelled) return;
    if (isQuiet(e)) return;
    db.addEvent(project, null, "monitor", "monitor.error", (e as Error).message);
    log.error(`monitor: ${project}`, e);
  };

  /** A sample at `now`: the live runs over every served project, the places each project holds, the hour's merges and cards, the gauge's last reading, each account's headroom. */
  const sample = (now: number): void => {
    const projects = [...served.values()].map((p) => p.project);
    const agents = projects.reduce((n, p) => n + db.liveRuns(p).filter((r) => r.status !== "waiting" && r.status !== "idle").length, 0);
    const counts = db.countsSince(now - 3_600_000, now);
    const headroom = Object.fromEntries(home().accounts.map((a) => [a.name, headroomOf(readUsage(db.setting(usageKey(a.name))), now)]));
    // The places each project holds under its own cap, counted as dispatch counts them (`holds`).
    const own = Object.fromEntries([...served.values()].map((p) => [p.project, holds(p)]));
    db.sample(sampleOf({ ts: now, agents, ...counts, machine: gauge.last(), headroom, projects: own }));
    // Each account's windows and live runs as they stand: the burn one run spends per hour is read from them (`observedBurn`).
    for (const a of home().accounts) {
      const { usage, live, samples } = accountState(a.name);
      db.setSetting(samplesKey(a.name), JSON.stringify(withSample(samples ?? [], { at: now, used5: used5Of(usage, now), used7: used7Of(usage, now), live })));
    }
  };
  /**
   * The digest (`src/digest.ts`): at each of the machine's digest times, the window since the last
   * digest (12 hours at most) over every served project, as lines: one `digest` event under the first
   * project (the board's Home reads the latest across projects), one message to the phone. Nothing
   * is written or sent when nothing shipped, nothing is stuck and nothing waits.
   *
   * Once a day, at the last of those times, the decisions the CTO made for the owner since the last
   * list go the same way (`decisionLines`): at the foot of that digest, or on their own (a
   * `cto.digest` event, one message) when the full digest is off or had nothing to say.
   */
  const sendDigest = async (now: number): Promise<void> => {
    const config = home().digest;
    const slot = digestDue(config, new Date(now), db.setting(DIGEST_SLOT_SETTING));
    const listSlot = decisionsDue(ctoOf(home()), config.at, new Date(now), db.setting(DECISIONS_SLOT_SETTING));
    if (!slot && !listSlot) return;
    if (slot) db.setSetting(DIGEST_SLOT_SETTING, slot);
    if (listSlot) db.setSetting(DECISIONS_SLOT_SETTING, listSlot);
    const projects = [...served.values()];
    const first = projects[0];
    if (!first) return;
    const names = projects.map((p) => p.project);
    const short = (project: string) => project.slice(project.indexOf("/") + 1);
    let decided: DigestLine[] = [];
    if (listSlot) {
      const from = Math.max(Number(db.setting(DECISIONS_AT_SETTING) ?? 0), now - DECISIONS_WINDOW_MS);
      decided = decisionLines(db.decisions(names, { since: from, limit: 50 }).map((c) => ({ id: c.id, project: c.project, line: c.cto?.line ?? c.question })), short);
      db.setSetting(DECISIONS_AT_SETTING, String(now));
    }
    const send = async (type: "digest" | "cto.digest", lines: DigestLine[]): Promise<void> => {
      db.addEvent(first.project, null, "digest", type, digestEventText({ lines }), now);
      changed();
      try {
        await new Phone(() => phoneConfig(home().phone), secrets).digest(digestText({ lines }));
      } catch (e) {
        db.addEvent(first.project, null, "digest", "digest.failed", `the digest was not sent to the phone: ${(e as Error).message}`.slice(0, 300));
      }
    };
    if (!slot) {
      if (decided.length) await send("cto.digest", decided);
      return;
    }
    const since = Math.max(Number(db.setting(DIGEST_AT_SETTING) ?? 0), now - DIGEST_WINDOW_MS);
    const stalls: DigestStall[] = [];
    for (const p of projects) {
      // A project still on its setup page is not live yet: nothing of it is stuck.
      if (!isStarted(db, p.project)) continue;
      const limit = limitOf(p);
      if (limit) stalls.push({ project: p.project, reason: limitLine(limit, now) });
      if (p.plan?.held) stalls.push({ project: p.project, reason: p.plan.held });
      for (const park of p.runs.parks(now)) stalls.push({ project: p.project, reason: park.line });
    }
    const usage = (name: string) => readUsage(db.setting(usageKey(name)));
    const digest = digestView({
      since,
      now,
      events: db.eventsBetween(names, since, now),
      cards: db.openCards().filter((c) => names.includes(c.project)),
      stalls,
      accounts: accountViews(home().accounts, usage, (name) => db.liveRuns().filter((r) => r.account === name).length, now, undefined, (name) => readSamples(db.setting(samplesKey(name))), balanceOf(home()), (name) => bedrockSpend(db.bedrockTokens(name), now)),
      name: short,
    });
    db.setSetting(DIGEST_AT_SETTING, String(now));
    // The day's score at the digest's foot: what reached the owner, what did not, what merged (`scoreLines`).
    const score = digest ? scoreLines(scorecardOf(db, { projects: names, cap: home().maxAgents, caps: projects.map((p) => ({ project: p.project, cap: p.config.dispatch.maxAgents })), now })).map((text) => ({ text })) : [];
    if (digest) await send("digest", [...digest.lines, ...score, ...decided]);
    else if (decided.length) await send("cto.digest", decided);
  };

  const sleep = new SleepWatch(MONITOR_SEC * 1000, Date.now(), performance.now(), startedAt);
  // Each loop says when it ticked and when its work finished; the watchdog starts one again whose work never did.
  const health = new LoopHealth();
  // A dispatch pass awaits its starts (a worktree, the agent's readiness, the claim), where one command may take minutes.
  health.add("dispatch", TICK_SEC * 1000, DISPATCH_STUCK_MS);
  health.add("monitor", MONITOR_SEC * 1000, MONITOR_STUCK_MS);
  health.add("gauge", MEASURE_SEC * 1000);
  const timers = new Map<string, NodeJS.Timeout>();
  /** Each loop's pass at work (`src/core/pass.ts`): what the watchdog cancels. */
  const passes = new Map<string, Pass>();
  const everyProject = () => Promise.all([...served.values()].map((p) => p.runs.monitor().catch((e) => monitorFailed(p.project, e))));
  const loopWork: Record<string, () => Promise<unknown>> = {
    dispatch: () => dispatch((p) => Date.now() - p.dispatchedAt >= p.config.dispatch.intervalSec * 1000),
    monitor: async () => {
      const now = Date.now();
      const slept = sleep.tick(now);
      if (slept !== null) {
        woke = { at: now, ms: slept };
        for (const p of served.values()) p.runs.woke(now, slept);
        apart(() => void dispatch());
      }
      await everyProject();
      passStep("the chats, the accounts' windows and the sandbox probe");
      // What the pass starts and does not wait for is not its own (`apart`): cancelling the pass leaves it alone.
      apart(() => {
        for (const p of served.values()) for (const chat of [p.hr, p.pm]) void chat?.endIfIdle().catch((e) => log.error(`${chat.kind}: ${p.project}`, e));
        // The accounts' windows from the agents that can be asked (Codex), paced; not awaited, so a slow CLI never holds the pass.
        for (const a of home().accounts) void readWindows(a, now);
        probe.collect();
        probeEagerly();
      });
    },
    gauge: () =>
      gauge.refresh().catch((e) => {
        if (e instanceof PassCancelled) throw e;
        log.error("machine gauge", e);
      }),
  };
  const everyMs: Record<string, number> = { dispatch: TICK_SEC * 1000, monitor: MONITOR_SEC * 1000, gauge: MEASURE_SEC * 1000 };
  /** One pass of a loop, unless one is still at work; `work` is the loop's own unless given. */
  const runPass = (name: string, work: () => Promise<unknown> = loopWork[name]!) => {
    // One pass at a time: two monitors side by side judge one session from lists read at different moments. A slow pass is waited for; one that stopped moving is the watchdog's.
    if (health.busy(name)) return;
    health.tick(name, Date.now());
    // Its steps and the commands it waits for are the loop's progress, and its signal reaches them.
    const pass = new Pass(name, (step) => health.progress(name, Date.now(), step));
    passes.set(name, pass);
    void inPass(pass, work)
      .catch(() => {})
      .finally(() => {
        pass.end();
        // A pass the watchdog gave up on that ends later says nothing of the loop started since.
        if (passes.get(name) !== pass) return;
        passes.delete(name);
        health.done(name, Date.now());
      });
  };
  const startLoop = (name: string) => {
    timers.set(
      name,
      setInterval(() => runPass(name), everyMs[name]),
    );
  };
  for (const name of Object.keys(loopWork)) startLoop(name);
  // The watchdog: a loop whose pass has made no progress in its stuck time is cancelled and started again, and the board is told what it stood on.
  timers.set(
    "watchdog",
    setInterval(() => {
      const now = Date.now();
      for (const l of health.stuck(now)) {
        // Cancelled before anything starts again: its commands are killed, its requests dropped, and what is left of it ends at its next step,
        // well before the loop's next tick, a whole interval from here. So no two passes of a loop work side by side.
        const pass = passes.get(l.name);
        const line = stuckLine(l, now, pass?.waiting(now));
        passes.delete(l.name);
        pass?.cancel();
        clearInterval(timers.get(l.name));
        if (l.name === "dispatch") dispatching = false;
        health.restarted(l.name, now);
        startLoop(l.name);
        const first = ordered()[0];
        if (first) db.addEvent(first.project, null, "daemon", "loop.restarted", line);
        log.line(`loop ${l.name} restarted: ${line}`);
      }
      void sendDigest(now).catch((e) => log.error("digest", e));
    }, MONITOR_SEC * 1000),
  );
  // One sample of the machine for Status's graphs: what the daemon already knows, nothing measured for it.
  timers.set(
    "sample",
    setInterval(() => {
      try {
        sample(Date.now());
      } catch (e) {
        log.error("metrics sample", e);
      }
    }, SAMPLE_MS),
  );
  void dispatch().catch(() => {});
  // The first look at the runs is the monitor loop's first pass: its next tick waits for it.
  runPass("monitor", everyProject);

  // ---- API ----
  const app = makeApi({
    db,
    keys,
    port: () => port,
    music: (hold) =>
      holdMusic(hold).catch((e: Error) => {
        log.error(`Radio Flow ${hold ? "hold" : "release"}`, e);
        return false;
      }),
    token,
    woke: () => woke,
    limit: limitOf,
    sessions,
    projects: ordered,
    problems: () => problems,
    mode,
    setMode: (project, next) => db.setSetting(`${project}:mode`, next),
    machine: (p) => ({ ...gauge.last(), limits: limits(p) }),
    maxAgents: () => home().maxAgents,
    home,
    saveHome: (config) => saveHome(config, homeFiles.home),
    homeDir: homeFiles.home,
    reserve: async (project) => {
      await reserve(project);
      void dispatch();
    },
    secrets,
    dispatch: () => dispatch(),
    reload: async () => {
      await reload();
      void dispatch();
    },
    changed,
    probe: { running: () => probe.running(), now: (project, force) => probeEagerly(project, force) },
    listeners,
    devOrigin: process.env.SHOGUN_DEV_ORIGIN,
    startedAt,
    loops: () => health.view(),
  });

  // ---- serve ----
  const { server, port } = await listen(app, opts.port ?? home().port);
  boardPort = port;
  writeFileSync(homeFiles.daemon, JSON.stringify({ port, pid: process.pid, token }), { mode: 0o600 });
  chmodSync(homeFiles.daemon, 0o600);
  writeFileSync(homeFiles.port, JSON.stringify({ port }));
  // With the port written, the probe can try it: proven before any run.
  probeEagerly();
  // The banner, once per start: the version, the port, what is served and how, and what could not be.
  log.line(
    [`started shogun-flow ${packageVersion()} on port ${port} (pid ${process.pid}), from ${homeFiles.home}`, ...ordered().map((p) => `${p.project}: ${!isStarted(db, p.project) ? "being set up" : mode(p.project)}, from ${p.repo}`), ...problems.map((p) => `not served: ${p.repo}: ${p.error}`)].join("\n"),
  );

  return {
    url: `http://127.0.0.1:${port}`,
    link: () => boardLink(`http://127.0.0.1:${port}`, keys.mint().key),
    projects: ordered().map((p) => ({ project: p.project, repo: p.repo, mode: mode(p.project), started: isStarted(db, p.project) })),
    problems,
    stop: async () => {
      log.line(`stopped (pid ${process.pid}); agent sessions go on in tmux`);
      for (const t of timers.values()) clearInterval(t);
      if (pending) clearTimeout(pending);
      rmSync(homeFiles.daemon, { force: true });
      rmSync(homeFiles.port, { force: true });
      // An open board holds its live updates open forever: close waits for every connection, so drop them.
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      if ("closeAllConnections" in server) server.closeAllConnections();
      await closed;
    },
  };
}

/** Listens on 127.0.0.1, taking the next free port when the configured one is in use. */
async function listen(app: Hono, first: number): Promise<{ server: ReturnType<typeof serve>; port: number }> {
  for (let port = first; port < first + 20; port++) {
    const server = await new Promise<ReturnType<typeof serve> | null>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
      s.once("listening", () => resolve(s));
      s.once("error", (e: NodeJS.ErrnoException) => (e.code === "EADDRINUSE" ? resolve(null) : reject(e)));
    });
    if (server) return { server, port };
  }
  throw new Error(`no free port between ${first} and ${first + 19}`);
}
