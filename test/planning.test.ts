import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AuditIssue, IssueAudit } from "../src/web/api.ts";
import type { PipelineItem, PipelineView } from "../src/pipeline.ts";
import { issueCounts, NOT_QUEUED, QueueOne, skipReason } from "../src/web/Issues.tsx";
import { newIssue } from "../src/audit.ts";
import { menuPlace, stuckMore, WaitingActions } from "../src/web/Planning.tsx";
import { planningView } from "../src/web/queue.ts";

const issue = (id: string, state: AuditIssue["state"], waits: string | null = null): AuditIssue => ({ id, title: `issue ${id}`, url: `https://example.com/acme/widgets/issues/${id}`, labels: [], state, waits, flags: [] });
const audit = (issues: AuditIssue[]): IssueAudit => ({ counts: { open: issues.length, ready: 0, plan: 0, working: 0, review: 0, skipped: 0, waiting: 0 }, findings: [], issues, skipLabels: [], canPlan: true, newIssue: { url: "https://github.com/acme/widgets/issues/new", where: "github" } });
const item = (issue: string, over: Partial<PipelineItem> = {}): PipelineItem => ({ issue, title: `issue ${issue}`, url: "", run: null, role: null, pr: null, held: null, at: null, ...over });
const pipeline = (waiting: PipelineItem[], planning: PipelineItem[] | null): PipelineView => ({
  stages: [
    { key: "waiting", count: waiting.length, detail: "", state: "moving", items: waiting },
    ...(planning ? [{ key: "planning" as const, count: planning.length, detail: "", state: "moving" as const, items: planning }] : []),
  ],
  merged: { day: 0, week: 0, auto: 0 },
});

describe("planning page", () => {
  it("lists the queued issues from the audit, with why each waits from the pipeline", () => {
    const a = audit([issue("3", "ready"), issue("7", "ready", "waits for #3"), issue("8", "ready"), issue("9", "plan"), issue("10", "open"), issue("11", "ready")]);
    const p = pipeline([item("3", { held: "the cap is reached" }), item("7", { held: "waits for #3" })], [item("9")]);
    const v = planningView(a, p, ["11"]);
    expect(v.waiting.map((r) => [r.issue, r.why])).toEqual([
      ["3", "the cap is reached"],
      ["7", "waits for #3"],
      ["8", "queued: the next pass picks it up"],
    ]);
    expect(v.planning.map((r) => [r.issue, r.kind, r.why])).toEqual([["9", "queued", "next to plan"]]);
    expect(v.planOn).toBe(true);
  });

  it("says why a queued issue the pipeline does not list yet waits, as the dispatcher does", () => {
    const a = audit([issue("20", "ready"), issue("21", "ready"), issue("22", "ready"), issue("23", "ready", "waits for #20")]);
    const ref = (id: string) => ({ id, title: `issue ${id}`, body: "", url: "", labels: [] });
    const plan = { start: [ref("21")], waiting: [{ issue: ref("22"), reason: "labelled hold" }], free: 1, held: null };
    expect(planningView(a, pipeline([], null), [], { plan, cap: 3 }).waiting.map((r) => [r.issue, r.why])).toEqual([
      ["20", "the cap of 3 is reached"],
      ["21", "next to start"],
      ["22", "labelled hold"],
      ["23", "waits for #20"],
    ]);
    const capped = { ...plan, waiting: [{ issue: ref("22"), reason: "the machine's cap of 4 is reached" }] };
    expect(planningView(a, pipeline([], null), [], { plan: capped, cap: 3 }).waiting[0]!.why).toBe("the machine's cap of 4 is reached");
    expect(planningView(a, pipeline([], null), [], { plan: { ...plan, free: 2 }, cap: 3 }).waiting[0]!.why).toBe("queued: the next pass picks it up");
    expect(planningView(a, pipeline([], null), [], { plan: { ...plan, held: "held: load 3 per core (limit 2)" }, cap: 3 }).waiting[0]!.why).toBe("held: load 3 per core (limit 2)");
  });

  it("shows the planner's runs and the plans waiting for the owner, once per issue", () => {
    const a = audit([issue("9", "plan"), issue("12", "plan")]);
    const p = pipeline([], [item("12", { run: "r1", role: "planner" }), item("14", { run: "r2", role: "planner", held: "waits for you: build it?" })]);
    const v = planningView(a, p, []);
    expect(v.planning.map((r) => [r.issue, r.kind, r.run])).toEqual([
      ["9", "queued", null],
      ["12", "run", "r1"],
      ["14", "needs", "r2"],
    ]);
  });

  it("knows the planner is off when the pipeline has no planning stage", () => {
    expect(planningView(audit([]), pipeline([], null), []).planOn).toBe(false);
    expect(planningView(audit([]), null, []).planOn).toBe(true);
  });
});

