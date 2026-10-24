import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { attentionView, combinePipelines, headline, projectDoing, projectLine, projectPipeline, projectPulse, workingSentence, type AttentionInput, type AttentionView, type ProjectPipeline, type PulseInput, type StageSummary } from "../src/attention.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { waitWords } from "../src/core/dispatcher.ts";
import type { RunManager } from "../src/core/runs.ts";
import { type Card, type CodeHost, type Issue, ON_BACKGROUND, ON_LIMIT, type Run, type Sessions, type Tracker } from "../src/core/types.ts";
import { pipelineView, type PipelineInput, type PipelineStage } from "../src/pipeline.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { parseRoute, STAGES } from "../src/web/route.ts";
import type { IssueAudit } from "../src/web/api.ts";
import { planningView, queueRows } from "../src/web/queue.ts";

const NOW = Date.UTC(2026, 9, 8, 12);
const MIN = 60_000;
const HOUR = 60 * MIN;
const issue = (id: string, extra: Partial<Issue> = {}): Issue => ({ id, title: `issue ${id}`, body: "", url: `https://example.com/acme/widgets/issues/${id}`, labels: ["ready"], ...extra });
let n = 0;
const run = (issueId: string, over: Partial<Run> = {}): Run => ({
  id: `r${++n}`,
  project: "acme/widgets",
  issue: issueId,
  title: `issue ${issueId}`,
  url: `https://example.com/acme/widgets/issues/${issueId}`,
  role: "builder",
  role_version: "v1",
  agent: "claude",
  status: "working",
  stage: null,
  pr: null,
  branch: `shogun/${issueId}`,
  workdir: "/tmp/x",
  session: `s${n}`,
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: NOW - HOUR,
  ended_at: null,
  last_event_at: NOW,
  cleaned_at: null,
  merged_at: null,
  pr_closed_at: null,
  head: null,
  tokens_in: 0,
  tokens_out: 0,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  model: null,
  account: null,
  ...over,
});
const card = (r: Run, kind: Card["kind"], question: string): Card & { run: Run } => ({ id: ++n, project: "acme/widgets", run_id: r.id, issue: null, ts: NOW - 5 * MIN, kind, question, detail: null, choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: r });

function view(p: Partial<PipelineInput> = {}, a: Partial<Omit<AttentionInput, "pipeline">> = {}): AttentionView {
  const pin: PipelineInput = { config: ConfigSchema.parse({}), mode: "live", plan: null, live: [], cards: [], handed: [], merged: [], now: NOW, ...p };
  return attentionView({ mode: pin.mode, pipeline: pipelineView(pin), cards: pin.cards, live: pin.live, free: 0, lastChange: NOW, redSince: new Map(), now: NOW, ...a });
}

describe("a project still on its setup page", () => {
  it("has nothing stopped: no quiet run, no stuck issue, no usage limit; only what needs the owner", () => {
    const quiet = run("31", { last_event_at: NOW - 2 * HOUR });
    const plan = { start: [], planning: [], waiting: [{ issue: issue("204", { blockedBy: ["331"] }), reason: "waits for #331" }] };
    const limit = { line: "Claude's usage limit, resumes ~11:00", since: NOW - HOUR, runs: 1 };
    expect(view({ live: [quiet], plan }, { limit }).stopped.length).toBeGreaterThan(0);
    const setup = view({ live: [quiet], plan, cards: [card(quiet, "ask", "which table?")] }, { limit, started: false });
    expect(setup.stopped).toEqual([]);
    expect(setup.needs.map((x) => x.detail)).toEqual(["which table?"]);
    expect(setup.headline).toBe("1 thing needs you.");
  });
});

