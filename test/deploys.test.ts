import { describe, expect, it } from "vitest";
import { deployChanges, failedAfterDeploy, liveMedian, shippedView, shipWords, spanWords } from "../src/core/deploys.ts";
import type { DeployRun } from "../src/core/types.ts";

const T0 = Date.UTC(2026, 9, 8, 12);
const MIN = 60_000;
let n = 0;
const run = (startedAt: number, over: Partial<DeployRun> = {}): DeployRun => ({ id: ++n, name: "deploy", status: "completed", conclusion: "success", head: `sha${n}`, startedAt, finishedAt: startedAt + 10 * MIN, url: `https://example.com/runs/${n}`, ...over });

describe("where each merge's deploy stands", () => {
  it("is live on a red run whose deploy job passed, naming the jobs that failed after it, and says it live once", () => {
    const m = { pr: 41, mergedAt: T0 };
    const after = run(T0 + 5 * MIN, { conclusion: "failure", afterDeploy: ["smoke"] });
    expect(shippedView([m], [after])[0]).toMatchObject({ state: "live", liveAt: after.finishedAt, after: ["smoke"] });
    expect(shippedView([m], [{ ...after, afterDeploy: null }])[0]).toMatchObject({ state: "failed", after: null });
    expect(shippedView([m], [run(T0 + 5 * MIN)])[0]!.after).toBeNull();
    expect(deployChanges([after], [m], {}).changes.map((c) => [c.word, c.carries])).toEqual([["live", [41]]]);
  });

  it("is live on the first green run started after the merge, deploying while one runs, failed when the last one after it is red, waiting with none", () => {
    const a = { pr: 41, mergedAt: T0 };
    const b = { pr: 42, mergedAt: T0 + 30 * MIN };
    const c = { pr: 43, mergedAt: T0 + 60 * MIN };
    const d = { pr: 44, mergedAt: T0 + 90 * MIN };
    const green = run(T0 + 5 * MIN);
    const red = run(T0 + 40 * MIN, { conclusion: "failure" });
    const going = run(T0 + 70 * MIN, { status: "in_progress", conclusion: null, finishedAt: null });
    const v = shippedView([a, b, c, d], [going, red, green]);
    expect(v.map((s) => [s.pr, s.state, s.liveAt, s.run?.id ?? null])).toEqual([
      [41, "live", green.finishedAt, green.id],
      [42, "deploying", null, going.id],
      [43, "deploying", null, going.id],
      [44, "waiting", null, null],
    ]);
    // A later green run takes a failed merge live.
    const later = run(T0 + 100 * MIN);
    expect(shippedView([b], [red, later])[0]).toMatchObject({ state: "live", liveAt: later.finishedAt });
    expect(shippedView([b], [red])[0]).toMatchObject({ state: "failed", run: red });
    // A cancelled run after the merge carried nothing.
    expect(shippedView([b], [run(T0 + 40 * MIN, { conclusion: "cancelled" })])[0]).toMatchObject({ state: "waiting" });
  });

  it("tells each run once as it starts, goes live or fails, naming the merges it carries, and never twice", () => {
    const merges = [{ pr: 41, mergedAt: T0 }, { pr: 42, mergedAt: T0 + 30 * MIN }];
    const going = run(T0 + 5 * MIN, { status: "in_progress", conclusion: null, finishedAt: null });
    const first = deployChanges([going], merges, {});
    expect(first.changes.map((c) => [c.run.id, c.word, c.carries])).toEqual([[going.id, "started", [41]]]);
    expect(first.known).toEqual({ [going.id]: "started" });
    // The same again: nothing to tell.
    expect(deployChanges([going], merges, first.known).changes).toEqual([]);
    // It finishes green: told live, carrying #41 (merged before it started), not #42.
    const done = { ...going, status: "completed" as const, conclusion: "success" as const, finishedAt: T0 + 15 * MIN };
    const second = deployChanges([done], merges, first.known);
    expect(second.changes.map((c) => [c.word, c.carries])).toEqual([["live", [41]]]);
    // A later run carries #42 only: #41 went live before it.
    const next = run(T0 + 40 * MIN, { conclusion: "failure" });
    const third = deployChanges([done, next], merges, second.known);
    expect(third.changes.map((c) => [c.word, c.carries])).toEqual([["failed", [42]]]);
    expect(deployChanges([done, next], merges, third.known).changes).toEqual([]);
    // A queued run is not told yet.
    expect(deployChanges([run(T0, { status: "queued", conclusion: null, finishedAt: null })], merges, {}).changes).toEqual([]);
  });

  it("says the median from merge to live, and the words a row reads", () => {
    const live = (ms: number) => ({ pr: 1, mergedAt: T0, state: "live" as const, liveAt: T0 + ms, run: null });
    expect(liveMedian([])).toBeNull();
    expect(liveMedian([live(10 * MIN), live(20 * MIN), live(90 * MIN)])).toBe(20 * MIN);
    expect(liveMedian([live(10 * MIN), live(30 * MIN)])).toBe(20 * MIN);
    expect(liveMedian([{ pr: 1, mergedAt: T0, state: "failed", liveAt: null, run: null }])).toBeNull();
    expect(shipWords({ state: "live", liveAt: T0 + 12 * MIN, mergedAt: T0 })).toBe("live 12 min after merge");
    expect(shipWords({ state: "deploying", liveAt: null, mergedAt: T0 })).toBe("deploying");
    expect(shipWords({ state: "failed", liveAt: null, mergedAt: T0 })).toBe("deploy failed");
    expect(shipWords({ state: "waiting", liveAt: null, mergedAt: T0 })).toBe("waiting for a deploy");
    expect([spanWords(40_000), spanWords(12 * MIN), spanWords(125 * MIN), spanWords(120 * MIN)]).toEqual(["40 s", "12 min", "2 h 5 min", "2 h"]);
  });
});

describe("a red deploy whose deploy job passed", () => {
  const job = (name: string, conclusion: string | null) => ({ name, conclusion });

  it("names the jobs that failed after the deploy job passed", () => {
    expect(failedAfterDeploy([job("build", "success"), job("Deploy to production", "success"), job("smoke", "failure"), job("notify", "skipped")])).toEqual(["smoke"]);
    expect(failedAfterDeploy([job("release", "success"), job("e2e", "timed_out"), job("lighthouse", "failure")])).toEqual(["e2e", "lighthouse"]);
  });

  it("is null when the deploy job failed, none is named as one, or nothing failed", () => {
    expect(failedAfterDeploy([job("build", "success"), job("deploy", "failure"), job("smoke", "skipped")])).toBeNull();
    expect(failedAfterDeploy([job("deploy", "cancelled"), job("smoke", "failure")])).toBeNull();
    expect(failedAfterDeploy([job("build", "success"), job("smoke", "failure")])).toBeNull();
    expect(failedAfterDeploy([job("deploy", "success"), job("smoke", "success")])).toBeNull();
    expect(failedAfterDeploy([])).toBeNull();
  });
});
