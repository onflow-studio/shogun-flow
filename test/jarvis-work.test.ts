import { describe, expect, it } from "vitest";
import type { ActivityRow } from "../src/activity.ts";
import type { AttentionView, StoppedItem } from "../src/attention.ts";
import type { ParkView } from "../src/core/park.ts";
import type { FinishedRun, Issue, Run } from "../src/core/types.ts";
import { TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { agentsNow, listParks, mostStuck, pastRuns, projectWeek, refsSaid, searchActivity, whyWaiting, type FeedEntry, type OverviewRow, type StateView } from "../src/jarvis-tools/work.ts";
import type { TimelineItem, TimelineView } from "../src/timeline.ts";

const NOW = new Date(2026, 9, 15, 18, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const W = `/api/p/${encodeURIComponent("acme/widgets")}`;
const G = `/api/p/${encodeURIComponent("acme/gadgets")}`;

function run(id: string, over: Partial<Run> = {}): Run {
  return {
    id, project: "acme/widgets", issue: "42", title: "Fix the widget", url: "https://example.com/acme/widgets/issues/42", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null,
    branch: "shogun/42", workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - 25 * MIN, ended_at: null,
    last_event_at: NOW, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  };
}
const issue = (id: string, title: string) => ({ id, title, url: "", labels: [], body: "" }) as unknown as Issue;

function fake(answers: Record<string, unknown>, projects = ["acme/widgets", "acme/gadgets"]): ToolCtx & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async call<T>(method: string, path: string): Promise<T> {
      asked.push(`${method} ${path}`);
      if (!(path in answers)) throw new Error(`no fixture for ${path}`);
      return answers[path] as T;
    },
    projects: () => projects,
    now: () => NOW,
  };
}