describe("a parked issue on home", () => {
  it("is held by the owner, never stalled, with the line saying what it waits for", () => {
    const v = view({}, { parks: [{ issue: "590", probe: { kind: "url", url: "https://x" }, since: NOW - HOUR, line: "waiting for https://x since Tuesday", what: "https://x" }] });
    expect(v.held).toMatchObject([{ kind: "issue", issue: "590", reason: "waiting for https://x since Tuesday", quiet: true, page: "/planning", since: NOW - HOUR }]);
    expect(v.stopped).toEqual([]);
  });

  it("is said once when shogun-flow parked it on other work: held, never stopped unless stuck, never an issue an idle place waits on", () => {
    const parks = [
      { issue: "590", probe: { kind: "work" as const, issue: "591" }, since: NOW - HOUR, line: "waiting for #591 since Tuesday", what: "#591", auto: true, title: "Weekly review" },
      { issue: "592", probe: { kind: "work-pr" as const, pr: 42 }, since: NOW - HOUR, line: "waiting for pull request #42 since Tuesday", what: "pull request #42", auto: true, title: "Monthly review" },
    ];
    // #591 is on its way: the park is held and quiet, and the idle place has no issue that could start.
    const plan = { start: [], planning: [], waiting: [{ issue: issue("591"), reason: "the cap of 1 is reached" }] };
    const idle = { free: 1, lastChange: NOW - 2 * HOUR };
    const v = view({ plan, parks }, { parks, ...idle });
    expect(v.held.map((x) => [x.issue, x.reason])).toEqual([
      ["590", "waiting for #591 since Tuesday"],
      ["592", "waiting for pull request #42 since Tuesday"],
    ]);
    expect(v.stopped.map((x) => [x.kind, x.issue])).toEqual([
      ["issue", "591"],
      ["place", null],
    ]);
    expect(v.stopped[1]!.reason).toBe("1 issue waits, but none of the waiting issues can start");
    // A park alone is no issue an idle place waits on.
    expect(view({ parks: [parks[1]!] }, { parks: [parks[1]!], ...idle }).stopped).toEqual([]);
    // #591 on no stage: the park is stuck, listed once as stopped with its fix, and no longer as held.
    const stuck = view({ parks: [parks[0]!] }, { parks: [parks[0]!] });
    expect(stuck.held).toEqual([]);
    expect(stuck.stopped).toMatchObject([{ kind: "issue", issue: "590", reason: "stuck: waits for #591, which isn't queued", fix: { ids: ["591"] } }]);
  });
});

describe("home's headline", () => {
  it("shows a code host outage after the wait threshold without asking the owner", () => {
    const checking = run("7", { status: "checking", pr: 41 });
    expect(view({ live: [checking] }, { codeHostWait: new Map([[checking.id, NOW - 14 * MIN]]) }).stopped).toEqual([]);
    const home = view({ live: [checking] }, { codeHostWait: new Map([[checking.id, NOW - 16 * MIN]]) });
    expect(home.needs).toEqual([]);
    expect(home.stopped).toMatchObject([{ kind: "run", run: checking.id, reason: "the code host has not answered about pull request #41 for 16 min" }]);
  });

  it("says nothing needs you when nothing does", () => {
    expect(headline(0, 0)).toBe("Nothing needs you, nothing has stopped.");
    expect(headline(2, 1)).toBe("2 things need you, 1 has stopped.");
    expect(headline(1, 0)).toBe("1 thing needs you.");
    expect(headline(0, 3)).toBe("Nothing needs you, 3 things have stopped.");
  });

  it("reads the empty state for a project with no work", () => {
    expect(view()).toEqual({ headline: "Nothing needs you, nothing has stopped.", needs: [], stopped: [], held: [], recent: [], next: { line: "nothing ready: label an issue `ready`", items: [] } });
  });
});

describe("needs you", () => {
  it("lists open cards and pull requests waiting for the owner, each once", () => {
    const asking = run("1", { status: "waiting" });
    const handed = run("2", { status: "done", outcome: "ready", pr: 40, ended_at: NOW - 2 * HOUR });
    const v = view({ live: [asking], handed: [handed], cards: [card(asking, "ask", "which table holds the widgets?\nmore"), card(handed, "report", "pull request #40 is ready")] });
    expect(v.needs.map((x) => [x.kind, x.label, x.issue, x.detail, x.page])).toEqual([
      ["card", "ask", "1", "which table holds the widgets?", "/inbox"],
      ["pr", "pr", "2", "pull request #40 waits for you to merge", "/merge"],
    ]);
    expect(v.headline).toBe("2 things need you.");
  });
});

