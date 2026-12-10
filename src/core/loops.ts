// The daemon's loops kept honest, in pure form: each one says when it last ticked, when its pass
// last made progress (a step begun, a command or a request started or back) and when its work last
// finished. A pass that is slow but moving is left alone, however long it takes; one that has made
// no progress in three of its intervals is stuck (an await that never returns): the daemon cancels
// it and starts the loop again.

export interface LoopState {
  name: string;
  everyMs: number;
  /** When the timer last fired. */
  lastTick: number | null;
  /** When the work it started last finished. */
  lastDone: number | null;
  /** When the running pass last made progress; its tick, until it reports any. */
  lastProgress?: number | null;
  /** The step the running pass last said it was on (a project, a run). */
  doing?: string | null;
  /** Whether a tick's work is still running. */
  running: boolean;
  restarts: number;
  /** How long its work may go without progress before it counts as stuck; `STUCK_AFTER` intervals unless given. */
  stuckMs?: number;
}

/** A loop is stuck once its work has gone this many intervals without progress. */
export const STUCK_AFTER = 3;

export class LoopHealth {
  private loops = new Map<string, LoopState>();

  add(name: string, everyMs: number, stuckMs = STUCK_AFTER * everyMs): void {
    this.loops.set(name, { name, everyMs, lastTick: null, lastDone: null, lastProgress: null, doing: null, running: false, restarts: 0, stuckMs });
  }

  /** How many times the loop was started again: a pass from before a restart checks it, so its end never marks the new one done. */
  restartsOf(name: string): number {
    return this.loops.get(name)?.restarts ?? 0;
  }

  tick(name: string, now: number): void {
    const l = this.loops.get(name);
    if (!l) return;
    l.lastTick = now;
    l.lastProgress = now;
    l.doing = null;
    l.running = true;
  }

  /** The running pass made progress: it began `doing`, or something it waited for started or came back. */
  progress(name: string, now: number, doing?: string): void {
    const l = this.loops.get(name);
    if (!l?.running) return;
    l.lastProgress = now;
    if (doing !== undefined) l.doing = doing;
  }

  /** Whether a pass of the loop is still at work: the next tick waits for it instead of running beside it. */
  busy(name: string): boolean {
    return this.loops.get(name)?.running ?? false;
  }

  done(name: string, now: number): void {
    const l = this.loops.get(name);
    if (!l) return;
    l.lastDone = now;
    l.running = false;
  }

  /** The loops whose running pass has made no progress in their `stuckMs`, as they stood: a slow pass that keeps moving is not one. */
  stuck(now: number): LoopState[] {
    return [...this.loops.values()].filter((l) => l.running && l.lastTick !== null && now - (l.lastProgress ?? l.lastTick) >= (l.stuckMs ?? STUCK_AFTER * l.everyMs)).map((l) => ({ ...l }));
  }

  /** Marks a loop restarted: its work is no longer counted as running. */
  restarted(name: string, now: number): void {
    const l = this.loops.get(name);
    if (!l) return;
    l.running = false;
    l.lastDone = now;
    l.restarts++;
  }

  view(): LoopState[] {
    return [...this.loops.values()].map((l) => ({ ...l }));
  }
}

/**
 * What the watchdog says of a pass it gave up on, for the `loop.restarted` event and the log: how
 * long it stood still, the step it was on and what it was waiting for (`Pass.waiting`, the first three).
 */
export function stuckLine(l: LoopState, now: number, waiting: string[] = []): string {
  const quiet = Math.round((now - (l.lastProgress ?? l.lastTick ?? now)) / 1000);
  const total = Math.round((now - (l.lastTick ?? now)) / 1000);
  const where = [...(l.doing ? [`on ${l.doing}`] : []), ...(waiting.length ? [`waiting for ${waiting.slice(0, 3).join(", ")}${waiting.length > 3 ? ` and ${waiting.length - 3} more` : ""}`] : [])].join(", ");
  return `the ${l.name} loop made no progress in ${quiet} s${total > quiet ? `, ${total} s into its pass` : ""}${where ? `, ${where}` : ""}: the pass was cancelled and the loop started again`;
}

/** A loop's last tick in words, for `shogun-flow status` and the Machine page. */
export function loopLine(l: LoopState, now: number): string {
  const ago = (t: number) => {
    const s = Math.max(0, Math.round((now - t) / 1000));
    return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
  };
  const every = l.everyMs < 60_000 ? `${Math.round(l.everyMs / 1000)} s` : `${Math.round(l.everyMs / 60_000)} min`;
  const last = l.lastTick === null ? "not yet" : ago(l.lastTick);
  return `${l.name}: every ${every}, last ${last}${l.running && l.lastTick !== null && now - l.lastTick > l.everyMs ? ` (still working${l.doing ? ` on ${l.doing}` : ""})` : ""}${l.restarts ? `, restarted ${l.restarts}×` : ""}`;
}