describe("Jarvis on the work", () => {
  it("registers seven read-only tools", () => {
    for (const name of ["why_waiting", "project_week", "agents_now", "search_activity", "past_runs", "list_parks", "most_stuck"]) {
      const t = TOOLS.find((x) => x.name === name);
      expect(t, name).toBeTruthy();
      expect(t!.acts).toBeFalsy();
    }
    expect(refsSaid("merged PR #41 for #42")).toBe("merged pull request 41 for issue 42");
  });

  it("says why work waits: agents against the cap, what starts, each waiting issue, the next look", async () => {
    const state: StateView = {
      project: "acme/widgets",
      mode: "live",
      started: true,
      settings: { maxAgents: 2 },
      plan: { mode: "live", start: [], planning: [], waiting: [{ issue: issue("43", "Polish the gear"), reason: "waits for #42" }, { issue: issue("44", "Ship it"), reason: "no free place" }], free: 0, held: null, at: NOW - 2 * MIN, error: null },
      runs: [run("r1"), run("r2", { issue: "45" })],
      heartbeat: { lookedAt: NOW - 2 * MIN, nextAt: NOW + 3 * MIN, limit: null },
    };
    const ctx = fake({ [`${W}/state`]: state });
    const said = await whyWaiting.run({ project: "widgets" }, ctx);
    expect(ctx.asked).toEqual([`GET ${W}/state`]);
    expect(said).toContain("2 agents at work out of 2.");
    expect(said).toContain("Waiting: issue 43, Polish the gear, waits for issue 42; issue 44, Ship it, no free place.");
    expect(said).toContain("No place is free.");
    expect(said).toContain("Last looked 2 minutes ago, next look in 3 minutes.");
  });

  it("says a dry run, the usage limit and a held machine", async () => {
    const state: StateView = {
      project: "acme/gadgets",
      mode: "dry",
      settings: { maxAgents: 3 },
      plan: { mode: "dry", start: [issue("7", "Tidy up")], planning: [], waiting: [], free: 3, held: "held: load 2.5 per core (limit 2)", at: NOW - MIN, error: null },
      runs: [],
      heartbeat: { lookedAt: NOW - MIN, nextAt: NOW + MIN, limit: "Claude's usage limit, resumes ~20:00" },
    };
    const said = await whyWaiting.run({ project: "gadgets" }, fake({ [`${G}/state`]: state }));
    expect(said).toContain("gadgets is in a dry run: it plans but starts nothing.");
    expect(said).toContain("Claude's usage limit, resumes about 20:00: nothing starts until then.");
    expect(said).toContain("New starts are held: load 2.5 per core (limit 2).");
    expect(said).toContain("Would start: issue 7, Tidy up.");
  });

  it("tells a project's week by day", async () => {
    const item = (over: Partial<TimelineItem>): TimelineItem => ({ issue: "42", title: "Fix the widget", url: "", pr: null, stage: "building", line: "", now: "building", steps: [], runs: [], cards: [], at: NOW, merged: false, auto: false, live: false, page: "", ...over }) as TimelineItem;
    const view: TimelineView = {
      count: 3,
      moving: 1,
      days: [
        { day: "today", ts: NOW, items: [item({ now: "PR #41 waiting on checks" }), item({ issue: "40", merged: true })] },
        { day: "yesterday", ts: NOW - 24 * HOUR, items: [item({ issue: "39", merged: true })] },
      ],
    };
    const said = await projectWeek.run({ project: "widgets" }, fake({ [`${W}/timeline`]: view }));
    expect(said).toBe("widgets: 3 issues this week, 1 still moving. Today: issue 42, Fix the widget: pull request 41 waiting on checks; merged: issue 40. Yesterday: merged: issue 39.");
    expect(await projectWeek.run({ project: "widgets" }, fake({ [`${W}/timeline`]: { count: 0, moving: 0, days: [] } }))).toBe("Nothing moved on widgets this week.");
  });

  it("says what the agents are doing, the live ones first", async () => {
    const entry = (id: string, project: string, over: Partial<Run>, text: string, ending: FeedEntry["ending"] = null): FeedEntry => {
      const r = run(id, { project, ...over });
      return { project, run: { id, issue: r.issue, title: r.title, role: r.role, status: r.status, pr: r.pr, started_at: r.started_at, ended_at: r.ended_at, agent: r.agent, account: r.account }, ending, items: [{ id: 1, ts: NOW, kind: "said", text }] };
    };
    const feed = [entry("e1", "acme/widgets", { ended_at: NOW - 30 * MIN, status: "done", issue: "40" }, "Opened PR #39", "handed over"), entry("l1", "acme/gadgets", { issue: "7", role: "reviewer" }, "Reading the diff")];
    const said = await agentsNow.run({}, fake({ "/api/feed": { feed } }));
    expect(said).toBe("1 agent at work. The reviewer on issue 7 on gadgets: Reading the diff. The builder on issue 40 on widgets, ended 30 minutes ago: handed over: Opened pull request 39.");
    expect(await agentsNow.run({ project: "widgets" }, fake({ "/api/feed": { feed: [] } }))).toBe("No agent has worked in the last day.");
  });

  it("searches the activity: who, what and when", async () => {
    const row = (over: Partial<ActivityRow>): ActivityRow => ({ id: 1, project: "acme/widgets", run_id: null, ts: NOW - 25 * HOUR + 10 * MIN, actor: "owner", type: "setting", summary: "auto-merge on", issue: null, title: null, role: null, ...over });
    const events = [row({}), row({ id: 2, actor: "agent", role: "builder", issue: "42", summary: "opened PR #41", ts: NOW - HOUR })];
    const ctx = fake({ [`/api/activity?q=auto-merge&kind=settings`]: { events, more: false }, [`${W}/activity`]: { events: [], more: false } });
    const said = await searchActivity.run({ words: "auto-merge", kind: "settings" }, ctx);
    expect(said).toContain("You: auto-merge on, yesterday at 17:10, on widgets.");
    expect(said).toContain("Builder: opened pull request 41, today at 17:00, on widgets.");
    expect(await searchActivity.run({ project: "widgets" }, ctx)).toBe("Nothing in the activity log matches.");
  });

  it("reads past runs, narrowed by words", async () => {
    const runs: FinishedRun[] = [
      { ...run("r1", { status: "done", merged_at: NOW - HOUR, ended_at: NOW - 2 * HOUR }), touches: 1 },
      { ...run("r2", { status: "failed", role: "ci-fixer", outcome: "tests still red on #42", ended_at: NOW - 3 * HOUR }), touches: 0 },
    ];
    const ctx = fake({ [`${W}/history?limit=20&q=${encodeURIComponent("#42")}`]: { runs, live: [], more: false, next: null } });
    const said = await pastRuns.run({ project: "widgets", words: "issue 42" }, ctx);
    expect(said).toBe("The last finished runs on widgets: the builder on issue 42, Fix the widget, merged, today at 16:00, 1 touch from you; the ci-fixer on issue 42, Fix the widget, tests still red on issue 42, today at 15:00.");
  });

  it("lists parked issues over every project", async () => {
    const park: ParkView = { issue: "12", probe: { kind: "date", at: NOW + 24 * HOUR } as unknown as ParkView["probe"], since: NOW - HOUR, line: "waiting until 2026-10-16 since today", what: "2026-10-16" };
    const ctx = fake({ [`${W}/parks`]: { parks: [park] }, [`${G}/parks`]: { parks: [] } });
    expect(await listParks.run({}, ctx)).toBe("1 issue is parked. On widgets: issue 12, waiting until 2026-10-16 since today.");
    expect(await listParks.run({ project: "gadgets" }, ctx)).toBe("No issue is parked on gadgets.");
  });

  it("finds the most stuck project and says why", async () => {
    const row = (project: string, state: OverviewRow["pulse"]["state"], line: string): OverviewRow => ({ project, mode: "live", started: true, runs: 0, pulse: { state, line, lastActivity: NOW - 5 * HOUR } });
    const stop: StoppedItem = { kind: "pr", issue: "42", title: "Fix the widget", reason: "PR #41 red for 3 hours", quiet: false, run: null, pr: 41, page: "", since: NOW - 3 * HOUR };
    const home = (stopped: StoppedItem[], needs = 0) => ({ headline: "", needs: Array.from({ length: needs }, () => ({})), stopped, held: [], recent: [], next: {} }) as unknown as AttentionView;
    const ctx = fake({
      "/api/overview": { projects: [row("acme/widgets", "working", "Building the gear."), row("acme/gadgets", "stopped", "Stopped on the widget.")] },
      [`${W}/home`]: home([]),
      [`${G}/home`]: home([stop], 1),
    });
    const said = await mostStuck.run({}, ctx);
    expect(said).toBe("Gadgets is the most stuck. Issue 42: pull request 41 red for 3 hours, for 3 hours. 1 thing waits on you there.");
    const calm = fake({ "/api/overview": { projects: [row("acme/widgets", "working", "Building the gear.")] }, [`${W}/home`]: home([]) });
    expect(await mostStuck.run({}, calm)).toBe("Nothing is stuck. Widgets is at work: Building the gear.");
  });
});
