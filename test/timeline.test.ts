import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import type { Card, Issue, Run } from "../src/core/types.ts";
import { pipelineView, type PipelineInput } from "../src/pipeline.ts";
import { LINE_STEPS, timelineLine, timelineView, type TimelineInput } from "../src/timeline.ts";
import { fixtureApi, PROJECTS, TOKEN } from "../scripts/board-fixture.ts";

const NOW = Date.UTC(2026, 9, 8, 12);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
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
  last_event_at: NOW - MIN,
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

function view(p: Partial<PipelineInput> = {}, t: Partial<TimelineInput> = {}) {
  const pin: PipelineInput = { config: ConfigSchema.parse({}), mode: "live", plan: null, live: [], cards: [], handed: [], merged: [], now: NOW, ...p };
  const ended = [...(p.handed ?? []), ...(p.merged ?? []), ...(t.ended ?? [])];
  return timelineView({ pipeline: pipelineView(pin), live: pin.live, ended, cards: pin.cards, redSince: new Map(), autoMerged: [], autoMerge: false, now: NOW, ...t });
}
const lines = (v: ReturnType<typeof view>) => v.days.flatMap((d) => d.items.map(timelineLine));

describe("the timeline", () => {
  it("is empty for a project with nothing in motion", () => {
    expect(view()).toEqual({ days: [], count: 0, moving: 0 });
  });

  it("follows a merge to its deploy: live as a step and the chip, deploying, or deploy failed", () => {
    const merged = (id: string, pr: number) => run(id, { status: "done", outcome: "ready", pr, started_at: NOW - 5 * HOUR, ended_at: NOW - 4 * HOUR, merged_at: NOW - HOUR });
    const shipped = new Map<number, { state: "live" | "deploying" | "failed" | "waiting"; liveAt: number | null }>([
      [50, { state: "live", liveAt: NOW - 48 * MIN }],
      [51, { state: "deploying", liveAt: null }],
      [52, { state: "failed", liveAt: null }],
    ]);
    const v = view({ merged: [merged("10", 50), merged("11", 51), merged("12", 52)] }, { shipped });
    const by = Object.fromEntries(v.days[0]!.items.map((x) => [x.issue, x]));
    expect(by["10"]!.line).toBe("… → built → PR #50 → merged → live");
    expect(by["10"]).toMatchObject({ live: true, merged: true, stage: "merged" });
    expect(by["10"]!.steps.at(-1)).toEqual({ text: "live", at: NOW - 48 * MIN, stage: "merged" });
    expect(by["11"]!.line).toBe("… → built → PR #51 → merged → deploying");
    expect(by["11"]).toMatchObject({ live: false });
    expect(by["12"]!.line).toBe("… → built → PR #52 → merged → deploy failed");
    expect(by["12"]!.steps.at(-1)).toMatchObject({ text: "deploy failed", stage: "stopped" });
    // Without a deploy workflow nothing is said past the merge.
    expect(view({ merged: [merged("10", 50)] }).days[0]!.items[0]).toMatchObject({ line: "building → built → PR #50 → merged", live: false });
  });

  it("reads one line per issue: the steps so far, joined by arrows, the last one what it does now", () => {
    const building = run("585", { started_at: NOW - 20 * MIN });
    const checking = run("586", { status: "checking", pr: 608, started_at: NOW - 50 * MIN });
    const handed = run("587", { status: "done", outcome: "ready", pr: 609, started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR });
    const reviewer = run("587", { role: "reviewer", pr: 609, started_at: NOW - 90 * MIN, last_event_at: NOW - 2 * MIN });
    const v = view({ live: [building, checking, reviewer], handed: [handed] });
    expect(lines(v)).toEqual(["#585  building", "#586  building → PR #608 → waiting on checks", "#587  building → built → PR #609 → in review"]);
    const third = v.days[0]!.items[2]!;
    expect(third).toMatchObject({ stage: "reviewing", now: "in review", pr: 609, merged: false, page: "/development" });
    expect(third.runs.map((r) => [r.role, r.ending])).toEqual([["builder", "handed over"], ["reviewer", null]]);
    expect(third.steps.map((s) => [s.text, s.stage, s.at])).toEqual([
      ["building", "building", NOW - 3 * HOUR],
      ["built", "reviewing", NOW - 2 * HOUR],
      ["PR #609", "reviewing", NOW - 2 * HOUR],
      ["in review", "reviewing", NOW - 90 * MIN],
    ]);
    expect(v.moving).toBe(3);
  });

  it("says the tier a run started on in its start step, so a retry one tier up reads as such", () => {
    const blocked = run("590", { status: "stopped", last_message: "BLOCKED: which port?", tier: "medium", started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR });
    const again = run("590", { tier: "high", started_at: NOW - 20 * MIN });
    const checking = run("591", { status: "checking", pr: 610, tier: "low", started_at: NOW - 50 * MIN });
    const v = view({ live: [again, checking] }, { ended: [blocked] });
    expect(lines(v)).toEqual(["#590  building (medium) → blocked: which port? → building (high)", "#591  building (low) → PR #610 → waiting on checks"]);
    expect(v.days[0]!.items[0]!.runs.map((r) => r.tier)).toEqual(["medium", "high"]);
  });

  it("says which account and agent each run is on, and a run moved to another account on its limit as a step", () => {
    const moved = run("592", { account: "main", tier: "high", started_at: NOW - HOUR });
    const own = run("593", { agent: "codex", started_at: NOW - 30 * MIN });
    const rehome = { id: 1, project: "acme/widgets", run_id: moved.id, ts: NOW - 20 * MIN, actor: "shogun", type: "run.rehome", summary: "claude on spare hit its limit (Claude's usage limit, resumes ~15:00): goes on as claude on account main (ok, score 58: 5h 38% now) over codex-one (codex) ok 61" };
    const v = view({ live: [moved, own] }, { rehomes: [rehome] });
    expect(lines(v)).toEqual(["#592  building (high) → moved to main", "#593  building"]);
    const items = v.days[0]!.items;
    expect(items[0]!.steps.find((s) => s.text === "moved to main")).toMatchObject({ at: NOW - 20 * MIN, stage: "building" });
    expect(items.map((x) => x.runs.map((r) => [r.agent, r.account]))).toEqual([[["claude", "main"]], [["codex", null]]]);
    // A move across agents names the one it went on as.
    const across = { ...rehome, summary: "claude on spare hit its limit (Claude's usage limit, resumes ~15:00): goes on as codex on account cx (codex) (ok, score 70: 5h 50%? now) over main (claude) held" };
    expect(lines(view({ live: [moved] }, { rehomes: [across] }))).toEqual(["#592  building (high) → moved to cx (codex)"]);
    // An event that does not read as a move adds no step.
    expect(lines(view({ live: [moved] }, { rehomes: [{ ...rehome, summary: "something else" }] }))).toEqual(["#592  building (high)"]);
  });

  it("says what a run waits for: a card for the owner, the merge, red checks, its place in the line", () => {
    const asking = run("1", { status: "waiting" });
    const handed = run("2", { status: "done", outcome: "ready", pr: 40, started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR });
    const red = run("3", { status: "done", outcome: "ready", pr: 41, started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR });
    const v = view({ live: [asking], handed: [handed, red], cards: [card(asking, "ask", "which table holds the widgets?\nmore")] }, { redSince: new Map([[41, NOW - 20 * MIN]]) });
    // Newest movement first: the red checks turned 20 minutes ago, the hand-over two hours ago.
    expect(lines(v)).toEqual(["#1  building → waiting on you: which table holds the widgets?", "#3  building → built → PR #41 → red checks", "#2  building → built → PR #40 → waits for you to merge"]);
    expect(v.days[0]!.items[0]!.cards).toEqual([{ id: expect.any(Number), kind: "ask", question: "which table holds the widgets?", ts: NOW - 5 * MIN }]);
    // With auto-merge on, a handed-over pull request is ready to merge, not the owner's.
    expect(lines(view({ config: ConfigSchema.parse({ merge: { auto: true } }), handed: [handed] }, { autoMerge: true }))).toEqual(["#2  building → built → PR #40 → ready to merge"]);
  });

  it("lists the issues queued and not started, with what holds them", () => {
    const plan = { start: [issue("7")], planning: [], waiting: [{ issue: issue("8"), reason: "the cap of 2 is reached" }, { issue: issue("9", { blockedBy: ["5"] }), reason: "waits for #5" }] };
    const v = view({ plan });
    expect(lines(v)).toEqual(["#7  queued → starts on the next pass", "#8  queued → the cap of 2 is reached", "#9  queued → stuck: waits for #5, which isn't queued"]);
    expect(v.days[0]!.items.map((x) => [x.stage, x.page, x.steps[0]!.at])).toEqual([["waiting", "/planning", null], ["waiting", "/planning", null], ["waiting", "/planning", null]]);
    // An issue the pull queued says so first, with when.
    const pulled = view({ plan }, { pulled: new Map([["8", NOW - 3 * MIN]]) });
    const eight = pulled.days[0]!.items.find((x) => x.issue === "8")!;
    expect(timelineLine(eight)).toBe("#8  pulled from next → queued → the cap of 2 is reached");
    expect(eight.steps[0]).toEqual({ text: "pulled from next", at: NOW - 3 * MIN, stage: "waiting" });
  });

  it("puts the merged ones at the bottom of their day, greyed, and keeps the merge as one step after the runs", () => {
    const builder = run("10", { status: "done", outcome: "ready", pr: 50, started_at: NOW - 5 * HOUR, ended_at: NOW - 4 * HOUR, merged_at: NOW - 10 * MIN });
    const reviewer = run("10", { role: "reviewer", status: "done", outcome: "ok", pr: 50, started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR, merged_at: NOW - 10 * MIN });
    const live = run("11", { started_at: NOW - 4 * HOUR, last_event_at: NOW - 3 * HOUR });
    const v = view({ live: [live], merged: [builder, reviewer] }, { autoMerged: [50] });
    expect(lines(v)).toEqual(["#11  building", "#10  … → PR #50 → in review → review ok → merged on its own"]);
    const merged = v.days[0]!.items[1]!;
    expect(merged).toMatchObject({ merged: true, auto: true, stage: "merged", page: "/done", at: NOW - 10 * MIN });
    expect(merged.steps.filter((s) => s.text.startsWith("merged"))).toHaveLength(1);
    expect(merged.steps.map((s) => s.text)).toHaveLength(LINE_STEPS + 2);
    expect(v.moving).toBe(1);
  });

  it("keeps a stopped issue a week, by its day, and drops older ones nothing holds", () => {
    const blocked = run("20", { status: "stopped", last_message: "BLOCKED: the schema is not decided", started_at: NOW - 2 * DAY, ended_at: NOW - 2 * DAY + HOUR });
    const old = run("21", { status: "failed", outcome: "the session is gone", started_at: NOW - 9 * DAY, ended_at: NOW - 8 * DAY });
    const v = view({}, { ended: [blocked, old] });
    expect(v.days.map((d) => [d.day, d.items.map(timelineLine)])).toEqual([["Tue 6 Oct", ["#20  building → blocked: the schema is not decided"]]]);
    expect(v.days[0]!.items[0]).toMatchObject({ stage: "stopped", page: "/history", merged: false });
    expect(v.moving).toBe(0);
  });

  it("orders the days newest first and the lines within a day by their last movement", () => {
    const today = run("30", { started_at: NOW - HOUR, last_event_at: NOW - 2 * MIN });
    const earlier = run("31", { started_at: NOW - 2 * HOUR, last_event_at: NOW - 30 * MIN });
    const yesterday = run("32", { status: "done", outcome: "ready", pr: 60, started_at: NOW - 30 * HOUR, ended_at: NOW - 26 * HOUR });
    const v = view({ live: [today, earlier], handed: [yesterday] });
    expect(v.days.map((d) => [d.day, d.items.map((x) => x.issue)])).toEqual([["today", ["30", "31"]], ["yesterday", ["32"]]]);
  });
});

