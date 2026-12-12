// The API the board talks to, scoped by project: `/api/projects`, then `/api/p/:project/...`
// for one project's state, runs, cards and settings. The inbox, the live updates and the hooks
// span every project. Nothing here reads a run or a card of another project than the one asked for.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, normalize, sep } from "node:path";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { isKind, summaryOf } from "../activity.ts";
import { AGENT_CHOICES, agentsInUse } from "../adapters/agents.ts";
import { auditIssues, type AuditPull, type IssueAudit, issueFlags, newIssue } from "../audit.ts";
import { type PlanInput, planView } from "../plan.ts";
import { whatsNextView } from "../whatsnext.ts";
import { pullLine, pullTarget, rankNext, type PullInput } from "../core/pull.ts";
import { parseWait } from "../core/park.ts";
import { BY_HAND, GRANT, namesText, SKIP_SECRET } from "../core/grants.ts";
import { allowable, allowLabel, closedHost, hostOfChoice } from "../core/hosts.ts";
import { BODY_MAX, type IssueProposal, TITLE_MAX } from "../core/proposals.ts";
import { HUMAN_TASK } from "../core/tasks.ts";
import { exec } from "../adapters/exec.ts";
import type { LinearTracker } from "../adapters/linear.ts";
import { Phone, phoneConfig, phoneSetUp } from "../adapters/ntfy.ts";
import { makeCodeHost, makeTracker } from "../adapters/trackers.ts";
import { runChecks, type Check, type Run } from "../checks.ts";
import { ConfigSchema, deploySource, ensureDataDir, loadConfig, roleSwitchPatch, rolesOff, saveConfig, type Config } from "../config.ts";
import { defaultEnvFile, editEnvFile, envFilePath, envFileView, envNameProblem, envValueProblem, tildePath } from "../envfile.ts";
import type { Db } from "../core/db.ts";
import { placesOf, type DispatchPlan, type Machine, type MachineLimits, type Mode } from "../core/dispatcher.ts";
import { checkRole, HR_PREFIX, lineDiff, OWNERS_SETTINGS, ownersRole, ownersSettings, PM_PREFIX, settingPatch, type Chat, type HrChat, type PmChat } from "../core/hr.ts";
import type { RuleProposal } from "../core/learn.ts";
import { isOn, parseRole, rolesAt, triggerText, type Role } from "../core/roles.ts";
import { decisionsView } from "../core/cto.ts";
import { DEPLOY_WINDOW_MS, liveMedian, shipWords } from "../core/deploys.ts";
import { BLOCKED_CHOICES, ISSUE_LIST_MAX, type MergeItem, type RunManager } from "../core/runs.ts";
import { endingOf, issueRef } from "../core/outcome.ts";
import { LIVE, MERGE_QUEUED, noAnswer, type Card, type CodeHost, type Issue, type Run as RunRow, type Sessions, type Tracker } from "../core/types.ts";
import { addProject, aliveDaemon, balanceOf, ctoOf, homeDir, homePaths, HomeConfigSchema, type HomeConfig, loginFolders, reorderProjects } from "../home.ts";
import { tailLog } from "../log.ts";
import { teamName } from "../teams.ts";
import { slugHash } from "../hues.ts";
import { BUILT_IN_ROLES, EXAMPLE_ROLES, repoPaths, WEB_DIR } from "../paths.ts";
import { addExample, listExamples } from "../examples.ts";
import { cached, cloneDir, cloneMatches, cloneSlug, expandPath, ghProblem, githubOwners, gitKind, insideHome, parseRepoQuery, realish, scanClones, scanRoots, searchRepos, SLUG, type GhRun, type GithubOwner, type GithubRepo } from "../repos.ts";
import { lastProbe, probeCheck } from "../probe.ts";
import { ignoredSecrets } from "../secretfiles.ts";
import { isSecretName, type SecretStore } from "../secrets.ts";
import { attentionView, combinePipelines, homeSentence, workingSentence, projectLine, projectPipeline, projectPulse, type PulseInput } from "../attention.ts";
import { AGENT_ID, signedUrl, createAgent, issueText, syncAgent, jarvisBrief, jarvisGreeting, jarvisInstructions } from "../jarvis.ts";
import { Confirmations, runTool, TOOLS, toolsHash, type ToolCtx } from "../jarvis-tools/index.ts";
import { notByVoice, permissionWords } from "../jarvis-tools/types.ts";
import { jarvisAlerts } from "../jarvis-alerts.ts";
import { mentionsIn } from "../jarvis-mentions.ts";
import { plainText } from "../jarvis-tools/issue.ts";
import { withoutPrompt } from "../jarvis-tools/runs.ts";
import { CATCHUP_WINDOW_MS, type CatchUp, jarvisCatchUp, LAST_TALK } from "../jarvis-catchup.ts";
import { EMPTY_MEMORY, MEMORY_SETTING, memoryText, readMemory, remember } from "../jarvis-memory.ts";
import { ACCOUNT_NAME, accountViews, type AccountView, readSamples, readUsage, samplesKey, usageKey } from "../core/accounts.ts";
import { bedrockSpend } from "../core/bedrock.ts";
import { TIERS } from "../core/tiers.ts";
import type { LoopState } from "../core/loops.ts";
import { accountSeries, slices, slicesOf, windowHours } from "../core/metrics.ts";
import { DIGEST_AT, type DigestLine, digestLines, digestSlots } from "../digest.ts";
import { scorecardOf } from "../scorecard.ts";
import { limitLine, type LimitState } from "../core/limit.ts";
import { pipelineView } from "../pipeline.ts";
import { timelineView } from "../timeline.ts";
import { autoMergeHere, configHere, isStarted, localStackHere, otherDaemon, permissionsHere, setupView, unprotected, unprotectedAcknowledged, SANDBOX_ASK, UNPROTECTED_ASK } from "../setup.ts";
import { FEED_PER_RUN, FEED_TYPES, feedView, teamView } from "../team.ts";
import { chartRoles } from "../chart.ts";
import { floorView, HOUR_MS, pulseBins, pulseSince } from "../floor.ts";
import { branchExists, leaves, uncommitted } from "../uncommitted.ts";
import { serviceLine, serviceStatus, type ServiceStatus } from "../service.ts";
import { BOARD_COOKIE_DAYS, BoardKeys, ENDED_GRACE_MS, runSecret, same, tokenCookie, TOKEN_HEADER } from "../token.ts";
import { boardLinks, LOCAL_HOST, NOT_ALLOWED, REMOTE_LAST, remoteAllowed, remoteInstructions, remoteLine, type RemoteLast } from "../remote.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".png": "image/png" };

/** One repository the daemon serves. */
export interface Served {
  /** The repository's slug: every run, card and event carries it. */
  project: string;
  repo: string;
  baseBranch: string;
  config: Config;
  tracker: Tracker;
  codeHost: CodeHost;
  runs: RunManager;
  roles(): Role[];
  rolesDir: string;
  phone: Phone;
  plan: (DispatchPlan & { at: number; error: string | null }) | null;
  /** The chat with HR on the Team page. */
  hr?: HrChat;
  /** The chat with the product manager on the Plan page. */
  pm?: PmChat;
}

export interface ApiDeps {
  db: Db;
  /** The daemon's token: every request to the API carries it, or its run's secret on that run's hooks. */
  token: string;
  /** The one-time keys that let a browser in; the daemon's own, so its CLI can mint one in process. A store of the API's own when left out. */
  keys?: BoardKeys;
  /** The port the daemon listens on, for the links a key goes in; the home config's when left out. */
  port?(): number;
  sessions: Sessions;
  projects(): Served[];
  /** Repositories on the list that could not be served, and why. */
  problems(): Array<{ repo: string; error: string }>;
  mode(project: string): Mode;
  setMode(project: string, mode: Mode): void;
  machine(project: Served): Machine & { limits: MachineLimits };
  /** The cap over every project. */
  maxAgents(): number;
  /** The machine's settings, `~/.shogun/config.json`. */
  home(): HomeConfig;
  saveHome(config: HomeConfig): void;
  /** The daemon's home, `~/.shogun/` or `$SHOGUN_HOME`: where a project's environment file is made when it has none. */
  homeDir?: string;
  /** Serves a project again from its config, keeping its sessions. */
  reserve(project: string): Promise<void>;
  secrets: SecretStore;
  dispatch(): Promise<void>;
  /** Reads the list of projects again. */
  reload(): Promise<void>;
  changed(): void;
  /** The machine's sandbox probe: whether one runs now, and running one in a throwaway session for a project going live, when one is due, or with `force` whenever none runs. */
  probe?: { running(): boolean; now(project: string, force?: boolean): void };
  listeners: Set<() => void>;
  /** The board's origin while it runs from vite. */
  devOrigin?: string;
  /** Runs `gh` for the GitHub endpoints and a new project's labels; tests pass a fake. */
  gh?: GhRun;
  /** Runs the commands the checks need (git, gh, tmux, the agents); tests pass a fake. */
  run?: Run;
  /** The user's home directory: where clones are looked for, and the only place a repository may be added from. */
  userHome?: string;
  /** Whether the daemon is kept running (`shogun-flow install`); tests pass a fake. */
  service?(): Promise<ServiceStatus>;
  /** Sends the machine's test to the phone; tests pass a fake. */
  ntfyFetch?: typeof fetch;
  /** How the daemon reaches ElevenLabs for Jarvis; tests answer from memory. */
  elevenFetch?: typeof fetch;
  /** Sends a clip to OpenAI; tests answer from memory. */
  transcribeFetch?: typeof fetch;
  /** Where the built board is served from; tests pass their own. */
  webDir?: string;
  /** The example roles' folder; the package's `examples/roles/` when unset (tests point it elsewhere). */
  examplesDir?: string;
  /** When the daemon started; the time the API was made when left out. */
  startedAt?: number;
  /** The machine's last wake from a sleep, and how long it slept; null when it has not slept. */
  woke?(): { at: number; ms: number } | null;
  /** The usage limit the project's agent is stopped on, across every served project's runs; null when none. */
  limit?(project: Served): LimitState | null;
  /** The daemon's loops with their last tick (`src/core/loops.ts`), for the Machine page and `shogun-flow status`. */
  loops?(): LoopState[];
  /** Holds the owner's music for a talk with Jarvis (`holdMusic`), or lets it play again. */
  music?(hold: boolean): Promise<boolean>;
}