describe("stopped", () => {
  it("lists a pull request held by the base branch's checks as stopped, never as something you need or as red for hours", () => {
    const handed = run("2", { status: "done", outcome: "ready", pr: 40, ended_at: NOW - 2 * HOUR });
    const fresh = run("3", { status: "checking", pr: 41 });
    const v = view({ live: [fresh], handed: [handed] }, { redSince: new Map([[40, NOW - 2 * HOUR]]), baseRed: new Map([[40, NOW - HOUR], [41, NOW - 30 * MIN]]), baseBranch: "main" });
    expect(v.needs).toEqual([]);
    expect(v.stopped.map((x) => [x.kind, x.issue, x.reason, x.page, x.since])).toEqual([
      ["pr", "2", "pull request #40 waits for main's checks: the failing ones fail on main too", "/merge", NOW - HOUR],
      ["pr", "3", "pull request #41 waits for main's checks: the failing ones fail on main too", `/development/${fresh.id}`, NOW - 30 * MIN],
    ]);
    expect(v.headline).toBe("Nothing needs you, 2 things have stopped.");
  });

  it("says a merged pull request whose deploy failed, on Done, in the stopped list", () => {
    const v = view({}, { deployFailed: [{ pr: 41, issue: "7", title: "Add a health endpoint", run: "r9", since: NOW - 20 * MIN }] });
    expect(v.stopped.map((x) => [x.kind, x.issue, x.reason, x.page, x.since, x.quiet])).toEqual([["pr", "7", "the deploy of #41 failed", "/done", NOW - 20 * MIN, false]]);
    expect(v.headline).toBe("Nothing needs you, 1 thing has stopped.");
  });

  it("names why a ready issue cannot start, and says when it only waits for a place", () => {
    const plan = { start: [], planning: [], waiting: [{ issue: issue("3"), reason: "conflicts with a run" }, { issue: issue("4"), reason: "the cap of 2 is reached" }] };
    const v = view({ plan }, { lastChange: NOW - 45 * MIN });
    expect(v.stopped.map((x) => [x.issue, x.reason, x.quiet, x.page])).toEqual([
      ["3", "conflicts with a run", false, "/planning"],
      ["4", "only waits for a place: the cap of 2 is reached", true, "/planning"],
    ]);
    expect(v.headline).toBe("Nothing needs you, 2 things have stopped.");
  });

  it("leaves an issue waiting for a place out while places change hands", () => {
    const plan = { start: [], planning: [], waiting: [{ issue: issue("4"), reason: "the cap of 2 is reached" }] };
    expect(view({ plan, live: [run("1")] }, { lastChange: NOW - 10 * MIN }).stopped).toEqual([]);
  });

  it("leaves a dependent out while what it waits for is on its way", () => {
    const plan = {
      start: [],
      planning: [],
      waiting: [
        { issue: issue("69", { blockedBy: ["68"] }), reason: "waits for #68" },
        { issue: issue("70", { blockedBy: ["69"] }), reason: "waits for #69" },
        { issue: issue("80", { openChildren: ["81"] }), reason: "waits for its sub-issues (#81)" },
        { issue: issue("81", { labels: ["shogun:plan"] }), reason: "the cap of 2 is reached" },
      ],
    };
    const v = view({ plan, live: [run("68")] }, { lastChange: NOW - 5 * MIN });
    expect(v.stopped).toEqual([]);
    expect(v.headline).toBe("Nothing needs you, nothing has stopped.");
  });

  it("stops a dependent whose blocker isn't queued, and names it", () => {
    const plan = {
      start: [],
      planning: [],
      waiting: [
        { issue: issue("332", { blockedBy: ["331"] }), reason: "waits for #331" },
        { issue: issue("333", { blockedBy: ["68", "331"] }), reason: "waits for #68, #331" },
        { issue: issue("340", { openChildren: ["341", "342"] }), reason: "waits for its sub-issues (#341, #342)" },
      ],
    };
    const v = view({ plan, live: [run("68")] });
    expect(v.stopped.map((x) => [x.issue, x.reason, x.quiet])).toEqual([
      ["332", "stuck: waits for #331, which isn't queued", false],
      ["333", "stuck: waits for #331, which isn't queued", false],
      ["340", "stuck: waits for its sub-issues (#341, #342), which aren't queued", false],
    ]);
    expect(v.headline).toBe("Nothing needs you, 3 things have stopped.");
  });

  it("reads a stuck issue the same on Home, Planning, the overview and Development's queue, and offers its fix there", () => {
    const plan = { start: [], planning: [], waiting: [{ issue: issue("204", { blockedBy: ["331"] }), reason: "waits for #331" }] };
    const pin: PipelineInput = { config: ConfigSchema.parse({}), mode: "live", plan, live: [], cards: [], handed: [], merged: [], now: NOW };
    const pipeline = pipelineView(pin);
    const home = attentionView({ mode: "live", pipeline, cards: [], live: [], free: 0, lastChange: NOW, redSince: new Map(), canPlan: true, now: NOW });
    const said = "stuck: waits for #331, which isn't queued";
    expect(home.stopped).toEqual([expect.objectContaining({ issue: "204", reason: said, fix: { ids: ["331"], plan: true } })]);
    expect(projectPipeline({ ...home, stages: pipeline.stages }).stoppedItems[0]).toMatchObject({ reason: said, fix: { ids: ["331"], plan: true } });
    const audit: IssueAudit = { counts: { open: 1, ready: 1, plan: 0, working: 0, review: 0, skipped: 0, waiting: 1 }, findings: [], issues: [{ id: "204", title: "issue 204", url: "", labels: [], state: "ready", waits: "waits for #331", flags: [] }], skipLabels: [], canPlan: true, newIssue: { url: "https://github.com/acme/widgets/issues/new", where: "github" } };
    expect(planningView(audit, pipeline, []).waiting).toEqual([expect.objectContaining({ issue: "204", why: said, held: true, stuck: ["331"] })]);
    expect(queueRows(plan, [], false, pipeline)).toEqual([expect.objectContaining({ reason: said, stuck: ["331"] })]);
    // Before the pipeline is read, Development's queue says what the dispatcher says.
    expect(queueRows(plan, [], false, null)).toEqual([{ issue: plan.waiting[0]!.issue, reason: "waits for #331" }]);
    // Linear cannot plan, and with the planner off there is nothing to plan with: only queueing to build is offered.
    expect(attentionView({ mode: "live", pipeline, cards: [], live: [], free: 0, lastChange: NOW, redSince: new Map(), canPlan: false, now: NOW }).stopped[0]!.fix).toEqual({ ids: ["331"], plan: false });
    const off = pipelineView({ ...pin, config: ConfigSchema.parse({ roles: { plan: false } }) });
    expect(attentionView({ mode: "live", pipeline: off, cards: [], live: [], free: 0, lastChange: NOW, redSince: new Map(), canPlan: true, now: NOW }).stopped[0]!.fix).toEqual({ ids: ["331"], plan: false });
  });

  it("holds what the owner chose quietly: a project still in setup, a skip label, never stopped", () => {
    const plan = { start: [issue("6")], planning: [], waiting: [{ issue: issue("5"), reason: "labelled human task" }, { issue: issue("7"), reason: "labelled blocked" }] };
    const v = view({ plan, mode: "dry" }, { lastChange: NOW - 2 * HOUR });
    expect(v.stopped).toEqual([]);
    expect(v.headline).toBe("Nothing needs you, nothing has stopped.");
    expect(v.held.map((x) => [x.issue, x.reason, x.page])).toEqual([
      ["6", "off until the project is live", "/planning"],
      ["5", "labelled human task", "/planning"],
      ["7", "labelled blocked", "/planning"],
    ]);
    const live = view({ plan: { ...plan, start: [] } }, { free: 1, lastChange: NOW - 2 * HOUR });
    expect(live.stopped).toEqual([]);
    expect(projectPipeline({ ...live, stages: [] })).toMatchObject({ stopped: 0, held: 2 });
  });

  it("finds a place idle for 30 minutes while issues wait", () => {
    const plan = { start: [], planning: [], waiting: [{ issue: issue("5"), reason: "conflicts with a run" }] };
    expect(view({ plan }, { free: 1, lastChange: NOW - 20 * MIN }).stopped.map((x) => x.kind)).toEqual(["issue"]);
    const idle = view({ plan }, { free: 1, lastChange: NOW - 45 * MIN }).stopped.find((x) => x.kind === "place")!;
    expect(idle).toMatchObject({ title: "1 place idle for 45 min", reason: "1 issue waits, but none of the waiting issues can start", page: "/planning" });
  });

  it("says the agent's usage limit once, in place of the sessions and places it holds", () => {
    const line = "Claude's usage limit, resumes ~11:00";
    const plan = { start: [], planning: [], waiting: [{ issue: issue("5"), reason: line }, { issue: issue("6"), reason: line }] };
    const stuck = run("8", { status: "idle", stage: `${ON_LIMIT} · ${line}`, last_event_at: NOW - 19 * HOUR });
    const v = view({ plan, live: [stuck] }, { free: 2, lastChange: NOW - 19 * HOUR, limit: { line, since: NOW - 19 * HOUR, runs: 1 } });
    expect(v.stopped).toEqual([{ kind: "limit", issue: null, title: `stalled: ${line}`, reason: "1 session waits on it and no new one starts; everything resumes on its own", quiet: false, run: null, pr: null, page: "/development", since: NOW - 19 * HOUR }]);
    expect(v.headline).toBe("Nothing needs you, 1 thing has stopped.");
    expect(v.next.line).toBe(`nothing can start: 2 issues wait · ${line}`);
    // Without the limit the same picture is a place idle for hours and a run quiet for hours.
    const after = view({ plan: { ...plan, waiting: [{ issue: issue("5"), reason: "conflicts with a run" }] }, live: [{ ...stuck, stage: null }] }, { free: 2, lastChange: NOW - 19 * HOUR });
    expect(after.stopped.map((x) => x.kind)).toEqual(["issue", "place", "run"]);
  });

  it("folds an issue to plan under the usage limit, though its reason adds what will hold the build", () => {
    const line = "Claude's usage limit, resumes ~11:00";
    const plan = { start: [], planning: ["5"], waiting: [{ issue: { ...issue("5"), blockedBy: ["2", "3"] }, reason: waitWords({ to: "plan", now: { kind: "limit", text: line }, then: { blockers: ["2", "3"], children: [] } }) }] };
    expect(plan.waiting[0]!.reason).toBe(`${line} (then waits for #2, #3)`);
    const v = view({ plan }, { free: 2, lastChange: NOW - 19 * HOUR, limit: { line, since: NOW - 19 * HOUR, runs: 0 } });
    expect(v.stopped.map((x) => x.kind)).toEqual(["limit"]);
  });

  it("moves a pull request red for hours from needs you to stopped", () => {
    const handed = run("7", { status: "done", outcome: "ready", pr: 41, ended_at: NOW - 5 * HOUR });
    const fresh = view({ handed: [handed] }, { redSince: new Map([[41, NOW - 20 * MIN]]) });
    expect(fresh.needs.map((x) => x.detail)).toEqual(["pull request #41 has failing checks"]);
    expect(fresh.stopped).toEqual([]);
    const old = view({ handed: [handed] }, { redSince: new Map([[41, NOW - 3 * HOUR]]) });
    expect(old.needs).toEqual([]);
    expect(old.stopped.map((x) => [x.kind, x.reason, x.page])).toEqual([["pr", "pull request #41 has been red for 3 hours", "/merge"]]);
  });

  it("finds a run quiet without an outcome, unless a card already asks the owner", () => {
    const quiet = run("8", { status: "idle", last_event_at: NOW - 40 * MIN });
    const v = view({ live: [quiet] });
    expect(v.stopped.map((x) => [x.kind, x.reason, x.page])).toEqual([["run", "the builder has shown no sign of work for 40 min, without an outcome", `/development/${quiet.id}`]]);
    const carded = view({ live: [quiet], cards: [card(quiet, "idle", "the agent stopped without saying it is done")] });
    expect(carded.stopped).toEqual([]);
    expect(carded.needs).toHaveLength(1);
  });

  it("leaves out a run waiting on its own background work, however long it has been quiet", () => {
    const waiting = run("9", { status: "working", stage: `${ON_BACKGROUND} · 1 shell`, last_event_at: NOW - 50 * MIN });
    expect(view({ live: [waiting] }).stopped).toEqual([]);
  });
});

