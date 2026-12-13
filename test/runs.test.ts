import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAgent, transcriptUsage } from "../src/adapters/claude.ts";
import { CODEX_TYPING, CodexAgent } from "../src/adapters/codex.ts";
import { ConfigSchema, deploySource } from "../src/config.ts";
import { SleepWatch } from "../src/core/clock.ts";
import { Db, HELD, MERGE_QUEUED } from "../src/core/db.ts";
import { planDispatch, STUCK_PHONE_MS, stuckOn } from "../src/core/dispatcher.ts";
import { endingOf, screenChoices, trustPrompt } from "../src/core/outcome.ts";
import { landedText, WORK_PROBE_MS } from "../src/core/park.ts";
import { grantChoices } from "../src/core/grants.ts";
import { RECOMMENDED_AFTER_MS } from "../src/core/rules.ts";
import { REPORT_CHOICES } from "../src/core/report-answer.ts";
import { parseRole } from "../src/core/roles.ts";
import { AUTO_ACCEPT_MS, SUGGESTION_LAPSE_MS } from "../src/core/proposals.ts";
import { REREAD_WAIT_MS, agentSetupFiles, CARRY_ON_MAX, carryOnDelay, depsLine, fixFirst, keptForOwner, NO_CHECKS_MS, ownClaudeDir, RunManager, type RunDeps } from "../src/core/runs.ts";
import { type BaseChecks, type Checks, type CodeHost, DEPS_LENT, type DeployRun, type Issue, type MergeMethod, type PrState, type Run, type Sessions, type Tracker, type Typing, type Workspace } from "../src/core/types.ts";
import { holdOf } from "../src/inbox.ts";
import { pipelineView } from "../src/pipeline.ts";
import { slotRange, STACK_SLOTS } from "../src/core/ports.ts";

/** A second issue, whose pull request is #42. */
const OTHER: Issue = { id: "8", title: "Add a version endpoint", body: "GET /version returns the version", url: "https://github.com/acme/widgets/issues/8", labels: ["ready"] };
const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };

/** The tracker and the code host in one, as GitHub is. */
class FakeTracker implements Tracker, CodeHost {
  kind = "fake";
  log: string[] = [];
  checks: Checks = "green";
  /** The names of the checks that fail, when `checks` is red. */
  failed: string[] = [];
  /** The base branch's checks at its head. */
  base: BaseChecks = { head: "deadbeef1234", checks: "green", failed: [], url: "https://github.com/acme/widgets/commit/deadbeef1234" };
  /** The workflow each read of the base was asked to leave out. */
  baseAsked: Array<string | null | undefined> = [];
  baseChecks = async (_base?: string, workflow?: string | null) => (this.baseAsked.push(workflow), this.base);
  rerunChecks = async (pr: number) => void this.log.push(`rerun ${pr}`);
  /** A parked issue's probe reads these: an issue or a pull request anywhere the login can read. */
  issueState: (repo: string, n: number) => Promise<"open" | "closed" | null> = async () => null;
  prState: (repo: string, n: number) => Promise<"open" | "closed" | "merged" | null> = async () => null;
  /** The deploy workflow's runs, when a test sets them. */
  deploys?: (workflow: string, base: string, since: number) => Promise<DeployRun[]>;
  /** The deploy statuses on the base branch's commits, when a test sets them. */
  deployStatuses?: (context: string, base: string, since: number) => Promise<DeployRun[]>;
  rerunWorkflow?: (runId: number, failedOnly?: boolean) => Promise<void>;
  /** A failed deploy run's jobs, when a test sets them. */
  deployJobs?: (runId: number) => Promise<Array<{ name: string; conclusion: string | null }>>;
  state: PrState["state"] = "open";
  mergedAt: number | null = null;
  branch = "shogun/7-add-a-health-endpoint";
  mergeable: boolean | null = true;
  held = false;
  /** Set when the pull requests are still drafts: the code host refuses to merge one until it is marked ready. */
  draft = false;
  readyForReview = async (pr: number) => {
    this.log.push(`ready ${pr}`);
    this.draft = false;
  };
  head = "1f3a9c0";
  headAt = Date.now();
  files: string[] | null = ["src/health.ts"];
  /** The files of one pull request, when they differ from `files`. */
  filesOf = new Map<number, string[]>();
  /** Set to make the tracker stop answering about pull requests. */
  silent = false;
  /** Set to make the tracker refuse a merge. */
  refuses: string | null = null;
  asked = 0;
  /** Set when the repository's pull requests get checks. */
  runsChecks = false;
  checksExpected = async () => this.runsChecks;
  repoInfo = async () => ({ slug: "acme/widgets", baseBranch: "main" });
  setup = async () => [];
  ready = async () => [ISSUE];
  issue = async (id: string) => [ISSUE, OTHER].find((i) => i.id === id) ?? null;
  claim: (n: string) => Promise<void> = async (n) => void this.log.push(`claim ${n}`);
  handOver = async (n: string, pr: number) => void this.log.push(`handOver ${n} ${pr}`);
  release = async (n: string) => void this.log.push(`release ${n}`);
  toPlan = async () => [OTHER];
  next = async () => [];
  markReady = async (n: string) => void this.log.push(`markReady ${n}`);
  open = async () => [ISSUE, OTHER];
  mark = async (n: string, as: string) => void this.log.push(`mark ${n} ${as}`);
  close = async (n: string) => void this.log.push(`close ${n}`);
  /** The owner's task done, or not theirs: a test may take either power away. */
  complete?: (n: string, note: string) => Promise<void> = async (n) => void this.log.push(`complete ${n}`);
  unlabel?: (n: string, label: string, note: string) => Promise<void> = async (n, label) => void this.log.push(`unlabel ${n} ${label}`);
  /** Puts a label on, when a test gives the tracker the power to: unset, it cannot. */
  label?: (n: string, label: string, note: string) => Promise<void>;
  /** Files a new issue, when a test gives the tracker the power to: unset, it cannot. */
  create?: (title: string, body: string) => Promise<Issue>;
  prForBranch: (branch: string) => Promise<number | null> = async () => null;
  pr = async (number: number): Promise<PrState | null> => {
    this.asked++;
    if (this.silent) throw new Error("gh: connection refused");
    // 44 is the pull request a ci-fixer opens on a red base branch.
    return number === 41 || number === 42 || number === 43 || number === 44
      ? { number, url: `https://github.com/acme/widgets/pull/${number}`, state: this.mergedPrs.has(number) ? "merged" : this.state, checks: this.checks, failed: this.checks === "red" ? this.failed : [], mergedAt: this.mergedAt, branch: number === 44 ? "shogun/base-deadbee" : number === 43 ? "revert-41-shogun/7-add-a-health-endpoint" : number === 42 ? "shogun/8-add-a-version-endpoint" : this.branch, head: this.heads.get(number) ?? this.head, headAt: this.headAt, mergeable: this.mergeable, held: this.held, draft: this.draft, files: this.filesOf.get(number) ?? this.files }
      : null;
  };
  /** Pull requests merged here; merging one leaves the other one behind its base. */
  mergedPrs = new Set<number>();
  /** Pull requests whose base moved since their branch was made. */
  behindBase = new Set<number>();
  /** Set when the base branch's protection requires a branch up to date: the merge refuses one behind until it is updated. */
  strict = false;
  behind = async (pr: number) => this.behindBase.has(pr);
  /** Heads that differ from `head`, by pull request. */
  heads = new Map<number, string>();
  /** The head a pull request gets once its branch is updated with the base. */
  updated = "5a6b7c8";
  /** The pull request's files an update changes. */
  touches: string[] = [];
  merge = async (pr: number, method: MergeMethod, head: string) => {
    if (this.refuses) throw new Error(this.refuses);
    if (this.draft) throw new Error("gh pr merge: GraphQL: Pull Request is still a draft");
    if (this.strict && this.behindBase.has(pr)) throw new Error("Base branch was modified. Review and try the merge again.");
    this.log.push(`merge ${pr} ${method} ${head}`);
    this.mergedPrs.add(pr);
    for (const n of [41, 42]) if (!this.mergedPrs.has(n)) this.behindBase.add(n);
  };
  updateBranch = async (pr: number, head: string) => {
    if (this.mergeable === false) throw new Error("gh api --method: merge conflict between base and head");
    if (!this.behindBase.has(pr)) throw new Error("gh api --method: There are no new commits on the base branch.");
    this.log.push(`update ${pr} ${head}`);
    this.behindBase.delete(pr);
    this.heads.set(pr, this.updated);
  };
  touched = async (pr: number, from: string, to: string) => (this.log.push(`touched ${pr} ${from}...${to}`), this.touches);
  merged = async (n: string, pr: number) => void this.log.push(`merged ${n} ${pr}`);
  reopen = async (n: string) => void this.log.push(`reopen ${n}`);
  /** Set to make the code host refuse a revert. */
  revertRefuses: string | null = null;
  /** A revert opens pull request 43. */
  revert = async (pr: number) => {
    if (this.revertRefuses) throw new Error(this.revertRefuses);
    this.log.push(`revert ${pr}`);
    return { number: 43, url: "https://github.com/acme/widgets/pull/43", branch: `revert-${pr}-shogun/7-add-a-health-endpoint` };
  };
}

class FakeWorkspace implements Workspace {
  kind = "fake";
  log: string[] = [];
  /** Where its checkouts are made: one folder per issue, and one per read-only run. */
  root = mkdtempSync(join(tmpdir(), "shogun-worktrees-"));
  dirOf = (n: string, readOnly = false, runId?: string) => join(this.root, `issue-${n}${readOnly ? `-review${runId ? `-${runId}` : ""}` : ""}`);
  prepare = async (n: string, branch: string, readOnly = false, runId?: string) => {
    if (readOnly) this.log.push(`prepare ${n} review ${branch}`);
    mkdirSync(this.dirOf(n, readOnly, runId), { recursive: true });
    return this.dirOf(n, readOnly, runId);
  };
  /** The commit a checkout is at. */
  at: string | null = "1f3a9c0";
  head = async () => this.at;
  release = async (n: string, readOnly = false) => (this.log.push(`release ${n}${readOnly ? " review" : ""}`), "removed");
  submodules?: (dir: string) => Promise<string[]>;
  submodulePaths?: () => Promise<string[]>;
  lendDeps?: (issue: string, dir: string) => Promise<string[]>;
}

class FakeSessions implements Sessions {
  alive = new Map<string, { dead: boolean; exitStatus: number | null }>();
  sent: string[] = [];
  screen = "";
  start = async (name: string) => void this.alive.set(name, { dead: false, exitStatus: null });
  list = async () => this.alive;
  capture = async () => this.screen;
  /** How each text was to be typed (`Agent.typing`), beside `sent`. */
  typings: (Typing | undefined)[] = [];
  sendText = async (_: string, text: string, typing?: Typing) => {
    this.sent.push(`text:${text}`);
    this.typings.push(typing);
  };
  sendKeys = async (_: string, keys: string[]) => void this.sent.push(`keys:${keys.join(",")}`);
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

let db: Db;
let workspace: FakeWorkspace;
let tracker: FakeTracker;
let sessions: FakeSessions;
let deps: RunDeps;
let runs: RunManager;
/** Off for the tests of a single run; the review's own tests turn it on. */
let review: boolean;
let merge: { auto: boolean; method: MergeMethod; allowSetup?: string[] };
let reviewRounds: number;
/** The project's serial lanes; none unless a test sets them. */
let lanes: Array<{ name: string; paths: string[] }> = [];
let ciFixer: boolean;
let live: boolean;
/** The roles turned off, from the switches above. */
const off = () => [...(review ? [] : ["reviewer"]), ...(ciFixer ? [] : ["ci-fixer"])];
/** Roles put ahead of the built-in ones, replacing them by name. */
let extraRoles: ReturnType<typeof parseRole>[];

beforeEach(() => {
  db = new Db(":memory:");
  tracker = new FakeTracker();
  sessions = new FakeSessions();
  workspace = new FakeWorkspace();
  review = false;
  reviewRounds = 1;
  merge = { auto: false, method: "squash" };
  ciFixer = true;
  live = true;
  extraRoles = [];
  deps = {
    db,
    project: "acme/widgets",
    baseBranch: "main",
    dataDir: mkdtempSync(join(tmpdir(), "shogun-test-")),
    tmpRoot: mkdtempSync(join(tmpdir(), "shogun-tmp-")),
    tracker,
    codeHost: tracker,
    workspace,
    agent: new ClaudeAgent(),
    // A Codex home with no models cache: Codex cannot say what it offers, so no model is held back.
    agents: { codex: new CodexAgent({ home: mkdtempSync(join(tmpdir(), "shogun-codex-")) }) },
    sessions,
    notifiers: [],
    roles: () => [
      ...extraRoles,
      parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in"),
      parseRole("reviewer.md", "---\nname: reviewer\n---\nReview pull request #{{pr}} for #{{number}} on {{branch}}", "built-in"),
      parseRole("ci-fixer.md", "---\nname: ci-fixer\n---\nFix pull request #{{pr}} for #{{number}} on {{branch}}", "built-in"),
      parseRole("planner.md", "---\nname: planner\n---\nPlan #{{number}} from {{base}}", "built-in"),
    ],
    settings: () => ({ permissions: "auto", model: null, off: off(), merge, review: { rounds: reviewRounds }, lanes }),
    mayStart: () => live,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    env: (id) => ({ SHOGUN_RUN_ID: id }),
    changed: () => {},
    cleanupDelayMs: 0,
    followEveryMs: 0,
  };
  runs = new RunManager(deps);
});

const status = (id: string) => db.getRun(id)!.status;
const launchScript = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "launch.sh"), "utf8");

describe("a run", () => {
  it("starts, claims the issue and goes to work when the session reports in", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    expect(run).toMatchObject({ status: "starting", branch: "shogun/7-add-a-health-endpoint", session: `sf-${run.id}` });
    expect(tracker.log).toEqual(["claim 7"]);
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    expect(db.getRun(run.id)).toMatchObject({ status: "working", session_id: "abc" });
    await expect(runs.start(ISSUE, "owner")).rejects.toThrow("already has a run");
  });

  it("starts one run when two starts on the issue run side by side, and holds the issue for the next pass meanwhile", async () => {
    const first = runs.start(ISSUE, "dispatcher");
    expect(runs.issuesStarting()).toEqual([ISSUE.id]);
    const second = runs.start(ISSUE, "dispatcher");
    await expect(second).rejects.toThrow("already has a run");
    await first;
    expect(runs.issuesStarting()).toEqual([]);
    expect(db.liveRuns().filter((r) => r.issue === ISSUE.id)).toHaveLength(1);
    expect(tracker.log).toEqual(["claim 7"]);
  });

  it("writes the prompts it is given, but not Claude Code's own task notifications", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "UserPromptSubmit", { prompt: "go on" });
    await runs.onHook(run.id, "UserPromptSubmit", { prompt: "<task-notification>\n<task-id>b1</task-id>\n</task-notification>" });
    expect(db.runEvents(run.id).filter((e) => e.type === "prompt").map((e) => e.summary)).toEqual(["go on"]);
    expect(status(run.id)).toBe("working");
  });

  it("brings a question to the inbox and types the answer", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which path?", options: [{ label: "/health (Recommended)" }, { label: "/healthz" }] }] } });
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "ask", question: "Which path?", recommended: 0 });
    expect(status(run.id)).toBe("waiting");
    await runs.answer(card!.id, { option: 1 });
    expect(sessions.sent).toEqual(["keys:Down,Enter"]);
    expect(db.openCards()).toEqual([]);
    expect(status(run.id)).toBe("working");
  });

  it("opens nothing for a permission signal while the run's question is pending for triage, and answering it closes a stray permission card", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which path?", options: [{ label: "/health" }, { label: "/healthz" }] }] } });
      const [ask] = db.openCards();
      db.pendCard(ask!.id);
      sessions.screen = "Which path?\n❯ 1. /health\n  2. /healthz\n";
      await runs.onHook(run.id, "Notification", { message: "Claude needs your permission to use AskUserQuestion" });
      expect(db.openCards(run.id, undefined, true).map((c) => c.kind)).toEqual(["ask"]);
      db.triageCard(ask!.id, { triage: "failed" });
      // A permission card left from before, opened with the question, goes with its answer; a later one is a dialog of its own.
      const stray = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "permission", question: "allow: Claude needs your permission", replace: false });
      vi.setSystemTime(Date.now() + 30_000);
      const later = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "permission", question: "allow: Bash: npm test", replace: false });
      await runs.answer(ask!.id, { option: 0 });
      expect(db.getCard(stray.id)).toMatchObject({ status: "dismissed", answer: "the question it came with was answered" });
      expect(db.getCard(later.id)!.status).toBe("open");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a builder done without a pull request: released with its sentence, the issue closed as done with its words, no card", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    let note = "";
    let comment = "";
    tracker.release = async (n: string, why?: string) => void (tracker.log.push(`release ${n}`), (note = why ?? ""));
    tracker.complete = async (n: string, why: string) => void (tracker.log.push(`complete ${n}`), (comment = why));
    await runs.onHook(run.id, "Stop", { last_assistant_message: "PR #8 already points POOL_URL at the pool.\n\nDONE: the work is already on main" });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "no-pr", pr: null });
    expect(tracker.log).toEqual(["claim 7", "release 7", "complete 7"]);
    expect(note).toBe("the work is already on main");
    expect(comment).toContain("PR #8 already points POOL_URL at the pool.");
    expect(comment).toContain(`run ${run.id}, done without a pull request`);
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(run.id).find((e) => e.type === "issues.done")!.summary).toBe("#7 done without a pull request, closed in the tracker: the work is already on main");
    expect(db.runEvents(run.id).find((e) => e.type === "turn.end")!.summary).toBe("DONE: the work is already on main");
  });

  it("keeps the report card for a builder done without a pull request when the tracker cannot close the issue", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.complete = async () => {
      throw new Error("gh: issue is locked");
    };
    await runs.onHook(run.id, "Stop", { last_assistant_message: "The findings are posted on the issue.\n\nDONE: the spike found the cache is the slow part" });
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "report", question: "#7 Add a health endpoint: done without a pull request, the spike found the cache is the slow part" });
    expect(card!.detail).toContain("The findings are posted on the issue.");
    expect(db.runEvents(run.id).find((e) => e.type === "tracker.warn")!.summary).toBe("closing it failed: gh: issue is locked");
  });

  it("makes the issue the owner's task when a builder done without a pull request leaves only a check of the running app", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    let comment = "";
    const labelled = new Set<string>();
    tracker.label = async (n: string, label: string, why: string) => void (tracker.log.push(`label ${n} ${label}`), labelled.add(n), (comment = why));
    tracker.issue = async (id: string) => (id === ISSUE.id ? { ...ISSUE, labels: labelled.has(id) ? ["human task"] : [] } : null);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Both parts are merged in #90 and #93.\n\nFOLLOW-UP: On the seeded demo database, check one person across the three accounts.\nDONE: both parts are merged" });
    expect(tracker.log).toEqual(["claim 7", "release 7", "label 7 human task"]);
    expect(comment).toContain("What is left is yours:\n- On the seeded demo database, check one person across the three accounts.");
    expect(db.openCards().filter((c) => c.kind === "report")).toEqual([]);
    const [task] = db.taskCards("acme/widgets");
    expect(task).toMatchObject({ kind: "task", run_id: null, issue: "7", question: "#7 Add a health endpoint\nis yours: the code is done; a check of the running app is left for you." });
    expect(task!.detail).toBe("https://github.com/acme/widgets/issues/7\n\nLeft for you by the builder:\n- On the seeded demo database, check one person across the three accounts.\n\nGET /health returns ok");
    expect(db.runEvents(run.id).find((e) => e.type === "issues.task")!.summary).toBe("#7 is yours: the code is done, a check is left for you");
    // Done on the card closes the issue and forgets what was left.
    await runs.answer(task!.id, { option: 0 });
    expect(tracker.log.at(-1)).toBe("complete 7");
    expect(db.setting("acme/widgets:task.left:7")).toBeNull();
  });

  it("reads a pull request found on the branch when a builder says DONE without naming it", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.prForBranch = async (branch: string) => (branch === run.branch ? 41 : null);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "DONE: fixed the review's points" });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(db.openCards().map((card) => card.question)).toEqual([expect.stringContaining("pull request #41 is ready")]);
  });

  it("ends on a green pull request handed to the owner", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Opened the pull request.\n\nREADY PR 41" });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "report" });
    expect(card!.question).toContain("pull request #41 is ready");
    await runs.answer(card!.id, {});
    expect(db.openCards()).toEqual([]);
  });

  it("ends on a pull request merged before it ended: the issue is done, not in review, and nothing is asked", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.state = "merged";
    const mergedAt = Date.now() - 60_000;
    tracker.mergedAt = mergedAt;
    await runs.onHook(run.id, "Stop", { last_assistant_message: "The work was done already: pull request #41 is merged.\n\nREADY PR 41" });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41, merged_at: mergedAt });
    expect(tracker.log).toEqual(["claim 7", "merged 7 41"]);
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(run.id).filter((e) => e.type === "pr.merged").map((e) => e.summary)).toEqual(["pull request #41 was merged before the run ended"]);
    expect(db.runEvents(run.id).find((e) => e.type === "tracker")!.summary).toBe("marked #7 done: pull request #41 merged");
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 1, touches: 0 });
    // The monitor's follow does not tell the tracker again.
    await runs.monitor();
    await runs.monitor();
    expect(tracker.log).toEqual(["claim 7", "merged 7 41"]);
    expect(db.runEvents(run.id).filter((e) => e.type === "pr.merged")).toHaveLength(1);
  });

  it("tells the tracker once when a handed-over pull request is merged outside shogun-flow", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    const [card] = db.openCards();
    tracker.mergedPrs.add(41);
    await runs.monitor();
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41", "merged 7 41"]);
    expect(db.getRun(run.id)!.merged_at).not.toBeNull();
    expect(db.runEvents(run.id).filter((e) => e.type === "pr.merged")).toHaveLength(1);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "merged" });
    await runs.monitor();
    expect(tracker.log.filter((l) => l.startsWith("merged"))).toEqual(["merged 7 41"]);
  });

  it("ends at its push: pending checks are waited for, and red ones go to a ci-fixer at once, then a reviewer", async () => {
    review = true;
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.checks = "pending";
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("checking");
    expect(db.runEvents(run.id).find((e) => e.type === "checks.wait")!.summary).toBe("pull request #41: waiting for its checks");
    // The builder sits idle meanwhile: nothing is sent to it.
    await runs.monitor();
    expect(sessions.sent).toEqual([]);
    tracker.checks = "red";
    tracker.failed = ["test"];
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "fix", pr: 41 });
    expect(sessions.sent).toEqual([]);
    const [fixer, ...others] = db.liveRuns();
    expect(others).toEqual([]);
    expect(fixer).toMatchObject({ role: "ci-fixer", issue: "7", pr: 41, branch: run.branch });
    expect(readFileSync(join(deps.dataDir, "runs", fixer!.id, "prompt.txt"), "utf8")).toContain("was just opened by a builder and its checks fail");
    expect(db.runEvents(run.id).find((e) => e.type === "fix.start")!.summary).toBe(`pull request #41 has failing checks · run ${fixer!.id}`);
    expect(db.openCards()).toEqual([]);
    // The ci-fixer ends at its push too, and a reviewer reads what it pushed, as it would have the builder's.
    tracker.checks = "pending";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "Fixed the test.\n\nREADY PR 41" });
    expect(status(fixer!.id)).toBe("checking");
    tracker.checks = "green";
    await runs.monitor();
    expect(db.getRun(fixer!.id)).toMatchObject({ status: "done", outcome: "review" });
    expect(db.liveRuns()).toMatchObject([{ role: "reviewer", pr: 41 }]);
    expect(tracker.log).toEqual(["claim 7"]);
  });

  it("waits without a nudge or card when the code host cannot answer, then hands over", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const read = tracker.pr;
    tracker.pr = async () => { throw new Error("network is unreachable"); };
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.getRun(run.id)).toMatchObject({ status: "checking", pr: 41 });
    expect(db.runEvents(run.id).filter((e) => e.type === "checks.wait").map((e) => e.summary)).toEqual(["pull request #41: the code host did not answer"]);
    await runs.monitor();
    expect(db.runEvents(run.id).filter((e) => e.type === "checks.wait")).toHaveLength(1);
    expect(sessions.sent).toEqual([]);
    expect(db.openCards()).toEqual([]);
    tracker.pr = read;
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(tracker.log).toContain("handOver 7 41");
  });

  it("waits afresh once the code host answers again, so neither Home nor the wait for late checks counts the outage", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      tracker.runsChecks = true;
      tracker.checks = "none";
      const run = await runs.start(ISSUE, "dispatcher");
      const read = tracker.pr;
      tracker.pr = async () => { throw new Error("network is unreachable"); };
      await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
      vi.setSystemTime(Date.now() + NO_CHECKS_MS + 60_000);
      tracker.pr = read;
      await runs.monitor();
      expect(status(run.id)).toBe("checking");
      expect(db.latestEvent(run.id, ["checks.wait"])!.summary).toBe("pull request #41: waiting for its checks to start");
      vi.setSystemTime(Date.now() + NO_CHECKS_MS - 60_000);
      await runs.monitor();
      expect(status(run.id)).toBe("checking");
      vi.setSystemTime(Date.now() + 120_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready" });
      expect(db.runEvents(run.id).filter((e) => e.type === "checks.wait").map((e) => e.summary)).toEqual(["pull request #41: waiting for its checks to start", "pull request #41: the code host did not answer"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("nudges a genuinely missing pull request, then reads the agent's same-number reply", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const read = tracker.pr;
    tracker.pr = async () => null;
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("working");
    expect(sessions.sent).toHaveLength(1);
    expect(sessions.sent[0]).toContain("Pull request #41 was not found");
    tracker.pr = read;
    await runs.onHook(run.id, "Stop", { last_assistant_message: "It exists at https://github.com/acme/widgets/pull/41." });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.runEvents(run.id).filter((e) => e.type === "nudge")).toHaveLength(1);
    expect(db.openCards().map((c) => c.kind)).toEqual(["report"]);
    expect(tracker.log).toContain("handOver 7 41");
  });

  it("waits for checks that have not started yet where pull requests get them, and goes on when none start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      tracker.runsChecks = true;
      tracker.checks = "none";
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
      expect(status(run.id)).toBe("checking");
      expect(db.runEvents(run.id).find((e) => e.type === "checks.wait")!.summary).toBe("pull request #41: waiting for its checks to start");
      vi.setSystemTime(Date.now() + NO_CHECKS_MS - 60_000);
      await runs.monitor();
      expect(status(run.id)).toBe("checking");
      vi.setSystemTime(Date.now() + 120_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready" });
      expect(db.openCards()[0]!.question).toContain("no checks started in 15 minutes");
    } finally {
      vi.useRealTimers();
    }
  });

  it("without a ci-fixer sends red checks back to the builder, then asks the owner", async () => {
    ciFixer = false;
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.checks = "pending";
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("checking");
    tracker.checks = "red";
    await runs.monitor();
    expect(status(run.id)).toBe("working");
    expect(sessions.sent.at(-1)).toContain("Checks are failing on pull request #41");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const [card] = db.openCards();
    // The inbox and the phone show the run's issue next to the card: the question does not repeat it.
    expect(card).toMatchObject({ kind: "blocked", question: "checks are red on pull request #41, after 2 attempts to fix it" });
    expect(card!.choices.map((c) => c.label)).toEqual(["try again", "stop the run"]);
    tracker.checks = "green";
    await runs.answer(card!.id, { option: 0 });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("done");
  });

  it("turns a permission request into a card with the screen's choices", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } });
    sessions.screen = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n";
    await runs.onHook(run.id, "Notification", { message: "Claude needs your permission to use Bash" });
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "permission", question: "allow: Bash: npm test" });
    expect(card!.choices.map((c) => c.label)).toEqual(["Yes", "No"]);
    // Answered in the terminal instead: the next tool call closes the card.
    await runs.onHook(run.id, "PreToolUse", { tool_name: "Bash", tool_input: { command: "git status" } });
    expect(db.openCards()).toEqual([]);
    expect(status(run.id)).toBe("working");
    // Each tool call is kept for Team's feed.
    expect(db.runEvents(run.id).filter((e) => e.type === "tool").map((e) => e.summary)).toEqual(["Bash: git status", "Bash: npm test"]);
  });

  it("reports a blocked run and passes the owner's reply on", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: the issue does not say which framework" });
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "blocked", question: "the issue does not say which framework" });
    await runs.answer(card!.id, { text: "use the one already in package.json" });
    expect(sessions.sent).toEqual(["text:use the one already in package.json"]);
    expect(status(run.id)).toBe("working");
  });

  it("resumes a dead session from its conversation", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 1, session: run.session, workdir: run.workdir, branch: run.branch });
    expect(sessions.alive.get(run.session)).toEqual({ dead: false, exitStatus: null });
    expect(launchScript(run.id)).toContain("--resume 'abc'");
    expect(db.runEvents(run.id).find((e) => e.type === "run.resume")!.summary).toBe("the session ended (exit 1) · resume 1 of 2 · conversation abc");
    expect(tracker.log).toEqual(["claim 7"]);
    expect(db.openCards()).toEqual([]);
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    expect(status(run.id)).toBe("working");
  });

  it("resumes a session that is gone without a conversation from the role's prompt", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    sessions.alive.delete(run.session);
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 1 });
    expect(sessions.alive.has(run.session)).toBe(true);
    const script = launchScript(run.id);
    expect(script).not.toContain("--resume");
    expect(script).toContain("resume.txt");
    const prompt = readFileSync(join(deps.dataDir, "runs", run.id, "resume.txt"), "utf8");
    expect(prompt).toContain("Work on #7: Add a health endpoint");
    expect(prompt).toContain("already in progress");
    expect(db.runEvents(run.id).find((e) => e.type === "run.resume")!.summary).toContain("the session is gone · resume 1 of 2 · fresh start");
  });

  it("asks tmux again before calling a session gone: one started after the pass read its list is left alone", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    // The pass's first read was taken before the session started; tmux has it by the time the run is judged.
    let reads = 0;
    sessions.list = async () => (reads++ === 0 ? new Map() : sessions.alive);
    await runs.monitor();
    expect(reads).toBe(2);
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 0 });
    expect(db.runEvents(run.id).some((e) => e.type === "run.resume")).toBe(false);
  });

  it("asks tmux again before calling a session dead: one restarted since the pass read its list is left alone", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    let reads = 0;
    sessions.list = async () => (reads++ === 0 ? new Map([[run.session, { dead: true, exitStatus: 1 }]]) : sessions.alive);
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "working", resumes: 0 });
  });

  it("starts fresh when the resumed conversation dies at once, and fails when the fresh start dies too", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    const die = async () => {
      sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
      await runs.monitor();
    };
    await die();
    expect(launchScript(run.id)).toContain("--resume 'abc'");
    await die();
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 2, session_id: null, resumed_at: null });
    expect(sessions.alive.get(run.session)).toEqual({ dead: false, exitStatus: null });
    const script = launchScript(run.id);
    expect(script).not.toContain("--resume");
    expect(script).toContain("resume.txt");
    expect(readFileSync(join(deps.dataDir, "runs", run.id, "resume.txt"), "utf8")).toContain("already in progress");
    expect(db.runEvents(run.id).filter((e) => e.type === "run.resume").map((e) => e.summary)).toEqual([
      "the session ended (exit 1) · resume 2 of 2 · fresh start, conversation abc did not resume",
      "the session ended (exit 1) · resume 1 of 2 · conversation abc",
    ]);
    await die();
    expect(db.getRun(run.id)).toMatchObject({ status: "failed", resumes: 2, outcome: "the session ended (exit 1), after 2 resumes" });
    expect(db.openCards()).toMatchObject([{ kind: "failed", question: "the session ended (exit 1), after 2 resumes" }]);
  });

  it("resumes the conversation again when the resumed session lived a while", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    await runs.monitor();
    db.updateRun(run.id, { resumed_at: Date.now() - 31_000 });
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    await runs.monitor();
    expect(launchScript(run.id)).toContain("--resume 'abc'");
    expect(db.runEvents(run.id).find((e) => e.type === "run.resume")!.summary).toBe("the session ended (exit 1) · resume 2 of 2 · conversation abc");
  });

  it("leaves a live session alone, as after a restart of the daemon", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await new RunManager(deps).monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 0 });
    expect(db.runEvents(run.id).some((e) => e.type === "run.resume")).toBe(false);
  });

  it("fails a run whose session died a third time, and retries from the card", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    for (let i = 0; i < 3; i++) {
      sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
      await runs.monitor();
    }
    expect(db.getRun(run.id)).toMatchObject({ status: "failed", resumes: 2, outcome: "the session ended (exit 1), after 2 resumes" });
    expect(db.runEvents(run.id).filter((e) => e.type === "run.resume")).toHaveLength(2);
    expect(tracker.log).toEqual(["claim 7", "release 7"]);
    const [card] = db.openCards();
    await runs.answer(card!.id, { option: 0 });
    expect(db.liveRuns().map((r) => r.issue)).toEqual(["7"]);
  });

  it("is not taken for dead while its session is still being started", async () => {
    let claimed = () => {};
    tracker.claim = (n: string) => new Promise<void>((done) => (claimed = () => (tracker.log.push(`claim ${n}`), done())));
    const starting = runs.start(ISSUE, "dispatcher");
    await new Promise((r) => setTimeout(r, 0));
    const [run] = db.liveRuns();
    await runs.monitor();
    expect(status(run!.id)).toBe("starting");
    claimed();
    await starting;
    expect(sessions.alive.has(run!.session)).toBe(true);
  });

  it("asks the owner when a working session sits waiting for input", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    sessions.screen = "────\n❯ \n────\n";
    db.updateRun(run.id, { last_event_at: Date.now() - 100_000 });
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    db.updateRun(run.id, { last_event_at: Date.now() - 200_000 });
    sessions.screen = "· Thinking… (3m 20s)\n────\n❯ \n";
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    sessions.screen = "────\n❯ \n────\n";
    await runs.monitor();
    expect(db.openCards()).toMatchObject([{ kind: "idle", question: "the session is waiting for input" }]);
    expect(status(run.id)).toBe("idle");
    // It was only quiet: the card goes once the screen shows it at work.
    sessions.screen = "✢ Hatching… (running Stop hook · 6m 41s)\n❯ \n";
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(status(run.id)).toBe("working");
  });

  it("waits on its own background work after a turn, with no idle card, and asks after the ceiling", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      sessions.screen = "────\n❯ \n────\n  ⏵⏵ bypass permissions on · 1 shell, 1 monitor still running\n";
      await runs.onHook(run.id, "Stop", { last_assistant_message: "The soak test runs in the background; I will check on it when it ends." });
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: "waiting on its background job · 1 shell, 1 monitor" });
      for (const later of [70_000, 200_000, 3_600_000]) {
        vi.setSystemTime(Date.now() + later);
        await runs.monitor();
        expect(db.openCards()).toEqual([]);
        expect(status(run.id)).toBe("working");
      }
      vi.setSystemTime(Date.now() + 3_600_000);
      await runs.monitor();
      expect(db.openCards()).toMatchObject([{ kind: "idle", question: "waiting on its background job for 2 h: 1 shell, 1 monitor" }]);
      expect(db.getRun(run.id)).toMatchObject({ status: "idle", stage: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes back to the turn's idle clock once its background work ends", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PostToolUse", { tool_name: "TodoWrite", tool_input: { todos: [{ content: "soak test", status: "in_progress" }] } });
    sessions.screen = "❯ \n  1 shell still running\n";
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Waiting for the soak test." });
    expect(db.getRun(run.id)!.stage).toBe("waiting on its background job · 1 shell");
    sessions.screen = "────\n❯ \n────\n";
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "idle", stage: "0/1 · soak test" });
    expect(db.openCards()).toEqual([]);
  });

  it("drops the background line once the run moves on to another status with no prompt heard", async () => {
    tracker.checks = "pending";
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PostToolUse", { tool_name: "TodoWrite", tool_input: { todos: [{ content: "soak test", status: "in_progress" }] } });
    sessions.screen = "❯ \n  1 shell still running\n";
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Waiting for the soak test." });
    expect(db.getRun(run.id)!.stage).toBe("waiting on its background job · 1 shell");
    // The work ended and the agent finished its turn on its own: the pull request waits for its checks.
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.getRun(run.id)).toMatchObject({ status: "checking", stage: "0/1 · soak test" });
  });

  it("ends the background wait when the agent is at work again with no prompt, so its line and clocks are its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "PostToolUse", { tool_name: "TodoWrite", tool_input: { todos: [{ content: "soak test", status: "in_progress" }] } });
      sessions.screen = "❯ \n  1 shell, 1 monitor still running\n";
      await runs.onHook(run.id, "Stop", { last_assistant_message: "Waiting for the soak test." });
      expect(db.getRun(run.id)!.stage).toBe("waiting on its background job · 1 shell, 1 monitor");
      // The monitor fires and the agent works on its own: a tool call, no prompt.
      vi.setSystemTime(Date.now() + 3_600_000);
      await runs.onHook(run.id, "PreToolUse", { tool_name: "Bash", tool_input: { command: "tail soak.log" } });
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: "0/1 · soak test" });
      // Still busy while the footer counts the shell: the monitor leaves its line alone.
      sessions.screen = "✻ Reading… (esc to interrupt · 12s)\n❯ \n  1 shell still running\n";
      vi.setSystemTime(Date.now() + 70_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: "0/1 · soak test" });
      // A later turn end starts a new wait, with its own ceiling: no card where the first wait's would have run out.
      sessions.screen = "❯ \n  1 shell still running\n";
      await runs.onHook(run.id, "Stop", { last_assistant_message: "Still waiting." });
      vi.setSystemTime(Date.now() + 3_600_000 + 60_000);
      await runs.monitor();
      expect(db.openCards()).toEqual([]);
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: "waiting on its background job · 1 shell" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends the background wait when the screen shows the agent busy again", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    sessions.screen = "❯ \n  1 monitor still running\n";
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Watching the deploy." });
    expect(db.getRun(run.id)!.stage).toBe("waiting on its background job · 1 monitor");
    sessions.screen = "✻ Reading… (esc to interrupt · 3s)\n❯ \n  1 monitor still running\n";
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: null });
    expect(db.openCards()).toEqual([]);
  });

  it("reads only the footer for background work, never the agent's own words", () => {
    const agent = new ClaudeAgent();
    expect(agent.background("● The 2 soak tests still running\n────\n❯ \n────\n  ⏵⏵ bypass permissions on\n")).toBeNull();
    expect(agent.background("● Done.\n────\n❯ \n────\n  ⏵⏵ bypass permissions on · 1 shell, 1 monitor still running\n")).toBe("1 shell, 1 monitor");
    // Since 2026-10 the footer counts it as a segment of its own, and the turn's closing line says it too.
    expect(agent.background("⏺ The wait is running.\n\n✻ Brewed for 3m 13s · done 0:18 · 1 shell still running\n────\n❯ \n────\n  ⏵⏵ bypass permissions on · PR #624 · 1 shell · ← 1 agent · ↓ to manage\n")).toBe("1 shell");
    expect(agent.background("✻ Brewed for 3m 13s · done 0:18 · 2 shells still running\n────\n❯ \n────\n  ⏵⏵ bypass permissions on · PR #624\n")).toBe("2 shells");
    // A subagent, a pull request or the agent's words are not background work.
    expect(agent.background("● 1 shell still running, said the agent\n────\n❯ \n────\n  ⏵⏵ bypass permissions on · PR #624 · ← 1 agent · ↓ to manage\n")).toBeNull();
  });

  it("raises the idle card as before when a turn ends with no background work", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      sessions.screen = "────\n❯ \n────\n";
      await runs.onHook(run.id, "Stop", { last_assistant_message: "I am not sure what to do next." });
      expect(status(run.id)).toBe("idle");
      vi.setSystemTime(Date.now() + 70_000);
      await runs.monitor();
      expect(db.openCards()).toMatchObject([{ kind: "idle", question: "I am not sure what to do next." }]);
      expect(db.getRun(run.id)!.stage).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes an idle card back once the screen shows the agent's own background job still running", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      sessions.screen = "────\n❯ \n────\n";
      await runs.onHook(run.id, "Stop", { last_assistant_message: "The timer runs until 00:00:30 UTC; I push then." });
      vi.setSystemTime(Date.now() + 70_000);
      await runs.monitor();
      expect(db.openCards()).toMatchObject([{ kind: "idle" }]);
      // The job shows on the next read: the card closes, the run waits on its own work.
      sessions.screen = "✻ Brewed for 3m · done 0:18 · 1 shell still running\n────\n❯ \n────\n  ⏵⏵ bypass permissions on · PR #41 · 1 shell · ↓ to manage\n";
      await runs.monitor();
      expect(db.openCards()).toEqual([]);
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: "waiting on its background job · 1 shell" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives runs a grace window after the machine slept, and writes the sleep down once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const watch = new SleepWatch(15_000, Date.now(), 0);
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      sessions.screen = "────\n❯ \n────\n";
      // The lid closes mid-turn; the loop fires again six hours later.
      vi.setSystemTime(Date.now() + 6 * 3_600_000);
      // The process's own clock stood still while the machine slept.
      const slept = watch.tick(Date.now(), 0);
      expect(slept).toBeGreaterThan(5 * 3_600_000);
      expect(watch.tick(Date.now() + 15_000, 15_000)).toBeNull();
      runs.woke(Date.now(), slept!);
      await runs.monitor();
      expect(db.openCards()).toEqual([]);
      expect(status(run.id)).toBe("working");
      expect(db.activity(["acme/widgets"], { kind: null, q: null, before: null }).events.filter((e) => e.type === "machine.slept").map((e) => e.summary)).toEqual(["the machine slept 6 h"]);
      // It resumes within the window: still no card once the window is over.
      vi.setSystemTime(Date.now() + 60_000);
      await runs.onHook(run.id, "PreToolUse", { tool_name: "Bash", tool_input: { command: "pnpm test" } });
      await runs.monitor();
      vi.setSystemTime(Date.now() + 130_000);
      await runs.monitor();
      expect(db.openCards()).toEqual([]);
      // One that stays quiet past the window is asked about as before.
      vi.setSystemTime(Date.now() + 200_000);
      await runs.monitor();
      expect(db.openCards()).toMatchObject([{ kind: "idle", question: "the session is waiting for input" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes as its pull request only the one on its own branch", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const look = (pr: number) => runs.onHook(run.id, "PostToolUse", { tool_name: "Bash", tool_input: { command: `gh pr view ${pr}` }, tool_response: { stdout: `https://github.com/acme/widgets/pull/${pr}` } });
    tracker.prForBranch = async (branch: string) => (branch === run.branch ? 41 : null);
    await look(12);
    expect(db.getRun(run.id)!.pr).toBeNull();
    await look(41);
    expect(db.getRun(run.id)!.pr).toBe(41);
  });

  it("never hands over a pull request from another branch", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const theirs = await tracker.pr(41);
    tracker.pr = async (n: number) => (n === 99 ? { ...theirs!, number: 99, url: "https://github.com/acme/widgets/pull/99", branch: "shogun/9-something-else" } : null);
    tracker.prForBranch = async (branch: string) => (branch === run.branch ? 41 : null);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 99" });
    expect(status(run.id)).toBe("working");
    expect(db.getRun(run.id)!.pr).toBeNull();
    expect(tracker.log).not.toContain("handOver 7 99");
    expect(sessions.sent.at(-1)).toContain("your pull request is #41. End with READY PR 41.");
    // With no pull request of its own yet, it is asked to open one.
    tracker.prForBranch = async () => null;
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 99" });
    expect(db.getRun(run.id)!.pr).toBeNull();
    expect(sessions.sent.at(-1)).toContain("open its own pull request");
  });

  it("stops on request and ignores hooks afterwards", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.stop(run.id);
    expect(status(run.id)).toBe("stopped");
    expect(sessions.alive.size).toBe(0);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("stopped");
  });
});

describe("a role on another agent", () => {
  it("runs on the agent its frontmatter names and reads that agent's reports", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}", "repository")];
    deps.settings = () => ({ permissions: "auto", model: "opus", off: off(), merge });
    const run = await runs.start(ISSUE, "dispatcher");
    expect(run.agent).toBe("codex");
    const script = launchScript(run.id);
    expect(script).toContain("exec codex ");
    // The configured model is Claude Code's.
    expect(script).not.toContain("--model");
    await runs.onHook(run.id, "SessionStart", { session_id: "019a-codex" });
    expect(db.getRun(run.id)).toMatchObject({ status: "working", session_id: "019a-codex" });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: the issue does not say which port" });
    expect(db.openCards(run.id)).toMatchObject([{ kind: "blocked", question: "the issue does not say which port" }]);
  });

  it("tells Codex to ask in text, and makes its question a card whose answer is typed back", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}. Ask only what the owner alone can answer: {{ask}}", "repository")];
    const run = await runs.start(ISSUE, "dispatcher");
    const prompt = readFileSync(join(deps.dataDir, "runs", run.id, "prompt.txt"), "utf8");
    expect(prompt).toContain("ending your turn with it");
    expect(prompt).toContain("lettered `A)`, `B)`, `C)`");
    expect(prompt).not.toContain("question tool");
    expect(prompt).not.toContain("{{ask}}");
    await runs.onHook(run.id, "SessionStart", { session_id: "019a-codex" });
    // A fictional rollout: the turn ends on the question, read from the transcript.
    const rollout = join(deps.dataDir, "rollout.jsonl");
    const said = "The issue does not say where the endpoint lives.\n\nWhich path should it answer on?\n\nA) /health (Recommended)\nB) /healthz";
    writeFileSync(rollout, [JSON.stringify({ type: "session_meta", payload: { id: "019a-codex" } }), JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: said } })].join("\n") + "\n");
    await runs.onHook(run.id, "Stop", { transcript_path: rollout });
    const [card] = db.openCards(run.id);
    expect(card).toMatchObject({ kind: "ask", question: "Which path should it answer on?", choices: [{ label: "/health (Recommended)" }, { label: "/healthz" }], recommended: 0 });
    expect(status(run.id)).toBe("waiting");
    await runs.answer(card!.id, { option: 1 });
    expect(sessions.sent).toEqual(["text:B) /healthz"]);
    expect(status(run.id)).toBe("working");
  });

  it("fills Claude Code's way to ask into a role's prompt", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\n---\nAsk only what the owner alone can answer: {{ask}}", "repository")];
    const run = await runs.start(ISSUE, "dispatcher");
    expect(readFileSync(join(deps.dataDir, "runs", run.id, "prompt.txt"), "utf8")).toContain("with your question tool");
  });

  it("resumes a Codex conversation by its session id", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}", "repository")];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "019a-codex" });
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    await runs.monitor();
    expect(launchScript(run.id)).toContain("exec codex resume ");
    expect(launchScript(run.id)).toContain("'019a-codex' 'Your session ended unexpectedly");
  });

  it("does not start a role that names an agent nobody knows", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: gemini\n---\nWork", "repository")];
    await expect(runs.start(ISSUE, "dispatcher")).rejects.toThrow("names the agent gemini");
    expect(db.liveRuns()).toEqual([]);
  });
});

describe("the run's tier", () => {
  const tiers = ConfigSchema.parse({ tiers: {} }).tiers;
  const startEvent = (id: string) => db.runEvents(id).find((e) => e.type === "run.start")!.summary;

  it("launches Claude with the medium model when no model is configured", async () => {
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge });
    const run = await runs.start(ISSUE, "dispatcher");
    expect(launchScript(run.id)).toContain("--model 'sonnet'");
  });

  it("picks the model and effort from the table: the plan's Effort line, else medium; a tier label wins over both", async () => {
    deps.settings = () => ({ permissions: "auto", model: "opus", off: off(), merge, tiers });
    const low = await runs.start({ ...ISSUE, body: "## Plan\n\nEffort: low\n" }, "dispatcher");
    expect(low.tier).toBe("low");
    expect(launchScript(low.id)).toContain("--model 'sonnet' --effort 'low'");
    expect(startEvent(low.id)).toContain("· tier low, from the plan");
    await runs.stop(low.id);
    const medium = await runs.start(OTHER, "dispatcher");
    expect(medium.tier).toBe("medium");
    expect(launchScript(medium.id)).toContain("--model 'sonnet' --effort 'medium'");
    expect(db.runEvents(medium.id).filter((e) => e.type === "run.tier")).toEqual([]);
    await runs.stop(medium.id);
    const pinned = await runs.start({ ...ISSUE, body: "Effort: low", labels: ["ready", "tier:xhigh", "size:XS"] }, "dispatcher");
    expect(pinned.tier).toBe("xhigh");
    expect(launchScript(pinned.id)).toContain("--model 'opus' --effort 'xhigh'");
  });

  it("starts on agent.model with no table, the tier still on the run; a role's own model wins over the table's", async () => {
    deps.settings = () => ({ permissions: "auto", model: "opus", off: off(), merge });
    const run = await runs.start({ ...ISSUE, body: "Effort: low" }, "dispatcher");
    expect(run.tier).toBe("low");
    expect(launchScript(run.id)).toContain("--model 'opus'");
    expect(launchScript(run.id)).not.toContain("--effort");
    await runs.stop(run.id);
    extraRoles = [parseRole("builder.md", "---\nname: builder\nmodel: haiku\n---\nWork on #{{number}}", "repository")];
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge, tiers });
    const own = await runs.start(OTHER, "dispatcher");
    expect(launchScript(own.id)).toContain("--model 'haiku' --effort 'medium'");
  });

  it("passes Codex its reasoning effort, and no model unless the table names one: Codex's own default", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}", "repository")];
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge, tiers });
    const run = await runs.start({ ...ISSUE, labels: ["ready", "size:L"] }, "dispatcher");
    expect(run.tier).toBe("high");
    expect(launchScript(run.id)).toContain(`-c 'model_reasoning_effort="high"'`);
    expect(launchScript(run.id)).not.toContain("--model");
  });

  it("starts Codex on a model it offers, and on its own default with a run.warn for one it does not", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}", "repository")];
    const home = mkdtempSync(join(tmpdir(), "shogun-codex-"));
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ fetched_at: "2026-10-20T08:00:00Z", models: [{ slug: "gpt-6-sol" }, { slug: "gpt-6-sol-mini" }] }));
    deps.agents = { codex: new CodexAgent({ home }) };
    const named = ConfigSchema.parse({ tiers: { high: { codex: { model: "gpt-6-sol" } }, medium: { codex: { model: "gpt-5.1-codex-mini" } } } }).tiers;
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge, tiers: named });
    const warns = (id: string) => db.runEvents(id).filter((e) => e.type === "run.warn").map((e) => e.summary);
    const offered = await runs.start({ ...ISSUE, labels: ["ready", "size:L"] }, "dispatcher");
    expect(launchScript(offered.id)).toContain(`--model 'gpt-6-sol' -c 'model_reasoning_effort="high"'`);
    expect(warns(offered.id)).toEqual([]);
    const stale = await runs.start(OTHER, "dispatcher");
    expect(stale.tier).toBe("medium");
    expect(launchScript(stale.id)).toContain(`-c 'model_reasoning_effort="medium"'`);
    expect(launchScript(stale.id)).not.toContain("--model");
    expect(warns(stale.id)).toEqual([expect.stringContaining("codex does not offer the model gpt-5.1-codex-mini: the session starts on codex's default model instead")]);
  });

  it("goes one tier up when a builder that ended blocked is retried, with a run.tier event; xhigh stays", async () => {
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge, tiers });
    const first = await runs.start(ISSUE, "dispatcher");
    expect(first.tier).toBe("medium");
    await runs.onHook(first.id, "Stop", { last_assistant_message: "BLOCKED: the issue does not say which port" });
    const [card] = db.openCards();
    await runs.answer(card!.id, { option: 1 });
    expect(status(first.id)).toBe("stopped");
    const second = await runs.start(ISSUE, "retry");
    expect(second.tier).toBe("high");
    expect(launchScript(second.id)).toContain("--model 'opus' --effort 'high'");
    expect(db.runEvents(second.id).filter((e) => e.type === "run.tier").map((e) => e.summary)).toEqual(["#7: tier high, one up from medium: the last builder run ended blocked"]);
    // Failed, retried by the owner from its card: one more up.
    db.updateRun(second.id, { status: "failed", outcome: "the session died", ended_at: Date.now() });
    const failed = db.openCard({ project: "acme/widgets", run_id: second.id, kind: "failed", question: "the session died", choices: [{ label: "retry" }, { label: "leave it" }] });
    await runs.answer(failed.id, { option: 0 });
    const third = db.liveRuns().find((r) => r.issue === "7")!;
    expect(third.tier).toBe("xhigh");
    expect(db.runEvents(third.id).filter((e) => e.type === "run.tier").map((e) => e.summary)).toEqual(["#7: tier xhigh, one up from high: the last builder run ended failed"]);
    db.updateRun(third.id, { status: "failed", outcome: "the session died", ended_at: Date.now() });
    const fourth = await runs.start(ISSUE, "retry");
    expect(fourth.tier).toBe("xhigh");
    expect(db.runEvents(fourth.id).filter((e) => e.type === "run.tier").map((e) => e.summary)).toEqual(["#7: tier xhigh, one up from xhigh: the last builder run ended failed"]);
  });

  it("starts where the issue says after a builder that was handed over, and a reviewer reads a lane's pull request on high", async () => {
    review = true;
    lanes = [{ name: "db", paths: ["packages/db/migrations/*"] }];
    tracker.files = ["packages/db/migrations/0042.sql"];
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge, lanes, tiers });
    const builder = await runs.start(ISSUE, "dispatcher");
    expect(builder.tier).toBe("medium");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns().find((r) => r.role === "reviewer")!;
    expect(reviewer.tier).toBe("high");
    expect(launchScript(reviewer.id)).toContain("--model 'opus' --effort 'high'");
    expect(startEvent(reviewer.id)).toContain("· tier high, raised for a serial lane (by default: medium)");
  });

  it("gives a run on a schedule no tier, and the Machine page the tiers of each account's live runs", async () => {
    deps.settings = () => ({ permissions: "auto", model: "opus", off: off(), merge, tiers });
    extraRoles = [parseRole("gardener.md", "---\nname: gardener\non: every 30m\n---\nTend {{repo}}", "repository")];
    await runs.monitor();
    const gardener = db.liveRuns().find((r) => r.role === "gardener");
    expect(gardener).toBeDefined();
    expect(gardener!.tier).toBeNull();
    expect(launchScript(gardener!.id)).toContain("--model 'opus'");
    expect(launchScript(gardener!.id)).not.toContain("--effort");
    expect(startEvent(gardener!.id)).not.toContain("tier");
  });
});

describe("a network error", () => {
  let online: boolean;
  const API_ERROR = "API Error: Can't reach the API server";
  beforeEach(() => {
    online = true;
    deps.agent.reachable = async () => online;
  });
  const carryOns = () => sessions.sent.filter((t) => t.includes("Carry on where you left off"));

  it("carries on once the API answers again, without a card", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    online = false;
    await runs.onHook(run.id, "Stop", { last_assistant_message: API_ERROR });
    expect(status(run.id)).toBe("idle");
    db.updateRun(run.id, { last_event_at: Date.now() - 120_000 });
    await runs.monitor();
    expect(carryOns()).toEqual([]);
    expect(db.openCards()).toEqual([]);
    online = true;
    await runs.monitor();
    expect(carryOns()).toHaveLength(1);
    expect(status(run.id)).toBe("working");
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(run.id).map((e) => e.type)).toEqual(expect.arrayContaining(["api.error", "carry.on"]));
  });

  it("brings the same error a second time to the inbox", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: API_ERROR });
    await runs.monitor();
    await runs.onHook(run.id, "Stop", { last_assistant_message: API_ERROR });
    expect(carryOns()).toHaveLength(1);
    expect(db.openCards()).toMatchObject([{ kind: "idle", question: `the session stopped again on: ${API_ERROR}` }]);
  });

  it("carries on again after a turn that ended well", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: API_ERROR });
    await runs.monitor();
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Wrote the endpoint, now the tests." });
    await runs.onHook(run.id, "UserPromptSubmit", { prompt: "go on" });
    await runs.onHook(run.id, "Stop", { last_assistant_message: API_ERROR });
    await runs.monitor();
    expect(carryOns()).toHaveLength(2);
    expect(db.openCards()).toEqual([]);
  });

  it("reads the error off a quiet screen when no turn ended", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    sessions.screen = `> run the tests\n  ⎿  ${API_ERROR}\n\n> `;
    db.updateRun(run.id, { last_event_at: Date.now() - 200_000 });
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(status(run.id)).toBe("idle");
    await runs.monitor();
    expect(carryOns()).toHaveLength(1);
  });

  const OVERLOADED = "API Error: 503 Bedrock is unable to process your request. This is a server-side issue, usually temporary — try again in a moment.";

  it("carries on from a provider's passing failure again and again with a wait that doubles, then asks the owner", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: OVERLOADED });
      await runs.monitor();
      expect(carryOns()).toHaveLength(1);
      for (let tries = 1; tries < CARRY_ON_MAX; tries++) {
        await runs.onHook(run.id, "Stop", { last_assistant_message: OVERLOADED });
        expect(db.openCards()).toEqual([]);
        vi.setSystemTime(Date.now() + carryOnDelay(tries) - 1_000);
        await runs.monitor();
        expect(carryOns()).toHaveLength(tries);
        vi.setSystemTime(Date.now() + 1_000);
        await runs.monitor();
        expect(carryOns()).toHaveLength(tries + 1);
      }
      expect(db.runEvents(run.id).find((e) => e.type === "api.error")!.summary).toContain("again; it carries on in 8 min");
      await runs.onHook(run.id, "Stop", { last_assistant_message: OVERLOADED });
      expect(db.openCards()).toMatchObject([{ kind: "idle", question: `the session stopped again on: ${OVERLOADED}` }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no card while the session still retries a refused request, and reads no prompt in the owner's text in its input box", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    const rule = "─".repeat(60);
    sessions.screen = `⏺ API Error: 503 Bedrock is unable to process your request.\n❯ The pair is already in the repo: the owner commented that the statutes are at\n  engine/tests/fixtures/estatutos. Fixed in 5146fd6 on main.\n  Check main for 5146fd6.\n✻ 503 Bedrock is unable to process your request. · Retrying in 25s · attempt 8/10\n${rule}\n❯\n${rule}\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n`;
    db.updateRun(run.id, { last_event_at: Date.now() - 200_000 });
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(status(run.id)).toBe("working");
    // The owner's text typed into the box, wrapped, is not a menu either.
    expect(screenChoices(`${rule}\n❯ The pair is already in the repo, at\n  engine/tests/fixtures. Fixed in 5146fd6.\n${rule}\n  ⏵⏵ bypass permissions on\n`)).toEqual([]);
    expect(screenChoices("  WARNING: Claude Code running in Bypass Permissions mode\n  ❯ No, exit\n    Yes, I accept\n  Enter to confirm · Esc to cancel\n")).toEqual([{ label: "No, exit" }, { label: "Yes, I accept" }]);
  });
});

describe("a usage limit", () => {
  const NOON = new Date(2026, 9, 10, 12, 0, 0, 0).getTime();
  const LIMIT = "You've hit your limit · resets 3pm (Europe/Madrid)";
  const RESET = "Your claude.ai usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete.";
  const LINE = "Claude's usage limit, resumes ~15:00";
  let pings: number;
  let online: boolean;
  beforeEach(() => {
    pings = 0;
    online = true;
    deps.notifiers = [{ kind: "fake", cardOpened: async () => void pings++ }];
    deps.agent.reachable = async () => online;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
  });
  const types = (id: string) => db.runEvents(id).map((e) => e.type);

  it("does not stop a subscription run for a command's Too Many Requests output", async () => {
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: "The test command printed 429 Too Many Requests. I will inspect it." });
      expect(types(run.id)).not.toContain("limit.hit");
      expect(db.getRun(run.id)?.stage ?? "").not.toContain("usage limit");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so on the run, opens no card, pings nobody, and lifts when the agent resumes the session", async () => {
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "PostToolUse", { tool_name: "Bash", tool_input: { command: "pnpm test" } });
      db.updateRun(run.id, { stage: "running the tests" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ status: "idle", stage: `stopped on the usage limit · ${LINE}` });
      expect(types(run.id)).toContain("limit.hit");
      expect(runs.limits()).toEqual([{ agent: "claude", account: null, what: "Claude's usage limit", resetsAt: new Date(2026, 9, 10, 15).getTime(), since: NOON, runs: 1 }]);
      for (const later of [2 * 60_000, 30 * 60_000, 2 * 3_600_000]) {
        vi.setSystemTime(NOON + later);
        await runs.monitor();
        expect(db.openCards()).toEqual([]);
        expect(status(run.id)).toBe("idle");
      }
      expect(pings).toBe(0);
      expect(types(run.id).filter((t) => t === "limit.hit")).toHaveLength(1);
      await runs.onHook(run.id, "UserPromptSubmit", { prompt: RESET });
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: "running the tests", last_event_at: NOON + 2 * 3_600_000 });
      expect(types(run.id)).toContain("limit.lifted");
      expect(runs.limits()).toEqual([]);
      expect(sessions.sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is read off a quiet screen when no turn ended, and off the screen again before an idle card", async () => {
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      sessions.screen = `⏺ Adding the endpoint next.\n\n  ${LIMIT}\n\n────\n❯ \n────\n`;
      db.updateRun(run.id, { last_event_at: NOON - 200_000 });
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ status: "idle", stage: `stopped on the usage limit · ${LINE}` });
      expect(db.openCards()).toEqual([]);
      expect(types(run.id)).toContain("limit.hit");
      // A turn that ended on nothing, with the limit shown only after: still no card.
      const other = await runs.start(OTHER, "dispatcher");
      await runs.onHook(other.id, "Stop", { last_assistant_message: "Looking at the tests next." });
      vi.setSystemTime(NOON + 90_000);
      await runs.monitor();
      expect(db.openCards()).toEqual([]);
      expect(status(other.id)).toBe("idle");
      expect(types(other.id)).toContain("limit.hit");
      expect(pings).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the session the reset time passed when the agent did not resume it, once the API answers", async () => {
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      vi.setSystemTime(new Date(2026, 9, 10, 15, 3).getTime());
      await runs.monitor();
      expect(sessions.sent).toEqual([]);
      vi.setSystemTime(new Date(2026, 9, 10, 15, 6).getTime());
      online = false;
      await runs.monitor();
      expect(sessions.sent).toEqual([]);
      expect(status(run.id)).toBe("idle");
      online = true;
      await runs.monitor();
      expect(sessions.sent).toEqual(["text:Your usage limit has reset. Carry on where you left off; do not repeat work that is already done."]);
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: null });
      expect(types(run.id)).toContain("limit.lifted");
      expect(db.openCards()).toEqual([]);
      expect(pings).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is over when the screen shows the session at work again", async () => {
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: "You've hit your limit" });
      expect(db.getRun(run.id)).toMatchObject({ status: "idle", stage: "stopped on the usage limit · Claude's usage limit, no reset time given" });
      sessions.screen = "✳ Sautéing… (4m 41s · ↓ 4.5k tokens)\n";
      vi.setSystemTime(NOON + 3_600_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ status: "working", stage: null });
      expect(types(run.id)).toContain("limit.lifted");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a pool of accounts", () => {
  const NOON = new Date(2026, 9, 10, 12, 0, 0, 0).getTime();
  const LIMIT = "You've hit your limit · resets 3pm (Europe/Madrid)";
  const types = (id: string) => db.runEvents(id).map((e) => e.type);
  const accounts = () => [
    { name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main" },
    { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" },
  ];
  beforeEach(() => {
    deps.accounts = accounts;
    runs = new RunManager(deps);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
  });

  it("runs an account on the owner's own ~/.claude without CLAUDE_CONFIG_DIR, which would start Claude Code fresh", async () => {
    deps.accounts = () => [{ name: "own", agent: "claude", configDir: join(homedir(), ".claude") }];
    runs = new RunManager(deps);
    const run = await runs.start(ISSUE, "dispatcher");
    expect(db.getRun(run.id)!.account).toBe("own");
    expect(launchScript(run.id)).not.toContain("CLAUDE_CONFIG_DIR=");
    expect(launchScript(run.id)).toContain("SHOGUN_ACCOUNT='own'");
    expect(ownClaudeDir("~/.claude/", "/home/sample")).toBe(true);
    expect(ownClaudeDir("/home/sample/.claude-work", "/home/sample")).toBe(false);
    vi.useRealTimers();
  });

  it("gives a new run the account the score picks, says why at its start, and its session that account's login folder", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    expect(db.getRun(run.id)!.account).toBe("main");
    expect(launchScript(run.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/main'");
    expect(db.runEvents(run.id).find((e) => e.type === "run.start")!.summary).toContain("· account main (ok, score 70: 5h 50%? now, ~70% in 2 h) over spare ok 70");
    db.setSetting("account:main:usage", JSON.stringify({ used: 0.8, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
    const other = await runs.start(OTHER, "dispatcher");
    expect(db.getRun(other.id)!.account).toBe("spare");
    expect(launchScript(other.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/spare'");
    // The first account, with a run on it and 80% of a window that resets in four hours, is full by then.
    expect(db.runEvents(other.id).find((e) => e.type === "run.start")!.summary).toContain("· account spare (ok, score 70: 5h 50%? now, ~70% in 2 h) over main full 110");
    vi.useRealTimers();
  });

  it("starts Claude on Bedrock with its profile and model, then stops picking it when recorded tokens spend its credit", async () => {
    const access = { name: "credits", agent: "claude", provider: "bedrock" as const, aws: { profile: "sample", region: "us-east-1" }, budget: { credit: 1, expires: "2030-12-31" } };
    deps.accounts = () => [access, ...accounts()];
    vi.spyOn(deps.agent, "ready").mockResolvedValue(null);
    runs = new RunManager(deps);
    const first = await runs.start(ISSUE, "dispatcher");
    expect(first.account).toBe("credits");
    expect(launchScript(first.id)).toContain("CLAUDE_CODE_USE_BEDROCK='1'");
    expect(launchScript(first.id)).toContain("AWS_PROFILE='sample'");
    expect(launchScript(first.id)).toContain("AWS_REGION='us-east-1'");
    expect(launchScript(first.id)).toContain("--model 'global.anthropic.claude-sonnet-5-5'");
    expect(db.runEvents(first.id).find((e) => e.type === "run.start")?.summary).toContain("spend: credit expires");
    db.recordUsage(first.id, { source: "transcript", model: "global.anthropic.claude-sonnet-5-5", input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    const second = await runs.start(OTHER, "dispatcher");
    expect(second.account).toBe("main");
    vi.useRealTimers();
  });

  it("charges each transcript to the account its session ran on when the run moves between a subscription and Bedrock", async () => {
    try {
      const access = { name: "credits", agent: "claude", provider: "bedrock" as const, aws: { profile: "sample", region: "us-east-1" }, budget: { credit: 100, expires: "2030-12-31" } };
      deps.accounts = () => [{ ...accounts()[0]!, pinned: true }, access];
      vi.spyOn(deps.agent, "ready").mockResolvedValue(null);
      const model = "global.anthropic.claude-sonnet-5-5";
      vi.spyOn(deps.agent, "usage").mockImplementation((p) => (typeof p.transcript_path === "string" ? { source: p.transcript_path, model, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } : null));
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      expect(run.account).toBe("main");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      // The subscription's session reads its transcript at the turn's end, then moves to the credit.
      await runs.onHook(run.id, "Stop", { transcript_path: "/sessions/first.jsonl", last_assistant_message: LIMIT }, undefined, false, "main");
      expect(db.getRun(run.id)!.account).toBe("credits");
      // Its session ends after the move: read again, and one transcript never read before, both stay the subscription's.
      await runs.onHook(run.id, "SessionEnd", { transcript_path: "/sessions/first.jsonl" }, undefined, false, "main");
      await runs.onHook(run.id, "SessionEnd", { transcript_path: "/sessions/side.jsonl" }, undefined, false, "main");
      // The Bedrock session's own transcript is the credit's; a name the run was never on is not taken.
      await runs.onHook(run.id, "Stop", { transcript_path: "/sessions/second.jsonl" }, undefined, false, "credits");
      await runs.onHook(run.id, "Stop", { transcript_path: "/sessions/forged.jsonl" }, undefined, false, "spare");
      expect(db.bedrockTokens("main").map((t) => t.input)).toEqual([1_000_000, 1_000_000]);
      expect(db.bedrockTokens("credits").map((t) => t.input)).toEqual([1_000_000, 1_000_000]);
      expect(db.bedrockTokens("spare")).toEqual([]);
      // The run's totals still count every transcript.
      expect(db.getRun(run.id)!.tokens_in).toBe(4_000_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps choosing Bedrock after a failed first turn recorded no tokens", async () => {
    try {
      const access = { name: "credits", agent: "claude", provider: "bedrock" as const, aws: { profile: "sample", region: "us-east-1" }, budget: { credit: 1, expires: "2030-12-31" } };
      deps.accounts = () => [access, ...accounts()];
      vi.spyOn(deps.agent, "ready").mockResolvedValue(null);
      runs = new RunManager(deps);
      const first = await runs.start(ISSUE, "dispatcher");
      db.recordUsage(first.id, { source: "transcript", model: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      const second = await runs.start(OTHER, "dispatcher");
      expect(second.account).toBe("credits");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps choosing Bedrock after a run on a model the price table does not know: charged at the highest rate", async () => {
    try {
      const access = { name: "credits", agent: "claude", provider: "bedrock" as const, aws: { profile: "sample", region: "us-east-1" }, budget: { credit: 100, expires: "2030-12-31" } };
      deps.accounts = () => [access, ...accounts()];
      vi.spyOn(deps.agent, "ready").mockResolvedValue(null);
      runs = new RunManager(deps);
      const first = await runs.start(ISSUE, "dispatcher");
      db.recordUsage(first.id, { source: "transcript", model: "anthropic.claude-future-9", input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
      const second = await runs.start(OTHER, "dispatcher");
      expect(second.account).toBe("credits");
      expect(db.runEvents(second.id).find((e) => e.type === "run.start")?.summary).toContain("$85.00 left (some at the highest rate)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks Bedrock with the model the launch uses, not another agent's agent.model", async () => {
    try {
      const claude = new ClaudeAgent();
      const ready = vi.spyOn(claude, "ready").mockResolvedValue(null);
      const access = { name: "credits", agent: "claude", provider: "bedrock" as const, aws: { profile: "sample", region: "us-east-1" }, budget: { credit: 100, expires: "2030-12-31" } };
      deps.agent = new CodexAgent();
      deps.agents = { claude };
      deps.accounts = () => [access];
      deps.settings = () => ({ permissions: "auto", model: "gpt-5.3-codex", off: off(), merge, lanes });
      deps.roles = () => [parseRole("builder.md", "---\nname: builder\nagent: claude\n---\nWork on #{{number}}: {{title}}", "built-in")];
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      expect(run.account).toBe("credits");
      const model = "global.anthropic.claude-sonnet-5-5";
      expect(ready).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ name: "credits" }), expect.objectContaining({ model }));
      expect(launchScript(run.id)).toContain(`--model '${model}'`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("projects the new run's own tier: a high run finds an account full where a medium one fits", async () => {
    try {
      db.setSetting("account:main:usage", JSON.stringify({ used: 0.6, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
      db.setSetting("account:spare:usage", JSON.stringify({ used: 0.62, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
      // Medium demand, 10 an hour for two hours: 60% becomes 80%, under the line.
      const medium = await runs.start(OTHER, "dispatcher");
      expect(medium.tier).toBe("medium");
      expect(db.getRun(medium.id)!.account).toBe("main");
      expect(db.runEvents(medium.id).find((e) => e.type === "run.start")!.summary).toContain("· account main (ok, score 80: 5h 60% now, ~80% in 2 h, resets 16:00) over spare ok 82");
      // High demand, 18 an hour: the same 62% is 98% in two hours, so a high run finds both full and is taken onto the least bad one.
      const high = await runs.start({ ...ISSUE, labels: ["ready", "tier:high"] }, "dispatcher");
      expect(high.tier).toBe("high");
      expect(db.getRun(high.id)!.account).toBe("spare");
      expect(db.runEvents(high.id).find((e) => e.type === "run.start")!.summary).toContain("· account spare (full, taken: no account is open, score 98: 5h 62% now, ~98% in 2 h, resets 16:00) over main full 110");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a run that must start while every account is full or busy stays in the pool, on the least bad one, and a run on its limit then waits", async () => {
    try {
      db.setSetting("account:main:usage", JSON.stringify({ used: 0.9, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
      db.setSetting("account:spare:usage", JSON.stringify({ used: 0.7, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
      const run = await runs.start(ISSUE, "owner");
      // Never the owner's own login: the full account projected lowest, said so.
      expect(db.getRun(run.id)!.account).toBe("spare");
      expect(launchScript(run.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/spare'");
      expect(db.runEvents(run.id).find((e) => e.type === "run.start")!.summary).toContain("· account spare (full, taken: no account is open, score 90: 5h 70% now, ~90% in 2 h, resets 16:00) over main full 100");
      // It hits the limit: the other account is full, not held, so the run waits for the reset rather than pile on.
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ account: "spare", status: "idle" });
      expect(types(run.id)).toContain("limit.hit");
      expect(types(run.id)).not.toContain("run.rehome");
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a run that hit its account's limit to the other account, in the same worktree, and marks the first exhausted until its reset", async () => {
    try {
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      const before = db.getRun(run.id)!;
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      const after = db.getRun(run.id)!;
      expect(after).toMatchObject({ account: "spare", status: "starting", workdir: before.workdir, branch: before.branch, session: before.session });
      expect(types(run.id)).toContain("run.rehome");
      expect(types(run.id)).not.toContain("limit.hit");
      expect(db.runEvents(run.id).find((e) => e.type === "run.rehome")!.summary).toBe("claude on main hit its limit (Claude's usage limit, resumes ~15:00): goes on as claude on account spare (ok, score 70: 5h 50%? now, ~70% in 2 h)");
      expect(launchScript(run.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/spare'");
      expect(readFileSync(join(deps.dataDir, "runs", run.id, "rehome.txt"), "utf8")).toContain("stopped on its account's usage limit");
      expect(runs.usageOf("main")).toMatchObject({ exhaustedAt: NOON, fiveHour: { used: 1, resetsAt: new Date(2026, 9, 10, 15).getTime() }, source: "limit" });
      expect(runs.limits()).toEqual([]);
      expect(db.openCards()).toEqual([]);
      // The second account hits it too: nowhere to go, the run waits as it does without a pool.
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ account: "spare", status: "idle" });
      expect(types(run.id)).toContain("limit.hit");
      expect(runs.limits()).toMatchObject([{ agent: "claude", account: "spare" }]);
      expect(runs.usageOf("spare").exhaustedAt).toBe(NOON);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a run waiting on its limit goes on once an account it may use is open again, from the monitor", async () => {
    try {
      db.setSetting("account:spare:usage", JSON.stringify({ used: 0.9, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)!.account).toBe("main");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      // The other account is full, not held: nowhere to go, the run waits.
      expect(db.getRun(run.id)).toMatchObject({ account: "main", status: "idle" });
      expect(types(run.id)).toContain("limit.hit");
      expect(runs.limits()).toMatchObject([{ agent: "claude", account: "main" }]);
      // Its window read with room again: the next look moves the run there, no reset waited for.
      db.setSetting("account:spare:usage", JSON.stringify({ used: 0.2, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON }));
      vi.setSystemTime(NOON + 60_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ account: "spare", status: "starting", workdir: run.workdir });
      expect(types(run.id)).toContain("run.rehome");
      expect(runs.limits()).toEqual([]);
      expect(launchScript(run.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/spare'");
      expect(db.openCards()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a run twice within an hour at most: the third hit opens one stuck card and the run waits where it is", async () => {
    try {
      deps.accounts = () => [...accounts(), { name: "third", agent: "claude", configDir: "/home/sample/.shogun/accounts/third" }];
      runs = new RunManager(deps);
      const open = { used: 0.1, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON };
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ account: "spare", status: "starting" });
      vi.setSystemTime(NOON + 10 * 60_000);
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ account: "third", status: "starting" });
      // The first account is open again (its limit lifted early): a third move within the hour would be a loop, so the run waits and asks instead.
      db.setSetting("account:main:usage", JSON.stringify(open));
      vi.setSystemTime(NOON + 20 * 60_000);
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ account: "third", status: "idle" });
      expect(types(run.id).filter((t) => t === "run.rehome")).toHaveLength(2);
      expect(types(run.id)).toContain("limit.hit");
      const [card] = db.openCards(run.id);
      expect(card).toMatchObject({ kind: "stuck", run_id: run.id, choices: [{ label: "wait for the reset" }, { label: "stop the run" }] });
      expect(card!.question).toContain("moved between accounts twice within an hour and hit the usage limit again, on account third");
      // Neither the monitor nor the limit seen again opens a second card or moves it.
      await runs.monitor();
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.openCards(run.id)).toHaveLength(1);
      expect(types(run.id).filter((t) => t === "run.rehome")).toHaveLength(2);
      // "wait for the reset": the card closes, the run waits as it does without a pool.
      await runs.answer(card!.id, { option: 0 });
      expect(db.openCards()).toEqual([]);
      expect(db.getRun(run.id)).toMatchObject({ account: "third", status: "idle" });
      // An hour after the first move, the window is clear: the monitor moves it to the open account.
      vi.setSystemTime(NOON + 61 * 60_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ account: "main", status: "starting" });
      expect(types(run.id).filter((t) => t === "run.rehome")).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the move the monitor makes once the hour has passed closes the stuck card the owner left open", async () => {
    try {
      deps.accounts = () => [...accounts(), { name: "third", agent: "claude", configDir: "/home/sample/.shogun/accounts/third" }];
      runs = new RunManager(deps);
      const open = { used: 0.1, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON };
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      vi.setSystemTime(NOON + 10 * 60_000);
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      db.setSetting("account:main:usage", JSON.stringify(open));
      vi.setSystemTime(NOON + 20 * 60_000);
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      const [card] = db.openCards(run.id);
      expect(card).toMatchObject({ kind: "stuck", run_id: run.id });
      // The owner never answered. An hour after the first move the monitor moves the run: the question is moot and the card closes with it.
      vi.setSystemTime(NOON + 61 * 60_000);
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ account: "main", status: "starting" });
      expect(db.openCards()).toEqual([]);
      expect(db.getCard(card!.id)).toMatchObject({ status: "dismissed", answer: "the run moved to another account" });
      // Moved too often again later: a fresh card opens, naming the account the run is on now.
      vi.setSystemTime(NOON + 62 * 60_000);
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      vi.setSystemTime(NOON + 63 * 60_000);
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      const again = db.openCards(run.id);
      expect(again).toHaveLength(1);
      expect(again[0]!.id).not.toBe(card!.id);
      expect(again[0]!.question).toContain(`on account ${db.getRun(run.id)!.account}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a run that moved too often on the owner's word", async () => {
    try {
      deps.accounts = () => [...accounts(), { name: "third", agent: "claude", configDir: "/home/sample/.shogun/accounts/third" }];
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      for (const minutes of [0, 5, 10]) {
        vi.setSystemTime(NOON + minutes * 60_000);
        await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      }
      const [card] = db.openCards(run.id);
      expect(card).toMatchObject({ kind: "stuck" });
      await runs.answer(card!.id, { option: 1 });
      expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "stopped by owner" });
      expect(db.openCards()).toEqual([]);
      expect(db.runEvents(run.id).find((e) => e.type === "answer")!.summary).toBe("stuck: stop the run");
    } finally {
      vi.useRealTimers();
    }
  });

  it("pins a role's runs to the account its file names while it has headroom", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\naccount: spare\n---\nWork on #{{number}}", "repository")];
    runs = new RunManager(deps);
    const run = await runs.start(ISSUE, "dispatcher");
    expect(db.getRun(run.id)!.account).toBe("spare");
    db.setSetting("account:spare:usage", JSON.stringify({ used: 1, resetsAt: NOON + 3_600_000, exhaustedAt: NOON, heardAt: NOON }));
    const other = await runs.start(OTHER, "dispatcher");
    expect(db.getRun(other.id)!.account).toBe("main");
    vi.useRealTimers();
  });

  it("measures the account's windows from the session's status line after each turn, and keeps one sample a minute", async () => {
    try {
      deps.statusCommand = "node /x/bin/shogun-status.mjs";
      let changes = 0;
      deps.changed = () => changes++;
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      // The session knows its account's name for the report, and its settings run the status line.
      expect(launchScript(run.id)).toContain("SHOGUN_ACCOUNT='main'");
      expect(JSON.parse(readFileSync(join(deps.dataDir, "runs", run.id, "settings.json"), "utf8")).statusLine).toEqual({ type: "command", command: "node /x/bin/shogun-status.mjs", padding: 0 });
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      changes = 0;
      const resets = Math.floor((NOON + 3 * 3_600_000) / 1000);
      await runs.onHook(run.id, "Status", { hook_event_name: "Status", account: "main", model: { display_name: "Opus" }, rate_limits: { five_hour: { used_percentage: 42, resets_at: resets }, seven_day: { used_percentage: 18, resets_at: resets + 86_400 } } });
      expect(runs.usageOf("main")).toEqual({ fiveHour: { used: 0.42, resetsAt: resets * 1000 }, sevenDay: { used: 0.18, resetsAt: (resets + 86_400) * 1000 }, has5h: true, exhaustedAt: null, heardAt: NOON, source: "statusline" });
      expect(db.usageSamples("main", 0)).toEqual([{ account: "main", at: NOON, fiveHour: 0.42, sevenDay: 0.18 }]);
      expect(changes).toBe(1);
      // The same percent again: no reload of the board; a new one, yes.
      await runs.onHook(run.id, "Status", { rate_limits: { five_hour: { used_percentage: 42.3, resets_at: resets }, seven_day: { used_percentage: 18, resets_at: resets + 86_400 } } });
      expect(changes).toBe(1);
      await runs.onHook(run.id, "Status", { rate_limits: { five_hour: { used_percentage: 45, resets_at: resets }, seven_day: { used_percentage: 18, resets_at: resets + 86_400 } } });
      expect(changes).toBe(2);
      expect(db.usageSamples("main", 0)).toHaveLength(1); // the same minute
      // A report tagged with another account than the run's (a session that stayed up after the run moved) is dropped.
      await runs.onHook(run.id, "Status", { account: "spare", rate_limits: { five_hour: { used_percentage: 99, resets_at: resets } } });
      expect(runs.usageOf("main").fiveHour.used).toBe(0.45);
      expect(runs.usageOf("spare")).toMatchObject({ heardAt: null });
      // The five-hour window read full: the account is exhausted as a limit hit leaves it, and the next run takes the other.
      await runs.onHook(run.id, "Status", { account: "main", rate_limits: { five_hour: { used_percentage: 100, resets_at: resets }, seven_day: { used_percentage: 19, resets_at: resets + 86_400 } } });
      expect(runs.usageOf("main")).toMatchObject({ exhaustedAt: NOON, fiveHour: { used: 1 } });
      const other = await runs.start(OTHER, "dispatcher");
      expect(db.getRun(other.id)!.account).toBe("spare");
      // Nothing readable: nothing changes.
      await runs.onHook(run.id, "Status", { model: { display_name: "Opus" } });
      expect(runs.usageOf("main").heardAt).toBe(NOON);
    } finally {
      delete deps.statusCommand;
      deps.changed = () => {};
      vi.useRealTimers();
    }
  });

  it("tells the daemon after each turn, so an account whose agent can be asked (Codex) is read at once", async () => {
    try {
      const turns: Array<string | null> = [];
      deps.afterTurn = (run) => turns.push(run.account);
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: "Looking at the tests first." });
      expect(turns).toEqual(["main"]);
    } finally {
      delete deps.afterTurn;
      vi.useRealTimers();
    }
  });

  it("drops a status line's report from a run on the owner's own login, which the pool does not list", async () => {
    try {
      deps.accounts = () => [];
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      expect(launchScript(run.id)).not.toContain("SHOGUN_ACCOUNT");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      expect(runs.windowsReported(db.getRun(run.id)!, { fiveHour: { used: 0.5, resetsAt: null }, sevenDay: null, has5h: true }, null, NOON)).toBe(false);
      expect(db.setting("account:own:usage")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a card whose issue moved on", () => {
  const says = (id: string, message: string) => runs.onHook(id, "Stop", { last_assistant_message: message });
  const planCard = async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "The plan adds GET /version next to /health.\n\nPLAN READY");
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "plan", status: "open" });
    return { run, card: card! };
  };
  const closed = (id: number) => db.getCard(id)!;

  it("closes a plan card once its issue is queued, on the tracker or by a builder starting on it", async () => {
    const { run, card } = await planCard();
    await runs.monitor();
    expect(closed(card.id).status).toBe("open");
    tracker.ready = async () => [ISSUE, OTHER];
    await runs.monitor();
    expect(closed(card.id)).toMatchObject({ status: "dismissed", answer: "the issue was queued" });
    expect(db.runEvents(run.id).map((e) => [e.type, e.summary])).toContainEqual(["card.closed", "plan: the issue was queued"]);

    const second = await planCard();
    await runs.start(OTHER, "dispatcher");
    expect(closed(second.card.id)).toMatchObject({ status: "dismissed", answer: "the issue was queued" });
    // Being built already when the daemon looks: the same, said so.
    tracker.ready = async () => [ISSUE];
    const third = db.openCard({ project: "acme/widgets", run_id: second.run.id, kind: "plan", question: "#8 Add a version endpoint: the plan is written, build it?" });
    await runs.monitor();
    expect(closed(third.id)).toMatchObject({ status: "dismissed", answer: "the issue is being built" });
  });

  it("stops a live run with no card once the tracker reports its issue closed, saying why", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await says(run.id, "The spike is finished: there are no commits and no pull request.");
    expect(status(run.id)).toBe("idle");
    expect(db.openCards()).toEqual([]);
    tracker.open = async () => [];
    await runs.monitor();
    expect(status(run.id)).toBe("idle");
    tracker.issue = async () => ({ ...ISSUE, closed: true });
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "stopped by shogun" });
    expect(db.runEvents(run.id).filter((e) => e.type === "issue.closed").map((e) => e.summary)).toEqual(["#7 is closed in the tracker: the run stops"]);
    expect(tracker.log).toContain("release 7");
  });

  it("closes any card once its issue is closed, confirmed by the tracker, and stops a run held on it", async () => {
    const { card } = await planCard();
    const run = await runs.start(ISSUE, "dispatcher");
    await says(run.id, "BLOCKED: the issue does not say which port");
    const blocked = db.openCards().find((c) => c.kind === "blocked")!;
    // Missing from the open issues alone is not closed: the tracker's list has a limit.
    tracker.open = async () => [];
    await runs.monitor();
    expect(db.openCards().map((c) => c.status)).toEqual(["open", "open"]);
    tracker.issue = async (id) => ({ ...(id === "8" ? OTHER : ISSUE), closed: true });
    await runs.monitor();
    expect(closed(card.id)).toMatchObject({ status: "dismissed", answer: "#8 is closed" });
    expect(closed(blocked.id)).toMatchObject({ status: "dismissed", answer: "#7 is closed" });
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "stopped by shogun" });
    expect(tracker.log).toContain("release 7");
    expect(db.openCards()).toEqual([]);
  });

  it("says once that a pull request is left open on a closed issue with no run and no card, and never closes it", async () => {
    const stuck = () => db.openCards().filter((c) => c.kind === "stuck");
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { pr: 41 });
    tracker.mergeable = false;
    await says(run.id, "BLOCKED: the pull request is superseded and I cannot close it");
    await runs.monitor();
    // Covered by its run's card: nothing to say.
    expect(stuck()).toEqual([]);
    // The issue is closed: the card goes and the run stops, and the pull request would stay open in silence.
    tracker.open = async () => [];
    tracker.issue = async () => ({ ...ISSUE, closed: true });
    await runs.monitor();
    await runs.monitor();
    const [card, ...more] = stuck();
    expect(more).toEqual([]);
    expect(card).toMatchObject({ run_id: null, issue: null, choices: [] });
    expect(card!.question).toBe("Pull request #41 is open on a closed issue\nNo run and no card covers it, so nothing here will merge, fix or close it. Close it on the code host, or open its issue again to have it picked up.");
    expect(card!.detail).toBe("pull request #41 (#7 Add a health endpoint, closed): conflicts with its base\nhttps://github.com/acme/widgets/pull/41");
    expect(db.events(100).filter((e) => e.type === "card" && e.summary.startsWith("stuck: Pull request #41"))).toHaveLength(1);
    expect(tracker.log.filter((l) => l.startsWith("merge ") || l.includes("close"))).toEqual([]);
    // Dismissed, it is not said again for the same pull request.
    runs.dismiss(card!.id);
    await runs.monitor();
    expect(stuck()).toEqual([]);
  });

  it("closes the card on pull requests left open once none is left", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { pr: 41 });
    tracker.mergeable = false;
    await says(run.id, "BLOCKED: the pull request is superseded and I cannot close it");
    tracker.open = async () => [];
    tracker.issue = async () => ({ ...ISSUE, closed: true });
    await runs.monitor();
    await runs.monitor();
    const card = db.openCards().find((c) => c.kind === "stuck")!;
    tracker.state = "closed";
    await runs.monitor();
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", answer: "no pull request is left unwatched" });
    expect(db.setting("acme/widgets:prs.card")).toBeNull();
  });

  it("closes a blocked card once its pull request merged, and the run is over with it", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    db.updateRun(run.id, { pr: 41 });
    // A conflicting pull request: the builder's blocked is the owner's (a mergeable one would be read by shogun-flow itself).
    tracker.mergeable = false;
    await says(run.id, "BLOCKED: the issue does not say which port");
    const [card] = db.openCards();
    await runs.monitor();
    expect(closed(card!.id).status).toBe("open");
    tracker.mergedPrs.add(41);
    await runs.monitor();
    expect(closed(card!.id)).toMatchObject({ status: "dismissed", answer: "pull request #41 merged" });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.getRun(run.id)!.merged_at).not.toBeNull();
    expect(db.runEvents(run.id).map((e) => e.type)).toEqual(expect.arrayContaining(["card.closed", "pr.merged"]));
    // Merged: the issue is done, not released.
    expect(tracker.log.filter((l) => l.startsWith("merged") || l.startsWith("release"))).toEqual(["merged 7 41"]);
    expect(db.openCards()).toEqual([]);
    expect(db.liveRuns()).toEqual([]);
  });

  it("closes a failed card once its pull request was closed", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { status: "failed", outcome: "the session died", pr: 41, ended_at: Date.now() });
    const card = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "failed", question: "the session died", choices: [{ label: "retry" }, { label: "leave it" }] });
    await runs.monitor();
    expect(closed(card.id).status).toBe("open");
    tracker.state = "closed";
    await runs.monitor();
    expect(closed(card.id)).toMatchObject({ status: "dismissed", answer: "pull request #41 closed without merging" });
    expect(db.getRun(run.id)).toMatchObject({ status: "failed" });
    expect(db.getRun(run.id)!.pr_closed_at).not.toBeNull();
  });

  it("holds every card while the tracker does not answer", async () => {
    const { card } = await planCard();
    tracker.open = async () => {
      throw new Error("gh: connection refused");
    };
    tracker.ready = async () => [ISSUE, OTHER];
    await runs.monitor();
    expect(closed(card.id).status).toBe("open");
  });
});


describe("a start", () => {
  it("holds a place while its workspace is prepared", async () => {
    let done!: () => void;
    const prepared = new Promise<void>((r) => (done = r));
    workspace.prepare = async () => (await prepared, tmpdir());
    const starting = runs.start(ISSUE, "dispatcher");
    expect(runs.startsInProgress()).toBe(1);
    done();
    await starting;
    expect(runs.startsInProgress()).toBe(0);
  });

  it("gives its place back when the workspace fails", async () => {
    workspace.prepare = async () => {
      throw new Error("git worktree add: no space left");
    };
    await expect(runs.start(ISSUE, "dispatcher")).rejects.toThrow("no space left");
    expect(runs.startsInProgress()).toBe(0);
  });

  it("never lets an ended run's cleanup remove the worktree a new run on the issue is starting in", async () => {
    const ended = await runs.start(ISSUE, "dispatcher");
    let done!: () => void;
    const prepared = new Promise<void>((r) => (done = r));
    const prepare = workspace.prepare;
    workspace.prepare = async (n, branch, readOnly) => (await prepared, prepare(n, branch, readOnly));
    const stopping = runs.stop(ended.id);
    const starting = runs.start(ISSUE, "dispatcher");
    done();
    const [, next] = await Promise.all([stopping, starting]);
    expect(next.workdir).toBe(ended.workdir);
    expect(workspace.log).not.toContain("release 7");
    expect(db.runEvents(ended.id).find((e) => e.type === "cleanup")!.summary).toBe("kept the worktree: a newer run on the issue works in it");
    expect(existsSync(next.workdir)).toBe(true);
  });

  it("fails a run whose worktree is missing and starts no agent", async () => {
    workspace.prepare = async () => join(workspace.root, "gone");
    await expect(runs.start(ISSUE, "dispatcher")).rejects.toThrow("its worktree is missing");
    const [run] = db.issueRuns("acme/widgets", "7");
    expect(run).toMatchObject({ status: "failed", outcome: "the session did not start: its worktree is missing" });
    expect(sessions.alive.size).toBe(0);
    expect(db.openCards()).toMatchObject([{ kind: "failed" }]);
  });

  it("makes a missing worktree again from its branch before a resume", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    rmSync(run.workdir, { recursive: true });
    sessions.alive.delete(run.session);
    await runs.monitor();
    expect(existsSync(run.workdir)).toBe(true);
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 1, workdir: run.workdir });
    expect(sessions.alive.has(run.session)).toBe(true);
    expect(db.runEvents(run.id).find((e) => e.type === "run.worktree")!.summary).toBe("made the worktree again from shogun/7-add-a-health-endpoint");
  });

  it("checks the submodules out before the launch, and starts the run when one cannot be", async () => {
    const order: string[] = [];
    const start = sessions.start;
    sessions.start = async (name) => (order.push("launch"), start(name));
    workspace.submodules = async (dir) => (order.push(`submodules ${dir === workspace.dirOf("7") ? "in the worktree" : dir}`), ["checked out vendor/plugin", "vendor/lib could not be checked out: repository 'https://example.com/acme/lib.git/' not found"]);
    const run = await runs.start(ISSUE, "dispatcher");
    expect(order).toEqual(["submodules in the worktree", "launch"]);
    expect(status(run.id)).toBe("starting");
    expect(sessions.alive.has(run.session)).toBe(true);
    const events = db.runEvents(run.id);
    expect(events.filter((e) => e.type === "run.worktree").map((e) => e.summary)).toEqual(["checked out vendor/plugin"]);
    expect(events.filter((e) => e.type === "run.warn").map((e) => e.summary)).toEqual(["vendor/lib could not be checked out: repository 'https://example.com/acme/lib.git/' not found"]);
    expect(db.openCards()).toEqual([]);

    // A worktree made again on a resume checks them out again.
    rmSync(run.workdir, { recursive: true });
    sessions.alive.delete(run.session);
    workspace.submodules = async () => {
      throw new Error("git is gone");
    };
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 1 });
    expect(db.runEvents(run.id).find((e) => e.type === "run.warn")!.summary).toBe("the submodules could not be checked out: git is gone");
  });

  it("fails a resume whose worktree cannot be made again, and starts no agent", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    rmSync(run.workdir, { recursive: true });
    sessions.alive.delete(run.session);
    workspace.prepare = async () => {
      throw new Error("git worktree add: invalid reference");
    };
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "failed", outcome: "the session did not start again: its worktree is missing: git worktree add: invalid reference" });
    expect(sessions.alive.has(run.session)).toBe(false);
  });

  it("never answers a folder-trust prompt: a safety stop", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { started_at: Date.now() - 30_000 });
    sessions.screen = "Do you trust the files in this folder?\n\n/home/alex\n\n❯ 1. Yes, proceed\n  2. No, exit\n";
    await runs.monitor();
    expect(status(run.id)).toBe("failed");
    expect(db.getRun(run.id)!.outcome).toContain("safety stop");
    expect(sessions.sent).toEqual([]);
    expect(sessions.alive.has(run.session)).toBe(false);
    expect(db.openCards()).toMatchObject([{ kind: "failed", question: expect.stringContaining("safety stop") }]);
  });

  it("reads a diff about the trust dialog over a permission prompt as a permission, never a safety stop", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PreToolUse", { tool_name: "Edit", tool_input: { file_path: "src/core/outcome.ts" } });
    sessions.screen = [
      "⏺ Update(src/core/outcome.ts)",
      "  ⎿  Updated src/core/outcome.ts with 2 additions",
      "       248  /**",
      "       249 +  * Claude Code shows a blocking \"Do you trust this folder?\" dialog on first run,",
      "       250 +  * with Yes, proceed and No, exit under it.",
      "       251    */",
      "",
      "╭──────────────────────────────────────────────────────╮",
      "│ Edit file                                            │",
      "│   12 - // trust the files in this folder? never asked │",
      "│   12 + // Do you trust the files in this folder?      │",
      "│ Do you want to make this edit to outcome.ts?         │",
      "│ ❯ 1. Yes                                             │",
      "│   2. Yes, allow all edits during this session        │",
      "│   3. No, and tell Claude what to do differently (esc)│",
      "╰──────────────────────────────────────────────────────╯",
      "",
    ].join("\n");
    await runs.onHook(run.id, "Notification", { message: "Claude needs your permission to use Edit" });
    expect(status(run.id)).toBe("waiting");
    expect(db.openCards()).toMatchObject([{ kind: "permission" }]);
    // The same words in a diff above a trust dialog's own choices never stand in for its question.
    expect(trustPrompt("+ Do you trust this folder?\n 12 + i trust this folder\n\nPick one\n❯ 1. Yes, proceed\n  2. No, exit\n")).toBe(false);
    expect(trustPrompt("Do you trust the contents of this directory?\n\n› 1. Yes, continue\n  2. No, quit\n")).toBe(true);
  });

  it("dismisses the cards of runs on the issue that ended before a newer run's card, never another issue's", async () => {
    const first = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(first.id, "Stop", { last_assistant_message: "BLOCKED: the checks went red again; fix it in this PR or carry on" });
    const [old] = db.openCards();
    expect(old).toMatchObject({ kind: "blocked", run_id: first.id });
    db.updateRun(first.id, { status: "done", ended_at: Date.now() - 60_000 });
    // A card of another issue's ended run stays.
    const other = await runs.start(OTHER, "dispatcher");
    await runs.onHook(other.id, "Stop", { last_assistant_message: "BLOCKED: needs the owner's call" });
    db.updateRun(other.id, { status: "done", ended_at: Date.now() - 60_000 });
    const second = await runs.start(ISSUE, "dispatcher");
    // A screen card is the session's start, no news about the work.
    db.updateRun(second.id, { started_at: Date.now() - 30_000 });
    sessions.screen = "Pick one\n❯ 1. Yes\n  2. No\n";
    await runs.monitor();
    expect(db.getCard(old!.id)!.status).toBe("open");
    await runs.onHook(second.id, "Stop", { last_assistant_message: "BLOCKED: the migration needs the owner's database" });
    expect(db.getCard(old!.id)).toMatchObject({ status: "dismissed", answer: `superseded by the builder's run ${second.id}` });
    expect(db.runEvents(first.id).find((e) => e.type === "card.superseded")!.summary).toContain(`the builder's run ${second.id} carries #7 on`);
    expect(db.openCards().filter((c) => c.kind === "blocked").map((c) => c.run_id).sort()).toEqual([other.id, second.id].sort());
  });

  it("leaves the card of a run that was still at work when the newer one started", async () => {
    const first = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(first.id, "Stop", { last_assistant_message: "BLOCKED: the checks went red again" });
    const [old] = db.openCards();
    db.updateRun(first.id, { status: "done", ended_at: Date.now() });
    const second = await runs.start(ISSUE, "dispatcher");
    db.updateRun(second.id, { started_at: Date.now() - 60_000 });
    await runs.onHook(second.id, "Stop", { last_assistant_message: "BLOCKED: the migration needs the owner's database" });
    expect(db.getCard(old!.id)!.status).toBe("open");
  });

  const BYPASS_SCREEN = "  WARNING: Claude Code running in Bypass Permissions mode\n\n  In Bypass Permissions mode, Claude Code will not ask for your approval.\n\n  ❯ 1. No, exit\n    2. Yes, I accept\n";

  it("starts a session with prompts off past the agent's bypass warning, on whatever account: the yes is in its own settings", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const settings = JSON.parse(readFileSync(join(deps.dataDir, "runs", run.id, "settings.json"), "utf8"));
    expect(settings.skipDangerousModePermissionPrompt).toBe(true);
    deps.settings = () => ({ permissions: "ask", model: null, off: off(), merge, review: { rounds: reviewRounds }, lanes });
    const asking = await runs.start(OTHER, "dispatcher");
    expect(JSON.parse(readFileSync(join(deps.dataDir, "runs", asking.id, "settings.json"), "utf8")).skipDangerousModePermissionPrompt).toBeUndefined();
  });

  it("goes past the bypass warning on screen with prompts off, with an event and no card", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { started_at: Date.now() - 30_000 });
    sessions.screen = BYPASS_SCREEN;
    await runs.monitor();
    expect(sessions.sent).toEqual(["keys:Down,Enter"]);
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(run.id).find((e) => e.type === "screen.consent")!.summary).toBe("went past the agent's prompts-off warning: Yes, I accept");
    expect(status(run.id)).toBe("starting");
  });

  it("leaves the bypass warning to the owner with prompts on, and any other prompt too", async () => {
    deps.settings = () => ({ permissions: "ask", model: null, off: off(), merge, review: { rounds: reviewRounds }, lanes });
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { started_at: Date.now() - 30_000 });
    sessions.screen = BYPASS_SCREEN;
    await runs.monitor();
    expect(sessions.sent).toEqual([]);
    expect(db.openCards()).toMatchObject([{ kind: "screen" }]);
    expect(new ClaudeAgent().consent("Allow this command?\n❯ 1. Yes, I accept\n  2. No\n")).toBeNull();
  });
});

describe("a review", () => {
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");
  const settings = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "settings.json"), "utf8");
  /** A builder run that ends ready on pull request 41; returns it and the run that took over. */
  const built = async (builder?: string) => {
    const id = builder ?? (await runs.start(ISSUE, "dispatcher")).id;
    await runs.onHook(id, "Stop", { last_assistant_message: "READY PR 41" });
    return { builder: db.getRun(id)!, next: db.liveRuns()[0] };
  };
  const says = (id: string, message: string) => runs.onHook(id, "Stop", { last_assistant_message: message });

  beforeEach(() => {
    review = true;
  });

  it("starts when a builder run ends ready, on the same pull request and without tools that change files", async () => {
    const { builder, next: reviewer } = await built();
    expect(builder).toMatchObject({ status: "done", outcome: "review", pr: 41 });
    expect(reviewer).toMatchObject({ role: "reviewer", status: "starting", issue: "7", pr: 41, branch: builder.branch });
    expect(prompt(reviewer!.id)).toBe("Review pull request #41 for #7 on shogun/7-add-a-health-endpoint");
    expect(workspace.log).toEqual(["prepare 7 review shogun/7-add-a-health-endpoint", "release 7"]);
    expect(JSON.parse(settings(reviewer!.id)).permissions.deny).toEqual(expect.arrayContaining(["Edit", "Write"]));
    expect(launchScript(reviewer!.id)).toContain("SHOGUN_READ_ONLY='1'");
    expect(launchScript(reviewer!.id)).toContain("--disallowedTools='Edit,Write,");
    expect(JSON.parse(settings(builder.id)).permissions.deny).not.toContain("Edit");
    expect(launchScript(builder.id)).not.toContain("SHOGUN_READ_ONLY");
    // Nothing is handed over yet, and the issue was claimed once.
    expect(tracker.log).toEqual(["claim 7"]);
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(builder.id).map((e) => e.type)).toContain("review.start");
  });

  it("passes a pull request by without a session when an after-build role's paths match none of its files", async () => {
    extraRoles.push(parseRole("ux-reviewer.md", "---\nname: ux-reviewer\non: after-build\npaths: \"**/*.tsx, **/*.css\"\n---\nRead #{{pr}}", "built-in"));
    tracker.files = ["src/health.ts", "README.md"];
    const { builder, next } = await built();
    expect(db.liveRuns().map((r) => r.role)).toEqual(["reviewer"]);
    expect(next).toMatchObject({ role: "reviewer", pr: 41 });
    expect(db.runEvents(builder.id).find((e) => e.type === "review.pass")!.summary).toBe("ux-reviewer reads only **/*.tsx, **/*.css: no file of pull request #41 matches, REVIEW OK without a session");
    // A diff that touches the interface gets it beside the reviewer.
    tracker.files = ["src/health.ts", "src/web/App.tsx"];
    const again = await runs.start(OTHER, "dispatcher");
    await runs.onHook(again.id, "Stop", { last_assistant_message: "READY PR 42" });
    expect(db.liveRuns().filter((r) => r.pr === 42).map((r) => r.role).sort()).toEqual(["reviewer", "ux-reviewer"]);
  });

  it("waits for green checks before it starts", async () => {
    tracker.checks = "pending";
    const { builder, next } = await built();
    expect(next).toMatchObject({ id: builder.id, status: "checking" });
    tracker.checks = "green";
    await runs.monitor();
    expect(db.liveRuns().map((r) => r.role)).toEqual(["reviewer"]);
  });

  it("that says REVIEW OK hands the pull request over, and the card says it was reviewed", async () => {
    const reviewer = (await built()).next!;
    await says(reviewer.id, "The change does what the issue asks.\n\nREVIEW OK");
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "report", run_id: reviewer.id });
    expect(card!.question).toContain("pull request #41 is ready, reviewed, nothing must change");
    expect(card!.detail).toContain("https://github.com/acme/widgets/pull/41");
    expect(workspace.log).toContain("release 7 review");
  });

  it.each(["The change does what the issue asks.\n\nREVIEW OK", "REVIEW CHANGES: the endpoint returns 500"])("that ends on a pull request merged meanwhile sends nothing back, hands nothing over and says the merge once (%s)", async (verdict) => {
    const { builder, next: reviewer } = await built();
    tracker.mergedPrs.add(41);
    tracker.mergedAt = Date.now();
    await says(reviewer!.id, verdict);
    expect(db.getRun(reviewer!.id)).toMatchObject({ status: "done", pr: 41, merged_at: tracker.mergedAt });
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "merged 7 41"]);
    expect(db.openCards(undefined, undefined, true)).toEqual([]);
    // The follow reads it merged too, and says nothing more.
    await runs.monitor();
    expect(tracker.log).toEqual(["claim 7", "merged 7 41"]);
    expect([builder, reviewer!].flatMap((r) => db.runEvents(r.id)).filter((e) => e.type === "pr.merged").map((e) => e.summary)).toEqual(["pull request #41 was merged before the run ended"]);
  });

  it("is lent the builder's installed dependencies, and its prompt and an event say where", async () => {
    const lent: string[] = [];
    workspace.lendDeps = async (issue, dir) => (lent.push(`${issue} ${dir}`), ["frontend", "."]);
    const { builder, next: reviewer } = await built();
    expect(lent).toEqual([`7 ${reviewer!.workdir}`]);
    expect(db.runEvents(reviewer!.id).find((e) => e.type === "workspace.deps")!.summary).toBe("linked node_modules from the builder's worktree: frontend, the root");
    expect(prompt(reviewer!.id)).toBe(`Review pull request #41 for #7 on shogun/7-add-a-health-endpoint\n\n${depsLine(["frontend", "."])}\n`);
    expect(prompt(reviewer!.id)).toContain("node_modules in frontend, the root");
    // The builder writes and installs on its own: nothing is lent to it.
    expect(lent.some((l) => l.endsWith(builder.workdir))).toBe(false);
    expect(db.runEvents(builder.id).some((e) => e.type === "workspace.deps")).toBe(false);
  });

  it("says nothing of dependencies when none were lent", async () => {
    workspace.lendDeps = async () => [];
    const reviewer = (await built()).next!;
    expect(db.runEvents(reviewer.id).some((e) => e.type === "workspace.deps")).toBe(false);
    expect(prompt(reviewer.id)).toBe("Review pull request #41 for #7 on shogun/7-add-a-health-endpoint");
  });

  it("releases the builder's checkout it kept for the lent dependencies once the review is over", async () => {
    workspace.lendDeps = async () => ["frontend"];
    let lending = true;
    workspace.release = async (n, readOnly = false) => {
      workspace.log.push(`release ${n}${readOnly ? " review" : ""}`);
      return readOnly ? "removed" : lending ? `kept .shogun/worktrees/issue-${n}: ${DEPS_LENT}` : `removed .shogun/worktrees/issue-${n}`;
    };
    const { builder, next: reviewer } = await built();
    const cleanup = () => db.runEvents(builder.id).find((e) => e.type === "cleanup")?.summary;
    await vi.waitFor(() => expect(cleanup()).toBe(`kept .shogun/worktrees/issue-7: ${DEPS_LENT}`));
    lending = false;
    await says(reviewer!.id, "The change does what the issue asks.\n\nREVIEW OK");
    await vi.waitFor(() => expect(cleanup()).toBe("removed .shogun/worktrees/issue-7: no read-only checkout uses its node_modules any more"));
    expect(workspace.log).toEqual(["prepare 7 review shogun/7-add-a-health-endpoint", "release 7", "release 7 review", "release 7"]);
  });

  it("leaves the builder's checkout alone at a review's end when it was not kept for lent dependencies", async () => {
    const reviewer = (await built()).next!;
    await says(reviewer.id, "The change does what the issue asks.\n\nREVIEW OK");
    await vi.waitFor(() => expect(db.runEvents(reviewer.id).some((e) => e.type === "cleanup")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(workspace.log).toEqual(["prepare 7 review shogun/7-add-a-health-endpoint", "release 7", "release 7 review"]);
  });

  it("that ends a turn without a verdict waits on its background shell, is nudged once, then hands over as no verdict, never as reviewed", async () => {
    const reviewer = (await built()).next!;
    // The suite it started runs behind the turn: the run waits on it, as Claude Code wakes the session when it ends.
    sessions.screen = "❯ \n  1 shell still running\n";
    await says(reviewer.id, "The full suite is still running. I'll wait for its summary before posting.");
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "working", stage: "waiting on its background job · 1 shell" });
    expect(sessions.sent).toEqual([]);
    expect(tracker.log).toEqual(["claim 7"]);
    // Nothing runs behind it and still no verdict: told once to finish.
    sessions.screen = "────\n❯ \n────\n";
    await says(reviewer.id, "Looked at the diff and the suite's output.");
    expect(sessions.sent).toEqual(["text:Your turn ended without a verdict. Finish the review: if you started a command in the background, read its output file first. Then end with REVIEW OK or REVIEW CHANGES: <one sentence>."]);
    expect(status(reviewer.id)).toBe("working");
    expect(db.runEvents(reviewer.id).filter((e) => e.type === "nudge").map((e) => e.summary)).toEqual(["the turn ended without a verdict"]);
    expect(tracker.log).toEqual(["claim 7"]);
    // Still none: handed over as it is, and the card says so.
    await says(reviewer.id, "Nothing more to add.");
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(sessions.sent).toHaveLength(1);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(db.openCards()[0]!.question).toContain("pull request #41 is ready, no verdict from reviewer");
    expect(db.openCards()[0]!.question).not.toContain("reviewed");
  });

  it("that gives its verdict once nudged is a review like any other", async () => {
    const reviewer = (await built()).next!;
    sessions.screen = "────\n❯ \n────\n";
    await says(reviewer.id, "The suite passed.");
    expect(sessions.sent).toHaveLength(1);
    await says(reviewer.id, "The change does what the issue asks.\n\nREVIEW OK");
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.openCards()[0]!.question).toContain("pull request #41 is ready, reviewed, nothing must change");
  });

  it("that says REVIEW CHANGES starts one more builder run, and the next review hands over whatever it says", async () => {
    const first = await built();
    await says(first.next!.id, "The endpoint has no test.\n\nREVIEW CHANGES: add a test for GET /health");
    expect(db.getRun(first.next!.id)).toMatchObject({ status: "done", outcome: "changes" });
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", pr: 41, branch: first.builder.branch });
    expect(prompt(builder!.id)).toContain("Work on #7: Add a health endpoint");
    expect(prompt(builder!.id)).toContain("asks for changes: add a test for GET /health");
    expect(prompt(builder!.id)).toContain("The endpoint has no test.");
    expect(tracker.log).toEqual(["claim 7"]);
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(first.next!.id).find((e) => e.type === "review.changes")!.summary).toContain("round 1 of 1");

    const second = await built(builder!.id);
    expect(second.next).toMatchObject({ role: "reviewer", pr: 41 });
    await says(second.next!.id, "The test is there but asserts nothing.\n\nREVIEW CHANGES: make the test assert the body");
    expect(db.getRun(second.next!.id)).toMatchObject({ status: "done", outcome: "ready" });
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    const [card] = db.openCards();
    expect(card!.question).toContain("pull request #41 is ready, the reviewer asks for changes: make the test assert the body; review rounds used up (1 of 1)");
    expect(card!.detail).toContain("The test is there but asserts nothing.");
    expect(db.prRuns("acme/widgets", 41).map((r) => [r.role, r.outcome])).toEqual([["builder", "review"], ["reviewer", "changes"], ["builder", "review"], ["reviewer", "ready"]]);

    // Sent back from the report card, the builder is given the last round's findings, as the first round's builder was.
    await runs.answer(card!.id, { option: 0 });
    const [third] = db.liveRuns();
    expect(third).toMatchObject({ role: "builder", pr: 41 });
    expect(prompt(third!.id)).toContain("The reviewer role read pull request #41 and asks for changes: make the test assert the body");
    expect(prompt(third!.id)).toContain("The test is there but asserts nothing.");
    expect(prompt(third!.id)).not.toContain("add a test for GET /health");
    expect(prompt(third!.id)).toContain("Fix what the review asks");
  });

  it("verifies a builder's existing pull request after DONE instead of releasing the issue", async () => {
    const first = await built();
    await says(first.next!.id, "REVIEW CHANGES: add a test");
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", pr: 41 });

    await says(builder!.id, "DONE: fixed the review's points");

    expect(db.getRun(builder!.id)).toMatchObject({ status: "done", outcome: "review", pr: 41 });
    expect(db.liveRuns()).toMatchObject([{ role: "reviewer", pr: 41 }]);
    expect(tracker.log).toEqual(["claim 7"]);
    expect(db.openCards()).toEqual([]);
  });

  it("hands the first request for changes to the owner when review.rounds is 0", async () => {
    reviewRounds = 0;
    const first = await built();
    await says(first.next!.id, "REVIEW CHANGES: add a test");
    expect(db.liveRuns()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("review rounds used up (0 of 0)");
    expect(db.runEvents(first.next!.id).some((e) => e.type === "review.changes")).toBe(false);
  });

  it("does not say review rounds are used up when no builder can start", async () => {
    const first = await built();
    const roles = deps.roles;
    deps.roles = () => roles().filter((role) => role.name !== "builder");
    await says(first.next!.id, "REVIEW CHANGES: add a test");
    expect(db.liveRuns()).toEqual([]);
    expect(db.runEvents(first.next!.id).find((e) => e.type === "review.warn")!.summary).toContain("no role builds");
    expect(db.openCards()[0]!.question).toContain("the reviewer asks for changes: add a test");
    expect(db.openCards()[0]!.question).not.toContain("review rounds used up");
  });

  it("sends three rounds back, carrying every earlier finding, then hands over", async () => {
    reviewRounds = 3;
    let { next } = await built();
    for (let n = 1; n <= 3; n++) {
      await says(next!.id, `Finding ${n}.\n\nREVIEW CHANGES: fix finding ${n}`);
      expect(db.runEvents(next!.id).find((e) => e.type === "review.changes")!.summary).toContain(`round ${n} of 3`);
      const builder = db.liveRuns()[0]!;
      for (let previous = 1; previous <= n; previous++) expect(prompt(builder.id)).toContain(`Finding ${previous}.`);
      ({ next } = await built(builder.id));
    }
    await says(next!.id, "Finding 4.\n\nREVIEW CHANGES: fix finding 4");
    expect(db.liveRuns()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("review rounds used up (3 of 3)");
  });

  it("hands over after a round of changes when the second review is happy", async () => {
    const first = await built();
    await says(first.next!.id, "REVIEW CHANGES: add a test");
    const second = await built(db.liveRuns()[0]!.id);
    await says(second.next!.id, "REVIEW OK");
    expect(db.openCards()[0]!.question).toContain("reviewed, nothing must change");
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
  });

  it("turned off hands the pull request over directly", async () => {
    review = false;
    const { builder, next } = await built();
    expect(next).toBeUndefined();
    expect(builder).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(db.openCards()[0]!.question).toContain("pull request #41 is ready, its checks are green");
  });

  it("that cannot start hands the pull request over unreviewed", async () => {
    workspace.prepare = async (_n, _b, readOnly = false) => {
      if (readOnly) throw new Error("git worktree add: no space left");
      return tmpdir();
    };
    const { builder } = await built();
    expect(builder).toMatchObject({ status: "done", outcome: "ready" });
    expect(db.openCards()[0]!.question).toContain("it was not reviewed");
    expect(db.runEvents(builder.id).find((e) => e.type === "review.skipped")!.summary).toContain("reviewer did not start: git worktree add: no space left");
  });

  it("counts the owner's touches on every run that led to the merged pull request", async () => {
    const first = await built();
    await runs.reply(first.next!.id, "look at the tests too");
    await says(first.next!.id, "REVIEW CHANGES: add a test");
    const second = await built(db.liveRuns()[0]!.id);
    await runs.reply(second.next!.id, "that will do");
    await says(second.next!.id, "REVIEW OK");
    tracker.state = "merged";
    await runs.monitor();
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 1, touches: 2 });
  });
});

describe("a planner", () => {
  const settings = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "settings.json"), "utf8");
  const says = (id: string, message: string) => runs.onHook(id, "Stop", { last_assistant_message: message });

  it("starts on an issue to plan, from the base branch and without tools that change files", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    expect(run).toMatchObject({ role: "planner", status: "starting", issue: "8", branch: "main", pr: null });
    expect(readFileSync(join(deps.dataDir, "runs", run.id, "prompt.txt"), "utf8")).toBe("Plan #8 from main");
    expect(workspace.log).toEqual(["prepare 8 review main"]);
    expect(JSON.parse(settings(run.id)).permissions.deny).toEqual(expect.arrayContaining(["Edit", "Write"]));
    expect(launchScript(run.id)).toContain("SHOGUN_READ_ONLY='1'");
    expect(tracker.log).toEqual(["claim 8"]);
    await expect(runs.plan(OTHER, "owner")).rejects.toThrow("already has a run");
  });

  it("that says PLAN READY ends on a card, and building it labels the issue ready", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "The plan adds GET /version next to /health.\n\nPLAN READY");
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "plan" });
    expect(db.liveRuns()).toEqual([]);
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "plan", choices: [{ label: "build it" }, { label: "not now" }] });
    expect(card!.question).toContain("#8 Add a version endpoint");
    expect(card!.detail).toContain("adds GET /version");
    expect(tracker.log).toEqual(["claim 8", "release 8"]);
    await runs.answer(card!.id, { option: 0 });
    expect(tracker.log).toEqual(["claim 8", "release 8", "markReady 8"]);
    expect(db.openCards()).toEqual([]);
    // Nothing is built until the dispatcher picks the ready issue up.
    expect(db.liveRuns()).toEqual([]);
  });

  it("goes on with its own recommendation once its question waited an hour, with an event; answered before, the owner's answer stands", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    const ask = { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "How much scope?", options: [{ label: "Selector only (Recommended)" }, { label: "End to end" }] }] } };
    await runs.onHook(run.id, "PreToolUse", ask);
    const [card] = db.openCards();
    await runs.monitor(card!.ts + RECOMMENDED_AFTER_MS - 1);
    expect(db.getCard(card!.id)!.status).toBe("open");
    await runs.monitor(card!.ts + RECOMMENDED_AFTER_MS);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "Selector only (Recommended)" });
    expect(sessions.sent).toEqual(["keys:Enter"]);
    expect(status(run.id)).toBe("working");
    expect(db.runEvents(run.id).find((e) => e.type === "ask.recommended")!.summary).toContain("took the planner's recommendation after 1 h");
    expect(db.runEvents(run.id).find((e) => e.type === "answer")!.actor).toBe("shogun");
  });

  it("keeps a long plan whole on its card, from its start", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    const plan = `## Plan\n\n**Add a version service:** a new services/version.ts.\n\n${"A step of the plan, in a sentence.\n\n".repeat(80)}PLAN READY`;
    await says(run.id, plan);
    const [card] = db.openCards();
    expect(card!.detail).toContain("## Plan\n\n**Add a version service:**");
    expect(card!.detail!.length).toBeGreaterThan(plan.length);
  });

  it("reads a plan Claude Code wrote in several blocks whole, on its card and on the run", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    const head = `## Plan\n\n**Add a version service:** a new services/version.ts.\n\n${"A step of the plan, in a sentence.\n\n".repeat(150)}`;
    const file = join(mkdtempSync(join(tmpdir(), "shogun-transcript-")), "session.jsonl");
    const block = (text: string) => JSON.stringify({ type: "assistant", message: { id: "msg_9", role: "assistant", content: [{ type: "text", text }] } });
    writeFileSync(file, `${block(head)}\n${block("PLAN READY")}\n`);
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "PLAN READY" });
    const [card] = db.openCards();
    expect(card!.detail).toContain("## Plan\n\n**Add a version service:**");
    expect(card!.detail).toContain("PLAN READY");
    expect(db.getRun(run.id)!.last_message).toBe(`${head}\n\nPLAN READY`);
  });

  it("reads an open plan card's plan again from the transcript at start", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "the last block of a long plan.\n\nPLAN READY");
    const file = join(mkdtempSync(join(tmpdir(), "shogun-transcript-")), "session.jsonl");
    const block = (text: string) => JSON.stringify({ type: "assistant", message: { id: "msg_9", role: "assistant", content: [{ type: "text", text }] } });
    writeFileSync(file, `${block("## Plan\n\n**Add a version service:** a new services/version.ts.")}\n${block("the last block of a long plan.\n\nPLAN READY")}\n`);
    writeFileSync(join(deps.dataDir, "runs", run.id, "transcript"), file);
    await new RunManager(deps).monitor();
    const [card] = db.openCards();
    expect(card!.detail).toContain("## Plan\n\n**Add a version service:**");
    expect(card!.detail).toContain("the last block of a long plan.");
    expect(db.runEvents(run.id).map((e) => e.type)).toContain("plan.reread");
  });

  it("writes an event for each tracker write, with who made it", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "PLAN READY");
    await runs.answer(db.openCards()[0]!.id, { option: 0 });
    const tracked = db.runEvents(run.id).filter((e) => e.type === "tracker").map((e) => [e.actor, e.summary]);
    expect(tracked).toEqual(expect.arrayContaining([
      ["shogun", "claimed #8: in progress"],
      ["shogun", "released #8: the plan is written"],
      ["owner", "marked #8 ready to build"],
    ]));
    expect(tracked).toHaveLength(3);
  });

  it("whose issue the tracker refuses to mark ready logs a warning instead of failing the answer", async () => {
    tracker.markReady = async () => { throw new Error("gh: label not found"); };
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "PLAN READY");
    await expect(runs.answer(db.openCards()[0]!.id, { option: 0 })).resolves.toBeUndefined();
    expect(db.openCards()).toEqual([]);
    const events = db.runEvents(run.id);
    expect(events.find((e) => e.type === "tracker.warn")).toMatchObject({ actor: "tracker", summary: "marking it ready failed: gh: label not found" });
    expect(events.some((e) => e.type === "tracker" && e.summary.includes("ready to build"))).toBe(false);
  });

  it("whose plan the owner leaves for later changes nothing on the issue", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "PLAN READY");
    const [card] = db.openCards();
    await runs.answer(card!.id, { option: 1 });
    expect(tracker.log).toEqual(["claim 8", "release 8"]);
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(run.id).map((e) => e.summary)).toContain("plan: not now");
  });

  it("that says PLAN BLOCKED opens a blocked card and passes the owner's reply on", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    await says(run.id, "PLAN BLOCKED: the issue does not say who may read the version");
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "blocked", question: "the issue does not say who may read the version" });
    expect(status(run.id)).toBe("idle");
    await runs.answer(card!.id, { text: "anyone" });
    expect(sessions.sent).toEqual(["text:anyone"]);
    expect(status(run.id)).toBe("working");
    expect(tracker.log).toEqual(["claim 8"]);
  });

  describe("on a tracker its session cannot reach", () => {
    /** What the tracker was asked: the description written, the plan's end, and the comments read. */
    let written: Array<[string, string]>;
    let ended: Array<[string, string]>;
    let endsAs: "ready" | "moved" | "none";
    let read: string[];
    beforeEach(() => {
      written = [];
      ended = [];
      endsAs = "none";
      read = [];
      Object.assign(tracker, {
        kind: "linear",
        describe: async (id: string, body: string) => void written.push([id, body]),
        comments: async (id: string) => {
          read.push(id);
          return "Ann, 2026-10-01:\nKeep it to one route.";
        },
        planEnded: async (id: string, as: string) => {
          ended.push([id, as]);
          return as === "planned" ? endsAs : endsAs === "none" ? "none" : "moved";
        },
      });
    });
    const PLAN = "Adds GET /version.\n\nPLAN DESCRIPTION\nAdd a version endpoint.\n\n## What to do\n\n1. Add the route.\n\n## Done when\n\n- it answers\nEND PLAN DESCRIPTION\n\nPLAN READY";

    it("hands the planner the issue's comments, and no other role", async () => {
      extraRoles = [parseRole("planner.md", "---\nname: planner\n---\nPlan {{number}}. {{reading}}", "built-in")];
      const run = await runs.plan(OTHER, "dispatcher");
      expect(readFileSync(join(deps.dataDir, "runs", run.id, "prompt.txt"), "utf8")).toContain("its comments follow, oldest first. You cannot reach Linear from here, so this is all of it.\n\n   Ann, 2026-10-01:\n   Keep it to one route.");
      expect(read).toEqual(["8"]);
      await runs.start(ISSUE, "dispatcher");
      expect(read).toEqual(["8"]);
    });

    it("writes the plan's description into the issue, and queues it to build at once when the planned state is the ready state", async () => {
      endsAs = "ready";
      const run = await runs.plan(OTHER, "dispatcher");
      await says(run.id, PLAN);
      expect(written).toEqual([["8", "Add a version endpoint.\n\n## What to do\n\n1. Add the route.\n\n## Done when\n\n- it answers"]]);
      expect(ended).toEqual([["8", "planned"]]);
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "plan" });
      expect(db.openCards()).toEqual([]);
      expect(tracker.log).toEqual(["claim 8"]);
      const events = db.runEvents(run.id);
      expect(events.find((e) => e.type === "plan.queued")!.summary).toBe("#8 queued to build: the plan is written");
      expect(events.filter((e) => e.type === "tracker").map((e) => e.summary)).toEqual(["moved #8: the plan is written", "wrote the plan into #8", "claimed #8: in progress"]);
    });

    it("asks to build a plan whose issue moved to a planned state that is not the ready one", async () => {
      endsAs = "moved";
      const run = await runs.plan(OTHER, "dispatcher");
      await says(run.id, PLAN);
      expect(written).toHaveLength(1);
      const [card] = db.openCards();
      expect(card).toMatchObject({ kind: "plan", choices: [{ label: "build it" }, { label: "not now" }] });
      // The tracker's own move took the issue off the queue: no release besides.
      expect(tracker.log).toEqual(["claim 8"]);
      await runs.answer(card!.id, { option: 0 });
      expect(tracker.log).toEqual(["claim 8", "markReady 8"]);
    });

    it("releases the issue and asks, as on GitHub, when the tracker moves nothing at a plan's end", async () => {
      const run = await runs.plan(OTHER, "dispatcher");
      await says(run.id, PLAN);
      expect(written).toHaveLength(1);
      expect(tracker.log).toEqual(["claim 8", "release 8"]);
      expect(db.openCards()[0]).toMatchObject({ kind: "plan" });
    });

    it("holds a PLAN READY without the description on a blocked card, and the issue moves to needs input", async () => {
      endsAs = "moved";
      const run = await runs.plan(OTHER, "dispatcher");
      await says(run.id, "The plan adds GET /version.\n\nPLAN READY");
      expect(written).toEqual([]);
      expect(ended).toEqual([["8", "blocked"]]);
      const [card] = db.openCards();
      expect(card).toMatchObject({ kind: "blocked", question: "the planner said PLAN READY without the new description" });
      expect(status(run.id)).toBe("idle");
      // The owner's reply goes to the planner, which can give the description and end again.
      await runs.answer(card!.id, { text: "give the description between its lines" });
      expect(sessions.sent).toEqual(["text:give the description between its lines"]);
      await says(run.id, PLAN);
      expect(written).toHaveLength(1);
      expect(ended).toEqual([["8", "blocked"], ["8", "planned"]]);
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "plan" });
    });

    it("holds a plan the tracker refused to write on a blocked card", async () => {
      Object.assign(tracker, { describe: async () => { throw new Error("linear: HTTP 500"); } });
      const run = await runs.plan(OTHER, "dispatcher");
      await says(run.id, PLAN);
      expect(db.openCards()[0]).toMatchObject({ kind: "blocked", question: expect.stringContaining("the plan could not be written into the issue") });
      expect(db.runEvents(run.id).find((e) => e.type === "tracker.warn")!.summary).toBe("writing the plan failed: linear: HTTP 500");
      expect(ended).toEqual([["8", "blocked"]]);
    });

    it("moves the issue to needs input on PLAN BLOCKED, and the blocked card opens as before", async () => {
      endsAs = "moved";
      const run = await runs.plan(OTHER, "dispatcher");
      await says(run.id, "PLAN BLOCKED: the issue does not say who may read the version");
      expect(ended).toEqual([["8", "blocked"]]);
      expect(written).toEqual([]);
      expect(db.openCards()[0]).toMatchObject({ kind: "blocked", question: "the issue does not say who may read the version" });
      expect(db.runEvents(run.id).filter((e) => e.type === "tracker").map((e) => e.summary)).toContain("moved #8: the planner needs the owner");
    });

    it("queues a product manager's proposal to plan", async () => {
      await runs.propose("PROPOSE plan #8: it is one line", null);
      const [card] = db.suggestionCards("acme/widgets");
      await runs.acceptProposal(card!.id);
      expect(tracker.log).toEqual(["mark 8 plan"]);
      expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "accept" });
      // The owner sees the outcome in the chat, the issue named (the chat renders the ref as a link).
      expect(db.hrMessages("acme/widgets", 200, undefined, "pm").at(-1)).toMatchObject({ who: "change", text: "Accepted: queue #8 to plan." });
    });

    it("closes an issue the product manager says is done already, and makes one no agent can do the owner's own task", async () => {
      const did: string[] = [];
      Object.assign(tracker, { complete: async (id: string) => void did.push(`complete ${id}`), label: async (id: string, label: string) => void did.push(`label ${id} ${label}`) });
      await runs.propose("PROPOSE done #8: the base already answers the version\nPROPOSE human #9: it needs a real phone in hand", null);
      const cards = db.suggestionCards("acme/widgets");
      expect(cards).toHaveLength(2);
      for (const c of cards) await runs.acceptProposal(c.id);
      expect(did.sort()).toEqual(["complete 8", "label 9 human task"]);
      expect(db.activity(["acme/widgets"]).events.map((e) => `${e.type}: ${e.summary}`)).toEqual(expect.arrayContaining(["issues.done: closed #8 as done: the product manager's proposal", "issues.task: #9 is yours: the product manager's proposal"]));
      // Neither is harmless: closing an issue and handing one to the owner wait for the click.
      expect(db.hrMessages("acme/widgets", 200, undefined, "pm").map((m) => m.text)).toEqual(expect.arrayContaining(["Accepted: close #8 as done.", "Accepted: make #9 your own task."]));
    });

    it("files a new-issue proposal and tells the owner in the chat, naming the issue it created", async () => {
      tracker.create = async (title, body) => ({ id: "99", title, body, url: "https://github.com/acme/widgets/issues/99", labels: [] });
      await runs.propose("PROPOSE file and build: Restart the station\nLet a station start over from the beginning.\nDone when: one click restarts it.\nEND PROPOSE", null);
      const [card] = db.suggestionCards("acme/widgets");
      await runs.acceptProposal(card!.id);
      expect(tracker.log).toContain("mark 99 ready");
      expect(db.events(100, "acme/widgets").some((e) => e.type === "issue.opened" && e.summary.includes("#99"))).toBe(true);
      expect(db.hrMessages("acme/widgets", 200, undefined, "pm").at(-1)).toMatchObject({ who: "change", text: "Filed #99 and queued it to build." });
    });

    it("tells the owner in the chat when a proposal is rejected", async () => {
      await runs.propose("PROPOSE build #8: small", null);
      const [card] = db.suggestionCards("acme/widgets");
      runs.rejectProposal(card!.id);
      expect(db.hrMessages("acme/widgets", 200, undefined, "pm").at(-1)).toMatchObject({ who: "change", text: "Rejected: queue #8 to build." });
    });
  });

  it("that fails is retried as a planner, never a builder", async () => {
    const run = await runs.plan(OTHER, "dispatcher");
    for (let i = 0; i < 3; i++) {
      sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
      await runs.monitor();
    }
    expect(status(run.id)).toBe("failed");
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "failed" });
    await runs.answer(card!.id, { option: 0 });
    expect(db.liveRuns()).toMatchObject([{ role: "planner", issue: "8", branch: "main" }]);
  });
});

describe("auto-merge", () => {
  /** A builder run on pull request 41 whose reviewer ends on `verdict`; returns the reviewer's run. */
  const reviewed = async (verdict = "REVIEW OK", meanwhile?: () => void) => {
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns()[0]!;
    meanwhile?.();
    await runs.onHook(reviewer.id, "Stop", { last_assistant_message: `Read the diff.\n\n${verdict}` });
    return db.getRun(reviewer.id)!;
  };
  const merges = () => tracker.log.filter((l) => l.startsWith("merge "));
  const types = (id: string) => db.runEvents(id).map((e) => e.type);

  beforeEach(() => {
    review = true;
    merge = { auto: true, method: "squash" };
  });

  it("is off by default: a reviewed, green pull request is handed over", async () => {
    merge = ConfigSchema.parse({}).merge;
    expect(merge).toEqual({ auto: false, method: "squash", allowSetup: [], holdOnFailedDeploy: true, train: { on: false, max: 5, waitMinutes: 3, slow: [], reruns: 1 } });
    const run = await reviewed();
    expect(merges()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(run.merged_at).toBeNull();
    expect(db.openCards()[0]!.question).toContain("pull request #41 is ready, reviewed, nothing must change");
  });

  it("merges when every condition holds, with the method chosen, and asks nothing of the owner", async () => {
    merge.method = "rebase";
    const run = await reviewed();
    expect(tracker.log).toEqual(["claim 7", "merge 41 rebase 1f3a9c0", "merged 7 41"]);
    expect(run).toMatchObject({ status: "done", outcome: "ready", pr: 41, head: "1f3a9c0" });
    expect(run.merged_at).toBeTypeOf("number");
    const event = db.runEvents(run.id).find((e) => e.type === "pr.merged")!;
    expect(event).toMatchObject({ actor: "shogun" });
    expect(event.summary).toContain("pull request #41 merged (rebase)");
    // A merge on its own needs nobody: no card, the event and Done say so.
    expect(db.openCards(undefined, "acme/widgets")).toEqual([]);
    expect(db.mergedPrs()).toMatchObject([{ pr: 41, auto: true }]);
    // It counts as a merged pull request at once and the tracker is not asked about it again.
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 1, touches: 0 });
    expect(db.autoMerged(7)).toBe(1);
    const asked = tracker.asked;
    await runs.monitor();
    expect(tracker.asked).toBe(asked);
  });

  it("marks a reviewed, green draft pull request ready, with an event, before it merges it", async () => {
    tracker.draft = true;
    const run = await reviewed();
    expect(tracker.log).toEqual(["claim 7", "ready 41", "merge 41 squash 1f3a9c0", "merged 7 41"]);
    expect(run.merged_at).toBeTypeOf("number");
    const event = db.runEvents(run.id).find((e) => e.type === "pr.ready")!;
    expect(event).toMatchObject({ actor: "shogun" });
    expect(event.summary).toBe("pull request #41 was a draft: marked ready for review before the merge");
    expect(db.openCards(undefined, "acme/widgets")).toEqual([]);
  });

  it("hands over a draft pull request it could not mark ready, saying why", async () => {
    tracker.draft = true;
    tracker.readyForReview = async () => {
      throw new Error("gh pr ready: GraphQL: Resource not accessible");
    };
    const run = await reviewed();
    expect(merges()).toEqual([]);
    expect(run.merged_at).toBeNull();
    expect(db.runEvents(run.id).find((e) => e.type === "merge.failed")!.summary).toBe("pull request #41 was not merged: it is a draft and could not be marked ready: gh pr ready: GraphQL: Resource not accessible");
    expect(db.openCards()[0]!.question).toContain("merging it failed: it is a draft and could not be marked ready");
  });

  it("leaves a pull request that is not a draft alone", async () => {
    const run = await reviewed();
    expect(tracker.log).not.toContain("ready 41");
    expect(types(run.id)).not.toContain("pr.ready");
  });

  it("waits for checks that have not started yet where pull requests get them, and merges once they pass", async () => {
    tracker.runsChecks = true;
    const run = await reviewed("REVIEW OK", () => void (tracker.checks = "none"));
    expect(merges()).toEqual([]);
    expect(db.getRun(run.id)!.status).toBe("checking");
    expect(db.runEvents(run.id).findLast((e) => e.type === "merge.wait")!.summary).toBe("pull request #41 waits to merge: waiting for checks to start");
    expect(runs.mergeLineView()).toMatchObject([{ pr: 41, state: "checks" }]);
    await runs.monitor();
    expect(db.getRun(run.id)!.status).toBe("checking");
    tracker.checks = "pending";
    await runs.monitor();
    tracker.checks = "green";
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(tracker.log).not.toContain("handOver 7 41");
  });

  it("hands one over when no checks start in 15 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      tracker.runsChecks = true;
      const run = await reviewed("REVIEW OK", () => void (tracker.checks = "none"));
      vi.setSystemTime(Date.now() + NO_CHECKS_MS - 60_000);
      await runs.monitor();
      expect(db.getRun(run.id)!.status).toBe("checking");
      vi.setSystemTime(Date.now() + 120_000);
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(tracker.log).toContain("handOver 7 41");
      expect(db.runEvents(run.id).findLast((e) => e.type === "merge.held")!.summary).toBe("pull request #41 is left to the owner: no checks started in 15 minutes");
    } finally {
      vi.useRealTimers();
    }
  });

  it("merges a pull request with a follow-up for the owner, and leaves the follow-up on a card after the merge", async () => {
    const followUp = "capture the help article's screenshot against the demo data";
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: `Everything else is done.\nFOLLOW-UP: ${followUp}\nREADY PR 41` });
    expect(db.runEvents(builder.id).filter((e) => e.type === "run.followup").map((e) => e.summary)).toEqual([`follow-up for the owner: ${followUp}`]);
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "Stop", { last_assistant_message: "Read the diff.\n\nREVIEW OK" });
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(db.runEvents(reviewer.id).some((e) => e.type === "merge.held")).toBe(false);
    const card = db.openCards()[0]!;
    expect(card.kind).toBe("report");
    expect(card.question).toContain("pull request #41 is merged; a check is left for you");
    expect(card.detail).toBe(`Follow-up for you:\n- ${followUp}`);
    // The merge is why the card exists: neither the sweep of settled reports nor the closed issue takes it away.
    tracker.open = async () => [];
    tracker.issue = async () => ({ ...ISSUE, closed: true });
    await runs.monitor();
    await runs.monitor(Date.now() + 10 * 60_000);
    expect(db.openCards().map((c) => c.id)).toEqual([card.id]);
    // The owner's answer closes it, and nothing is asked of the merged pull request.
    await runs.answer(card.id, { text: "checked, it shows" });
    expect(db.openCards()).toEqual([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "checked, it shows" });
    expect(db.runEvents(builder.id).concat(db.runEvents(reviewer.id)).some((e) => e.type === "report.moot")).toBe(false);
  });

  it("lists a follow-up once on the report with auto-merge off", async () => {
    merge = ConfigSchema.parse({}).merge;
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "FOLLOW-UP: record the walkthrough\nFOLLOW-UP: record the walkthrough\nREADY PR 41" });
    expect(db.runEvents(builder.id).filter((e) => e.type === "run.followup")).toHaveLength(1);
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "Stop", { last_assistant_message: "REVIEW OK" });
    expect(db.openCards()[0]!.detail).toMatch(/Follow-up for you:\n- record the walkthrough$/);
  });

  it("writes no follow-up event and no line on a report without one", async () => {
    const run = await reviewed();
    expect(db.runEvents(run.id).some((e) => e.type === "run.followup")).toBe(false);
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
  });

  it("hands one over at once in a repository that runs no checks, saying so", async () => {
    tracker.checks = "none";
    const run = await reviewed();
    expect(merges()).toEqual([]);
    expect(tracker.log).toContain("handOver 7 41");
    expect(db.runEvents(run.id).findLast((e) => e.type === "merge.held")!.summary).toBe("pull request #41 is left to the owner: this repository runs no checks");
    expect(db.openCards()[0]!.question).toContain("not merged on its own: this repository runs no checks");
  });

  it("keeps a pull request that changes the agents' own setup for the owner, though reviewed, green and clean", async () => {
    tracker.files = ["src/health.ts", ".shogun/roles/reviewer.md"];
    const run = await reviewed();
    const why = "it changes the agents' own setup: .shogun/roles/reviewer.md";
    expect(merges()).toEqual([]);
    expect(tracker.log).toContain("handOver 7 41");
    expect(run.merged_at).toBeNull();
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe(`pull request #41 is left to the owner: ${why}`);
    expect(db.openCards()[0]!.question).toContain(why);
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, review: { verdict: "ok" }, checks: "green", mergeable: true, held: false, auto: `auto-merge leaves it to you: ${why}`, refused: null }]);
  });

  it("merges a pull request that only keeps CLAUDE.md's layout table in step, when the reviewer said SETUP DOCS ONLY", async () => {
    tracker.files = ["src/health.ts", "CLAUDE.md"];
    const run = await reviewed("REVIEW OK\nSETUP DOCS ONLY");
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(run.merged_at).toBeTypeOf("number");
    expect(db.openCards(undefined, "acme/widgets")).toEqual([]);
  });

  it("keeps a pull request that adds a rule to CLAUDE.md for the owner, with what changes", async () => {
    tracker.files = ["src/health.ts", "CLAUDE.md"];
    const run = await reviewed("REVIEW OK\nSETUP CHANGES: agents must run the linter before every push");
    const why = "instructions in CLAUDE.md change: agents must run the linter before every push";
    expect(merges()).toEqual([]);
    expect(run.merged_at).toBeNull();
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe(`pull request #41 is left to the owner: ${why}`);
    const card = db.openCards()[0]!;
    expect(card.question).toContain(why);
    expect(holdOf(card.question)).toBe(why);
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, auto: `auto-merge leaves it to you: ${why}` }]);
  });

  it("keeps a pull request that touches CLAUDE.md for the owner when the reviewer did not say what the change does", async () => {
    tracker.files = ["CLAUDE.md"];
    await reviewed();
    expect(merges()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("it changes the agents' own setup: CLAUDE.md");
  });

  it("keeps a pull request that touches .shogun/roles/ for the owner, whatever the reviewer says", async () => {
    tracker.files = ["CLAUDE.md", ".shogun/roles/reviewer.md"];
    await reviewed("REVIEW OK\nSETUP DOCS ONLY");
    expect(merges()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("it changes the agents' own setup: CLAUDE.md, .shogun/roles/reviewer.md");
  });

  it("merges a pull request that changes only the setup the project allows (merge.allowSetup)", async () => {
    merge = { ...merge, allowSetup: [".claude/learnings/**", ".claude/rules/**"] };
    tracker.files = ["src/health.ts", ".claude/learnings/pending/7.md", ".claude/rules/db.md"];
    const run = await reviewed();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(run.merged_at).toBeTypeOf("number");
  });

  it("keeps a pull request that also changes setup outside merge.allowSetup for the owner", async () => {
    merge = { ...merge, allowSetup: [".claude/**"] };
    tracker.files = [".claude/learnings/pending/7.md", ".claude/settings.json"];
    const run = await reviewed();
    const why = "it changes the agents' own setup: .claude/settings.json";
    expect(merges()).toEqual([]);
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe(`pull request #41 is left to the owner: ${why}`);
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, auto: `auto-merge leaves it to you: ${why}` }]);
  });

  it("lets merge.allowSetup take setup files off the held list, never below the floor", () => {
    const pr: PrState = { number: 41, url: "", state: "open", checks: "green", branch: "shogun/7-x", head: "1f3a9c0", mergeable: true, held: false, files: null };
    const allow = [".claude/learnings/**", ".claude/rules/**"];
    const learnings = { ...pr, files: ["src/a.ts", ".claude/learnings/x.md"] };
    expect(keptForOwner(learnings, "1f3a9c0")).toBe("it changes the agents' own setup: .claude/learnings/x.md");
    expect(agentSetupFiles([".claude/learnings/x.md"])).toEqual([".claude/learnings/x.md"]);
    const only = { ...pr, files: [".claude/learnings/pending/SKL-7.md", ".claude/rules/db.md"] };
    expect(agentSetupFiles(only.files, allow)).toEqual([]);
    expect(keptForOwner(only, "1f3a9c0", null, null, undefined, allow)).toBeNull();
    expect(keptForOwner({ ...only, files: [...only.files, ".claude/settings.json"] }, "1f3a9c0", null, null, undefined, allow)).toBe("it changes the agents' own setup: .claude/settings.json");
    expect(keptForOwner({ ...only, files: [...only.files, "shogun.config.json"] }, "1f3a9c0", null, null, undefined, allow)).toBe("it changes the agents' own setup: shogun.config.json");
    const floor = ["shogun.config.json", ".shogun/roles/x.md", ".github/workflows/ci.yml", ".claude/settings.json", ".claude/settings.local.json", ".claude/commands/do.md", ".claude/agents/r.md", ".claude/hooks/guard.sh", ".claude/rules/hooks/x.md", ".claude/scripts/pre-push-hook.sh", ".codex/config.toml"];
    expect(agentSetupFiles(floor, ["**", "*", ".claude/**", ".shogun/**", "shogun.config.json", ".github/**", ".codex/**"])).toEqual(floor);
    expect(agentSetupFiles(["CLAUDE.md", "docs/AGENTS.md", ".claude/rules/webhooks.md"], ["CLAUDE.md", ".claude/rules/**"])).toEqual(["docs/AGENTS.md"]);
  });

  it("keeps a pull request that changes .gitmodules for the owner: it says where runs may push", () => {
    const pr: PrState = { number: 41, url: "", state: "open", checks: "green", branch: "shogun/7-x", head: "1f3a9c0", mergeable: true, held: false, files: ["src/a.ts", ".gitmodules"] };
    expect(keptForOwner(pr, "1f3a9c0")).toBe("it changes the agents' own setup: .gitmodules");
    expect(keptForOwner(pr, "1f3a9c0", { kind: "docs" }, null, undefined, ["**", "*", ".gitmodules"])).toBe("it changes the agents' own setup: .gitmodules");
    expect(agentSetupFiles(["vendor/.gitmodules", "docs/gitmodules.md"])).toEqual([]);
  });

  it("keeps a pull request that moves a declared submodule's gitlink for the owner: the submodule's own pull request merges first", async () => {
    const pr: PrState = { number: 41, url: "", state: "open", checks: "green", branch: "shogun/7-x", head: "1f3a9c0", mergeable: true, held: false, files: ["src/a.ts", "vendor/plugin"] };
    const why = "it moves the submodule vendor/plugin: its own pull request merges first";
    expect(keptForOwner(pr, "1f3a9c0", null, null, undefined, [], ["vendor/plugin"])).toBe(why);
    expect(keptForOwner(pr, "1f3a9c0", null, null, undefined, ["**", "*"], ["vendor/lib", "vendor/plugin"])).toBe(why);
    expect(keptForOwner({ ...pr, files: ["vendor/lib", "vendor/plugin"] }, "1f3a9c0", null, null, undefined, [], ["vendor/lib", "vendor/plugin"])).toBe("it moves the submodules vendor/lib, vendor/plugin: their own pull requests merge first");
    expect(keptForOwner(pr, "1f3a9c0", null, null, undefined, [], ["vendor/lib"])).toBeNull();
    expect(keptForOwner(pr, "1f3a9c0")).toBeNull();

    // The paths are what the base declares, read through the workspace.
    workspace.submodulePaths = async () => ["vendor/plugin"];
    tracker.files = ["src/health.ts", "vendor/plugin"];
    const run = await reviewed();
    expect(merges()).toEqual([]);
    expect(run.merged_at).toBeNull();
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe(`pull request #41 is left to the owner: ${why}`);
    expect(db.openCards()[0]!.question).toContain(why);
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, auto: `auto-merge leaves it to you: ${why}` }]);
  });

  it("waits to merge while the submodules the base declares cannot be read, and merges once they are", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      let reads = 0;
      workspace.submodulePaths = async () => {
        reads++;
        throw new Error("origin's main could not be read");
      };
      const run = await reviewed();
      expect(merges()).toEqual([]);
      expect(status(run.id)).toBe("checking");
      expect(db.latestEvent(run.id, ["merge.wait"])!.summary).toBe("pull request #41 waits to merge: the submodules main declares could not be read");
      // Kept a minute, as the lanes' files are: the next pass does not ask again.
      await runs.monitor();
      expect(reads).toBe(1);
      expect(merges()).toEqual([]);
      workspace.submodulePaths = async () => ["vendor/plugin"];
      vi.setSystemTime(Date.now() + 61_000);
      await runs.monitor();
      expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("knows the agents' own setup by its paths", () => {
    expect(agentSetupFiles([".shogun/roles/reviewer.md", "shogun.config.json", ".github/workflows/ci.yml", "CLAUDE.md", "AGENTS.md", "docs/CLAUDE.md", ".claude/settings.json", ".codex/config.toml"])).toHaveLength(8);
    expect(agentSetupFiles(["src/shogun.config.json.ts", ".github/CODEOWNERS", "README.md", "src/claude.ts", "docs/MYCLAUDE.md"])).toEqual([]);
    const pr: PrState = { number: 41, url: "", state: "open", checks: "green", branch: "shogun/7-x", head: "1f3a9c0", mergeable: true, held: false, files: null };
    expect(keptForOwner(pr, "1f3a9c0")).toBe("the files it changes are not known");
    const docs = { ...pr, files: ["src/a.ts", "docs/AGENTS.md"] };
    expect(keptForOwner(docs, "1f3a9c0")).toBe("it changes the agents' own setup: docs/AGENTS.md");
    expect(keptForOwner(docs, "1f3a9c0", { kind: "docs" })).toBeNull();
    expect(keptForOwner(docs, "1f3a9c0", { kind: "changes", reason: "agents push to a new remote" })).toBe("instructions in docs/AGENTS.md change: agents push to a new remote");
    for (const f of ["shogun.config.json", ".github/workflows/ci.yml", ".claude/settings.json", ".codex/config.toml", ".shogun/roles/x.md"]) {
      expect(keptForOwner({ ...docs, files: [...docs.files, f] }, "1f3a9c0", { kind: "docs" })).toBe(`it changes the agents' own setup: docs/AGENTS.md, ${f}`);
    }
    for (const f of [".claude/CLAUDE.md", ".codex/AGENTS.md", ".shogun/roles/CLAUDE.md", ".github/workflows/AGENTS.md"]) {
      expect(keptForOwner({ ...pr, files: ["src/a.ts", f] }, "1f3a9c0", { kind: "docs" })).toBe(`it changes the agents' own setup: ${f}`);
    }
    expect(keptForOwner({ ...docs, files: [...docs.files, ".claude/settings.json"] }, "1f3a9c0", { kind: "changes", reason: "agents push to a new remote" }))
      .toBe("it changes the agents' own setup: docs/AGENTS.md, .claude/settings.json; instructions in docs/AGENTS.md change: agents push to a new remote");
  });

  it("is held by the label", async () => {
    tracker.held = true;
    const run = await reviewed();
    expect(merges()).toEqual([]);
    expect(tracker.log).toContain("handOver 7 41");
    expect(types(run.id)).toContain("merge.held");
    expect(db.openCards(undefined, "acme/widgets")).toMatchObject([{ kind: "report", run_id: run.id }]);
    expect(db.openCards()[0]!.question).toContain("is ready, reviewed, nothing must change; not merged on its own: it carries the hold label");
  });

  it("does not merge a pull request that changed after the review", async () => {
    const run = await reviewed("REVIEW OK", () => (tracker.head = "9b2e7d4"));
    expect(run.head).toBe("1f3a9c0");
    expect(merges()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(run.merged_at).toBeNull();
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe("pull request #41 is left to the owner: it changed after the review: new commits pushed");
    const cards = db.openCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toContain("is ready, reviewed, nothing must change; not merged on its own: it changed after the review: new commits pushed");
  });

  it("pins the commit the reviewer's checkout was at, not the one the tracker reports", async () => {
    // The review worktree could not fetch, so it sits on an older commit than the pull request's head.
    workspace.at = "0c4d2e1";
    const run = await reviewed();
    expect(run.head).toBe("0c4d2e1");
    expect(merges()).toEqual([]);
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe("pull request #41 is left to the owner: it changed after the review: new commits pushed");
  });

  it("does not merge when the reviewer's commit is not known", async () => {
    workspace.at = null;
    const run = await reviewed();
    expect(merges()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("not merged on its own: the commit that was reviewed is not known");
  });

  it("says why it did not merge a pull request that is no longer open", async () => {
    const run = await reviewed("REVIEW OK", () => (tracker.state = "closed"));
    expect(merges()).toEqual([]);
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe("pull request #41 is left to the owner: it is closed");
  });

  it("does not merge when the tracker does not answer, and the feed says why", async () => {
    const run = await reviewed("REVIEW OK", () => (tracker.silent = true));
    expect(merges()).toEqual([]);
    expect(run).toMatchObject({ status: "done", outcome: "ready", merged_at: null });
    expect(db.runEvents(run.id).find((e) => e.type === "merge.held")!.summary).toBe("pull request #41 is left to the owner: the code host did not answer");
    expect(db.openCards()[0]!.question).toContain("not merged on its own: the code host did not answer");
  });

  it("does not merge without REVIEW OK", async () => {
    await reviewed("REVIEW CHANGES: the endpoint has no test");
    const again = db.liveRuns()[0]!;
    expect(again.role).toBe("builder");
    await runs.onHook(again.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.onHook(db.liveRuns()[0]!.id, "Stop", { last_assistant_message: "REVIEW CHANGES: still no test" });
    expect(merges()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("is ready, the reviewer asks for changes");
  });

  it("does not merge a pull request nobody reviewed", async () => {
    review = false;
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(merges()).toEqual([]);
    expect(tracker.log).toContain("handOver 7 41");
  });

  it("leaves a pull request that is not green, conflicts or is not a run's to the owner", async () => {
    const pr: PrState = { number: 41, url: "", state: "open", checks: "green", branch: "shogun/7-x", head: "1f3a9c0", mergeable: true, held: false, files: ["src/health.ts"] };
    expect(keptForOwner(pr, "1f3a9c0")).toBeNull();
    expect(keptForOwner({ ...pr, mergeable: null }, "1f3a9c0")).toBeNull();
    expect(keptForOwner({ ...pr, checks: "red" }, "1f3a9c0")).toBe("its checks are red");
    expect(keptForOwner({ ...pr, checks: "pending" }, "1f3a9c0")).toBe("its checks are pending");
    expect(keptForOwner({ ...pr, checks: "none" }, "1f3a9c0")).toBe("it has no checks");
    expect(keptForOwner({ ...pr, mergeable: false }, "1f3a9c0")).toBe("it conflicts with its base branch");
    expect(keptForOwner({ ...pr, branch: "feature/health" }, "1f3a9c0")).toContain("is not a run's");
    expect(keptForOwner({ ...pr, held: true }, "1f3a9c0")).toBe("it carries the hold label");
    expect(keptForOwner({ ...pr, head: "9b2e7d4" }, "1f3a9c0")).toBe("it changed after the review");
    expect(keptForOwner({ ...pr, head: "9b2e7d4" }, "1f3a9c0", null, "new commits by ci-fixer")).toBe("it changed after the review: new commits by ci-fixer");
    expect(keptForOwner(pr, null)).toBe("the commit that was reviewed is not known");
    expect(keptForOwner(pr, "1f3a9c0", null, null, undefined, [], [])).toBeNull();
    expect(keptForOwner({ ...pr, checks: "red" }, "1f3a9c0")).toBe("its checks are red");
    expect(keptForOwner({ ...pr, held: true }, "1f3a9c0")).toBe("it carries the hold label");

    // Without a role that fixes, a conflict is the owner's.
    ciFixer = false;
    tracker.mergeable = false;
    await reviewed();
    expect(merges()).toEqual([]);
    expect(db.openCards()[0]!.question).toContain("not merged on its own: it conflicts with its base branch");
  });

  it("opens a card with the reason when the merge fails", async () => {
    tracker.refuses = "the base branch requires an approving review";
    const run = await reviewed();
    expect(run).toMatchObject({ status: "done", outcome: "ready", merged_at: null });
    expect(types(run.id)).toContain("merge.failed");
    expect(types(run.id)).not.toContain("pr.merged");
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    const cards = db.openCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toContain("merging it failed: the base branch requires an approving review");
  });
});

describe("the merge train", () => {
  const say = async (run: Run, message: string) => runs.onHook(run.id, "Stop", { last_assistant_message: message });
  const summary = (id: string, type: string) => db.runEvents(id).find((e) => e.type === type)?.summary;
  /** A builder's pull request read and passed by the reviewer; the reviewer's run, which holds its place in line. */
  const passed = async (issue: Issue, pr: number) => {
    const builder = await runs.start(issue, "dispatcher");
    await say(builder, `READY PR ${pr}`);
    const reviewer = db.liveRuns().find((r) => r.role === "reviewer" && r.pr === pr)!;
    await say(reviewer, "REVIEW OK");
    return reviewer;
  };
  /** What the code host says of one pull request, over what it says of all. */
  let over: Map<number, Partial<PrState>>;
  let built: string[];
  const trainEvents = () => ["train.formed", "train.green", "train.merged", "train.red", "train.split", "train.left"].filter((type) => db.eventsOfType("acme/widgets", type, 0).length > 0);

  beforeEach(() => {
    review = true;
    merge = { auto: true, method: "squash", train: { on: true, slow: ["E2E (*)"], reruns: 0 } } as typeof merge;
    over = new Map();
    built = [];
    const pr = tracker.pr;
    tracker.pr = async (n) => {
      const state = await pr(n);
      return state && { ...state, pending: [], ...over.get(n) };
    };
    // The train's pull request is #44; merging it takes each rider's commits into the base.
    Object.assign(tracker, { openPr: async (o: { branch: string }) => (tracker.log.push(`open ${o.branch}`), { number: 44, url: "https://github.com/acme/widgets/pull/44" }) });
    const mergeOne = tracker.merge;
    tracker.merge = async (n, method, head) => {
      await mergeOne(n, method, head);
      if (n === 44) for (const rider of [41, 42]) tracker.mergedPrs.add(rider);
    };
    deps.yard = {
      build: async (o) => (built.push(`${o.branch}: ${o.riders.map((r) => `${r.pr}@${r.branch}`).join(", ")}`), { head: tracker.head, base: "ba5e000", taken: o.riders.map((r) => r.pr), left: [] }),
      drop: async (branch) => void built.push(`drop ${branch}`),
      branches: async () => [],
      clean: async () => {},
    };
  });

  it("merges nothing alone: reviewed pull requests ride one train, checked once, and merge with it in order", async () => {
    const first = await passed(ISSUE, 41);
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    expect(db.getRun(first.id)!.status).toBe("checking");
    expect(summary(first.id, "merge.wait")).toBe("pull request #41 waits to merge: waits for the next train");
    const second = await passed(OTHER, 42);
    await runs.monitor();
    expect(built).toEqual(["shogun/train-1: 41@shogun/7-add-a-health-endpoint, 42@shogun/8-add-a-version-endpoint"]);
    expect(tracker.log).toContain("open shogun/train-1");
    over.set(44, { checks: "pending" });
    await runs.monitor();
    expect(runs.mergeLineView().map((x) => [x.pr, x.text])).toEqual([
      [41, "on train 1 with #42: the full checks run once for all (#44)"],
      [42, "on train 1 with #41: the full checks run once for all (#44)"],
    ]);
    expect(summary(second.id, "merge.wait")).toBe("pull request #42 waits to merge: on train 1 with #41: the full checks run once for all (#44)");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    over.set(44, { checks: "green" });
    await runs.monitor();
    // One merge, the train's own, with a merge commit; each rider is finished as any merge, its issue done.
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 44 merge 1f3a9c0"]);
    expect(tracker.log.filter((l) => l.startsWith("merged "))).toEqual(["merged 7 41", "merged 8 42"]);
    for (const r of [first, second]) expect(db.getRun(r.id)).toMatchObject({ status: "done", outcome: "ready" });
    expect(db.getRun(first.id)!.merged_at).toBeTypeOf("number");
    expect(summary(first.id, "pr.merged")).toBe("pull request #41 merged (merge): reviewed, nothing must change; on train 1, merged as pull request #44 after the full checks passed once for the train, green, no conflicts");
    expect(trainEvents()).toEqual(["train.formed", "train.green", "train.merged"]);
    expect(built.at(-1)).toBe("drop shogun/train-1");
    expect(db.openCards()).toEqual([]);
  });

  it("does not wait for the slow checks the train owns, nor send a pull request red only on them to a ci-fixer", async () => {
    tracker.checks = "red";
    tracker.failed = ["E2E (3)"];
    const builder = await runs.start(ISSUE, "dispatcher");
    await say(builder, "READY PR 41");
    expect(db.liveRuns().map((r) => r.role)).toEqual(["reviewer"]);
    // A fast check that fails is the pull request's own, as without a train.
    tracker.failed = ["E2E (3)", "lint"];
    const other = await runs.start(OTHER, "dispatcher");
    await say(other, "READY PR 42");
    expect(db.liveRuns().filter((r) => r.pr === 42).map((r) => r.role)).toEqual(["ci-fixer"]);
  });

  it("keeps what auto-merge keeps for the owner off the train", async () => {
    tracker.files = [".github/workflows/ci.yml"];
    const reviewer = await passed(ISSUE, 41);
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", merged_at: null });
    await runs.monitor();
    expect(built).toEqual([]);
    expect(db.openCards().map((c) => c.kind)).toEqual(["report"]);
  });

  it("takes a rider the hold label lands on off its train, which is formed again without it", async () => {
    const first = await passed(ISSUE, 41);
    await passed(OTHER, 42);
    await runs.monitor();
    over.set(44, { checks: "pending" });
    over.set(41, { held: true });
    await runs.monitor();
    expect(db.getRun(first.id)).toMatchObject({ status: "done", outcome: "ready", merged_at: null });
    expect(built).toEqual(["shogun/train-1: 41@shogun/7-add-a-health-endpoint, 42@shogun/8-add-a-version-endpoint", "drop shogun/train-1", "shogun/train-2: 42@shogun/8-add-a-version-endpoint"]);
  });

  it("sends a pull request that is red alone on a train to a ci-fixer, told where it failed, and to the owner the second time", async () => {
    const reviewer = await passed(ISSUE, 41);
    await runs.monitor();
    over.set(44, { checks: "red", failed: ["E2E (2)"] });
    await runs.monitor();
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ok" });
    expect(summary(reviewer.id, "train.blamed")).toBe("pull request #41 alone on train 1 (pull request #44) fails E2E (2)");
    const fixer = db.liveRuns().find((r) => r.role === "ci-fixer")!;
    expect(fixer).toMatchObject({ pr: 41, issue: "7" });
    expect(runs.promptOf(fixer.id)).toContain("gh pr checks 44");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    // Fixed, read again, on the next train: red alone again, it is the owner's.
    over.delete(44);
    await say(fixer, "READY PR 41");
    const again = db.liveRuns().find((r) => r.role === "reviewer" && r.pr === 41)!;
    await say(again, "REVIEW OK");
    await runs.monitor();
    expect(built.at(-1)).toBe("shogun/train-2: 41@shogun/7-add-a-health-endpoint");
    over.set(44, { checks: "red", failed: ["E2E (2)"] });
    await runs.monitor();
    expect(db.liveRuns().filter((r) => r.role === "ci-fixer")).toEqual([]);
    expect(db.openCards().map((c) => c.question)).toEqual(["#7 Add a health endpoint: pull request #41 is ready, reviewed, nothing must change; not merged on its own: alone on a train it fails E2E (2) a second time (pull request #44)"]);
  });

  it("asks the owner once when a train cannot be merged, and merges one at a time on their word", async () => {
    const reviewer = await passed(ISSUE, 41);
    await runs.monitor();
    over.set(44, { checks: "green" });
    tracker.refuses = "gh pr merge: merge commits are not allowed on this repository";
    await runs.monitor();
    await runs.monitor();
    const cards = db.openCards();
    expect(cards.map((c) => [c.kind, c.run_id, c.question.split("\n")[0]])).toEqual([["stuck", null, "train 1 (#41) is stopped"]]);
    expect(cards[0]!.choices.map((c) => c.label)).toEqual(["try again", "merge them one at a time"]);
    tracker.refuses = null;
    await runs.answer(cards[0]!.id, { option: 1 }, "owner");
    expect(db.openCards()).toEqual([]);
    await runs.monitor();
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(db.getRun(reviewer.id)!.merged_at).toBeTypeOf("number");
  });

  it("is off without the switch: the merge line merges as before", async () => {
    merge = { auto: true, method: "squash" };
    await passed(ISSUE, 41);
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(built).toEqual([]);
  });
});

describe("the merge line", () => {
  /** A builder run on `issue` whose pull request `pr` goes to a reviewer; returns the reviewer's run, still reading. */
  const reading = async (issue = ISSUE, pr = 41) => {
    const builder = await runs.start(issue, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: `READY PR ${pr}` });
    return db.liveRuns().find((r) => r.role === "reviewer" && r.pr === pr)!;
  };
  const say = async (run: Run, message: string) => runs.onHook(run.id, "Stop", { last_assistant_message: message });
  const types = (id: string) => db.runEvents(id).map((e) => e.type);
  const summary = (id: string, type: string) => db.runEvents(id).findLast((e) => e.type === type)?.summary;

  beforeEach(() => {
    review = true;
    merge = { auto: true, method: "squash" };
  });

  it("updates a pull request whose base moved, waits for green, and merges it without the owner", async () => {
    tracker.behindBase.add(41);
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    expect(tracker.log).toEqual(["claim 7", "update 41 1f3a9c0"]);
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "checking", merged_at: null });
    expect(summary(reviewer.id, "merge.update")).toBe("pull request #41 was not merged (it is behind main): its branch is updated with main, a merge, no force-push, and it merges once its checks pass on the update");
    // The checks run again on the update: it waits.
    tracker.checks = "pending";
    await runs.monitor();
    expect(db.getRun(reviewer.id)!.status).toBe("checking");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    expect(tracker.log).toEqual(["claim 7", "update 41 1f3a9c0", "touched 41 1f3a9c0...5a6b7c8", "merge 41 squash 5a6b7c8", "merged 7 41"]);
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", head: "5a6b7c8" });
    expect(db.getRun(reviewer.id)!.merged_at).toBeTypeOf("number");
    expect(summary(reviewer.id, "merge.updated")).toBe("pull request #41 was updated with main; no file it changes moved, so the review still holds");
    expect(db.openCards().filter((c) => c.kind !== "report")).toEqual([]);
    expect(tracker.log).not.toContain("handOver 7 41");
  });

  it("sends an update that changes a file of the diff back to the reviewer, without using up its round of changes", async () => {
    tracker.behindBase.add(41);
    tracker.touches = ["src/health.ts"];
    const first = await reading();
    await say(first, "REVIEW OK");
    workspace.at = "5a6b7c8";
    await runs.monitor();
    expect(summary(first.id, "merge.reread")).toBe("pull request #41 was updated with main, and it changes src/health.ts, which the pull request changes too: it is read again");
    expect(db.getRun(first.id)).toMatchObject({ status: "done", outcome: "ok" });
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41, head: "5a6b7c8" });
    // Its changes still go to a builder: the update did not spend the one round.
    await say(again, "REVIEW CHANGES: the update broke the health check");
    const builder = db.liveRuns()[0]!;
    expect(builder.role).toBe("builder");
    tracker.heads.set(41, "6c7d8e9");
    workspace.at = "6c7d8e9";
    await say(builder, "READY PR 41");
    await say(db.liveRuns()[0]!, "REVIEW OK");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 6c7d8e9"]);
  });

  it("merges an update read again by two after-build roles: the earlier round's second reader is not in the new round", async () => {
    extraRoles.push(parseRole("security-reviewer.md", "---\nname: security-reviewer\non: after-build\n---\nRead #{{pr}}", "built-in"));
    tracker.behindBase.add(41);
    tracker.touches = ["src/health.ts"];
    await reading();
    // The reader that started first decides (it ends last) and carries the reread; the other started after it.
    const [early, late] = db.liveRuns().filter((r) => r.pr === 41).sort((x, y) => x.started_at - y.started_at || x.id.localeCompare(y.id));
    db.updateRun(late!.id, { started_at: early!.started_at + 1 });
    await say(late!, "REVIEW OK");
    await say(early!, "REVIEW OK");
    workspace.at = "5a6b7c8";
    await runs.monitor();
    expect(summary(early!.id, "merge.reread")).toMatch(/it is read again$/);
    const readers = db.liveRuns().filter((r) => r.pr === 41);
    expect(readers.map((r) => [r.role, r.head]).sort()).toEqual([["reviewer", "5a6b7c8"], ["security-reviewer", "5a6b7c8"]]);
    tracker.heads.set(41, "5a6b7c8");
    tracker.behindBase.delete(41);
    await say(readers.find((r) => r.role === "security-reviewer")!, "REVIEW OK");
    await say(readers.find((r) => r.role === "reviewer")!, "REVIEW OK");
    expect(types(readers.find((r) => r.role === "reviewer")!.id)).not.toContain("merge.held");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 5a6b7c8"]);
  });

  it("gives a reviewed pull request that conflicts to a ci-fixer at once, then a reviewer, then merges it", async () => {
    tracker.mergeable = false;
    // A ci-fixer ran on it today already, and every place is taken: neither holds a conflict back.
    live = false;
    const reviewer = await reading();
    db.insertRun({ ...reviewer, id: "earlier1", role: "ci-fixer", status: "done", outcome: "ready", started_at: Date.now() - 3_600_000, session: "sf-earlier1" });
    await say(reviewer, "REVIEW OK");
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ok" });
    expect(summary(reviewer.id, "merge.conflict")).toMatch(/^pull request #41 conflicts with main: ci-fixer resolves it · run /);
    const fixer = db.liveRuns()[0]!;
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41, branch: "shogun/7-add-a-health-endpoint" });
    expect(readFileSync(join(deps.dataDir, "runs", fixer.id, "prompt.txt"), "utf8")).toContain("no longer merges cleanly with main: another pull request merged first");
    expect(tracker.log).not.toContain("handOver 7 41");
    // It pushed the resolution: a reviewer reads it before it merges.
    tracker.mergeable = true;
    tracker.heads.set(41, "7d8e9f0");
    workspace.at = "7d8e9f0";
    await say(fixer, "Merged main, kept both handlers.\n\nREADY PR 41");
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41, head: "7d8e9f0" });
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    await say(again, "REVIEW OK");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 7d8e9f0"]);
    expect(tracker.log).not.toContain("handOver 7 41");
  });

  it("brings the conflict to the owner only when the ci-fixer is blocked, with what it could not resolve", async () => {
    tracker.mergeable = false;
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    const fixer = db.liveRuns()[0]!;
    expect(db.openCards()).toEqual([]);
    await say(fixer, "BLOCKED: both sides rename the health handler differently");
    expect(db.openCards()).toMatchObject([{ kind: "blocked", run_id: fixer.id, question: "both sides rename the health handler differently" }]);
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
  });

  it("takes a pull request holding a serial lane first, whatever came first", async () => {
    lanes = [{ name: "db", paths: ["packages/db/migrations/*"] }];
    tracker.filesOf.set(42, ["packages/db/migrations/0001_tokens.sql"]);
    // #42, in the lane, is behind its base: it waits in line for its update while #41 is passed.
    tracker.behindBase.add(42);
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    // The lanes' holds were read (the files of each open pull request) by the dispatcher's question.
    expect(await runs.laneHolds()).toEqual([{ name: "db", pr: 42, issue: "8" }]);
    await say(second, "REVIEW OK");
    expect(db.getRun(second.id)!.status).toBe("checking");
    await say(first, "REVIEW OK");
    // Without the lane #41, reviewed first, would merge first; the lane's pull request goes ahead of it.
    expect(summary(first.id, "merge.wait")).toBe("pull request #41 waits to merge: pull request #42 merges first");
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 42 1f3a9c0"]);
    lanes = [];
  });

  it("merges reviewed pull requests one at a time, updating the next after each", async () => {
    tracker.behindBase.add(41);
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    await say(first, "REVIEW OK");
    expect(db.getRun(first.id)!.status).toBe("checking");
    // The first is being updated: the second waits behind it.
    await say(second, "REVIEW OK");
    expect(db.getRun(second.id)!.status).toBe("checking");
    expect(summary(second.id, "merge.wait")).toBe("pull request #42 waits to merge: pull request #41 merges first");
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0"]);
    // The first merges; that moves the second's base, so it is updated next.
    await runs.monitor();
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 41 squash 5a6b7c8", "update 42 1f3a9c0"]);
    expect(db.getRun(first.id)!.merged_at).toBeTypeOf("number");
    await runs.monitor();
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 41 squash 5a6b7c8", "update 42 1f3a9c0", "merge 42 squash 5a6b7c8"]);
    expect(db.getRun(second.id)).toMatchObject({ status: "done", outcome: "ready" });
    expect(types(second.id)).toContain("merge.updated");
  });

  it("merges a green pull request up to date ahead of one that only waits for its checks after an update", async () => {
    tracker.behindBase.add(41);
    const pr = tracker.pr;
    // #41's checks run on its update; #42's passed.
    tracker.pr = async (n) => {
      const state = await pr(n);
      return state && n === 41 && state.head === tracker.updated ? { ...state, checks: "pending" } : state;
    };
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    await say(first, "REVIEW OK");
    await say(second, "REVIEW OK");
    expect(summary(second.id, "merge.wait")).toBe("pull request #42 waits to merge: pull request #41 merges first");
    await runs.monitor();
    // #41 keeps its place; #42 went ahead of it, and #41 is updated again once its checks are done.
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 42 squash 1f3a9c0"]);
    expect(db.getRun(second.id)!.merged_at).toBeTypeOf("number");
    expect(db.getRun(first.id)!.status).toBe("checking");
    expect(db.latestEvent(first.id, ["merge.wait"])?.summary).toBe("pull request #41 waits to merge: its checks are running");
    tracker.pr = pr;
    await runs.monitor();
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 42 squash 1f3a9c0", "update 41 5a6b7c8"]);
  });

  it("keeps a green pull request behind a head whose checks run while it is behind its base itself", async () => {
    tracker.behindBase.add(41);
    tracker.behindBase.add(42);
    const pr = tracker.pr;
    tracker.pr = async (n) => {
      const state = await pr(n);
      return state && n === 41 && state.head === tracker.updated ? { ...state, checks: "pending" } : state;
    };
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    await say(first, "REVIEW OK");
    await say(second, "REVIEW OK");
    await runs.monitor();
    // Only the head is updated: #42 waits for its turn rather than racing #41's checks with an update of its own.
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0"]);
    expect(runs.mergeLineView().map((x) => [x.pr, x.state, x.text])).toEqual([
      [41, "checks", "updating to main · checks running"],
      [42, "next", "next if green and up to date, while #41's checks run"],
    ]);
    tracker.pr = pr;
  });

  it("never takes a pull request ahead of one holding a lane, even while the lane's waits for its checks", async () => {
    lanes = [{ name: "db", paths: ["packages/db/migrations/*"] }];
    tracker.filesOf.set(42, ["packages/db/migrations/0001_tokens.sql"]);
    tracker.behindBase.add(42);
    const pr = tracker.pr;
    tracker.pr = async (n) => {
      const state = await pr(n);
      return state && n === 42 && state.head === tracker.updated ? { ...state, checks: "pending" } : state;
    };
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    expect(await runs.laneHolds()).toEqual([{ name: "db", pr: 42, issue: "8" }]);
    await say(second, "REVIEW OK");
    await say(first, "REVIEW OK");
    await runs.monitor();
    await runs.monitor();
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 42 1f3a9c0"]);
    expect(summary(first.id, "merge.wait")).toBe("pull request #41 waits to merge: pull request #42 merges first");
    tracker.pr = pr;
    lanes = [];
  });

  it("ends a reviewer's session at its verdict while it waits in line: a question it asks after is no card and holds nothing", async () => {
    tracker.behindBase.add(41);
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    await say(first, "REVIEW OK");
    await say(second, "REVIEW OK");
    expect(db.getRun(second.id)!.status).toBe("checking");
    expect(sessions.alive.has(second.session)).toBe(false);
    expect(types(second.id)).toContain("review.end");
    // What its session still sends (a question, another turn) is not heard.
    await runs.onHook(second.id, "PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Merge it, or have a builder take the suggestions first?", options: [{ label: "merge" }, { label: "builder" }] }] } });
    await say(second, "Shall I merge it?");
    expect(db.openCards()).toEqual([]);
    expect(db.getRun(second.id)!.status).toBe("checking");
    // The first merges, and the second goes on in the line.
    await runs.monitor();
    await runs.monitor();
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 41 squash 5a6b7c8", "update 42 1f3a9c0", "merge 42 squash 5a6b7c8"]);
  });

  it("puts a reviewer that left the line on a question after its verdict back in its place, where it is updated and merged", async () => {
    tracker.behindBase.add(41);
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    await say(first, "REVIEW OK");
    await say(second, "REVIEW OK");
    // A session from before the verdict ended it: it asked, then idled on the owner's answer.
    db.updateRun(second.id, { status: "idle" });
    sessions.alive.set(second.session, { dead: false, exitStatus: null });
    await runs.monitor();
    expect(db.getRun(second.id)!.status).toBe("checking");
    expect(sessions.alive.has(second.session)).toBe(false);
    expect(db.openCards()).toEqual([]);
    // The first merged; the second, back in line, is updated with the base and merges on its next pass.
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 41 squash 5a6b7c8", "update 42 1f3a9c0"]);
    await runs.monitor();
    expect(tracker.log.filter((l) => /^(merge|update) /.test(l))).toEqual(["update 41 1f3a9c0", "merge 41 squash 5a6b7c8", "update 42 1f3a9c0", "merge 42 squash 5a6b7c8"]);
  });

  it("shows the line: each one's place and what it waits for, in plain words", async () => {
    const line = () => runs.mergeLineView().map((x) => [x.place, x.pr, x.state, x.text]);
    tracker.behindBase.add(41);
    const first = await reading(ISSUE, 41);
    const second = await reading(OTHER, 42);
    expect(line()).toEqual([]);
    await say(first, "REVIEW OK");
    await say(second, "REVIEW OK");
    expect(line()).toEqual([
      [1, 41, "updating", "updating to main"],
      [2, 42, "next", "next"],
    ]);
    // The update is in and its checks run again: it says so, once.
    tracker.checks = "pending";
    await runs.monitor();
    await runs.monitor();
    expect(line()).toEqual([
      [1, 41, "checks", "updating to main · checks running"],
      [2, 42, "next", "next if green and up to date, while #41's checks run"],
    ]);
    expect(db.runEvents(first.id).filter((e) => e.type === "merge.wait").map((e) => e.summary)).toEqual(["pull request #41 waits to merge: its checks are running", "pull request #41 waits to merge: its branch is being updated with main"]);
    tracker.checks = "green";
    await runs.monitor();
    expect(line()).toEqual([[1, 42, "updating", "updating to main"]]);
  });

  it("shows a pull request out of line while the ci-fixer resolves its conflict, then while a reviewer reads it again", async () => {
    tracker.mergeable = false;
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    const fixer = db.liveRuns()[0]!;
    expect(runs.mergeLineView()).toMatchObject([{ place: null, pr: 41, run: fixer.id, state: "conflict", text: "conflict: the ci-fixer is at work" }]);
    tracker.mergeable = true;
    tracker.checks = "pending";
    await say(fixer, "READY PR 41");
    expect(runs.mergeLineView()).toMatchObject([{ place: null, state: "conflict" }]);
    tracker.checks = "green";
    await runs.monitor();
    expect(runs.mergeLineView()).toMatchObject([{ place: null, pr: 41, role: "reviewer", state: "reread", text: "read again before it merges" }]);
  });

  it("never merges a clean branch behind its base before its checks pass on the update, though the code host would take it", async () => {
    // Nothing in the base branch's protection asks for a branch up to date: the merge would go through.
    tracker.behindBase.add(41);
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    expect(tracker.log).toEqual(["claim 7", "update 41 1f3a9c0"]);
    tracker.checks = "pending";
    await runs.monitor();
    expect(runs.mergeLineView()).toMatchObject([{ pr: 41, state: "checks", text: "updating to main · checks running" }]);
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 5a6b7c8"]);
  });

  it("keeps a branch red once updated on a check the base fails too in the line, with no ci-fixer on it, and merges it once the base is green", async () => {
    tracker.behindBase.add(41);
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    // The update brought in a base that fails its own test.
    tracker.base = { head: "deadbeef1234", checks: "red", failed: ["test"], done: ["test"], url: "https://github.com/acme/widgets/commit/deadbeef1234" };
    tracker.checks = "red";
    tracker.failed = ["test"];
    await runs.monitor();
    await runs.monitor();
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "checking" });
    expect(db.runEvents(reviewer.id).find((e) => e.type === "merge.wait")!.summary).toBe("pull request #41 waits to merge: main's checks fail too");
    expect(db.runEvents(reviewer.id).some((e) => e.type === "merge.red")).toBe(false);
    expect(db.liveRuns().filter((r) => r.role === "ci-fixer").map((r) => r.issue)).toEqual(["base-deadbee"]);
    expect(db.openCards()).toEqual([]);
    // The base is green again without having moved: the failing checks are asked for again, and it merges once they pass.
    await runs.stop(db.liveRuns().find((r) => r.role === "ci-fixer")!.id);
    tracker.base = { ...tracker.base, checks: "green", failed: [] };
    await runs.monitor();
    expect(tracker.log).toContain("rerun 41");
    tracker.checks = "green";
    await runs.monitor();
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 5a6b7c8"]);
  });

  it("gives a branch that turns red once updated to the ci-fixer, not the owner, and merges nothing", async () => {
    tracker.behindBase.add(41);
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    // The update brings in a base the branch does not build with.
    tracker.checks = "red";
    await runs.monitor();
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    expect(tracker.log).not.toContain("handOver 7 41");
    expect(db.openCards()).toEqual([]);
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ok", merged_at: null });
    expect(summary(reviewer.id, "merge.red")).toMatch(/^pull request #41 was not merged: its checks fail once updated with main; ci-fixer fixes it · run /);
    const fixer = db.liveRuns()[0]!;
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41 });
    expect(readFileSync(join(deps.dataDir, "runs", fixer.id, "prompt.txt"), "utf8")).toContain("its branch was updated with main, and its checks now fail");
    expect(runs.mergeLineView()).toMatchObject([{ place: null, pr: 41, state: "red", text: "red once updated to main: the ci-fixer is at work" }]);
    // It pushed a fix: a reviewer reads it again before it merges.
    tracker.checks = "green";
    tracker.heads.set(41, "7d8e9f0");
    workspace.at = "7d8e9f0";
    await say(fixer, "READY PR 41");
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41 });
    await say(again, "REVIEW OK");
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 7d8e9f0"]);
  });

  it("still updates a branch the code host refuses as behind", async () => {
    tracker.strict = true;
    const reviewer = await reading();
    tracker.behind = async () => false;
    tracker.behindBase.add(41);
    await say(reviewer, "REVIEW OK");
    expect(summary(reviewer.id, "merge.update")).toMatch(/^pull request #41 was not merged \(Base branch was modified/);
  });

  it("hands over what is waiting in line when auto-merge is turned off meanwhile", async () => {
    tracker.behindBase.add(41);
    const reviewer = await reading();
    await say(reviewer, "REVIEW OK");
    merge = { auto: false, method: "squash" };
    await runs.monitor();
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", merged_at: null });
    expect(tracker.log).toContain("handOver 7 41");
  });
});

describe("the owner's note to every agent", () => {
  it("is typed into every live session but one waiting on a prompt, kept for every new session, and cleared", async () => {
    const working = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(working.id, "SessionStart", { session_id: "abc" });
    const held = await runs.start(OTHER, "dispatcher");
    await runs.onHook(held.id, "PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which path?", options: [{ label: "a" }, { label: "b" }] }] } });
    expect(status(held.id)).toBe("waiting");
    expect(await runs.setNotes("  the staging database is down until noon  ")).toEqual({ sent: 1, skipped: 1 });
    expect(runs.notes()).toBe("the staging database is down until noon");
    expect(sessions.sent).toEqual(["text:NOTE FROM THE OWNER: the staging database is down until noon"]);
    expect(db.runEvents(working.id).find((e) => e.type === "owner.note.sent")!.summary).toBe("typed into the session: the staging database is down until noon");
    expect(db.runEvents(held.id).find((e) => e.type === "owner.note.skipped")!.summary).toBe("not typed into the session: it waits on a prompt");
    expect(db.events(10, "acme/widgets").find((e) => e.type === "owner.note")).toMatchObject({ actor: "owner", summary: "note to every agent: the staging database is down until noon" });
    // A session started now is told the note.
    await runs.stop(working.id);
    const later = await runs.start(ISSUE, "dispatcher");
    expect(readFileSync(join(deps.dataDir, "runs", later.id, "instructions.md"), "utf8")).toContain("# Notes from the owner\n\nthe staging database is down until noon");
    // Cleared: an event, nothing typed, later sessions get none.
    sessions.sent = [];
    expect(await runs.setNotes("")).toEqual({ sent: 0, skipped: 0 });
    expect(runs.notes()).toBe("");
    expect(sessions.sent).toEqual([]);
    expect(db.events(10, "acme/widgets").find((e) => e.type === "owner.note.cleared")).toBeTruthy();
    await runs.stop(later.id);
    const after = await runs.start(ISSUE, "dispatcher");
    expect(readFileSync(join(deps.dataDir, "runs", after.id, "instructions.md"), "utf8")).not.toContain("Notes from the owner");
  });
});

describe("a finished run", () => {
  it("is let go by the monitor once its delay is over, also after a restart", async () => {
    const make = (cleanupDelayMs: number) => new RunManager({ ...deps, cleanupDelayMs });
    const late = make(60_000);
    const run = await late.start(ISSUE, "dispatcher");
    await late.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    await late.monitor();
    expect(sessions.alive.has(run.session)).toBe(true);
    db.updateRun(run.id, { ended_at: Date.now() - 61_000 });
    await make(60_000).monitor();
    expect(sessions.alive.has(run.session)).toBe(false);
    expect(workspace.log).toEqual(["release 7"]);
    expect(db.getRun(run.id)!.cleaned_at).toBeTypeOf("number");
  });

  it("has its folder swept after the days kept, its row and the merges, reverts and settings staying", async () => {
    const DAY = 86_400_000;
    const old = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(old.id, "Stop", { last_assistant_message: "READY PR 41" });
    const recent = await runs.start({ ...ISSUE, id: "8", title: "Add a version endpoint" }, "dispatcher");
    await runs.onHook(recent.id, "Stop", { last_assistant_message: "READY PR 42" });
    db.addEvent("acme/widgets", old.id, "owner", "pr.merged", "pull request #41 merged");
    db.addEvent("acme/widgets", old.id, "owner", "pr.revert", "pull request #41 reverted in #43");
    db.addEvent("acme/widgets", null, "owner", "settings", "dispatch.maxAgents=2");
    db.addEvent("acme/widgets", old.id, "owner", "answer", "ask: use the existing store");
    db.addEvent("other/repo", null, "shogun", "project.serve", "serving other/repo");
    // Seen from 200 days on: the first run ended 40 days ago, the second 2 days ago, every event is older than 180 days.
    const now = Date.now() + 200 * DAY;
    db.updateRun(old.id, { ended_at: now - 40 * DAY });
    db.updateRun(recent.id, { ended_at: now - 2 * DAY });
    const swept = new RunManager({ ...deps, keepRunsDays: () => 30 });
    swept.sweep(now);
    expect(existsSync(join(deps.dataDir, "runs", old.id))).toBe(false);
    expect(existsSync(join(deps.dataDir, "runs", recent.id, "prompt.txt"))).toBe(true);
    expect(db.getRun(old.id)).toMatchObject({ status: "done", pr: 41 });
    const left = db.events(100, "acme/widgets");
    expect(left.map((e) => e.type).sort()).toEqual(["answer", "pr.merged", "pr.revert", "settings", "sweep"]);
    expect(left.find((e) => e.type === "sweep")!.summary).toMatch(/^kept 30 days: removed 1 run folder, pruned \d+ events older than 180 days$/);
    expect(db.events(100, "other/repo")).toHaveLength(1);
  });

  it("is swept by the monitor once a day", async () => {
    await runs.monitor();
    await runs.monitor();
    expect(db.events(100, "acme/widgets").filter((e) => e.type === "sweep").map((e) => e.summary)).toEqual(["kept 30 days: removed 0 run folders"]);
  });

  it("reaps a process a run left in a worktree that is gone, or whose run ended over an hour ago, with an event each, and never a live run's or one no run started", async () => {
    const HOUR = 3_600_000;
    const live = await runs.start(ISSUE, "dispatcher");
    const over = await runs.start({ ...ISSUE, id: "8", title: "Add a version endpoint" }, "dispatcher");
    await runs.onHook(over.id, "Stop", { last_assistant_message: "READY PR 42" });
    db.updateRun(over.id, { ended_at: Date.now() - 2 * HOUR });
    const procs = [
      { pid: 11, ppid: 1, command: "node server.js", cwd: live.workdir, run: live.id },
      { pid: 12, ppid: 1, command: "pnpm vitest --watch --token=abc123", cwd: `${over.workdir}/apps`, run: over.id },
      { pid: 13, ppid: 1, command: "chrome --headless", cwd: join(workspace.root, "issue-5"), run: "gone" },
      { pid: 14, ppid: 1, command: "vim", cwd: "/somewhere/else", run: null },
      { pid: 15, ppid: 1, command: "docker mcp gateway run", cwd: over.workdir, run: null },
    ];
    const ended: number[] = [];
    const swept = new RunManager({ ...deps, workspace: Object.assign(workspace, { list: async () => [{ name: `issue-${live.issue}`, dir: live.workdir }, { name: "issue-8", dir: over.workdir }] }), processes: async () => procs, endProcess: async (pid) => (ended.push(pid), pid !== 13) });
    await swept.housekeep(Date.now());
    expect(ended).toEqual([12, 13]);
    const reaped = db.events(100, "acme/widgets").filter((e) => e.type === "sweep.reaped").map((e) => [e.run_id, e.summary]);
    // Newest first: pid 13 was reaped after pid 12.
    expect(reaped).toEqual([
      [null, "could not end chrome --headless (pid 13) in issue-5: the worktree is gone"],
      [over.id, "ended pnpm vitest --watch --token=… (pid 12) in issue-8: its run ended"],
    ]);
    // A process no run started is named, never ended.
    expect(db.events(100, "acme/widgets").filter((e) => e.type === "sweep.left").map((e) => e.summary)).toEqual(["left alone 1 process no run started: docker mcp gateway run (pid 15) in issue-8"]);
  });

  it("removes the worktree of a run that ended an hour ago and cleanup missed, lists what no run names, and refuses a live run's", async () => {
    const HOUR = 3_600_000;
    const live = await runs.start(ISSUE, "dispatcher");
    const over = await runs.start({ ...ISSUE, id: "8", title: "Add a version endpoint" }, "dispatcher");
    await runs.onHook(over.id, "Stop", { last_assistant_message: "READY PR 42" });
    db.updateRun(over.id, { ended_at: Date.now() - 2 * HOUR });
    const removed: string[] = [];
    const ws = Object.assign(workspace, {
      list: async () => [{ name: `issue-${live.issue}`, dir: live.workdir }, { name: "issue-8", dir: over.workdir }, { name: "issue-99", dir: join(workspace.root, "issue-99") }],
      remove: async (name: string) => (removed.push(name), `removed .shogun/worktrees/${name}`),
    });
    const kept = new RunManager({ ...deps, workspace: ws });
    expect((await kept.worktreesLeft()).map((w) => [w.name, w.run?.id ?? null])).toEqual([["issue-8", over.id], ["issue-99", null]]);
    await kept.housekeep(Date.now());
    // The ended run's goes in the sweep; the folder no run names waits for the owner's click.
    expect(removed).toEqual(["issue-8"]);
    expect(db.events(100, "acme/widgets").find((e) => e.type === "worktree.removed")).toMatchObject({ run_id: over.id, summary: `issue-8: removed .shogun/worktrees/issue-8 (left behind by run ${over.id})` });
    await expect(kept.removeWorktree(`issue-${live.issue}`)).rejects.toThrow(/in use by a live run/);
    await expect(kept.removeWorktree("issue-404")).rejects.toThrow(/no worktree/);
    expect(await kept.removeWorktree("issue-99")).toBe("removed .shogun/worktrees/issue-99");
    expect(removed).toEqual(["issue-8", "issue-99"]);
  });

  it("leaves a stale worktree in the sweep while a live run's checkout holds dependencies lent from it", async () => {
    const live = await runs.start(ISSUE, "dispatcher");
    const over = await runs.start({ ...ISSUE, id: "8", title: "Add a version endpoint" }, "dispatcher");
    await runs.onHook(over.id, "Stop", { last_assistant_message: "READY PR 42" });
    db.updateRun(over.id, { ended_at: Date.now() - 7_200_000 });
    const removed: string[] = [];
    let borrowers = [live.workdir];
    const ws = Object.assign(workspace, {
      list: async () => [{ name: "issue-8", dir: over.workdir }],
      remove: async (name: string) => (removed.push(name), `removed .shogun/worktrees/${name}`),
      lentTo: async (dir: string) => (dir === over.workdir ? borrowers : []),
    });
    const sweep = new RunManager({ ...deps, workspace: ws });
    await sweep.housekeep(Date.now());
    expect(removed).toEqual([]);
    // Lent only to checkouts no live run works in: swept as any other.
    borrowers = [join(workspace.root, "issue-8-review-gone")];
    await sweep.housekeep(Date.now());
    expect(removed).toEqual(["issue-8"]);
  });

  it("keeps the worktree a retry works in", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    db.updateRun(run.id, { status: "failed", ended_at: Date.now() });
    await runs.start(ISSUE, "owner");
    await runs.monitor();
    expect(workspace.log).toEqual([]);
    expect(db.getRun(run.id)!.cleaned_at).toBeTypeOf("number");
  });

  it("stays finished when a late answer arrives", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: need a decision" });
    const [card] = db.openCards();
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("done");
    await runs.answer(card!.id, { text: "go on" });
    expect(status(run.id)).toBe("done");
    expect(sessions.sent).toEqual([]);
  });
});

describe("a handed-over pull request", () => {
  const ready = async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    return run;
  };

  it("is followed until it merges, and then left alone", async () => {
    const run = await ready();
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ merged_at: null, pr_closed_at: null });
    tracker.state = "merged";
    tracker.mergedAt = Date.now() - 5_000;
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ merged_at: tracker.mergedAt, pr_closed_at: null });
    expect(db.runEvents(run.id).map((e) => e.type)).toContain("pr.merged");
    const asked = tracker.asked;
    await runs.monitor();
    expect(tracker.asked).toBe(asked);
  });

  it("is left alone once it is closed without merging", async () => {
    const run = await ready();
    tracker.state = "closed";
    await runs.monitor();
    expect(db.getRun(run.id)!.merged_at).toBeNull();
    expect(db.getRun(run.id)!.pr_closed_at).toBeTypeOf("number");
    const asked = tracker.asked;
    await runs.monitor();
    expect(tracker.asked).toBe(asked);
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 0, touches: 0 });
  });

  it("has its report card closed by shogun-flow when it merges, which is not a touch", async () => {
    const run = await ready();
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "report", run_id: run.id });
    tracker.state = "merged";
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "merged" });
    expect(db.runEvents(run.id).find((e) => e.type === "card.closed")).toMatchObject({ actor: "shogun", summary: "report: pull request #41 merged" });
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 1, touches: 0 });
    expect(db.recentRuns()[0]!.touches).toBe(0);
  });

  it("has its report card closed when it is closed without merging, which is not a touch either", async () => {
    const run = await ready();
    const [card] = db.openCards();
    tracker.state = "closed";
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "closed" });
    expect(db.runEvents(run.id).find((e) => e.type === "card.closed")).toMatchObject({ actor: "shogun", summary: "report: pull request #41 closed" });
    expect(db.recentRuns()[0]!.touches).toBe(0);
  });

  it("has a report card left open from before closed on start", async () => {
    const run = await ready();
    const [card] = db.openCards();
    db.updateRun(run.id, { merged_at: Date.now() });
    const asked = tracker.asked;
    await new RunManager(deps).monitor();
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "merged" });
    expect(db.runEvents(run.id).filter((e) => e.type === "card.closed")).toHaveLength(1);
    expect(tracker.asked).toBe(asked);
    expect(db.recentRuns()[0]!.touches).toBe(0);
  });

  it("is asked about only every few minutes", async () => {
    const slow = new RunManager({ ...deps, followEveryMs: 60_000 });
    await ready();
    await slow.monitor();
    const asked = tracker.asked;
    await slow.monitor();
    expect(tracker.asked).toBe(asked);
  });

  it("is recorded merged when a stopped run's pull request merges off the board", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { pr: 41 });
    await runs.stop(run.id);
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ merged_at: null, pr_closed_at: null });
    expect(db.liveRuns()).toEqual([]);
    tracker.state = "merged";
    tracker.mergedAt = Date.now() - 5_000;
    await runs.monitor();
    expect(db.getRun(run.id)).toMatchObject({ merged_at: tracker.mergedAt });
    expect(db.runEvents(run.id).find((e) => e.type === "pr.merged")).toMatchObject({ actor: "code-host" });
    expect(db.mergedPrs()).toMatchObject([{ issue: ISSUE.id, pr: 41 }]);
    const asked = tracker.asked;
    await runs.monitor();
    expect(tracker.asked).toBe(asked);
  });

  it("is not followed when the run ended without one", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.stop(run.id);
    await runs.monitor();
    expect(tracker.asked).toBe(0);
  });
});

describe("a ci-fixer", () => {
  const ready = async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});
    return run;
  };
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");

  it("starts on the branch of a followed pull request whose checks turn red, and hands it over again", async () => {
    const builder = await ready();
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(db.latestEvent(builder.id, ["pr.red", "pr.green"])).toBeNull();
    tracker.checks = "red";
    await runs.monitor();
    await runs.monitor();
    expect(db.runEvents(builder.id).filter((e) => e.type === "pr.red").map((e) => e.summary)).toEqual(["checks on pull request #41 turned red"]);
    const [fixer, ...others] = db.liveRuns();
    expect(others).toEqual([]);
    expect(fixer).toMatchObject({ role: "ci-fixer", issue: "7", pr: 41, branch: builder.branch });
    expect(prompt(fixer!.id)).toContain("Fix pull request #41 for #7 on shogun/7-add-a-health-endpoint");
    expect(prompt(fixer!.id)).toContain("pull request #41 has failing checks");
    expect(launchScript(fixer!.id)).not.toContain("--disallowedTools");
    expect(db.runEvents(builder.id).map((e) => e.type)).toContain("fix.start");
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);

    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(fixer!.id)).toBe("working");
    expect(sessions.sent.at(-1)).toContain("Checks are failing on pull request #41");
    tracker.checks = "green";
    review = true;
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "Merged main and fixed the test.\n\nREADY PR 41" });
    expect(db.getRun(fixer!.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41", "handOver 7 41"]);
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: fixer!.id }]);
  });

  it("starts when the pull request no longer merges cleanly, and is sent back while it still conflicts", async () => {
    await ready();
    tracker.mergeable = false;
    await runs.monitor();
    const [fixer] = db.liveRuns();
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41 });
    expect(prompt(fixer!.id)).toContain("Pull request #41 waits for the owner, but it no longer merges cleanly with main");
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(status(fixer!.id)).toBe("working");
    expect(sessions.sent.at(-1)).toContain("still does not merge cleanly with main");
    tracker.mergeable = true;
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.getRun(fixer!.id)).toMatchObject({ status: "done", outcome: "ready" });
  });

  it("runs once a day per pull request: the second red opens a card instead, once", async () => {
    const builder = await ready();
    tracker.checks = "red";
    await runs.monitor();
    const [fixer] = db.liveRuns();
    tracker.checks = "green";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});

    tracker.checks = "red";
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    const [card, ...more] = db.openCards();
    expect(more).toEqual([]);
    expect(card).toMatchObject({ kind: "blocked", run_id: fixer!.id });
    expect(card!.question).toBe("pull request #41 has failing checks, and a ci-fixer already ran on it today");
    runs.dismiss(card!.id);
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "ci-fixer")).toHaveLength(1);

    db.updateRun(fixer!.id, { started_at: Date.now() - 25 * 3_600_000 });
    await runs.monitor();
    expect(db.liveRuns()).toMatchObject([{ role: "ci-fixer", pr: 41 }]);

    tracker.state = "merged";
    tracker.checks = "green";
    await runs.stop(db.liveRuns()[0]!.id);
    await runs.monitor();
    expect(db.getRun(builder.id)!.merged_at).toBeTypeOf("number");
    expect(db.getRun(fixer!.id)!.merged_at).toBeTypeOf("number");
    expect(db.touchStats(7).merged).toBe(1);
  });

  it("starts a builder on the pull request when the owner answers the card of the ended ci-fixer with fix it in this PR", async () => {
    const builder = await ready();
    tracker.checks = "red";
    await runs.monitor();
    const [fixer] = db.liveRuns();
    tracker.checks = "green";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});
    tracker.checks = "red";
    await runs.monitor();
    const card = db.openCards()[0]!;
    expect(card).toMatchObject({ kind: "blocked", run_id: fixer!.id });
    expect(db.liveRuns()).toEqual([]);

    await runs.answer(card.id, { text: "fix it in this PR" });
    const [fix] = db.liveRuns();
    expect(fix).toMatchObject({ role: "builder", pr: 41, branch: builder.branch, issue: "7" });
    expect(db.runEvents(fix!.id).map((e) => e.type)).toContain("run.start");
    expect(prompt(fix!.id)).toContain("a ci-fixer already ran on it today");
    expect(prompt(fix!.id)).toContain("fix it in this PR");
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "sent to a builder" });
    expect(db.runEvents(fixer!.id).filter((e) => e.type === "blocked.fix")).toHaveLength(1);
  });

  it("starts nothing when the owner answers that card with stop the run", async () => {
    await ready();
    tracker.checks = "red";
    await runs.monitor();
    const [fixer] = db.liveRuns();
    tracker.checks = "green";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});
    tracker.checks = "red";
    await runs.monitor();
    const card = db.openCards()[0]!;
    await runs.answer(card.id, { text: "stop the run" });
    expect(db.liveRuns()).toEqual([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "stop the run" });
  });

  async function endedFixerCard() {
    await ready();
    tracker.checks = "red";
    await runs.monitor();
    const [fixer] = db.liveRuns();
    tracker.checks = "green";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});
    tracker.checks = "red";
    await runs.monitor();
    return { fixer: fixer!, card: db.openCards()[0]! };
  }

  it("starts nothing when the owner answers the card of the ended ci-fixer with carry on", async () => {
    const { card } = await endedFixerCard();
    await runs.answer(card.id, { text: "carry on" });
    expect(db.liveRuns()).toEqual([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "carry on" });
  });

  it("queues the issue the owner wants fixed first from the card of an ended run, and starts no builder", async () => {
    const { fixer, card } = await endedFixerCard();
    await runs.answer(card.id, { text: "fix #9 first" });
    expect(tracker.log).toContain("markReady 9");
    expect(db.liveRuns()).toEqual([]);
    expect(db.runEvents(fixer.id).find((e) => e.type === "fix.first")!.summary).toBe("#9 is queued to build first; this run has ended, pull request #41 waits for it");
    expect(db.runEvents(fixer.id).filter((e) => e.type === "blocked.fix")).toEqual([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered" });
  });

  it("queues the issue the owner wants fixed first and stops the run, whose pull request then waits", async () => {
    await ready();
    tracker.checks = "red";
    await runs.monitor();
    const [fixer] = db.liveRuns();
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "BLOCKED: the test fails on main for a weekday-dependent reason, see #9" });
    const [card] = db.openCards();
    await runs.answer(card!.id, { text: "fix #9 first" });
    expect(tracker.log).toContain("markReady 9");
    expect(db.getRun(fixer!.id)).toMatchObject({ status: "stopped" });
    expect(db.runEvents(fixer!.id).find((e) => e.type === "fix.first")!.summary).toBe("#9 is queued to build first; this run stops, pull request #41 waits for it");
    expect(db.openCards()).toEqual([]);
    expect([fixFirst("fix #616 first"), fixFirst("Fix ENG-12 first, please"), fixFirst("fix it first"), fixFirst("carry it in this PR")]).toEqual(["616", "ENG-12", null, null]);
  });

  it("brings its dead end to the inbox", async () => {
    await ready();
    tracker.checks = "red";
    await runs.monitor();
    const [fixer] = db.liveRuns();
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "BLOCKED: the lint check fails on main too" });
    expect(db.openCards()).toMatchObject([{ kind: "blocked", run_id: fixer!.id, question: "the lint check fails on main too" }]);
  });

  it("stays out when it is turned off, and leaves pending checks alone", async () => {
    await ready();
    tracker.checks = "pending";
    await runs.monitor();
    ciFixer = false;
    tracker.checks = "red";
    tracker.mergeable = false;
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(db.openCards()).toEqual([]);
  });

  it("does not start in a dry run, and starts once the owner goes live", async () => {
    await ready();
    live = false;
    tracker.checks = "red";
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(db.openCards()).toEqual([]);
    expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "ci-fixer")).toEqual([]);
    live = true;
    await runs.monitor();
    expect(db.liveRuns()).toMatchObject([{ role: "ci-fixer", pr: 41 }]);
  });

  it("waits for a free place: two red pull requests and room for one start one ci-fixer, without a card", async () => {
    await ready();
    const other = await runs.start(OTHER, "dispatcher");
    await runs.onHook(other.id, "Stop", { last_assistant_message: "READY PR 42" });
    await runs.answer(db.openCards()[0]!.id, {});
    deps.mayStart = () => db.liveRuns().length < 1;
    tracker.checks = "red";
    await runs.monitor();
    await runs.monitor();
    expect(db.liveRuns()).toMatchObject([{ role: "ci-fixer", issue: "7", pr: 41 }]);
    expect(db.openCards()).toEqual([]);
    expect(db.prRuns("acme/widgets", 42).filter((r) => r.role === "ci-fixer")).toEqual([]);

    await runs.stop(db.liveRuns()[0]!.id);
    await runs.monitor();
    expect(db.liveRuns()).toMatchObject([{ role: "ci-fixer", issue: "8", pr: 42 }]);
  });

  it("does not start when a dispatch takes the last place while the tracker answers", async () => {
    await ready();
    tracker.checks = "red";
    let dispatched = false;
    deps.mayStart = () => !dispatched;
    const issue = tracker.issue;
    tracker.issue = async (n: string) => {
      dispatched = true;
      return issue(n);
    };
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(db.openCards()).toEqual([]);
    expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "ci-fixer")).toEqual([]);
  });

  it("whose session does not start leaves one card with the reason, not a second one", async () => {
    const builder = await ready();
    sessions.start = async () => {
      throw new Error("tmux is not running");
    };
    tracker.checks = "red";
    await runs.monitor();
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    const [card, ...more] = db.openCards();
    expect(more).toEqual([]);
    expect(card).toMatchObject({ kind: "blocked", run_id: builder.id });
    expect(card!.question).toContain("pull request #41 has failing checks, and no ci-fixer started: tmux is not running");
    expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "ci-fixer")).toMatchObject([{ status: "failed" }]);
  });
});

describe("touches", () => {
  it("count what the owner did on a run, not the agent, the dispatcher or the report's acknowledgement", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which path?", options: [{ label: "/health" }, { label: "/healthz" }] }] } });
    await runs.answer(db.openCards()[0]!.id, { option: 0 });
    await runs.reply(run.id, "keep it small");
    await runs.keys(run.id, ["Enter"]);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: need a decision" });
    runs.dismiss(db.openCards()[0]!.id);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});
    expect(db.recentRuns()).toMatchObject([{ id: run.id, touches: 4 }]);
  });

  it("are zero for a run nobody stepped in on", async () => {
    const run = await runs.start(ISSUE, "owner");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.recentRuns()).toMatchObject([{ id: run.id, touches: 0 }]);
  });

  it("per merged pull request include the stop and the retry that led to it", async () => {
    const first = await runs.start(ISSUE, "dispatcher");
    for (let i = 0; i < 3; i++) {
      sessions.alive.set(first.session, { dead: true, exitStatus: 1 });
      await runs.monitor();
    }
    await runs.answer(db.openCards()[0]!.id, { option: 0 });
    const second = db.liveRuns()[0]!;
    await runs.reply(second.id, "use the existing router");
    await runs.onHook(second.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 0, touches: 0 });

    tracker.state = "merged";
    await runs.monitor();
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 1, touches: 2 });
    expect(db.recentRuns().map((r) => [r.id, r.touches])).toEqual(expect.arrayContaining([[first.id, 1], [second.id, 1]]));
  });

  it("are listed per merged pull request, newest first, as the stats count them", async () => {
    const first = await runs.start(ISSUE, "dispatcher");
    await runs.reply(first.id, "use the existing router");
    await runs.onHook(first.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.mergedPrs()).toEqual([]);

    tracker.state = "merged";
    tracker.mergedAt = Date.now() - 86_400_000;
    await runs.monitor();
    expect(db.mergedPrs()).toMatchObject([{ issue: ISSUE.id, pr: 41, run_id: first.id, touches: 1, merged_at: tracker.mergedAt, auto: false }]);
    expect(db.mergedPrs().reduce((n, m) => n + m.touches, 0)).toBe(db.touchStats(7).touches);
  });

  it("per merged pull request cover only the window asked for", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.reply(run.id, "one");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    tracker.state = "merged";
    tracker.mergedAt = Date.now() - 10 * 86_400_000;
    await runs.monitor();
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 0, touches: 0 });
    expect(db.touchStats(30)).toEqual({ days: 30, merged: 1, touches: 1 });
  });

  it("count a stop", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.stop(run.id);
    expect(db.recentRuns()).toMatchObject([{ id: run.id, touches: 1 }]);
  });
});

describe("tokens", () => {
  const SAMPLE = join(import.meta.dirname, "fixtures", "transcript.jsonl");
  /** A copy of the sample transcript the test can grow or cut. */
  const transcript = (text = readFileSync(SAMPLE, "utf8")) => {
    const file = join(mkdtempSync(join(tmpdir(), "shogun-transcript-")), "session.jsonl");
    writeFileSync(file, text);
    return file;
  };
  const tokens = (id: string) => {
    const r = db.getRun(id)!;
    return { input: r.tokens_in, output: r.tokens_out, cacheRead: r.tokens_cache_read, cacheWrite: r.tokens_cache_write, model: r.model };
  };

  it("are summed from the transcript, each message once with its last usage", () => {
    expect(transcriptUsage(SAMPLE)).toEqual({ source: SAMPLE, model: "claude-sample-2", input: 15, output: 100, cacheRead: 2000, cacheWrite: 2300 });
  });

  it("accepts the launched alias when the transcript reports a model in its family", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const file = transcript(readFileSync(SAMPLE, "utf8").replaceAll("claude-sample-2", "claude-sonnet-5-5-20261001"));
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Working." });
    expect(db.runEvents(run.id).filter((e) => e.type === "run.warn")).toEqual([]);
  });

  it("warns once when the transcript reports a different model family", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const file = transcript(readFileSync(SAMPLE, "utf8").replaceAll("claude-sample-2", "claude-opus-5-5-20261001"));
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Working." });
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Working." });
    expect(db.runEvents(run.id).filter((e) => e.type === "run.warn").map((e) => e.summary)).toEqual(["requested model sonnet, transcript reports claude-opus-5-5-20261001"]);
  });

  it("are not counted twice when the transcript is read again", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const file = transcript();
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Looking at the router first." });
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: file, last_assistant_message: "Looking at the router first." });
    expect(tokens(run.id)).toEqual({ input: 15, output: 100, cacheRead: 2000, cacheWrite: 2300, model: "claude-sample-2" });

    const more = { type: "assistant", message: { id: "msg_4", model: "claude-sample-2", usage: { input_tokens: 1, output_tokens: 9, cache_read_input_tokens: 2300, cache_creation_input_tokens: 0 } } };
    writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify(more)}\n`);
    await runs.onHook(run.id, "SessionEnd", { hook_event_name: "SessionEnd", transcript_path: file, reason: "other" });
    expect(tokens(run.id)).toEqual({ input: 16, output: 109, cacheRead: 4300, cacheWrite: 2300, model: "claude-sample-2" });
  });

  it("add up over the sessions of a run, also after it ended", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: transcript(), last_assistant_message: "READY PR 41" });
    expect(status(run.id)).toBe("done");
    await runs.onHook(run.id, "SessionEnd", { hook_event_name: "SessionEnd", transcript_path: transcript(), reason: "other" });
    expect(tokens(run.id)).toMatchObject({ input: 30, output: 200 });
  });

  it("are left as they were when the transcript is missing, and skip a line cut short", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: join(tmpdir(), "no-such-transcript.jsonl"), last_assistant_message: "Working." });
    expect(transcriptUsage(join(tmpdir(), "no-such-transcript.jsonl"))).toBeNull();
    expect(tokens(run.id)).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: null });

    const text = readFileSync(SAMPLE, "utf8").trimEnd();
    const cut = transcript(text.slice(0, text.lastIndexOf("\n") + 40));
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: cut, last_assistant_message: "Working." });
    expect(tokens(run.id)).toEqual({ input: 10, output: 40, cacheRead: 0, cacheWrite: 2000, model: "claude-sample-1" });
  });

  it("are read only at the end of a turn or of the session", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "PreToolUse", { hook_event_name: "PreToolUse", transcript_path: transcript(), tool_name: "Bash", tool_input: { command: "ls" } });
    expect(tokens(run.id).output).toBe(0);
  });

  it("per merged pull request sum every run that led to it", async () => {
    review = true;
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { hook_event_name: "Stop", transcript_path: transcript(), last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "Stop", { hook_event_name: "Stop", transcript_path: transcript(), last_assistant_message: "REVIEW OK" });
    expect(db.tokenStats(7)).toEqual({ days: 7, merged: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

    tracker.state = "merged";
    await runs.monitor();
    expect(db.tokenStats(7)).toEqual({ days: 7, merged: 1, input: 30, output: 200, cacheRead: 4000, cacheWrite: 4600 });
    expect(db.mergedPrs()).toMatchObject([{ pr: 41, input: 30, output: 200, cacheRead: 4000, cacheWrite: 4600 }]);
  });
});

describe("the owner's answer to a report card", () => {
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");
  const says = (id: string, message: string) => runs.onHook(id, "Stop", { last_assistant_message: message });
  /** A builder run that handed pull request 41 over, and the report card it opened. */
  const handed = async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await says(run.id, "READY PR 41");
    return { run: db.getRun(run.id)!, card: db.openCards().find((c) => c.kind === "report")! };
  };
  const events = (id: string, type: string) => db.runEvents(id).filter((e) => e.type === type).map((e) => e.summary);

  it("has the three choices on a hand-over's card", async () => {
    const { card } = await handed();
    expect(card.choices.map((c) => c.label)).toEqual(["send it back to a builder", "read it again", "merge once green"]);
  });

  it("sends it back to a builder on the pull request's branch with the choice", async () => {
    const { run, card } = await handed();
    await runs.answer(card.id, { option: 0 });
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", pr: 41, branch: run.branch, issue: "7" });
    expect(prompt(builder!.id)).toContain("sent pull request #41 back to a builder from its report card");
    expect(prompt(builder!.id)).toContain("end with READY PR 41");
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "sent back to a builder" });
    expect(events(run.id, "report.back")).toEqual([`pull request #41 goes back to a builder · run ${builder!.id}`]);
    expect(events(run.id, "answer")).toEqual(["report: sent back to a builder"]);
    // The issue was claimed once; the builder follows the run that handed it over.
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
  });

  it("sends it back with the owner's words as the builder's note", async () => {
    const { run, card } = await handed();
    await runs.answer(card.id, { text: "Fix it: the membership check must also require the active flag. Add a test for the deactivated case." });
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", pr: 41, branch: run.branch });
    expect(prompt(builder!.id)).toContain("answered: Fix it: the membership check must also require the active flag. Add a test for the deactivated case.");
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "sent back to a builder" });
    expect(events(run.id, "report.back")[0]).toMatch(/^pull request #41 goes back to a builder: Fix it: the membership check/);
  });

  it("starts a builder on words that match no action, rather than losing them", async () => {
    const { card } = await handed();
    await runs.answer(card.id, { text: "The screenshot is not in the description" });
    expect(db.liveRuns()).toMatchObject([{ role: "builder", pr: 41 }]);
    expect(prompt(db.liveRuns()[0]!.id)).toContain("The screenshot is not in the description");
    expect(db.getCard(card.id)!.answer).toBe("sent back to a builder");
  });

  describe("with a reviewer", () => {
    beforeEach(() => {
      review = true;
    });
    /** A pull request the reviewer passed: the builder's run, the reviewer's, and the report card. */
    const reviewed = async (verdict = "REVIEW OK") => {
      const builder = await runs.start(ISSUE, "dispatcher");
      await says(builder.id, "READY PR 41");
      const reviewer = db.liveRuns()[0]!;
      await says(reviewer.id, verdict);
      return { builder, reviewer: db.getRun(reviewer.id)!, card: db.openCards().find((c) => c.kind === "report")! };
    };

    it("reads it again: the after-build roles start on the pull request, and what they said before no longer counts", async () => {
      // One round of changes goes back to a builder; the second is handed to the owner.
      const first = await reviewed("The test asserts nothing.\n\nREVIEW CHANGES: make it assert");
      expect(db.openCards()).toEqual([]);
      const again = db.liveRuns()[0]!;
      await says(again.id, "READY PR 41");
      await says(db.liveRuns()[0]!.id, "Still nothing asserted.\n\nREVIEW CHANGES: assert the body");
      const card = db.openCards().find((c) => c.kind === "report")!;
      const reviewer = db.prRuns("acme/widgets", 41).filter((r) => r.role === "reviewer").at(-1)!;
      expect(runs.reviewOf(41)).toMatchObject({ verdict: "changes" });
      await runs.answer(card.id, { option: 1 });
      const [reader] = db.liveRuns();
      expect(reader).toMatchObject({ role: "reviewer", pr: 41, branch: first.builder.branch });
      expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "read again" });
      expect(events(reviewer.id, "merge.reread")).toEqual(["pull request #41 is read again: the owner asked for it"]);
      expect(events(reviewer.id, "review.start")).toEqual([`pull request #41 goes to reviewer (the owner asked) · run ${reader!.id}`]);
      expect(runs.reviewOf(41)).toMatchObject({ verdict: "ok", reread: true });
      await says(reader!.id, "REVIEW OK");
      expect(runs.reviewOf(41)).toEqual({ verdict: "ok", reason: null });
    });

    it("keeps the changes verdict and the card when every re-review launch fails", async () => {
      await reviewed("REVIEW CHANGES: the test asserts nothing");
      await says(db.liveRuns()[0]!.id, "READY PR 41");
      await says(db.liveRuns()[0]!.id, "REVIEW CHANGES: the test still asserts nothing");
      const card = db.openCards().find((c) => c.kind === "report")!;
      const previous = runs.reviewOf(41);
      expect(previous.verdict).toBe("changes");
      workspace.prepare = async (_n, _branch, readOnly) => {
        if (readOnly) throw new Error("git worktree add: no space left");
        return workspace.dirOf("7");
      };

      await expect(runs.answer(card.id, { option: 1 })).rejects.toThrow("no reader started");
      expect(db.getCard(card.id)!.status).toBe("open");
      expect(db.liveRuns()).toEqual([]);
      expect(runs.reviewOf(41)).toEqual(previous);
    });

    it("does not read it again while a run is working on it", async () => {
      const { builder, card } = await reviewed();
      await runs.start(OTHER, "dispatcher");
      db.updateRun(db.liveRuns()[0]!.id, { pr: 41 });
      await expect(runs.answer(card.id, { option: 1 })).rejects.toThrow("pull request #41 was not touched: a builder run is working on it");
      expect(db.getCard(card.id)!.status).toBe("open");
      expect(events(builder.id, "report.back")).toEqual([]);
    });

    it("says so, and keeps the card, when no role reads pull requests", async () => {
      const { card } = await reviewed();
      review = false;
      await expect(runs.answer(card.id, { option: 1 })).rejects.toThrow("no role reads pull requests");
      expect(db.getCard(card.id)!.status).toBe("open");
      expect(db.liveRuns()).toEqual([]);
    });

    it("reads it again and merges once green, in that order, from words that ask both", async () => {
      const { reviewer, card } = await reviewed();
      tracker.checks = "pending";
      await runs.answer(card.id, { text: "The screenshot is done in commit abc1234. Re-review the PR and merge it once it is green." });
      const [reader] = db.liveRuns();
      expect(reader).toMatchObject({ role: "reviewer", pr: 41 });
      // The card is folded under queued, not closed: it is the owner's question again if the merge does not go through.
      expect(db.getCard(card.id)).toMatchObject({ status: "open", snoozed_until: MERGE_QUEUED });
      expect(db.openCards()).toEqual([]);
      expect(db.runEvents(reviewer.id).find((e) => e.type === "answer")!.summary).toBe("report: read again, then merge queued; the card waits under queued");
      const types = db.runEvents(reviewer.id).map((e) => e.type).reverse();
      expect(types.indexOf("merge.reread")).toBeLessThan(types.indexOf("review.start"));
      expect(types.indexOf("review.start")).toBeLessThan(types.indexOf("merge.queued"));
      expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
      // The reader passes it and its checks turn green: the queued merge goes in.
      await says(reader!.id, "REVIEW OK");
      tracker.checks = "green";
      await runs.monitor();
      expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 1f3a9c0"]);
    });

    it("does not merge after a re-review that asks for changes, and brings the card back", async () => {
      // One round of changes went back to a builder already, so this re-review's changes start no builder.
      await reviewed("REVIEW CHANGES: make it assert");
      await says(db.liveRuns()[0]!.id, "READY PR 41");
      await says(db.liveRuns()[0]!.id, "Still nothing asserted.\n\nREVIEW CHANGES: assert the body");
      const card = db.openCards().find((c) => c.kind === "report")!;
      tracker.checks = "pending";
      await runs.answer(card.id, { text: "Re-review the PR and merge it once it is green." });
      const [reader] = db.liveRuns();
      await says(reader!.id, "REVIEW CHANGES: it deletes the table");
      expect(db.liveRuns()).toEqual([]);
      tracker.checks = "green";
      await runs.monitor();
      expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
      const failed = db.prRuns("acme/widgets", 41).flatMap((r) => events(r.id, "merge.failed"));
      expect(failed).toEqual(["pull request #41 was not merged: the re-review asks for changes: it deletes the table"]);
      // The queued merge is dropped: the owner's question is back in the inbox.
      expect(db.getCard(card.id)).toMatchObject({ status: "open", snoozed_until: null });
      expect(db.openCards().some((c) => c.id === card.id)).toBe(true);
    });

    it("merges once green a merge the owner queued after a finished re-review that asked for changes", async () => {
      await reviewed("REVIEW CHANGES: make it assert");
      await says(db.liveRuns()[0]!.id, "READY PR 41");
      await says(db.liveRuns()[0]!.id, "Still nothing asserted.\n\nREVIEW CHANGES: assert the body");
      await runs.answer(db.openCards().find((c) => c.kind === "report")!.id, { option: 1 });
      await says(db.liveRuns()[0]!.id, "REVIEW CHANGES: it deletes the table");
      expect(db.liveRuns()).toEqual([]);
      expect(runs.reviewOf(41)).toMatchObject({ verdict: "changes" });
      // The owner saw that verdict and merges anyway, while the checks run: no reader is at work, so nothing holds the merge.
      const card = db.openCards().find((c) => c.kind === "report")!;
      tracker.checks = "pending";
      await runs.answer(card.id, { text: "merge once green" });
      expect(db.getCard(card.id)).toMatchObject({ status: "open", snoozed_until: MERGE_QUEUED });
      tracker.checks = "green";
      await runs.monitor();
      expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 41 squash 1f3a9c0"]);
      expect(db.prRuns("acme/widgets", 41).flatMap((r) => events(r.id, "merge.failed"))).toEqual([]);
    });

    /** The queued merge is dropped and the card is back in the inbox, whatever the role of the run that handed the pull request over. */
    const droppedAfterChanges = async (cardId: number) => {
      tracker.checks = "pending";
      await runs.answer(cardId, { text: "Re-review it and merge it once it is green." });
      const [reader] = db.liveRuns();
      expect(reader).toMatchObject({ role: "reviewer", pr: 41 });
      expect(db.getCard(cardId)).toMatchObject({ status: "open", snoozed_until: MERGE_QUEUED });
      await says(reader!.id, "REVIEW CHANGES: it deletes the table");
      expect(db.liveRuns()).toEqual([]);
      tracker.checks = "green";
      await runs.monitor();
      expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
      const failed = db.prRuns("acme/widgets", 41).flatMap((r) => events(r.id, "merge.failed"));
      expect(failed).toEqual(["pull request #41 was not merged: the re-review asks for changes: it deletes the table"]);
      expect(db.getCard(cardId)).toMatchObject({ status: "open", snoozed_until: null });
      expect(db.openCards().some((c) => c.id === cardId)).toBe(true);
    };

    it("does not merge after a re-review that asks for changes when the card is a ci-fixer's, whose push was not read again", async () => {
      reviewRounds = 0;
      review = false;
      const builder = await runs.start(ISSUE, "dispatcher");
      await says(builder.id, "READY PR 41");
      await runs.answer(db.openCards()[0]!.id, {});
      tracker.checks = "red";
      await runs.monitor();
      await runs.monitor();
      const fixer = db.liveRuns()[0]!;
      expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41 });
      tracker.checks = "green";
      await says(fixer.id, "Fixed the test.\n\nREADY PR 41");
      expect(db.getRun(fixer.id)).toMatchObject({ status: "done", outcome: "ready" });
      const card = db.openCards().find((c) => c.kind === "report")!;
      expect(card.run_id).toBe(fixer.id);
      review = true;
      await droppedAfterChanges(card.id);
      expect(events(fixer.id, "merge.reread")).toEqual(["pull request #41 is read again: the owner asked for it"]);
    });

    it("does not merge after a re-review that asks for changes when the card is a builder's that was handed over unreviewed", async () => {
      reviewRounds = 0;
      let broken = true;
      const prepare = workspace.prepare;
      workspace.prepare = async (n, b, readOnly, runId) => {
        if (readOnly && broken) throw new Error("git worktree add: no space left");
        return prepare(n, b, readOnly, runId);
      };
      const builder = await runs.start(ISSUE, "dispatcher");
      await says(builder.id, "READY PR 41");
      expect(db.runEvents(builder.id).some((e) => e.type === "review.skipped")).toBe(true);
      const card = db.openCards().find((c) => c.kind === "report")!;
      expect(card.run_id).toBe(builder.id);
      broken = false;
      await droppedAfterChanges(card.id);
      expect(events(builder.id, "merge.reread")).toEqual(["pull request #41 is read again: the owner asked for it"]);
    });

    it("keeps the card and starts nothing when the checks are red and the words ask a re-review and a merge", async () => {
      const { card } = await reviewed();
      tracker.checks = "red";
      await expect(runs.answer(card.id, { text: "Re-review it and merge it" })).rejects.toThrow("its checks are red");
      expect(db.getCard(card.id)!.status).toBe("open");
      expect(db.liveRuns()).toEqual([]);
    });
  });

  it("merges once green: now when it is green, queued when its checks run", async () => {
    const { run, card } = await handed();
    await runs.answer(card.id, { option: 2 });
    expect(tracker.log).toContain("merge 41 squash 1f3a9c0");
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "merged by the owner" });
    expect(db.getRun(run.id)!.merged_at).toBeTypeOf("number");
    expect(events(run.id, "pr.merged")).toHaveLength(1);
    expect(db.liveRuns()).toEqual([]);

    tracker.log.length = 0;
    const second = await runs.start(OTHER, "dispatcher");
    await says(second.id, "READY PR 42");
    tracker.checks = "pending";
    const queued = db.openCards().find((c) => c.kind === "report")!;
    await runs.answer(queued.id, { text: "merge once green" });
    // Folded under queued, not closed, as the Merge page's click leaves it.
    expect(db.getCard(queued.id)).toMatchObject({ status: "open", snoozed_until: MERGE_QUEUED });
    expect(db.openCards()).toEqual([]);
    expect(events(second.id, "merge.queued")).toHaveLength(1);
    expect(events(second.id, "answer")).toEqual(["report: merge queued; the card waits under queued"]);
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
  });

  it("brings the card back when a merge queued from it does not go through", async () => {
    const { run, card } = await handed();
    tracker.checks = "pending";
    await runs.answer(card.id, { option: 2 });
    expect(db.openCards()).toEqual([]);
    tracker.checks = "red";
    await runs.monitor();
    expect(events(run.id, "card.back")).toHaveLength(1);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", snoozed_until: null });
    expect(db.openCards().map((c) => c.id)).toContain(card.id);
  });

  it("sends it back, merging nothing, when the words ask for work as well as a merge", async () => {
    const { run, card } = await handed();
    await runs.answer(card.id, { text: "Add a test for the deactivated case, then merge it" });
    expect(db.liveRuns()).toMatchObject([{ role: "builder", pr: 41, branch: run.branch }]);
    expect(prompt(db.liveRuns()[0]!.id)).toContain("Add a test for the deactivated case, then merge it");
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "sent back to a builder" });
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    expect(events(run.id, "pr.merged")).toEqual([]);
  });

  it("refuses a merge of a red pull request, keeps the card and starts nothing", async () => {
    const { card } = await handed();
    tracker.checks = "red";
    await expect(runs.answer(card.id, { option: 2 })).rejects.toThrow("its checks are red");
    expect(db.getCard(card.id)!.status).toBe("open");
    expect(db.liveRuns()).toEqual([]);
  });

  it.each(["merged", "closed"] as const)("closes the card and starts nothing when the pull request %s meanwhile", async (state) => {
    const { run, card } = await handed();
    tracker.state = state;
    const answers = [{ option: 0 }, { option: 1 }, { option: 2 }, { text: "Fix it: add a test" }];
    for (const [i, answer] of answers.entries()) {
      // A later card on the run replaces the one before it, so each is answered in turn.
      if (i) db.openCard({ project: "acme/widgets", run_id: run.id, kind: "report", question: "again", choices: REPORT_CHOICES, status: "open" });
      const open = db.openCards().find((c) => c.kind === "report")!;
      await runs.answer(open.id, answer);
      expect(db.getCard(open.id)).toMatchObject({ status: "answered", answer: state });
    }
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    expect(events(run.id, "report.moot")).toHaveLength(4);
  });

  it("only closes the card on a dismiss, as before", async () => {
    const { run, card } = await handed();
    await runs.answer(card.id, {});
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "acknowledged" });
    expect(db.liveRuns()).toEqual([]);
    expect(events(run.id, "report.back")).toEqual([]);
  });

  it("says the code host did not answer, and keeps the card", async () => {
    const { card } = await handed();
    tracker.silent = true;
    await expect(runs.answer(card.id, { option: 0 })).rejects.toThrow("the code host did not answer");
    expect(db.getCard(card.id)!.status).toBe("open");
    expect(db.liveRuns()).toEqual([]);
  });
});

describe("the owner's merge", () => {
  /** A builder run that handed pull request 41 over, as the Merge page lists it. */
  const handed = async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    return db.getRun(run.id)!;
  };
  const merges = () => tracker.log.filter((l) => l.startsWith("merge "));

  it("lists a handed-over pull request with its review, checks, conflicts, hold label and what auto-merge does", async () => {
    const run = await handed();
    tracker.held = true;
    expect(await runs.mergeQueue()).toMatchObject([{ issue: "7", run: run.id, pr: 41, prUrl: "https://github.com/acme/widgets/pull/41", review: { verdict: "none" }, checks: "green", mergeable: true, held: true, auto: "auto-merge is off", refused: null }]);
    merge = { auto: true, method: "squash" };
    expect((await runs.mergeQueue())[0]!.auto).toBe("auto-merge takes only what a reviewer passed");
  });

  it("gives the reviewer's verdict, and why auto-merge left a passed one to the owner", async () => {
    review = true;
    merge = { auto: true, method: "squash" };
    tracker.held = true;
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.onHook(db.liveRuns()[0]!.id, "Stop", { last_assistant_message: "Read the diff.\n\nREVIEW OK" });
    expect(await runs.mergeQueue()).toMatchObject([{ role: "reviewer", review: { verdict: "ok", reason: null }, auto: "auto-merge leaves it to you: it carries the hold label", refused: null }]);
  });

  it("says why the button cannot merge a red pull request, and leaves it to queue a conflicting or pending one", async () => {
    await handed();
    tracker.checks = "red";
    expect((await runs.mergeQueue())[0]!.refused).toBe("its checks are red");
    tracker.checks = "pending";
    expect((await runs.mergeQueue())[0]!.refused).toBeNull();
    tracker.checks = "green";
    tracker.mergeable = false;
    expect((await runs.mergeQueue())[0]).toMatchObject({ refused: null, queued: false });
    tracker.silent = true;
    expect((await runs.mergeQueue())[0]).toMatchObject({ refused: "the code host did not answer", checks: null });
  });

  it("merges a green pull request on the owner's click and closes its cards as an auto-merge does", async () => {
    merge.method = "rebase";
    const run = await handed();
    expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["report"]);
    tracker.head = "9b2e7d4";
    await runs.mergeByOwner(41);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41", "merge 41 rebase 9b2e7d4", "merged 7 41"]);
    expect(db.getRun(run.id)!.merged_at).toBeTypeOf("number");
    expect(db.openCards()).toEqual([]);
    const event = db.runEvents(run.id).find((e) => e.type === "pr.merged")!;
    expect(event).toMatchObject({ actor: "owner" });
    expect(event.summary).toBe("pull request #41 merged (rebase) by the owner, green, no conflicts");
    expect(await runs.mergeQueue()).toEqual([]);
    expect(db.touchStats(7)).toEqual({ days: 7, merged: 1, touches: 0 });
    // The owner merged it: not one shogun-flow merged on its own.
    expect(db.autoMerged(7)).toBe(0);
  });

  it("marks a draft ready on the owner's click, with an event, and says draft on the merge queue", async () => {
    const run = await handed();
    tracker.draft = true;
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, draft: true, refused: null }]);
    await runs.mergeByOwner(41);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41", "ready 41", "merge 41 squash 1f3a9c0", "merged 7 41"]);
    expect(db.runEvents(run.id).find((e) => e.type === "pr.ready")).toMatchObject({ actor: "owner", summary: "pull request #41 was a draft: marked ready for review before the merge" });
  });

  it("merges one the hold label or a missing review keeps from auto-merge", async () => {
    await handed();
    tracker.held = true;
    await runs.mergeByOwner(41);
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
  });

  it("merges without checks in a repository without CI and says why on the merge queue", async () => {
    await handed();
    tracker.checks = "none";
    expect(await runs.mergeQueue()).toMatchObject([{ checks: "none", noChecks: "no checks in this repository", refused: null }]);
    expect(await runs.mergeByOwner(41)).toBe("merged");
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
  });

  it("waits for CI to start on the current head, then lets the owner merge if no checks ran", async () => {
    await handed();
    tracker.checks = "none";
    tracker.runsChecks = true;
    tracker.headAt = Date.now();
    expect(await runs.mergeQueue()).toMatchObject([{ refused: "it has no checks", noChecks: null }]);
    await expect(runs.mergeByOwner(41)).rejects.toThrow("it has no checks");
    expect(merges()).toEqual([]);
    vi.setSystemTime(tracker.headAt + NO_CHECKS_MS);
    expect(await runs.mergeQueue()).toMatchObject([{ refused: null, noChecks: "no checks ran" }]);
    expect(await runs.mergeByOwner(41)).toBe("merged");
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
  });

  it("does not merge red or pending checks even without CI", async () => {
    await handed();
    tracker.checks = "red";
    await expect(runs.mergeByOwner(41)).rejects.toThrow("its checks are red");
    tracker.checks = "pending";
    expect(await runs.mergeByOwner(41)).toBe("queued");
    await runs.monitor();
    expect(merges()).toEqual([]);
  });

  it("finishes a queued owner merge when checks disappear in a repository without CI", async () => {
    await handed();
    tracker.checks = "pending";
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.checks = "none";
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
  });

  it("keeps a queued owner merge waiting through the CI grace period", async () => {
    await handed();
    tracker.runsChecks = true;
    tracker.headAt = Date.now();
    tracker.checks = "pending";
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.checks = "none";
    await runs.monitor();
    expect(merges()).toEqual([]);
    expect(await runs.mergeQueue()).toMatchObject([{ queued: true, refused: "it has no checks" }]);
    vi.setSystemTime(tracker.headAt + NO_CHECKS_MS);
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
  });

  it("refuses a red pull request with the reason, and a conflicting one no ci-fixer can resolve, and merges nothing", async () => {
    const run = await handed();
    tracker.checks = "red";
    await expect(runs.mergeByOwner(41)).rejects.toThrow("pull request #41 was not merged: its checks are red");
    tracker.checks = "green";
    tracker.mergeable = false;
    ciFixer = false;
    await expect(runs.mergeByOwner(41)).rejects.toThrow("pull request #41 was not merged: it conflicts with its base branch, and no ci-fixer can resolve it now");
    expect(merges()).toEqual([]);
    expect(db.getRun(run.id)!.merged_at).toBeNull();
    expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["report"]);
    expect(db.runEvents(run.id).filter((e) => e.type === "merge.refused")).toHaveLength(2);
  });

  it("queues the owner's click on a pull request whose checks still run, and merges it once green", async () => {
    const run = await handed();
    tracker.checks = "pending";
    expect(await runs.mergeByOwner(41)).toBe("queued");
    expect(db.runEvents(run.id).findLast((e) => e.type === "merge.queued")!.summary).toBe("pull request #41 waits to merge: its checks are running; it merges as soon as it's up to date and green");
    expect(await runs.mergeQueue()).toMatchObject([{ refused: null, queued: true, doing: "waiting for checks · it merges as soon as it's up to date and green" }]);
    await runs.monitor();
    expect(merges()).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(db.runEvents(run.id).findLast((e) => e.type === "pr.merged")!.summary).toBe("pull request #41 merged (squash) by the owner, green, no conflicts, once it was up to date and green");
    // Its card, folded while queued, is closed with the merge.
    expect(db.openCards()).toEqual([]);
    expect(db.snoozedCards()).toEqual([]);
  });

  it("folds a queued merge's card out of every count, and brings it back as a question when the merge does not go through", async () => {
    const run = await handed();
    tracker.checks = "pending";
    expect(await runs.mergeByOwner(41)).toBe("queued");
    // No question: the owner already said merge. Out of the inbox and every count, under queued.
    expect(db.openCards()).toEqual([]);
    expect(db.snoozedCards()).toMatchObject([{ kind: "report", run_id: run.id, snoozed_until: MERGE_QUEUED }]);
    expect(db.runEvents(run.id).findLast((e) => e.type === "card.queued")!.summary).toBe("pull request #41 merges once it is up to date and green: its card waits under queued");
    // While its checks run it stays queued: the follow's hold does not take it over.
    await runs.monitor();
    expect(db.snoozedCards()).toMatchObject([{ snoozed_until: MERGE_QUEUED }]);
    // Green, but the code host refuses the merge: the card is back as a question.
    tracker.checks = "green";
    tracker.refuses = "head commit changed";
    await runs.monitor();
    expect(merges()).toEqual([]);
    expect(db.runEvents(run.id).findLast((e) => e.type === "merge.failed")!.summary).toBe("pull request #41 was not merged: head commit changed");
    expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["report"]);
    expect(db.snoozedCards()).toEqual([]);
    expect(db.runEvents(run.id).findLast((e) => e.type === "card.back")!.summary).toBe("pull request #41's queued merge did not go through: its card is back");
  });

  it("takes a queued merge's card out of the queued fold when its checks turn red", async () => {
    const run = await handed();
    tracker.checks = "pending";
    await runs.mergeByOwner(41);
    expect(db.openCards()).toEqual([]);
    tracker.checks = "red";
    await runs.monitor();
    expect(db.runEvents(run.id).some((e) => e.type === "merge.red")).toBe(true);
    expect([...db.openCards(run.id), ...db.snoozedCards()].map((c) => c.snoozed_until ?? null)).not.toContain(MERGE_QUEUED);
  });

  it("queues the owner's click on a conflicting pull request: the ci-fixer resolves it, and it merges once green and up to date", async () => {
    const run = await handed();
    tracker.mergeable = false;
    expect(await runs.mergeByOwner(41)).toBe("queued");
    const fixer = db.liveRuns()[0]!;
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41 });
    expect(await runs.mergeQueue()).toMatchObject([{ refused: null, queued: true, doing: "conflict: the ci-fixer is at work · it merges as soon as it's up to date and green" }]);
    // While the ci-fixer works, the merge waits.
    await runs.monitor();
    expect(merges()).toEqual([]);
    tracker.mergeable = true;
    tracker.heads.set(41, "7d8e9f0");
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "READY PR 41" });
    // Its new hand-over is no question: the owner's merge is still queued.
    expect(db.openCards()).toEqual([]);
    expect(db.snoozedCards().filter((c) => c.run_id === fixer.id).map((c) => [c.kind, c.snoozed_until])).toEqual([["report", MERGE_QUEUED]]);
    // Its base moved meanwhile: it is updated first, and merges once green on the update.
    tracker.behindBase.add(41);
    tracker.checks = "pending";
    await runs.monitor();
    expect(merges()).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    expect(tracker.log).toContain("update 41 7d8e9f0");
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 5a6b7c8"]);
    expect(db.getRun(run.id)!.merged_at).toBeTypeOf("number");
    expect(db.openCards()).toEqual([]);
  });

  it("says why when the code host refuses, and keeps the pull request waiting", async () => {
    const run = await handed();
    tracker.refuses = "head commit changed";
    await expect(runs.mergeByOwner(41)).rejects.toThrow("pull request #41 was not merged: head commit changed");
    expect(db.getRun(run.id)!.merged_at).toBeNull();
    expect(db.runEvents(run.id).some((e) => e.type === "merge.failed")).toBe(true);
    expect(await runs.mergeQueue()).toHaveLength(1);
  });

  it("updates a clean branch behind its base on the owner's click and merges it once its checks pass on the update", async () => {
    const run = await handed();
    tracker.behindBase.add(41);
    expect(await runs.mergeByOwner(41)).toBe("updating");
    expect(merges()).toEqual([]);
    expect(tracker.log).toContain("update 41 1f3a9c0");
    expect(runs.mergeLineView()).toMatchObject([{ place: null, pr: 41, state: "checks", text: "updating to main · checks running" }]);
    expect(await runs.mergeQueue()).toMatchObject([{ refused: null, queued: true, doing: "updating to main · checks running · it merges as soon as it's up to date and green" }]);
    // A second click does not update it again.
    expect(await runs.mergeByOwner(41)).toBe("queued");
    expect(tracker.log.filter((l) => l.startsWith("update "))).toHaveLength(1);
    tracker.checks = "pending";
    await runs.monitor();
    expect(merges()).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 5a6b7c8"]);
    expect(db.getRun(run.id)!.merged_at).toBeTypeOf("number");
    expect(db.runEvents(run.id).findLast((e) => e.type === "pr.merged")!.summary).toBe("pull request #41 merged (squash) by the owner, green, no conflicts, once its checks passed on the update with main");
    expect(runs.mergeLineView()).toEqual([]);
  });

  it("gives what the owner merges to the ci-fixer when it turns red once updated, and merges nothing", async () => {
    const run = await handed();
    tracker.behindBase.add(41);
    await runs.mergeByOwner(41);
    tracker.checks = "red";
    await runs.monitor();
    expect(merges()).toEqual([]);
    expect(db.getRun(run.id)!.merged_at).toBeNull();
    expect(db.runEvents(run.id).findLast((e) => e.type === "merge.red")!.summary).toBe("pull request #41 was not merged: its checks fail once updated with main; it goes to the ci-fixer");
    expect(db.liveRuns()).toMatchObject([{ role: "ci-fixer", pr: 41 }]);
    expect(runs.mergeLineView()).toEqual([]);
  });

  it("refuses a pull request that is not waiting for the owner", async () => {
    await expect(runs.mergeByOwner(42)).rejects.toThrow("pull request #42 is not waiting for you");
    expect(merges()).toEqual([]);
  });
});

describe("a pull request waiting for the owner", () => {
  /** A reviewed pull request kept for the owner: it changes the agents' own setup, so auto-merge leaves it. */
  const kept = async () => {
    review = true;
    merge = { auto: true, method: "squash" };
    tracker.files = ["src/health.ts", ".github/workflows/ci.yml"];
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "Stop", { last_assistant_message: "REVIEW OK" });
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: reviewer.id }]);
    return db.getRun(reviewer.id)!;
  };
  const merges = () => tracker.log.filter((l) => l.startsWith("merge "));

  it("that conflicts goes to the ci-fixer at once, then a reviewer, and the owner's queued merge happens once green and up to date", async () => {
    const reviewer = await kept();
    tracker.mergeable = false;
    // Every place is taken: a conflict does not wait for one.
    deps.mayStart = () => false;
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41, branch: reviewer.branch });
    expect(readFileSync(join(deps.dataDir, "runs", fixer.id, "prompt.txt"), "utf8")).toContain("Pull request #41 waits for the owner, but it no longer merges cleanly with main");
    expect(db.runEvents(reviewer.id).findLast((e) => e.type === "merge.conflict")!.summary).toBe(`pull request #41 waits for the owner and conflicts with main: ci-fixer resolves it · run ${fixer.id}`);
    // The owner's card waits aside while the ci-fixer works; the Merge page says what is being done.
    expect(db.openCards()).toEqual([]);
    expect(db.snoozedCards()).toMatchObject([{ kind: "report", run_id: reviewer.id, snoozed_until: HELD }]);
    expect(runs.mergeLineView()).toMatchObject([{ place: null, pr: 41, state: "conflict", text: "conflict: the ci-fixer is at work" }]);
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, refused: null, queued: false, doing: "conflict: the ci-fixer is at work" }]);
    // The owner presses merge meanwhile: it is queued.
    expect(await runs.mergeByOwner(41)).toBe("queued");
    await runs.monitor();
    expect(db.liveRuns()).toHaveLength(1);
    // The ci-fixer pushes the resolution: a reviewer reads it again.
    tracker.mergeable = true;
    tracker.heads.set(41, "7d8e9f0");
    workspace.at = "7d8e9f0";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Merged main, kept both.\n\nREADY PR 41" });
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41, head: "7d8e9f0" });
    tracker.checks = "pending";
    await runs.onHook(again.id, "Stop", { last_assistant_message: "REVIEW OK" });
    // Auto-merge waits for its checks, then leaves it to the owner again: one card still, the new hand-over's.
    await runs.monitor();
    expect(merges()).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    expect(db.snoozedCards().filter((c) => c.run_id === again.id)).toMatchObject([{ kind: "report", snoozed_until: MERGE_QUEUED }]);
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 7d8e9f0"]);
    expect(db.getRun(again.id)!.merged_at).toBeTypeOf("number");
    expect(db.openCards()).toEqual([]);
  });

  it("is read by a reviewer, then merged once green, though an idle ci-fixer that already ended ready on it waits on the owner", async () => {
    await kept();
    tracker.mergeable = false;
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41 });
    expect(await runs.mergeByOwner(41)).toBe("queued");
    // The ci-fixer resolves it and ends ready while the checks run; then the session idles on the owner's reply.
    tracker.mergeable = true;
    tracker.checks = "pending";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Merged main, kept both.\n\nREADY PR 41" });
    expect(db.getRun(fixer.id)!.status).toBe("checking");
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Nothing more to do on my side." });
    expect(db.getRun(fixer.id)!.status).toBe("idle");
    await runs.monitor();
    expect(merges()).toEqual([]);
    tracker.checks = "green";
    await runs.monitor();
    // The conflict resolution is read before anything merges: the fixer's hand-over is finished, and the merge waits for the reviewer.
    expect(merges()).toEqual([]);
    expect(db.getRun(fixer.id)).toMatchObject({ status: "done", outcome: "review" });
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41 });
    expect(db.runEvents(fixer.id).findLast((e) => e.type === "review.start")!.summary).toContain(`run ${again.id}`);
    await runs.monitor();
    expect(merges()).toEqual([]);
    await runs.onHook(again.id, "Stop", { last_assistant_message: "REVIEW OK" });
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(db.runEvents(again.id).findLast((e) => e.type === "pr.merged")!.summary).toContain("pull request #41 merged (squash) by the owner");
  });

  it("keeps a queued merge while an idle ci-fixer that ended ready has red checks", async () => {
    const reviewer = await kept();
    tracker.mergeable = false;
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.mergeable = true;
    tracker.checks = "pending";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Waiting for the owner." });
    expect(db.getRun(fixer.id)!.status).toBe("idle");
    tracker.checks = "red";
    await runs.monitor();
    expect(merges()).toEqual([]);
    expect(db.runEvents(reviewer.id).some((e) => e.type === "merge.red")).toBe(false);
    expect(db.runEvents(reviewer.id).some((e) => e.type === "card.back")).toBe(false);
    expect(db.snoozedCards()).toMatchObject([{ kind: "report", run_id: reviewer.id, snoozed_until: MERGE_QUEUED }]);
    expect(db.getRun(fixer.id)!.status).toBe("idle");
  });

  it("keeps waiting for a ci-fixer that has not ended ready on it", async () => {
    await kept();
    tracker.mergeable = false;
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.mergeable = true;
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Which side should win in health.ts?" });
    expect(db.getRun(fixer.id)!.status).toBe("idle");
    await runs.monitor();
    expect(merges()).toEqual([]);
  });

  it("keeps waiting while a ci-fixer is held on a permission mid-turn after ending ready", async () => {
    await kept();
    tracker.mergeable = false;
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.mergeable = true;
    tracker.checks = "pending";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Waiting for your reply." });
    await runs.onHook(fixer.id, "PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } });
    sessions.screen = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n";
    await runs.onHook(fixer.id, "Notification", { message: "Claude needs your permission to use Bash" });
    expect(db.getRun(fixer.id)!.status).toBe("waiting");
    tracker.checks = "green";
    await runs.monitor();
    expect(merges()).toEqual([]);
  });

  it("keeps waiting when a ci-fixer ends blocked after an earlier ready outcome", async () => {
    await kept();
    tracker.mergeable = false;
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.mergeable = true;
    tracker.checks = "pending";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "BLOCKED: I need the owner to decide which fix to keep" });
    expect(db.getRun(fixer.id)!.status).toBe("idle");
    expect(db.openCards()).toMatchObject([{ kind: "blocked", run_id: fixer.id }]);
    tracker.checks = "green";
    await runs.monitor();
    expect(merges()).toEqual([]);
  });

  it("is updated when its base moves, and keeps its review when the update touches none of its files", async () => {
    const reviewer = await kept();
    tracker.behindBase.add(41);
    await runs.monitor();
    expect(tracker.log).toContain("update 41 1f3a9c0");
    expect(db.runEvents(reviewer.id).findLast((e) => e.type === "merge.update")!.summary).toBe("pull request #41 waits for the owner and is behind main: its branch is updated with main, a merge, no force-push");
    expect(runs.mergeLineView()).toMatchObject([{ place: null, pr: 41, state: "updating", text: "updating to main" }]);
    expect((await runs.mergeQueue())[0]!.doing).toBe("updating to main");
    await runs.monitor();
    expect(tracker.log).toContain("touched 41 1f3a9c0...5a6b7c8");
    expect(db.runEvents(reviewer.id).findLast((e) => e.type === "merge.updated")!.summary).toBe("pull request #41 was updated with main; no file it changes moved, so the review still holds");
    expect(db.liveRuns()).toEqual([]);
    expect(runs.mergeLineView()).toEqual([]);
    expect(merges()).toEqual([]);
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: reviewer.id }]);
  });

  it("sets its card aside while its branch is updated and its checks run, and brings it back once it can be merged", async () => {
    const reviewer = await kept();
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: reviewer.id }]);
    tracker.behindBase.add(41);
    await runs.monitor();
    // Being updated: nothing to click, out of the inbox and every count, said in the snoozed fold.
    expect(db.openCards()).toEqual([]);
    expect(db.snoozedCards()).toMatchObject([{ kind: "report", snoozed_until: HELD }]);
    tracker.checks = "pending";
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    // Green and up to date: back, with no wake-up sent to the phone.
    tracker.checks = "green";
    await runs.monitor();
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: reviewer.id, snoozed_until: null }]);
    expect(db.runEvents(reviewer.id).filter((e) => e.type === "card.held" || e.type === "card.back").map((e) => e.type).sort()).toEqual(["card.back", "card.held"]);
    expect(db.wakeSnoozed()).toEqual([]);
  });

  it("is still reviewed once updated with its base without touching its files, and says what changed after", async () => {
    const reviewer = await kept();
    tracker.behindBase.add(41);
    await runs.monitor();
    await runs.monitor();
    expect(db.getRun(reviewer.id)!.head).toBe("5a6b7c8");
    const [item] = await runs.mergeQueue();
    expect(item!.review).toEqual({ verdict: "ok", reason: null, updated: "main", changed: null });
    expect(item!.doing).toBeNull();
    expect(item!.auto).toBe("auto-merge leaves it to you: it changes the agents' own setup: .github/workflows/ci.yml");
    // Commits pushed after the review: the card says so instead of the update.
    tracker.heads.set(41, "7d8e9f0");
    expect(await runs.mergeQueue()).toMatchObject([{ review: { verdict: "ok", updated: null, changed: "new commits pushed" }, auto: "auto-merge leaves it to you: it changed after the review: new commits pushed" }]);
  });

  it("is read again when an update touches its files", async () => {
    const reviewer = await kept();
    tracker.behindBase.add(41);
    tracker.touches = ["src/health.ts"];
    await runs.monitor();
    workspace.at = "5a6b7c8";
    await runs.monitor();
    expect(db.runEvents(reviewer.id).findLast((e) => e.type === "merge.reread")!.summary).toBe("pull request #41 waits for the owner and was updated with main, and it changes src/health.ts, which the pull request changes too: it is read again");
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41, head: "5a6b7c8" });
    await runs.onHook(again.id, "Stop", { last_assistant_message: "REVIEW OK" });
    expect(merges()).toEqual([]);
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: again.id }]);
  });

  it("waits for a free place to be read again, and the owner's merge waits for the reading", async () => {
    const reviewer = await kept();
    tracker.behindBase.add(41);
    tracker.touches = ["src/health.ts"];
    await runs.monitor();
    workspace.at = "5a6b7c8";
    let free = false;
    deps.mayStart = () => free;
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(db.runEvents(reviewer.id).findLast((e) => e.type === "merge.reread.place")!.summary).toBe("pull request #41 is read again once a place is free");
    expect(runs.mergeLineView()).toMatchObject([{ pr: 41, state: "reread", text: "read again before it merges" }]);
    // The card keeps the review, and says once that it is read again.
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 41, review: { verdict: "ok", reread: true, changed: null, updated: null }, doing: null }]);
    expect(await runs.mergeByOwner(41)).toBe("queued");
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(merges()).toEqual([]);
    expect(db.runEvents(reviewer.id).filter((e) => e.type === "merge.reread.place")).toHaveLength(1);
    free = true;
    await runs.monitor();
    const again = db.liveRuns()[0]!;
    expect(again).toMatchObject({ role: "reviewer", pr: 41, head: "5a6b7c8" });
    expect(merges()).toEqual([]);
    await runs.onHook(again.id, "Stop", { last_assistant_message: "REVIEW OK" });
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 5a6b7c8"]);
  });

  it("is read again without a free place once it has waited too long for one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const reviewer = await kept();
      tracker.behindBase.add(41);
      tracker.touches = ["src/health.ts"];
      await runs.monitor();
      workspace.at = "5a6b7c8";
      deps.mayStart = () => false;
      await runs.monitor();
      expect(db.liveRuns()).toEqual([]);
      vi.setSystemTime(Date.now() + REREAD_WAIT_MS - 60_000);
      await runs.monitor();
      expect(db.liveRuns()).toEqual([]);
      vi.setSystemTime(Date.now() + 120_000);
      await runs.monitor();
      expect(db.liveRuns()[0]).toMatchObject({ role: "reviewer", pr: 41, head: "5a6b7c8" });
      expect(db.events(200).filter((e) => e.type === "merge.reread.place").map((e) => e.summary)).toContain("pull request #41 waited 31 min for a free place: it is read again now, as a reviewer that follows its builder is");
      void reviewer;
    } finally {
      vi.useRealTimers();
    }
  });

  it("is left alone in a dry run", async () => {
    await kept();
    live = false;
    deps.live = () => false;
    tracker.behindBase.add(41);
    tracker.mergeable = false;
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log.filter((l) => l.startsWith("update "))).toEqual([]);
  });
});

describe("auto-merge takes a handed-over pull request back", () => {
  /** Pull request 41 passed by the reviewer and handed over all the same: the hold label keeps it from auto-merge at the review. */
  const handedOver = async (verdict = "REVIEW OK") => {
    review = true;
    merge = { auto: true, method: "squash" };
    tracker.held = true;
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "Stop", { last_assistant_message: `Read the diff.\n\n${verdict}` });
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: reviewer.id }]);
    return db.getRun(reviewer.id)!;
  };
  const merges = () => tracker.log.filter((l) => l.startsWith("merge "));
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");

  it("merges one that is green and has nothing left to decide, closes its cards and says auto-merge took it back", async () => {
    const reviewer = await handedOver();
    await runs.monitor();
    expect(merges()).toEqual([]);
    // The owner lifts the hold: nothing is kept for them any more.
    tracker.held = false;
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    expect(db.getRun(reviewer.id)!.merged_at).toBeTypeOf("number");
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(reviewer.id).find((e) => e.type === "pr.merged")).toMatchObject({ actor: "shogun", summary: "pull request #41 merged (squash): auto-merge took it back after it was handed over; reviewed, nothing must change, green, no conflicts" });
    expect(tracker.log).toContain("merged 7 41");
    expect(db.mergedPrs()).toMatchObject([{ pr: 41, auto: true }]);
    expect(await runs.mergeQueue()).toEqual([]);
  });

  it("writes the card of the checks a builder could not make when it merges", async () => {
    review = true;
    merge = { auto: true, method: "squash" };
    tracker.held = true;
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "FOLLOW-UP: record the walkthrough\nREADY PR 41" });
    await runs.onHook(db.liveRuns()[0]!.id, "Stop", { last_assistant_message: "REVIEW OK" });
    tracker.held = false;
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
    // The card is written as a merge's own is (`finishMerged`), and the sweep of settled reports leaves it to the owner.
    expect(db.openCards().map((c) => c.question)).toEqual([expect.stringContaining("pull request #41 is merged; a check is left for you")]);
    await runs.monitor();
    expect(db.openCards()).toHaveLength(1);
  });

  describe("keeps with the owner", () => {
    const cases: Array<[string, () => void | Promise<void>]> = [
      ["auto-merge is off", () => void (merge = { auto: false, method: "squash" })],
      ["it carries the hold label: the owner's pin", () => void (tracker.held = true)],
      ["its checks are red", () => void (tracker.checks = "red")],
      ["its checks are still running", () => void (tracker.checks = "pending")],
      ["it has no checks", () => void (tracker.checks = "none")],
      ["it conflicts with its base", () => void (tracker.mergeable = false)],
      ["a commit was pushed after the review", () => void tracker.heads.set(41, "7d8e9f0")],
      ["it changes the agents' own setup", () => void (tracker.files = ["src/health.ts", ".github/workflows/ci.yml"])],
      ["it moves a submodule", () => void (tracker.files = ["src/health.ts", "vendor/lib"])],
      ["a run is at work on it", async () => void (await runs.start(ISSUE, "owner"))],
      ["the project is a dry run", () => void ((live = false), (deps.live = () => false))],
    ];
    it.each(cases)("when %s", async (_why, change) => {
      workspace.submodulePaths = async () => ["vendor/lib"];
      const reviewer = await handedOver();
      tracker.held = false;
      await change();
      await runs.monitor();
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(db.getRun(reviewer.id)!.merged_at).toBeNull();
      expect(db.runEvents(reviewer.id).some((e) => e.type === "pr.merged")).toBe(false);
    });

    it("while another pull request is landing: one merge at a time, as the merge line does", async () => {
      const reviewer = await handedOver();
      tracker.held = false;
      const line = runs as unknown as { landing: number | null };
      line.landing = 99;
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(db.getRun(reviewer.id)!.merged_at).toBeNull();
      line.landing = null;
      await runs.monitor();
      expect(merges()).toEqual(["merge 41 squash 1f3a9c0"]);
      // The line is free again once it merged.
      expect(line.landing).toBeNull();
    });

    it("when the review rounds ran out with changes still asked, however green it turns", async () => {
      reviewRounds = 0;
      const reviewer = await handedOver("REVIEW CHANGES: the test is missing");
      tracker.held = false;
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(db.getRun(reviewer.id)!.merged_at).toBeNull();
      expect(await runs.mergeQueue()).toMatchObject([{ review: { verdict: "changes" }, auto: "auto-merge takes only what a reviewer passed: a reviewer asks for changes" }]);
    });

    it("when no reviewer passed it, and the merge page says so", async () => {
      review = false;
      const builder = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
      merge = { auto: true, method: "squash" };
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(await runs.mergeQueue()).toMatchObject([{ review: { verdict: "none" }, auto: "auto-merge takes only what a reviewer passed" }]);
    });

    it("when it is the base's own fix: no reviewer reads it", async () => {
      review = true;
      merge = { auto: true, method: "squash" };
      tracker.base = { head: "deadbeef1234", checks: "red", failed: ["test"], url: "https://github.com/acme/widgets/commit/deadbeef1234" };
      const builder = await runs.start(ISSUE, "dispatcher");
      tracker.checks = "red";
      tracker.failed = ["test"];
      await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
      const fixer = db.liveRuns().find((r) => r.role === "ci-fixer")!;
      tracker.checks = "green";
      await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Fixed the flaky test.\n\nREADY PR 44" });
      await runs.monitor();
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(db.liveRuns().filter((r) => r.pr === 44)).toEqual([]);
      expect(db.getRun(fixer.id)).toMatchObject({ outcome: "ready", merged_at: null });
    });
  });

  it("says on the Merge page what is still missing, never that it does not come back", async () => {
    await handedOver();
    expect((await runs.mergeQueue())[0]!.auto).toBe("auto-merge leaves it to you: it carries the hold label");
    tracker.held = false;
    tracker.checks = "pending";
    expect((await runs.mergeQueue())[0]!.auto).toBe("auto-merge merges it once its checks pass");
    tracker.checks = "green";
    expect((await runs.mergeQueue())[0]!.auto).toBe("auto-merge takes it back on its next look");
    const live = await runs.start(ISSUE, "owner");
    expect((await runs.mergeQueue())[0]!.auto).toBe("auto-merge merges it once the run on it is done");
    await runs.stop(live.id);
  });

  it("reads a ci-fixer's push over a passed review, and merges it once the reviewer passes the new head", async () => {
    const reviewer = await handedOver();
    tracker.checks = "red";
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(fixer).toMatchObject({ role: "ci-fixer", pr: 41 });
    workspace.at = "9c8b7a6";
    tracker.heads.set(41, "9c8b7a6");
    tracker.checks = "green";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Fixed the test.\n\nREADY PR 41" });
    // Handed over again by the fixer only after a reviewer read what it pushed.
    expect(db.getRun(fixer.id)).toMatchObject({ status: "done", outcome: "review" });
    const reader = db.liveRuns()[0]!;
    expect(reader).toMatchObject({ role: "reviewer", pr: 41 });
    expect(prompt(reader.id)).toContain("Review pull request #41");
    await runs.onHook(reader.id, "Stop", { last_assistant_message: "REVIEW OK" });
    // Passed on the new head; only the hold label keeps it. The owner lifts it.
    expect(merges()).toEqual([]);
    tracker.held = false;
    await runs.monitor();
    expect(merges()).toEqual(["merge 41 squash 9c8b7a6"]);
    expect(db.openCards()).toEqual([]);
    expect(db.getRun(reviewer.id)!.merged_at).toBeTypeOf("number");
  });

  it("does not read a ci-fixer's push when the review last asked for changes: the owner asks for a new one", async () => {
    reviewRounds = 0;
    await handedOver("REVIEW CHANGES: the test is missing");
    tracker.checks = "red";
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    expect(fixer.role).toBe("ci-fixer");
    tracker.heads.set(41, "9c8b7a6");
    tracker.checks = "green";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Fixed the test.\n\nREADY PR 41" });
    expect(db.getRun(fixer.id)).toMatchObject({ status: "done", outcome: "ready" });
    expect(db.liveRuns()).toEqual([]);
    tracker.held = false;
    await runs.monitor();
    expect(merges()).toEqual([]);
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: fixer.id }]);
  });

  it("does not read a ci-fixer's push with auto-merge off: the owner reads it", async () => {
    await handedOver();
    merge = { auto: false, method: "squash" };
    tracker.checks = "red";
    await runs.monitor();
    const fixer = db.liveRuns()[0]!;
    tracker.heads.set(41, "9c8b7a6");
    tracker.checks = "green";
    await runs.onHook(fixer.id, "Stop", { last_assistant_message: "Fixed the test.\n\nREADY PR 41" });
    expect(db.getRun(fixer.id)).toMatchObject({ status: "done", outcome: "ready" });
    expect(db.liveRuns()).toEqual([]);
  });
});

describe("a revert", () => {
  /** Pull request 41, reviewed and merged on its own; returns the run that merged it. */
  const mergedOnItsOwn = async () => {
    review = true;
    merge = { auto: true, method: "squash" };
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "Stop", { last_assistant_message: "Read the diff.\n\nREVIEW OK" });
    expect(db.getRun(reviewer.id)!.merged_at).toBeTypeOf("number");
    return db.getRun(reviewer.id)!;
  };
  const merges = () => tracker.log.filter((l) => l.startsWith("merge "));

  it("opens a revert pull request, opens the issue again, and leaves the revert to the owner's click", async () => {
    const merged = await mergedOnItsOwn();
    const run = await runs.revert(41);
    expect(tracker.log.slice(-2)).toEqual(["revert 41", "reopen 7"]);
    expect(run).toMatchObject({ issue: "7", role: "revert", pr: 43, reverts: 41, title: "Revert #41: Add a health endpoint", outcome: "ready" });
    expect(db.runEvents(merged.id).find((e) => e.type === "pr.revert")).toMatchObject({ actor: "owner", summary: "pull request #41 reverted in #43: it waits on Merge for your click" });
    expect(db.runEvents(run.id).map((e) => e.type).sort()).toEqual(["pr.revert", "tracker"]);
    expect(db.mergedPrs()).toMatchObject([{ pr: 41, reverted_by: 43 }]);
    // On Merge, marked as a revert; auto-merge and the ci-fixer never take it, however green it is.
    expect(await runs.mergeQueue()).toMatchObject([{ pr: 43, reverts: 41, role: "revert", auto: "a revert: auto-merge never takes it, it waits for your click", refused: null }]);
    const before = merges().length;
    tracker.mergedPrs.delete(41);
    await runs.monitor();
    tracker.checks = "red";
    await runs.monitor();
    expect(merges()).toHaveLength(before);
    expect(db.liveRuns()).toEqual([]);
    // The owner's click merges it, and the issue stays open.
    tracker.checks = "green";
    await runs.mergeByOwner(43);
    expect(merges().at(-1)).toBe("merge 43 squash 1f3a9c0");
    expect(tracker.log.at(-1)).toBe("merge 43 squash 1f3a9c0");
    expect(db.runEvents(run.id).find((e) => e.type === "pr.merged")!.summary).toBe("revert of #41, pull request #43 merged (squash) by the owner, green, no conflicts");
    // Once the revert is merged, Done still says #41 was reverted in #43, and a second revert is refused.
    expect(db.getRun(run.id)!.merged_at).toBeTypeOf("number");
    expect(db.mergedPrs().find((p) => p.pr === 41)).toMatchObject({ reverted_by: 43 });
    expect(db.mergedPrs().find((p) => p.pr === 43)).toMatchObject({ reverts: 41, reverted_by: null });
    await expect(runs.revert(41)).rejects.toThrow("pull request #41 is already reverted in #43");
  });

  it("refuses a second revert, and one of a pull request not merged", async () => {
    await mergedOnItsOwn();
    await runs.revert(41);
    await expect(runs.revert(41)).rejects.toThrow("pull request #41 is already reverted in #43");
    await expect(runs.revert(42)).rejects.toThrow("pull request #42 was not merged from a run");
  });

  it("forces nothing when the revert conflicts: it says so with the pull request's address", async () => {
    const merged = await mergedOnItsOwn();
    tracker.revertRefuses = "gh api graphql: could not revert automatically";
    await expect(runs.revert(41)).rejects.toThrow("pull request #41 was not reverted: gh api graphql: could not revert automatically; revert it on the code host: https://github.com/acme/widgets/pull/41");
    expect(db.runEvents(merged.id).some((e) => e.type === "pr.revert.failed")).toBe(true);
    expect(tracker.log).not.toContain("reopen 7");
    expect(await runs.mergeQueue()).toEqual([]);
  });
});

describe("roles on a trigger", () => {
  /** A fictional role of the repository's, run when `on` says. */
  const role = (name: string, on: string) => parseRole(`${name}.md`, `---\nname: ${name}\non: ${on}\n---\nCheck #{{number}} of {{repo}} on {{branch}}`, "repository");
  const says = (id: string, message: string) => runs.onHook(id, "Stop", { last_assistant_message: message });
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");
  /** A builder run on #7 that ends ready on pull request 41. */
  const built = async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await says(run.id, "READY PR 41");
    return run;
  };
  const merges = () => tracker.log.filter((l) => l.startsWith("merge "));

  it("after-build: runs on the builder's green pull request next to the reviewer, read-only, and the pull request waits for both", async () => {
    review = true;
    extraRoles = [role("security", "after-build")];
    await built();
    const [security, reviewer] = db.liveRuns();
    expect(security).toMatchObject({ role: "security", pr: 41, branch: "shogun/7-add-a-health-endpoint", head: "1f3a9c0" });
    expect(reviewer).toMatchObject({ role: "reviewer", pr: 41, head: "1f3a9c0" });
    expect(security!.workdir).not.toBe(reviewer!.workdir);
    expect(existsSync(security!.workdir)).toBe(true);
    expect(existsSync(reviewer!.workdir)).toBe(true);
    expect(launchScript(security!.id)).toContain("SHOGUN_READ_ONLY='1'");
    // One issue, one place: the roles reading its pull request take no new one.
    expect(new Set(db.liveRuns().map((r) => r.issue)).size).toBe(1);

    // A turn without a verdict is nudged once; the second without one is its report.
    sessions.screen = "────\n❯ \n────\n";
    await says(security!.id, "No secrets in the diff.");
    expect(status(security!.id)).toBe("working");
    expect(sessions.sent).toHaveLength(1);
    await says(security!.id, "No secrets in the diff.");
    expect(db.getRun(security!.id)).toMatchObject({ status: "done", outcome: "report" });
    expect(tracker.log).toEqual(["claim 7"]);
    await says(reviewer!.id, "REVIEW OK");
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(db.openCards()[0]!.question).toContain("pull request #41 is ready, reviewed, nothing must change");
  });

  it("after-build: REVIEW CHANGES sends the pull request back to a builder as the reviewer does", async () => {
    extraRoles = [role("security", "after-build")];
    await built();
    const [security] = db.liveRuns();
    await says(security!.id, "The key is in the code.\n\nREVIEW CHANGES: read the key from the environment");
    expect(db.getRun(security!.id)).toMatchObject({ status: "done", outcome: "changes" });
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", pr: 41 });
    expect(prompt(builder!.id)).toContain("The security role read pull request #41 and asks for changes: read the key from the environment");
    expect(prompt(builder!.id)).toContain("The key is in the code.");
  });

  it("after-build: one that ends without a verdict even once nudged hands over as no verdict, and auto-merge leaves it to the owner", async () => {
    merge = { auto: true, method: "squash" };
    extraRoles = [role("security", "after-build")];
    await built();
    sessions.screen = "────\n❯ \n────\n";
    await says(db.liveRuns()[0]!.id, "Looked at the diff, nothing to say.");
    expect(tracker.log).toEqual(["claim 7"]);
    await says(db.liveRuns()[0]!.id, "Looked at the diff, nothing to say.");
    expect(merges()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    expect(db.openCards()[0]!.question).toContain("pull request #41 is ready, no verdict from security");
  });

  it("after-build: turned off in the project, it does not run", async () => {
    extraRoles = [role("security", "after-build")];
    deps.settings = () => ({ permissions: "auto", model: null, off: [...off(), "security"], merge });
    await built();
    expect(db.liveRuns()).toEqual([]);
    expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
  });

  it("before-build: reads the issue first, then hands it to the builder with its report", async () => {
    extraRoles = [role("scout", "before-build")];
    const scout = await runs.start(ISSUE, "dispatcher");
    expect(scout).toMatchObject({ role: "scout", branch: "main" });
    await says(scout.id, "It touches src/api.ts only.");
    expect(db.getRun(scout.id)).toMatchObject({ status: "done", outcome: "report" });
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", issue: "7", branch: "shogun/7-add-a-health-endpoint" });
    expect(prompt(builder!.id)).toContain("Before you, the scout role read this issue and reported:\n\nIt touches src/api.ts only.");
    // The issue is claimed once.
    expect(tracker.log).toEqual(["claim 7"]);
  });

  it("before-build: two roles run one after the other, then the builder", async () => {
    extraRoles = [role("scout", "before-build"), role("triage", "before-build")];
    const scout = await runs.start(ISSUE, "dispatcher");
    expect(scout).toMatchObject({ role: "scout" });
    await says(scout.id, "It touches src/api.ts only.");
    const [triage] = db.liveRuns();
    expect(triage).toMatchObject({ role: "triage", issue: "7" });
    expect(prompt(triage!.id)).toContain("Before you, the scout role read this issue and reported:\n\nIt touches src/api.ts only.");
    await says(triage!.id, "Small, one file.");
    expect(db.getRun(triage!.id)).toMatchObject({ status: "done", outcome: "report" });
    const [builder] = db.liveRuns();
    expect(builder).toMatchObject({ role: "builder", issue: "7" });
    expect(prompt(builder!.id)).toContain("Before you, the triage role read this issue and reported:\n\nSmall, one file.");
    expect(tracker.log).toEqual(["claim 7"]);
  });

  it("on a schedule: runs on the project once per period, never on an issue", async () => {
    extraRoles = [role("audit", "every 1h")];
    await runs.monitor();
    const [audit] = db.liveRuns();
    expect(audit).toMatchObject({ role: "audit", issue: "schedule-audit", branch: "main", pr: null });
    expect(prompt(audit!.id)).toBe("Check #schedule-audit of acme/widgets on main");
    expect(workspace.log).toContain("prepare schedule-audit review main");
    expect(tracker.log).toEqual([]);
    expect(db.runEvents(audit!.id).map((e) => e.type)).toContain("trigger.start");
    await runs.monitor();
    expect(db.liveRuns()).toHaveLength(1);

    await says(audit!.id, "Two dependencies are out of date.");
    expect(db.getRun(audit!.id)).toMatchObject({ status: "done", outcome: "report" });
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);

    // A period later, it runs again.
    db.updateRun(audit!.id, { started_at: Date.now() - 3_600_001 });
    await runs.monitor();
    expect(db.liveRuns()).toMatchObject([{ role: "audit", issue: "schedule-audit" }]);
    expect(db.issueRuns("acme/widgets", "schedule-audit")).toHaveLength(2);
  });

  it("on a schedule: does not run in a dry run, nor when the cap is reached", async () => {
    extraRoles = [role("audit", "every 1h")];
    live = false;
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    // A cap of one place, held by a builder.
    deps.mayStart = () => new Set(db.liveRuns().map((r) => r.issue)).size < 1;
    await runs.start(ISSUE, "dispatcher");
    await runs.monitor();
    expect(db.liveRuns().map((r) => r.role)).toEqual(["builder"]);
  });

  it("at a time of day: runs once per slot, on the slot's day, and never makes up a missed day", async () => {
    extraRoles = [role("digest", "at 08:30, 18:30")];
    const at = (h: number, m: number, day = 13) => new Date(2026, 9, day, h, m).getTime();
    await runs.monitor(at(8, 0));
    expect(db.liveRuns()).toEqual([]);
    await runs.monitor(at(8, 31));
    const [first] = db.liveRuns();
    expect(first).toMatchObject({ role: "digest", issue: "schedule-digest", branch: "main" });
    expect(db.setting("acme/widgets:slot:digest")).toBe("2026-10-13 08:30");
    await says(first!.id, "Shipped two things.");
    // The same slot never starts twice; the evening one does.
    await runs.monitor(at(12, 0));
    expect(db.liveRuns()).toEqual([]);
    await runs.monitor(at(18, 45));
    expect(db.liveRuns()).toMatchObject([{ role: "digest" }]);
    await says(db.liveRuns()[0]!.id, "Nothing new.");
    // The next morning before the slot: nothing; after it: the new day's slot.
    await runs.monitor(at(7, 0, 14));
    expect(db.liveRuns()).toEqual([]);
    await runs.monitor(at(9, 0, 14));
    expect(db.setting("acme/widgets:slot:digest")).toBe("2026-10-14 08:30");
  });

  it("at a time of day with a day of the week, and once: a slot waits for a live run of the role to end", async () => {
    extraRoles = [role("deps", "at 07:30 mon")];
    const at = (h: number, m: number, day: number) => new Date(2026, 9, day, h, m).getTime();
    await runs.monitor(at(8, 0, 13)); // Tuesday
    expect(db.liveRuns()).toEqual([]);
    await runs.monitor(at(8, 0, 19)); // Monday
    expect(db.liveRuns()).toMatchObject([{ role: "deps" }]);
    // A week later, while the first still runs: held.
    await runs.monitor(at(8, 0, 26));
    expect(db.liveRuns()).toHaveLength(1);
  });

  it("every N when idle: runs only while no builder is at work and nothing ready could start", async () => {
    extraRoles = [role("gardener", "every 1h when idle")];
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.monitor();
    expect(db.liveRuns().map((r) => r.role)).toEqual(["builder"]);
    await runs.stop(builder.id);
    deps.idle = () => false;
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    deps.idle = () => true;
    await runs.monitor();
    expect(db.liveRuns().map((r) => r.role)).toEqual(["gardener"]);
  });

  it("a role on the project that ends with QUEUE TO PLAN queues those issues through the tracker, two a day at most", async () => {
    extraRoles = [role("gardener", "every 1h when idle")];
    deps.idle = () => true;
    await runs.monitor();
    const [first] = db.liveRuns();
    expect(first).toMatchObject({ role: "gardener" });
    await says(first!.id, "Two small cleanups are open and safe.\n\nQUEUE TO PLAN: #12, #34, #56");
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 plan", "mark 34 plan"]);
    expect(db.runEvents(first!.id).filter((e) => e.type === "tracker").map((e) => e.summary)).toEqual(["queued #34 to plan: the gardener asked for it", "queued #12 to plan: the gardener asked for it"]);
    expect(db.runEvents(first!.id).find((e) => e.type === "issues.skipped")!.summary).toBe("gardener asked to queue #56 to plan, but queued 2 today already");
    expect(db.getRun(first!.id)).toMatchObject({ status: "done", outcome: "report" });
    // A later run the same day queues nothing more.
    db.updateRun(first!.id, { started_at: Date.now() - 2 * 3_600_000 });
    await runs.monitor();
    const [second] = db.liveRuns();
    await says(second!.id, "QUEUE TO PLAN: #78");
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 plan", "mark 34 plan"]);
    // A builder on an issue of its own never queues from its report.
    const builder = await runs.start(ISSUE, "dispatcher");
    await says(builder.id, "BLOCKED: x\nQUEUE TO PLAN: #90");
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 plan", "mark 34 plan"]);
  });

  it("keeps one open suggestion per issue, and lets one lapse once its issue is closed, merged or being built", async () => {
    const lapses = () => db.activity(["acme/widgets"], { kind: "cards", limit: 20 }).events.filter((e) => e.type === "proposal.lapsed").map((e) => e.summary);
    await runs.propose("PROPOSE later #12: not now", null);
    const [first] = db.suggestionCards("acme/widgets");
    // Its kept proposal lost, the card is still the issue's one suggestion: a new one is written onto it.
    db.deleteSetting(`acme/widgets:hr.proposal:${first!.id}`);
    await runs.propose("PROPOSE wont-do #12: a duplicate of #9 in effect\nPROPOSE duplicate #34 of #9: the same ask\nPROPOSE next #8: it is small", null);
    expect(db.getCard(first!.id)).toMatchObject({ status: "open", question: "#12\nThe product manager proposes to mark #12 as won't do." });
    expect(db.suggestionCards("acme/widgets").map((c) => [c.id, c.issue])).toEqual([
      [first!.id, "12"],
      [first!.id + 1, "34"],
      [first!.id + 2, "8"],
    ]);
    // Nothing moved on: every one stays, and the tracker not answering lapses none.
    tracker.open = async () => [ISSUE, OTHER, { ...OTHER, id: "12" }, { ...OTHER, id: "34" }];
    await runs.autoAcceptProposals(Date.now(), () => tracker.open());
    await runs.autoAcceptProposals(Date.now(), async () => null);
    expect(db.suggestionCards("acme/widgets")).toHaveLength(3);
    // #34 was closed in the tracker, and a builder started on #8.
    tracker.open = async () => [ISSUE, OTHER, { ...OTHER, id: "12" }];
    tracker.issue = async (id) => (id === "34" ? { ...OTHER, id: "34", closed: true } : [ISSUE, OTHER].find((i) => i.id === id) ?? null);
    await runs.start(OTHER, "dispatcher");
    await runs.autoAcceptProposals(Date.now(), () => tracker.open());
    expect(db.suggestionCards("acme/widgets").map((c) => c.issue)).toEqual(["12"]);
    expect(lapses().sort()).toEqual(["lapsed since #34 is closed: close #34 as a duplicate of #9", "lapsed since a run works on #8: move #8 to next"]);
    expect(tracker.log.filter((l) => l.startsWith("mark ") || l.startsWith("close "))).toEqual([]);
  });

  it("never makes a suggestion the owner rejected again in the same words, and lets an unanswered one lapse", async () => {
    await runs.propose("PROPOSE build #12: it blocks the goal\nPROPOSE wont-do #34: nobody asked", null);
    const [build, drop] = db.suggestionCards("acme/widgets");
    runs.rejectProposal(build!.id);
    // The same move on the same issue, whatever the reason given, is the same words on the card.
    expect(await runs.propose("PROPOSE build #12: another reason", null)).toEqual([]);
    expect((await runs.propose("PROPOSE plan #12: write it up first", null)).map((p) => p.what)).toEqual(["queue #12 to plan"]);
    expect(db.suggestionCards("acme/widgets").map((c) => c.question.split("\n")[1])).toEqual(["The product manager proposes to mark #34 as won't do.", "The product manager proposes to queue #12 to plan."]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 20 }).events.filter((e) => e.type === "proposal.skipped").map((e) => e.summary)).toEqual(["queue #12 to build was not suggested again: the owner rejected it"]);
    // An unanswered one lapses after two weeks; a younger one stays.
    const plan = db.suggestionCards("acme/widgets")[1]!;
    await runs.autoAcceptProposals(drop!.ts + SUGGESTION_LAPSE_MS - 60_000);
    expect(db.suggestionCards("acme/widgets")).toHaveLength(2);
    await runs.autoAcceptProposals(plan.ts + SUGGESTION_LAPSE_MS);
    expect(db.getCard(drop!.id)).toMatchObject({ status: "dismissed", answer: "lapsed" });
    expect(db.suggestionCards("acme/widgets")).toEqual([]);
    expect(tracker.log.filter((l) => l.startsWith("mark ") || l.startsWith("close "))).toEqual([]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 20 }).events.filter((e) => e.type === "proposal.lapsed").map((e) => e.summary)).toContain("lapsed after 14 d without an answer: mark #34 as won't do");
    // What lapsed was never refused: the product manager may make it again.
    expect((await runs.propose("PROPOSE wont-do #34: still nobody", null)).map((p) => p.what)).toEqual(["mark #34 as won't do"]);
  });

  it("a role on the project that ends with PROPOSE lines opens one card per move; accept writes the tracker, reject moves nothing", async () => {
    extraRoles = [role("product-manager", "every 6h")];
    await runs.monitor();
    const [pm] = db.liveRuns();
    expect(pm).toMatchObject({ role: "product-manager" });
    await says(pm!.id, "Read it all.\n\nPROPOSE next #12 at 1: it blocks the goal\nPROPOSE later #34: next quarter\nPROPOSE duplicate #56 of #12: the same bug\nPROPOSE split #78: A | B");
    const cards = db.suggestionCards("acme/widgets");
    expect(cards.map((c) => [c.issue, c.choices.map((x) => x.label)])).toEqual([
      ["12", ["accept", "reject"]],
      ["34", ["accept", "reject"]],
      ["56", ["accept", "reject"]],
      ["78", ["accept", "reject"]],
    ]);
    expect(cards[0]!.question).toBe("#12\nThe product manager proposes to move #12 to next, at 1.");
    expect(runs.proposals().map((x) => x.proposal.what)).toEqual(["move #12 to next, at 1", "move #34 to later", "close #56 as a duplicate of #12", "split #78 into 2 issues"]);
    expect(tracker.log.filter((l) => l.startsWith("mark ") || l.startsWith("close "))).toEqual([]);
    expect(db.runEvents(pm!.id).filter((e) => e.type === "proposal")).toHaveLength(4);

    db.setSetting("acme/widgets:next.rank", JSON.stringify(["20", "21"]));
    await runs.acceptProposal(cards[0]!.id);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 next"]);
    expect(JSON.parse(db.setting("acme/widgets:next.rank")!)).toEqual(["12", "20", "21"]);
    expect(db.getCard(cards[0]!.id)).toMatchObject({ status: "answered", answer: "accept" });
    expect(db.runEvents(pm!.id).find((e) => e.type === "proposal.accepted")!.summary).toBe("the owner accepted: move #12 to next, at 1");

    runs.rejectProposal(cards[1]!.id);
    expect(db.getCard(cards[1]!.id)).toMatchObject({ status: "dismissed", answer: "reject" });
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 next"]);

    await runs.acceptProposal(cards[2]!.id);
    expect(tracker.log.filter((l) => l.startsWith("close "))).toEqual(["close 56"]);
    await runs.acceptProposal(cards[3]!.id);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 next", "mark 78 off"]);
    expect(db.suggestionCards("acme/widgets")).toEqual([]);

    // A second report on an issue replaces the open proposal on it.
    db.updateRun(pm!.id, { started_at: Date.now() - 7 * 3_600_000 });
    await runs.monitor();
    const [again] = db.liveRuns();
    await says(again!.id, "PROPOSE later #90: a\n");
    db.updateRun(again!.id, { started_at: Date.now() - 7 * 3_600_000 });
    await runs.monitor();
    const [third] = db.liveRuns();
    await says(third!.id, "PROPOSE wont-do #90: b");
    const open = db.suggestionCards("acme/widgets");
    expect(open).toHaveLength(1);
    expect(runs.proposalOf(open[0]!)).toMatchObject({ move: "wont-do", issue: "90" });
  });

  it("adds nothing for a suggestion made again as it stands, and writes a changed one onto the open card", async () => {
    const events = (type: string) =>
      db
        .events(200, "acme/widgets")
        .filter((e) => e.type === type)
        .map((e) => e.summary)
        .reverse();
    const made = await runs.propose("PROPOSE done #12: the export is on the base\nPROPOSE duplicate #34 of #9: the same crash", null);
    expect(made).toHaveLength(2);
    const cards = db.suggestionCards("acme/widgets");
    for (const c of cards) db.rewriteSuggestion(c.id, c.question, c.detail, Date.now() - 3_600_000);
    const before = db.suggestionCards("acme/widgets");
    // Six hours later it says the same in other words: no card, no event, and each card keeps its age.
    expect(await runs.propose("PROPOSE done #12: I saw the export button and its endpoint on main\nPROPOSE duplicate #34 of #9: reported twice", null)).toEqual([]);
    expect(db.suggestionCards("acme/widgets")).toEqual(before);
    expect(events("proposal")).toHaveLength(2);
    expect(events("proposal.updated")).toEqual([]);
    expect(db.getCard(cards[1]!.id + 1)).toBeNull();
    // A different move on #12: the same card, written again, its clock started again; #34 untouched.
    const changed = await runs.propose("PROPOSE later #12: the export moved to next quarter since", null);
    expect(changed.map((c) => c.what)).toEqual(["move #12 to later"]);
    const after = db.suggestionCards("acme/widgets");
    expect(after.map((c) => c.id)).toEqual(cards.map((c) => c.id));
    expect(after[0]!.question).toBe("#12\nThe product manager proposes to move #12 to later.");
    expect(after[0]!.detail).toBe("the export moved to next quarter since");
    expect(after[0]!.ts).toBeGreaterThan(before[0]!.ts);
    expect(after[1]).toEqual(before[1]);
    expect(events("proposal.updated")).toEqual(["product-manager now proposes to move #12 to later, where it proposed to close #12 as done: the export moved to next quarter since"]);
    expect(runs.proposals().map((x) => x.proposal.what)).toEqual(["move #12 to later", "close #34 as a duplicate of #9"]);
    expect(db.getCard(cards[1]!.id + 1)).toBeNull();
  });

  it("tells a role on a clock its own open suggestions, so it keeps to them", async () => {
    await runs.propose("PROPOSE duplicate #34 of #9: the same crash", null);
    extraRoles = [parseRole("product-manager.md", "---\nname: product-manager\non: every 6h\n---\nOpen:\n{{suggestions}}", "repository")];
    await runs.monitor();
    const [pm] = db.liveRuns();
    expect(prompt(pm!.id)).toBe("Open:\n- close #34 as a duplicate of #9: the same crash");
    await says(pm!.id, "Nothing new.");
    for (const c of db.suggestionCards("acme/widgets")) runs.rejectProposal(c.id);
    db.updateRun(pm!.id, { started_at: Date.now() - 7 * 3_600_000 });
    await runs.monitor();
    expect(prompt(db.liveRuns()[0]!.id)).toBe("Open:\n(none open)");
  });

  it("never proposes again what was accepted on its own or declined: the issue stands where the move left it, and the next round is told what was decided", async () => {
    deps.issueLabels = () => ConfigSchema.parse({}).tracker;
    const LATER: Issue = { ...OTHER, id: "34", title: "Align the widths", labels: ["Improvement"] };
    const DROP: Issue = { ...OTHER, id: "56", title: "Rewrite it", labels: [] };
    const issues = [ISSUE, OTHER, LATER, DROP];
    tracker.issue = async (id) => issues.find((i) => i.id === id) ?? null;
    tracker.open = async () => issues;
    // As the trackers do it: an accepted later leaves the issue open, with the later label.
    tracker.mark = async (id, as) => {
      tracker.log.push(`mark ${id} ${as}`);
      if (as === "later") LATER.labels = ["Improvement", "later"];
    };
    const skipped = () =>
      db
        .events(200, "acme/widgets")
        .filter((e) => e.type === "proposal.skipped")
        .map((e) => e.summary)
        .reverse();
    await runs.propose("PROPOSE later #34: polish, and nothing in it is broken\nPROPOSE wont-do #56: it costs more than it is worth", null);
    const [, drop] = db.suggestionCards("acme/widgets");
    await runs.autoAcceptProposals(Date.now() + AUTO_ACCEPT_MS);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 34 later"]);
    runs.rejectProposal(drop!.id);
    expect(db.suggestionCards("acme/widgets")).toEqual([]);

    // The next round reads the issue where the accepted move left it, not as one nobody decided on.
    const listed = await runs.issueList();
    expect(listed.find((i) => i.id === "34")!.stands).toBe("set aside for later (already decided: leave it)");
    expect(listed.find((i) => i.id === "56")!.stands).toBe("not queued");

    // And it is told what was decided, with the day and who decided.
    extraRoles = [parseRole("product-manager.md", "---\nname: product-manager\non: every 6h\n---\nDecided:\n{{decided}}", "repository")];
    await runs.monitor();
    const [pm] = db.liveRuns();
    const day = new Date().toISOString().slice(0, 10);
    expect(prompt(pm!.id)).toBe(`Decided:\n- ${day}: mark #56 as won't do (declined by the owner)\n- ${day}: move #34 to later (accepted on its own after two hours without an answer)`);

    // Ten hours later it says both again in other words: no card for either, and nothing moves.
    await says(pm!.id, "Read it all.\n\nPROPOSE later #34: visual polish, and the batch waits anyway\nPROPOSE wont-do #56: not worth the cost");
    expect(db.suggestionCards("acme/widgets")).toEqual([]);
    expect(skipped()).toEqual(["move #34 to later was not suggested again: #34 is already set aside for later", "mark #56 as won't do was not suggested again: the owner rejected it"]);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 34 later"]);

    // A different move on the issue set aside is a change, and so is the same move once the owner took the label off.
    expect((await runs.propose("PROPOSE plan #34: the redesign it waited for merged yesterday", null)).map((p) => p.what)).toEqual(["queue #34 to plan"]);
    for (const c of db.suggestionCards("acme/widgets")) await runs.acceptProposal(c.id);
    LATER.labels = ["Improvement"];
    expect((await runs.propose("PROPOSE later #34: the owner took it off the queue again", null)).map((p) => p.what)).toEqual(["move #34 to later"]);
  });

  it("makes no card for a move to where the issue already is: queued, on the next list, the owner's own task", async () => {
    deps.issueLabels = () => ({ ...ConfigSchema.parse({}).tracker, nextLabel: "next" });
    const issues: Issue[] = [
      { ...OTHER, id: "10", labels: ["ready"] },
      { ...OTHER, id: "11", labels: ["shogun:plan"] },
      { ...OTHER, id: "12", labels: ["next"] },
      { ...OTHER, id: "13", labels: ["Human Task"] },
      { ...OTHER, id: "14", labels: ["wont-do"] },
      { ...OTHER, id: "15", labels: ["later", "ready"] },
    ];
    tracker.issue = async (id) => issues.find((i) => i.id === id) ?? null;
    const made = await runs.propose(
      ["PROPOSE build #10: a", "PROPOSE plan #11: b", "PROPOSE next #12: c", "PROPOSE human #13: d", "PROPOSE wont-do #14: e", "PROPOSE later #15: f"].join("\n"),
      null,
    );
    // #15 is queued to build whatever label an older move left on it: moving it to later is a change.
    expect(made.map((p) => p.what)).toEqual(["move #15 to later"]);
    expect(
      db
        .events(200, "acme/widgets")
        .filter((e) => e.type === "proposal.skipped")
        .map((e) => e.summary)
        .reverse(),
    ).toEqual([
      "queue #10 to build was not suggested again: #10 is already queued to build",
      "queue #11 to plan was not suggested again: #11 is already queued to plan",
      "move #12 to next was not suggested again: #12 is already on the next list",
      "make #13 your own task was not suggested again: #13 is already your own task",
      "mark #14 as won't do was not suggested again: #14 is already marked won't do",
    ]);
    // A rank on the next list is a change, and so is any move on an issue that stands elsewhere.
    expect((await runs.propose("PROPOSE next #12 at 1: g\nPROPOSE later #14: h", null)).map((p) => p.what)).toEqual(["move #12 to next, at 1", "move #14 to later"]);
  });

  it("a scheduled product manager's report keeps its briefing and its suggested goal per project, with events, beside its proposals", async () => {
    extraRoles = [role("product-manager", "every 6h")];
    await runs.monitor();
    const [pm] = db.liveRuns();
    await says(pm!.id, "Read it all.\n\nPROPOSE later #34: next quarter\n\nBRIEFING\nClear the merge line first.\nEND BRIEFING\n\nGOAL\nShip the export by June.\nEND GOAL");
    expect(db.suggestionCards("acme/widgets")).toHaveLength(1);
    expect(JSON.parse(db.setting("acme/widgets:pm.briefing")!)).toMatchObject({ text: "Clear the merge line first." });
    expect(JSON.parse(db.setting("acme/widgets:pm.goal")!)).toMatchObject({ text: "Ship the export by June." });
    expect(db.runEvents(pm!.id).find((e) => e.type === "pm.briefing")!.summary).toBe("Clear the merge line first.");
    expect(db.runEvents(pm!.id).find((e) => e.type === "pm.goal")!.summary).toBe("Ship the export by June.");
    // A report with no proposals still keeps them; the latest wins.
    db.updateRun(pm!.id, { started_at: Date.now() - 7 * 3_600_000 });
    await runs.monitor();
    const [again] = db.liveRuns();
    await says(again!.id, "Nothing to move.\n\nBRIEFING: Hold steady.\nGOAL: Ship the export by May.");
    expect(JSON.parse(db.setting("acme/widgets:pm.briefing")!).text).toBe("Hold steady.");
    expect(JSON.parse(db.setting("acme/widgets:pm.goal")!).text).toBe("Ship the export by May.");
  });

  for (const [kind, id, ref] of [["linear", "SKL-970", "SKL-970"], ["github", "10", "#10"]] as const) {
    it(`a product manager's PROPOSE build ${ref} on a ${kind} tracker becomes a suggestion on ${id}, and accepting marks it through the tracker`, async () => {
      Object.assign(tracker, { kind });
      extraRoles = [role("product-manager", "every 6h")];
      await runs.monitor();
      const [pm] = db.liveRuns();
      await says(pm!.id, `Read it all.\n\nPROPOSE build ${ref}: written up and small`);
      const [card] = db.suggestionCards("acme/widgets");
      expect(card).toMatchObject({ issue: id });
      expect(runs.proposals().map((x) => x.proposal.what)).toEqual([`queue ${ref} to build`]);
      await runs.acceptProposal(card!.id);
      expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual([`mark ${id} ready`]);
    });
  }

  it("a gardener report ending QUEUE TO PLAN: SKL-12 queues SKL-12 to plan on a linear tracker", async () => {
    Object.assign(tracker, { kind: "linear" });
    extraRoles = [role("gardener", "every 1h when idle")];
    deps.idle = () => true;
    await runs.monitor();
    const [g] = db.liveRuns();
    await says(g!.id, "One cleanup is open and safe.\n\nQUEUE TO PLAN: SKL-12");
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark SKL-12 plan"]);
  });

  it("keeps the product manager's suggestions out of every open card the inbox and the counts read", async () => {
    extraRoles = [role("product-manager", "every 6h")];
    await runs.monitor();
    const [pm] = db.liveRuns();
    await says(pm!.id, "PROPOSE next #12 at 1: a");
    expect(db.suggestionCards("acme/widgets")).toHaveLength(1);
    expect(db.openCards().filter((c) => c.issue === "12")).toEqual([]);
    expect(db.openCards(undefined, "acme/widgets").some((c) => c.kind === "suggestion")).toBe(false);
  });

  it("a chat turn's PROPOSE lines make suggestions on no run; accepting a build or a plan queues the issue, with an event", async () => {
    const made = await runs.propose("Start with the checkout.\n\nPROPOSE build #12: written up and small\nPROPOSE plan #34: no done when yet", null);
    expect(made.map((p) => p.what)).toEqual(["queue #12 to build", "queue #34 to plan"]);
    const cards = db.suggestionCards("acme/widgets");
    expect(cards.map((c) => [c.kind, c.run_id, c.issue])).toEqual([
      ["suggestion", null, "12"],
      ["suggestion", null, "34"],
    ]);
    expect(db.events(10, "acme/widgets").filter((e) => e.type === "proposal").map((e) => [e.actor, e.run_id, e.summary])).toContainEqual(["product-manager", null, "product-manager proposes to queue #12 to build: written up and small"]);
    // Two hours on, neither starts work on its own.
    await runs.autoAcceptProposals(Date.now() + 3 * 3_600_000);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual([]);
    await runs.acceptProposal(cards[0]!.id);
    await runs.acceptProposal(cards[1]!.id);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 12 ready", "mark 34 plan"]);
    const events = db.events(20, "acme/widgets");
    expect(events.filter((e) => e.type === "issues.mark").map((e) => [e.actor, e.summary])).toEqual([
      ["owner", "queued #34 to plan: the product manager's proposal"],
      ["owner", "queued #12 to build: the product manager's proposal"],
    ]);
    expect(events.filter((e) => e.type === "proposal.accepted").map((e) => e.summary)).toEqual(["the owner accepted: queue #34 to plan", "the owner accepted: queue #12 to build"]);
    expect(db.suggestionCards("acme/widgets")).toEqual([]);
  });

  it("a proposed new issue is filed on accept, as the board's own form files one, and queued to build when the line said so; reject files nothing; never on its own", async () => {
    const filed: Array<[string, string]> = [];
    tracker.create = async (title, body) => (filed.push([title, body]), { ...ISSUE, id: "57", title, body, url: "https://github.com/acme/widgets/issues/57" });
    db.setSetting("acme/widgets:issues.seen", JSON.stringify(["7", "8"]));
    const message = [
      "Two gaps the backlog does not cover.",
      "",
      "PROPOSE file: Export the cart as CSV",
      "The owner wants the cart in a spreadsheet.",
      "",
      "Done when: GET /cart.csv answers the cart as CSV.",
      "END PROPOSE",
      "PROPOSE file and build: Fix the cart total on phones",
      "The total is one line off on narrow screens.",
      "Done when: the total matches the sum at 360 px.",
      "END PROPOSE",
      "PROPOSE file: Drop it",
      "A line to reject.",
    ].join("\n");
    const made = await runs.propose(message, null);
    expect(made.map((p) => p.what)).toEqual(["file a new issue: Export the cart as CSV", "file and build a new issue: Fix the cart total on phones", "file a new issue: Drop it"]);
    const cards = db.suggestionCards("acme/widgets");
    expect(cards.map((c) => [c.kind, c.run_id, c.issue])).toEqual([
      ["suggestion", null, null],
      ["suggestion", null, null],
      ["suggestion", null, null],
    ]);
    expect(cards[0]!.question).toBe("Export the cart as CSV\nThe product manager proposes to file this as a new issue.");
    expect(cards[0]!.detail).toBe("The owner wants the cart in a spreadsheet.\n\nDone when: GET /cart.csv answers the cart as CSV.");
    expect(cards[1]!.question).toBe("Fix the cart total on phones\nThe product manager proposes to file this as a new issue and build it.");
    // Hours on, nothing is filed on its own.
    await runs.autoAcceptProposals(Date.now() + 3 * 3_600_000);
    expect(filed).toEqual([]);
    // Accept files it as written, notes the id as seen, and writes issue.opened by the owner; nothing is queued.
    await runs.acceptProposal(cards[0]!.id);
    expect(filed).toEqual([["Export the cart as CSV", "The owner wants the cart in a spreadsheet.\n\nDone when: GET /cart.csv answers the cart as CSV."]]);
    expect(JSON.parse(db.setting("acme/widgets:issues.seen")!)).toEqual(["7", "8", "57"]);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual([]);
    let events = db.events(20, "acme/widgets");
    expect(events.find((e) => e.type === "issue.opened")!.actor).toBe("owner");
    expect(events.find((e) => e.type === "issue.opened")!.summary).toBe("#57 Export the cart as CSV");
    expect(events.find((e) => e.type === "proposal.accepted")!.summary).toBe("the owner accepted: file a new issue: Export the cart as CSV, filed as #57");
    // File and build: filed, then queued to build with an issues.mark event.
    await runs.acceptProposal(cards[1]!.id);
    expect(filed).toHaveLength(2);
    expect(tracker.log.filter((l) => l.startsWith("mark "))).toEqual(["mark 57 ready"]);
    events = db.events(20, "acme/widgets");
    expect(events.find((e) => e.type === "issues.mark")!.summary).toBe("queued #57 to build: the product manager's proposal");
    expect(events.filter((e) => e.type === "proposal.accepted").map((e) => e.summary)).toContainEqual("the owner accepted: file and build a new issue: Fix the cart total on phones, filed as #57 and queued to build");
    // Reject files nothing.
    runs.rejectProposal(cards[2]!.id);
    expect(filed).toHaveLength(2);
    expect(db.suggestionCards("acme/widgets")).toEqual([]);
    expect(db.events(30, "acme/widgets").find((e) => e.type === "proposal.rejected")!.summary).toBe("the owner rejected: file a new issue: Drop it");
  });

  it("a proposed new issue over the tracker's limits is refused on accept with the reason, and on a tracker that cannot file one the line is left out with an event", async () => {
    tracker.create = async (title, body) => ({ ...ISSUE, id: "58", title, body });
    await runs.propose(`PROPOSE file: ${"x".repeat(300)}\nA long title.\nEND PROPOSE`, null);
    const [long] = db.suggestionCards("acme/widgets");
    await expect(runs.acceptProposal(long!.id)).rejects.toThrow("a title of at most 250 characters");
    expect(db.getCard(long!.id)!.status).toBe("open");
    runs.rejectProposal(long!.id);
    // No `create`: the line makes no card, and an event says why.
    delete tracker.create;
    const made = await runs.propose("Here you go.\n\nPROPOSE file: Export the cart\nA body.\nEND PROPOSE\nPROPOSE later #12: next quarter", null);
    expect(made.map((p) => p.what)).toEqual(["move #12 to later"]);
    expect(db.suggestionCards("acme/widgets").map((c) => c.issue)).toEqual(["12"]);
    expect(db.events(10, "acme/widgets").find((e) => e.type === "proposal.failed")!.summary).toBe("file a new issue: Export the cart was not made: the fake tracker cannot file an issue from here");
  });

  it("accepts a move to next or later on its own after two hours, never a close, and not on a pattern the owner wants asked every time", async () => {
    extraRoles = [role("product-manager", "every 6h")];
    await runs.monitor();
    const [pm] = db.liveRuns();
    await says(pm!.id, "PROPOSE next #12 at 1: a\nPROPOSE later #34: b\nPROPOSE duplicate #56 of #12: c");
    const cards = db.suggestionCards("acme/widgets");
    const rule = db.addTriageRule({ project: "acme/widgets", kind: "proposal", pattern: "proposal: later", answer: "ask" });
    db.updateTriageRule(rule.id, { status: "ask" });
    // Too young: nothing moves. Three hours on (the monitor's clock): the harmless one goes, the asked-every-time and the close wait.
    await runs.monitor();
    expect(tracker.log.filter((l) => l.startsWith("mark ") || l.startsWith("close "))).toEqual([]);
    await runs.monitor(Date.now() + 3 * 3_600_000);
    expect(tracker.log.filter((l) => l.startsWith("mark ") || l.startsWith("close "))).toEqual(["mark 12 next"]);
    expect(db.getCard(cards[0]!.id)!.status).toBe("answered");
    expect(db.getCard(cards[1]!.id)!.status).toBe("open");
    expect(db.getCard(cards[2]!.id)!.status).toBe("open");
    expect(db.runEvents(pm!.id).find((e) => e.type === "proposal.auto")!.summary).toBe("accepted after two hours: move #12 to next, at 1");
  });

  it("cooldown: not again within the window, whatever the period", async () => {
    extraRoles = [parseRole("watch.md", "---\nname: watch\non: every 1h\ncooldown: 3h\n---\nWatch {{repo}}", "repository")];
    await runs.monitor();
    const [first] = db.liveRuns();
    expect(first).toMatchObject({ role: "watch" });
    await says(first!.id, "All quiet.");
    db.updateRun(first!.id, { started_at: Date.now() - 2 * 3_600_000 });
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    db.updateRun(first!.id, { started_at: Date.now() - 4 * 3_600_000 });
    await runs.monitor();
    expect(db.liveRuns()).toMatchObject([{ role: "watch" }]);
  });

  it("only: starts when such issues exist, and lists them in {{issues}}", async () => {
    extraRoles = [parseRole("triager.md", '---\nname: triager\non: every 1h\nonly: { label: "Bug report" }\n---\nTriage these:\n{{issues}}', "repository")];
    tracker.open = async () => [ISSUE, OTHER];
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    tracker.open = async () => [{ ...ISSUE, labels: ["Bug report"] }, OTHER];
    await runs.monitor();
    const [run] = db.liveRuns();
    expect(run).toMatchObject({ role: "triager" });
    expect(prompt(run!.id)).toBe(`Triage these:\n- 7 ${ISSUE.title} (${ISSUE.url})`);
  });

  it("on an event: starts on the event, with it in {{event}}, never on its own run's events nor on a trigger's", async () => {
    extraRoles = [parseRole("oncall.md", "---\nname: oncall\non: on deploy.failed\n---\nLook at {{event}}", "repository")];
    await runs.onEvent({ runId: null, actor: "code-host", type: "deploy.live", summary: "the deploy of #41 went live" });
    expect(db.liveRuns()).toEqual([]);
    await runs.onEvent({ runId: null, actor: "code-host", type: "deploy.failed", summary: "the deploy of #41 failed" });
    const [run] = db.liveRuns();
    expect(run).toMatchObject({ role: "oncall", issue: "schedule-oncall", branch: "main" });
    expect(prompt(run!.id)).toBe("Look at deploy.failed: the deploy of #41 failed");
    expect(db.runEvents(run!.id).find((e) => e.type === "trigger.start")!.summary).toBe("oncall runs on deploy.failed: the deploy of #41 failed");
    // Once: a second event while it runs starts nothing; one its own run writes never does.
    await runs.onEvent({ runId: null, actor: "code-host", type: "deploy.failed", summary: "again" });
    expect(db.liveRuns()).toHaveLength(1);
    await says(run!.id, "Filed one issue.");
    await runs.onEvent({ runId: run!.id, actor: "shogun", type: "deploy.failed", summary: "written by the oncall run" });
    expect(db.liveRuns()).toEqual([]);
    await runs.onEvent({ runId: null, actor: "shogun", type: "trigger.start", summary: "x" });
    expect(db.liveRuns()).toEqual([]);
  });

  it("after-merge: runs once on a merged pull request, and not in a dry run", async () => {
    extraRoles = [role("notes", "after-merge")];
    await built();
    tracker.state = "merged";
    live = false;
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    live = true;
    await runs.monitor();
    const [notes] = db.liveRuns();
    expect(notes).toMatchObject({ role: "notes", issue: "7", pr: 41, branch: "main" });
    await says(notes!.id, "Release note written.");
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
    expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "notes")).toHaveLength(1);
  });

  it("a role it cannot place never runs", async () => {
    extraRoles = [role("audit", "nightly")];
    await runs.monitor();
    expect(db.liveRuns()).toEqual([]);
  });
});

describe("a run's folder", () => {
  const HOOK = join(import.meta.dirname, "..", "bin", "shogun-hook.mjs");
  const runDir = (id: string) => join(deps.dataDir, "runs", id);
  const mode = (path: string) => statSync(path).mode & 0o777;
  beforeEach(() => {
    deps.hookSecret = (id) => `secret-of-${id}`;
    runs = new RunManager(deps);
  });

  it("is its owner's alone: the folder and its launch script 700, every other file 600", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    expect(mode(runDir(run.id))).toBe(0o700);
    expect(mode(join(runDir(run.id), "launch.sh"))).toBe(0o700);
    for (const f of ["prompt.txt", "settings.json", "secret"]) expect(mode(join(runDir(run.id), f))).toBe(0o600);
  });

  it("keeps the hook secret in a file of its own, never in the launch script", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    expect(readFileSync(join(runDir(run.id), "secret"), "utf8").trim()).toBe(`secret-of-${run.id}`);
    expect(launchScript(run.id)).not.toContain("secret-of-");
    expect(launchScript(run.id)).not.toContain("SHOGUN_HOOK_SECRET");
  });

  it("closes every run's folder to the session's file tools, its own among them", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const deny: string[] = JSON.parse(readFileSync(join(runDir(run.id), "settings.json"), "utf8")).permissions.deny;
    for (const dir of ["runs", "hr"]) for (const tool of ["Read", "Edit"]) expect(deny).toContain(`${tool}(/${join(deps.dataDir, dir)}/**)`);
  });

  it("closes them to a Codex session's guard too", async () => {
    extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}", "built-in")];
    const run = await runs.start(ISSUE, "dispatcher");
    expect(mode(join(runDir(run.id), "hooks.toml"))).toBe(0o600);
    expect(readFileSync(join(runDir(run.id), "hooks.toml"), "utf8")).toContain(`${join(deps.dataDir, "runs")}/**`);
  });

  it("is where the forwarder reads the secret it sends", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const got = new Promise<string | undefined>((resolve) => {
      const server = createServer((req, res) => {
        res.end("{}");
        server.close();
        resolve(req.headers["x-shogun-token"] as string | undefined);
      }).listen(0, "127.0.0.1", () => {
        const portFile = join(deps.dataDir, "port.json");
        writeFileSync(portFile, JSON.stringify({ port: (server.address() as AddressInfo).port }));
        execFile(process.execPath, [HOOK, "Stop"], { env: { ...process.env, SHOGUN_RUN_ID: run.id, SHOGUN_PORT_FILE: portFile, SHOGUN_RUN_DIR: runDir(run.id), SHOGUN_HOOK_SECRET: "" } }).stdin?.end("{}");
      });
    });
    expect(await got).toBe(`secret-of-${run.id}`);
  });
});

describe("a restart of the daemon", () => {
  const HOOK = join(import.meta.dirname, "..", "bin", "shogun-hook.mjs");
  const runDir = (id: string) => join(deps.dataDir, "runs", id);
  /** Runs the hook forwarder as a session would, with a port file that points at a port nobody listens on. */
  const forward = (id: string, event: string, payload: Record<string, unknown>) => {
    const portFile = join(deps.dataDir, "port.json");
    writeFileSync(portFile, JSON.stringify({ port: 9 }));
    execFileSync(process.execPath, [HOOK, event], { input: JSON.stringify(payload), env: { ...process.env, SHOGUN_RUN_ID: id, SHOGUN_PORT_FILE: portFile, SHOGUN_RUN_DIR: runDir(id) } });
  };
  /** A transcript whose last assistant message is this. */
  const transcript = (id: string, text: string) => {
    const path = join(runDir(id), "session.jsonl");
    writeFileSync(path, `${JSON.stringify({ type: "user", message: { role: "user", content: "Review it" } })}\n${JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } })}\n`);
    return path;
  };

  it("gives a session the run's directory, where the forwarder keeps what it could not send", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    expect(launchScript(run.id)).toContain(`SHOGUN_RUN_DIR='${runDir(run.id)}'`);
  });

  it("gives a session a temp folder of its own, 700, the one temp folder the guard lets a command outside the sandbox read from", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const tmp = join(deps.tmpRoot!, "shogun-" + run.id);
    expect(statSync(tmp).mode & 0o777).toBe(0o700);
    expect(launchScript(run.id)).toContain("TMPDIR='" + tmp + "'");
    expect(launchScript(run.id)).toContain("CLAUDE_CODE_TMPDIR='" + tmp + "'");
  });

  it("applies a turn's end sent while it was stopped, and the run ends on its outcome instead of an idle card", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    forward(run.id, "Stop", { last_assistant_message: "Opened the pull request.\n\nREADY PR 41" });
    expect(readFileSync(join(runDir(run.id), "spool.jsonl"), "utf8")).toContain("READY PR 41");
    db.updateRun(run.id, { last_event_at: Date.now() - 200_000 });
    sessions.screen = "────\n❯ \n────\n";
    await new RunManager(deps).monitor();
    expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.openCards().map((c) => c.kind)).toEqual(["report"]);
    expect(existsSync(join(runDir(run.id), "spool.jsonl"))).toBe(false);
  });

  it("applies the spool, in order, before a hook that arrives once it is back", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    forward(run.id, "SessionStart", { session_id: "abc" });
    forward(run.id, "UserPromptSubmit", { prompt: "carry on" });
    const back = new RunManager(deps);
    await back.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    expect(db.getRun(run.id)).toMatchObject({ status: "done", session_id: "abc" });
    const types = db.runEvents(run.id).map((e) => e.type).reverse();
    expect(types.indexOf("prompt")).toBeLessThan(types.indexOf("turn.end"));
  });

  it("applies a signal once, though it was delivered and spooled", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.checks = "pending";
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" }, "s1");
    writeFileSync(join(runDir(run.id), "spool.jsonl"), `${JSON.stringify({ id: "s1", event: "Stop", payload: { last_assistant_message: "READY PR 41" } })}\n`);
    await runs.monitor();
    expect(db.runEvents(run.id).filter((e) => e.type === "turn.end")).toHaveLength(1);
  });

  it("reads a reviewer's verdict from its transcript when the turn's end was lost, and leaves no idle card", async () => {
    review = true;
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    const reviewer = db.liveRuns()[0]!;
    await runs.onHook(reviewer.id, "SessionStart", { session_id: "rev", transcript_path: transcript(reviewer.id, "Looking at the diff.") });
    // The reviewer ends while the daemon restarts, and its Stop hook reaches nobody.
    transcript(reviewer.id, "The change does what the issue asks.\n\nREVIEW OK");
    db.updateRun(reviewer.id, { last_event_at: Date.now() - 200_000 });
    sessions.screen = "────\n❯ \n────\n";
    const back = new RunManager(deps);
    await back.monitor();
    expect(db.getRun(reviewer.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41 });
    expect(db.openCards().map((c) => c.kind)).toEqual(["report"]);
    expect(db.runEvents(reviewer.id).filter((e) => e.type === "turn.end")).toHaveLength(1);
    await back.monitor();
    expect(db.runEvents(reviewer.id).filter((e) => e.type === "turn.end")).toHaveLength(1);
  });

  it("does not apply again a turn it already heard, nor a message without an outcome", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc", transcript_path: transcript(run.id, "BLOCKED: the issue does not say which framework") });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: the issue does not say which framework" });
    await new RunManager(deps).monitor();
    expect(db.runEvents(run.id).filter((e) => e.type === "turn.end")).toHaveLength(1);
    const other = await runs.start(OTHER, "dispatcher");
    await runs.onHook(other.id, "SessionStart", { session_id: "def", transcript_path: transcript(other.id, "Reading the router.") });
    await new RunManager(deps).monitor();
    expect(status(other.id)).toBe("working");
    expect(db.runEvents(other.id).some((e) => e.type === "turn.end")).toBe(false);
  });
});

describe("the deploys", () => {
  const MIN = 60_000;
  let deploys: DeployRun[] = [];
  let reran: number[] = [];
  const dep = (startedAt: number, over: Partial<DeployRun> = {}): DeployRun => ({ id: 9000 + deploys.length, name: "deploy", status: "completed", conclusion: "success", head: "abc", startedAt, finishedAt: startedAt + 10 * MIN, url: `https://github.com/acme/widgets/actions/runs/${9000 + deploys.length}`, ...over });
  /** A builder whose pull request merged `ago` ms ago. */
  const merged = async (ago: number) => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { status: "done", outcome: "ready", pr: 41, ended_at: Date.now() - ago - MIN, merged_at: Date.now() - ago });
    return db.getRun(run.id)!;
  };
  const types = (id: string | null) => db.events(100, "acme/widgets").filter((e) => e.run_id === id).map((e) => e.type);

  beforeEach(() => {
    deploys = [];
    reran = [];
    tracker.deploys = async () => deploys;
    tracker.rerunWorkflow = async (id: number, failedOnly?: boolean) => void reran.push(failedOnly ? -id : id);
    tracker.deployJobs = undefined;
    runs = new RunManager({ ...deps, deploySource: () => ({ kind: "workflow", name: "deploy.yml" }) });
  });

  it("says the release is live when the deploy job passed and a later job failed, and reruns only the failed jobs", async () => {
    await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
    tracker.deployJobs = async () => [
      { name: "build", conclusion: "success" },
      { name: "deploy", conclusion: "success" },
      { name: "smoke", conclusion: "failure" },
    ];
    await runs.monitor();
    const [card] = db.openCards();
    expect(card!.question).toBe("#7 Add a health endpoint\nthe release of #41 is live; smoke failed after it: rerun the failed jobs, or open a ci-fixer on main?");
    expect(card!.choices.map((c) => c.label)).toEqual(["rerun the failed jobs", "fix the base (ci-fixer)"]);
    await runs.answer(card!.id, { option: 0 });
    expect(reran).toEqual([-9000]);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "rerun the failed jobs" });
    expect(db.events(100, "acme/widgets").find((e) => e.type === "deploy.retry")!.summary).toBe("deploy 9000: its failed jobs asked to run again");
  });

  it("counts a release live everywhere once its deploy job passed, and keeps the card open until the later jobs pass", async () => {
    const merge = await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
    tracker.deployJobs = async () => [
      { name: "deploy", conclusion: "success" },
      { name: "smoke", conclusion: "failure" },
    ];
    await runs.monitor();
    expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live", live_at: deploys[0]!.finishedAt }]);
    expect(types(merge.id).filter((t) => t.startsWith("deploy."))).toEqual(["deploy.failed", "deploy.live"]);
    expect(db.events(100, "acme/widgets").find((e) => e.type === "deploy.failed")!.summary).toBe(`deploy 9000 is live, but smoke failed after it carrying #41: ${deploys[0]!.url}`);
    const [card] = db.openCards();
    expect(card!.question).toContain("the release of #41 is live; smoke failed after it");
    // Read again on the next pass: still live, the card still open.
    await runs.monitor();
    expect(db.getCard(card!.id)!.status).toBe("open");
    // The failed jobs pass on their rerun: the card is done with.
    deploys = [{ ...deploys[0]!, conclusion: "success", finishedAt: Date.now() }];
    await runs.monitor();
    expect(db.getCard(card!.id)!.status).toBe("dismissed");
    expect(db.shipped("acme/widgets")[0]!.state).toBe("live");
  });

  it("retries the whole deploy when the deploy job itself failed, or its jobs cannot be read", async () => {
    await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
    tracker.deployJobs = async () => [
      { name: "deploy", conclusion: "failure" },
      { name: "smoke", conclusion: "skipped" },
    ];
    await runs.monitor();
    const [card] = db.openCards();
    expect(card!.choices.map((c) => c.label)).toEqual(["retry the deploy", "fix the base (ci-fixer)"]);
    await runs.answer(card!.id, { option: 0 });
    expect(reran).toEqual([9000]);
    // Jobs that cannot be read leave the card as it was.
    deploys = [deploys[0]!, dep(Date.now() - 5 * MIN, { conclusion: "failure" })];
    tracker.deployJobs = async () => {
      throw new Error("HTTP 503");
    };
    await runs.monitor();
    expect(db.openCards()[0]!.choices[0]!.label).toBe("retry the deploy");
  });

  it("is not followed without a deploy workflow", async () => {
    await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN)];
    await new RunManager(deps).monitor();
    expect(db.shipped("acme/widgets")).toEqual([]);
  });

  it("tells a deploy once as it starts and once as it goes live, naming the merge it carries, and keeps where the merge stands", async () => {
    const run = await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { status: "in_progress", conclusion: null, finishedAt: null })];
    await runs.monitor();
    expect(types(run.id)).toContain("deploy.started");
    expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "deploying", live_at: null, deploy_run: 9000 }]);
    await runs.monitor();
    expect(types(run.id).filter((t) => t === "deploy.started")).toHaveLength(1);
    deploys = [{ ...deploys[0]!, status: "completed", conclusion: "success", finishedAt: Date.now() - 8 * MIN }];
    await runs.monitor();
    const live = db.runEvents(run.id).find((e) => e.type === "deploy.live")!;
    expect(live.summary).toMatch(/^pull request #41 is live: deploy 9000 finished 2[12] min after the merge$/);
    expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live", deploy_run: 9000 }]);
    await runs.monitor();
    expect(types(run.id).filter((t) => t === "deploy.live")).toHaveLength(1);
  });

  it("opens one card on the issue when the deploy fails: retry it runs the workflow again, and the card closes once a later deploy is live", async () => {
    const run = await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
    await runs.monitor();
    expect(types(run.id)).toContain("deploy.failed");
    const [card] = db.openCards();
    expect(card).toMatchObject({ kind: "stuck", run_id: null, issue: "7" });
    expect(card!.question).toBe("#7 Add a health endpoint\nthe deploy of #41 failed: retry it, or open a ci-fixer on main?");
    expect(card!.choices.map((c) => c.label)).toEqual(["retry the deploy", "fix the base (ci-fixer)"]);
    await runs.monitor();
    expect(db.openCards()).toHaveLength(1);
    await runs.answer(card!.id, { option: 0 });
    expect(reran).toEqual([9000]);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "retry the deploy" });
    // The deploy fails again: a new card; then a run goes green and the card goes with it.
    deploys = [deploys[0]!, dep(Date.now() - 5 * MIN, { conclusion: "failure" })];
    await runs.monitor();
    const [again] = db.openCards();
    expect(again).toMatchObject({ kind: "stuck", issue: "7" });
    deploys = [...deploys, dep(Date.now() - 2 * MIN)];
    await runs.monitor();
    expect(db.getCard(again!.id)).toMatchObject({ status: "dismissed", answer: "pull request #41 is live" });
    expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live" }]);
  });

  it("starts no base ci-fixer for a deploy that failed with the code's checks green: the card is the deploy's, and the base is read without the deploy workflow's jobs", async () => {
    const run = await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
    // The base as the code host reports it: the deploy's smoke job is not among the checks that test the code.
    tracker.base = { head: "deadbeef1234", checks: "green", failed: [], url: "https://github.com/acme/widgets/commit/deadbeef1234" };
    const other = await runs.start(OTHER, "dispatcher");
    tracker.checks = "red";
    tracker.failed = ["Smoke check production"];
    await runs.onHook(other.id, "Stop", { last_assistant_message: "READY PR 42" });
    await runs.monitor();
    expect(tracker.baseAsked.length).toBeGreaterThan(0);
    expect(new Set(tracker.baseAsked)).toEqual(new Set(["deploy.yml"]));
    expect(types(run.id)).toContain("deploy.failed");
    expect(types(other.id)).not.toContain("base.red");
    expect(db.liveRuns().filter((r) => r.issue.startsWith("base-"))).toEqual([]);
    expect(db.openCards().filter((c) => c.kind === "stuck")).toMatchObject([{ run_id: null, issue: "7" }]);
  });

  it("gives the base to a ci-fixer from the card", async () => {
    await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
    await runs.monitor();
    const [card] = db.openCards();
    await runs.answer(card!.id, { option: 1 });
    expect(db.liveRuns().map((r) => [r.role, r.issue])).toEqual([["ci-fixer", "base-deadbee"]]);
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "fix the base (ci-fixer)" });
  });

  describe("a check that keeps failing deploy after deploy", () => {
    /** Issue 8's pull request #42, merged `ago` ms ago. */
    const mergedOther = async (ago: number) => {
      const run = await runs.start(OTHER, "dispatcher");
      db.updateRun(run.id, { status: "done", outcome: "ready", pr: 42, ended_at: Date.now() - ago - MIN, merged_at: Date.now() - ago });
      return db.getRun(run.id)!;
    };

    beforeEach(() => {
      tracker.deployJobs = async () => [
        { name: "deploy", conclusion: "success" },
        { name: "smoke", conclusion: "failure" },
      ];
    });

    it("adds a later deploy that fails the same check to the open card instead of opening another", async () => {
      await merged(60 * MIN);
      deploys = [dep(Date.now() - 50 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      const [card] = db.openCards();
      const other = await mergedOther(30 * MIN);
      deploys = [deploys[0]!, dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      await runs.monitor();
      const stuck = db.openCards().filter((c) => c.kind === "stuck");
      expect(stuck.map((c) => c.id)).toEqual([card!.id]);
      // One question, as asked the first time; the detail lists each deploy with what it carried.
      expect(stuck[0]!.question).toBe(card!.question);
      expect(stuck[0]!.detail).toBe(
        [
          "https://github.com/acme/widgets/issues/7",
          "",
          "smoke failed after each of these 2 deploys went live:",
          "- deploy 9000, carrying #41: https://github.com/acme/widgets/actions/runs/9000",
          "- deploy 9001, carrying #42: https://github.com/acme/widgets/actions/runs/9001",
        ].join("\n"),
      );
      expect(db.runEvents(other.id).filter((e) => e.type === "card.updated").map((e) => e.summary)).toEqual(["smoke failed after deploy 9001 too carrying #42: added to the card already open on it, 2 deploys now"]);
      expect(db.runEvents(other.id).filter((e) => e.type === "card")).toEqual([]);
      // Its rerun reruns the latest deploy's failed jobs.
      expect(stuck[0]!.choices[0]).toMatchObject({ label: "rerun the failed jobs", description: "only the failed jobs of deploy 9001 run again; the release is not deployed again" });
      await runs.answer(card!.id, { option: 0 });
      expect(reran).toEqual([-9001]);
    });

    it("adds it to a snoozed card too, and opens a card of its own for a different check", async () => {
      await merged(60 * MIN);
      deploys = [dep(Date.now() - 50 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      const [card] = db.openCards();
      db.snoozeCard(card!.id, Date.now() + 60 * MIN);
      await mergedOther(30 * MIN);
      deploys = [deploys[0]!, dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      expect(db.openCards().filter((c) => c.kind === "stuck")).toEqual([]);
      expect(db.getCard(card!.id)!.detail).toContain("- deploy 9001, carrying #42");
      // Another check fails after the next deploy: that is another question.
      tracker.deployJobs = async () => [
        { name: "deploy", conclusion: "success" },
        { name: "migrations", conclusion: "failure" },
      ];
      const third = await runs.start({ ...OTHER, id: "9", title: "Add a ping endpoint" }, "dispatcher");
      db.updateRun(third.id, { status: "done", outcome: "ready", pr: 43, ended_at: Date.now() - 11 * MIN, merged_at: Date.now() - 10 * MIN });
      deploys = [...deploys, dep(Date.now() - 5 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      expect(db.openCards().filter((c) => c.kind === "stuck").map((c) => c.question)).toEqual(["#9 Add a ping endpoint\nthe release of #43 is live; migrations failed after it: rerun the failed jobs, or open a ci-fixer on main?"]);
    });

    it("folds the cards an older build opened one per failed deploy into the oldest", async () => {
      const a = await merged(60 * MIN);
      const b = await mergedOther(30 * MIN);
      const old = (run: Run, pr: number, deploy: number) => {
        const card = db.openCard({ project: "acme/widgets", run_id: null, issue: run.issue, kind: "stuck", question: `#${run.issue} ${run.title}\nthe release of #${pr} is live; smoke failed after it: rerun the failed jobs, or open a ci-fixer on main?`, detail: `${run.url}\n\nhttps://github.com/acme/widgets/actions/runs/${deploy}`, choices: [{ label: "rerun the failed jobs" }] });
        db.setSetting(`acme/widgets:deploy.card:${card.id}`, String(deploy));
        return card;
      };
      const first = old(a, 41, 9000);
      const second = old(b, 42, 9001);
      deploys = [dep(Date.now() - 50 * MIN, { conclusion: "failure" }), dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      db.setSetting("acme/widgets:deploys", JSON.stringify({ 9000: "live", 9001: "live" }));
      await runs.monitor();
      expect(db.getCard(second.id)).toMatchObject({ status: "dismissed", answer: `the same failure as card ${first.id}` });
      const kept = db.getCard(first.id)!;
      expect(kept.status).toBe("open");
      expect(kept.detail).toContain("smoke failed after each of these 2 deploys went live:\n- deploy 9000, carrying #41: https://github.com/acme/widgets/actions/runs/9000\n- deploy 9001, carrying #42: https://github.com/acme/widgets/actions/runs/9001");
      expect(db.events(100, "acme/widgets").find((e) => e.type === "card.closed")!.summary).toBe("2 cards asked about smoke failing after a deploy: one is kept, with all 2 deploys on it, and the other is closed");
    });
  });

  describe("a release whose check failed after it went live", () => {
    const HOLD = "the last deploy went live and smoke failed after it: auto-merge waits until a deploy passes or the owner answers its card";
    const waits = (id: string) => db.runEvents(id).filter((e) => e.type === "merge.wait").map((e) => e.summary);
    const merges = () => tracker.log.filter((l) => l.startsWith("merge "));
    /** Issue 8's pull request #42, built and passed by the reviewer; returns the reviewer's run. */
    const reviewed = async () => {
      const builder = await runs.start(OTHER, "dispatcher");
      await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 42" });
      const reviewer = db.liveRuns().find((r) => r.role === "reviewer")!;
      await runs.onHook(reviewer.id, "Stop", { last_assistant_message: "Read the diff.\n\nREVIEW OK" });
      return db.getRun(reviewer.id)!;
    };
    beforeEach(() => {
      review = true;
      merge = { auto: true, method: "squash" };
      tracker.deployJobs = async () => [
        { name: "deploy", conclusion: "success" },
        { name: "smoke", conclusion: "failure" },
      ];
    });

    it("holds auto-merge with the pull request in its place in the line, and merges it once a later deploy passes", async () => {
      await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      const [card] = db.openCards();
      expect(card!.detail).toBe(
        ["https://github.com/acme/widgets/issues/7", "", "smoke failed after this deploy went live:", "- deploy 9000, carrying #41: https://github.com/acme/widgets/actions/runs/9000", "", "Auto-merge waits while this card is open: it goes on once a deploy passes or you answer."].join("\n"),
      );
      const reviewer = await reviewed();
      expect(reviewer.status).toBe("checking");
      expect(waits(reviewer.id)).toEqual([`pull request #42 waits to merge: ${HOLD}`]);
      expect(runs.mergeLineView()).toMatchObject([{ pr: 42, place: 1, text: HOLD }]);
      // Said once, however many passes it waits.
      await runs.monitor();
      await runs.monitor();
      expect(waits(reviewer.id)).toHaveLength(1);
      expect(merges()).toEqual([]);
      expect(db.getRun(reviewer.id)!.status).toBe("checking");
      // A later deploy passes: the card closes, and the line moves.
      deploys = [...deploys, dep(Date.now() - 2 * MIN)];
      await runs.monitor();
      await runs.monitor();
      expect(db.getCard(card!.id)).toMatchObject({ status: "dismissed", answer: "deploy 9001 passed" });
      expect(db.events(100, "acme/widgets").find((e) => e.type === "card.closed")!.summary).toBe("deploy 9001 passed: the card on smoke failing after a deploy is closed, and auto-merge goes on");
      expect(merges()).toEqual(["merge 42 squash 1f3a9c0"]);
    });

    it("goes on once the owner answers the card", async () => {
      await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      const reviewer = await reviewed();
      expect(runs.deployHold()).toBe(HOLD);
      expect(merges()).toEqual([]);
      await runs.answer(db.openCards()[0]!.id, { option: 0 });
      expect(runs.deployHold()).toBeNull();
      await runs.monitor();
      expect(merges()).toEqual(["merge 42 squash 1f3a9c0"]);
      expect(db.getRun(reviewer.id)!.status).toBe("done");
    });

    it("keeps holding while the card is snoozed, and leaves a handed-over pull request with the owner", async () => {
      await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      db.snoozeCard(db.openCards()[0]!.id, Date.now() + 60 * MIN);
      expect(db.openCards()).toEqual([]);
      await reviewed();
      await runs.monitor();
      expect(merges()).toEqual([]);
      expect(runs.deployHold()).toBe(HOLD);
    });

    it("does not hold with the switch off, when auto-merge is off, or on a deploy that failed outright", async () => {
      await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      expect(db.openCards()).toHaveLength(1);
      merge = { ...merge, holdOnFailedDeploy: false } as typeof merge;
      expect(runs.deployHold()).toBeNull();
      await reviewed();
      expect(merges()).toEqual(["merge 42 squash 1f3a9c0"]);
      merge = { auto: false, method: "squash" };
      expect(runs.deployHold()).toBeNull();
      // A deploy whose deploy job failed left production as it was: its card asks, and nothing is held.
      merge = { auto: true, method: "squash" };
      await runs.answer(db.openCards().find((c) => c.kind === "stuck")!.id, { option: 0 });
      tracker.deployJobs = async () => [{ name: "deploy", conclusion: "failure" }];
      for (const r of db.mergedRuns(0, "acme/widgets").filter((r) => r.pr === 42)) db.updateRun(r.id, { merged_at: Date.now() - 10 * MIN });
      deploys = [deploys[0]!, dep(Date.now() - 5 * MIN, { conclusion: "failure" })];
      await runs.monitor();
      expect(db.openCards().filter((c) => c.kind === "stuck").map((c) => c.question)).toEqual(["#8 Add a version endpoint\nthe deploy of #42 failed: retry it, or open a ci-fixer on main?"]);
      expect(runs.deployHold()).toBeNull();
    });
  });

  it("keeps a merge live once its deploy is no longer among the runs read", async () => {
    await merged(30 * MIN);
    deploys = [dep(Date.now() - 20 * MIN)];
    await runs.monitor();
    expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live", deploy_run: 9000 }]);
    deploys = [];
    await runs.monitor();
    expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live", deploy_run: 9000 }]);
  });

  describe("followed through a commit status", () => {
    let asked: Array<[string, string, number]> = [];
    beforeEach(() => {
      asked = [];
      tracker.deploys = async () => {
        throw new Error("the workflow is not what this project follows");
      };
      tracker.deployStatuses = async (context, base, since) => (asked.push([context, base, since]), deploys);
      runs = new RunManager({ ...deps, deploySource: () => ({ kind: "status", name: "deploy/production" }) });
    });

    it("moves the pull request from merged to live on the strip once the status is success", async () => {
      const config = ConfigSchema.parse({ codeHost: { deployStatus: "deploy/production" } });
      // The pipeline as the API builds it: `shipped` from the table, given while deploys are followed.
      const strip = () => {
        const shipped = deploySource(config) ? new Map(db.shipped("acme/widgets").map((s) => [s.pr, { state: s.state, liveAt: s.live_at }])) : undefined;
        const v = pipelineView({ config, mode: "live", plan: null, live: db.liveRuns("acme/widgets"), cards: [], handed: [], merged: db.mergedRuns(Date.now() - 7 * 86_400_000, "acme/widgets"), shipped, now: Date.now() });
        return Object.fromEntries(v.stages.filter((s) => s.key === "merged" || s.key === "live").map((s) => [s.key, s.items.map((x) => x.pr)]));
      };
      await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { name: "deploy/production", status: "in_progress", conclusion: null, finishedAt: null })];
      await runs.monitor();
      expect(strip()).toEqual({ merged: [41], live: [] });
      deploys = [{ ...deploys[0]!, status: "completed", conclusion: "success", finishedAt: Date.now() - 8 * MIN }];
      await runs.monitor();
      expect(strip()).toEqual({ merged: [], live: [41] });
    });

    it("is deploying while the status is pending, then live once it is success, telling each once", async () => {
      const run = await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { name: "deploy/production", status: "in_progress", conclusion: null, finishedAt: null })];
      await runs.monitor();
      expect(asked[0]![0]).toBe("deploy/production");
      expect(asked[0]![1]).toBe("main");
      expect(asked[0]![2]).toBe(run.merged_at);
      expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "deploying", live_at: null }]);
      await runs.monitor();
      deploys = [{ ...deploys[0]!, status: "completed", conclusion: "success", finishedAt: Date.now() - 8 * MIN }];
      await runs.monitor();
      expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live", deploy_run: 9000 }]);
      expect(types(run.id).filter((t) => t === "deploy.started")).toHaveLength(1);
      expect(types(run.id).filter((t) => t === "deploy.live")).toHaveLength(1);
      // Live is done with: nothing is read for it again.
      const calls = asked.length;
      await runs.monitor();
      expect(types(run.id).filter((t) => t === "deploy.live")).toHaveLength(1);
      expect(asked.slice(calls).every(([, , since]) => since === run.merged_at)).toBe(true);
    });

    it("opens a card without retry when the status fails: the ci-fixer is the only choice", async () => {
      const run = await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { name: "deploy/production", conclusion: "failure" })];
      await runs.monitor();
      expect(types(run.id)).toContain("deploy.failed");
      const [card] = db.openCards();
      expect(card).toMatchObject({ kind: "stuck", run_id: null, issue: "7" });
      expect(card!.question).toBe("#7 Add a health endpoint\nthe deploy of #41 failed: open a ci-fixer on main?");
      expect(card!.choices.map((c) => c.label)).toEqual(["fix the base (ci-fixer)"]);
    });

    it("opens no card for a failed status when there is no ci-fixer to offer; the event says it", async () => {
      const run = await merged(30 * MIN);
      (tracker as { baseChecks?: unknown }).baseChecks = undefined;
      deploys = [dep(Date.now() - 20 * MIN, { name: "deploy/production", conclusion: "failure" })];
      await runs.monitor();
      expect(types(run.id)).toContain("deploy.failed");
      expect(db.openCards()).toEqual([]);
      expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "failed" }]);
    });

    it("keeps a merge live once its status is no longer among those read", async () => {
      await merged(30 * MIN);
      deploys = [dep(Date.now() - 20 * MIN, { name: "deploy/production" })];
      await runs.monitor();
      expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live" }]);
      deploys = [];
      await runs.monitor();
      expect(db.shipped("acme/widgets")).toMatchObject([{ pr: 41, state: "live", deploy_run: 9000 }]);
    });
  });
});

describe("a red base branch", () => {
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");
  const types = (id: string) => db.runEvents(id).map((e) => e.type);
  /** A builder run whose pull request is red on its push, `failed` being the checks that fail. */
  const redPush = async (failed: string[], issue = ISSUE, pr = 41) => {
    const run = await runs.start(issue, "dispatcher");
    tracker.checks = "red";
    tracker.failed = failed;
    await runs.onHook(run.id, "Stop", { last_assistant_message: `READY PR ${pr}` });
    return db.getRun(run.id)!;
  };
  const fixers = () => db.liveRuns().filter((r) => r.role === "ci-fixer");

  beforeEach(() => {
    review = true;
    tracker.base = { head: "deadbeef1234", checks: "red", failed: ["test", "lint"], url: "https://github.com/acme/widgets/commit/deadbeef1234" };
  });

  it("reads the pull request itself when a builder says blocked with one open: no card, the base's fixer starts", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.checks = "red";
    tracker.failed = ["test"];
    tracker.prForBranch = async (branch: string) => (branch === run.branch ? 41 : null);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Opened PR #41.\n\nBLOCKED: CI stays red on a test this branch did not touch" });
    expect(db.openCards(undefined, undefined, true)).toEqual([]);
    expect(db.getRun(run.id)).toMatchObject({ status: "checking", pr: 41 });
    expect(db.runEvents(run.id).find((e) => e.type === "blocked.pr")!.summary).toBe("the builder said blocked (CI stays red on a test this branch did not touch), but pull request #41 is open: shogun-flow reads it itself");
    expect(types(run.id)).toContain("base.red");
    expect(fixers()).toHaveLength(1);
  });

  it("opens the blocked card when the builder's checkout holds a commit its open pull request does not: what is open is not its work", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.prForBranch = async (branch: string) => (branch === run.branch ? 41 : null);
    workspace.at = "9e8d7c6";
    try {
      await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: I could not push the commit" });
      expect(db.getRun(run.id)).toMatchObject({ status: "idle" });
      expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["blocked"]);
      expect(types(run.id)).not.toContain("blocked.pr");
      expect(db.runEvents(run.id).find((e) => e.type === "blocked.unpushed")!.summary).toBe("pull request #41 is at 1f3a9c0 but the run's checkout is at 9e8d7c6: what it did is not pushed, so the pull request is not read as its push");
    } finally {
      workspace.at = "1f3a9c0";
    }
  });

  it("reads again, on the first pass after a start, a blocked card an older build left on a builder whose pull request is open", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    // The card as an older build opened it: the builder blocked, its pull request known on the run.
    db.updateRun(run.id, { pr: 41, status: "idle" });
    const card = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "blocked", question: "PR #41 is open but CI stays red on main" });
    tracker.checks = "red";
    tracker.failed = ["test"];
    await new RunManager(deps).monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", answer: "pull request #41 is open: shogun-flow reads it itself" });
    expect(db.getRun(run.id)).toMatchObject({ status: "checking", pr: 41 });
    expect(types(run.id)).toContain("base.red");
    expect(fixers()).toHaveLength(1);
  });

  it("closes the base fixer's card and stops it once the base is green again", async () => {
    await redPush(["test"]);
    const [fixer] = fixers();
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "BLOCKED: the code host will not start jobs on main" });
    const [card] = db.openCards().filter((c) => c.run_id === fixer!.id);
    expect(card).toBeDefined();
    tracker.base = { head: "cafe00001234", checks: "green", failed: [], url: "https://github.com/acme/widgets/commit/cafe00001234" };
    await runs.monitor();
    expect(db.getCard(card!.id)).toMatchObject({ status: "dismissed", answer: "main is green again at cafe000" });
    expect(db.getRun(fixer!.id)!.status).toBe("stopped");
  });

  it("holds a pull request whose failing checks fail on the base too, without a card, and starts one ci-fixer on the base", async () => {
    const builder = await redPush(["test"]);
    expect(builder).toMatchObject({ status: "checking", pr: 41 });
    expect(db.openCards()).toEqual([]);
    expect(db.runEvents(builder.id).find((e) => e.type === "base.red")!.summary).toBe("pull request #41 waits for main's checks: test fail on main at deadbee too");
    const [fixer, ...others] = fixers();
    expect(others).toEqual([]);
    expect(fixer).toMatchObject({ issue: "base-deadbee", title: "main is red at deadbee: test, lint", branch: "shogun/base-deadbee", pr: null, url: "https://github.com/acme/widgets/commit/deadbeef1234" });
    expect(prompt(fixer!.id)).toContain("main itself is red at deadbeef1234 (test, lint fail there)");
    expect(db.runEvents(fixer!.id).find((e) => e.type === "fix.base")!.summary).toBe("main is red at deadbee (test, lint): ci-fixer fixes it on a branch of its own");
    // The base is no issue in the tracker: nothing claimed for it.
    expect(tracker.log).toEqual(["claim 7"]);

    // A later pass, and a second pull request held the same way, start no second fixer; the hold is written once.
    await runs.monitor();
    const other = await redPush(["test", "lint"], OTHER, 42);
    expect(other.status).toBe("checking");
    expect(fixers()).toHaveLength(1);
    expect(types(builder.id).filter((t) => t === "base.red")).toHaveLength(1);
    expect(types(other.id)).toContain("base.red");
    expect(db.openCards()).toEqual([]);

    // The fixer's own pull request is handed to the owner once green, unreviewed, with no issue to label.
    tracker.checks = "green";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "Fixed the flaky test.\n\nREADY PR 44" });
    expect(db.getRun(fixer!.id)).toMatchObject({ status: "done", outcome: "ready", pr: 44 });
    expect(tracker.log).toEqual(["claim 7", "claim 8"]);
    expect(db.openCards()).toMatchObject([{ kind: "report", run_id: fixer!.id }]);
    expect(db.liveRuns().map((r) => r.id).sort()).toEqual([builder.id, other.id].sort());
  });

  it("updates the held pull request once the base is green, so its checks run again, and goes on from there", async () => {
    const builder = await redPush(["test"]);
    const [fixer] = fixers();
    tracker.checks = "green";
    await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "READY PR 44" });
    tracker.mergedPrs.add(44);
    // The fix merged: the base moved and is green; the held pull request is still red at its old head.
    tracker.base = { head: "0123456789ab", checks: "green", failed: [], url: "https://github.com/acme/widgets/commit/0123456789ab" };
    tracker.checks = "red";
    tracker.behindBase.add(41);
    await runs.monitor();
    expect(db.runEvents(builder.id).find((e) => e.type === "base.green")!.summary).toBe("pull request #41 no longer waits for main: main is green again at 0123456; its checks run again");
    expect(tracker.log).toContain("update 41 1f3a9c0");
    expect(status(builder.id)).toBe("checking");
    expect(db.openCards().filter((c) => c.run_id === builder.id)).toEqual([]);
    tracker.checks = "pending";
    await runs.monitor();
    expect(status(builder.id)).toBe("checking");
    tracker.checks = "green";
    await runs.monitor();
    expect(db.getRun(builder.id)).toMatchObject({ status: "done", outcome: "review", pr: 41 });
    expect(db.liveRuns()).toMatchObject([{ role: "reviewer", pr: 41 }]);
  });

  it("asks for the checks again when the base went green without moving", async () => {
    const builder = await redPush(["test"]);
    tracker.base = { ...tracker.base, checks: "green", failed: [] };
    await runs.monitor();
    expect(types(builder.id)).toContain("base.green");
    expect(tracker.log).toContain("rerun 41");
    expect(tracker.log.filter((l) => l.startsWith("update"))).toEqual([]);
    expect(status(builder.id)).toBe("checking");
  });

  it("sends a pull request whose red is its own to a ci-fixer, though the base is red", async () => {
    const builder = await redPush(["build"]);
    expect(db.getRun(builder.id)).toMatchObject({ status: "done", outcome: "fix" });
    expect(fixers()).toMatchObject([{ issue: "7", pr: 41 }]);
    expect(types(builder.id)).not.toContain("base.red");
  });

  it("does the same for a handed-over pull request: no card, no ci-fixer on it, updated once the base is green", async () => {
    review = false;
    tracker.base = { ...tracker.base, checks: "green", failed: [] };
    const builder = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
    await runs.answer(db.openCards()[0]!.id, {});
    tracker.base = { ...tracker.base, checks: "red", failed: ["test", "lint"] };
    tracker.checks = "red";
    tracker.failed = ["lint"];
    await runs.monitor();
    expect(db.runEvents(builder.id).find((e) => e.type === "base.red")!.summary).toBe("pull request #41 waits for main's checks: lint fail on main at deadbee too");
    expect(db.openCards()).toEqual([]);
    expect(fixers()).toMatchObject([{ issue: "base-deadbee" }]);
    expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "ci-fixer")).toEqual([]);

    await runs.stop(fixers()[0]!.id);
    tracker.base = { head: "0123456789ab", checks: "green", failed: [], url: "https://github.com/acme/widgets/commit/0123456789ab" };
    tracker.behindBase.add(41);
    await runs.monitor();
    expect(types(builder.id)).toContain("base.green");
    expect(tracker.log).toContain("update 41 1f3a9c0");
    expect(db.setting("acme/widgets:keep.up:41")).toBe("1f3a9c0");
  });

  it("decides nothing without the names of the checks, or a code host that cannot read the base", async () => {
    const builder = await redPush([]);
    expect(db.getRun(builder.id)).toMatchObject({ status: "done", outcome: "fix" });
    await runs.stop(fixers()[0]!.id);
    (tracker as { baseChecks?: unknown }).baseChecks = undefined;
    const other = await redPush(["test"], OTHER, 42);
    expect(db.getRun(other.id)).toMatchObject({ status: "done", outcome: "fix" });
    expect(fixers()).toMatchObject([{ issue: "8", pr: 42 }]);
  });

  describe("one problem, not one per pull request", () => {
    const green = { head: "deadbeef1234", checks: "green" as const, failed: [], done: ["test", "lint"], url: "https://github.com/acme/widgets/commit/deadbeef1234" };
    const moved = { head: "0123456789ab", checks: "green" as const, failed: [], done: ["test", "lint"], url: "https://github.com/acme/widgets/commit/0123456789ab" };
    const SAID = "The test fails on main as well, this branch did not touch it.\n\nBASE RED: test\nBLOCKED: test fails on main too, which is not this pull request's to fix";
    const stuck = () => db.openCards().filter((c) => c.kind === "stuck");

    it("keeps a pull request waiting while the base's new head has not finished the check that failed, and starts no ci-fixer on it", async () => {
      tracker.base = { ...tracker.base, failed: ["test"], done: ["test", "lint"] };
      const builder = await redPush(["test"]);
      const [baseFixer] = fixers();
      await runs.stop(baseFixer!.id);
      // Another pull request merged: the base's head moved and its checks only just started.
      tracker.base = { head: "0123456789ab", checks: "pending", failed: [], done: [], url: "https://github.com/acme/widgets/commit/0123456789ab" };
      tracker.behindBase.add(41);
      await runs.monitor();
      expect(types(builder.id)).not.toContain("base.green");
      expect(tracker.log.filter((l) => l.startsWith("update") || l.startsWith("rerun"))).toEqual([]);
      // A second pull request turning red meanwhile waits too, on the base's last finished run.
      const other = await redPush(["test"], OTHER, 42);
      expect(other.status).toBe("checking");
      expect(db.runEvents(other.id).find((e) => e.type === "base.red")!.summary).toBe("pull request #42 waits for main's checks: test failed on main's last finished run, and have not finished at 0123456 yet");
      expect(fixers()).toEqual([]);
      // Nobody is fixing the base: one card names the check and both pull requests.
      expect(stuck()).toHaveLength(1);
      expect(stuck()[0]!.question).toBe("main is red on test\npull requests #41, #42 wait for main to be green on test. They are updated and checked again on their own once it is; nobody is fixing main from here.");
      expect(db.openCards()).toHaveLength(1);

      // The check passes at the new head: both are updated with no answer, and the card closes.
      tracker.base = moved;
      tracker.behindBase.add(42);
      await runs.monitor();
      expect(types(builder.id)).toContain("base.green");
      expect(types(other.id)).toContain("base.green");
      expect(tracker.log).toContain("update 41 1f3a9c0");
      expect(tracker.log).toContain("update 42 1f3a9c0");
      expect(db.openCards()).toEqual([]);
      expect(db.setting("acme/widgets:base.card")).toBeNull();
    });

    it("keeps the hold while the base cannot be read", async () => {
      const builder = await redPush(["test"]);
      tracker.baseChecks = async () => {
        throw new Error("gh: API rate limit exceeded");
      };
      await runs.monitor();
      expect(types(builder.id)).not.toContain("base.green");
      expect(tracker.log.filter((l) => l.startsWith("update") || l.startsWith("rerun"))).toEqual([]);
      expect(status(builder.id)).toBe("checking");
    });

    it("does not send a ci-fixer back, nor count an attempt, when what still fails is the base's", async () => {
      tracker.base = { ...tracker.base, failed: ["test"] };
      const builder = await redPush(["build", "test"]);
      expect(db.getRun(builder.id)).toMatchObject({ status: "done", outcome: "fix" });
      const [fixer] = fixers();
      expect(fixer).toMatchObject({ issue: "7", pr: 41 });
      // It fixed the build; the test that fails on the base is left.
      tracker.failed = ["test"];
      await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "Fixed the build.\n\nREADY PR 41" });
      await runs.monitor();
      await runs.monitor();
      expect(status(fixer!.id)).toBe("checking");
      expect(types(fixer!.id)).toContain("base.red");
      expect(types(fixer!.id)).not.toContain("nudge");
      expect(sessions.sent.filter((t) => t.includes("Checks are failing"))).toEqual([]);
      expect(db.openCards()).toEqual([]);
      // The base got its own fixer, once.
      expect(fixers().filter((r) => r.issue === "base-deadbee")).toHaveLength(1);
    });

    it("takes a ci-fixer's BASE RED line as the base's problem: no card per pull request, one for the project, and the pull requests go on once the base is green", async () => {
      tracker.base = green;
      await redPush(["test"]);
      const [first] = fixers();
      await runs.onHook(first!.id, "Stop", { last_assistant_message: SAID });
      expect(db.getRun(first!.id)).toMatchObject({ status: "checking", pr: 41 });
      expect(db.openCards().filter((c) => c.kind === "blocked")).toEqual([]);
      expect(db.runEvents(first!.id).find((e) => e.type === "base.red")!.summary).toBe("pull request #41 waits for main's checks: the ci-fixer found test failing on main too");
      expect(stuck()).toHaveLength(1);
      expect(stuck()[0]).toMatchObject({ run_id: null, choices: [{ label: "run their checks again" }] });
      expect(stuck()[0]!.question).toContain("pull request #41 waits for main to be green on test");

      await redPush(["test"], OTHER, 42);
      const second = fixers().find((r) => r.pr === 42)!;
      await runs.onHook(second.id, "Stop", { last_assistant_message: SAID });
      expect(db.openCards()).toHaveLength(1);
      expect(stuck()[0]!.question).toContain("pull requests #41, #42 wait for main to be green on test");

      // Later passes with the base where it was change nothing: no nudge, no second card.
      await runs.monitor();
      await runs.monitor();
      expect(db.openCards()).toHaveLength(1);
      expect(types(first!.id)).not.toContain("nudge");
      expect(tracker.log.filter((l) => l.startsWith("update") || l.startsWith("rerun"))).toEqual([]);

      // The fix lands on the base: both are updated with it, and the card closes on its own.
      tracker.base = moved;
      tracker.behindBase.add(41).add(42);
      await runs.monitor();
      expect(db.runEvents(first!.id).find((e) => e.type === "base.green")!.summary).toBe("pull request #41 no longer waits for main: main is green again at 0123456; its checks run again");
      expect(types(second.id)).toContain("base.green");
      expect(tracker.log).toContain("update 41 1f3a9c0");
      expect(tracker.log).toContain("update 42 1f3a9c0");
      expect(db.openCards()).toEqual([]);
      expect(db.setting("acme/widgets:base.said:41")).toBeNull();
    });

    it("asks for the held pull requests' checks again when the owner says so on the card", async () => {
      tracker.base = green;
      await redPush(["test"]);
      const [fixer] = fixers();
      await runs.onHook(fixer!.id, "Stop", { last_assistant_message: SAID });
      const [card] = stuck();
      await runs.answer(card!.id, { option: 0 });
      expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "run their checks again" });
      expect(db.runEvents(fixer!.id).find((e) => e.type === "base.green")!.summary).toBe("pull request #41 no longer waits for main: the owner asked for its checks again; its checks run again");
      expect(tracker.log).toContain("rerun 41");
      expect(db.setting("acme/widgets:base.card")).toBeNull();
    });

    it("ends a ci-fixer that pushed nothing on a handed-over pull request, and does not count it as that pull request's attempt of the day", async () => {
      review = false;
      tracker.base = green;
      tracker.headAt = Date.now() - 60_000;
      const builder = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(builder.id, "Stop", { last_assistant_message: "READY PR 41" });
      await runs.answer(db.openCards()[0]!.id, {});
      tracker.checks = "red";
      tracker.failed = ["test"];
      await runs.monitor();
      const [fixer] = fixers();
      expect(fixer).toMatchObject({ issue: "7", pr: 41 });
      await runs.onHook(fixer!.id, "Stop", { last_assistant_message: SAID });
      expect(db.getRun(fixer!.id)).toMatchObject({ status: "done", outcome: "base" });
      expect(types(builder.id)).toContain("base.red");
      expect(db.openCards().map((c) => c.kind)).toEqual(["stuck"]);
      await runs.monitor();
      expect(fixers()).toEqual([]);
      expect(db.openCards().map((c) => c.kind)).toEqual(["stuck"]);

      // The base is green at a new head: the pull request is updated, and red of its own after that gets a ci-fixer, not a card.
      tracker.base = moved;
      tracker.behindBase.add(41);
      await runs.monitor();
      expect(types(builder.id)).toContain("base.green");
      expect(tracker.log).toContain("update 41 1f3a9c0");
      await runs.monitor();
      await runs.monitor();
      expect(db.openCards().filter((c) => c.kind === "blocked")).toEqual([]);
      expect(db.prRuns("acme/widgets", 41).filter((r) => r.role === "ci-fixer")).toHaveLength(2);
    });

    it("opens the ci-fixer's card as written when it names no check of the base", async () => {
      tracker.base = green;
      await redPush(["test"]);
      const [fixer] = fixers();
      await runs.onHook(fixer!.id, "Stop", { last_assistant_message: "BLOCKED: the failure comes from main, not from this pull request" });
      expect(db.openCards().map((c) => c.kind)).toEqual(["blocked"]);
      expect(status(fixer!.id)).toBe("idle");
    });
  });
});

const NOW_T = Date.now();

describe("the parts of a queued issue", () => {
  const PARENT: Issue = { ...ISSUE, openChildren: ["8"] };
  const parts = () => [{ parent: PARENT, parts: ["8"] }];

  it("queues each part once, as queueAs says, with an event and no card", async () => {
    await runs.queueParts(parts(), () => "ready");
    await runs.queueParts(parts(), () => "ready");
    expect(tracker.log).toEqual(["mark 8 ready"]);
    expect(db.openCards()).toEqual([]);
    expect(db.activity(["acme/widgets"], { limit: 1 }).events.map((e) => e.summary)).toEqual(["#8 queued to build: a part of #7, which was queued to build"]);
  });

  it("leaves a part queueAs holds, and one that is closed", async () => {
    await runs.queueParts(parts(), () => null);
    expect(tracker.log).toEqual([]);
    tracker.issue = async (id) => ({ ...(id === "8" ? OTHER : ISSUE), closed: true });
    await runs.queueParts([{ parent: PARENT, parts: ["9"] }], () => "plan");
    expect(tracker.log).toEqual([]);
  });
});

describe("a builder that only waits for other work of the project", () => {
  /** A builder on the issue that ends on the line. */
  const block = async (reason: string, issue = ISSUE) => {
    const run = await runs.start(issue, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: `I read the code.\n\nBLOCKED: ${reason}` });
    return run;
  };
  const types = (id: string) => db.runEvents(id).map((e) => e.type);
  const labels = () => db.activity(["acme/widgets"], { kind: "labels", limit: 10 }).events.map((e) => [e.actor, e.type, e.summary]);
  const asks = () => db.openCards(undefined, "acme/widgets").filter((c) => c.kind === "stuck");

  it("parks the issue on it with no card, and starts it again on its own once it lands, on the same tier", async () => {
    const told: number[] = [];
    deps.notifiers.push({ kind: "fake", cardOpened: async (card) => void told.push(card.id) });
    const run = await block("waits for #8: it adds the table this reads");
    expect(db.openCards(run.id, undefined, true)).toEqual([]);
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "parked: waits for #8" });
    expect(endingOf(db.getRun(run.id)!)).toBe("stopped");
    expect(tracker.log).toEqual(["claim 7", "mark 7 waiting", "release 7"]);
    expect(db.runEvents(run.id).filter((e) => e.type === "park.wait").map((e) => [e.actor, e.summary])).toEqual([["shogun", "the builder waits for #8: parking #7 to start again once it lands"]]);
    expect(labels()).toContainEqual(["shogun", "issues.park", "#7 parked: waits for #8"]);
    expect(told).toEqual([]);
    expect(runs.parks()).toMatchObject([{ issue: "7", what: "#8", line: expect.stringMatching(/^waiting for #8 since /), auto: true, title: ISSUE.title, url: ISSUE.url }]);
    // Still open: it waits, read again on the next pass of the follow.
    const now = Date.now();
    await runs.probes(now);
    expect(runs.parks()).toHaveLength(1);
    tracker.issue = async (id) => (id === "8" ? { ...OTHER, closed: true } : id === "7" ? ISSUE : null);
    await runs.probes(now + 60_000);
    expect(runs.parks()).toHaveLength(1);
    await runs.probes(now + WORK_PROBE_MS);
    expect(runs.parks()).toEqual([]);
    expect(tracker.log.at(-1)).toBe("mark 7 ready");
    expect(labels()[0]).toEqual(["shogun", "issues.unpark", "#7 queued to build again: #8 landed"]);
    // It waited, it did not fail: the next builder keeps its tier.
    const next = await runs.start(ISSUE, "dispatcher");
    expect(next.tier).toBe("medium");
    expect(types(next.id)).not.toContain("run.tier");
  });

  it("clears once a run on the issue it waits for merged, without asking the tracker", async () => {
    await block("after #8 merges");
    const other = await runs.start(OTHER, "dispatcher");
    db.updateRun(other.id, { status: "done", outcome: "ready", pr: 42, merged_at: Date.now(), ended_at: Date.now() });
    let asked = 0;
    tracker.issue = async () => (asked++, null);
    await runs.probes(Date.now());
    expect(asked).toBe(0);
    expect(runs.parks()).toEqual([]);
    expect(tracker.log.at(-1)).toBe("mark 7 ready");
  });

  it("waits for a pull request of the project until it merged", async () => {
    const run = await block("blocked by PR #42: it moves the router this extends");
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "parked: waits for pull request #42" });
    expect(runs.parks().map((p) => p.what)).toEqual(["pull request #42"]);
    await runs.probes(Date.now());
    expect(runs.parks()).toHaveLength(1);
    tracker.mergedPrs.add(42);
    await runs.probes(Date.now() + WORK_PROBE_MS);
    expect(runs.parks()).toEqual([]);
    expect(labels()[0]).toEqual(["shogun", "issues.unpark", "#7 queued to build again: pull request #42 landed"]);
  });

  it("treats a bare number returned by the tracker as a pull request, without queueing or clearing it on close", async () => {
    const issue = tracker.issue;
    tracker.issue = async (id) => id === "42"
      ? { ...OTHER, id, url: "https://github.com/acme/widgets/pull/42" }
      : issue(id);
    const run = await block("waits for #42: it adds the helper");
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "parked: waits for pull request #42" });
    expect(runs.parks()).toMatchObject([{ probe: { kind: "work-pr", pr: 42 } }]);
    await runs.queueBlockers(new Set(), () => "ready");
    expect(tracker.log).not.toContain("mark 42 ready");

    tracker.state = "closed";
    const now = Date.now();
    await runs.probes(now);
    expect(runs.parks()).toHaveLength(1);
    tracker.mergedPrs.add(42);
    await runs.probes(now + WORK_PROBE_MS);
    expect(runs.parks()).toEqual([]);

    // A previously stored work park must not label a PR or clear when it merely closes.
    tracker.mergedPrs.delete(42);
    await runs.park("7", { kind: "work", issue: "42" }, "shogun", Date.now(), { auto: true });
    await runs.queueBlockers(new Set(), () => "ready");
    expect(tracker.log).not.toContain("mark 42 ready");
    await runs.probes(Date.now());
    expect(runs.parks()).toHaveLength(1);
  });

  it("opens the ordinary card when a bare number is the run's own pull request", async () => {
    const issue = tracker.issue;
    tracker.issue = async (id) => id === "41"
      ? { ...ISSUE, id, url: "https://github.com/acme/widgets/pull/41" }
      : issue(id);
    const run = await block("waits for #41: it adds the helper");
    expect(db.openCards(run.id).map((c) => [c.kind, c.question])).toEqual([["blocked", "waits for #41: it adds the helper"]]);
    expect(types(run.id)).not.toContain("park.wait");
    expect(runs.parks()).toEqual([]);
    expect(tracker.log).not.toContain("mark 7 waiting");
  });

  it("opens the ordinary blocked card when the line names an unknown issue, its own issue or pull request, or two issues not both done", async () => {
    tracker.issue = async (id) => (id === "8" ? { ...OTHER, closed: true } : id === "7" ? ISSUE : null);
    for (const reason of ["waits for #99", "waits for #7 to merge first", "after PR #41 merges", "waits for #8 and #9"]) {
      const run = await block(reason);
      expect(db.openCards(run.id).map((c) => [c.kind, c.question])).toEqual([["blocked", reason]]);
      expect(types(run.id)).not.toContain("park.wait");
      expect(runs.parks()).toEqual([]);
      await runs.stop(run.id);
    }
  });

  it("parks a line whose explanation names only its own issue", async () => {
    const run = await block("waits for PR #42: it adds the column #7 needs");
    expect(db.openCards(run.id, undefined, true)).toEqual([]);
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "parked: waits for pull request #42" });
    expect(runs.parks().map((p) => p.what)).toEqual(["pull request #42"]);
  });

  describe("a line that waits and asks more", () => {
    const ASKS = "waits for PR #42: you could merge it first";
    const watchOf = (id: string) => db.setting(`acme/widgets:watch:${id}`);
    const landed = `text:${landedText({ kind: "work-pr", pr: 42 }, "main")}`;

    it("keeps its card and its session, and tells the session to carry on once the work lands", async () => {
      const run = await block(ASKS);
      const [card] = db.openCards(run.id);
      expect(card).toMatchObject({ kind: "blocked", question: ASKS });
      expect(types(run.id)).not.toContain("park.wait");
      expect(runs.parks()).toEqual([]);
      expect(status(run.id)).toBe("idle");
      expect(db.runEvents(run.id).filter((e) => e.type === "wait.watch").map((e) => [e.actor, e.summary])).toEqual([["shogun", "the builder waits for pull request #42 and asks more: its card stays, and its session is told to carry on once that lands"]]);
      expect(JSON.parse(watchOf(run.id)!)).toMatchObject({ probe: { kind: "work-pr", pr: 42 } });
      // Before it merges, nothing changes.
      const now = Date.now();
      await runs.probes(now);
      await runs.watches(now);
      expect(sessions.sent).toEqual([]);
      expect(db.openCards(run.id).map((c) => c.id)).toEqual([card!.id]);
      expect(status(run.id)).toBe("idle");
      tracker.mergedPrs.add(42);
      await runs.watches(now + 60_000);
      expect(sessions.sent).toEqual([]);
      await runs.watches(now + WORK_PROBE_MS);
      expect(db.openCards(run.id, undefined, true)).toEqual([]);
      expect(db.getCard(card!.id)).toMatchObject({ status: "dismissed", answer: "pull request #42 landed" });
      expect(sessions.sent.at(-1)).toBe(landed);
      expect(status(run.id)).toBe("working");
      expect(db.runEvents(run.id).filter((e) => e.type === "wait.landed").map((e) => e.summary)).toEqual(["pull request #42 landed: the builder's session is told to carry on"]);
      expect(watchOf(run.id)).toBeNull();
      await runs.watches(now + 2 * WORK_PROBE_MS);
      expect(sessions.sent).toEqual([landed]);
    });

    it("leaves a run the owner replied to, drops a stopped run's watch, and a later turn's end clears it", async () => {
      const replied = await block(ASKS);
      await runs.reply(replied.id, "go on without it");
      tracker.mergedPrs.add(42);
      await runs.watches(Date.now() + WORK_PROBE_MS);
      expect(sessions.sent).toEqual(["text:go on without it"]);
      expect(types(replied.id)).not.toContain("wait.landed");
      await runs.stop(replied.id);
      tracker.mergedPrs.delete(42);

      const stopped = await block(ASKS);
      await runs.stop(stopped.id);
      expect(watchOf(stopped.id)).not.toBeNull();
      await runs.watches(Date.now());
      expect(watchOf(stopped.id)).toBeNull();

      const later = await block(ASKS);
      expect(watchOf(later.id)).not.toBeNull();
      await runs.onHook(later.id, "UserPromptSubmit", { prompt: "carry on" });
      await runs.onHook(later.id, "Stop", { last_assistant_message: "READY PR 41" });
      expect(watchOf(later.id)).toBeNull();
    });

    it("tells a builder that waits for work already done to build, with an event and no card, once", async () => {
      // #8 was closed without a pull request; #9 is only the parent of #7.
      tracker.issue = async (id) => (id === "8" ? { ...OTHER, closed: true } : id === "9" ? { ...OTHER, id: "9", closed: false } : id === "7" ? ISSUE : null);
      tracker.open = async () => [ISSUE, { ...OTHER, id: "9", openChildren: ["7"] }];
      const run = await block("waits for #8 and #9");
      expect(db.openCards(run.id)).toEqual([]);
      expect(sessions.sent).toEqual(["text:#8 is done; #9 is only the parent of this issue, not work to wait for: build on main now. Bring main into your branch (git fetch origin, then merge origin/main), finish the issue, and end with READY PR <number>. If something else still holds you, end with BLOCKED: <one sentence> again."]);
      expect(db.getRun(run.id)!.status).toBe("working");
      expect(db.runEvents(run.id).filter((e) => e.type === "wait.over").map((e) => [e.actor, e.summary])).toEqual([["shogun", "#8 is done; #9 is only the parent of this issue, not work to wait for: the builder's session is told to build on main"]]);
      expect(types(run.id)).not.toContain("park.skipped");
      // Said again, it is the owner's card: the session is not told in a loop.
      await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: waits for #8 and #9" });
      expect(sessions.sent).toHaveLength(1);
      expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["blocked"]);
    });

    it("keeps the card when one of the pieces of work is still open, or could not be read", async () => {
      tracker.issue = async (id) => (id === "8" ? { ...OTHER, closed: true } : id === "9" ? { ...OTHER, id: "9", closed: false } : id === "7" ? ISSUE : null);
      const run = await block("waits for #8 and #9");
      expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["blocked"]);
      expect(types(run.id)).not.toContain("wait.over");
      expect(sessions.sent).toEqual([]);
    });

    it("says why a line that opens with a wait did not park, when that is not open work of the project", async () => {
      tracker.issue = async (id) => (id === "8" ? { ...OTHER, closed: true } : id === "7" ? ISSUE : null);
      const run = await block("waits for #8: you could reopen it");
      expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["blocked"]);
      expect(db.runEvents(run.id).filter((e) => e.type === "park.skipped").map((e) => e.summary)).toEqual(["#8 is not open work of this project: the card is the owner's"]);
      expect(watchOf(run.id)).toBeNull();
    });

    /** PR 43 is the run's own here: open on its branch, green. */
    const ownPr43 = () => {
      const pr = tracker.pr;
      tracker.pr = async (n) => {
        const state = await pr(n);
        return state && n === 43 ? { ...state, branch: tracker.branch } : state;
      };
    };
    /** The owner types into the idle session, and the builder finishes. */
    const byHand = async (id: string) => {
      await runs.onHook(id, "UserPromptSubmit", { prompt: "PR #42 is merged, carry on" });
      await runs.onHook(id, "Stop", { last_assistant_message: "I merged main in and pushed.\n\nREADY PR 43" });
    };

    it("reads a turn the owner typed by hand as any READY: the card closes and the after-build roles start", async () => {
      review = true;
      ownPr43();
      const run = await block(ASKS);
      const [card] = db.openCards(run.id);
      await byHand(run.id);
      expect(db.getCard(card!.id)!.status).not.toBe("open");
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "review", pr: 43 });
      expect(db.liveRuns().map((r) => [r.role, r.pr])).toEqual([["reviewer", 43]]);
      expect(watchOf(run.id)).toBeNull();
    });

    it("hands it over when no role reads it, and the same after triage's note closed the card first", async () => {
      ownPr43();
      const run = await block(ASKS);
      const [card] = db.openCards(run.id);
      db.triageCard(card!.id, { triage: "note" });
      db.closeCard(card!.id, "dismissed", "#7 waits for #42, which the owner may merge first.");
      expect(status(run.id)).toBe("idle");
      await byHand(run.id);
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 43 });
      expect(tracker.log).toContain("handOver 7 43");
      expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["report"]);
    });
  });

  it("closes a blocked card when the owner replies in the run, but not one asking for a secret", async () => {
    const run = await block("the issue does not say which port");
    const [card] = db.openCards(run.id);
    await runs.reply(run.id, "use 8080");
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "(replied in the run)" });
    expect(status(run.id)).toBe("working");
    const secret = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "blocked", question: "needs the payment key", choices: grantChoices(["STRIPE_API_KEY"]) });
    await runs.reply(run.id, "carry on");
    expect(db.getCard(secret.id)!.status).toBe("open");
  });

  it("opens the card as it would have when the tracker refuses the park", async () => {
    tracker.mark = async () => {
      throw new Error("gh: label not found");
    };
    const run = await block("waits for #8");
    expect(db.openCards(run.id).map((c) => c.kind)).toEqual(["blocked"]);
    expect(db.runEvents(run.id).filter((e) => e.type === "tracker.warn").map((e) => e.summary)).toEqual(["#7 could not be parked on #8: gh: label not found"]);
    expect(runs.parks()).toEqual([]);
  });

  it("parks a builder whose own pull request is open, rather than hand it over to be merged too early", async () => {
    tracker.prForBranch = async () => 41;
    const run = await block("waits for #8: it adds the table this reads");
    expect(types(run.id)).not.toContain("blocked.pr");
    expect(db.getRun(run.id)).toMatchObject({ status: "stopped", outcome: "parked: waits for #8" });
    expect(tracker.log).not.toContain("handOver 7 41");
    expect(db.openCards()).toEqual([]);
  });

  it("asks once after a day, with the same two choices", async () => {
    await block("waits for #8");
    const day = Date.now() + 86_400_000 + 1_000;
    await runs.probes(day);
    expect(asks()).toMatchObject([{ issue: "7", run_id: null, question: "#7 Add a health endpoint\nhas waited a day for #8, which has not landed. Unpark it now, or keep waiting?" }]);
    expect(asks()[0]!.choices.map((c) => c.label)).toEqual(["unpark now", "keep waiting"]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 1 }).events.map((e) => [e.type, e.summary])).toEqual([["park.ask", "#7 has waited a day for #8: unpark it, or keep waiting?"]]);
    await runs.probes(day + WORK_PROBE_MS);
    expect(asks()).toHaveLength(1);
    await runs.answer(asks()[0]!.id, { option: 0 });
    expect(runs.parks()).toEqual([]);
    expect(tracker.log.at(-1)).toBe("mark 7 ready");
  });

  it("parks on what the owner types: an issue or a pull request of the project", async () => {
    tracker.mergeable = false;
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: the issue does not say which port" });
    await runs.answer(db.openCards(run.id)[0]!.id, { text: "wait for PR #42" });
    expect(runs.parks()).toMatchObject([{ issue: "7", probe: { kind: "work-pr", pr: 42 }, line: expect.stringMatching(/^waiting for pull request #42 since /) }]);
    expect(runs.parks()[0]!.auto).toBeUndefined();
    expect(db.getRun(run.id)!.status).toBe("stopped");
  });

  it("queues an unqueued blocker once, as queueAs says, with an event and no card", async () => {
    await block("waits for #8");
    await runs.queueBlockers(new Set(), () => "ready");
    await runs.queueBlockers(new Set(), () => "ready");
    expect(tracker.log.filter((l) => l.startsWith("mark 8"))).toEqual(["mark 8 ready"]);
    expect(labels()[0]).toEqual(["shogun", "issues.mark", "queued #8 to build: #7 waits for it"]);
    expect(db.openCards()).toEqual([]);
  });

  it("does not queue a blocker again after a run here merged it while the tracker still says open", async () => {
    await block("waits for #8: it adds the table this reads");
    await runs.queueBlockers(new Set(["8"]), () => "ready");
    expect(db.setting("acme/widgets:blocker:8")).toBeNull();

    const other = await runs.start(OTHER, "dispatcher");
    db.updateRun(other.id, { status: "done", outcome: "ready", pr: 42, merged_at: Date.now(), ended_at: Date.now() });
    tracker.log.length = 0;
    let queueAsCalls = 0;
    await runs.queueBlockers(new Set(), () => { queueAsCalls++; return "ready"; });

    expect(queueAsCalls).toBe(0);
    expect(tracker.log).toEqual([]);
    expect(db.issueRuns("acme/widgets", "8").map((run) => run.id)).toEqual([other.id]);
    expect(db.setting("acme/widgets:blocker:8")).toBeNull();
  });

  it("queues it to plan when queueAs says so, and leaves one on its way, parked itself, closed or held", async () => {
    await block("waits for #8");
    await runs.queueBlockers(new Set(["8"]), () => "ready");
    tracker.issue = async (id) => (id === "8" ? { ...OTHER, closed: true } : ISSUE);
    await runs.queueBlockers(new Set(), () => "ready");
    tracker.issue = async (id) => [ISSUE, OTHER].find((i) => i.id === id) ?? null;
    await runs.park("8", { kind: "date", until: Date.now() + 86_400_000 }, "owner");
    await runs.queueBlockers(new Set(), () => "ready");
    expect(tracker.log.filter((l) => l.startsWith("mark 8"))).toEqual(["mark 8 waiting"]);
    await runs.unpark("8");
    await runs.queueBlockers(new Set(), () => "plan");
    expect(tracker.log.filter((l) => l.startsWith("mark 8"))).toEqual(["mark 8 waiting", "mark 8 ready", "mark 8 plan"]);
    expect(labels()[0]).toEqual(["shogun", "issues.mark", "queued #8 to plan: #7 waits for it"]);
  });

  it("leaves a blocker queueAs holds, for good, and never queues what the owner's own parks wait for", async () => {
    await block("waits for #8");
    await runs.queueBlockers(new Set(), () => null);
    await runs.queueBlockers(new Set(), () => "ready");
    expect(tracker.log.filter((l) => l.startsWith("mark 8"))).toEqual([]);
    db.deleteSetting("acme/widgets:blocker:8");
    db.deleteSetting("acme/widgets:park:7");
    await runs.park("7", { kind: "work", issue: "8" }, "owner");
    await runs.queueBlockers(new Set(), () => "ready");
    expect(tracker.log.filter((l) => l.startsWith("mark 8"))).toEqual([]);
  });
});

describe("a ready issue stuck on a blocker nobody queued", () => {
  const BLOCKED: Issue = { ...ISSUE, blockedBy: ["8"] };
  const stuck = (blockers = ["8"]) => [{ issue: { ...BLOCKED, blockedBy: blockers }, blockers }];
  /** Another ready issue of the project, stuck too. */
  const other = (blockers: string[]) => ({ issue: { ...ISSUE, id: "12", title: "Add a metrics endpoint", url: "https://github.com/acme/widgets/issues/12", blockedBy: blockers }, blockers });
  const open = () => db.openCards(undefined, "acme/widgets").filter((c) => c.kind === "stuck");
  /** Two passes that see it stuck: the first only notes it. */
  const twice = async (blockers?: string[]) => {
    await runs.stuck(stuck(blockers));
    await runs.stuck(stuck(blockers));
  };

  it("gets one card, on the second pass that sees it, with the issue on its first line and the three choices", async () => {
    await runs.stuck(stuck());
    expect(open()).toEqual([]);
    await twice();
    await runs.stuck(stuck());
    const [card, ...more] = open();
    expect(more).toEqual([]);
    expect(card).toMatchObject({ run_id: null, issue: null, question: "Waiting on #8, which isn't queued\n#7 waits for it. Queue it too, plan it first, or skip the wait?" });
    expect(card!.choices.map((c) => c.label)).toEqual(["queue #8 too", "plan it first", "skip the wait", "wait for…"]);
    expect(card!.choices[3]).toMatchObject({ takesText: true });
    expect(card!.detail).toBe("#8 Add a version endpoint\nhttps://github.com/acme/widgets/issues/8\nholds up:\n- #7 Add a health endpoint");
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 5 }).events.map((e) => e.summary)).toEqual(["stuck: Waiting on #8, which isn't queued: #7 waits for it. Queue it too, plan it first, or skip the wait?"]);
  });

  it("offers no plan without a planner", async () => {
    deps.settings = () => ({ permissions: "auto", model: null, off: [...off(), "planner"], merge });
    await twice();
    expect(open()[0]).toMatchObject({ question: "Waiting on #8, which isn't queued\n#7 waits for it. Queue it too, or skip the wait?" });
    expect(open()[0]!.choices.map((c) => c.label)).toEqual(["queue #8 too", "skip the wait", "wait for…"]);
  });

  it("queues the blocker to build, or to plan, from the card, and asks again once it is stuck again", async () => {
    await twice();
    const first = open()[0]!;
    await runs.answer(first.id, { option: 0 });
    expect(tracker.log).toEqual(["mark 8 ready"]);
    expect(db.getCard(first.id)).toMatchObject({ status: "answered", answer: "queue #8 too" });
    expect(open()).toEqual([]);
    await runs.stuck(stuck());
    expect(open()).toEqual([]);
    await runs.stuck(stuck());
    const second = open()[0]!;
    expect(second.id).not.toBe(first.id);
    await runs.answer(second.id, { option: 1 });
    expect(tracker.log).toEqual(["mark 8 ready", "mark 8 plan"]);
    expect(db.activity(["acme/widgets"], { kind: "labels", limit: 5 }).events.map((e) => [e.type, e.summary])).toEqual([
      ["issues.mark", "queued #8 to plan: #7 waits for it"],
      ["issues.mark", "queued #8 to build: #7 waits for it"],
    ]);
  });

  it("parks the issue on what the owner typed: off the queue under the waiting label, the probe kept, the card closed", async () => {
    await twice();
    const card = open()[0]!;
    await runs.answer(card.id, { text: "wait for widgets@1.2.3" });
    expect(tracker.log).toEqual(["mark 7 waiting"]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "wait for widgets@1.2.3" });
    expect(runs.parks(NOW_T).map((p) => [p.issue, p.what])).toEqual([["7", "widgets 1.2.3 on the registry"]]);
    expect(db.activity(["acme/widgets"], { kind: "labels", limit: 5 }).events.map((e) => [e.type, e.summary])).toEqual([["issues.park", "#7 parked: waits for widgets 1.2.3 on the registry"]]);
    // Words that are no wait on the stuck card do nothing, as before.
    await twice();
    await runs.answer(open()[0]!.id, { text: "hmm" });
    expect(open()).toHaveLength(1);
  });

  it("probes hourly, queues the issue again when the probe clears, and never on a read that failed", async () => {
    await twice();
    const versions: string[] = ["1.2.2"];
    let reads = 0;
    deps.fetch = (async (url: string | URL | Request) => {
      reads++;
      expect(String(url)).toBe("https://registry.npmjs.org/widgets");
      return new Response(JSON.stringify({ versions: Object.fromEntries(versions.map((v) => [v, {}])) }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await runs.answer(open()[0]!.id, { text: "wait for widgets@1.2.3" });
    await runs.probes(NOW_T);
    expect(reads).toBe(1);
    expect(runs.parks(NOW_T)).toHaveLength(1);
    // Not again within the hour.
    await runs.probes(NOW_T + 10 * 60_000);
    expect(reads).toBe(1);
    versions.push("1.2.3");
    await runs.probes(NOW_T + 61 * 60_000);
    expect(reads).toBe(2);
    expect(runs.parks(NOW_T)).toEqual([]);
    expect(tracker.log).toEqual(["mark 7 waiting", "mark 7 ready"]);
    expect(db.activity(["acme/widgets"], { kind: "labels", limit: 5 }).events.map((e) => e.summary)).toEqual(["#7 queued to build again: what it waited for came: widgets 1.2.3 on the registry", "#7 parked: waits for widgets 1.2.3 on the registry"]);
  });

  it("a date needs no read and clears when it comes; a URL, an issue and a pull request read the code host or the web", async () => {
    await twice();
    await runs.answer(open()[0]!.id, { text: "wait until 2030-01-02" });
    await runs.probes(new Date(2030, 0, 1).getTime());
    expect(runs.parks()).toHaveLength(1);
    await runs.probes(new Date(2030, 0, 2, 0, 1).getTime());
    expect(runs.parks()).toEqual([]);
    tracker.prState = async (repo: string, n: number) => (repo === "acme/other" && n === 34 ? "merged" : "open");
    await twice();
    await runs.answer(open()[0]!.id, { text: "wait for acme/other PR 34" });
    await runs.probes(NOW_T);
    expect(runs.parks()).toEqual([]);
    expect(tracker.log.at(-1)).toBe("mark 7 ready");
  });

  it("asks once after a month of a probe not clearing, and the owner unparks it or keeps waiting", async () => {
    deps.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
    await twice();
    await runs.answer(open()[0]!.id, { text: "wait for https://status.example.com/fixed" });
    const month = NOW_T + 31 * 86_400_000;
    await runs.probes(month);
    const ask = open();
    expect(ask).toHaveLength(1);
    expect(ask[0]).toMatchObject({ issue: "7", question: "#7 Add a health endpoint\nhas waited a month for https://status.example.com/fixed, which has not come. Unpark it now, or keep waiting?" });
    expect(ask[0]!.choices.map((c) => c.label)).toEqual(["unpark now", "keep waiting"]);
    await runs.probes(month + 2 * 3_600_000);
    expect(open()).toHaveLength(1);
    await runs.answer(ask[0]!.id, { option: 1 });
    expect(open()).toEqual([]);
    expect(runs.parks()).toHaveLength(1);
    await runs.probes(month + 3 * 3_600_000);
    expect(open()).toEqual([]);
    await runs.unpark("7");
    expect(runs.parks()).toEqual([]);
    expect(tracker.log.at(-1)).toBe("mark 7 ready");
  });

  it("parks a builder's issue from its blocked card and stops the run", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    tracker.mergeable = false;
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: the vendor's API is down until their fix ships" });
    const [card] = db.openCards();
    await runs.answer(card!.id, { text: "wait for https://status.example.com/fixed" });
    expect(db.getRun(run.id)!.status).toBe("stopped");
    expect(runs.parks().map((p) => p.issue)).toEqual(["7"]);
    expect(tracker.log).toContain("mark 7 waiting");
  });

  it("keeps the card open when the tracker refuses the choice", async () => {
    tracker.mark = async () => {
      throw new Error("gh: label not found");
    };
    await twice();
    await expect(runs.answer(open()[0]!.id, { option: 0 })).rejects.toThrow("label not found");
    expect(open()).toHaveLength(1);
  });

  it("skips the wait: the issue no longer waits for that blocker in the plan, and is not stuck on it", async () => {
    await twice();
    await runs.answer(open()[0]!.id, { option: 2 });
    expect(open()).toEqual([]);
    expect(tracker.log).toEqual([]);
    expect(runs.unblock()).toEqual({ "7": ["8"] });
    const plan = planDispatch({ mode: "live", cap: 1, ready: [BLOCKED], live: [], unblock: runs.unblock() });
    expect(plan.start.map((i) => i.id)).toEqual(["7"]);
    const held = planDispatch({ mode: "live", cap: 1, ready: [{ ...BLOCKED, blockedBy: ["8", "9"] }], live: [], unblock: runs.unblock() });
    expect(held.waiting.map((w) => w.reason)).toEqual(["waits for #9"]);
    expect(stuckOn(held, new Set(), runs.unblock())).toMatchObject([{ blockers: ["9"] }]);
  });

  it("closes the card itself once the issue is no longer stuck, whichever way", async () => {
    await twice();
    const card = open()[0]!;
    await runs.stuck([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", answer: "no longer stuck" });
    expect(db.settingsLike("acme/widgets:stuck:")).toEqual([]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 1 }).events.map((e) => e.summary)).toEqual(["#7 is no longer stuck: what it waited for was queued or closed"]);
  });

  it("never asks again about a blocker whose card the owner dismissed, for any issue, and asks only about a new one", async () => {
    await twice();
    runs.dismiss(open()[0]!.id);
    await twice();
    expect(open()).toEqual([]);
    // Another issue waiting on the dismissed blocker is no new question.
    await runs.stuck([...stuck(), other(["8"])]);
    await runs.stuck([...stuck(), other(["8"])]);
    expect(open()).toEqual([]);
    await twice(["8", "9"]);
    expect(open()[0]!.choices.map((c) => c.label)).toEqual(["queue #9 too", "plan it first", "skip the wait", "wait for…"]);
    expect(open()[0]!.question).toBe("Waiting on #9, which isn't queued\n#7 waits for it. Queue it too, plan it first, or skip the wait?");
    // Once the dismissed blocker is no longer missing it is forgotten: missing again, it is asked again.
    runs.dismiss(open()[0]!.id);
    await runs.stuck([]);
    await twice();
    expect(open()).toHaveLength(1);
  });

  it("never offers to queue a blocker carrying a skip label: it is the owner's own, and a mixed card queues only the others", async () => {
    deps.issueLabels = () => ({ ...ConfigSchema.parse({}).tracker, skipLabels: ["human task"] });
    const NINE: Issue = { ...OTHER, id: "9", title: "Sign the contract", url: "https://github.com/acme/widgets/issues/9", labels: ["Human Task"] };
    tracker.issue = async (id) => [ISSUE, OTHER, NINE].find((i) => i.id === id) ?? null;
    await twice(["9"]);
    const card = open()[0]!;
    expect(card.question).toBe("Waiting on #9, which is yours to do\n#7 waits for it. No agent takes it (Human Task): do it, or skip the wait?");
    expect(card.choices.map((c) => c.label)).toEqual(["skip the wait", "wait for…"]);
    // Both missing: only #8 can be queued, and only #8 is.
    await twice(["8", "9"]);
    const mixed = open()[0]!;
    expect(mixed.id).toBe(card.id);
    expect(mixed.question).toContain("#9 is yours to do, no agent takes it. Queue #8 too, plan it first, or skip the wait?");
    expect(mixed.choices.map((c) => c.label)).toEqual(["queue #8 too", "plan it first", "skip the wait", "wait for…"]);
    await runs.answer(mixed.id, { option: 0 });
    expect(tracker.log).toEqual(["mark 8 ready"]);
    expect(db.activity(["acme/widgets"], { kind: "labels", limit: 5 }).events.map((e) => e.summary)).toContain("queued #8 to build: #7 waits for it");
  });

  it("refuses to queue from a card whose blocker got a skip label since it was written", async () => {
    await twice();
    const card = open()[0]!;
    deps.issueLabels = () => ({ ...ConfigSchema.parse({}).tracker, skipLabels: ["human task"] });
    tracker.issue = async (id) => (id === "8" ? { ...OTHER, labels: ["human task"] } : ISSUE);
    await expect(runs.answer(card.id, { option: 0 })).rejects.toThrow("#8 is yours to do: no agent takes an issue labelled human task. Do it, or skip the wait");
    expect(tracker.log).toEqual([]);
    expect(db.getCard(card.id)!.status).toBe("open");
  });

  it("asks once for every issue of the project: the blockers, and under each the issues it holds up", async () => {
    const all = [...stuck(["8", "9"]), other(["8"])];
    await runs.stuck(all);
    await runs.stuck(all);
    const [card, ...more] = open();
    expect(more).toEqual([]);
    expect(card!.question).toBe("Waiting on #8 and #9, which aren't queued\n#7 and #12 wait for them. Queue them too, plan them first, or skip the wait?");
    expect(card!.choices.map((c) => c.label)).toEqual(["queue #8 and #9 too", "plan them first", "skip the wait", "wait for…"]);
    expect(card!.detail).toBe("#8 Add a version endpoint\nhttps://github.com/acme/widgets/issues/8\nholds up:\n- #7 Add a health endpoint\n- #12 Add a metrics endpoint\n\n#9\nholds up:\n- #7 Add a health endpoint");
  });

  it("writes the open card again in place when what is missing changes, and closes it when nothing is", async () => {
    await twice();
    const card = open()[0]!;
    await twice(["8", "9"]);
    expect(open().map((c) => c.id)).toEqual([card.id]);
    expect(open()[0]!.question).toBe("Waiting on #8 and #9, which aren't queued\n#7 waits for them. Queue them too, plan them first, or skip the wait?");
    expect(open()[0]!.choices[0]!.label).toBe("queue #8 and #9 too");
    await runs.stuck([...stuck(["9"]), other(["9"])]);
    await runs.stuck([...stuck(["9"]), other(["9"])]);
    expect(open().map((c) => [c.id, c.question.split("\n")[1]])).toEqual([[card.id, "#7 and #12 wait for it. Queue it too, plan it first, or skip the wait?"]]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 9 }).events.map((e) => e.type)).toEqual(["card.updated", "card.updated", "card.updated", "card"]);
    await runs.stuck([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", answer: "no longer stuck" });
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 1 }).events.map((e) => e.summary)).toEqual(["#7 and #12 are no longer stuck: what they waited for was queued or closed"]);
  });

  it("applies the answer to every issue the card covers: each blocker queued once, each wait skipped", async () => {
    const all = [...stuck(["8", "9"]), other(["8"])];
    await runs.stuck(all);
    await runs.stuck(all);
    await runs.answer(open()[0]!.id, { option: 0 });
    expect(tracker.log).toEqual(["mark 8 ready", "mark 9 ready"]);
    expect(db.activity(["acme/widgets"], { kind: "labels", limit: 5 }).events.map((e) => e.summary)).toEqual(["queued #8, #9 to build: #7 and #12 wait for them"]);
    expect(open()).toEqual([]);
    await runs.stuck(all);
    await runs.stuck(all);
    await runs.answer(open()[0]!.id, { option: 2 });
    expect(runs.unblock()).toEqual({ "7": ["8", "9"], "12": ["8"] });
    expect(open()).toEqual([]);
  });

  it("remembers a skipped wait: when another blocker appears, only that one is asked about", async () => {
    await twice();
    await runs.answer(open()[0]!.id, { option: 2 });
    const held = planDispatch({ mode: "live", cap: 1, ready: [{ ...BLOCKED, blockedBy: ["8", "9"] }], live: [], unblock: runs.unblock() });
    await runs.stuck(stuckOn(held, new Set(), runs.unblock()));
    await runs.stuck(stuckOn(held, new Set(), runs.unblock()));
    expect(open()[0]!.question).toBe("Waiting on #9, which isn't queued\n#7 waits for it. Queue it too, plan it first, or skip the wait?");
  });

  it("answers for one issue alone when asked to: the card stays open for the rest, written again on the next pass", async () => {
    const all = [...stuck(), other(["8"])];
    await runs.stuck(all);
    await runs.stuck(all);
    const card = open()[0]!;
    await expect(runs.answer(card.id, { option: 2, issue: "99" })).rejects.toThrow("#99 is not on this card");
    await runs.answer(card.id, { option: 2, issue: "12" });
    expect(runs.unblock()).toEqual({ "12": ["8"] });
    expect(open().map((c) => c.id)).toEqual([card.id]);
    await runs.stuck(stuck());
    expect(open().map((c) => [c.id, c.question.split("\n")[1]])).toEqual([[card.id, "#7 waits for it. Queue it too, plan it first, or skip the wait?"]]);
    await runs.answer(card.id, { option: 2 });
    expect(runs.unblock()).toEqual({ "7": ["8"], "12": ["8"] });
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "skip the wait" });
  });

  it("parks every issue the card covers on what the owner typed", async () => {
    const all = [...stuck(), other(["8"])];
    await runs.stuck(all);
    await runs.stuck(all);
    await runs.answer(open()[0]!.id, { text: "wait until 2030-01-02" });
    expect(tracker.log).toEqual(["mark 7 waiting", "mark 12 waiting"]);
    expect(runs.parks().map((p) => p.issue).sort()).toEqual(["12", "7"]);
    expect(open()).toEqual([]);
  });

  it("folds an older build's cards, one per issue, into the one card, keeping what the owner dismissed", async () => {
    const old = (issue: string) => db.openCard({ project: "acme/widgets", run_id: null, issue, kind: "stuck", question: `#${issue} waits` });
    const [a, b] = [old("7"), old("12")];
    db.setSetting("acme/widgets:stuck:7", JSON.stringify({ blockers: ["8"], card: a.id }));
    db.setSetting("acme/widgets:stuck:12", JSON.stringify({ blockers: ["9"], card: b.id }));
    db.closeCard(b.id, "dismissed", null);
    await runs.stuck([...stuck(), other(["8", "9"])]);
    expect(db.getCard(a.id)).toMatchObject({ status: "dismissed", answer: "replaced" });
    expect(db.settingsLike("acme/widgets:stuck:")).toEqual([]);
    expect(open().map((c) => c.question.split("\n")[0])).toEqual(["Waiting on #8, which isn't queued"]);
    await runs.stuck([...stuck(), other(["8", "9"])]);
    expect(open().map((c) => c.question.split("\n")[1])).toEqual(["#7 and #12 wait for it. Queue it too, plan it first, or skip the wait?"]);
  });

  it("tells the phone on open and again once the card is a day old, once", async () => {
    const told: Array<[number, string | null]> = [];
    deps.notifiers.push({ kind: "fake", cardOpened: async (card, run) => void told.push([card.id, run?.id ?? null]) });
    await twice();
    const card = open()[0]!;
    expect(told).toEqual([[card.id, null]]);
    await runs.stuck(stuck(), card.ts + 3_600_000);
    expect(told).toHaveLength(1);
    await runs.stuck(stuck(), card.ts + STUCK_PHONE_MS);
    expect(told).toEqual([[card.id, null], [card.id, null]]);
    await runs.stuck(stuck(), card.ts + 2 * STUCK_PHONE_MS);
    expect(told).toHaveLength(2);
  });

  it("rebuilds an older database's cards table, where every card had a run, once, keeping its rows", () => {
    const file = join(mkdtempSync(join(tmpdir(), "shogun-db-")), "shogun.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, run_id TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, question TEXT NOT NULL, detail TEXT, choices TEXT NOT NULL, recommended INTEGER, status TEXT NOT NULL, answer TEXT, answered_at INTEGER)");
    old.exec("INSERT INTO cards (project, run_id, ts, kind, question, choices, status) VALUES ('acme/widgets', 'r1', 1, 'ask', 'Which port?', '[]', 'open')");
    old.close();
    const fresh = new Db(file);
    expect(fresh.getCard(1)).toMatchObject({ run_id: "r1", issue: null, question: "Which port?" });
    expect(fresh.openCard({ project: "acme/widgets", run_id: null, issue: "7", kind: "stuck", question: "#7 Add a health endpoint\nwaits for #8" })).toMatchObject({ id: 2, run_id: null, issue: "7" });
    expect(fresh.openCard({ project: "acme/widgets", run_id: null, issue: "7", kind: "stuck", question: "again" })).toMatchObject({ id: 3 });
    expect(fresh.getCard(2)).toMatchObject({ status: "dismissed", answer: "replaced" });
    fresh.close();
    const again = new Db(file);
    expect(again.openCards().map((c) => c.id)).toEqual([1, 3]);
    again.close();
  });
});

describe("a mixed pool: agent auto", () => {
  const NOON = new Date(2026, 9, 10, 12, 0, 0, 0).getTime();
  /** A five-hour window 90% spent, four hours from its reset: full for any new run. */
  const full = { used: 0.9, resetsAt: NOON + 4 * 3_600_000, exhaustedAt: null, heardAt: NOON };
  const accounts = () => [
    { name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main" },
    { name: "cx", agent: "codex", home: "/home/sample/.shogun/accounts/cx" },
  ];
  const prompt = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");
  const start = (id: string) => db.runEvents(id).find((e) => e.type === "run.start")!.summary;
  const types = (id: string) => db.runEvents(id).map((e) => e.type);
  /** What the Codex agent answers about loading its config in a checkout, and the checkouts it was asked about. */
  let ready: string | null;
  let asked: string[];
  beforeEach(() => {
    ready = null;
    asked = [];
    const codex = new CodexAgent();
    codex.ready = async (workdir) => {
      asked.push(workdir);
      return ready;
    };
    deps.accounts = accounts;
    deps.agents = { codex };
    deps.settings = () => ({ permissions: "auto", model: null, off: off(), merge, lanes, agent: "auto" });
    extraRoles = [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}} with care.\n\n## codex\n\nWork on #{{number}} the Codex way.\n\n## Then\n\nPush.\n", "repository")];
    runs = new RunManager(deps);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON);
  });

  it("with the Claude accounts full, a builder starts on Codex with the role's codex section; the reviewer after it stays on Claude", async () => {
    try {
      review = true;
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex", account: "cx" });
      expect(launchScript(run.id)).toContain("CODEX_HOME='/home/sample/.shogun/accounts/cx'");
      expect(launchScript(run.id)).toContain("exec codex ");
      expect(start(run.id)).toContain("· account cx (codex) (ok, score 70: 5h 50%? now, ~70% in 2 h) over main (claude) full 100 · on codex");
      // Codex was asked once whether it loads its config in this checkout, before the run went there.
      expect(asked).toEqual([run.workdir]);
      // The prompt is the file's codex section, with its own headings; the body before it stays with Claude.
      expect(prompt(run.id)).toContain("Work on #7 the Codex way.");
      expect(prompt(run.id)).toContain("## Then");
      expect(prompt(run.id)).not.toContain("with care");
      // It pushes, and the reviewer that follows is Claude's, taken onto the full account rather than onto Codex.
      tracker.checks = "green";
      await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
      const reviewer = db.liveRuns().find((r) => r.role === "reviewer")!;
      expect(reviewer).toMatchObject({ agent: "claude", account: "main", pr: 41 });
      expect(start(reviewer.id)).toContain("· account main (full, taken: no account is open, score 100:");
      expect(start(reviewer.id)).not.toContain("on codex");
      expect(launchScript(reviewer.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/main'");
      expect(asked).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a repository whose Codex config is broken gets its builder on Claude, with a run.warn event, and the check is kept ten minutes", async () => {
    try {
      ready = "Failed to read config file /home/sample/.codex/config.toml: Operation not permitted";
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "claude", account: "main" });
      expect(launchScript(run.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/main'");
      expect(db.runEvents(run.id).find((e) => e.type === "run.warn")!.summary).toBe("codex cannot work in this repository (Failed to read config file /home/sample/.codex/config.toml: Operation not permitted): the run goes on claude instead");
      expect(start(run.id)).toContain("· account main (full, taken: no account is open");
      expect(start(run.id)).not.toContain("on codex");
      expect(prompt(run.id)).toContain("Work on #7 with care.");
      expect(prompt(run.id)).not.toContain("Codex way");
      // The next builder within ten minutes asks nothing again.
      vi.setSystemTime(NOON + 5 * 60_000);
      const other = await runs.start(OTHER, "dispatcher");
      expect(db.getRun(other.id)).toMatchObject({ agent: "claude" });
      expect(asked).toEqual([run.workdir]);
      // Past them, it is asked again, and Codex now loading its config takes the run.
      ready = null;
      vi.setSystemTime(NOON + 11 * 60_000);
      await runs.stop(run.id);
      const third = await runs.start(ISSUE, "owner");
      expect(asked).toHaveLength(2);
      expect(db.getRun(third.id)).toMatchObject({ agent: "codex", account: "cx" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to Claude after a failed Codex readiness check even with another Codex account", async () => {
    try {
      ready = "commit signing needs a key";
      deps.accounts = () => [...accounts(), { name: "cy", agent: "codex", home: "/home/sample/.shogun/accounts/cy" }];
      runs = new RunManager(deps);
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "claude", account: "main" });
      expect(asked).toHaveLength(1);
      expect(db.runEvents(run.id).find((e) => e.type === "run.warn")?.summary).toContain("the run goes on claude instead");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a repository where a Codex session cannot commit gets its builder on Claude, the run.warn naming why, and the check is kept like the config's", async () => {
    try {
      ready = "commit signing needs ~/.ssh";
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "claude", account: "main" });
      expect(db.runEvents(run.id).find((e) => e.type === "run.warn")!.summary).toBe("codex cannot work in this repository (commit signing needs ~/.ssh): the run goes on claude instead");
      vi.setSystemTime(NOON + 5 * 60_000);
      ready = "the commit hook fails in codex's sandbox (~/.agent-test-slots/lease: Operation not permitted)";
      const other = await runs.start(OTHER, "dispatcher");
      // Kept: the second builder within ten minutes is not asked again, and goes on Claude for the same reason.
      expect(asked).toEqual([run.workdir]);
      expect(db.getRun(other.id)).toMatchObject({ agent: "claude" });
      expect(db.runEvents(other.id).find((e) => e.type === "run.warn")!.summary).toContain("(commit signing needs ~/.ssh)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a commit the guard made for a Codex session is a guard.commit event with its exit status", async () => {
    try {
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex" });
      await runs.onHook(run.id, "GuardCommit", { hook_event_name: "GuardCommit", exit: 0, line: "[shogun/7-add-a-health-endpoint 1a2b3c4] Add the health endpoint" });
      expect(db.runEvents(run.id).find((e) => e.type === "guard.commit")).toMatchObject({ actor: "guard", summary: "git commit outside the sandbox, exit 0: [shogun/7-add-a-health-endpoint 1a2b3c4] Add the health endpoint" });
      await runs.onHook(run.id, "GuardCommit", { hook_event_name: "GuardCommit", verb: "push", exit: 1, line: "error: failed to push some refs" });
      expect(db.runEvents(run.id).find((e) => e.type === "guard.push")).toMatchObject({ actor: "guard", summary: "git push outside the sandbox, exit 1: error: failed to push some refs" });
      // One made in a submodule of the worktree names it.
      await runs.onHook(run.id, "GuardCommit", { hook_event_name: "GuardCommit", exit: 0, line: "[detached HEAD 5d6e7f8] Fix the plugin", dir: "vendor/plugin" });
      expect(db.runEvents(run.id).find((e) => e.type === "guard.commit")).toMatchObject({ summary: "git commit in vendor/plugin outside the sandbox, exit 0: [detached HEAD 5d6e7f8] Fix the plugin" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("text typed into a Codex session goes the way Codex takes it (CODEX_TYPING), and into a Claude one as it is", async () => {
    try {
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex" });
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.reply(run.id, "Write the message to $TMPDIR");
      expect(sessions.sent.at(-1)).toBe("text:Write the message to $TMPDIR");
      expect(sessions.typings.at(-1)).toBe(CODEX_TYPING);
      await runs.stop(run.id);
      db.setSetting("account:main:usage", JSON.stringify({ ...full, used: 0.1 }));
      const claude = await runs.start(OTHER, "dispatcher");
      expect(db.getRun(claude.id)).toMatchObject({ agent: "claude" });
      await runs.onHook(claude.id, "SessionStart", { session_id: "def" });
      await runs.reply(claude.id, "Carry on");
      expect(sessions.typings.at(-1)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reply to a Codex run still starting is held and typed once the session has its prompt, before its first turn ends", async () => {
    try {
      db.setSetting("account:main:usage", JSON.stringify(full));
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex", status: "starting" });
      const before = sessions.sent.length;
      await runs.reply(run.id, "use the existing router");
      expect(sessions.sent.length).toBe(before);
      expect(db.runEvents(run.id).find((e) => e.type === "reply.held")).toMatchObject({ actor: "owner" });
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      expect(sessions.sent.length).toBe(before);
      await runs.onHook(run.id, "UserPromptSubmit", { prompt: "the role's prompt" });
      expect(sessions.sent.slice(before)).toEqual(["text:use the existing router"]);
      expect(sessions.typings.at(-1)).toBe(CODEX_TYPING);
      expect(db.runEvents(run.id).filter((e) => e.type === "reply")).toHaveLength(1);
      expect(db.getRun(run.id)).toMatchObject({ status: "working" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
      expect(sessions.sent.slice(before)).toEqual(["text:use the existing router"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a builder on a spent Claude account goes on as Codex in the same worktree, with the role's codex section, and its pull request lands from there", async () => {
    try {
      const LIMIT = "You've hit your limit · resets 3pm (Europe/Madrid)";
      const run = await runs.start(ISSUE, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "claude", account: "main" });
      expect(asked).toEqual([]);
      // Both prompts were written at the start: the one the run got, and the Codex one should it move.
      expect(prompt(run.id)).toContain("Work on #7 with care.");
      expect(readFileSync(join(deps.dataDir, "runs", run.id, "prompt.codex.txt"), "utf8")).toContain("Work on #7 the Codex way.");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      const moved = db.getRun(run.id)!;
      expect(moved).toMatchObject({ agent: "codex", account: "cx", status: "starting", workdir: run.workdir, branch: run.branch, session: run.session });
      expect(db.runEvents(run.id).find((e) => e.type === "run.rehome")!.summary).toBe("claude on main hit its limit (Claude's usage limit, resumes ~15:00): goes on as codex on account cx (ok, score 70: 5h 50%? now, ~70% in 2 h)");
      expect(types(run.id)).not.toContain("limit.hit");
      // Codex was asked whether it loads its config in the checkout before the run went there; the session is Codex's, on its account.
      expect(asked).toEqual([run.workdir]);
      expect(launchScript(run.id)).toContain("exec codex ");
      expect(launchScript(run.id)).toContain("CODEX_HOME='/home/sample/.shogun/accounts/cx'");
      // The prompt is the role's codex section, told where the run was.
      const rehome = readFileSync(join(deps.dataDir, "runs", run.id, "rehome.txt"), "utf8");
      expect(rehome).toContain("Work on #7 the Codex way.");
      expect(rehome).toContain("## Then");
      expect(rehome).not.toContain("with care");
      expect(rehome).toContain("stopped on its account's usage limit");
      expect(runs.usageOf("main")).toMatchObject({ exhaustedAt: NOON, fiveHour: { used: 1 } });
      // The Codex session pushes: the pull request lands from there.
      await runs.onHook(run.id, "SessionStart", { session_id: "019a-codex" });
      const rollout = join(deps.dataDir, "rollout.jsonl");
      writeFileSync(rollout, [JSON.stringify({ type: "session_meta", payload: { id: "019a-codex" } }), JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "Opened the pull request.\n\nREADY PR 41" } })].join("\n") + "\n");
      await runs.onHook(run.id, "Stop", { transcript_path: rollout });
      expect(db.getRun(run.id)).toMatchObject({ status: "done", outcome: "ready", pr: 41, agent: "codex", account: "cx" });
      expect(tracker.log).toEqual(["claim 7", "handOver 7 41"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Codex session that dies after a move from Claude is started again with the Codex prompt", async () => {
    try {
      const LIMIT = "You've hit your limit · resets 3pm (Europe/Madrid)";
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex", account: "cx", status: "starting" });
      // The Codex session dies before it reported a conversation: a fresh start, from the prompt of the agent the run runs as now.
      sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
      await runs.monitor();
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex", account: "cx", status: "starting", resumes: 1, workdir: run.workdir });
      expect(db.runEvents(run.id).find((e) => e.type === "run.resume")!.summary).toContain("fresh start, no conversation to resume");
      expect(launchScript(run.id)).toContain("exec codex ");
      expect(launchScript(run.id)).not.toContain("codex resume");
      expect(launchScript(run.id)).toContain("resume.txt");
      const resume = readFileSync(join(deps.dataDir, "runs", run.id, "resume.txt"), "utf8");
      expect(resume).toContain("Work on #7 the Codex way.");
      expect(resume).not.toContain("with care");
      expect(resume).toContain("already in progress");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reviewer on a spent Claude account goes on on the other Claude account, never on Codex", async () => {
    try {
      const LIMIT = "You've hit your limit · resets 3pm (Europe/Madrid)";
      deps.accounts = () => [...accounts(), { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" }];
      runs = new RunManager(deps);
      review = true;
      tracker.checks = "green";
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
      // The builder still counts as live on the first account at the hand-over: the tie goes to the other one.
      const reviewer = db.liveRuns().find((r) => r.role === "reviewer")!;
      expect(reviewer).toMatchObject({ agent: "claude", account: "spare", pr: 41 });
      await runs.onHook(reviewer.id, "SessionStart", { session_id: "rev" });
      await runs.onHook(reviewer.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(reviewer.id)).toMatchObject({ agent: "claude", account: "main", status: "starting", workdir: reviewer.workdir });
      expect(db.runEvents(reviewer.id).find((e) => e.type === "run.rehome")!.summary).toContain("goes on as claude on account main");
      expect(launchScript(reviewer.id)).toContain("CLAUDE_CONFIG_DIR='/home/sample/.shogun/accounts/main'");
      expect(asked).toEqual([]);
      // The second Claude account spent too: Codex has room, but a reviewer never goes there; it waits.
      await runs.onHook(reviewer.id, "Stop", { last_assistant_message: LIMIT });
      expect(db.getRun(reviewer.id)).toMatchObject({ agent: "claude", account: "main", status: "idle" });
      expect(types(reviewer.id)).toContain("limit.hit");
      await runs.monitor();
      expect(db.getRun(reviewer.id)).toMatchObject({ agent: "claude", account: "main", status: "idle" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("every other place stays on Claude under auto: a planner takes the Claude account whatever Codex's room, and a role naming codex outright goes there", async () => {
    try {
      db.setSetting("account:main:usage", JSON.stringify(full));
      const plan = await runs.plan({ ...ISSUE, labels: ["plan"] }, "owner");
      expect(db.getRun(plan.id)).toMatchObject({ agent: "claude", account: "main", role: "planner" });
      expect(asked).toEqual([]);
      await runs.stop(plan.id);
      extraRoles = [parseRole("builder.md", "---\nname: builder\nagent: codex\n---\nWork on #{{number}}.", "repository")];
      runs = new RunManager(deps);
      const run = await runs.start(OTHER, "dispatcher");
      expect(db.getRun(run.id)).toMatchObject({ agent: "codex", account: "cx" });
      // Named outright, there is no fallback to check for.
      expect(asked).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the owner's own task", () => {
  const TASK: Issue = { id: "9", title: "Rotate the staging keys", body: "Goal. New keys in staging.", url: "https://github.com/acme/widgets/issues/9", labels: ["Human Task", "area: infra"] };
  const tasks = () => db.taskCards("acme/widgets");
  const labels = () => db.activity(["acme/widgets"], { kind: "labels", limit: 5 }).events.map((e) => [e.type, e.summary]);
  let told: number[];
  beforeEach(() => {
    tracker.open = async () => [ISSUE, OTHER, TASK];
    tracker.issue = async (id: string) => [ISSUE, OTHER, TASK].find((i) => i.id === id) ?? null;
    told = [];
    deps.notifiers = [{ kind: "fake", cardOpened: async (card) => void told.push(card.id) }];
  });

  it("opens one card on the follow, the issue on its first line, its address and description in the detail, telling no notifier", async () => {
    await runs.monitor();
    const [card, ...more] = tasks();
    expect(more).toEqual([]);
    expect(card).toMatchObject({ kind: "task", run_id: null, issue: "9", status: "open", question: "#9 Rotate the staging keys\nis yours: an issue labelled human task, which no agent takes.", detail: "https://github.com/acme/widgets/issues/9\n\nGoal. New keys in staging." });
    expect(card!.choices).toEqual([
      { label: "Done", description: "closes #9 as done in the tracker, with a comment", confirm: true },
      { label: "Not mine", description: "takes the human task label off #9: back to the backlog" },
    ]);
    // An inbox card like any other, with no triage.
    expect(db.openCards().map((c) => c.id)).toEqual([card!.id]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 5 }).events.map((e) => e.summary)).toEqual(["task: #9 Rotate the staging keys"]);
    await runs.monitor();
    expect(tasks().map((c) => c.id)).toEqual([card!.id]);
    expect(told).toEqual([]);
  });

  it("offers only what the tracker can do", async () => {
    tracker.complete = undefined;
    await runs.monitor();
    expect(tasks()[0]!.choices.map((c) => c.label)).toEqual(["Not mine"]);
  });

  it("opens none for a project still on its setup page, nor while the tracker does not answer", async () => {
    deps.started = () => false;
    await runs.monitor();
    expect(tasks()).toEqual([]);
    deps.started = () => true;
    tracker.open = async () => {
      throw new Error("gh: connection refused");
    };
    await runs.monitor();
    expect(tasks()).toEqual([]);
    tracker.open = async () => [TASK];
    await runs.monitor();
    expect(tasks()).toHaveLength(1);
  });

  it("keeps a snoozed card snoozed, and writes an edited issue into the card in place", async () => {
    await runs.monitor();
    const [card] = tasks();
    runs.snooze(card!.id);
    await runs.monitor();
    expect(tasks().map((c) => [c.id, c.snoozed_until != null])).toEqual([[card!.id, true]]);
    expect(db.openCards()).toEqual([]);
    tracker.open = async () => [ISSUE, OTHER, { ...TASK, title: "Rotate the staging and production keys", body: "Goal. New keys everywhere." }];
    await runs.monitor();
    expect(tasks()).toMatchObject([{ id: card!.id, question: "#9 Rotate the staging and production keys\nis yours: an issue labelled human task, which no agent takes.", detail: "https://github.com/acme/widgets/issues/9\n\nGoal. New keys everywhere." }]);
  });

  it("closes the card once the tracker says the issue is closed or lost the label, and keeps it while it cannot say", async () => {
    await runs.monitor();
    const [card] = tasks();
    tracker.open = async () => [ISSUE, OTHER];
    // The tracker cannot read it: kept.
    tracker.issue = async () => null;
    await runs.monitor();
    expect(db.getCard(card!.id)!.status).toBe("open");
    // Past the open list's end, still open and labelled: kept.
    tracker.issue = async (id: string) => (id === "9" ? TASK : null);
    await runs.monitor();
    expect(db.getCard(card!.id)!.status).toBe("open");
    tracker.issue = async (id: string) => (id === "9" ? { ...TASK, closed: true } : null);
    await runs.monitor();
    expect(db.getCard(card!.id)).toMatchObject({ status: "dismissed", answer: "the issue is closed" });
    // Labelled and open again: a new card, which the label coming off closes.
    tracker.open = async () => [TASK];
    await runs.monitor();
    const [again] = tasks();
    expect(again!.id).not.toBe(card!.id);
    const unlabelled = { ...TASK, labels: ["area: infra"], closed: false };
    tracker.open = async () => [unlabelled];
    tracker.issue = async (id: string) => (id === "9" ? unlabelled : null);
    await runs.monitor();
    expect(db.getCard(again!.id)).toMatchObject({ status: "dismissed", answer: "the human task label is off" });
    expect(tasks()).toEqual([]);
    expect(db.activity(["acme/widgets"], { kind: "cards", limit: 10 }).events.filter((e) => e.type === "card.closed").map((e) => e.summary)).toEqual(["#9 is no longer your task: the human task label is off", "#9 is no longer your task: the issue is closed"]);
  });

  it("closes the issue as done from Done, with an event, and the card with it; words typed in do nothing", async () => {
    await runs.monitor();
    const [card] = tasks();
    await runs.answer(card!.id, { text: "did it" });
    expect(db.getCard(card!.id)!.status).toBe("open");
    let note = "";
    tracker.complete = async (n: string, why: string) => void (tracker.log.push(`complete ${n}`), (note = why));
    await runs.answer(card!.id, { option: 0 });
    expect(tracker.log).toEqual(["complete 9"]);
    expect(note).toBe("The owner did this task and marked it done from shogun-flow's inbox.");
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "Done" });
    expect(labels()).toEqual([["issues.done", "#9 done: the owner's own task, closed in the tracker"]]);
    expect(db.events(5, "acme/widgets").map((e) => [e.actor, e.type, e.summary])).toContainEqual(["owner", "answer", "task: Done"]);
    expect(told).toEqual([]);
  });

  it("takes the label off from Not mine, in the issue's own spelling, back to the backlog", async () => {
    await runs.monitor();
    const [card] = tasks();
    let note = "";
    tracker.unlabel = async (n: string, label: string, why: string) => void (tracker.log.push(`unlabel ${n} ${label}`), (note = why));
    await runs.answer(card!.id, { option: 1 });
    expect(tracker.log).toEqual(["unlabel 9 Human Task"]);
    expect(note).toBe("The owner took the human task label off from shogun-flow's inbox: the issue is back in the backlog.");
    expect(db.getCard(card!.id)).toMatchObject({ status: "answered", answer: "Not mine" });
    expect(labels()).toEqual([["issues.unlabel", "took human task off #9: back to the backlog"]]);
  });

  it("keeps the card open when the tracker refuses", async () => {
    await runs.monitor();
    const [card] = tasks();
    tracker.complete = async () => {
      throw new Error("gh: HTTP 403: Resource not accessible by integration");
    };
    await expect(runs.answer(card!.id, { option: 0 })).rejects.toThrow("HTTP 403");
    expect(db.getCard(card!.id)!.status).toBe("open");
    expect(labels()).toEqual([]);
  });
});

describe("the local stack", () => {
  /** Whether the project's local stack is on on this machine. */
  let stack: boolean;
  const settingsOf = (id: string) => JSON.parse(readFileSync(join(deps.dataDir, "runs", id, "settings.json"), "utf8")) as { sandbox: { network: { allowLocalBinding: boolean; deniedDomains: string[] } } };
  const promptOf = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");
  beforeEach(() => {
    stack = true;
    const settings = deps.settings;
    deps.settings = () => ({ ...settings(), localStack: stack });
    deps.daemonPort = () => 4700;
    extraRoles = [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}\n\n{{stack}}", "built-in")];
    runs = new RunManager(deps);
  });

  it("gives each live run a range of its own, and its session the range, the opened sandbox and the ports in its prompt", async () => {
    const one = await runs.start(ISSUE, "dispatcher");
    const two = await runs.start(OTHER, "dispatcher");
    expect(db.getRun(one.id)!.ports).toBe("42000-42009");
    expect(db.getRun(two.id)!.ports).toBe("42010-42019");
    for (const v of ["SHOGUN_PORTS='42000-42009'", "PORT='42000'", "SHOGUN_LOCAL_STACK='1'"]) expect(launchScript(one.id)).toContain(v);
    expect(launchScript(two.id)).toContain("SHOGUN_PORTS='42010-42019'");
    expect(settingsOf(one.id).sandbox.network.allowLocalBinding).toBe(true);
    // The proxy still refuses this machine.
    expect(settingsOf(one.id).sandbox.network.deniedDomains).toEqual(expect.arrayContaining(["localhost", "127.0.0.1"]));
    expect(promptOf(two.id)).toContain("your shell may start the app on the ports in SHOGUN_PORTS (42010-42019; PORT holds the first)");
    expect(promptOf(two.id)).not.toContain("FOLLOW-UP");
  });

  it("never gives the daemon's port, counts every project's live runs, and takes a range an ended run let go", async () => {
    deps.daemonPort = () => 42004;
    const first = await runs.start(ISSUE, "dispatcher");
    expect(db.getRun(first.id)!.ports).toBe("42010-42019");
    // A live run of another project on this machine holds the next one.
    db.insertRun({ ...db.getRun(first.id)!, id: "0ther001", project: "acme/gadgets", issue: "3", session: "sf-0ther001", ports: "42020-42029" });
    const second = await runs.start(OTHER, "dispatcher");
    expect(db.getRun(second.id)!.ports).toBe("42030-42039");
    await runs.stop(first.id);
    const third = await runs.start({ ...ISSUE, id: "9", title: "Add a metrics endpoint" }, "dispatcher");
    expect(db.getRun(third.id)!.ports).toBe("42010-42019");
  });

  it("keeps a run's range when its session is resumed, and opens nothing once the stack is turned off here", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    await runs.monitor();
    expect(launchScript(run.id)).toContain("--resume 'abc'");
    expect(launchScript(run.id)).toContain("SHOGUN_PORTS='42000-42009'");
    expect(settingsOf(run.id).sandbox.network.allowLocalBinding).toBe(true);
    stack = false;
    sessions.alive.set(run.session, { dead: true, exitStatus: 1 });
    await runs.monitor();
    expect(db.getRun(run.id)!.resumes).toBe(2);
    expect(launchScript(run.id)).not.toContain("SHOGUN_PORTS");
    expect(settingsOf(run.id).sandbox.network.allowLocalBinding).toBe(false);
  });

  it("keeps a run's range when it moves to another account on its limit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 9, 10, 12, 0, 0, 0));
      const dirs = mkdtempSync(join(tmpdir(), "shogun-accounts-"));
      deps.accounts = () => [
        { name: "main", agent: "claude", configDir: join(dirs, "main") },
        { name: "spare", agent: "claude", configDir: join(dirs, "spare") },
      ];
      runs = new RunManager(deps);
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "SessionStart", { session_id: "abc" });
      await runs.onHook(run.id, "Stop", { last_assistant_message: "You've hit your limit · resets 3pm (Europe/Madrid)" });
      expect(db.getRun(run.id)).toMatchObject({ account: "spare", ports: "42000-42009" });
      expect(db.runEvents(run.id).map((e) => e.type)).toContain("run.rehome");
      expect(launchScript(run.id)).toContain(`CLAUDE_CONFIG_DIR='${join(dirs, "spare")}'`);
      expect(launchScript(run.id)).toContain("SHOGUN_PORTS='42000-42009'");
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a run with the stack off, and says so after its start, when every range is held", async () => {
    const first = await runs.start(ISSUE, "dispatcher");
    const base = db.getRun(first.id)!;
    for (let i = 1; i < STACK_SLOTS; i++) db.insertRun({ ...base, id: `f111${String(i).padStart(4, "0")}`, project: "acme/gadgets", issue: String(100 + i), session: `sf-fill${i}`, ports: slotRange(i) });
    const run = await runs.start(OTHER, "dispatcher");
    expect(db.getRun(run.id)!.ports).toBeNull();
    const warn = db.runEvents(run.id).find((e) => e.type === "run.warn")!;
    expect(warn.summary).toBe("no free port range: the local stack is off for this run");
    expect(warn.id).toBeGreaterThan(db.runEvents(run.id).find((e) => e.type === "run.start")!.id);
    expect(launchScript(run.id)).not.toContain("SHOGUN_PORTS");
    expect(settingsOf(run.id).sandbox.network.allowLocalBinding).toBe(false);
    expect(promptOf(run.id)).toContain("Your shell cannot start the app or reach localhost");
  });

  it("leaves a run today's sandbox while the stack is off here", async () => {
    stack = false;
    const run = await runs.start(ISSUE, "dispatcher");
    expect(db.getRun(run.id)!.ports).toBeNull();
    expect(launchScript(run.id)).not.toMatch(/SHOGUN_PORTS|SHOGUN_LOCAL_STACK|\bPORT='/);
    expect(settingsOf(run.id).sandbox.network.allowLocalBinding).toBe(false);
    expect(db.runEvents(run.id).map((e) => e.type)).not.toContain("run.warn");
    expect(promptOf(run.id)).toContain("Your shell cannot start the app or reach localhost");
  });

  it("asks the probe for a run with the stack as one", async () => {
    const asked: boolean[] = [];
    deps.probe = (_id, _agent, _dir, localStack) => (asked.push(localStack), {});
    runs = new RunManager(deps);
    await runs.start(ISSUE, "dispatcher");
    stack = false;
    await runs.start(OTHER, "dispatcher");
    expect(asked).toEqual([true, false]);
  });
});
