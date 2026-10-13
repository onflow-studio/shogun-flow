import { describe, expect, it } from "vitest";
import { agentOrb, floorView, HOUR_MS, PULSE_HOURS, pulseBins, pulseSince } from "../src/floor.ts";
import type { EventRow, Run } from "../src/core/types.ts";
import type { PipelineStage } from "../src/pipeline.ts";

const run = (over: Partial<Run>): Run =>
  ({
    id: "r1", project: "acme/widgets", issue: "12", title: "Tidy the list", url: "", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null, branch: "b", workdir: "/tmp", session: "s", session_id: null, resumes: 0, resumed_at: null,
    last_message: null, outcome: null, started_at: 1_000, ended_at: null, last_event_at: 2_000, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  }) as Run;

const ev = (id: number, type: string, summary: string): Pick<EventRow, "id" | "ts" | "type" | "summary"> => ({ id, ts: id * 1000, type, summary });

const stage = (key: PipelineStage["key"], issues: string[], withRun = false): PipelineStage => ({ key, count: issues.length, detail: "", state: issues.length ? "moving" : "empty", items: issues.map((issue) => ({ issue, title: "", url: "", run: withRun ? `run-${issue}` : null, role: null, pr: null, held: null, at: null })) });

describe("the floor", () => {
  it("gives each live run an agent with its orb and its newest feed line, oldest run first", () => {
    const events = [ev(5, "tool", "Bash: pnpm test"), ev(4, "tool", "Edit: src/a.ts"), ev(3, "note", "Looking at the list now."), ev(2, "tool", "Read: src/a.ts")];
    const view = floorView({ live: [{ run: run({ id: "b", started_at: 2_000, role: "reviewer" }), events: [ev(9, "turn.end", "REVIEW OK")] }, { run: run({ id: "a", started_at: 1_000 }), events }], stages: [], hours: [], needs: 0 });
    expect(view.agents.map((a) => a.runId)).toEqual(["a", "b"]);
    expect(view.agents[0]).toMatchObject({ role: "builder", issue: "12", orb: "working", waits: false, last: { kind: "tools", text: "edited 1 file, ran the tests", ts: 5000 } });
    expect(view.agents[1]).toMatchObject({ orb: "searching", last: { kind: "passed" } });
  });

  it("marks a run held on a card as waiting, with no orb, and one before its first line with none", () => {
    const view = floorView({ live: [{ run: run({ status: "waiting" }), events: [ev(1, "card", "ask: Which table?")] }, { run: run({ id: "n", status: "starting" }), events: [] }], stages: [], hours: [], needs: 1 });
    expect(view.agents[0]).toMatchObject({ orb: null, waits: true, last: { kind: "asked", text: "Which table?" } });
    expect(view.agents[1]).toMatchObject({ orb: "connecting", last: null });
    expect(view.quiet).toBe(false);
  });

  it("thinks the way its role does: breathing on checks, connecting at start, nothing when idle", () => {
    expect(agentOrb({ status: "checking", role: "builder" })).toBe("breathing");
    expect(agentOrb({ status: "starting", role: "planner" })).toBe("connecting");
    expect(agentOrb({ status: "working", role: "planner" })).toBe("composing");
    expect(agentOrb({ status: "working", role: "ci-fixer" })).toBe("solving");
    expect(agentOrb({ status: "idle", role: "builder" })).toBeNull();
  });

  it("puts each stage's issues on the strip in the pipeline's order", () => {
    const view = floorView({ live: [], stages: [stage("waiting", ["3", "4"]), stage("building", ["1"], true), stage("merged", [])], hours: [], needs: 0 });
    expect(view.stages).toEqual([
      { key: "waiting", issues: ["3", "4"] },
      { key: "building", issues: ["1"] },
      { key: "merged", issues: [] },
    ]);
  });

  it("is quiet with no agent, nothing being built, reviewed or planned, and no question; not otherwise", () => {
    const quiet = floorView({ live: [], stages: [stage("waiting", ["3"]), stage("merged", ["1"])], hours: [], needs: 0 });
    expect(quiet.quiet).toBe(true);
    expect(floorView({ live: [], stages: [stage("building", ["1"], true)], hours: [], needs: 0 }).quiet).toBe(false);
    expect(floorView({ live: [], stages: [], hours: [], needs: 2 }).quiet).toBe(false);
  });

  it("bins the pulse line over 24 hours from the start of the hour 23 hours ago, missing hours zero", () => {
    const now = Date.UTC(2026, 9, 13, 10, 40);
    expect(pulseSince(now)).toBe(Date.UTC(2026, 9, 12, 11, 0));
    expect((now - pulseSince(now)) / HOUR_MS).toBeGreaterThan(PULSE_HOURS - 1);
    const bins = pulseBins([{ hour: 0, count: 3 }, { hour: 23, count: 7 }, { hour: 24, count: 99 }, { hour: -1, count: 5 }]);
    expect(bins).toHaveLength(24);
    expect(bins[0]).toBe(3);
    expect(bins[23]).toBe(7);
    expect(bins.reduce((n, x) => n + x, 0)).toBe(10);
  });
});
