import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import { accountSeries, KEEP_METRICS_MS, POINTS, type Sample, sampleOf, slices, slicesOf, thin, windowHours } from "../src/core/metrics.ts";
import { barShare } from "../src/web/Graphs.tsx";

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
    expect(s).toEqual({ ts: T0, agents: 2, merges: 1, opened: 3, answered: 2, load: 0.8, cpu: null, memory: 0.4, headroom: { main: 1, spare: 0 }, projects: null });
    // The places each project holds are kept beside the machine's count, and read back as written.
    expect(sampleOf({ ts: T0, agents: 3, merges: 0, opened: 0, answered: 0, machine: null, headroom: {}, projects: { "acme/widgets": 2, "acme/gadgets": NaN } }).projects).toEqual({ "acme/widgets": 2, "acme/gadgets": 0 });
    expect(sampleOf({ ts: T0, agents: NaN, merges: 0, opened: 0, answered: 0, machine: null, headroom: {} })).toMatchObject({ agents: 0, load: 0, memory: 0 });
  });

  it("cut an account's readings into the graph's slices: each one's peak five-hour %, null with none, and what stands now", () => {
    const spans = [{ from: T0, to: T0 + 2 * 3_600_000 }, { from: T0 + 2 * 3_600_000, to: T0 + 4 * 3_600_000 }, { from: T0 + 4 * 3_600_000, to: T0 + 6 * 3_600_000 }];
    const samples = [
      { at: T0 + 10 * MIN, fiveHour: 0.2 },
      { at: T0 + 90 * MIN, fiveHour: 0.55 },
      { at: T0 + 100 * MIN, fiveHour: 0.4 },
      { at: T0 + 150 * MIN, fiveHour: null },
      { at: T0 + 5 * 60 * MIN, fiveHour: 1.4 },
    ];
    const s = accountSeries({ name: "main", agent: "claude" }, spans, samples);
    expect(s).toEqual({ name: "main", agent: "claude", points: [{ from: spans[0]!.from, to: spans[0]!.to, used5: 55 }, { from: spans[1]!.from, to: spans[1]!.to, used5: null }, { from: spans[2]!.from, to: spans[2]!.to, used5: 100 }], now: 100 });
    expect(accountSeries({ name: "spare", agent: "codex" }, spans, []).now).toBeNull();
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
    expect(db.metrics(T0, T0 + 10 * MIN)[0]).toMatchObject({ agents: 0, headroom: { main: 0.5 }, projects: null });
    db.sample({ ...sample(T0 + 9 * MIN, { agents: 3 }), projects: { "acme/widgets": 2 } });
    expect(db.metrics(T0, T0 + 10 * MIN).at(-1)).toMatchObject({ agents: 3, projects: { "acme/widgets": 2 } });
    // The sweep: a week-old sample goes, a newer one stays.
    db.sample(sample(T0 - KEEP_METRICS_MS - MIN));
    expect(db.pruneMetrics(T0 + 10 * MIN - KEEP_METRICS_MS)).toBe(1);
    expect(db.metrics(0, T0 + 10 * MIN)).toHaveLength(10);
  });

  it("cut a window into whole slices: twelve of two hours for a day, seven days for a week", () => {
    const at = new Date(2026, 9, 14, 9, 25).getTime();
    const day = slices(24, at);
    expect(day).toHaveLength(12);
    expect(new Date(day.at(-1)!.to).getHours()).toBe(10);
    expect(day.at(-1)!.to - day[0]!.from).toBe(24 * 3_600_000);
    const week = slices(168, at);
    expect(week).toHaveLength(7);
    expect(new Date(week.at(-1)!.to)).toEqual(new Date(2026, 9, 15));
  });

  it("count each slice exactly and read its samples: the peak of agents, the mean load, the least free memory", () => {
    const spans = [{ from: T0, to: T0 + 60 * MIN }, { from: T0 + 60 * MIN, to: T0 + 120 * MIN }];
    const samples = [sample(T0, { agents: 1, load: 0.2, memory: 0.6 }), sample(T0 + 30 * MIN, { agents: 3, load: 0.4, memory: 0.5 })];
    const got = slicesOf(spans, samples, (a) => ({ merges: a === T0 ? 2 : 0, opened: 1, answered: 0 }));
    expect(got[0]).toMatchObject({ agents: 3, merges: 2, opened: 1, memory: 0.5 });
    expect(got[0]!.load).toBeCloseTo(0.3);
    expect(got[1]).toMatchObject({ agents: null, load: null, memory: null, merges: 0 });
  });

  it("size a bar against the graph's top, a sliver at the least above zero", () => {
    expect(barShare(0, 5)).toBe(0);
    expect(barShare(null, 5)).toBe(0);
    expect(barShare(5, 5)).toBe(1);
    expect(barShare(1, 100)).toBe(0.06);
    expect(barShare(0.3, 0.3)).toBe(0.3);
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