describe("planning page holds", () => {
  it("marks a row held when something holds it beyond its turn, not when it only waits for a place", () => {
    const a = audit([issue("3", "ready"), issue("4", "ready"), issue("5", "ready")]);
    const p = pipeline([item("3", { held: "waits for #2" }), item("4", { held: "the cap of 2 is reached" }), item("5")], null);
    expect(planningView(a, p, []).waiting.map((r) => [r.issue, r.held])).toEqual([
      ["3", true],
      ["4", false],
      ["5", false],
    ]);
  });
});

describe("planning page counts and rows", () => {
  const issues = [issue("1", "open"), issue("2", "open", "waits for #1"), { ...issue("3", "skipped"), labels: ["Blocked"] }, { ...issue("4", "open"), flags: ["no-done-when" as const] }, issue("5", "ready"), issue("6", "working")];

  it("counts once, for the tabs, from the issues the panel lists", () => {
    const below = issueCounts(issues, true);
    expect(below.listed.map((i) => i.id)).toEqual(["1", "2", "3", "4"]);
    expect(below.filters).toEqual(["all", "open", "skipped", "waiting", "flagged"]);
    expect(below.counts).toMatchObject({ all: 4, open: 3, skipped: 1, waiting: 1, flagged: 1 });
    expect(issueCounts(issues, false).counts).toMatchObject({ all: 6, open: 3, queued: 1, skipped: 1 });
  });

  it("says why a skipped issue is kept out", () => {
    expect(skipReason(issues[2]!, ["blocked"])).toBe("labelled Blocked");
    expect(skipReason(issues[0]!, ["blocked"])).toBeNull();
  });

  it("gives a stuck row one fix, and names the issue of each action under more", () => {
    const stuck = { issue: "204", title: "issue 204", url: "", kind: "queued" as const, run: null, why: "stuck: waits for #331, which isn't queued", held: true, stuck: ["331"] };
    const html = renderToStaticMarkup(h(WaitingActions, { row: stuck, canPlan: true, busy: null, act: async () => {}, onDone: () => {} }));
    expect(html).toContain("queue #331");
    expect(html).toContain('aria-label="more for #204"');
    expect(html).not.toContain("plan first");
    expect(html).not.toContain("off the queue");
    const plain = renderToStaticMarkup(h(WaitingActions, { row: { ...stuck, stuck: undefined }, canPlan: true, busy: null, act: async () => {}, onDone: () => {} }));
    expect(plain).toContain("plan first");
    expect(stuckMore(stuck, true).map((m) => [m.text, m.as, m.ids])).toEqual([
      ["plan #331 first", "plan", ["331"]],
      ["plan #204 first", "plan", undefined],
      ["take #204 off the queue", "off", undefined],
    ]);
    expect(stuckMore(stuck, false).map((m) => m.text)).toEqual(["take #204 off the queue"]);
  });

  it("opens the more menu above its button when the room below is too short", () => {
    const view = { width: 1000, height: 800 };
    expect(menuPlace({ top: 100, bottom: 132, right: 900 }, view, 3)).toEqual({ right: 100, top: 136 });
    expect(menuPlace({ top: 760, bottom: 792, right: 900 }, view, 3)).toEqual({ right: 100, bottom: 44 });
  });
});

describe("the way to a first ready issue", () => {
  const to = { url: "https://github.com/acme/widgets/issues/new", where: "github" as const };

  it("links an empty state to the not-queued list, before and after the issues are read", () => {
    for (const a of [null, { issues: [issue("7", "open")], newIssue: to }]) {
      const html = renderToStaticMarkup(h(QueueOne, { audit: a }));
      expect(html).toContain(`href="#${NOT_QUEUED}"`);
      expect(html).toContain("or pick one here");
    }
  });

  it("with no open issue, links to the tracker's new-issue page and asks for a done when", () => {
    const html = renderToStaticMarkup(h(QueueOne, { audit: { issues: [], newIssue: to } }));
    expect(html).toContain('href="https://github.com/acme/widgets/issues/new"');
    expect(html).toContain("write one on github");
    expect(html).toContain("done when");
    expect(html).not.toContain(NOT_QUEUED);
  });

  it("names linear's new-issue page for a linear tracker", () => {
    expect(newIssue({ kind: "linear", team: "ENG" }, "acme/widgets")).toEqual({ url: "https://linear.new?team=ENG", where: "linear" });
    expect(newIssue({ kind: "github" }, "acme/widgets")).toEqual(to);
  });
});
