import { afterEach, describe, expect, it, vi } from "vitest";
import { reads, REST_MAX, restAfter, RETRY_MAX } from "../src/web/reads.ts";

afterEach(() => vi.useRealTimers());

describe("the board's reads", () => {
  it("rest as long as the last read took, five seconds at most", () => {
    expect(restAfter(60)).toBe(60);
    expect(restAfter(1200)).toBe(1200);
    expect(restAfter(20_000)).toBe(REST_MAX);
    expect(restAfter(-5)).toBe(0);
  });

  it("keep one read out and one queued however many changes come, the queued one after the rest", async () => {
    vi.useFakeTimers();
    const started: number[] = [];
    let out = 0;
    let most = 0;
    const board = reads(async () => {
      started.push(Date.now());
      most = Math.max(most, ++out);
      await new Promise((r) => setTimeout(r, 1200));
      out--;
      return true;
    }, { now: () => Date.now() });
    const t0 = Date.now();
    const first = board.load();
    for (let i = 0; i < 50; i++) expect(board.load()).toBe(first);
    expect(board.busy()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    for (let i = 0; i < 50; i++) void board.load();
    await vi.advanceTimersByTimeAsync(10_000);
    // The second read started once the first was back and the board had rested as long as it took.
    expect(started.map((t) => t - t0)).toEqual([0, 2400]);
    expect(most).toBe(1);
    expect(board.busy()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ask again on their own after a read that came back short, backing off, until one is whole", async () => {
    vi.useFakeTimers();
    const started: number[] = [];
    let whole = false;
    const board = reads(async () => {
      started.push(Date.now());
      if (started.length === 2) throw new Error("gone");
      return whole;
    }, { now: () => Date.now() });
    const t0 = Date.now();
    await board.load();
    await vi.advanceTimersByTimeAsync(2000 + 4000 + 8000);
    expect(started.map((t) => t - t0)).toEqual([0, 2000, 6000, 14_000]);
    whole = true;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(started.length).toBe(5);
    await vi.advanceTimersByTimeAsync(RETRY_MAX * 4);
    expect(started.length).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop for good", async () => {
    vi.useFakeTimers();
    let n = 0;
    const board = reads(async () => (n++, false));
    await board.load();
    board.stop();
    await vi.advanceTimersByTimeAsync(RETRY_MAX * 2);
    await board.load();
    expect(n).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
