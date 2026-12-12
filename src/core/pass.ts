// One pass of a daemon loop, known to everything it calls without being handed down: its work says
// which step it is on (`passStep`), and each child process or request it waits for is counted and
// carries its signal (`passWait`). Both are the progress the watchdog reads (`LoopHealth.progress`).
// A pass the watchdog gives up on is cancelled: what it waits for is killed, and it stops at its
// next step or wait with `PassCancelled`, never acting on a command that was killed under it.
import { AsyncLocalStorage } from "node:async_hooks";

/** Thrown inside a pass the watchdog gave up on: its work ends there. */
export class PassCancelled extends Error {
  constructor(loop: string) {
    super(`the ${loop} pass was given up on`);
    this.name = "PassCancelled";
  }
}

export class Pass {
  private ctl = new AbortController();
  private over = false;
  private waits = new Map<number, { what: string; since: number }>();
  private n = 0;

  /** `beat`: called at each sign of progress, with the step when one began. */
  constructor(
    readonly loop: string,
    private beat: (step?: string) => void = () => {},
    private now: () => number = Date.now,
  ) {}

  /** Aborted when the pass is cancelled: for its child processes and requests. */
  get signal(): AbortSignal {
    return this.ctl.signal;
  }

  get cancelled(): boolean {
    return this.ctl.signal.aborted;
  }

  /** Ends the work of a cancelled pass here. */
  check(): void {
    if (this.cancelled) throw new PassCancelled(this.loop);
  }

  /** The pass moves on to `what` (a project, a run). */
  step(what: string): void {
    this.check();
    if (!this.over) this.beat(what);
  }

  /** The pass starts waiting for `what` (a command, a request); the function returned says it came back. */
  begin(what: string): () => void {
    this.check();
    const id = this.n++;
    this.waits.set(id, { what, since: this.now() });
    if (!this.over) this.beat();
    return () => {
      this.waits.delete(id);
      if (!this.over) this.beat();
    };
  }

  /** What the pass waits for at `now`, the longest wait first: "gh pr view 7 in widgets (62 s)". */
  waiting(now = this.now()): string[] {
    return [...this.waits.values()].sort((a, b) => a.since - b.since).map((w) => `${w.what} (${Math.round((now - w.since) / 1000)} s)`);
  }

  /** The pass finished: work it left behind is no longer its progress. */
  end(): void {
    this.over = true;
  }

  /** The watchdog gave up on it: its commands are killed, its requests dropped, and its work stops at its next step or wait. */
  cancel(): void {
    this.over = true;
    this.ctl.abort(new PassCancelled(this.loop));
  }
}

const passes = new AsyncLocalStorage<Pass>();

/** Runs `work` as the pass: whatever it calls, awaited or not, finds it. */
export function inPass<T>(pass: Pass, work: () => T): T {
  return passes.run(pass, work);
}

/** Runs `work` outside any pass: what a pass starts and does not wait for is not cancelled with it. */
export function apart<T>(work: () => T): T {
  return passes.exit(work);
}

/** The pass at work moves on to `what`; outside a pass, nothing. Throws `PassCancelled` in a cancelled one. */
export function passStep(what: string): void {
  passes.getStore()?.step(what);
}

/**
 * Waits for `work` (a child process, a request) as part of the pass at work: it is handed the
 * pass's signal, and its start and its end are progress. In a cancelled pass it throws
 * `PassCancelled` instead of starting, and instead of answering: what a killed command said is no answer.
 */
export async function passWait<T>(what: string, work: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  const pass = passes.getStore();
  if (!pass) return work();
  const end = pass.begin(what);
  try {
    const out = await work(pass.signal);
    pass.check();
    return out;
  } catch (e) {
    pass.check();
    throw e;
  } finally {
    end();
  }
}
