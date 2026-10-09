import { describe, expect, it } from "vitest";
import type { AuditIssue, IssueAudit } from "../src/web/api.ts";
import type { PipelineItem, PipelineView } from "../src/pipeline.ts";
import { planningView } from "../src/web/queue.ts";

const issue = (id: string, state: AuditIssue["state"], waits: string | null = null): AuditIssue => ({ id, title: `issue ${id}`, url: `https://example.com/acme/widgets/issues/${id}`, labels: [], state, waits, flags: [] });
const audit = (issues: AuditIssue[]): IssueAudit => ({ counts: { open: issues.length, ready: 0, plan: 0, working: 0, review: 0, skipped: 0, waiting: 0 }, findings: [], issues, skipLabels: [], canPlan: true });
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
