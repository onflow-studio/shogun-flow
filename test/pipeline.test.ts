import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { ParkView } from "../src/core/park.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { Card, CodeHost, Issue, Run, Sessions, Tracker } from "../src/core/types.ts";
import { pipelineView, type PipelineInput, type PipelineView } from "../src/pipeline.ts";
import { secretStore } from "../src/secrets.ts";
import { historyIssues, historyRoles, runPage } from "../src/web/history.ts";
import { stateOf } from "../src/web/now.ts";
import { queueRows } from "../src/web/queue.ts";
import { missingProject, parseRoute, unknownNotice } from "../src/web/route.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const NOW = Date.UTC(2026, 9, 8, 12);
const HOUR = 3_600_000;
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
const card = (r: Run, kind: Card["kind"], question: string): Card & { run: Run } => ({ id: ++n, project: "acme/widgets", run_id: r.id, issue: null, ts: NOW, kind, question, detail: null, choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: r });

function input(over: Partial<PipelineInput> & { configIn?: unknown } = {}): PipelineInput {
  const { configIn, ...rest } = over;
  return { config: ConfigSchema.parse(configIn ?? {}), mode: "live", plan: null, live: [], cards: [], handed: [], merged: [], now: NOW, ...rest };
}
const stage = (v: PipelineView, key: string) => v.stages.find((s) => s.key === key)!;
const ids = (v: PipelineView, key: string) => stage(v, key).items.map((x) => x.issue);