export function makeApi(d: ApiDeps): Hono {
  const { db } = d;
  const app = new Hono();
  const webDir = d.webDir ?? WEB_DIR;
  const build = buildId(join(webDir, "index.html"));
  const startedAt = d.startedAt ?? Date.now();
  /** The heartbeat: when the daemon last looked at the project's tracker, when it looks next, when it started, and the machine's last wake. */
  /** The usage limit the project's agent is stopped on, as the one line Home, the status line and the dispatcher say; null when none. */
  const limitOf = (p: Served, now: number) => {
    const l = d.limit?.(p) ?? null;
    return l ? { line: limitLine(l, now), since: l.since, runs: l.runs } : null;
  };
  const heartbeat = (p: Served) => ({ startedAt, lookedAt: p.plan?.at ?? null, nextAt: p.plan ? p.plan.at + p.config.dispatch.intervalSec * 1000 : null, woke: d.woke?.() ?? null, limit: limitOf(p, Date.now())?.line ?? null });

  const keys = d.keys ?? new BoardKeys();
  /** The board's cookie, with its full age: set for a key, and again on each use so a board in use keeps it. */
  const giveCookie = (c: Context) => setCookie(c, tokenCookie(c.req.header("host") ?? ""), d.token, { httpOnly: true, sameSite: "Strict", path: "/api", maxAge: BOARD_COOKIE_DAYS * 86_400 });

  // Agents run with their prompts off, so nothing but this machine's own board may talk to the
  // daemon: local Host only (DNS rebinding), the daemon's token on every request to the API (the
  // board's in its cookie, set only for a one-time key; the CLI's in the header; a session's hooks
  // carry their run's secret instead, good for that run only), no request a browser marks as coming
  // from another site, same origin on every method, JSON bodies only (no form posts).
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    // A local Host as always; through the owner's proxy (`remote` on, the host on the list, an allowed identity in the proxy's header) the same guard follows.
    const from = remoteAllowed(host, (name) => c.req.header(name), d.home().remote);
    if (!from.ok) return c.json({ error: NOT_ALLOWED }, 403);
    if (!from.local && c.req.path.startsWith("/api/")) noteRemoteUse(from.identity);
    const site = c.req.header("sec-fetch-site");
    if (c.req.path.startsWith("/api/") && site && site !== "same-origin" && site !== "none") return c.json({ error: NOT_ALLOWED }, 403);
    const origin = c.req.header("origin");
    if (origin && origin !== `http://${host}` && origin !== `https://${host}` && origin !== d.devOrigin) return c.json({ error: NOT_ALLOWED }, 403);
    const by = c.req.path.startsWith("/api/") ? caller(c) : null;
    if (c.req.path.startsWith("/api/") && !by) return c.json({ error: NOT_ALLOWED }, 403);
    if (c.req.method !== "GET" && !(c.req.header("content-type") ?? "").includes("application/json") && !(c.req.path === "/api/transcribe" && /^audio\//i.test(c.req.header("content-type") ?? ""))) return c.json({ error: NOT_ALLOWED }, 415);
    // Every browser carries the same cookie, so it is set again on each use rather than once an hour: a limit
    // the daemon kept could keep renewing one browser and never another.
    if (by === "cookie") giveCookie(c);
    await next();
  });
  /**
   * Who is calling: the board, with the token in its cookie; the CLI (or a Jarvis tool), with it in the
   * header; a session, with its own secret on its own hooks (and HR's on its `shogun-hr` calls); null for anyone else.
   */
  function caller(c: Context): "cookie" | "token" | "secret" | null {
    if (same(getCookie(c, tokenCookie(c.req.header("host") ?? "")), d.token)) return "cookie";
    const given = c.req.header(TOKEN_HEADER);
    if (same(given, d.token)) return "token";
    const [, kind, id] = c.req.path.match(/^\/api\/(hooks|hr)\/([^/]+)\/./) ?? [];
    if (!kind || !id || (kind === "hr" && !id.startsWith(HR_PREFIX))) return null;
    return same(given, runSecret(d.token, id)) && !endedLongAgo(id) ? "secret" : null;
  }

  // A key that lets one more browser in, for the CLI (`shogun-flow open`) or a browser already let in
  // (the Machine page's "link another browser"): the daemon's token only, never a session's secret.
  app.post("/api/board/key", (c) => {
    const by = caller(c);
    if (by !== "cookie" && by !== "token") return c.json({ error: NOT_ALLOWED }, 403);
    const { key, expires } = keys.mint();
    const host = c.req.header("host") ?? "";
    const port = LOCAL_HOST.test(host) ? Number(host.slice(host.lastIndexOf(":") + 1)) : (d.port?.() ?? d.home().port);
    return c.json({ key, expires, links: boardLinks(port, key, d.home().remote) }, 200, { "cache-control": "no-store" });
  });
  /** The last use through the proxy, kept once a minute at most: the identity and when, for the Machine page. */
  let remoteNoted = 0;
  function noteRemoteUse(identity: string): void {
    const now = Date.now();
    if (now - remoteNoted < 60_000) return;
    remoteNoted = now;
    db.setSetting(REMOTE_LAST, JSON.stringify({ identity, at: now } satisfies RemoteLast));
  }
  const remoteLast = (): RemoteLast | null => {
    try {
      const raw = db.setting(REMOTE_LAST);
      return raw ? (JSON.parse(raw) as RemoteLast) : null;
    } catch {
      return null;
    }
  };

  /** Whether a run (or a chat's session, HR's or the product manager's) ended longer ago than a last hook takes to arrive: its secret is no good any more. */
  function endedLongAgo(id: string): boolean {
    const before = Date.now() - ENDED_GRACE_MS;
    if (id.startsWith(HR_PREFIX)) return d.projects().some((p) => p.hr?.endedBefore(id, before));
    if (id.startsWith(PM_PREFIX)) return d.projects().some((p) => p.pm?.endedBefore(id, before));
    const run = db.getRun(id);
    return !!run && !LIVE.includes(run.status) && (run.ended_at ?? 0) < before;
  }
  // Secrets once more, on their own: a local Host, whatever comes before.
  app.use("/api/secrets/*", async (c, next) => {
    if (!LOCAL_HOST.test(c.req.header("host") ?? "")) return c.json({ error: NOT_ALLOWED }, 403);
    await next();
  });

  // Clearing a project's kept secret is the secrets' own rule: a local Host.
  app.use("/api/p/:project/grants/:name/forget", async (c, next) => {
    if (!LOCAL_HOST.test(c.req.header("host") ?? "")) return c.json({ error: NOT_ALLOWED }, 403);
    await next();
  });

  const served = (c: Context): Served => {
    const name = c.req.param("project");
    const p = d.projects().find((x) => x.project === name);
    if (!p) throw new NotFound(`no project ${name}`);
    // The owner is on the project's page: it is read at its usual pace. When they act on it, its pull requests are read as they are now.
    p.tracker.active?.();
    if (c.req.method !== "GET") p.codeHost.active?.();
    return p;
  };
  /** A run or a card of another project is as good as missing. */
  const runOf = (p: Served, id: string) => {
    const run = db.getRun(id);
    if (!run || run.project !== p.project) throw new NotFound("not found");
    return run;
  };
  /** How many decisions the board lists. */
  const DECISIONS_SHOWN = 100;
  const cardOf = (p: Served, id: string): Card => {
    const card = db.getCard(Number(id));
    if (!card || card.project !== p.project) throw new NotFound("not found");
    return card;
  };
  app.onError((e, c) => {
    if (e instanceof NotFound) return c.json({ error: e.message }, 404);
    if (e instanceof Forbidden) return c.json({ error: e.message }, 403);
    if (e instanceof FieldError) return c.json({ error: e.message, fields: { [e.field]: e.message } }, 400);
    return c.json({ error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : e.message }, 400);
  });

  /** What shogun-flow needs, without the phone: it shells out to gh, so the setup page keeps it 60 s, or until the config changes. `fresh` runs them again. */
  const checksCache = new Map<string, { at: number; checks: Promise<Check[]> }>();
  const cachedChecks = (p: Served, fresh = false): Promise<Check[]> => {
    const hit = checksCache.get(p.project);
    if (!fresh && hit && Date.now() - hit.at < CHECKS_TTL_MS) return hit.checks;
    const checks = runChecks(p.repo, agentsInUse(p.config.agent.kind, p.roles()), p.config, d.secrets, process.platform, d.run, { roles: p.roles() });
    checksCache.set(p.project, { at: Date.now(), checks });
    checks.catch(() => checksCache.delete(p.project));
    return checks;
  };
  /** The machine's last sandbox probe, for a project whose roles run on Claude Code: the one agent it runs in. */
  const probeOf = (p: Served): { probe?: Check } => (agentsInUse(p.config.agent.kind, p.roles()).includes("claude") ? { probe: probeCheck(lastProbe(db), Date.now(), d.probe?.running() ?? false) } : {});
  /** The ignored files that look like secrets, which Claude Code's sandbox keeps from a session: kept as long as the checks. */
  const secretsCache = new Map<string, { at: number; files: Promise<string[]> }>();
  const secretFilesOf = async (p: Served, fresh = false): Promise<{ secretFiles?: string[] }> => {
    if (!agentsInUse(p.config.agent.kind, p.roles()).includes("claude")) return {};
    const hit = secretsCache.get(p.project);
    if (fresh || !hit || Date.now() - hit.at >= CHECKS_TTL_MS) secretsCache.set(p.project, { at: Date.now(), files: ignoredSecrets(p.repo) });
    return { secretFiles: await secretsCache.get(p.project)!.files };
  };
  const setup = async (p: Served, fresh = false) => {
    let linearKey = { set: false, error: null as string | null };
    if (p.config.tracker.kind === "linear") {
      try {
        linearKey = { set: !!d.secrets.get("LINEAR_API_KEY"), error: null };
      } catch (e) {
        linearKey = { set: false, error: (e as Error).message };
      }
    }
    const working = placesOf(db.liveRuns(p.project), db.waitingRuns(p.project)).held.length;
    const machine = d.home().phone;
    return setupView({ config: p.config, plan: p.plan, working, checks: await cachedChecks(p, fresh), ...probeOf(p), ...(await secretFilesOf(p, fresh)), probeRunning: d.probe?.running() ?? false, phone: p.phone.check(), machinePhone: { set: phoneSetUp(d.secrets), on: machine.on, server: machine.server }, linearKey, started: isStarted(db, p.project), permissions: permissionsHere(db, p.project, p.config), autoMerge: autoMergeHere(db, p.project, p.config), localStack: localStackHere(db, p.project, p.config), unprotectedAcknowledged: unprotectedAcknowledged(db, p.project) });
  };

  /**
   * Turning auto-merge on with no branch protection needs the owner's say-so on this machine:
   * `acknowledged` is it, kept as `<project>:merge.unprotected`. Null when it may go on; the refusal otherwise.
   */
  const unprotectedRefusal = async (p: Served, acknowledged: boolean, by: "owner" | "hr"): Promise<string | null> => {
    if (unprotectedAcknowledged(db, p.project) || !unprotected(await cachedChecks(p))) return null;
    if (!acknowledged || by !== "owner") return by === "owner" ? UNPROTECTED_ASK : "auto-merge with no branch protection needs the owner's say-so: turn it on in settings";
    acknowledgeUnprotected(p);
    return null;
  };
  const acknowledgeUnprotected = (p: Served) => {
    db.setSetting(`${p.project}:merge.unprotected`, "yes");
    db.addEvent(p.project, null, "owner", "settings", "on this machine: auto-merge with no branch protection, the owner said yes");
  };

  const pullOn = (project: string) => db.setting(`${project}:pull`) === "on";
  const rankOf = (project: string): string[] => {
    try {
      const v = JSON.parse(db.setting(`${project}:next.rank`) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  /** The backlog pull as the board shows it: the switch, the target, the ranked next list and what the next pass would pull, from the audit's counts. */
  const pullView = (p: Served, view: IssueAudit, next: Issue[], live: string[]): AuditPull => {
    const on = pullOn(p.project);
    const target = pullTarget(p.config.dispatch.pull, p.config.dispatch.maxAgents);
    const queued = view.issues.filter((i) => (i.state === "ready" || i.state === "plan") && !live.includes(i.id)).length;
    const skipped = new Set(view.issues.filter((i) => i.state === "skipped").map((i) => i.id));
    const input: PullInput = { on, target, queued, next, rank: rankOf(p.project), canPlan: rolesAt(p.roles(), "plan", rolesOff(p.config)).length > 0, planned: (i) => !issueFlags(i).includes("no-done-when"), exclude: [...live, ...skipped] };
    return { on, target, next: rankNext(next, rankOf(p.project)).map((i) => i.id), line: pullLine(input) };
  };

  /** The issues audit reads every open issue: kept 30 s per project, and dropped when issues are marked or the config changes. */
  const auditCache = new Map<string, { at: number; audit: Promise<IssueAudit> }>();
  const audit = (p: Served): Promise<IssueAudit> => {
    const hit = auditCache.get(p.project);
    if (hit && Date.now() - hit.at < AUDIT_TTL_MS) return hit.audit;
    const t = p.config.tracker;
    const made = (async () => {
      // Linear's ready and next states are not labels: what the tracker calls ready, and next, says which issues are in them.
      const [issues, ready, next] = await Promise.all([p.tracker.open(), t.kind === "linear" && t.readyState ? p.tracker.ready() : Promise.resolve([]), p.tracker.next()]);
      const live = db.liveRuns(p.project).map((r) => r.issue);
      const view = auditIssues({ tracker: t, issues, live, ready: ready.map((i) => i.id), next: next.map((i) => i.id), canPlan: true, newIssue: newIssue(t, p.project) });
      noteNewIssues(p, issues);
      const proposals: NonNullable<IssueAudit["proposals"]> = {};
      // A harness may serve a project with no run manager: then there are no proposals.
      for (const { card, proposal } of typeof p.runs.proposals === "function" ? p.runs.proposals() : []) if (proposal.issue) (proposals[proposal.issue] ??= []).push({ card: card.id, move: proposal.move, what: proposal.what });
      return { ...view, pull: pullView(p, view, next, live), proposals };
    })();
    auditCache.set(p.project, { at: Date.now(), audit: made });
    made.catch(() => auditCache.delete(p.project));
    return made;
  };

  /**
   * An issue seen for the first time is an `issue.opened` event (the product manager runs on it): the
   * ids seen are kept as a setting, up to two thousand; the first read notes them without events.
   */
  const noteNewIssues = (p: Served, issues: Array<{ id: string; title: string }>) => {
    const key = `${p.project}:issues.seen`;
    const raw = db.setting(key);
    const seen = new Set(raw ? (JSON.parse(raw) as string[]) : []);
    const fresh = issues.filter((i) => !seen.has(i.id));
    if (raw) for (const i of fresh.slice(0, 5)) db.addEvent(p.project, null, "tracker", "issue.opened", `${issueRef(i.id)} ${i.title}`.slice(0, 300));
    if (fresh.length) db.setSetting(key, JSON.stringify([...seen, ...fresh.map((i) => i.id)].slice(-2000)));
  };

  /** The config as this machine acts on it: how agents may act and auto-merge, as chosen here. */
  const here = (p: Served) => configHere(db, p.project, p.config);
  /** Going live is refused while another daemon works the project: one machine runs a repository. */
  const refuseOther = async (p: Served) => {
    const other = otherDaemon(p.project, (await p.tracker.working?.()) ?? [], db, p.config.tracker.workingLabel);
    if (other) {
      db.addEvent(p.project, null, "shogun", "setup.refused", other);
      throw new Error(other);
    }
  };
  const settingsView = (config: Config, project?: string) => ({ maxAgents: config.dispatch.maxAgents, readyLabel: config.tracker.readyLabel, model: config.agent.model, permissions: config.agent.permissions ?? null, comment: config.tracker.comment, holdLabel: config.tracker.holdLabel, autoMerge: config.merge.auto, mergeMethod: config.merge.method, pull: project ? pullOn(project) : false, pullTarget: pullTarget(config.dispatch.pull, config.dispatch.maxAgents), nextLabel: config.tracker.kind === "linear" && config.tracker.nextState ? config.tracker.nextState : config.tracker.nextLabel, goal: project ? (db.setting(`${project}:goal`) ?? "") : "" });

  // ---- every project ----

  /** Each project's hue, as kept on the list; one not kept yet asks for its slug's. */
  const huesOf = () => {
    const kept = d.home().hues;
    return (p: Served) => kept[p.repo] ?? slugHash(p.project);
  };

  /** Each project's team, as kept on the list by path; null for one in no team. */
  const teamsOf = () => {
    const kept = d.home().teams;
    return (p: Served) => teamName(kept[p.repo]);
  };

  app.get("/api/projects", (c) => {
    const hue = huesOf();
    const team = teamsOf();
    return c.json({
      build: build(),
      maxAgents: d.maxAgents(),
      live: db.liveRuns().length,
      waiting: db.waitingRuns().length,
      projects: d.projects().map((p) => ({ project: p.project, repo: p.repo, baseBranch: p.baseBranch, hue: hue(p), team: team(p), mode: d.mode(p.project), runs: db.liveRuns(p.project).length, cards: db.openCards(undefined, p.project).length })),
      problems: d.problems(),
    });
  });

  /** A project's team, written to the list in `~/.shogun/config.json`: null, or an empty name, takes it out of its team. */
  app.post("/api/projects/team", async (c) => {
    const body = z.object({ project: z.string().min(1).max(200), team: z.string().max(80).nullable() }).parse(await c.req.json());
    const served = d.projects().find((p) => p.project === body.project || p.repo === body.project);
    if (!served) throw new FieldError("project", "no such project on the list");
    const home = d.home();
    const was = teamName(home.teams[served.repo]);
    const team = teamName(body.team);
    if (team !== was) {
      const teams = { ...home.teams };
      if (team) teams[served.repo] = team;
      else delete teams[served.repo];
      d.saveHome({ ...home, teams });
      db.addEvent(served.project, null, "owner", "project.team", team ? `in the team ${team}` : was ? `out of the team ${was}` : "in no team");
      d.changed();
    }
    return c.json({ project: served.project, team });
  });

  /** The owner's order of the projects, every served one named once: the list in `~/.shogun/config.json` takes it. */
  app.post("/api/projects/order", async (c) => {
    const body = z.object({ projects: z.array(z.string()).max(500) }).parse(await c.req.json());
    const served = d.projects();
    const repos = body.projects.map((name) => served.find((p) => p.project === name)?.repo);
    const home = d.home();
    const list = repos.length === served.length && repos.every((r): r is string => !!r) ? reorderProjects(home.projects, repos) : null;
    if (!list) throw new FieldError("projects", "name every project on the list once");
    const before = served.map((p) => p.project);
    if (list.join("\n") !== home.projects.join("\n")) {
      d.saveHome({ ...home, projects: list });
      body.projects.forEach((name, i) => {
        if (before.indexOf(name) !== i) db.addEvent(name, null, "owner", "project.order", `moved to ${i + 1} of ${body.projects.length} in the menu`);
      });
      d.changed();
    }
    return c.json({ projects: body.projects });
  });

  app.post("/api/projects/reload", async (c) => {
    await d.reload();
    d.changed();
    return c.json({ projects: d.projects().map((p) => p.project), problems: d.problems() });
  });

  /** Every served project's snoozed cards, soonest back first, each with its run: the inbox's folded section. */
  const snoozed = (project?: string) => {
    const names = new Set(d.projects().map((p) => p.project));
    return db.snoozedCards(project).filter((card) => names.has(card.project)).map((card) => ({ ...card, run: card.run_id ? db.getRun(card.run_id) : null }));
  };

  /** Every served project's open cards, oldest first. */
  /** The latest digest across these projects, as Home shows it: when, and its lines with their addresses; null before the first. */
  const latestDigest = (projects: string[]): { at: number; lines: DigestLine[] } | null => {
    const e = db.latestOfType(projects, "digest");
    return e ? { at: e.ts, lines: digestLines(e.summary) } : null;
  };

  const inbox = () => {
    const names = new Set(d.projects().map((p) => p.project));
    return db.openCards().filter((card) => names.has(card.project)).map((card) => {
      const run = card.run_id ? db.getRun(card.run_id) : null;
      // A blocked card the agent opened with no choices, on a live run, offers the board's two: try again, or stop the run.
      const choices = card.kind === "blocked" && !card.choices.length && !card.before && run && LIVE.includes(run.status) ? BLOCKED_CHOICES : card.choices;
      return { ...card, choices, run };
    });
  };
  app.get("/api/inbox", (c) => c.json({ cards: inbox(), snoozed: snoozed() }));

  /** Decided for you: what the CTO decided in the owner's place, newest first, over every served project or `?project=` alone. */
  app.get("/api/decisions", (c) => {
    const only = c.req.query("project");
    const all = d.projects().filter((p) => !only || p.project === only).flatMap((p) => p.runs.decisions(DECISIONS_SHOWN));
    return c.json({ on: ctoOf(d.home()).on, decisions: decisionsView(all).slice(0, DECISIONS_SHOWN) });
  });

  /** The open cards Home's sentence and a project's pulse count: every one but the owner's own tasks, which no agent waits on and which never make a project stalled or quiet. */
  const needsOf = (project: string) => db.openCards(undefined, project).filter((card) => card.kind !== "task").length;

  /** The Activity page: `?kind=` one kind, `?q=` a search, `?before=` an event id to read on from. */
  const activity = (c: Context, projects: Served[]) => {
    const kind = c.req.query("kind");
    const before = Number(c.req.query("before"));
    const page = db.activity(projects.map((p) => p.project), { kind: isKind(kind) ? kind : null, q: c.req.query("q")?.slice(0, 200) ?? null, before: Number.isInteger(before) && before > 0 ? before : null });
    const repos = new Map(projects.map((p) => [p.project, p.repo]));
    const home = d.userHome ?? homedir();
    return { ...page, events: page.events.map((e) => ({ ...e, summary: summaryOf(e, repos.get(e.project) ?? null, home) })) };
  };
  app.get("/api/activity", (c) => c.json(activity(c, d.projects())));

  /** The board's first page with more than one project: each project in a row, the machine, today's tokens, every card. */
  app.get("/api/overview", (c) => {
    const now = Date.now();
    const today = new Date(now).setHours(0, 0, 0, 0);
    const projects = d.projects();
    const hue = huesOf();
    const team = teamsOf();
    const spent = db.tokensSinceBy(today);
    const tokens = new Map(projects.map((p) => [p.project, spent.get(p.project) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }]));
    const homes = new Map(projects.map((p) => [p.project, homeOf(p, now)]));
    const pipelines = new Map(projects.map((p) => [p.project, projectPipeline(homes.get(p.project)!)]));
    const pulses: PulseInput[] = projects.map((p) => {
      const home = homes.get(p.project)!;
      return { project: p.project, started: isStarted(db, p.project), mode: d.mode(p.project), needs: needsOf(p.project), stopped: home.stopped, stages: home.stages, next: home.next, live: db.liveRuns(p.project), lastActivity: db.lastActivity(p.project) };
    });
    // `live` counts every run on the machine, served or not, as the cap does; the tokens add up the rows.
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const u of tokens.values()) for (const k of Object.keys(total) as Array<keyof typeof total>) total[k] += u[k];
    return c.json({
      startedAt,
      // The first project's agent's limit on the status line: the limit is the account's, every project on that agent waits.
      limit: projects.map((p) => limitOf(p, now)?.line ?? null).find(Boolean) ?? null,
      maxAgents: d.maxAgents(),
      live: db.liveRuns().length,
      waiting: db.waitingRuns().length,
      runs: projects.flatMap((p) => db.liveRuns(p.project)),
      machine: projects[0] ? d.machine(projects[0]) : null,
      tokensToday: total,
      sentence: homeSentence(pulses, now),
      working: workingSentence(pulses, now),
      projects: projects.map((p, k) => ({
        project: p.project,
        hue: hue(p),
        team: team(p),
        mode: d.mode(p.project),
        permissions: permissionsHere(db, p.project, p.config),
        maxAgents: p.config.dispatch.maxAgents,
        runs: db.liveRuns(p.project).length,
        queue: p.plan ? p.plan.start.length + p.plan.waiting.length : 0,
        held: p.plan?.held ?? null,
        touches: db.touchStats(30, now, p.project),
        tokensToday: tokens.get(p.project),
        started: isStarted(db, p.project),
        pipeline: pipelines.get(p.project),
        pulse: projectPulse(pulses[k]!, now),
        roles: chartRoles({ roles: p.roles(), stats: db.roleStats(p.project), live: pulses[k]!.live, held: db.openCards(undefined, p.project).flatMap((c) => (c.run_id ? [c.run_id] : [])) }),
        floor: floorView({ live: pulses[k]!.live.map((run) => ({ run, events: db.runEventsOf(run.id, FEED_TYPES, FEED_PER_RUN) })), stages: homes.get(p.project)!.stages, hours: pulseBins(db.eventsByHour(p.project, pulseSince(now), HOUR_MS)), needs: pulses[k]!.needs }),
      })),
      pipeline: combinePipelines([...pipelines].map(([project, row]) => ({ ...row, project }))),
      problems: d.problems(),
      cards: inbox(),
      snoozed: snoozed(),
      digest: latestDigest(projects.map((p) => p.project)),
      jarvis: d.home().jarvis.on,
    });
  });

  /** Jarvis's brief: every served project as Home reads it, the open cards and the last digest, in plain text (`src/jarvis.ts`). */
  const jarvisBriefNow = (catchUp: CatchUp | null = talkCatchUp) => {
    const now = Date.now();
    const today = new Date(now).setHours(0, 0, 0, 0);
    const projects = d.projects();
    const team = teamsOf();
    const pulses: PulseInput[] = projects.map((p) => {
      const home = homeOf(p, now);
      return { project: p.project, started: isStarted(db, p.project), mode: d.mode(p.project), needs: needsOf(p.project), stopped: home.stopped, stages: home.stages, next: home.next, live: db.liveRuns(p.project), lastActivity: db.lastActivity(p.project) };
    });
    const digest = latestDigest(projects.map((p) => p.project));
    const sentence = homeSentence(pulses, now);
    // Today's tokens over the served projects, as the overview adds them up.
    const tokens = { fresh: 0, cached: 0 };
    const spent = db.tokensSinceBy(today);
    for (const p of projects) {
      const u = spent.get(p.project) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      tokens.fresh += u.input + u.output;
      tokens.cached += u.cacheRead + u.cacheWrite;
    }
    const brief = jarvisBrief({
      now,
      sentence,
      limit: projects.map((p) => limitOf(p, now)?.line ?? null).find(Boolean) ?? null,
      machine: { live: db.liveRuns().length, waiting: db.waitingRuns().length, cap: d.maxAgents(), tokens, problems: d.problems() },
      projects: pulses.map((p, k) => {
        const s = projects[k]!;
        return {
          project: p.project,
          team: team(s),
          goal: (db.setting(`${p.project}:goal`) ?? "").trim(),
          line: projectLine(p, now),
          mode: p.mode,
          started: p.started,
          autoMerge: autoMergeHere(db, p.project, s.config),
          pull: pullOn(p.project),
          needs: p.needs,
          live: p.live.map((r) => ({ role: r.role, issue: r.issue, title: r.title, stage: r.stage, status: r.status, startedAt: r.started_at })),
          mergeLine: s.runs.mergeLineView().length,
          ready: p.stages.find((x) => x.key === "ready")?.count ?? 0,
          mergedToday: new Set(db.mergedRuns(today, p.project).map((r) => r.pr)).size,
          parked: s.runs.parks(now).length,
          stopped: p.stopped,
          stages: p.stages,
          next: p.next,
        };
      }),
      // A permission's question carries its command, which can hold a secret: only the tool's name, as on the phone.
      cards: inbox().map((c) => ({ id: c.id, project: c.project, kind: c.kind, issue: c.run?.issue ?? c.issue, question: c.kind === "permission" ? permissionWords(c.question) : c.question })),
      snoozed: snoozed().filter((c) => c.snoozed_until !== MERGE_QUEUED).length,
      queued: snoozed().filter((c) => c.snoozed_until === MERGE_QUEUED).length,
      digest: digest ? digest.lines.map((l) => l.text) : null,
      catchUp,
    });
    return { brief, greeting: jarvisGreeting(sentence, d.home().jarvis.name ?? null, new Date(now).getHours(), catchUp) };
  };
  /** The catch-up the current talk opened with: kept in its brief while it goes on, and when it is resumed. */
  let talkCatchUp: CatchUp | null = null;
  /** A talk is live now: the next new talk's catch-up starts here. */
  const talkLive = () => db.setSetting(LAST_TALK, String(Date.now()));
  /** What changed over every served project since a talk was last live (`src/jarvis-catchup.ts`). */
  const catchUpNow = (): CatchUp | null => {
    const last = Number(db.setting(LAST_TALK));
    if (!Number.isFinite(last) || last <= 0) return null;
    const now = Date.now();
    const names = d.projects().map((p) => p.project);
    return jarvisCatchUp({ since: last, now, events: db.eventsBetween(names, Math.max(last, now - CATCHUP_WINDOW_MS), now), cards: inbox() });
  };
  /** The agents brought up to this build's events since the daemon started. */
  const jarvisSynced = new Set<string>();
  /** The ElevenLabs key, or why Jarvis cannot talk without it. */
  const elevenKey = () => {
    const key = d.secrets.get("ELEVENLABS_API_KEY");
    if (!key) throw new FieldError("jarvis.key", "set ELEVENLABS_API_KEY on the Machine page first");
    return key;
  };
  /** Makes the agent in the owner's ElevenLabs account and keeps its id; or keeps one pasted (`agentId`), or forgets it (null). */
  app.post("/api/jarvis/agent", async (c) => {
    const body = z.object({ agentId: z.string().trim().regex(AGENT_ID, "an agent id, as ElevenLabs shows it").nullable() }).partial().parse(await c.req.json().catch(() => ({})));
    const home = d.home();
    let agentId: string | undefined;
    let said: string;
    if (body.agentId === null) {
      agentId = undefined;
      said = "Jarvis's agent forgotten; it stays in the ElevenLabs account";
    } else if (body.agentId) {
      agentId = body.agentId;
      said = "Jarvis's agent set by hand";
    } else {
      agentId = await createAgent(elevenKey(), d.elevenFetch);
      jarvisSynced.add(agentId);
      home.jarvis.tools = toolsHash();
      said = "Jarvis's agent made in the ElevenLabs account";
    }
    d.saveHome({ ...home, jarvis: { ...home.jarvis, agentId } });
    for (const p of d.projects()) db.addEvent(p.project, null, "owner", "jarvis.agent", said);
    d.changed();
    return c.json(await machineView());
  });
  /** One talk: a conversation token (the key stays here), the instructions, the brief and the first words. */
  app.post("/api/jarvis/session", async (c) => {
    const { on, agentId } = d.home().jarvis;
    if (!on) throw new FieldError("jarvis.on", "Jarvis is off: turn it on on the Machine page");
    if (!agentId) throw new FieldError("jarvis.agent", "Jarvis has no agent yet: make it on the Machine page");
    const key = elevenKey();
    // Once per daemon and agent: an agent made by an older build is brought up to this one's settings, and given the tools again when they changed.
    if (!jarvisSynced.has(agentId)) {
      const hash = toolsHash();
      const home = d.home();
      await syncAgent(key, agentId, home.jarvis.tools !== hash, d.elevenFetch);
      if (home.jarvis.tools !== hash) d.saveHome({ ...home, jarvis: { ...home.jarvis, tools: hash } });
      jarvisSynced.add(agentId);
    }
    const url = await signedUrl(key, agentId, d.elevenFetch);
    const { resume } = z.object({ resume: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
    // A new talk opens with what changed since a talk was last live; a resumed one keeps the catch-up it had.
    if (!resume) talkCatchUp = catchUpNow();
    talkLive();
    const projects = d.projects();
    if (projects[0]) db.addEvent(projects[0].project, null, "owner", "jarvis.talk", resume ? "a talk with Jarvis resumed" : "a talk with Jarvis started");
    return c.json({ url, instructions: jarvisInstructions(d.home().jarvis.name ?? null), tools: TOOLS.map((t) => t.name), memory: memoryText(readMemory(db.setting(MEMORY_SETTING))), ...jarvisBriefNow() });
  });
  /**
   * The music on this machine held for a talk (`hold`), or let go after it. The page asks before it opens the microphone and
   * a moment after it closed it, so the music is never cut by a headset switching to its call mode. Only for a talk from
   * this machine, never one over the private network. `held`: whether Radio Flow was there to be told.
   */
  app.post("/api/jarvis/music", async (c) => {
    const { hold } = z.object({ hold: z.boolean() }).parse(await c.req.json().catch(() => ({})));
    if (d.home().jarvis.music === false || !LOCAL_HOST.test(c.req.header("host") ?? "")) return c.json({ held: false });
    return c.json({ held: (await d.music?.(hold).catch(() => false)) ?? false });
  });
  app.post("/api/transcribe", async (c) => {
    const key = d.secrets.get("OPENAI_API_KEY");
    if (!key) return c.json({ error: "OPENAI_API_KEY is not set. Set it in Settings → Agent or export it in the daemon's environment, then retry." }, 400);
    const type = (c.req.header("content-type") ?? "").split(";")[0]!.toLowerCase();
    const ext = ({ "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav" } as Record<string, string>)[type];
    if (!ext) return c.json({ error: "use webm, ogg, mp4, mp3 or wav audio" }, 415);
    const duration = Number(c.req.header("x-audio-duration-ms"));
    if (!Number.isFinite(duration) || duration <= 0 || duration > 120_000) return c.json({ error: "record at most 2 minutes of audio" }, 400);
    const cap = 20 * 1024 * 1024;
    if (Number(c.req.header("content-length") ?? 0) > cap) return c.json({ error: "audio is too large (20 MB at most)" }, 413);
    const reader = c.req.raw.body?.getReader();
    if (!reader) return c.json({ error: "no audio was sent" }, 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) { await reader.cancel(); return c.json({ error: "audio is too large (20 MB at most)" }, 413); }
      chunks.push(value);
    }
    if (!size) return c.json({ error: "no audio was sent" }, 400);
    const form = new FormData();
    form.set("model", d.home().transcribe?.model ?? "gpt-4o-transcribe");
    form.set("file", new Blob(chunks.map((chunk) => new Uint8Array(chunk)), { type }), `recording.${ext}`);
    try {
      const response = await (d.transcribeFetch ?? fetch)("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form });
      if (!response.ok) {
        const failed = await response.json().catch(() => ({})) as { error?: { message?: unknown } };
        const message = typeof failed.error?.message === "string" ? failed.error.message.replaceAll(key, "[redacted]").slice(0, 300) : `OpenAI transcription failed (${response.status}). Check OPENAI_API_KEY and retry.`;
        return c.json({ error: message }, 502);
      }
      const result = await response.json() as { text?: unknown };
      if (typeof result.text !== "string") return c.json({ error: "OpenAI returned no transcription. Retry." }, 502);
      const project = d.projects()[0];
      if (project) db.addEvent(project.project, null, "owner", "transcribe", `transcribed ${Math.round(duration / 1000)} s of audio`);
      return c.json({ text: result.text });
    } catch {
      return c.json({ error: "OpenAI transcription could not be reached. Retry." }, 502);
    }
  });
  /** The page's talk ended (paused or dropped): the next catch-up starts here. */
  app.post("/api/jarvis/ended", (c) => {
    talkLive();
    return c.json({ ok: true });
  });
  /** A finished talk's lines, kept as a short digest for the talks after it (`src/jarvis-memory.ts`); a paused and resumed talk is one, by its id. */
  app.post("/api/jarvis/memory", async (c) => {
    const body = z
      .object({
        id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "a talk id"),
        lines: z.array(z.object({ who: z.enum(["you", "jarvis"]), text: z.string().max(4000) })).max(400),
      })
      .parse(await c.req.json().catch(() => ({})));
    db.setSetting(MEMORY_SETTING, JSON.stringify(remember(readMemory(db.setting(MEMORY_SETTING)), body.id, body.lines, Date.now())));
    return c.json({ ok: true });
  });
  /** Forgets what Jarvis remembers from earlier talks: the owner's preferences and the talks' digests. */
  app.post("/api/jarvis/memory/clear", (c) => {
    db.setSetting(MEMORY_SETTING, JSON.stringify(EMPTY_MEMORY));
    const first = d.projects()[0];
    if (first) db.addEvent(first.project, null, "owner", "jarvis.memory", "Jarvis forgot what it remembered from earlier talks");
    return c.json({ ok: true });
  });
  /** What a Jarvis tool may use: the board's own API with the daemon's token, as a click would. */
  const toolCtx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      const refused = notByVoice(method, path);
      if (refused) throw new Error(refused);
      // Every write as JSON, a body or not: the guard refuses any other (`NOT_ALLOWED`, 415), as it would a form post.
      const write = method !== "GET";
      const res = await app.request(path, { method, headers: { host: `127.0.0.1:${d.home().port}`, [TOKEN_HEADER]: d.token, ...(write ? { "content-type": "application/json" } : {}) }, ...(write ? { body: JSON.stringify(body ?? {}) } : {}) });
      const out = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new Error(out.error ?? `the board answered ${res.status}`);
      return out;
    },
    projects: () => d.projects().map((p) => p.project),
    now: () => Date.now(),
  };
  const confirmations = new Confirmations();
  /** A Jarvis tool, called by the agent through the page: a lookup, or an action once the owner said yes (`jarvis-tools/`). */
  app.post("/api/jarvis/tool/:name", async (c) => {
    if (!d.home().jarvis.on) throw new FieldError("jarvis.on", "Jarvis is off");
    const { args } = z.object({ args: z.record(z.string(), z.unknown()).default({}) }).parse(await c.req.json().catch(() => ({})));
    const result = await runTool(c.req.param("name"), args, toolCtx, confirmations);
    const first = d.projects()[0];
    if (result.acted && first) db.addEvent(first.project, null, "owner", "jarvis.act", `by voice, after a yes: ${result.mark.replace(/^done: /, "")}`);
    return c.json(result);
  });
  /** Jarvis's read_issue tool: one issue of a served project, as text to read out. */
  app.get("/api/jarvis/issue", async (c) => {
    const slug = (c.req.query("project") ?? "").trim();
    const id = (c.req.query("issue") ?? "").trim().replace(/^#/, "");
    const p = d.projects().find((x) => x.project.toLowerCase() === slug.toLowerCase() || x.project.slice(x.project.indexOf("/") + 1).toLowerCase() === slug.toLowerCase());
    if (!p) return c.json({ text: `No project ${slug.slice(0, 80)} on this board. The projects: ${d.projects().map((x) => x.project).join(", ")}.` });
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return c.json({ text: "That is not an issue id." });
    const issue = await p.tracker.issue(id).catch(() => null);
    return c.json({ text: issue ? issueText(issue) : `The tracker of ${p.project} has no issue ${id}, or did not answer.` });
  });
  /** The issues a reply of Jarvis's names (`mentionsIn`), for the page's floating cards. */
  app.post("/api/jarvis/mentions", async (c) => {
    const { text } = z.object({ text: z.string().max(8000) }).parse(await c.req.json());
    const projects = d.projects().map((p) => ({ project: p.project, linearTeam: p.config.tracker.kind === "linear" ? p.config.tracker.team : undefined }));
    return c.json({ mentions: mentionsIn(text, projects) });
  });
  /**
   * One issue as a floating card shows it: the tracker's issue, its description made plain and cut (`summary`, the hover
   * card's three lines) and whole as markdown (`body`, for the Inbox and Now's issue panel, cut only past `BODY_MAX`),
   * and its timeline line when it moves.
   */
  app.get("/api/p/:project/issues/:issue/card", async (c) => {
    const p = served(c);
    const id = c.req.param("issue");
    if (!ISSUE_ID.test(id)) throw new Error("an issue id is a number or a key like ENG-123");
    const issue = await p.tracker.issue(id).catch(() => null);
    const item = timelineOf(p, Date.now()).days.flatMap((day) => day.items).find((i) => i.issue === id) ?? null;
    if (!issue && !item) return c.json({ error: `the tracker of ${p.project} has no issue ${id}, or did not answer` }, 404);
    return c.json({
      project: p.project,
      issue: id,
      title: issue?.title ?? item!.title,
      url: issue?.url ?? item!.url,
      state: issue ? (issue.closed ? "closed" : (issue.state ?? "open")) : null,
      labels: issue?.labels ?? [],
      summary: issue ? plainText(issue.body, 360) : "",
      body: issue ? issue.body.trim().slice(0, ISSUE_BODY_MAX) : "",
      line: item ? { line: item.line, now: item.now, stage: item.stage, pr: item.pr, page: item.page } : null,
    });
  });
  /** The brief again, for the page to send while a talk goes on. */
  app.get("/api/jarvis/brief", (c) => {
    // Asked each minute while a talk is live: a tab closed mid-talk still leaves when it was last live.
    talkLive();
    return c.json(jarvisBriefNow());
  });
  /**
   * What Jarvis interrupts a live talk for since `since` (`jarvisAlerts`): `say`, one sentence or null, and `next`, where the
   * page asks from next time. `last`: when Jarvis last interrupted, for the pace. Without `since`, nothing yet: where to start.
   * With `jarvis.interrupt` off, `say` is always null; the count of new things stays for the page's quiet line.
   */
  app.get("/api/jarvis/alerts", (c) => {
    const now = Date.now();
    const num = (v: string | undefined) => (v && /^\d{1,15}$/.test(v) ? Number(v) : null);
    const since = num(c.req.query("since"));
    if (since === null) return c.json({ say: null, count: 0, next: now });
    const projects = d.projects().map((p) => p.project);
    const cards = inbox().map((card) => ({ ...card, issue: card.issue ?? card.run?.issue ?? null }));
    const from = Math.max(since, now - 86_400_000);
    const out = jarvisAlerts(db.eventsBetween(projects, from, now), cards, since, { now, lastSaid: num(c.req.query("last")), chats: db.chatLinesBetween(projects, from, now) });
    const { on, interrupt } = d.home().jarvis;
    return c.json({ say: on && interrupt !== false ? out.say : null, count: out.alerts.length, next: out.next });
  });

  /** What the agents are doing, across every served project: the runs live now or ended in the last day, newest first, each with its latest updates. */
  app.get("/api/feed", (c) => {
    const home = d.userHome ?? homedir();
    const since = Date.now() - 86_400_000;
    const feed = d.projects().flatMap((p) =>
      feedView(db.runFeed(p.project, since, FEED_TYPES, FEED_PER_RUN).map((r) => ({ ...r, events: r.events.map((e) => ({ ...e, summary: summaryOf({ ...e, role: null }, p.repo, home) })) }))).map((f) => ({ ...f, project: p.project, last: f.items[0]?.ts ?? f.run.started_at })),
    );
    feed.sort((a, b) => b.last - a.last);
    return c.json({ feed: feed.slice(0, 20).map(({ last: _, ...f }) => f) });
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let wake: (() => void) | null = null;
      const listener = () => wake?.();
      d.listeners.add(listener);
      stream.onAbort(() => {
        d.listeners.delete(listener);
        wake?.();
      });
      await stream.writeSSE({ event: "changed", data: "" });
      while (!stream.aborted) {
        // A ping every 25 s keeps the connection open through idle proxies and sleeping tabs.
        const pinged = await new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(true), 25_000);
          wake = () => {
            clearTimeout(t);
            resolve(false);
          };
        });
        if (stream.aborted) break;
        await stream.writeSSE({ event: pinged ? "ping" : "changed", data: "" });
      }
    }),
  );

  // What a run's `shogun-issue` asks for, with the run's own secret (`allowed`): the run manager does the
  // tracker's work, so the Linear key never enters a session and every change is an event. Registered
  // before the hooks' route, so a POST to `…/issues` is never taken for a hook.

  /** The run a `shogun-issue` call comes from: live, of a served project, never a chat's session. */
  const issueRun = (c: Context): { p: Served; run: RunRow } => {
    const id = c.req.param("runId") ?? "";
    if (id.startsWith(HR_PREFIX) || id.startsWith(PM_PREFIX)) throw new Forbidden("shogun-issue works in a run's session only, not in a chat's");
    const run = db.getRun(id);
    const p = run ? d.projects().find((x) => x.project === run.project) : undefined;
    if (!run || !p) throw new NotFound("no run of a served project has that id");
    if (!LIVE.includes(run.status)) throw new Forbidden("this run has ended: shogun-issue works only while its run is live");
    return { p, run };
  };
  const issueParam = (c: Context): string => {
    const id = c.req.param("issue") ?? "";
    if (!ISSUE_ID.test(id)) throw new Error("an issue id is a number or a key like ENG-123");
    return id;
  };
  app.get("/api/hooks/:runId/issues", async (c) => {
    const { p } = issueRun(c);
    const search = c.req.query("search");
    const limit = c.req.query("limit");
    if (search !== undefined && search.length > 200) throw new Error("a search of at most 200 characters");
    if (limit !== undefined && !(/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= ISSUE_LIST_MAX)) throw new Error(`--limit takes a number from 1 to ${ISSUE_LIST_MAX}`);
    return c.json({ issues: await p.runs.issueList({ ...(search ? { search } : {}), ...(limit ? { limit: Number(limit) } : {}) }) });
  });
  app.get("/api/hooks/:runId/issues/:issue", async (c) => {
    const { p } = issueRun(c);
    const id = issueParam(c);
    const view = await p.runs.issueView(id);
    if (!view) throw new NotFound(`there is no issue ${issueRef(id)} in the project's tracker`);
    return c.json(view);
  });
  app.post("/api/hooks/:runId/issues", async (c) => {
    const { p, run } = issueRun(c);
    const body = z.object({ title: z.string().transform((s) => s.replace(/\s+/g, " ").trim()), body: z.string() }).parse(await c.req.json());
    const issue = await p.runs.fileIssue(body.title, body.body, run.role, run.id, true);
    auditCache.delete(p.project);
    return c.json({ issue: { id: issue.id, ref: issueRef(issue.id), title: issue.title, url: issue.url } });
  });
  app.post("/api/hooks/:runId/issues/:issue/comment", async (c) => {
    const { p, run } = issueRun(c);
    const id = issueParam(c);
    const { body } = z.object({ body: z.string() }).parse(await c.req.json());
    await p.runs.commentIssue(id, body, run);
    return c.json({ message: `commented on ${issueRef(id)}` });
  });

  // A session knows its run, not its project: the run says which project's manager hears it.
  app.post("/api/hooks/:runId/:event", async (c) => {
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    // A chat's session (HR's, the product manager's) is told from a run by its id's prefix.
    const id = c.req.param("runId");
    if (id.startsWith(HR_PREFIX) || id.startsWith(PM_PREFIX)) {
      const chat = d.projects().flatMap((x) => [x.hr, x.pm]).find((x) => x?.owns(id));
      chat?.onHook(id, c.req.param("event"), payload);
      return c.json({ ok: true });
    }
    const run = db.getRun(c.req.param("runId"));
    const p = run && d.projects().find((x) => x.project === run.project);
    // The account the session runs on, as its forwarder says: empty for the owner's own login, missing from an older forwarder.
    const account = c.req.header("x-shogun-account");
    // An agent at work is activity: what it reports (but a tool about to run, or its status line) is checked against the pull request as it is now.
    p?.tracker.active?.();
    if (!["PreToolUse", "Status"].includes(c.req.param("event"))) p?.codeHost.active?.();
    if (p) await p.runs.onHook(run.id, c.req.param("event"), payload, c.req.header("x-shogun-signal"), false, account === undefined ? undefined : account || null);
    return c.json({ ok: true });
  });

  // ---- one project ----

  app.get("/api/p/:project/state", (c) => {
    const p = served(c);
    const live = db.liveRuns(p.project);
    const recent = db.recentRuns(30, p.project);
    const byId = new Map([...live, ...recent].map((r) => [r.id, r]));
    return c.json({
      project: p.project,
      baseBranch: p.baseBranch,
      mode: d.mode(p.project),
      settings: { ...settingsView(here(p), p.project), goalRead: p.roles().some((r) => r.prompt.includes("{{goal}}") && isOn(r, rolesOff(p.config, p.roles()))), goalSuggestion: goalSuggestionOf(p.project) },
      machine: d.machine(p),
      plan: p.plan,
      runs: live,
      waiting: db.waitingRuns(p.project).length,
      recent,
      touches: [7, 30].map((days) => db.touchStats(days, Date.now(), p.project)),
      tokens: [7, 30].map((days) => db.tokenStats(days, Date.now(), p.project)),
      cards: db.openCards(undefined, p.project).map((card) => ({ ...card, run: card.run_id ? (byId.get(card.run_id) ?? db.getRun(card.run_id)) : null })),
      snoozed: snoozed(p.project),
      parks: p.runs.parks(Date.now()),
      started: isStarted(db, p.project),
      heartbeat: heartbeat(p),
    });
  });

  /** Which stage each piece of the project's work is in, from the plan, the runs, the cards and the pull requests. */
  const pipelineOf = (p: Served, now: number) => {
    const live = db.liveRuns(p.project);
    const cards = db.openCards(undefined, p.project).map((card) => ({ ...card, run: card.run_id ? (live.find((r) => r.id === card.run_id) ?? db.getRun(card.run_id)) : null }));
    const handed = db.followedRuns(p.project);
    const mode = d.mode(p.project);
    return { live, cards, handed, mode, view: pipelineView({ config: here(p), mode, plan: p.plan, live, cards, handed, merged: db.mergedRuns(now - 7 * 86_400_000, p.project), autoMerged: db.autoMergedPrs(now - 7 * 86_400_000, p.project), line: p.runs.mergeLineView(), since: db.since(p.project), parks: p.runs.parks(now), shipped: shippedOf(p), now }) };
  };
  app.get("/api/p/:project/pipeline", (c) => c.json(pipelineOf(served(c), Date.now()).view));

  /** How the owner queues an issue on this project's tracker, for Home's next when nothing is ready. */
  const howToQueue = (config: Served["config"]) => (config.tracker.kind === "linear" && config.tracker.readyState ? `move an issue to ${config.tracker.readyState}` : `label an issue \`${config.tracker.readyLabel}\``);

  /** For each handed-over pull request, when its checks turned red (`redSince`), from its last run's events, and when the base branch's red began holding it (`baseRed`: a handed-over one, or a fresh one whose run waits in checking); absent while they are not. */
  const redOf = (handed: RunRow[], live: RunRow[]) => {
    const last = new Map<number, string>();
    for (const r of handed) last.set(r.pr!, r.id);
    const redSince = new Map<number, number>();
    const baseRed = new Map<number, number>();
    for (const [pr, id] of last) {
      const e = db.latestEvent(id, ["pr.red", "pr.green"]);
      if (e?.type === "pr.red") redSince.set(pr, e.ts);
    }
    for (const [pr, id] of [...last, ...live.filter((r) => r.status === "checking" && r.pr != null).map((r) => [r.pr!, r.id] as const)]) {
      const e = db.latestEvent(id, ["base.red", "base.green"]);
      if (e?.type === "base.red") baseRed.set(pr, e.ts);
    }
    return { redSince, baseRed };
  };

  /** Home: what needs the owner, what has stopped and why, and the stage strip. */
  const homeOf = (p: Served, now: number) => {
    const { live, cards, handed, mode, view } = pipelineOf(p, now);
    const { redSince, baseRed } = redOf(handed, live);
    const ended = db.lastEnded(p.project);
    const times = [...live.map((r) => r.started_at), ...(ended == null ? [] : [ended])];
    const codeHostWait = new Map(live.filter((r) => r.status === "checking").flatMap((r) => {
      const e = db.latestEvent(r.id, ["checks.wait"]);
      return e?.summary === noAnswer(r.pr) ? [[r.id, e.ts] as const] : [];
    }));
    const attention = attentionView({ mode, pipeline: view, parks: p.runs.parks(now), cards, live, free: p.plan?.free ?? 0, lastChange: times.length ? Math.max(...times) : null, redSince, baseRed, codeHostWait, baseBranch: p.baseBranch, canPlan: true, howToQueue: howToQueue(p.config), limit: limitOf(p, now), deployFailed: deployFailedOf(p), started: isStarted(db, p.project), now });
    return { ...attention, stages: view.stages };
  };
  app.get("/api/p/:project/home", (c) => c.json(homeOf(served(c), Date.now())));

  /** The timeline: the project's issues in motion, one line each, newest first, from the pipeline, the runs, the cards and the pull requests. */
  app.get("/api/p/:project/timeline", (c) => c.json(timelineOf(served(c), Date.now())));
  const timelineOf = (p: Served, now: number) => {
    const { live, cards, handed, view } = pipelineOf(p, now);
    return timelineView({ pipeline: view, live, ended: db.recentRuns(200, p.project), cards, redSince: redOf(handed, live).redSince, autoMerged: db.autoMergedPrs(now - 7 * 86_400_000, p.project), autoMerge: here(p).merge.auto, parks: p.runs.parks(now), shipped: shippedOf(p), pulled: db.pulledIssues(p.project, now - 7 * 86_400_000), rehomes: db.eventsOfType(p.project, "run.rehome", now - 7 * 86_400_000), now });
  };

  /** The issues the owner parked, each with what it waits for; and the owner's "unpark now". */
  app.get("/api/p/:project/parks", (c) => c.json({ parks: served(c).runs.parks(Date.now()) }));
  /** The owner parks an issue with no card to type on (Jarvis's park_issue): the inbox's `wait …` words, a live run on it stopped. */
  app.post("/api/p/:project/park/:issue", async (c) => {
    const p = served(c);
    const issue = c.req.param("issue");
    if (!ISSUE_ID.test(issue)) throw new Error("an issue id is a number or a key like ENG-123");
    const { wait } = z.object({ wait: z.string().min(1).max(400) }).parse(await c.req.json());
    const probe = parseWait(wait);
    if (!probe) throw new Error(`"${wait.slice(0, 80)}" is not a wait: wait until 2026-10-20, wait 3 days, wait for #41, wait for PR #41, wait for https://…, wait for pkg@1.2.3, wait for owner/repo#12 or wait for owner/repo PR 34`);
    await p.runs.park(issue, probe, "owner");
    for (const r of db.liveRuns(p.project).filter((r) => r.issue === issue)) await p.runs.stop(r.id, "owner");
    auditCache.delete(p.project);
    d.changed();
    return c.json({ parks: p.runs.parks(Date.now()) });
  });
  app.post("/api/p/:project/park/:issue/unpark", async (c) => {
    const p = served(c);
    await p.runs.unpark(c.req.param("issue"), "owner", "the owner unparked it");
    void d.dispatch();
    return c.json({ parks: p.runs.parks(Date.now()) });
  });

  /** Where each merged pull request's deploy stands, by pull request, when the project follows deploys; undefined otherwise. */
  const shippedOf = (p: Served) => (deploySource(p.config) ? new Map(db.shipped(p.project).map((s) => [s.pr, { state: s.state, liveAt: s.live_at, url: s.deploy_url }])) : undefined);
  /** The merged pull requests whose deploy failed, with the issue each came from, for Home's stopped items. */
  const deployFailedOf = (p: Served) => {
    const failed = (deploySource(p.config) ? db.shipped(p.project) : []).filter((s) => s.state === "failed");
    if (!failed.length) return undefined;
    const merged = db.mergedRuns(Date.now() - DEPLOY_WINDOW_MS, p.project);
    return failed.map((s) => {
      const r = merged.find((m) => m.pr === s.pr);
      return { pr: s.pr, issue: r?.issue ?? "", title: r?.title ?? `pull request #${s.pr}`, run: r?.id ?? null, since: s.updated_at };
    });
  };

  /** What got merged: the counts (and how many shogun-flow merged on its own), touches and tokens per merged pull request, and the merged pull requests, newest first. */
  app.get("/api/p/:project/done", (c) => {
    const p = served(c);
    const now = Date.now();
    const shipped = shippedOf(p);
    const pullRequests = db.mergedPrs(200, p.project).map((pr) => {
      const s = shipped?.get(pr.pr);
      return s ? { ...pr, deploy: { state: s.state, words: shipWords({ state: s.state, liveAt: s.liveAt, mergedAt: pr.merged_at }), liveAt: s.liveAt, url: s.url } } : pr;
    });
    return c.json({
      merged: { day: db.touchStats(1, now, p.project).merged, week: db.touchStats(7, now, p.project).merged },
      auto: { day: db.autoMerged(1, now, p.project), week: db.autoMerged(7, now, p.project) },
      touches: [7, 30].map((days) => db.touchStats(days, now, p.project)),
      tokens: [7, 30].map((days) => db.tokenStats(days, now, p.project)),
      since: db.since(p.project),
      now,
      pullRequests,
      // The median from merge to live over the week's shipped merges; null without a deploy workflow or a merge that went live.
      liveMedian: shipped ? liveMedian(db.shipped(p.project).map((s) => ({ pr: s.pr, mergedAt: s.merged_at, state: s.state, liveAt: s.live_at, run: null }))) : null,
    });
  });

  /** History, a page of issues at a time: `?q=` a search by number or title, `?before=` the `next` of the page above, `?limit=` up to 200. */
  app.get("/api/p/:project/history", (c) => {
    const limit = Number(c.req.query("limit"));
    return c.json(db.historyPage(served(c).project, { q: c.req.query("q")?.slice(0, 200) ?? null, before: c.req.query("before")?.slice(0, 300) ?? null, limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50 }));
  });

  /** Every run on an issue, oldest first, each with how it ended and its tokens: for Jarvis to find the one to watch, and to say what it used. */
  app.get("/api/p/:project/issues/:issue/runs", (c) => {
    const p = served(c);
    const runs = db.issueRuns(p.project, c.req.param("issue").replace(/^#/, "").slice(0, 80));
    return c.json({ runs: runs.map((r) => ({ id: r.id, issue: r.issue, title: r.title, role: r.role, status: r.status, stage: r.stage, pr: r.pr, started_at: r.started_at, ended_at: r.ended_at, ending: endingOf(r), tokens_in: r.tokens_in, tokens_out: r.tokens_out, tokens_cache_read: r.tokens_cache_read, tokens_cache_write: r.tokens_cache_write, model: r.model, tier: r.tier ?? null })) });
  });

  app.get("/api/p/:project/runs/:id", async (c) => {
    const p = served(c);
    const run = runOf(p, c.req.param("id"));
    const captured = await d.sessions.capture(run.session, 200);
    // `bare`: without the lines that echo the session's own prompt, which a reader would take for the agent's words.
    const screen = c.req.query("bare") && captured ? withoutPrompt(captured, p.runs.promptOf(run.id)) : captured;
    return c.json({ run, revertedBy: run.pr != null && run.merged_at != null ? db.revertOf(run.project, run.pr) : null, events: db.runEvents(run.id).map((e) => ({ ...e, summary: summaryOf({ ...e, role: null }, served(c).repo, d.userHome ?? homedir()) })), cards: db.openCards(run.id, undefined, true), screen, attach: d.sessions.attachCommand(run.session) });
  });

  app.post("/api/p/:project/runs", async (c) => {
    const p = served(c);
    // GitHub's issues are numbers, Linear's are keys (`ENG-123`).
    const { issue } = z.object({ issue: z.union([z.number().int().positive().transform(String), z.string().regex(/^[\w-]{1,64}$/)]) }).parse(await c.req.json());
    if (!permissionsHere(db, p.project, p.config)) throw new Error("choose how agents may act first (settings)");
    const found = await p.tracker.issue(issue);
    if (!found) throw new Error(`${issueRef(issue)} was not found`);
    return c.json({ run: await p.runs.start(found, "owner") });
  });

  app.post("/api/p/:project/runs/:id/reply", async (c) => {
    const p = served(c);
    const run = runOf(p, c.req.param("id"));
    const { text } = z.object({ text: z.string().min(1).max(20_000) }).parse(await c.req.json());
    await p.runs.reply(run.id, text);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/runs/:id/keys", async (c) => {
    const p = served(c);
    const run = runOf(p, c.req.param("id"));
    const { keys } = z.object({ keys: z.array(z.string().regex(/^[\w-]{1,12}$/)).min(1).max(20) }).parse(await c.req.json());
    await p.runs.keys(run.id, keys);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/runs/:id/stop", async (c) => {
    const p = served(c);
    await p.runs.stop(runOf(p, c.req.param("id")).id);
    return c.json({ ok: true });
  });

  /**
   * The owner grants the secrets a blocked card asks for to its run (`RunManager.grant`). `values`
   * are typed on the card for those the project keeps none of, from this machine only (a remote
   * request may grant what is kept, never type a value): each goes into the store under the project,
   * with a `secret` event. What is still missing is answered (`missing`) and nothing is granted.
   * Errors name a secret, never its value.
   */
  const grantSecrets = async (c: Context, p: Served, card: Card, values: Record<string, string>, always = false): Promise<{ ok: true } | { ok: false; missing: string[] }> => {
    const run = card.run_id ? db.getRun(card.run_id) : null;
    if (card.status !== "open") throw new Error("this card is no longer open");
    const asked = run ? p.runs.askedOn(card) : [];
    if (!run || !asked.length) throw new Error("this card asks for no secret");
    if (!LIVE.includes(run.status)) throw new Error(`the ${run.role}'s run has ended: there is no session to grant a secret to`);
    const typed = Object.entries(values).map(([name, value]) => [name, value.trim()] as const).filter(([, value]) => value);
    if (typed.length && !LOCAL_HOST.test(c.req.header("host") ?? "")) throw new Forbidden("type the secret on the card in the inbox on this machine");
    for (const [name, value] of typed) {
      if (!asked.includes(name)) throw new Error(`${JSON.stringify(name.slice(0, 40))} is not a secret this card asks for`);
      const problem = envValueProblem(value);
      if (problem) throw new Error(`${name}: ${problem}`);
    }
    for (const [name, value] of typed) {
      d.secrets.setFor(p.project, name, value);
      db.addEvent(p.project, null, "owner", "secret", `${name} set for ${p.project} on the board`);
    }
    const missing = p.runs.missingSecrets(card, typed.map(([name]) => name));
    if (missing.length) return { ok: false, missing };
    await p.runs.grant(card.id, "owner", { always });
    return { ok: true };
  };

  /** "Do it for me" on a card asking for a secret, with the values typed on it when the project keeps none; `always` makes the grant standing for the project. */
  app.post("/api/p/:project/cards/:id/grant", async (c) => {
    const p = served(c);
    const card = cardOf(p, c.req.param("id"));
    const { values, always } = z.object({ values: z.record(z.string(), z.string().max(20_000)).optional(), always: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await grantSecrets(c, p, card, values ?? {}, always));
  });

  /** The project's secrets as Settings lists them: names only. */
  const keptNames = (p: Served): string[] => {
    try {
      return d.secrets.keptFor(p.project);
    } catch {
      return [];
    }
  };
  app.get("/api/p/:project/grants", (c) => {
    const p = served(c);
    return c.json({ grants: p.runs.grantList(keptNames(p)) });
  });
  /** A name off the standing list: later sessions start without it. Live ones keep what they have. */
  app.post("/api/p/:project/grants/:name/revoke", (c) => {
    const p = served(c);
    const name = c.req.param("name");
    if (!p.runs.revoke(name)) throw new NotFound(`${name} is not granted to every run of ${p.project}`);
    return c.json({ grants: p.runs.grantList(keptNames(p)) });
  });
  /** The kept value cleared, and the standing grant with it. A local Host only (above). */
  app.post("/api/p/:project/grants/:name/forget", (c) => {
    const p = served(c);
    const name = c.req.param("name");
    if (envNameProblem(name) || !(keptNames(p).includes(name) || p.runs.standing().includes(name))) throw new NotFound(`${p.project} keeps no ${name.slice(0, 40)}`);
    d.secrets.setFor(p.project, name, null);
    p.runs.forget(name);
    return c.json({ grants: p.runs.grantList(keptNames(p)) });
  });

  /**
   * "I'll do it" on a card asking for a secret: the owner's own Claude Code session in the run's
   * worktree (`RunManager.byHand`), from this machine only, since it runs as the owner and is
   * reached through tmux. Answers the command that attaches to it.
   */
  const byHand = async (c: Context, p: Served, card: Card): Promise<{ attach: string }> => {
    if (!LOCAL_HOST.test(c.req.header("host") ?? "")) throw new Forbidden("start your own session from the inbox on this machine");
    return { attach: await p.runs.byHand(card.id) };
  };

  app.post("/api/p/:project/cards/:id/by-hand", async (c) => {
    const p = served(c);
    return c.json(await byHand(c, p, cardOf(p, c.req.param("id"))));
  });

  app.post("/api/p/:project/cards/:id/answer", async (c) => {
    const p = served(c);
    const card = cardOf(p, c.req.param("id"));
    // `issue`: on the one question about unqueued blockers, the answer for that waiting issue alone.
    const body = z.object({ option: z.number().int().min(0).optional(), text: z.string().min(1).max(20_000).optional(), issue: z.string().min(1).max(60).optional() }).parse(await c.req.json());
    // A card asking for a secret, answered by its choice (the keyboard, Jarvis): a grant takes only what is kept; a value is typed on the card in the inbox.
    const choice = body.option !== undefined ? card.choices[body.option]?.label : body.text?.trim();
    if (card.kind === "blocked" && choice === BY_HAND && card.choices.some((x) => x.label === BY_HAND)) return c.json({ ok: true, ...(await byHand(c, p, card)) });
    const grantRun = card.kind === "blocked" && (choice === GRANT || choice === SKIP_SECRET) && card.choices.some((x) => x.label === GRANT) && card.run_id ? db.getRun(card.run_id) : null;
    if (grantRun) {
      if (choice === SKIP_SECRET) {
        await p.runs.skipSecret(card.id);
        return c.json({ ok: true });
      }
      const granted = await grantSecrets(c, p, card, {});
      if (!granted.ok) return c.json({ error: `type ${granted.missing.length === 1 ? `${granted.missing[0]}'s value` : `the values of ${namesText(granted.missing)}`} on the card in the inbox, on this machine: it is kept there for ${p.project}`, missing: granted.missing }, 400);
      return c.json({ ok: true });
    }
    if (card.kind === "suggestion") {
      await answerSuggestion(p, card, body.option === 0);
      return c.json({ ok: true });
    }
    if (card.kind === "proposal") {
      if (proposalOf(card)?.kind === "triage-rule") p.runs.learn.choose(card, body.option ?? -1);
      else if (body.option === 0) await applyProposal(p, card);
      else declineProposal(p, card);
      return c.json({ ok: true });
    }
    const label = body.option !== undefined ? card.choices[body.option]?.label : body.text;
    const host = label ? hostOfChoice(label) : null;
    const offersAllow = card.choices.some((choice) => {
      const choiceHost = hostOfChoice(choice.label);
      return choiceHost !== null && choice.label === allowLabel(choiceHost);
    });
    const offered = host !== null && card.choices.some((choice) => choice.label === allowLabel(host));
    // Only an answer naming a host the card offers, or one this machine never opens, is a host allow: "Allow overwrite" or "allow it" is the agent's.
    if (offersAllow && host && (offered || closedHost(host))) {
      if (card.status !== "open") return c.json({ error: "this card is no longer open" }, 400);
      if (!allowable(host)) return c.json({ error: "this machine stays closed to sessions" }, 400);
      const run = card.run_id ? db.getRun(card.run_id) : null;
      if (!run || !p.runs.wasRefused(run, host)) return c.json({ error: "this host was not refused on this run" }, 400);
      if (!p.config.agent.hosts.some((item) => item.toLowerCase() === host)) {
        const updated = await applyConfig(p, { agent: { hosts: [...p.config.agent.hosts, host] } }, "owner");
        if (updated.status !== 200) return c.json(updated.body, updated.status);
      }
      await p.runs.allowHost(card.id, host);
      return c.json({ ok: true });
    }
    await p.runs.answer(card.id, body);
    // A stuck issue's answer changes the plan: the next pass is now, not in a minute.
    if (card.kind === "stuck") void d.dispatch();
    // A task done or sent back changes the open issues: Next and Planning read them again.
    if (card.kind === "task") auditCache.delete(p.project);
    return c.json({ ok: true });
  });

  /** The owner snoozes a card: out of the inbox, the counts and the phone for four hours, then back as new. */
  /**
   * The owner overrules a decision the CTO made for them (`RunManager.overrule`): their own answer, one of the card's
   * choices by index or a few words. `late` says plainly when nothing could be changed any more.
   */
  app.post("/api/p/:project/cards/:id/overrule", async (c) => {
    const p = served(c);
    const card = cardOf(p, c.req.param("id"));
    const body = z.object({ option: z.number().int().min(0).optional(), text: z.string().trim().min(1).max(2000).optional() }).parse(await c.req.json().catch(() => ({})));
    let result: { sent: boolean; late: string | null };
    try {
      result = await p.runs.overrule(card.id, body);
    } catch (e) {
      throw new FieldError("text", (e as Error).message);
    }
    d.changed();
    return c.json({ ...result, decision: decisionsView(p.runs.decisions().filter((x) => x.id === card.id))[0] ?? null });
  });

  app.post("/api/p/:project/cards/:id/snooze", (c) => {
    const p = served(c);
    const card = cardOf(p, c.req.param("id"));
    p.runs.snooze(card.id);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/cards/:id/dismiss", async (c) => {
    const p = served(c);
    const card = cardOf(p, c.req.param("id"));
    if (card.kind === "suggestion") await answerSuggestion(p, card, false);
    else if (card.kind === "proposal" && proposalOf(card)?.kind === "triage-rule") p.runs.learn.dismissed(card);
    else if (card.kind === "proposal") declineProposal(p, card);
    else p.runs.dismiss(card.id);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/mode", async (c) => {
    const p = served(c);
    const { mode: next } = z.object({ mode: z.enum(["dry", "live"]) }).parse(await c.req.json());
    if (next === "live" && !isStarted(db, p.project)) throw new Error("finish setup and press start first");
    if (next === "live" && !permissionsHere(db, p.project, p.config)) throw new Error("choose how agents may act first (settings)");
    if (next === "live") await refuseOther(p);
    d.setMode(p.project, next);
    db.addEvent(p.project, null, "owner", "mode", next === "live" ? "went live" : "turned off");
    void d.dispatch();
    d.changed();
    return c.json({ mode: next });
  });

  /** The setup page a project shows until it is started: each section reads what is already true. */
  app.get("/api/p/:project/setup", async (c) => c.json(await setup(served(c))));

  /** Start: the project goes live, once nothing blocks it. The checks run again for this decision. */
  app.post("/api/p/:project/setup/start", async (c) => {
    const p = served(c);
    const view = await setup(p, true);
    if (view.blockers.length) return c.json({ error: `finish setup first: ${view.blockers.map((b) => b.detail).join("; ")}` }, 400);
    // A failed sandbox probe asks the owner first: the sandbox is what keeps a session off the logins.
    const { sandbox } = z.object({ sandbox: z.boolean().optional() }).parse(await c.req.json().catch(() => ({})));
    if (view.probe?.failed && !sandbox) return c.json({ error: `${SANDBOX_ASK} ${view.probe.detail}`, ask: "sandbox" }, 400);
    await refuseOther(p);
    // What this machine chose is written down, so a later pull of the shared config changes neither.
    db.setSetting(`${p.project}:permissions`, permissionsHere(db, p.project, p.config)!);
    db.setSetting(`${p.project}:merge.auto`, autoMergeHere(db, p.project, p.config) ? "on" : "off");
    db.setSetting(`${p.project}:started`, "yes");
    d.setMode(p.project, "live");
    db.addEvent(p.project, null, "owner", "mode", "went live");
    db.addEvent(p.project, null, "owner", "setup", "started: the project went live");
    if (view.probe?.failed) db.addEvent(p.project, null, "owner", "setup", `started with the sandbox probe failing: ${view.probe.detail}`);
    d.probe?.now(p.project);
    void d.dispatch();
    d.changed();
    return c.json(await setup(p));
  });

  /** The owner's "probe again": the sandbox probe in a throwaway session now, though nothing that decides it changed. */
  app.post("/api/p/:project/setup/probe", async (c) => {
    const p = served(c);
    if (!probeOf(p).probe) throw new Error("no Claude Code session runs for this project: there is no sandbox to probe");
    if (!d.probe?.running()) {
      db.addEvent(p.project, null, "owner", "setup", "asked for the sandbox probe again");
      d.probe?.now(p.project, true);
      d.changed();
    }
    return c.json(await setup(p));
  });

  /** Turns auto-merge on or off on this machine. */
  const setAutoMerge = (p: Served, on: boolean, by: "owner" | "hr" = "owner") => {
    db.setSetting(`${p.project}:merge.auto`, on ? "on" : "off");
    db.addEvent(p.project, null, by, "settings", `on this machine: auto-merge ${on ? "on" : "off"}`);
  };

  /** Opens or closes the project's local stack on this machine; the sandbox probe proves the opened sandbox when it is due. */
  const setLocalStack = (p: Served, on: boolean, by: "owner" | "hr" = "owner") => {
    db.setSetting(`${p.project}:localStack`, on ? "on" : "off");
    db.addEvent(p.project, null, by, "settings", `on this machine: local stack ${on ? "on" : "off"}`);
    d.probe?.now(p.project);
  };

  /** The setup page's answer to "the local stack is on in the shared config: turn it on here too?". */
  app.post("/api/p/:project/setup/local-stack", async (c) => {
    const p = served(c);
    const { on } = z.object({ on: z.boolean() }).parse(await c.req.json());
    if (on && !p.config.agent.localStack) throw new Error("the local stack is off in shogun.config.json: turn it on in settings");
    setLocalStack(p, on);
    d.changed();
    return c.json(await setup(p));
  });

  /** The setup page's answer to "auto-merge is on in the shared config: turn it on here too?". */
  app.post("/api/p/:project/setup/auto-merge", async (c) => {
    const p = served(c);
    const { on, unprotected: acknowledged } = z.object({ on: z.boolean(), unprotected: z.boolean().optional() }).parse(await c.req.json());
    if (on && !p.config.merge.auto) throw new Error("auto-merge is off in shogun.config.json: turn it on in settings");
    const refused = on ? await unprotectedRefusal(p, !!acknowledged, "owner") : null;
    if (refused) return c.json({ error: refused, ask: "unprotected" }, 400);
    setAutoMerge(p, on);
    // Turning it on makes the hold label, as Settings does.
    if (on) await p.codeHost.setup().catch(() => {});
    d.changed();
    return c.json(await setup(p));
  });

  /**
   * The owner's yes to auto-merge already on with no branch protection: a project that went live before
   * it was asked keeps merging, and the standing line on Settings and setup goes quiet.
   */
  app.post("/api/p/:project/setup/unprotected", async (c) => {
    const p = served(c);
    if (!unprotectedAcknowledged(db, p.project)) {
      acknowledgeUnprotected(p);
      d.changed();
    }
    return c.json(await setup(p));
  });

  /** Back to the setup page: a dry run until it is started again. Running sessions go on. */
  app.post("/api/p/:project/setup/again", async (c) => {
    const p = served(c);
    db.setSetting(`${p.project}:started`, "no");
    d.setMode(p.project, "dry");
    db.addEvent(p.project, null, "owner", "setup", "back to setup: off until started again");
    d.changed();
    return c.json(await setup(p));
  });

  /** Every open issue and what in the backlog would stall a run. A tracker that cannot be read answers 400. */
  app.get("/api/p/:project/issues/audit", async (c) => c.json(await audit(served(c))));

  /**
   * Files a new issue in the project's tracker, on no queue (`issues/mark` queues it): an
   * `issue.opened` event by the owner, and the id noted as seen so the audit does not write a second.
   */
  app.post("/api/p/:project/issues/new", async (c) => {
    const p = served(c);
    const body = z
      .object({
        title: z.string().transform((s) => s.replace(/\s+/g, " ").trim()).pipe(z.string().min(1, "the issue needs a title").max(TITLE_MAX, `a title of at most ${TITLE_MAX} characters`)),
        body: z.string().max(BODY_MAX, `a description of at most ${BODY_MAX} characters`).default(""),
      })
      .parse(await c.req.json());
    if (!p.tracker.create) throw new Error(`the ${p.tracker.kind} tracker cannot file an issue from the board`);
    const issue = await p.tracker.create(body.title, body.body.trim());
    auditCache.delete(p.project);
    const key = `${p.project}:issues.seen`;
    const raw = db.setting(key);
    if (raw) db.setSetting(key, JSON.stringify([...(JSON.parse(raw) as string[]), issue.id].slice(-2000)));
    db.addEvent(p.project, null, "owner", "issue.opened", `${issueRef(issue.id)} ${issue.title}`.slice(0, 300));
    d.changed();
    return c.json({ issue: { id: issue.id, title: issue.title, url: issue.url }, written: !issueFlags(issue).includes("no-done-when") });
  });

  /** Queues issues from the audit, the planning page or Next: to build (the ready label, or Linear's ready state), to plan first, off both queues, on the next list (`next`), or dropped (`drop`: closed where the tracker closes, else won't do). */
  app.post("/api/p/:project/issues/mark", async (c) => {
    const p = served(c);
    const ids = z.array(z.string().regex(ISSUE_ID, "an issue id is a number or a key like ENG-123")).max(MARK_MAX, `at most ${MARK_MAX} issues at a time`);
    const body = z.object({ ready: ids.optional(), plan: ids.optional(), off: ids.optional(), next: ids.optional(), drop: ids.optional() }).parse(await c.req.json());
    const lists = { ready: [...new Set(body.ready ?? [])], plan: [...new Set(body.plan ?? [])], off: [...new Set(body.off ?? [])], next: [...new Set(body.next ?? [])], drop: [...new Set(body.drop ?? [])] };
    const all = [...lists.ready, ...lists.plan, ...lists.off, ...lists.next, ...lists.drop];
    if (!all.length) throw new Error("choose the issues to queue");
    if (all.length > MARK_MAX) throw new Error(`at most ${MARK_MAX} issues at a time`);
    const twice = [...new Set(all.filter((id, i) => all.indexOf(id) !== i))];
    if (twice.length) throw new Error(`${twice.map(issueRef).join(", ")}: to build, to plan or off the queue, one of them`);
    auditCache.delete(p.project);
    const NOTE = {
      ready: "The owner queued this issue to build from shogun-flow's board.",
      plan: "The owner queued this issue to plan from shogun-flow's board: a planner writes it up first.",
      off: "The owner took this issue off shogun-flow's queue from the board.",
      next: "The owner lined this issue up next from shogun-flow's board.",
      drop: "The owner dropped this issue from shogun-flow's board.",
    };
    const done: Record<keyof typeof lists, string[]> = { ready: [], plan: [], off: [], next: [], drop: [] };
    let failed: string | null = null;
    for (const as of ["ready", "plan", "off", "next", "drop"] as const) {
      for (const id of lists[as]) {
        if (failed) break;
        try {
          if (as === "drop") await (p.tracker.close ? p.tracker.close(id, NOTE.drop) : p.tracker.mark(id, "wont-do", NOTE.drop));
          else await p.tracker.mark(id, as, NOTE[as]);
          done[as].push(id);
        } catch (e) {
          failed = `${issueRef(id)}: ${(e as Error).message}`;
        }
      }
    }
    const refs = (list: string[]) => list.map(issueRef).join(", ");
    const queued = [done.ready.length ? `${refs(done.ready)} to build` : "", done.plan.length ? `${refs(done.plan)} to plan` : ""].filter(Boolean).join("; ");
    if (queued) db.addEvent(p.project, null, "owner", "issues.mark", `queued ${queued}`);
    if (done.off.length) db.addEvent(p.project, null, "owner", "issues.unmark", `took ${refs(done.off)} off the queue`);
    if (done.next.length) db.addEvent(p.project, null, "owner", "issues.mark", `lined up ${refs(done.next)} next`);
    if (done.drop.length) db.addEvent(p.project, null, "owner", "issues.drop", `dropped ${refs(done.drop)}`);
    const what = [queued ? `queued ${queued}` : "", done.off.length ? `took ${refs(done.off)} off the queue` : "", done.next.length ? `lined up ${refs(done.next)} next` : "", done.drop.length ? `dropped ${refs(done.drop)}` : ""].filter(Boolean).join("; ");
    if (what) void d.dispatch();
    d.changed();
    if (failed) return c.json({ error: what ? `${what}, then stopped: ${failed}` : failed }, 400);
    return c.json(await audit(p));
  });

  /** The backlog pull's switch, per project and per machine (local state, like the mode): on, the dispatcher pulls from the next list while the queue is short. */
  /** The project's goal: what the product manager reads the backlog against; one paragraph the owner writes. */
  const goalOf = (project: string) => (db.setting(`${project}:goal`) ?? "").trim();
  /** A product manager's cached text (`<project>:pm.briefing`, `<project>:pm.goal`: `{ text, ts }`), or null. */
  const pmCached = (project: string, what: "briefing" | "goal"): { text: string; ts: number } | null => {
    const raw = db.setting(`${project}:pm.${what}`);
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as { text?: unknown; ts?: unknown };
      return typeof v.text === "string" && typeof v.ts === "number" ? { text: v.text, ts: v.ts } : null;
    } catch {
      return null;
    }
  };
  /** The goal the product manager suggests, only while the project has none. */
  const goalSuggestionOf = (project: string) => (goalOf(project) ? null : pmCached(project, "goal"));
  app.get("/api/p/:project/goal", (c) => c.json({ goal: goalOf(served(c).project) }));
  app.post("/api/p/:project/goal", async (c) => {
    const p = served(c);
    const { goal } = z.object({ goal: z.string().max(4000) }).parse(await c.req.json());
    const text = goal.trim();
    if (text) db.setSetting(`${p.project}:goal`, text);
    else db.deleteSetting(`${p.project}:goal`);
    // A goal written answers the product manager's suggestion: it is not offered again.
    if (text) db.deleteSetting(`${p.project}:pm.goal`);
    db.addEvent(p.project, null, "owner", "goal", text ? `the goal: ${text.split("\n")[0]}`.slice(0, 300) : "the goal was cleared");
    d.changed();
    return c.json({ goal: goalOf(p.project) });
  });

  app.post("/api/p/:project/pull", async (c) => {
    const p = served(c);
    const { on } = z.object({ on: z.boolean() }).parse(await c.req.json());
    if (on !== pullOn(p.project)) {
      db.setSetting(`${p.project}:pull`, on ? "on" : "off");
      db.addEvent(p.project, null, "owner", "settings", on ? "pull on: the next list feeds the queue while it is short" : "pull off: the next list stays as it is");
    }
    auditCache.delete(p.project);
    if (on) void d.dispatch();
    d.changed();
    return c.json(await audit(p));
  });

  /** The owner's rank of the next list: the issue ids first to last; issues not named follow in the tracker's order. */
  app.post("/api/p/:project/next/rank", async (c) => {
    const p = served(c);
    const { order } = z.object({ order: z.array(z.string().regex(ISSUE_ID, "an issue id is a number or a key like ENG-123")).max(200) }).parse(await c.req.json());
    const rank = [...new Set(order)];
    db.setSetting(`${p.project}:next.rank`, JSON.stringify(rank));
    db.addEvent(p.project, null, "owner", "issues.rank", rank.length ? `ranked the next list: ${rank.slice(0, 8).map(issueRef).join(", ")}${rank.length > 8 ? ", …" : ""}` : "cleared the next list's rank");
    auditCache.delete(p.project);
    d.changed();
    return c.json(await audit(p));
  });

  /** The pull requests waiting for the owner, each as the code host has it now: kept 20 s per project, and dropped after a merge. */
  const mergeCache = new Map<string, { at: number; items: Promise<MergeItem[]> }>();
  app.get("/api/p/:project/merge", async (c) => {
    const p = served(c);
    let hit = mergeCache.get(p.project);
    if (!hit || Date.now() - hit.at >= MERGE_TTL_MS) {
      hit = { at: Date.now(), items: p.runs.mergeQueue() };
      mergeCache.set(p.project, hit);
      hit.items.catch(() => mergeCache.delete(p.project));
    }
    // The merge line is the daemon's own state: read at each ask, so it moves as it merges.
    return c.json({ autoMerge: autoMergeHere(db, p.project, p.config), method: p.config.merge.method, holdLabel: p.config.tracker.holdLabel, line: p.runs.mergeLineView(), pullRequests: await hit.items });
  });

  /** One pull request as the daemon knows it: the code host's state, the runs on it, the last review and its place in the merge line. */
  app.get("/api/p/:project/pr/:pr", async (c) => {
    const p = served(c);
    const pr = z.coerce.number().int().positive().parse(c.req.param("pr"));
    const runs = db.prRuns(p.project, pr);
    const state = await p.codeHost.pr(pr).catch(() => null);
    return c.json({
      pr: state,
      runs: runs.map((r) => ({ id: r.id, issue: r.issue, title: r.title, role: r.role, status: r.status, stage: r.stage, ending: endingOf(r) })),
      review: runs.length ? p.runs.reviewOf(pr) : null,
      line: p.runs.mergeLineView().find((x) => x.pr === pr) ?? null,
    });
  });

  /** The owner's merge button: the daemon merges a green pull request without conflicts (`merged`), or updates one behind its base and merges it once green on the update (`updating`), or answers 400 with why it did neither. */
  app.post("/api/p/:project/merge/:pr", async (c) => {
    const p = served(c);
    const pr = z.coerce.number().int().positive().parse(c.req.param("pr"));
    mergeCache.delete(p.project);
    const done = await p.runs.mergeByOwner(pr);
    return c.json({ ok: true, done });
  });

  /** The owner's revert of a merged pull request: a revert pull request waits on Merge, and the issue is open again; 400 with why when it is not opened. */
  app.post("/api/p/:project/revert/:pr", async (c) => {
    const p = served(c);
    const pr = z.coerce.number().int().positive().parse(c.req.param("pr"));
    const run = await p.runs.revert(pr);
    mergeCache.delete(p.project);
    return c.json({ ok: true, pr: run.pr });
  });

  /** `look now`: a dispatch pass at once, every project's tracker read again. */
  app.post("/api/p/:project/dispatch", async (c) => {
    const p = served(c);
    db.addEvent(p.project, null, "owner", "dispatch.look", "looked at the tracker now");
    await d.dispatch();
    return c.json({ plan: p.plan, heartbeat: heartbeat(p) });
  });

  app.get("/api/p/:project/config", (c) => {
    const p = served(c);
    // How agents may act and auto-merge as this machine has them; `shared`, as the committed file has them.
    return c.json({ config: here(p), shared: { permissions: p.config.agent.permissions ?? null, autoMerge: p.config.merge.auto, localStack: p.config.agent.localStack }, unprotectedAcknowledged: unprotectedAcknowledged(db, p.project), defaults: DEFAULTS, home: { maxAgents: d.maxAgents() }, homeDefaults: { maxAgents: HomeConfigSchema.parse({}).maxAgents }, envFile: envFileView(p.config.agent.envFile, p.repo) });
  });

  /** The settings and the role files that differ from what is committed: commit them to share them. Null outside a git repository. */
  app.get("/api/p/:project/uncommitted", async (c) => {
    const p = served(c);
    return c.json({ uncommitted: await uncommitted(p.repo, p.config) });
  });

  /**
   * A patch on the project's `shogun.config.json`, checked against the schema and written back. A
   * change of the tracker's kind or team, or of the agent, serves the project again; its sessions go on.
   */
  app.post("/api/p/:project/config", async (c) => {
    const { patch, unprotected: acknowledged } = z.object({ patch: z.record(z.string(), z.unknown()), unprotected: z.boolean().optional() }).parse(await c.req.json());
    const r = await applyConfig(served(c), patch, "owner", !!acknowledged);
    return c.json(r.body, r.status);
  });

  /**
   * Applies a patch to a project's config: the one validated path the board's Settings and HR
   * both take, so the config file and the board never disagree. `by` says who changed it.
   */
  const applyConfig = async (p: Served, patch: Record<string, unknown>, by: "owner" | "hr", acknowledged = false) => {
    checksCache.delete(p.project);
    auditCache.delete(p.project);
    const parsed = ConfigSchema.safeParse(merge(JSON.parse(JSON.stringify(p.config)), patch));
    if (!parsed.success) {
      const fields = Object.fromEntries(parsed.error.issues.map((i) => [i.path.join("."), i.message]));
      return { status: 400 as const, body: { error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), fields } };
    }
    // How agents may act has no default on purpose: it can change, never be unset.
    if ((p.config.agent.permissions || permissionsHere(db, p.project, p.config)) && !parsed.data.agent.permissions) return { status: 400 as const, body: { error: "agent.permissions: choose prompts off or on; it cannot be unset", fields: { "agent.permissions": "choose prompts off or on; it cannot be unset" } } };
    const before = leaves(p.config);
    const after = leaves(parsed.data);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k));
    const base = parsed.data.workspace.baseBranch;
    if (changed.includes("workspace.baseBranch") && base && !(await branchExists(p.repo, base))) {
      const why = `there is no branch ${base} in this repository or on origin`;
      return { status: 400 as const, body: { error: `workspace.baseBranch: ${why}`, fields: { "workspace.baseBranch": why } } };
    }
    // Checked before anything is written: with no branch protection, auto-merge waits on the owner's say-so.
    const mergeWanted = (patch.merge as { auto?: unknown } | undefined)?.auto;
    const autoMergeOn = mergeWanted === true && parsed.data.merge.auto && !autoMergeHere(db, p.project, p.config);
    const refused = autoMergeOn ? await unprotectedRefusal(p, acknowledged, by) : null;
    if (refused) return { status: 400 as const, body: { error: refused, ask: "unprotected" as const } };
    // How agents may act and auto-merge are chosen per machine too: a patch naming them is this machine's choice.
    const wanted = (patch.agent as { permissions?: unknown } | undefined)?.permissions;
    if (wanted !== undefined && parsed.data.agent.permissions && parsed.data.agent.permissions !== permissionsHere(db, p.project, p.config)) {
      db.setSetting(`${p.project}:permissions`, parsed.data.agent.permissions);
      db.addEvent(p.project, null, by === "hr" ? "hr" : "owner", "settings", `on this machine: ${parsed.data.agent.permissions === "auto" ? "prompts off" : "prompts on"}`);
    }
    if (typeof mergeWanted === "boolean" && parsed.data.merge.auto === mergeWanted && mergeWanted !== autoMergeHere(db, p.project, p.config)) setAutoMerge(p, mergeWanted, by);
    const stackWanted = (patch.agent as { localStack?: unknown } | undefined)?.localStack;
    if (typeof stackWanted === "boolean" && parsed.data.agent.localStack === stackWanted && stackWanted !== localStackHere(db, p.project, p.config)) setLocalStack(p, stackWanted, by);
    if (autoMergeOn && !changed.length) await p.codeHost.setup().catch(() => {});
    if (!changed.length) return { status: 200 as const, body: { config: here(p), changed, reserved: false, warning: null as string | null, envFile: envFileView(p.config.agent.envFile, p.repo) } };
    // In place: the tracker, the notifier and the run manager read the config through this object.
    for (const [k, v] of Object.entries(parsed.data)) (p.config as Record<string, unknown>)[k] = v;
    saveConfig(p.repo, p.config);
    const what = changed.map((k) => `${k}=${after.get(k) ?? "default"}`).join(" ");
    if (by === "hr") p.hr?.changedByHr("settings", `HR changed ${what}`);
    else db.addEvent(p.project, null, "owner", "settings", what);
    const reserved = changed.some((k) => RESERVE.includes(k));
    let warning: string | null = null;
    if (reserved) {
      await d.reserve(p.project);
      db.addEvent(p.project, null, "shogun", "project.reserve", "served again with the new setup; running sessions went on");
    }
    const now = d.projects().find((x) => x.project === p.project);
    if (!now) warning = d.problems().find((x) => x.repo === p.repo)?.error ?? "the project could not be served again";
    else {
      // New labels, or a new tracker, are made where they live; turning auto-merge on makes the hold label.
      try {
        if (reserved || changed.some((k) => LABELS.includes(k))) await now.tracker.setup();
        if (autoMergeOn) await now.codeHost.setup();
      } catch (e) {
        warning = `saved, but the tracker could not be set up: ${(e as Error).message}`;
      }
    }
    if (warning) db.addEvent(p.project, null, "shogun", "settings.warning", warning);
    void d.dispatch();
    d.changed();
    const config = now?.config ?? parsed.data;
    return { status: 200 as const, body: { config, changed, reserved, warning, envFile: envFileView(config.agent.envFile, p.repo) } };
  };

  /**
   * Changes the project's environment file by key. Values go into the file, never out: no answer,
   * event or error holds one. With no `agent.envFile`, the file is made in the daemon's home and
   * the config points at it.
   */
  /** The owner's notes to every agent: read, set (typed into every live session now), or cleared. */
  app.get("/api/p/:project/notes", (c) => c.json({ notes: served(c).runs.notes() }));
  app.post("/api/p/:project/notes", async (c) => {
    const p = served(c);
    const body = z.object({ text: z.string().max(4000).optional(), clear: z.boolean().optional() }).parse(await c.req.json());
    const text = body.clear ? "" : (body.text ?? "").trim();
    if (!body.clear && !text) throw new FieldError("text", "the note is empty: write one, or clear it");
    const r = await p.runs.setNotes(text, "owner");
    return c.json({ notes: p.runs.notes(), ...r });
  });

  app.post("/api/p/:project/env", async (c) => {
    const p = served(c);
    const body = z.object({ set: z.record(z.string(), z.string()).optional(), remove: z.array(z.string()).optional() }).parse(await c.req.json());
    const set = body.set ?? {};
    const remove = [...new Set(body.remove ?? [])];
    const fields: Record<string, string> = {};
    for (const key of [...Object.keys(set), ...remove]) {
      const problem = envNameProblem(key);
      if (problem) fields[/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `env.${key}` : "env.new"] ??= problem;
    }
    for (const key of remove) if (Object.hasOwn(set, key)) fields[`env.${key}`] ??= `${key} is both set and removed`;
    for (const [key, value] of Object.entries(set)) {
      const problem = envValueProblem(value);
      if (problem) fields[`env.${key}`] ??= problem;
    }
    if (Object.keys(fields).length) return c.json({ error: "check the variables marked", fields }, 400);
    if (!Object.keys(set).length && !remove.length) return c.json({ envFile: envFileView(p.config.agent.envFile, p.repo) });

    const made = !p.config.agent.envFile;
    const file = made ? defaultEnvFile(d.homeDir ?? homeDir(), p.project) : envFilePath(p.config.agent.envFile!, p.repo);
    editEnvFile(file, p.repo, set, remove);
    if (made) {
      // In place, as the config endpoint does: the run manager reads the config through this object.
      p.config.agent.envFile = tildePath(file);
      saveConfig(p.repo, p.config);
      checksCache.delete(p.project);
      db.addEvent(p.project, null, "owner", "settings", `agent.envFile=${p.config.agent.envFile}`);
    }
    const what = [Object.keys(set).length ? `set ${Object.keys(set).join(", ")}` : "", remove.length ? `removed ${remove.join(", ")}` : ""].filter(Boolean).join("; ");
    db.addEvent(p.project, null, "owner", "env", what);
    d.changed();
    return c.json({ envFile: envFileView(p.config.agent.envFile, p.repo) });
  });

  /** The tracker's own checks: for Linear, the key, the team and its states. */
  app.post("/api/p/:project/tracker/check", async (c) => {
    const p = served(c);
    if (p.config.tracker.kind !== "linear") return c.json({ checks: [{ name: "github issues", ok: true, detail: "issues come from GitHub through gh: see what shogun-flow needs, below" }] });
    const checks = await (p.tracker as LinearTracker).checks().catch((e: Error) => [{ name: "linear key", ok: false, detail: e.message }]);
    return c.json({ checks });
  });

  // ---- adding a repository ----

  const gh: GhRun = d.gh ?? ((args, cwd, timeoutMs) => exec("gh", args, cwd, timeoutMs));
  const userHome = d.userHome ?? homedir();
  const ownersCache = cached<string, GithubOwner[]>(OWNERS_TTL_MS);
  const searchCache = cached<string, { repos: GithubRepo[]; exact: string | null; more: boolean }>(REPOS_TTL_MS);
  const scanCache = cached<string, Map<string, string>>(SCAN_TTL_MS);
  /** This machine's clones by lowercased slug, kept 60 s: the usual folders and the parents of the repositories on the list. */
  const clones = (): Promise<Map<string, string>> => {
    const roots = scanRoots(userHome, d.home().projects);
    return scanCache(roots.join("\n"), async () => scanClones(roots));
  };
  const servedSlugs = () => new Set(d.projects().map((p) => p.project.toLowerCase()));

  /**
   * The search box: a page of repositories across every owner gh can see (see `searchRepos`), each
   * with its clone on this machine, whether it is served, and the folder a new clone would go into.
   * On the first page the clones on this machine that match come first; later pages leave them out.
   */
  app.get("/api/github/repos", async (c) => {
    const text = (c.req.query("q") ?? "").slice(0, 300);
    const page = Number(c.req.query("page") ?? "1");
    const query = parseRepoQuery(text);
    const found = await searchCache(`${text.trim().toLowerCase()}\n${page}`, () => searchRepos(gh, query, page, async () => (await ownersCache("", () => githubOwners(gh))).map((o) => o.login)));
    const local = await clones();
    const served = servedSlugs();
    const mine = [...local.keys()].filter((slug) => cloneMatches(slug, query) && slug !== query.exact?.toLowerCase());
    const bySlug = new Map(found.repos.map((r) => [r.slug.toLowerCase(), r]));
    // A clone the search did not return is shown by its slug alone, as its origin names it.
    const firsts: GithubRepo[] = page === 1 ? mine.map((slug) => bySlug.get(slug) ?? { slug: cloneSlug(local.get(slug)!) ?? slug, description: null, private: false, archived: false, hasIssues: true, pushedAt: null }).sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? "")) : [];
    const exact = found.exact ? found.repos.filter((r) => r.slug === found.exact) : [];
    const rest = found.repos.filter((r) => r.slug !== found.exact && !mine.includes(r.slug.toLowerCase()));
    const choice = (r: GithubRepo) => {
      const at = local.get(r.slug.toLowerCase()) ?? null;
      const [owner, name] = r.slug.split("/") as [string, string];
      return { ...r, local: at, served: served.has(r.slug.toLowerCase()), cloneTo: at ?? join(cloneDir(local, userHome, owner), name) };
    };
    return c.json({ repos: [...exact, ...firsts, ...rest].map(choice), exact: found.exact, more: found.more });
  });

  /**
   * Puts a repository on the list, set up as `shogun-flow init` does but without asking: how agents
   * may act stays unset, so its setup page asks. With `clone`, gh clones it first. It is served at
   * once, as a dry run, and not started.
   */
  app.post("/api/projects/add", async (c) => {
    const body = z.object({ slug: z.string().regex(SLUG, "slug: owner/name"), path: z.string().min(1, "path: choose a folder").max(1024), clone: z.boolean().optional() }).parse(await c.req.json());
    const slug = body.slug;
    const expanded = expandPath(body.path, userHome);
    if (!expanded) throw new FieldError("path", "the path must be absolute, or start with ~/");
    const home = realish(userHome);
    const path = realish(expanded);
    if (!insideHome(path, home)) throw new FieldError("path", "the folder must be inside your home directory");
    if (servedSlugs().has(slug.toLowerCase()) || d.home().projects.includes(path)) throw new FieldError("path", `${slug} is already on the list`);

    if (body.clone) {
      if (existsSync(path)) throw new FieldError("path", "that folder exists already: choose a new one to clone into, or use the clone that is there");
      if (!existsSync(dirname(path)) || !statSync(dirname(path)).isDirectory()) throw new FieldError("path", `${dirname(path)} does not exist`);
      const r = await gh(["repo", "clone", slug, path], dirname(path), CLONE_TIMEOUT_MS);
      if (r.code !== 0) throw new FieldError("path", `gh could not clone ${slug}: ${ghProblem(r)}`);
    }
    if (!existsSync(path)) throw new FieldError("path", "that folder does not exist");
    const kind = gitKind(path);
    if (kind === "worktree") throw new FieldError("path", "that folder is a git worktree: choose the clone itself");
    if (kind !== "clone") throw new FieldError("path", "that folder is not a git repository");
    const origin = cloneSlug(path);
    if (!origin) throw new FieldError("path", "that folder has no GitHub origin");
    if (origin.toLowerCase() !== slug.toLowerCase()) throw new FieldError("path", `that folder's origin is ${origin}, not ${slug}`);
    const old = aliveDaemon(repoPaths(path).daemon);
    if (old) throw new FieldError("path", `an older shogun-flow still serves that folder on port ${old.port} (pid ${old.pid}): stop it first`);

    // As `shogun-flow init` does, without the question: the setup page asks how agents may act.
    const { config, exists } = loadConfig(path);
    ensureDataDir(path);
    if (!exists) saveConfig(path, config);
    let warning: string | null = null;
    try {
      await makeTracker(path, config, d.secrets, gh).setup();
      await makeCodeHost(path, config, gh).setup();
    } catch (e) {
      warning = `added, but the labels could not be made: ${(e as Error).message}`;
    }
    if (!addProject(path, d.homeDir ?? homeDir())) throw new FieldError("path", `${slug} is already on the list`);
    // Adding starts nothing: a dry run until its setup page is finished and started.
    d.setMode(slug, "dry");
    await d.reload();
    // The project is named as GitHub names it, whatever case the form used.
    const now = d.projects().find((p) => p.project.toLowerCase() === slug.toLowerCase());
    const project = now?.project ?? slug;
    if (project !== slug) d.setMode(project, "dry");
    db.addEvent(project, null, "owner", "project.add", `added from the board: ${path}${body.clone ? " (cloned)" : ""}`);
    if (!now) warning = `on the list, but not served: ${d.problems().find((p) => p.repo === path)?.error ?? "it could not be read"}`;
    if (warning) db.addEvent(project, null, "shogun", "settings.warning", warning);
    d.changed();
    return c.json({ project, warning });
  });

  // ---- the machine ----

  /** The phone as the machine has it, for every project: set up (a topic is set), on, its server and its check. Never the topic. */
  const machinePhone = () => {
    const { on, server } = d.home().phone;
    const phone = new Phone(() => phoneConfig({ on, server }), d.secrets, d.ntfyFetch);
    return { phone, view: { set: phoneSetUp(d.secrets), on, server, check: phone.check() } };
  };

  /**
   * The agents' accounts as the board shows them: each with its headroom (from the usage the run
   * managers keep as a setting), when it resets and the live runs on it. Never a token: an account is a
   * name and where its login lives.
   */
  const accountsView = (): AccountView[] => {
    const now = Date.now();
    const usage = (name: string) => readUsage(db.setting(usageKey(name)));
    const runsOn = (name: string) => db.liveRuns().filter((r) => r.account === name).length;
    const tiersOn = (name: string) => db.liveRuns().filter((r) => r.account === name && r.tier).map((r) => r.tier!).sort((a, b) => TIERS.indexOf(b) - TIERS.indexOf(a));
    return accountViews(d.home().accounts, usage, runsOn, now, tiersOn, (name) => readSamples(db.setting(samplesKey(name))), balanceOf(d.home()), (name) => bedrockSpend(db.bedrockTokens(name), now));
  };
  /** The worktrees no live run uses, over every served project, each with the run that left it. */
  const worktreesLeft = async () => {
    const out: Array<{ project: string; name: string; run: string | null; issue: string | null; endedAt: number | null }> = [];
    for (const p of d.projects()) {
      if (typeof p.runs.worktreesLeft !== "function") continue;
      const left = await p.runs.worktreesLeft().catch(() => []);
      for (const w of left) out.push({ project: p.project, name: w.name, run: w.run?.id ?? null, issue: w.run?.issue ?? null, endedAt: w.run?.ended_at ?? null });
    }
    return out;
  };
  /** The folders on this machine a login may live in, for the add form: only whether each exists and holds a login file is read. */
  const folders = () => {
    const list = (dir: string) => {
      try {
        return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
      } catch {
        return [];
      }
    };
    return loginFolders(d.userHome ?? homedir(), d.home().accounts, { list, exists: existsSync }, join(d.homeDir ?? homeDir(), "accounts"));
  };
  const machineView = async () => {
    const home = d.home();
    return { home: { maxAgents: home.maxAgents, port: home.port }, defaults: { maxAgents: HomeConfigSchema.parse({}).maxAgents, server: HomeConfigSchema.parse({}).phone.server, digestAt: DIGEST_AT }, phone: machinePhone().view, digest: home.digest, cto: ctoOf(home), jarvis: { on: home.jarvis.on, interrupt: home.jarvis.interrupt !== false, music: home.jarvis.music !== false, agentId: home.jarvis.agentId ?? null, name: home.jarvis.name ?? null, key: !!d.secrets.get("ELEVENLABS_API_KEY") }, transcribe: { available: !!d.secrets.get("OPENAI_API_KEY"), model: home.transcribe?.model ?? "gpt-4o-transcribe" }, accounts: accountsView(), accountsDir: join(d.homeDir ?? homeDir(), "accounts"), folders: folders(), loops: d.loops?.() ?? [], worktrees: await worktreesLeft(), remote: remoteView() };
  };
  /** Remote access as the Machine page shows it: the settings, the last use, the line, and the instructions for each way of serving the board. */
  const remoteView = () => {
    const home = d.home();
    const last = remoteLast();
    return { ...home.remote, last, line: remoteLine(home.remote, last), instructions: (["mesh", "ssh"] as const).map((kind) => remoteInstructions(home.port, kind)) };
  };

  /**
   * Remote access: on or off, the proxy's hosts, its identity header and who may. Only from a local
   * request: nobody through the proxy opens the door wider. Events say counts, never an identity.
   */
  app.post("/api/machine/remote", async (c) => {
    if (!LOCAL_HOST.test(c.req.header("host") ?? "")) return c.json({ error: NOT_ALLOWED }, 403);
    const body = z.object({ on: z.boolean(), hosts: z.array(z.string()), header: z.string(), allow: z.array(z.string()) }).partial().parse(await c.req.json());
    const home = d.home();
    const clean = (list: string[] | undefined) => list?.map((x) => x.trim()).filter(Boolean);
    const parsed = HomeConfigSchema.safeParse({ ...home, remote: { ...home.remote, ...(body.on !== undefined ? { on: body.on } : {}), ...(body.hosts ? { hosts: clean(body.hosts) } : {}), ...(body.header !== undefined ? { header: body.header.trim() || "x-forwarded-user" } : {}), ...(body.allow ? { allow: clean(body.allow) } : {}) } });
    if (!parsed.success) throw new FieldError("remote", parsed.error.issues.map((i) => i.message).join("; "));
    const next = parsed.data;
    d.saveHome(next);
    const said: string[] = [];
    if (next.remote.on !== home.remote.on) said.push(next.remote.on ? "remote access on" : "remote access off");
    if (next.remote.hosts.join() !== home.remote.hosts.join()) said.push(`${next.remote.hosts.length} ${next.remote.hosts.length === 1 ? "host" : "hosts"} on the list`);
    if (next.remote.allow.join() !== home.remote.allow.join()) said.push(`${next.remote.allow.length} ${next.remote.allow.length === 1 ? "identity" : "identities"} allowed`);
    if (next.remote.header !== home.remote.header) said.push("the identity header changed");
    if (said.length) for (const p of d.projects()) db.addEvent(p.project, null, "owner", next.remote.on === home.remote.on ? "remote.allow" : next.remote.on ? "remote.on" : "remote.off", `${said.join(", ")} (the daemon still listens on 127.0.0.1 only)`);
    d.changed();
    return c.json(await machineView());
  });

  /** The machine's own settings: the cap, the port, the phone, the accounts, the daemon's loops and the worktrees left behind. */
  app.get("/api/machine", async (c) => c.json(await machineView()));

  /** The daemon log's last `n` entries (20 unless said, 200 at most), as `shogun-flow status` prints them; an error's stack stays indented under it. */
  app.get("/api/machine/log", (c) => {
    const n = Math.min(200, Math.max(1, Math.floor(Number(c.req.query("n") ?? "20")) || 20));
    return c.json({ lines: tailLog(homePaths(d.homeDir ?? homeDir()).log, n) });
  });

  /** Removes a worktree no live run uses, from the Machine page; one in use is refused. */
  app.delete("/api/p/:project/worktrees/:name", async (c) => {
    const p = served(c);
    const name = c.req.param("name");
    const note = await p.runs.removeWorktree(name).catch((e: Error) => {
      throw new FieldError("name", e.message);
    });
    return c.json({ removed: name, note, worktrees: await worktreesLeft() });
  });

  /** The machine's samples over the last day (`?hours=24`) or week (`?hours=168`), thinned, and cut into the bars of the graphs on Status (`slicesOf`). */
  app.get("/api/metrics", (c) => {
    const hours = windowHours(c.req.query("hours"));
    const now = Date.now();
    const spans = slices(hours, now);
    const since = spans[0]!.from;
    const samples = db.metrics(since, now);
    // Each account's five-hour usage over the window, from the readings the agents' own words left (`account_usage`).
    const accounts = d.home().accounts.map((a) => accountSeries(a, spans, db.usageSamples(a.name, since)));
    return c.json({ hours, since, until: now, samples, slices: slicesOf(spans, db.metrics(since, now, Number.MAX_SAFE_INTEGER), (a, b) => db.countsSince(a, b)), accounts });
  });

  /** The scorecard over the last week, day by day (`src/core/scorecard.ts`): every served project's together, or one project's. */
  const ownCaps = () => d.projects().map((p) => ({ project: p.project, cap: p.config.dispatch.maxAgents }));
  app.get("/api/scorecard", (c) => c.json(scorecardOf(db, { projects: d.projects().map((p) => p.project), cap: d.maxAgents(), caps: ownCaps() })));
  app.get("/api/p/:project/scorecard", (c) => c.json(scorecardOf(db, { projects: [served(c).project], cap: d.maxAgents(), caps: ownCaps() })));

  /** The accounts alone: for the rail's panel and the terminal (`shogun-flow accounts`). */
  app.get("/api/accounts", (c) => c.json({ accounts: accountsView() }));

  /**
   * Adds an account: a name, the agent, and where its login lives (a config folder for Claude Code,
   * a home for Codex; left out, `~/.shogun/accounts/<name>/`, which the owner logs into from a
   * terminal). Nothing is logged in here: the page says the command to run.
   */
  app.post("/api/machine/accounts", async (c) => {
    const body = z.object({ name: z.string().trim(), agent: z.enum(["claude", "codex"]), provider: z.literal("bedrock").optional(), aws: z.object({ profile: z.string().trim().min(1), region: z.string().trim().min(1) }).optional(), budget: z.object({ credit: z.number().positive(), expires: z.iso.date() }).optional(), dir: z.string().trim().optional() }).parse(await c.req.json());
    if (!ACCOUNT_NAME.test(body.name)) throw new FieldError("name", "letters, digits and dashes, 40 at most");
    const home = d.home();
    if (home.accounts.some((a) => a.name === body.name)) throw new FieldError("name", `${body.name} is on the list already`);
    if (body.provider === "bedrock") {
      if (body.agent !== "claude" || !body.aws || !body.budget || body.dir) throw new FieldError("provider", "Bedrock needs Claude, an AWS profile, region, credit and expiry, without a login folder");
      const account = { name: body.name, agent: "claude" as const, provider: "bedrock" as const, aws: body.aws, budget: body.budget };
      const parsed = HomeConfigSchema.safeParse({ ...home, accounts: [...home.accounts, account] });
      if (!parsed.success) throw new FieldError("provider", parsed.error.issues.map((i) => i.message).join("; "));
      d.saveHome(parsed.data);
      for (const p of d.projects()) db.addEvent(p.project, null, "owner", "account.add", `account ${body.name} (claude on Bedrock) added in ${body.aws.region}`);
      d.changed();
      return c.json({ accounts: accountsView(), login: "uses the named AWS profile; run shogun-flow doctor to check it" });
    }
    const dir = body.dir || join(d.homeDir ?? homeDir(), "accounts", body.name);
    const expanded = expandPath(dir, d.userHome ?? homedir());
    if (!expanded) throw new FieldError("dir", "the folder must be absolute, or start with ~/");
    const account = { name: body.name, agent: body.agent, ...(body.agent === "claude" ? { configDir: expanded } : { home: expanded }) };
    const parsed = HomeConfigSchema.safeParse({ ...home, accounts: [...home.accounts, account] });
    if (!parsed.success) throw new FieldError("name", parsed.error.issues.map((i) => i.message).join("; "));
    mkdirSync(expanded, { recursive: true, mode: 0o700 });
    d.saveHome(parsed.data);
    for (const p of d.projects()) db.addEvent(p.project, null, "owner", "account.add", `account ${body.name} (${body.agent}) added, its login at ${expanded}`);
    d.changed();
    return c.json({ accounts: accountsView(), login: loginHint(body.agent, expanded) });
  });

  /** Removes an account from the list; its folder and login stay where they are. */
  app.delete("/api/machine/accounts/:name", (c) => {
    const name = c.req.param("name");
    const home = d.home();
    if (!home.accounts.some((a) => a.name === name)) throw new NotFound(`no account ${name}`);
    d.saveHome({ ...home, accounts: home.accounts.filter((a) => a.name !== name) });
    db.deleteSetting(usageKey(name));
    db.deleteUsageSamples(name);
    for (const p of d.projects()) db.addEvent(p.project, null, "owner", "account.remove", `account ${name} removed from the list`);
    d.changed();
    return c.json({ accounts: accountsView() });
  });

  /** Pins an account (every run of its agent takes it while its verdict is `ok`) or unpins it, or sets its weight (how many live runs it takes at once). */
  app.post("/api/machine/accounts/:name", async (c) => {
    const name = c.req.param("name");
    const body = z.object({ pinned: z.boolean().optional(), weight: z.number().min(0.5).max(10).optional() }).parse(await c.req.json());
    const home = d.home();
    const account = home.accounts.find((a) => a.name === name);
    if (!account) throw new NotFound(`no account ${name}`);
    if (body.pinned === undefined && body.weight === undefined) throw new FieldError("pinned", "pinned or weight");
    // One pinned account per agent: pinning one unpins the others of its kind.
    const accounts = home.accounts.map((a) => {
      if (a.name === name) return { ...a, ...(body.pinned !== undefined ? { pinned: body.pinned } : {}), ...(body.weight !== undefined ? { weight: body.weight } : {}) };
      return a.agent === account.agent && body.pinned ? { ...a, pinned: false } : a;
    });
    d.saveHome({ ...home, accounts });
    const said = [body.pinned !== undefined ? (body.pinned ? "pinned: every run of its agent takes it while it is ok" : "unpinned") : null, body.weight !== undefined ? `weight ${body.weight}` : null].filter(Boolean).join(", ");
    for (const p of d.projects()) db.addEvent(p.project, null, "owner", "account.pin", `account ${name} ${said}`);
    d.changed();
    return c.json({ accounts: accountsView() });
  });

  app.post("/api/machine", async (c) => {
    const body = z
      .object({ maxAgents: z.number().int().min(1).max(50), phone: z.object({ on: z.boolean(), server: z.string().trim() }).partial(), digest: z.object({ on: z.boolean(), at: z.string().trim() }).partial(), cto: z.object({ on: z.boolean(), digest: z.boolean() }).partial(), jarvis: z.object({ on: z.boolean(), interrupt: z.boolean(), music: z.boolean(), name: z.string().trim().max(40, "40 characters at most") }).partial() })
      .partial()
      .parse(await c.req.json());
    const home = d.home();
    const phone = { ...home.phone, ...body.phone };
    // An empty server is the default one.
    if (body.phone?.server === "") phone.server = HomeConfigSchema.parse({}).phone.server;
    const digest = { ...home.digest, ...body.digest };
    // The digest's times are a role's `at`: `08:30, 18:30`; empty, the default ones.
    if (body.digest?.at === "") digest.at = DIGEST_AT;
    if (!digestSlots(digest.at)) throw new FieldError("digest.at", "times of day, as 08:30, 18:30");
    const { name, ...jarvisOn } = body.jarvis ?? {};
    // An empty name is none: Jarvis names no one.
    const jarvis = { ...home.jarvis, ...jarvisOn, ...(name === undefined ? {} : { name: name || undefined }) };
    const parsed = HomeConfigSchema.safeParse({ ...home, ...(body.maxAgents !== undefined ? { maxAgents: body.maxAgents } : {}), phone, digest, cto: { ...ctoOf(home), ...body.cto }, jarvis });
    // The cap and the digest are checked above: only the server can be wrong here.
    if (!parsed.success) throw new FieldError("phone.server", "a url, http or https");
    const next = parsed.data;
    d.saveHome(next);
    const said: string[] = [];
    if (next.maxAgents !== home.maxAgents || body.maxAgents !== undefined) said.push(`maxAgents=${next.maxAgents}`);
    if (next.phone.on !== home.phone.on) said.push(`the phone ${next.phone.on ? "on" : "off"}`);
    if (next.phone.server !== home.phone.server) said.push(`the phone's server ${next.phone.server}`);
    if (next.digest.on !== home.digest.on) said.push(`the digest ${next.digest.on ? "on" : "off"}`);
    if (next.digest.at !== home.digest.at) said.push(`the digest at ${next.digest.at}`);
    if (ctoOf(next).on !== ctoOf(home).on) said.push(`the CTO ${ctoOf(next).on ? "on: it decides the routine cards for you" : "off"}`);
    if (ctoOf(next).digest !== ctoOf(home).digest) said.push(`the CTO's daily list of decisions ${ctoOf(next).digest ? "on" : "off"}`);
    if (next.jarvis.on !== home.jarvis.on) said.push(`Jarvis ${next.jarvis.on ? "on" : "off"}`);
    if ((next.jarvis.interrupt !== false) !== (home.jarvis.interrupt !== false)) said.push(`Jarvis ${next.jarvis.interrupt !== false ? "speaks up" : "stays quiet"} in a talk when something needs you`);
    if ((next.jarvis.music !== false) !== (home.jarvis.music !== false)) said.push(`Radio Flow ${next.jarvis.music !== false ? "pauses" : "keeps playing"} while you talk to Jarvis`);
    // The name itself stays out of the event log.
    if (next.jarvis.name !== home.jarvis.name) said.push(next.jarvis.name ? "the name Jarvis calls you" : "Jarvis's name for you cleared");
    if (said.length) for (const p of d.projects()) db.addEvent(p.project, null, "owner", "machine", `${said.join(", ")} for every project`);
    void d.dispatch();
    d.changed();
    return c.json(await machineView());
  });

  /** A test to the phone with the machine's settings, whichever project is open; says why when the phone is off. */
  app.post("/api/machine/phone/test", async (c) => {
    await machinePhone().phone.test();
    for (const p of d.projects()) db.addEvent(p.project, null, "owner", "phone.test", "sent a test to the phone");
    return c.json({ ok: true });
  });

  app.get("/api/service", async (c) => {
    const s = await (d.service ?? (() => serviceStatus()))();
    return c.json({ service: { kept: s.loaded, line: serviceLine(s) } });
  });

  // Write-only: where each secret comes from, never its value, in no answer, event or error.
  app.get("/api/secrets", (c) => c.json({ secrets: d.secrets.view() }));

  app.post("/api/secrets/:name", async (c) => {
    const name = c.req.param("name");
    if (!isSecretName(name)) throw new NotFound(`no secret ${name}`);
    const { value } = z
      .object({ value: z.string().trim().min(1, "empty: use clear instead").max(2000, "too long").regex(/^\S+$/, "a secret has no spaces or line breaks").nullable() })
      .parse(await c.req.json().catch(() => ({})));
    d.secrets.set(name, value);
    for (const p of d.projects()) db.addEvent(p.project, null, "owner", "secret", value === null ? `${name} cleared on the board` : `${name} set on the board`);
    void d.dispatch();
    d.changed();
    return c.json({ secrets: d.secrets.view() });
  });

  /** The example roles the package ships, for Team's "add a role" and the terminal. */
  app.get("/api/roles/examples", (c) => c.json({ examples: listExamples(d.examplesDir ?? EXAMPLE_ROLES) }));
  /** Copies an example into the repository's `.shogun/roles/`, left uncommitted; the owner fills in its setup section. */
  app.post("/api/p/:project/roles/add", async (c) => {
    const p = served(c);
    const { name } = z.object({ name: z.string().min(1).max(64) }).parse(await c.req.json());
    let file: string;
    try {
      file = addExample(d.examplesDir ?? EXAMPLE_ROLES, name, p.rolesDir);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
    db.addEvent(p.project, null, "owner", "role.add", `added the ${name} example role · .shogun/roles/${name}.md, left uncommitted: fill in its setup section`);
    d.changed();
    return c.json({ file, roles: p.roles().map((r) => ({ name: r.name, title: r.title, when: triggerText(r.trigger) })) });
  });
  /** Turns a role on or off in this project in one click, through the config like Settings → Roles. */
  app.post("/api/p/:project/roles/:name/switch", async (c) => {
    const p = served(c);
    const { on } = z.object({ on: z.boolean() }).parse(await c.req.json());
    const role = p.roles().find((r) => r.name === c.req.param("name"));
    if (!role) return c.json({ error: `no role named ${c.req.param("name")}` }, 404);
    const r = await applyConfig(p, roleSwitchPatch(p.config, role, on), "owner");
    if (r.status === 200) d.changed();
    return c.json(r.body, r.status);
  });
  app.get("/api/p/:project/roles", (c) => {
    const p = served(c);
    const off = rolesOff(p.config, p.roles());
    // A role refused for its trigger says why here: the board shows it on Roles and in settings.
    return c.json({ roles: p.roles().map((r) => ({ ...r, when: triggerText(r.trigger), off: off.includes(r.name) })), dir: p.rolesDir });
  });
  app.get("/api/p/:project/team", (c) => {
    const p = served(c);
    const team = teamView({ roles: p.roles(), off: rolesOff(p.config, p.roles()), config: here(p), stats: db.roleStats(p.project), rules: p.runs.learn?.view() ?? null });
    // The runs live now or ended in the last day, with their latest updates, paths as Activity shows them.
    const home = d.userHome ?? homedir();
    const feed = db.runFeed(p.project, Date.now() - 86_400_000, FEED_TYPES, FEED_PER_RUN).map((r) => ({ ...r, events: r.events.map((e) => ({ ...e, summary: summaryOf({ ...e, role: null }, p.repo, home) })) }));
    return c.json({ ...team, feed: feedView(feed) });
  });
  // ---- the chats: HR's on the Team page (`/hr`), the product manager's on the Plan page (`/pm`) ----

  const hrOf = (p: Served) => {
    if (!p.hr) throw new NotFound("no HR in this project");
    return p.hr;
  };
  const pmOf = (p: Served) => {
    if (!p.pm) throw new NotFound("no product manager in this project");
    return p.pm;
  };
  for (const [path, of] of [
    ["hr", hrOf],
    ["pm", pmOf],
  ] as Array<[string, (p: Served) => Chat]>) {
    app.get(`/api/p/:project/${path}`, async (c) => c.json(await of(served(c)).view()));
    /** The owner's words go to the chat's session as text, and only there: this runs nothing. */
    app.post(`/api/p/:project/${path}`, async (c) => {
      const p = served(c);
      const { text } = z.object({ text: z.string().trim().min(1, "say something").max(20_000) }).parse(await c.req.json());
      await of(p).say(text);
      return c.json(await of(p).view());
    });
    app.post(`/api/p/:project/${path}/answer`, async (c) => {
      const p = served(c);
      const { message, option } = z.object({ message: z.number().int().positive(), option: z.number().int().min(0).max(20) }).parse(await c.req.json());
      await of(p).answer(message, option);
      return c.json(await of(p).view());
    });
    app.post(`/api/p/:project/${path}/end`, async (c) => {
      const p = served(c);
      await of(p).end();
      return c.json(await of(p).view());
    });
    /** Forgets the conversation: the session let go, its lines deleted, an event; the next message starts fresh. */
    app.post(`/api/p/:project/${path}/clear`, async (c) => {
      const p = served(c);
      await of(p).clear();
      return c.json(await of(p).view());
    });
  }

  // ---- What's next: the goal, the product manager's suggestions, what is lined up ----

  /** The product-manager role: whether the project has one, and whether it runs. */
  const pmRole = (p: Served) => {
    const role = p.roles().find((r) => r.name === "product-manager" && !r.error);
    return { exists: !!role, on: !!role && !rolesOff(p.config, p.roles()).includes(role.name) };
  };
  const whatsNext = async (p: Served) => {
    let issues: IssueAudit["issues"] | null = null;
    let next: string[] | null = null;
    let error: string | null = null;
    try {
      const a = await audit(p);
      issues = a.issues;
      next = a.pull?.next ?? null;
    } catch (e) {
      error = `could not read the issues: ${(e as Error).message}`;
    }
    const empty = { status: "none" as const, messages: [], attach: null, quietSince: null };
    // A harness may serve a project with no run manager: then there is no pipeline and nothing is parked.
    const now = Date.now();
    const whole = typeof p.runs.mergeLineView === "function" ? pipelineOf(p, now) : null;
    const parks = typeof p.runs.parks === "function" ? p.runs.parks(now) : [];
    return whatsNextView({ goal: goalOf(p.project), role: pmRole(p), proposals: typeof p.runs.proposals === "function" ? p.runs.proposals() : [], issues, next, pipeline: whole?.view ?? null, live: whole?.live ?? db.liveRuns(p.project), plan: p.plan, parks, error, chat: p.pm ? await p.pm.view() : empty });
  };
  app.get("/api/p/:project/whats-next", async (c) => c.json(await whatsNext(served(c))));
  /** The owner accepts or rejects one of the product manager's suggestions: the move through the tracker (accept), an event either way. */
  const answerSuggestion = async (p: Served, card: Card, accept: boolean) => {
    if (card.kind !== "suggestion" || card.status !== "open") throw new Error("that suggestion is not open");
    const proposal = p.runs.proposalOf(card);
    if (!proposal) {
      db.closeCard(card.id, "dismissed", null);
      throw new Error("this suggestion is gone: ask the product manager again");
    }
    if (!accept) return p.runs.rejectProposal(card.id, "owner");
    await p.runs.acceptProposal(card.id, "owner");
    auditCache.delete(p.project);
    // Queued to build or to plan (a new issue filed and built too): the next pass is now, not in a minute.
    if (proposal.move === "build" || proposal.move === "plan" || (proposal.move === "file" && proposal.build)) void d.dispatch();
  };
  app.post("/api/p/:project/suggestions/:id/:answer{accept|reject}", async (c) => {
    const p = served(c);
    await answerSuggestion(p, cardOf(p, c.req.param("id")), c.req.param("answer") === "accept");
    return c.json(await whatsNext(p));
  });

  // ---- Plan: the owner sorts the intake backlog one issue at a time, the product manager advising ----

  /** The intake backlog as the Plan view sorts it: the unqueued issues, their bodies, the product manager's recommendations, its briefing, the pipeline at a glance and its chat. One read of the tracker. */
  const planFor = async (p: Served): Promise<PlanInput> => {
    const empty = { status: "none" as const, messages: [], attach: null, quietSince: null };
    const chat = p.pm ? await p.pm.view() : empty;
    let issues: PlanInput["issues"] = null;
    const bodies = new Map<string, string>();
    let error: string | null = null;
    try {
      const t = p.config.tracker;
      const [open, ready, next] = await Promise.all([p.tracker.open(), t.kind === "linear" && t.readyState ? p.tracker.ready() : Promise.resolve([]), p.tracker.next()]);
      const live = db.liveRuns(p.project).map((r) => r.issue);
      issues = auditIssues({ tracker: t, issues: open, live, ready: ready.map((i) => i.id), next: next.map((i) => i.id), canPlan: true, newIssue: newIssue(t, p.project) }).issues;
      for (const i of open) bodies.set(i.id, i.body);
    } catch (e) {
      error = `could not read the issues: ${(e as Error).message}`;
    }
    const whole = !error && typeof p.runs.mergeLineView === "function" ? pipelineOf(p, Date.now()) : null;
    const at = (key: string) => whole?.view.stages.find((s) => s.key === key)?.count ?? 0;
    const pipeline = whole ? { building: at("building"), reviewing: at("reviewing"), ready: at("ready"), queued: at("waiting") + at("planning") } : null;
    const proposals = typeof p.runs.proposals === "function" ? p.runs.proposals() : [];
    return { goal: goalOf(p.project), role: pmRole(p), briefing: pmCached(p.project, "briefing"), goalSuggestion: goalSuggestionOf(p.project), pipeline, issues, bodies, proposals, error, chat };
  };
  app.get("/api/p/:project/plan", async (c) => c.json(planView(await planFor(served(c)))));

  /** The owner decides one unqueued issue: queue it to build (ready), to plan first, set it aside (later), close it as done already (`Tracker.complete`, an `issues.done` event), or take it as their own task (`Tracker.label` with `HUMAN_TASK`, an `issues.task` event: no agent takes it, and it is a task card in the Human Inbox). The move through the tracker, an `issues.mark` event, the next pass at once. */
  const PLAN_NOTE: Record<"build" | "plan" | "later" | "done" | "human", string> = {
    human: "The owner took this issue as their own task from the Backlog page: no agent takes it.",
    done: "The owner closed this issue as done from the Backlog page: the work is already there.",
    build: "The owner queued this issue to build from the Plan view.",
    plan: "The owner queued this issue to plan from the Plan view: a planner writes it up first.",
    later: "The owner set this issue aside from the Plan view.",
  };
  app.post("/api/p/:project/plan/decide", async (c) => {
    const p = served(c);
    const { issue, move } = z.object({ issue: z.string().regex(ISSUE_ID, "an issue id is a number or a key like ENG-123"), move: z.enum(["build", "plan", "later", "done", "human"]) }).parse(await c.req.json());
    if (move === "human") {
      if (!p.tracker.label) throw new Error(`the ${p.tracker.kind} tracker cannot label an issue from the board: label ${issueRef(issue)} "${HUMAN_TASK}" there`);
      await p.tracker.label(issue, HUMAN_TASK, PLAN_NOTE.human);
    } else if (move === "done") {
      if (!p.tracker.complete) throw new Error(`the ${p.tracker.kind} tracker cannot close an issue as done from the board: close ${issueRef(issue)} there`);
      await p.tracker.complete(issue, PLAN_NOTE.done);
    } else await p.tracker.mark(issue, move === "build" ? "ready" : move, PLAN_NOTE[move]);
    auditCache.delete(p.project);
    const said = move === "human" ? `${issueRef(issue)} is yours: taken as your own task` : move === "done" ? `closed ${issueRef(issue)} as done: the owner says the work is already there` : move === "build" ? `queued ${issueRef(issue)} to build` : move === "plan" ? `queued ${issueRef(issue)} to plan` : `set ${issueRef(issue)} aside`;
    db.addEvent(p.project, null, "owner", move === "human" ? "issues.task" : move === "done" ? "issues.done" : move === "later" ? "issues.unmark" : "issues.mark", said);
    void d.dispatch();
    d.changed();
    return c.json(planView(await planFor(p)));
  });

  // ---- HR's proposals: what only the owner decides, applied from the inbox ----

  // A rule triage learnt (`RuleProposal`) is HR's proposal too: the run manager's `learn` opens and answers it.
  type Proposal = { kind: "setting"; key: string; value: unknown; what: string } | { kind: "role"; name: string; content: string | null; what: string } | RuleProposal | IssueProposal;
  const proposalKey = (card: Card) => `${card.project}:hr.proposal:${card.id}`;
  const proposalOf = (card: Card): Proposal | null => {
    const raw = db.setting(proposalKey(card));
    return raw ? (JSON.parse(raw) as Proposal) : null;
  };
  const ownersMessage = (reasons: string[]) => `that's the owner's: ${reasons.join(", ")}. a card in the inbox asks them, with the change; nothing changes until they apply it`;
  /** A role's file as it is now: the repository's, or the built-in one. */
  const roleFile = (p: Served, name: string): string | null => {
    const role = p.roles().find((r) => r.name === name);
    if (!role) return null;
    const own = join(p.rolesDir, `${name}.md`);
    const file = role.source === "repository" && existsSync(own) ? own : join(BUILT_IN_ROLES, `${name}.md`);
    return existsSync(file) ? readFileSync(file, "utf8") : role.prompt;
  };
  const builtInRole = (name: string): Role | null => {
    const file = join(BUILT_IN_ROLES, `${name}.md`);
    return existsSync(file) ? parseRole(`${name}.md`, readFileSync(file, "utf8"), "built-in") : null;
  };
  /**
   * What of a patch only the owner decides, with every setting it changes as `key: before → after`.
   * Auto-merge and how agents may act are compared with this machine's choice.
   */
  const ownersChange = (p: Served, patch: Record<string, unknown>, next: Config) => {
    const touched = [...leaves(patch).keys()];
    const now = leaves(p.config);
    const after = leaves(next);
    const under = (k: string, t: string) => t === k || t.startsWith(`${k}.`);
    /** A setting's value as JSON; an object (`agent.mcpServers`) from its leaves. */
    const at = (m: Map<string, string>, k: string) => m.get(k) ?? JSON.stringify(Object.fromEntries([...m].filter(([t]) => under(k, t)).sort()));
    const here = (k: string) => (k === "merge.auto" ? JSON.stringify(autoMergeHere(db, p.project, p.config)) : k === "agent.permissions" ? JSON.stringify(permissionsHere(db, p.project, p.config) ?? null) : k === "agent.localStack" ? JSON.stringify(localStackHere(db, p.project, p.config)) : at(now, k));
    const owned = new Map(OWNERS_SETTINGS.filter((k) => touched.some((t) => under(k, t) || under(t, k))).map((k): [string, [string, string]] => [k, [here(k), at(after, k)]]));
    const reasons = ownersSettings(owned, rolesOff(p.config, p.roles()), rolesOff(next, p.roles()), p.roles());
    const keys = [...new Set([...now.keys(), ...after.keys()])].filter((k) => now.get(k) !== after.get(k));
    for (const [k, [a, b]] of owned) if (a !== b && !keys.some((t) => under(k, t))) keys.push(k);
    const lines = keys.map((k) => `${k}: ${owned.get(k)?.[0] ?? now.get(k) ?? "default"} → ${after.get(k) ?? "default"}`);
    return { reasons, lines };
  };
  /** Opens a card for one of HR's changes that only the owner applies; an open one for the same setting or role is replaced. */
  const propose = (p: Served & { hr: HrChat }, proposal: Proposal, question: string, detail: string) => {
    const same = (x: Proposal) => (x.kind === "setting" && proposal.kind === "setting" && x.key === proposal.key) || (x.kind === "role" && proposal.kind === "role" && x.name === proposal.name);
    for (const open of db.openCards(undefined, p.project).filter((x) => x.kind === "proposal")) {
      const old = proposalOf(open);
      if (old && same(old)) {
        db.closeCard(open.id, "dismissed", "replaced");
        db.deleteSetting(proposalKey(open));
      }
    }
    const card = db.openCard({ project: p.project, run_id: p.hr.id() ?? "hr", kind: "proposal", question, detail, choices: [{ label: "apply", description: "make the change HR proposes" }, { label: "reject", description: "change nothing" }], recommended: null, replace: false });
    db.setSetting(proposalKey(card), JSON.stringify(proposal));
    p.hr.changedByHr("hr.proposal", `HR proposes to ${proposal.what}: the owner decides, in the inbox`);
  };
  /** The owner's click: HR's proposal is made, checked again as it is now. */
  const applyProposal = async (p: Served, card: Card) => {
    const proposal = proposalOf(card);
    if (!proposal) {
      db.closeCard(card.id, "dismissed", null);
      throw new Error("this proposal is gone: ask HR again");
    }
    if (proposal.kind === "triage-rule") throw new Error("a rule is the run manager's to apply");
    // The product manager's move: the run manager writes it through the tracker, with its own event.
    if (proposal.kind === "issue") return p.runs.acceptProposal(card.id, "owner");
    if (proposal.kind === "setting") {
      const r = await applyConfig(p, settingPatch(proposal.key, proposal.value), "owner");
      if (r.status !== 200) throw new Error((r.body as { error: string }).error);
    } else {
      const file = join(p.rolesDir, `${proposal.name}.md`);
      if (proposal.content === null) {
        if (existsSync(file)) unlinkSync(file);
      } else {
        const checked = checkRole(proposal.name, proposal.content, p.roles(), AGENT_CHOICES);
        if ("error" in checked) throw new Error(checked.error);
        mkdirSync(p.rolesDir, { recursive: true });
        writeFileSync(file, proposal.content);
      }
    }
    db.closeCard(card.id, "answered", "apply");
    db.deleteSetting(proposalKey(card));
    const summary = `the owner applied HR's proposal: ${proposal.what}${proposal.kind === "role" ? ", left uncommitted" : ""}`;
    db.addEvent(p.project, null, "owner", "hr.proposal.applied", summary);
    db.addHrMessage({ project: p.project, who: "change", text: summary });
    d.changed();
  };
  const declineProposal = (p: Served, card: Card) => {
    const proposal = proposalOf(card);
    if (proposal?.kind === "issue") return p.runs.rejectProposal(card.id, "owner");
    db.closeCard(card.id, "dismissed", "reject");
    db.deleteSetting(proposalKey(card));
    const summary = `the owner rejected HR's proposal: ${proposal?.what ?? card.question.split("\n")[0]}`;
    db.addEvent(p.project, null, "owner", "hr.proposal.declined", summary);
    db.addHrMessage({ project: p.project, who: "note", text: summary });
    d.changed();
  };

  // What `shogun-hr` asks for, from inside HR's session: the session's id says which project it is.
  const hrSession = (c: Context): Served & { hr: NonNullable<Served["hr"]> } => {
    const id = c.req.param("id") ?? "";
    const p = d.projects().find((x) => x.hr?.owns(id));
    if (!p?.hr) throw new NotFound("not an HR session");
    return p as Served & { hr: NonNullable<Served["hr"]> };
  };
  /** The settings and the team, with the secrets and the environment file's variables by name only. */
  app.get("/api/hr/:id/settings", (c) => {
    const p = hrSession(c);
    const env = envFileView(p.config.agent.envFile, p.repo);
    const off = rolesOff(p.config, p.roles());
    return c.json({
      config: p.config,
      roles: p.roles().map((r) => ({ name: r.name, title: r.title, when: triggerText(r.trigger), agent: r.agent, model: r.model, source: r.source, off: off.includes(r.name), refused: r.error })),
      rolesDir: p.rolesDir,
      secrets: d.secrets.view().map((s) => ({ name: s.name, what: s.what, set: !!s.source })),
      envFile: env ? { path: env.path, names: env.names, error: env.error } : null,
    });
  });
  app.get("/api/hr/:id/roles/:name", (c) => {
    const p = hrSession(c);
    const name = c.req.param("name");
    const role = p.roles().find((r) => r.name === name);
    if (!role) throw new NotFound(`no role ${name}`);
    const own = join(p.rolesDir, `${name}.md`);
    const file = role.source === "repository" && existsSync(own) ? own : join(BUILT_IN_ROLES, `${name}.md`);
    return c.json({ content: existsSync(file) ? readFileSync(file, "utf8") : role.prompt });
  });
  app.post("/api/hr/:id/settings", async (c) => {
    const p = hrSession(c);
    const { key, value } = z.object({ key: z.string().min(1).max(100), value: z.unknown() }).parse(await c.req.json());
    const patch = settingPatch(key, value);
    const next = ConfigSchema.safeParse(merge(JSON.parse(JSON.stringify(p.config)), patch));
    if (next.success) {
      const owners = ownersChange(p, patch, next.data);
      if (owners.reasons.length) {
        const what = owners.lines.map((l) => l.replace(/: .* → /, "=")).join(" ");
        propose(p, { kind: "setting", key, value, what: `change ${what}` }, `HR proposes: ${what}`, owners.lines.join("\n"));
        return c.json({ message: ownersMessage(owners.reasons) });
      }
    }
    const r = await applyConfig(p, patch, "hr");
    if (r.status !== 200) return c.json(r.body, r.status);
    const body = r.body as { changed: string[]; warning: string | null };
    const message = body.changed.length ? `changed ${body.changed.join(", ")} in shogun.config.json, left uncommitted${body.warning ? `. ${body.warning}` : ""}` : "nothing changed: it was already so";
    return c.json({ message });
  });
  app.post("/api/hr/:id/roles/:name", async (c) => {
    const p = hrSession(c);
    const name = c.req.param("name");
    const { content } = z.object({ content: z.string().min(1).max(60_000) }).parse(await c.req.json());
    const checked = checkRole(name, content.endsWith("\n") ? content : `${content}\n`, p.roles(), AGENT_CHOICES);
    if ("error" in checked) throw new Error(checked.error);
    const file = join(p.rolesDir, `${name}.md`);
    if (ownersRole(name, checked.role, p.roles())) {
      const text = content.endsWith("\n") ? content : `${content}\n`;
      propose(p, { kind: "role", name, content: text, what: `${p.roles().some((x) => x.name === name) ? "change" : "add"} role ${name} (${triggerText(checked.role.trigger)}) · .shogun/roles/${name}.md` }, `HR proposes a change to the ${name} role`, `.shogun/roles/${name}.md\n${lineDiff(roleFile(p, name) ?? "", text)}`);
      return c.json({ message: ownersMessage([`the ${name} role runs ${triggerText(checked.role.trigger)}`]) });
    }
    const added = !existsSync(file);
    mkdirSync(p.rolesDir, { recursive: true });
    writeFileSync(file, content.endsWith("\n") ? content : `${content}\n`);
    const where = `.shogun/roles/${name}.md`;
    p.hr.changedByHr(added ? "role.add" : "role.change", `HR ${added ? "added" : "changed"} role ${name} (${triggerText(checked.role.trigger)}) · ${where}, left uncommitted`);
    return c.json({ message: `${added ? "added" : "changed"} ${where}: ${name} runs ${triggerText(checked.role.trigger)}. the file is left uncommitted` });
  });
  app.post("/api/hr/:id/note", async (c) => {
    const p = hrSession(c);
    const body = z.object({ text: z.string().max(4000).optional(), clear: z.boolean().optional() }).parse(await c.req.json());
    const text = body.clear ? "" : (body.text ?? "").trim();
    if (!body.clear && !text) return c.json({ error: "the note is empty: write one, or clear it" }, 400);
    const r = await p.runs.setNotes(text, "hr");
    const message = text ? `the note reaches every new session; typed into ${r.sent} live ${r.sent === 1 ? "session" : "sessions"}${r.skipped ? `, ${r.skipped} skipped (waiting on a prompt)` : ""}` : "the note was cleared: later sessions get none";
    p.hr.said(`HR ${text ? "set" : "cleared"} the note to every agent: ${message}`);
    return c.json({ message });
  });
  app.post("/api/hr/:id/roles/:name/remove", (c) => {
    const p = hrSession(c);
    const name = c.req.param("name");
    const file = join(p.rolesDir, `${name}.md`);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || !existsSync(file)) throw new Error(`.shogun/roles/ has no ${name}.md: a built-in role is turned off with roles.off`);
    if (ownersRole(name, builtInRole(name), p.roles())) {
      const built = existsSync(join(BUILT_IN_ROLES, `${name}.md`)) ? readFileSync(join(BUILT_IN_ROLES, `${name}.md`), "utf8") : "";
      propose(p, { kind: "role", name, content: null, what: `remove role ${name} · .shogun/roles/${name}.md` }, `HR proposes removing .shogun/roles/${name}.md`, `.shogun/roles/${name}.md${built ? ": the built-in one runs again" : ""}\n${lineDiff(readFileSync(file, "utf8"), built)}`);
      return c.json({ message: ownersMessage([`the ${name} role is one only the owner changes`]) });
    }
    unlinkSync(file);
    p.hr.changedByHr("role.remove", `HR removed role ${name} · .shogun/roles/${name}.md, left uncommitted`);
    return c.json({ message: `removed .shogun/roles/${name}.md${existsSync(join(BUILT_IN_ROLES, `${name}.md`)) ? `: the built-in ${name} runs again` : ""}. the change is left uncommitted` });
  });

  app.get("/api/p/:project/activity", (c) => c.json(activity(c, [served(c)])));
  app.get("/api/p/:project/checks", async (c) => {
    const p = served(c);
    return c.json({ checks: [...(await runChecks(p.repo, agentsInUse(p.config.agent.kind, p.roles()), p.config, d.secrets, process.platform, d.run, { roles: p.roles() })), p.phone.check(), ...Object.values(probeOf(p))] });
  });

  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: "not found" }, 404);
    // A one-time key the owner minted swaps for the cookie, and the address drops it at once, out of the
    // history; a missing, used or expired one gets the page and no cookie.
    if (c.req.path === "/" && keys.take(c.req.query("key"))) {
      giveCookie(c);
      const local = LOCAL_HOST.test(c.req.header("host") ?? "");
      for (const p of d.projects()) db.addEvent(p.project, null, "owner", "board.linked", `a browser was let in, ${local ? "on this machine" : "through the proxy"}`);
      c.header("cache-control", "no-store");
      return c.redirect("/", 303);
    }
    const rel = normalize(c.req.path).replace(/^(\.\.[/\\])+/, "");
    const file = join(webDir, rel);
    const target = file.startsWith(webDir) && extname(file) && existsSync(file) ? file : join(webDir, "index.html");
    if (!existsSync(target)) return c.text("the board is not built: run pnpm build", 503);
    // The page is asked for again each time, so a new build shows on a plain reload; the files it
    // names carry their content's hash, so they never change and are kept for good.
    const hashed = target.startsWith(join(webDir, "assets") + sep);
    // The page never carries the token, in its text or a cookie: only a key swapped above sets the cookie,
    // which the board's requests to the API carry. No page may hold it in a frame.
    c.header("x-frame-options", "DENY");
    c.header("content-security-policy", "frame-ancestors 'none'");
    if (target === join(webDir, "index.html")) return c.html(readFileSync(target, "utf8"), 200, { "cache-control": "no-cache" });
    return c.body(readFileSync(target), 200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream", "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache" });
  });

  return app;
}