describe("a parked issue", () => {
  it("stays on the timeline with what it waits for and since when, with or without runs", () => {
    const park = { issue: "590", probe: { kind: "url" as const, url: "https://x" }, since: NOW - 2 * HOUR, line: "waiting for https://x since Tuesday", what: "https://x" };
    const blocked = run("590", { status: "stopped", outcome: "stopped by owner", started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR });
    const v = view({}, { ended: [blocked], parks: [park] });
    expect(lines(v)).toEqual(["#590  building → stopped → waiting for https://x since Tuesday"]);
    expect(v.days[0]!.items[0]!.steps.at(-1)).toEqual({ text: "waiting for https://x since Tuesday", at: NOW - 2 * HOUR, stage: "stopped" });
    const alone = view({}, { parks: [{ ...park, issue: "591" }] });
    expect(lines(alone)).toEqual(["#591  waiting for https://x since Tuesday"]);
  });
});

describe("the fixture", () => {
  const headers = { host: "127.0.0.1:4700", "x-shogun-token": TOKEN };
  it("shows each of Home's three sentences across its projects: questions, moving, stalled", async () => {
    const app = fixtureApi();
    const o = (await (await app.request("/api/overview", { headers })).json()) as { sentence: { kind: string; text: string }; projects: Array<{ project: string; pulse: { doing: string; sentence: { kind: string; text: string } } }> };
    expect(o.sentence.kind).toBe("questions");
    // Five questions: three from agents, a permission and a merge; the product manager's two suggestions are What's next's, never counted.
    expect(o.sentence.text).toBe("5 questions for you");
    // The Inbox badge counts the owner's own task too: the open cards the inbox shows.
    const inbox = (await (await app.request("/api/inbox", { headers })).json()) as { cards: Array<{ kind: string }> };
    expect(inbox.cards).toHaveLength(6);
    expect(inbox.cards.filter((c) => c.kind === "task")).toHaveLength(1);
    expect(Object.fromEntries(o.projects.map((p) => [p.project, p.pulse.sentence.kind]))).toEqual({ "acme/widgets": "questions", "acme/gadgets": "moving", "acme/tools": "stalled" });
    expect(o.projects.map((p) => p.pulse.sentence.text)).toEqual(["5 questions for you", "Moving", "Stalled: no issues ready"]);
    // gadgets follows its deploys: #100 merged and is deploying; #101 went live within the half hour, but merged 40 minutes ago.
    expect(o.projects.map((p) => p.pulse.doing)).toEqual(["5 questions for you", "merged #100", "nothing queued"]);
  });

  it("answers a timeline for each project, the merged lines last in their day", async () => {
    const app = fixtureApi();
    for (const p of PROJECTS) {
      const r = await app.request(`/api/p/${encodeURIComponent(p)}/timeline`, { headers });
      expect(r.status).toBe(200);
      const t = (await r.json()) as { count: number; days: Array<{ items: Array<{ merged: boolean; line: string }> }> };
      for (const d of t.days) {
        const flags = d.items.map((x) => x.merged);
        expect(flags).toEqual([...flags].sort((a, b) => Number(a) - Number(b)));
      }
      // gadgets follows its deploys: the newest merge is still deploying, the ones before it are live. The merges are
      // hours old, so after midnight they fall on two days: read them across the days.
      if (p === "acme/gadgets") expect(t.days.flatMap((d) => d.items).filter((x) => x.merged).slice(0, 2).map((x) => x.line)).toEqual(["… → in review → review ok → merged → deploying", "… → built → PR #501 → merged → live"]);
    }
  });
});
