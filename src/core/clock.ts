// Time on this machine: spans in words, and the sleeps a laptop takes. A loop that fires more than
// twice its interval late may mean the machine slept: the runs it left mid-turn look quiet on wake.
// Only the wall clock moves while the machine sleeps; the process's monotonic clock (mach time on
// macOS, CLOCK_MONOTONIC on Linux) stands still. A stall of the event loop moves both alike.

/** After a wake, live runs get this long to report again before any quiet card. */
export const WAKE_GRACE_MS = 180_000;

/** A sleep shorter than this is not called one. */
export const SLEEP_FLOOR_MS = 120_000;

/** A span in its largest unit: 12 s, 5 min, 2 h, 3 d. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

/**
 * Told by a loop each time it fires: when it fired far too late and the wall clock moved at least
 * `SLEEP_FLOOR_MS` more than the process's monotonic clock since it last fired, how long the machine
 * slept; else null. A gap that starts before `started` (the daemon's start) is a restart, not a sleep.
 */
export class SleepWatch {
  private lastMono: number;

  constructor(
    private intervalMs: number,
    private last: number,
    mono: number = performance.now(),
    private started: number = last,
  ) {
    this.lastMono = mono;
  }

  tick(now: number, mono: number = performance.now()): number | null {
    const gap = now - this.last;
    const slept = gap - (mono - this.lastMono);
    const from = this.last;
    this.last = now;
    this.lastMono = mono;
    if (from < this.started) return null;
    return gap > 2 * this.intervalMs && slept >= SLEEP_FLOOR_MS ? slept : null;
  }
}
