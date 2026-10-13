import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import { KEEP_METRICS_MS, POINTS, type Sample, sampleOf, thin, windowHours } from "../src/core/metrics.ts";
import { linePath } from "../src/web/Graphs.tsx";

const T0 = Date.UTC(2026, 9, 8, 12);
const MIN = 60_000;
const sample = (ts: number, over: Partial<Sample> = {}): Sample => ({ ts, agents: 1, merges: 0, opened: 0, answered: 0, load: 0.5, memory: 0.6, headroom: {}, ...over });

describe("the machine's samples", () => {
  it("are thinned to the window's points, keeping the newest reading of each step, oldest first; fewer come back whole", () => {
    const many = Array.from({ length: 1000 }, (_, i) => sample(T0 + i * MIN, { agents: i }));
    const out = thin(many, T0, T0 + 1000 * MIN, 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.length).toBeGreaterThan(90);
    expect(out.map((s) => s.ts)).toEqual([...out.map((s) => s.ts)].sort((a, b) => a - b));
    // The last sample of the window is the last point, and a step keeps its newest reading.
    expect(out.at(-1)!.agents).toBe(999);
    expect(out[0]!.agents).toBe(9);
    const few = thin(many.slice(0, 5), T0, T0 + 1000 * MIN, 100);
    expect(few).toHaveLength(5);
    // Outside the window: left out.
    expect(thin(many, T0 + 990 * MIN, T0 + 995 * MIN, 100).map((s) => s.agents)).toEqual([990, 991, 992, 993, 994, 995]);
    expect(POINTS).toBe(288);
  });

  it("takes a window of a day or a week, a day for anything else", () => {
    expect(windowHours("168")).toBe(168);
    expect(windowHours(24)).toBe(24);
    expect(windowHours("12")).toBe(24);
    expect(windowHours(undefined)).toBe(24);
  });

  it("are made from what the daemon knows, with the machine's reading when there is one and headroom kept between 0 and 1", () => {
    const s = sampleOf({ ts: T0, agents: 2, merges: 1, opened: 3, answered: 2, machine: { loadPerCore: 0.8, freeMemory: 0.4 }, headroom: { main: 1.4, spare: -1 } });
    expect(s).toEqual({ ts: T0, agents: 2, merges: 1, opened: 3, answered: 2, load: 0.8, memory: 0.4, headroom: { main: 1, spare: 0 } });
    expect(sampleOf({ ts: T0, agents: NaN, merges: 0, opened: 0, answered: 0, machine: null, headroom: {} })).toMatchObject({ agents: 0, load: 0, memory: 0 });
  });

  it("are kept in the database, counted off the events and cards, read back thinned, and swept past a week", () => {
    const db = new Db(":memory:");
    db.addEvent("acme/widgets", null, "shogun", "pr.merged", "pull request #41 merged", T0 - 30 * MIN);
    db.addEvent("acme/widgets", null, "shogun", "pr.merged", "pull request #40 merged", T0 - 3 * 3_600_000);
    const card = db.openCard({ project: "acme/widgets", run_id: null, issue: "7", kind: "stuck", question: "#7 waits" });
    db.closeCard(card.id, "answered", "queue it");
    const counts = db.countsSince(T0 - 3_600_000, Date.now() + 1);
    expect(counts).toEqual({ merges: 1, opened: 1, answered: 1 });
    for (let i = 0; i < 10; i++) db.sample(sample(T0 + i * MIN, { agents: i, headroom: { main: 0.5 } }));
    db.sample(sample(T0 + 9 * MIN, { agents: 90 }));
    const out = db.metrics(T0, T0 + 10 * MIN, 5);
    expect(out.length).toBeLessThanOrEqual(5);
    expect(out.at(-1)).toMatchObject({ agents: 90, headroom: {} });
    expect(db.metrics(T0, T0 + 10 * MIN)[0]).toMatchObject({ agents: 0, headroom: { main: 0.5 } });
    // The sweep: a week-old sample goes, a newer one stays.
    db.sample(sample(T0 - KEEP_METRICS_MS - MIN));
    expect(db.pruneMetrics(T0 + 10 * MIN - KEEP_METRICS_MS)).toBe(1);
    expect(db.metrics(0, T0 + 10 * MIN)).toHaveLength(10);
  });

  it("draw as a path across the window, a flat zero on the baseline", () => {
    const samples = [sample(T0, { agents: 0 }), sample(T0 + 30 * MIN, { agents: 2 }), sample(T0 + 60 * MIN, { agents: 1 })];
    const { d, max } = linePath(samples, (s) => s.agents, T0, T0 + 60 * MIN);
    expect(max).toBe(2);
    expect(d).toMatch(/^M2\.0 54\.0 L150\.0 2\.0 L298\.0 28\.0$/);
    expect(linePath([], (s) => s.agents, T0, T0 + 1).d).toBe("");
    expect(linePath([sample(T0, { agents: 0 })], (s) => s.agents, T0, T0 + 1).d).toBe("M2.0 54.0");
  });

  it("render on Status as four graphs with a figure each and a window toggle", async () => {
    const { Graphs } = await import("../src/web/Graphs.tsx");
    const page = renderToStaticMarkup(h(Graphs, {}));
    expect(page.match(/data-graph="/g)).toHaveLength(4);
    expect(page).toContain('aria-pressed="true"');
    expect(page).toContain("24 h");
    expect(page).toContain("7 d");
  });
});