describe("the pipeline", () => {
  it("shows six empty stages for a project with no work", () => {
    const v = pipelineView(input());
    expect(v.stages.map((s) => s.key)).toEqual(["waiting", "planning", "building", "reviewing", "ready", "merged"]);
    expect(v.stages.every((s) => s.state === "empty" && s.count === 0)).toBe(true);
    expect(stage(v, "waiting").detail).toBe("nothing ready to start");
    expect(v.merged).toEqual({ day: 0, week: 0, auto: 0 });
  });

  it("leaves planning out while the planner is off", () => {
    expect(pipelineView(input({ configIn: { roles: { plan: false } } })).stages.map((s) => s.key)).toEqual(["waiting", "building", "reviewing", "ready", "merged"]);
  });

  it("keeps ready issues waiting with why each is held, and leaves out those with a run", () => {
    const plan = {
      start: [issue("1")],
      planning: [],
      waiting: [
        { issue: issue("2"), reason: "the cap of 2 is reached" },
        { issue: issue("3", { blockedBy: ["1"] }), reason: "waits for #1" },
        { issue: issue("4", { openChildren: ["5"] }), reason: "waits for its sub-issues (#5)" },
        { issue: issue("6"), reason: "held: load 3.1 per core (limit 2)" },
        { issue: issue("7"), reason: "already has a run" },
      ],
    };
    const v = pipelineView(input({ plan, mode: "live" }));
    const waiting = stage(v, "waiting");
    expect(waiting.items.map((x) => [x.issue, x.held])).toEqual([
      ["1", null],
      ["2", "the cap of 2 is reached"],
      ["3", "waits for #1"],
      ["4", "stuck: waits for its sub-issues (#5), which isn't queued"],
      ["6", "held: load 3.1 per core (limit 2)"],
    ]);
    expect(waiting).toMatchObject({ count: 5, state: "moving", detail: "1 issue starting · 4 held" });
  });

  it("keeps an issue shogun-flow parked on other work waiting, saying after what; the owner's own parks stay off the stages", () => {
    const since = NOW - HOUR;
    const parks: ParkView[] = [
      { issue: "7", probe: { kind: "work", issue: "8" }, since, line: "waiting for #8 since Thursday", what: "#8", auto: true, title: "Add a health endpoint", url: "https://example.com/acme/widgets/issues/7" },
      { issue: "9", probe: { kind: "work-pr", pr: 42 }, since, line: "waiting for pull request #42 since Thursday", what: "pull request #42", auto: true, title: "Add a router" },
      { issue: "10", probe: { kind: "url", url: "https://status.example.com" }, since, line: "waiting for https://status.example.com since Thursday", what: "https://status.example.com" },
    ];
    const plan = { start: [], planning: [], waiting: [{ issue: issue("8"), reason: "the cap of 2 is reached" }] };
    const v = pipelineView(input({ plan, parks }));
    const [eight, seven, nine] = stage(v, "waiting").items;
    expect(stage(v, "waiting").items.map((x) => x.issue)).toEqual(["8", "7", "9"]);
    expect(seven).toMatchObject({ title: "Add a health endpoint", url: "https://example.com/acme/widgets/issues/7", run: null, at: since, held: "waiting for #8 since Thursday", parked: true, waitsOn: { ids: ["8"], sub: false } });
    expect(seven!.stuck).toBeUndefined();
    expect(eight!.parked).toBeUndefined();
    expect(nine).toMatchObject({ parked: true, held: "waiting for pull request #42 since Thursday" });
    expect(nine!.waitsOn).toBeUndefined();
    // On Now: `⏸ after #8` for the issue, its line for the pull request.
    expect(stateOf("acme/widgets", seven!, "waiting", [], [])).toMatchObject({ after: ["8"], hold: null, card: null });
    expect(stateOf("acme/widgets", nine!, "waiting", [], [])).toMatchObject({ after: null, hold: "waiting for pull request #42 since Thursday" });
    // A park whose blocker is on no stage is stuck, as one the dispatcher holds; one to go back to plan waits in planning.
    const stuck = pipelineView(input({ parks: [{ ...parks[0]!, back: "plan" }] }));
    expect(ids(stuck, "waiting")).toEqual([]);
    expect(stage(stuck, "planning").items).toMatchObject([{ issue: "7", parked: true, stuck: ["8"], held: "stuck: waits for #8, which isn't queued" }]);
    // A park on an issue a run took again is not said twice.
    expect(ids(pipelineView(input({ parks, live: [run("7")] })), "waiting")).toEqual(["9"]);
  });

  it("lists an issue being started in one place only, and says why one is held as the dispatcher does", () => {
    const plan = { start: [issue("1"), issue("2")], planning: [], waiting: [{ issue: issue("3"), reason: "the cap of 3 is reached" }] };
    const live = [run("1", { status: "starting" })];
    const v = pipelineView(input({ plan, mode: "live", live }));
    expect(ids(v, "waiting")).toEqual(["2", "3"]);
    expect(ids(v, "building")).toEqual(["1"]);
    expect(stage(v, "waiting").detail).toBe("1 issue starting · 1 held: the cap of 3 is reached");
    expect(queueRows({ ...plan, planning: [] }, live, false).map((q) => [q.issue.id, q.reason])).toEqual([
      ["2", "starting"],
      ["3", "the cap of 3 is reached"],
    ]);
  });

  it("holds the waiting stage when nothing in it can start, saying why", () => {
    const capped = pipelineView(input({ plan: { start: [], planning: [], waiting: [{ issue: issue("2"), reason: "the cap of 2 is reached" }, { issue: issue("3"), reason: "the cap of 2 is reached" }] } }));
    expect(stage(capped, "waiting")).toMatchObject({ state: "held", detail: "the cap of 2 is reached" });
    const dry = pipelineView(input({ mode: "dry", plan: { start: [issue("1")], planning: [], waiting: [] } }));
    expect(stage(dry, "waiting")).toMatchObject({ state: "held", detail: "off until the project is live" });
  });

  it("puts issues to plan, planner runs and written plans in planning", () => {
    const planner = run("8", { role: "planner" });
    const done = run("9", { role: "planner", status: "done", outcome: "plan" });
    const plan = { start: [issue("10", { labels: ["shogun:plan"] })], planning: ["10", "11"], waiting: [{ issue: issue("11", { labels: ["shogun:plan"] }), reason: "the cap of 2 is reached" }] };
    const v = pipelineView(input({ plan, live: [planner], cards: [card(done, "plan", "#9 issue 9: the plan is written, build it?")] }));
    expect(ids(v, "waiting")).toEqual([]);
    expect(stage(v, "planning").items.map((x) => [x.issue, x.held])).toEqual([
      ["10", null],
      ["11", "the cap of 2 is reached"],
      ["8", null],
      ["9", "waits for you: build it?"],
    ]);
    expect(stage(v, "planning")).toMatchObject({ count: 4, state: "moving", detail: "2 plans being written · 2 held" });
  });

  it("sorts live runs into building and reviewing, and holds one waiting on a card", () => {
    const builder = run("12");
    const asking = run("13", { status: "waiting" });
    const checking = run("14", { status: "checking", pr: 40 });
    const reviewer = run("15", { role: "reviewer", pr: 41 });
    const fixer = run("16", { role: "ci-fixer", pr: 42 });
    const v = pipelineView(input({ live: [builder, asking, checking, reviewer, fixer], cards: [card(asking, "ask", "which table holds the widgets?\nmore")] }));
    expect(stage(v, "building").items.map((x) => [x.issue, x.held])).toEqual([
      ["12", null],
      ["13", "waits for you: which table holds the widgets?"],
    ]);
    expect(stage(v, "building")).toMatchObject({ state: "moving", detail: "1 builder at work · 1 held: waits for you: which table holds the widgets?" });
    expect(ids(v, "reviewing")).toEqual(["14", "15", "16"]);
    expect(stage(v, "reviewing")).toMatchObject({ count: 3, state: "moving", detail: "3 in review or checks" });
    const stuck = pipelineView(input({ live: [asking], cards: [card(asking, "permission", "run rm -rf build?")] }));
    expect(stage(stuck, "building")).toMatchObject({ state: "held", detail: "waits for you: run rm -rf build?" });
  });

  it("shows each handed-over pull request once in ready to merge", () => {
    const first = run("17", { status: "done", outcome: "ready", pr: 50, ended_at: NOW - 3 * HOUR });
    const fixed = run("17", { role: "ci-fixer", status: "done", outcome: "ready", pr: 50, ended_at: NOW - HOUR });
    const other = run("18", { status: "done", outcome: "ready", pr: 51, ended_at: NOW - 2 * HOUR });
    const v = pipelineView(input({ handed: [first, other, fixed] }));
    expect(stage(v, "ready").items.map((x) => [x.issue, x.pr, x.run, x.at])).toEqual([
      ["17", 50, fixed.id, NOW - HOUR],
      ["18", 51, other.id, NOW - 2 * HOUR],
    ]);
    expect(stage(v, "ready")).toMatchObject({ count: 2, state: "moving", detail: "2 for you to merge" });
    expect(stage(pipelineView(input({ handed: [other], configIn: { merge: { auto: true } } })), "ready").detail).toBe("1 kept for you");
  });

  it("leaves a handed-over pull request with a live ci-fixer out of ready to merge", () => {
    const handed = run("17", { status: "done", outcome: "ready", pr: 50, ended_at: NOW - 3 * HOUR });
    const fixer = run("17", { role: "ci-fixer", status: "working", pr: 50 });
    const other = run("18", { status: "done", outcome: "ready", pr: 51, ended_at: NOW - 2 * HOUR });
    const v = pipelineView(input({ live: [fixer], handed: [handed, other] }));
    expect(stage(v, "reviewing").items.map((x) => [x.issue, x.pr])).toEqual([["17", 50]]);
    expect(stage(v, "ready").items.map((x) => [x.issue, x.pr])).toEqual([["18", 51]]);
  });

  it("puts the merge line in ready to merge, in its order, and says how many are in line", () => {
    const first = run("17", { role: "reviewer", status: "checking", pr: 50 });
    const second = run("18", { role: "reviewer", status: "checking", pr: 51 });
    const handed = run("19", { status: "done", outcome: "ready", pr: 52, ended_at: NOW - HOUR });
    const line = [
      { place: 1, issue: "17", title: "", url: "", run: first.id, role: "reviewer", pr: 50, state: "checks" as const, text: "waiting for checks" },
      { place: 2, issue: "18", title: "", url: "", run: second.id, role: "reviewer", pr: 51, state: "next" as const, text: "next" },
    ];
    const v = pipelineView(input({ live: [second, first], handed: [handed], line, configIn: { merge: { auto: true } } }));
    expect(stage(v, "reviewing").items).toEqual([]);
    expect(stage(v, "ready").items.map((x) => [x.pr, x.line ?? null])).toEqual([
      [50, "waiting for checks"],
      [51, "next"],
      [52, null],
    ]);
    expect(stage(v, "ready")).toMatchObject({ count: 3, state: "moving", detail: "2 in line · 1 kept for you" });
    expect(stage(pipelineView(input({ live: [first], line: line.slice(0, 1) })), "ready").detail).toBe("1 in line");
  });

  it("counts merges in the last 24 hours and 7 days, newest first", () => {
    const merged = [
      run("19", { status: "done", outcome: "ready", pr: 60, merged_at: NOW - 2 * HOUR }),
      run("20", { status: "done", outcome: "ready", pr: 61, merged_at: NOW - 3 * 24 * HOUR }),
      run("21", { status: "done", outcome: "ready", pr: 62, merged_at: NOW - 8 * 24 * HOUR }),
    ];
    const v = pipelineView(input({ merged }));
    expect(ids(v, "merged")).toEqual(["19", "20"]);
    expect(v.merged).toEqual({ day: 1, week: 2, auto: 0 });
    expect(stage(v, "merged")).toMatchObject({ state: "moving", count: 2, window: "this week", detail: "1 today" });
    const own = pipelineView(input({ merged, autoMerged: [61] }));
    expect(own.merged).toEqual({ day: 1, week: 2, auto: 1 });
    expect(stage(own, "merged")).toMatchObject({ detail: "1 today · 1 on their own this week", figures: { day: 1, auto: 1 } });
  });

  it("says a week longer than the project's life as the time since it started", () => {
    const merged = [run("19", { status: "done", outcome: "ready", pr: 60, merged_at: NOW - 2 * HOUR }), run("20", { status: "done", outcome: "ready", pr: 61, merged_at: NOW - 2 * 24 * HOUR })];
    expect(stage(pipelineView(input({ merged, since: NOW - 3 * 24 * HOUR - HOUR })), "merged")).toMatchObject({ count: 2, window: "since the project started, 3 days", detail: "1 today" });
    expect(stage(pipelineView(input({ merged: merged.slice(0, 1), since: NOW - 5 * HOUR, autoMerged: [60] })), "merged")).toMatchObject({ count: 1, window: "since the project started, 5 hours", detail: "1 on their own" });
    expect(stage(pipelineView(input({ merged, since: NOW - 3 * 24 * HOUR - HOUR, autoMerged: [61] })), "merged").detail).toBe("1 today · 1 on their own since the start");
    expect(stage(pipelineView(input({ since: NOW - 3 * 24 * HOUR })), "merged")).toMatchObject({ window: "since the project started, 3 days", detail: "nothing merged" });
    expect(stage(pipelineView(input({ merged, since: NOW - 30 * 24 * HOUR })), "merged")).toMatchObject({ window: "this week", detail: "1 today" });
  });

  describe("while deploys are followed", () => {
    const merged = [
      run("30", { status: "done", outcome: "ready", pr: 70, merged_at: NOW - 1 * HOUR }),
      run("31", { status: "done", outcome: "ready", pr: 71, merged_at: NOW - 2 * HOUR }),
      run("32", { status: "done", outcome: "ready", pr: 72, merged_at: NOW - 3 * HOUR }),
      run("33", { status: "done", outcome: "ready", pr: 73, merged_at: NOW - 30 * HOUR }),
      run("34", { status: "done", outcome: "ready", pr: 74, merged_at: NOW - 50 * HOUR }),
    ];
    const shipped = new Map<number, { state: "live" | "deploying" | "failed" | "waiting"; liveAt: number | null }>([
      [70, { state: "deploying", liveAt: null }],
      [71, { state: "waiting", liveAt: null }],
      [73, { state: "live", liveAt: NOW - 29 * HOUR }],
      [74, { state: "live", liveAt: NOW - 2 * HOUR }],
    ]);

    it("keeps a merge waiting or deploying in merged and moves a live one on to live, at the time it went live, keeping when it merged", () => {
      const v = pipelineView(input({ merged, shipped, autoMerged: [74] }));
      expect(v.stages.map((s) => s.key)).toEqual(["waiting", "planning", "building", "reviewing", "ready", "merged", "live"]);
      // 72 has no row yet: it waits for a deploy like 71.
      expect(ids(v, "merged")).toEqual(["30", "31", "32"]);
      expect(stage(v, "merged")).toMatchObject({ count: 3, state: "moving", detail: "1 deploying · 2 waiting for a deploy" });
      expect(stage(v, "merged").items.map((x) => x.at)).toEqual([NOW - HOUR, NOW - 2 * HOUR, NOW - 3 * HOUR]);
      // Newest live first: 74 merged before 73 but went live after it.
      expect(stage(v, "live").items.map((x) => [x.issue, x.at, x.mergedAt])).toEqual([["34", NOW - 2 * HOUR, NOW - 50 * HOUR], ["33", NOW - 29 * HOUR, NOW - 30 * HOUR]]);
      expect(stage(v, "live")).toMatchObject({ count: 2, state: "moving" });
    });

    it("puts the week's window and figures on live, counted over its items, and says merged's own line", () => {
      const v = pipelineView(input({ merged, shipped, autoMerged: [74, 70] }));
      expect(stage(v, "merged")).not.toHaveProperty("window");
      expect(stage(v, "merged")).not.toHaveProperty("figures");
      expect(stage(v, "live")).toMatchObject({ window: "this week", figures: { day: 1, auto: 1 }, detail: "1 today · 1 on their own this week" });
      // The view's own counts are every merge's, live or not.
      expect(v.merged).toEqual({ day: 3, week: 5, auto: 2 });
      const empty = pipelineView(input({ shipped: new Map() }));
      expect(stage(empty, "merged")).toMatchObject({ state: "empty", detail: "nothing waiting to go live" });
      expect(stage(empty, "live")).toMatchObject({ state: "empty", detail: "nothing live this week", window: "this week" });
    });

    it("holds a merge whose deploy failed, so a merged stage of only failed deploys reads held", () => {
      const failed = new Map([...shipped, [70, { state: "failed" as const, liveAt: null }]]);
      const v = pipelineView(input({ merged, shipped: failed }));
      expect(stage(v, "merged")).toMatchObject({ count: 3, state: "moving", detail: "2 waiting for a deploy · 1 held: deploy failed" });
      expect(stage(v, "merged").items.find((x) => x.pr === 70)!.held).toBe("deploy failed");
      const only = pipelineView(input({ merged: merged.slice(0, 1), shipped: failed }));
      expect(stage(only, "merged")).toMatchObject({ count: 1, state: "held", detail: "deploy failed" });
    });

    it("is as before without shipped: no live stage, the figures on merged", () => {
      const v = pipelineView(input({ merged, autoMerged: [74] }));
      expect(v.stages.map((s) => s.key)).toEqual(["waiting", "planning", "building", "reviewing", "ready", "merged"]);
      expect(ids(v, "merged")).toEqual(["30", "31", "32", "33", "34"]);
      expect(stage(v, "merged")).toMatchObject({ count: 5, window: "this week", figures: { day: 3, auto: 1 }, detail: "3 today · 1 on their own this week" });
      expect(v.merged).toEqual({ day: 3, week: 5, auto: 1 });
    });
  });
});