/** The built board's id: the hash of its `index.html`, read again when the file changes. Null before a build. */
function buildId(index: string): () => string | null {
  let seen: { mtime: number; id: string } | null = null;
  return () => {
    try {
      const mtime = statSync(index).mtimeMs;
      if (seen?.mtime !== mtime) seen = { mtime, id: createHash("sha256").update(readFileSync(index)).digest("hex").slice(0, 12) };
      return seen.id;
    } catch {
      return null;
    }
  };
}

/** How the owner logs an added account in: a terminal command, with the folder the login lands in. */
export function loginHint(agent: "claude" | "codex", dir: string): string {
  return agent === "claude" ? `CLAUDE_CONFIG_DIR=${JSON.stringify(dir)} claude /login` : `CODEX_HOME=${JSON.stringify(dir)} codex login`;
}

class NotFound extends Error {}

/** A request the caller may not make at all (a chat's session, an ended run): 403. */
class Forbidden extends Error {}

/** A refusal that points at one field of the form. */
class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

const OWNERS_TTL_MS = 5 * 60_000;
const REPOS_TTL_MS = 60_000;
const SCAN_TTL_MS = 60_000;
const CLONE_TIMEOUT_MS = 10 * 60_000;

const CHECKS_TTL_MS = 60_000;
const AUDIT_TTL_MS = 30_000;
const MERGE_TTL_MS = 20_000;
/** Issues one mark may queue. */
const MARK_MAX = 50;
/** GitHub's issues are numbers, Linear's are keys (`ENG-123`). */
const ISSUE_ID = /^[\w-]{1,64}$/;
/** An issue's description is sent whole up to here (the card endpoint's `body`): well above any real issue. */
export const ISSUE_BODY_MAX = 64 * 1024;

/** A patch on the config: objects merge, null takes a field out so its default applies. */
function merge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out: Record<string, unknown> = base && typeof base === "object" && !Array.isArray(base) ? { ...(base as Record<string, unknown>) } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = merge(out[k], v);
  }
  return out;
}

/** What a change needs a new tracker, code host or agent for: the project is served again. */
const RESERVE = ["tracker.kind", "tracker.team", "agent.kind", "workspace.baseBranch"];
const LABELS = ["tracker.readyLabel", "tracker.planLabel", "tracker.workingLabel", "tracker.reviewLabel", "tracker.holdLabel"];
const DEFAULTS = ConfigSchema.parse({});
