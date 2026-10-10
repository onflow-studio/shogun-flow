import { describe, expect, it } from "vitest";
import { SLEEP_FLOOR_MS, SleepWatch } from "../src/core/clock.ts";

const T0 = Date.UTC(2026, 9, 10, 9, 0, 0);

describe("SleepWatch", () => {
  it("counts a lid-close: the wall clock jumps while the monotonic clock stands still", () => {
    const watch = new SleepWatch(15_000, T0, 1_000);
    expect(watch.tick(T0 + 15_000, 16_000)).toBeNull();
    // Closed for 40 minutes: the loop fires once on wake.
    expect(watch.tick(T0 + 15_000 + 40 * 60_000, 16_000)).toBe(40 * 60_000);
    expect(watch.tick(T0 + 30_000 + 40 * 60_000, 31_000)).toBeNull();
  });

  it("does not count a stall of the event loop, however long", () => {
    const watch = new SleepWatch(15_000, T0, 1_000);
    // A synchronous probe holds the loop 12 minutes: both clocks move alike.
    expect(watch.tick(T0 + 12 * 60_000, 1_000 + 12 * 60_000)).toBeNull();
    // A 33 s stall too.
    expect(watch.tick(T0 + 12 * 60_000 + 33_000, 1_000 + 12 * 60_000 + 33_000)).toBeNull();
  });

  it("does not count a restart: a gap that starts before the daemon started", () => {
    // Made from a time before the start (the last run of the old daemon): the first gap is the restart.
    const started = T0 + 15 * 60_000;
    const watch = new SleepWatch(15_000, T0, 0, started);
    expect(watch.tick(started + 1_000, 1_000)).toBeNull();
    expect(watch.tick(started + 16_000, 16_000)).toBeNull();
  });

  it("does not count a short sleep below the floor", () => {
    const watch = new SleepWatch(15_000, T0, 0);
    expect(watch.tick(T0 + SLEEP_FLOOR_MS - 1_000, 0)).toBeNull();
    expect(watch.tick(T0 + 2 * SLEEP_FLOOR_MS, 0)).toBe(SLEEP_FLOOR_MS + 1_000);
  });
});