describe("recent and next", () => {
  it("lists the last five merged or handed-over pull requests, newest first, linking to Done or the run", () => {
    const merged = [1, 2, 3, 4, 5].map((k) => run(`${k}`, { status: "done", outcome: "ready", pr: 50 + k, ended_at: NOW - 10 * HOUR, merged_at: NOW - k * HOUR }));
    const handed = run("9", { status: "done", outcome: "ready", pr: 60, ended_at: NOW - 90 * MIN });
    const v = view({ merged, handed: [handed] });
    expect(v.recent.map((x) => [x.kind, x.pr, x.page])).toEqual([
      ["merged", 51, "/done"],
      ["handed", 60, `/development/${handed.id}`],
      ["merged", 52, "/done"],
      ["merged", 53, "/done"],
      ["merged", 54, "/done"],
    ]);
  });

  it("says what the next pass starts, what would start in a dry run, and why nothing can", () => {
    const plan = { start: [issue("7")], planning: [], waiting: [{ issue: issue("8"), reason: "the cap of 2 is reached" }] };
    expect(view({ plan }).next).toEqual({ line: "the next pass starts 1 issue", items: [{ issue: "7", title: "issue 7", plan: false }] });
    expect(view({ plan, mode: "dry" }, { mode: "dry" }).next.line).toBe("1 issue would start once the project is live");
    expect(view({ plan: { start: [], planning: [], waiting: [{ issue: issue("8"), reason: "labelled blocked" }] } }).next).toEqual({ line: "nothing can start: 1 issue waits · labelled blocked", items: [] });
    expect(view({}, { howToQueue: "move an issue to Todo" }).next.line).toBe("nothing ready: move an issue to Todo");
  });

  it("puts every project's recent together on the overview, each with its project", () => {
    const at = (pr: number, ago: number) => ({ kind: "merged" as const, issue: `${pr}`, title: "t", pr, run: null, at: NOW - ago, page: "/done" });
    const base = { needs: 0, stopped: 0, held: 0, first: null, stoppedItems: [], stages: [], next: { line: "", items: [] } };
    const all = combinePipelines([
      { ...base, project: "acme/widgets", recent: [at(1, 1), at(2, 5), at(3, 7)] },
      { ...base, project: "acme/gadgets", recent: [at(4, 2), at(5, 3), at(6, 9)] },
    ]);
    expect(all.recent.map((x) => [x.project, x.pr])).toEqual([["acme/widgets", 1], ["acme/gadgets", 4], ["acme/gadgets", 5], ["acme/widgets", 2], ["acme/widgets", 3]]);
  });
});

