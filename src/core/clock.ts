// Time on this machine: spans in words, and the sleeps a laptop takes. A loop that fires more than
// twice its interval late means the machine slept: the runs it left mid-turn look quiet on wake.

/** After a wake, live runs get this long to report again before any quiet card. */
export const WAKE_GRACE_MS = 180_000;

/** A span in its largest unit: 12 s, 5 min, 2 h, 3 d. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

/** Told by a loop each time it fires: when it fired far too late, how long since it last fired (the sleep); else null. */
export class SleepWatch {
  constructor(
    private intervalMs: number,
    private last: number,
  ) {}

  tick(now: number): number | null {
    const gap = now - this.last;
    this.last = now;
    return gap > 2 * this.intervalMs ? gap : null;
  }
}