describe("GET /api/p/:project/pipeline", () => {
  it("reads the plan, the runs, the cards and the pull requests of the project", async () => {
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({});
    const store = secretStore({}, mkdtempSync(join(tmpdir(), "shogun-pipeline-")));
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
      plan: { mode: "live", start: [], planning: [], waiting: [{ issue: issue("30"), reason: "waits for #29" }], free: 0, held: null, at: Date.now(), error: null },
    };
    const now = Date.now();
    db.insertRun(run("31", { started_at: now }));
    db.insertRun(run("32", { status: "done", outcome: "ready", pr: 70, started_at: now - HOUR, ended_at: now }));
    db.insertRun(run("33", { id: "merged-33", status: "done", outcome: "ready", pr: 71, started_at: now - HOUR, ended_at: now, merged_at: now }));
    db.insertRun(run("34", { project: "acme/gadgets", started_at: now }));
    db.addEvent("acme/widgets", "merged-33", "shogun", "pr.merged", "pull request #71 merged (squash): reviewed, nothing must change, green, no conflicts");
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
    const res = await app.request(`/api/p/${encodeURIComponent("acme/widgets")}/pipeline`, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
    expect(res.status).toBe(200);
    const v = (await res.json()) as PipelineView;
    expect(ids(v, "waiting")).toEqual(["30"]);
    expect(stage(v, "waiting")).toMatchObject({ state: "held", detail: "waits for #29" });
    expect(ids(v, "building")).toEqual(["31"]);
    expect(ids(v, "ready")).toEqual(["32"]);
    expect(ids(v, "merged")).toEqual(["33"]);
    expect(v.merged).toEqual({ day: 1, week: 1, auto: 1 });

    const history = await app.request(`/api/p/${encodeURIComponent("acme/widgets")}/history`, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
    expect(history.status).toBe(200);
    const { runs } = (await history.json()) as { runs: Array<Run & { touches: number }> };
    expect(runs.map((r) => r.issue).sort()).toEqual(["32", "33"]);
    expect(runs.every((r) => r.ended_at !== null && r.touches === 0)).toBe(true);
  });
});

describe("GET /api/p/:project/issues/:issue/card", () => {
  it("sends the description whole as markdown next to the short summary, cut only past 64 KB", async () => {
    const config = ConfigSchema.parse({});
    const store = secretStore({}, mkdtempSync(join(tmpdir(), "shogun-card-")));
    const long = `## What\n\n${"A sentence of the description, with `code` and a [link](https://example.com/a). ".repeat(40)}\n\n## Done when\n\n- it works`;
    const huge = `${"x".repeat(70 * 1024)}`;
    const bodies: Record<string, string> = { "40": long, "41": huge };
    const project: Served = {
      project: "acme/widgets",
      repo: "/tmp/acme-widgets",
      baseBranch: "main",
      config,
      tracker: { issue: async (id: string) => (bodies[id] === undefined ? null : { ...issue(id), title: `Issue ${id}`, body: bodies[id] }) } as unknown as Tracker,
      codeHost: {} as CodeHost,
      runs: { mergeLineView: () => [], parks: () => [] } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    const app = makeApi({
      token: "test-token",
      db: new Db(":memory:"),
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
    const card = async (id: string) => {
      const res = await app.request(`/api/p/${encodeURIComponent("acme/widgets")}/issues/${id}/card`, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
      expect(res.status).toBe(200);
      return (await res.json()) as { summary: string; body: string };
    };
    const whole = await card("40");
    expect(whole.body).toBe(long);
    expect(whole.body).toContain("[link](https://example.com/a)");
    expect(whole.summary.length).toBeLessThanOrEqual(360);
    expect(whole.body.length).toBeGreaterThan(1000);
    expect((await card("41")).body).toHaveLength(64 * 1024);
  });
});

describe("Development and History", () => {
  const ended = (issueId: string, over: Partial<Run>) => ({ ...run(issueId, { ended_at: NOW, ...over }), touches: 0 });

  it("puts a live run on Development and an ended one on History", () => {
    expect(runPage(run("1"))).toBe("development");
    for (const status of ["done", "failed", "stopped"] as const) expect(runPage(run("1", { status, ended_at: NOW }))).toBe("history");
  });

  it("groups runs by issue, each where it ended up, newest first, its runs under it oldest first", () => {
    const build = ended("40", { id: "b40", status: "done", role: "builder", outcome: "ready", pr: 9, started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR });
    const review = ended("40", { id: "v40", status: "done", role: "reviewer", outcome: "ok", pr: 9, started_at: NOW - 2 * HOUR, ended_at: NOW - HOUR, merged_at: NOW - HOUR / 2 });
    const failed = ended("41", { id: "f41", status: "failed", role: "builder", ended_at: NOW - HOUR });
    const blocked = ended("42", { id: "s42", status: "stopped", role: "builder", last_message: "BLOCKED: no key", ended_at: NOW - 4 * HOUR });
    const handed = ended("43", { id: "b43", status: "done", role: "builder", outcome: "ready", pr: 11, ended_at: NOW - 5 * HOUR });
    const fixing = ended("44", { id: "b44", status: "done", role: "builder", outcome: "ready", pr: 12, started_at: NOW - 7 * HOUR, ended_at: NOW - 6 * HOUR });
    const fixer = run("44", { id: "c44", role: "ci-fixer", pr: 12, started_at: NOW - 10 * 60_000 });
    const onlyLive = run("45", { id: "b45" });
    const all = [review, failed, blocked, handed, fixing, build];
    const live = [fixer, onlyLive];

    const issues = historyIssues(all, live, { role: null, state: null });
    expect(issues.map((i) => [i.issue, i.state])).toEqual([
      ["44", "at work"],
      ["40", "merged"],
      ["41", "failed"],
      ["42", "blocked"],
      ["43", "with you"],
    ]);
    const merged = issues.find((i) => i.issue === "40")!;
    expect(merged.runs.map((r) => r.role)).toEqual(["builder", "reviewer"]);
    expect([merged.pr, merged.at]).toEqual([9, NOW - HOUR / 2]);
    expect(issues.find((i) => i.issue === "44")!.runs.map((r) => r.id)).toEqual(["b44", "c44"]);

    expect(historyIssues(all, live, { role: null, state: "merged" }).map((i) => i.issue)).toEqual(["40"]);
    const reviews = historyIssues(all, live, { role: "reviewer", state: null });
    expect(reviews.map((i) => [i.issue, i.runs.map((r) => r.id)])).toEqual([["40", ["v40"]]]);
    expect(historyIssues(all, live, { role: "ci-fixer", state: "at work" }).map((i) => i.issue)).toEqual(["44"]);
    expect(historyRoles(all)).toEqual(["reviewer", "builder"]);
  });
});

describe("the board's addresses", () => {
  it("lands every old link on its new page", () => {
    expect(parseRoute("#/p/acme/widgets")).toEqual({ project: "acme/widgets", view: "timeline", id: null, moved: null, unknown: null });
    expect(parseRoute("#/p/acme/widgets/")).toEqual({ project: "acme/widgets", view: "timeline", id: null, moved: null, unknown: null });
    expect(parseRoute("#/")).toMatchObject({ project: null, view: null });
    // A project's old home is its timeline; the board's old home is Home, `#/`.
    expect(parseRoute("#/p/acme/widgets/home")).toEqual({ project: "acme/widgets", view: "timeline", id: null, moved: "#/p/acme/widgets/timeline", unknown: null });
    expect(parseRoute("#/home")).toEqual({ project: null, view: "overview", id: null, moved: "#/", unknown: null });
    expect(parseRoute("#/p/acme/widgets/issues")).toEqual({ project: "acme/widgets", view: "planning", id: null, moved: "#/p/acme/widgets/planning", unknown: null });
    expect(parseRoute("#/p/acme/widgets/runs")).toEqual({ project: "acme/widgets", view: "development", id: null, moved: "#/p/acme/widgets/development", unknown: null });
    expect(parseRoute("#/p/acme/widgets/runs/r42")).toEqual({ project: "acme/widgets", view: "development", id: "r42", moved: "#/p/acme/widgets/development/r42", unknown: null });
    expect(parseRoute("#/runs/r42")).toMatchObject({ project: null, view: "development", id: "r42", moved: "#/development/r42" });
    expect(parseRoute("#/issues")).toMatchObject({ view: "planning", moved: "#/planning" });
    expect(parseRoute("#/p/acme/widgets/roles")).toEqual({ project: "acme/widgets", view: "team", id: null, moved: "#/p/acme/widgets/team", unknown: null });
    expect(parseRoute("#/roles/reviewer")).toMatchObject({ view: "team", id: "reviewer", moved: "#/team/reviewer" });
  });

  it("reads every page of the new menu, and nothing for an unknown one", () => {
    for (const view of ["timeline", "planning", "development", "merge", "history", "activity", "team", "settings"]) expect(parseRoute(`#/p/acme/widgets/${view}`)).toEqual({ project: "acme/widgets", view, id: null, moved: null, unknown: null });
    // A project has no inbox of its own: its old address is the main Inbox filtered to it.
    expect(parseRoute("#/p/acme/widgets/inbox")).toEqual({ project: null, view: "inbox", id: null, moved: "#/inbox?project=acme/widgets", unknown: null, filter: "acme/widgets" });
    expect(parseRoute("#/inbox?project=acme/widgets")).toEqual({ project: null, view: "inbox", id: null, moved: null, unknown: null, filter: "acme/widgets" });
    expect(parseRoute("#/inbox")).toEqual({ project: null, view: "inbox", id: null, moved: null, unknown: null });
    // Next, Now and Done are every project's too: a project's old address is the view filtered to it.
    expect(parseRoute("#/p/acme/widgets/done")).toEqual({ project: null, view: "done", id: null, moved: "#/done?project=acme/widgets", unknown: null, filter: "acme/widgets" });
    expect(parseRoute("#/p/acme/widgets/next")).toEqual({ project: null, view: "next", id: null, moved: "#/next?project=acme/widgets", unknown: null, filter: "acme/widgets" });
    expect(parseRoute("#/now?project=acme/widgets")).toEqual({ project: null, view: "now", id: null, moved: null, unknown: null, filter: "acme/widgets" });
    expect(parseRoute("#/history/r7")).toEqual({ project: null, view: "history", id: "r7", moved: null, unknown: null });
    expect(parseRoute("#/p/acme/widgets/history?role=ci-fixer")).toEqual({ project: "acme/widgets", view: "history", id: null, moved: null, unknown: null, role: "ci-fixer" });
    expect(parseRoute("#/team?role=builder")).not.toHaveProperty("role");
    expect(parseRoute("#/nowhere")).toEqual({ project: null, view: null, id: null, moved: "#/", unknown: "nowhere" });
    expect(parseRoute("")).toEqual({ project: null, view: null, id: null, moved: null, unknown: null });
  });

  it("sends an unknown page of a project to its timeline and says so, never to another page in silence", () => {
    const route = parseRoute("#/p/acme/widgets/nowhere");
    expect(route).toEqual({ project: "acme/widgets", view: "timeline", id: null, moved: "#/p/acme/widgets/timeline", unknown: "nowhere" });
    expect(unknownNotice(route)).toBe("no page `nowhere`; here is the timeline");
    expect(unknownNotice(parseRoute("#/p/acme/widgets/timeline"))).toBeNull();
    expect(unknownNotice(parseRoute("#/nowhere"))).toBe("no page `nowhere`; here is Now");
  });

  it("names a project the board does not serve, so no other project is shown in its place", () => {
    const served = ["acme/gadgets", "acme/tools"];
    expect(missingProject(parseRoute("#/p/acme/widgets/timeline"), served)).toBe("acme/widgets");
    expect(missingProject(parseRoute("#/p/acme/widgets/nowhere"), served)).toBe("acme/widgets");
    expect(missingProject(parseRoute("#/p/acme/gadgets/timeline"), served)).toBeNull();
    expect(missingProject(parseRoute("#/timeline"), served)).toBeNull();
    // Before the list is read, nothing is missing yet.
    expect(missingProject(parseRoute("#/p/acme/widgets/timeline"), [])).toBeNull();
  });
});