describe("the stage strip", () => {
  it("links every stage to its page", () => {
    expect(Object.fromEntries(Object.entries(STAGES).map(([k, s]) => [k, s.page]))).toEqual({ waiting: "/planning", planning: "/planning", building: "/development", reviewing: "/development", ready: "/merge", merged: "/done", live: "/done" });
    for (const s of Object.values(STAGES)) expect(parseRoute(`#${s.page}`).view).toBe(s.page.slice(1));
  });
});

describe("GET /api/p/:project/home", () => {
  it("answers the headline, both boxes and the stages, with a pull request red since its event", async () => {
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({});
    const store = secretStore({}, mkdtempSync(join(tmpdir(), "shogun-home-")));
    const now = Date.now();
    const project: Served = {
      project: "acme/widgets",
      repo: "/tmp/acme-widgets",
      baseBranch: "main",
      config,
      tracker: {} as Tracker,
      codeHost: {} as CodeHost,
      runs: { mergeLineView: () => [], parks: () => [] } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: { mode: "live", start: [], planning: [], waiting: [{ issue: issue("30"), reason: "waits for #29" }], free: 0, held: null, at: now, error: null },
    };
    const builder = run("31", { started_at: now, last_event_at: now });
    db.insertRun(builder);
    db.insertRun(run("32", { status: "done", outcome: "ready", pr: 70, started_at: now - HOUR, ended_at: now }));
    const red = run("33", { status: "done", outcome: "ready", pr: 71, started_at: now - HOUR, ended_at: now });
    db.insertRun(red);
    db.addEvent("acme/widgets", red.id, "code-host", "pr.red", "checks on pull request #71 turned red");
    db.openCard({ project: "acme/widgets", run_id: builder.id, kind: "ask", question: "which table?" });
    db.setSetting("acme/widgets:started", "yes");
    const app = makeApi({
      token: "test-token",
      db,
      sessions: {} as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => "live",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
      saveHome: () => {},
      reserve: async () => {},
      secrets: store,
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    const res = await app.request(`/api/p/${encodeURIComponent("acme/widgets")}/home`, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
    expect(res.status).toBe(200);
    const v = (await res.json()) as AttentionView & { stages: PipelineStage[] };
    expect(v.needs.map((x) => x.detail)).toEqual(["which table?", "pull request #70 waits for you to merge", "pull request #71 has failing checks"]);
    expect(v.stopped.map((x) => x.reason)).toEqual(["waits for #29"]);
    expect(v.headline).toBe("3 things need you, 1 has stopped.");
    expect(v.recent.map((x) => x.pr).sort()).toEqual([70, 71]);
    expect(v.next.line).toBe("nothing can start: 1 issue waits · waits for #29");
    expect(v.stages.map((s) => [s.key, s.count])).toEqual([["waiting", 1], ["planning", 0], ["building", 1], ["reviewing", 0], ["ready", 2], ["merged", 0]]);
  });
});

describe("the overview's pipeline across projects", () => {
  const st = (key: StageSummary["key"], count: number, state: StageSummary["state"] = count ? "moving" : "empty", detail = `${key} ${count}`): StageSummary => ({ key, count, detail, state });
  const row = (needs: number, stopped: number, stages: StageSummary[]): ProjectPipeline => ({ needs, stopped, held: 0, first: null, stoppedItems: [], stages, next: { line: "", items: [] }, recent: [] });

  it("sums needs, stopped and every stage by its key, in the strip's order", () => {
    const widgets = row(2, 1, [st("waiting", 3, "held"), st("planning", 1), st("building", 2), st("reviewing", 0), st("ready", 1), st("merged", 4)]);
    const gadgets = row(1, 0, [st("waiting", 2, "held"), st("building", 1), st("reviewing", 1), st("ready", 0), st("merged", 0)]);
    const all = combinePipelines([widgets, gadgets]);
    expect(all.needs).toBe(3);
    expect(all.stopped).toBe(1);
    expect(all.headline).toBe("3 things need you, 1 has stopped.");
    expect(all.stages.map((s) => [s.key, s.count, s.state])).toEqual([
      ["waiting", 5, "held"],
      ["planning", 1, "moving"],
      ["building", 3, "moving"],
      ["reviewing", 1, "moving"],
      ["ready", 1, "moving"],
      ["merged", 4, "moving"],
    ]);
    // One project with work in a stage speaks for it; several are counted.
    expect(all.stages.find((s) => s.key === "reviewing")!.detail).toBe("reviewing 1");
    expect(all.stages.find((s) => s.key === "waiting")!.detail).toBe("in 2 projects · all held");
  });

  it("keeps a stage off the strip when no project shows it, and is quiet with nothing", () => {
    const all = combinePipelines([row(0, 0, [st("waiting", 0), st("building", 0)])]);
    expect(all.stages.map((s) => s.key)).toEqual(["waiting", "building"]);
    expect(all.headline).toBe("Nothing needs you, nothing has stopped.");
    expect(combinePipelines([])).toEqual({ headline: "Nothing needs you, nothing has stopped.", needs: 0, stopped: 0, held: 0, stages: [], recent: [] });
  });

  it("names merged's window once: the projects' own when they share it, else the week", () => {
    const merged = (window: string) => ({ ...st("merged", 2), window });
    const young = row(0, 0, [merged("since the project started, 4 days")]);
    expect(combinePipelines([young, young]).stages[0]).toMatchObject({ count: 4, window: "since the project started, 4 days" });
    expect(combinePipelines([young, row(0, 0, [merged("this week")])]).stages[0]).toMatchObject({ window: "this week" });
    expect(combinePipelines([row(0, 0, [st("building", 1)])]).stages[0]).not.toHaveProperty("window");
  });

  it("adds merged's figures up and says each with its window, so none reads as a part of another", () => {
    const merged = (count: number, day: number | null, auto: number, window = "this week") => row(0, 0, [{ ...st("merged", count), window, figures: { day, auto } }]);
    expect(combinePipelines([merged(100, 40, 60), merged(41, 18, 30)]).stages[0]).toMatchObject({ count: 141, detail: "58 today · 90 on their own this week", figures: { day: 58, auto: 90 } });
    // A project younger than a day merged its whole count today.
    expect(combinePipelines([merged(10, 4, 0), merged(3, null, 1, "since the project started, 5 hours")]).stages[0]).toMatchObject({ detail: "7 today · 1 on their own this week" });
    expect(combinePipelines([merged(2, null, 1, "since the project started, 5 hours"), merged(1, null, 0, "since the project started, 5 hours")]).stages[0]).toMatchObject({ detail: "1 on their own" });
  });
});

describe("the live stage, while deploys are followed", () => {
  const merged = [
    run("40", { status: "done", outcome: "ready", pr: 80, ended_at: NOW - 3 * HOUR, merged_at: NOW - 2 * HOUR }),
    run("41", { status: "done", outcome: "ready", pr: 81, ended_at: NOW - 6 * HOUR, merged_at: NOW - 5 * HOUR }),
    run("42", { status: "done", outcome: "ready", pr: 82, ended_at: NOW - 40 * HOUR, merged_at: NOW - 30 * HOUR }),
  ];
  const shipped = new Map<number, { state: "live" | "deploying" | "failed" | "waiting"; liveAt: number | null }>([
    [80, { state: "deploying", liveAt: null }],
    [81, { state: "live", liveAt: NOW - 10 * MIN }],
    [82, { state: "live", liveAt: NOW - 29 * HOUR }],
  ]);
  const pin = (over: Partial<PipelineInput> = {}): PipelineInput => ({ config: ConfigSchema.parse({}), mode: "live", plan: null, live: [], cards: [], handed: [], merged, shipped, now: NOW, ...over });
  const pulse = (over: Partial<PipelineInput> = {}): PulseInput => ({ project: "acme/widgets", started: true, mode: "live", needs: 0, stopped: [], stages: pipelineView(pin(over)).stages, next: { line: "nothing ready: label an issue `ready`", items: [] }, live: [], lastActivity: null });

  it("lists a live pull request among the recent merges by when it merged, linking to Done", () => {
    // 81 went live ten minutes ago, but it merged five hours ago: after 82, before 80.
    const v = view({ merged, shipped });
    expect(v.recent.map((x) => [x.kind, x.pr, x.at, x.page])).toEqual([["merged", 80, NOW - 2 * HOUR, "/done"], ["merged", 81, NOW - 5 * HOUR, "/done"], ["merged", 82, NOW - 30 * HOUR, "/done"]]);
  });

  it("counts live's items in today's merges, shippedToday and the moving check by when they merged, and neither merged nor live as work", () => {
    // 80 merged two hours ago and is deploying; 81 merged five hours ago and went live ten minutes ago; 82 went live yesterday.
    expect(projectPulse(pulse(), NOW).shippedToday).toBe(2);
    expect(projectLine(pulse(), NOW)).toBe("Shipped today: issue 40 and 1 more");
    // Going live is no merge: nothing merged in the last half hour.
    expect(projectDoing(pulse(), NOW)).toBe("nothing queued");
    const lately = [run("43", { status: "done", outcome: "ready", pr: 83, ended_at: NOW - 30 * MIN, merged_at: NOW - 20 * MIN }), ...merged];
    expect(projectDoing(pulse({ merged: lately, shipped: new Map([...shipped, [83, { state: "live", liveAt: NOW - 5 * MIN }]]) }), NOW)).toBe("merged #43");
    expect(projectLine(pulse({ merged: merged.slice(1) }), NOW)).toBe("Shipped today: issue 41");
    // Nothing but merges, live or not: quiet, not stalled.
    expect(workingSentence([pulse()], NOW)).toEqual({ kind: "moving", text: "Moving" });
  });

  it("shows both stages across a project that follows deploys and one that does not, each with the figures it carries added up", () => {
    const widgets = projectPipeline({ ...view({ merged, shipped }), stages: pipelineView(pin()).stages });
    const gadgets = projectPipeline({ ...view({ merged }), stages: pipelineView(pin({ shipped: undefined })).stages });
    const tools = projectPipeline({ ...view({ merged, shipped }), stages: pipelineView(pin({ autoMerged: [81] })).stages });
    const two = combinePipelines([widgets, gadgets]);
    expect(two.stages.map((s) => s.key)).toEqual(["waiting", "planning", "building", "reviewing", "ready", "merged", "live"]);
    // Merged: widgets' one deploying and gadgets' three; only gadgets carries figures there, so the line names the projects.
    expect(two.stages.find((s) => s.key === "merged")).toMatchObject({ count: 4, window: "this week", figures: { day: 2, auto: 0 }, detail: "in 2 projects" });
    expect(two.stages.find((s) => s.key === "live")).toMatchObject({ count: 2, window: "this week", figures: { day: 1, auto: 0 }, detail: "1 today" });
    // Two projects on live add their figures up.
    const both = combinePipelines([widgets, gadgets, tools]);
    expect(both.stages.find((s) => s.key === "live")).toMatchObject({ count: 4, figures: { day: 2, auto: 1 }, detail: "2 today · 1 on their own this week" });
    expect(combinePipelines([gadgets]).stages.map((s) => s.key)).not.toContain("live");
  });
});

describe("addresses that open no page of their own", () => {
  it("sends a run's id on Done, Merge or Planning to History, which shows it or says it is not a run", () => {
    for (const page of ["done", "merge", "planning"]) {
      expect(parseRoute(`#/p/acme/widgets/${page}/abc123`)).toMatchObject({ project: "acme/widgets", view: "history", id: "abc123", moved: "#/p/acme/widgets/history/abc123" });
    }
    expect(parseRoute("#/p/acme/widgets/planning/not-queued")).toMatchObject({ view: "planning", id: "not-queued", moved: null });
    expect(parseRoute("#/p/acme/widgets/done")).toMatchObject({ view: "done", id: null, moved: "#/done?project=acme/widgets", filter: "acme/widgets" });
  });

  it("lands an unknown settings tab on Tracker once: the address it goes to moves nowhere", () => {
    const route = parseRoute("#/p/acme/widgets/settings/needs");
    expect(route).toMatchObject({ view: "settings", id: "tracker", moved: "#/p/acme/widgets/settings/tracker" });
    expect(parseRoute(route.moved!).moved).toBeNull();
    expect(parseRoute("#/p/acme/widgets/settings/checks")).toMatchObject({ id: "checks", moved: null });
    expect(parseRoute("#/p/acme/widgets/settings")).toMatchObject({ id: null, moved: null });
  });
});
