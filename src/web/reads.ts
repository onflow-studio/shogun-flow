/** The longest rest between two reads of a burst, and the waits after a read that came back short: 2 s, then 4, 8 … up to 30 s. */
export const REST_MAX = 5_000;
export const RETRY_FIRST = 2_000;
export const RETRY_MAX = 30_000;

/** How long the board rests before the read a burst queued: as long as the last read took, so a slow daemon spends at most half its time answering this board. */
export const restAfter = (took: number): number => Math.min(REST_MAX, Math.max(0, took));

export interface Reads {
  /** Read now, or once more after the read in flight: every call during a read shares the one read queued behind it. */
  load(): Promise<void>;
  /** Whether a read is out or queued. */
  busy(): boolean;
  stop(): void;
}

export interface ReadsOptions {
  now?(): number;
  /** Waits `ms`; the board's own timer unless a test brings one. */
  wait?(ms: number): Promise<void>;
}

/**
 * The board's reads, one at a time. A burst of changes while a read is out asks for exactly one more
 * after it (never one per change), and that one starts after a rest as long as the last read took
 * (`restAfter`). `read` answers whether everything arrived: when it did not (a slow answer, the
 * daemon gone), the reads try again on their own after 2 s, 4, 8 … up to 30 s, until one is whole.
 */
export function reads(read: () => Promise<boolean>, o: ReadsOptions = {}): Reads {
  const now = o.now ?? (() => performance.now());
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let fails = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const load = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    clearTimeout(retry);
    running = (async () => {
      for (;;) {
        again = false;
        const from = now();
        const whole = await read().catch(() => false);
        if (stopped) return;
        fails = whole ? 0 : fails + 1;
        if (!again) break;
        await wait(restAfter(now() - from));
        if (stopped) return;
      }
    })().finally(() => {
      running = null;
      if (!stopped && fails) retry = setTimeout(() => void load(), Math.min(RETRY_MAX, RETRY_FIRST * 2 ** (fails - 1)));
    });
    return running;
  };
  return {
    load,
    busy: () => running !== null,
    stop() {
      stopped = true;
      clearTimeout(retry);
    },
  };
}
