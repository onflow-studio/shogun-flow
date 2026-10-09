import { useEffect, useRef } from "react";

/** The first wait after a read that failed, and the longest: each failure in a row doubles it. */
export const BACKOFF_FIRST = 2_000;
export const BACKOFF_MAX = 30_000;

export interface PollOptions<T> {
  /** How long after a good read the next one starts; null reads only when asked. */
  every(): number | null;
  /** Whether an answer has the shape this board knows; one that does not counts as a failure. */
  ok?(value: T): boolean;
  onValue(value: T): void;
  onError?(error: Error): void;
}

export interface Poller {
  /** Read now: right after the read in flight when one is out, never while backing off. */
  now(): void;
  stop(): void;
}

/**
 * Reads on a timer, one read at a time: the next is timed from the end of the last, never on top of
 * it. A read that fails, or answers in a shape `ok` refuses (a daemon that swapped to another build),
 * waits 2 s, then 4, 8 … up to 30 s before the next, and asking again meanwhile changes nothing.
 */
export function poll<T>(read: (signal: AbortSignal) => Promise<T>, o: PollOptions<T>): Poller {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | null = null;
  let out = false;
  let again = false;
  let fails = 0;
  let stopped = false;

  const run = async (): Promise<void> => {
    if (stopped) return;
    if (out) {
      again = true;
      return;
    }
    clearTimeout(timer);
    out = true;
    again = false;
    controller = new AbortController();
    let good = false;
    try {
      const value = await read(controller.signal);
      if (stopped) return;
      if (o.ok && !o.ok(value)) throw new Error("the daemon answered in a shape this board does not know: reload");
      fails = 0;
      good = true;
      o.onValue(value);
    } catch (e) {
      if (stopped) return;
      fails++;
      o.onError?.(e instanceof Error ? e : new Error(String(e)));
    } finally {
      out = false;
      controller = null;
    }
    if (stopped) return;
    if (good && again) return run();
    const wait = good ? o.every() : Math.min(BACKOFF_MAX, BACKOFF_FIRST * 2 ** (fails - 1));
    if (wait !== null) timer = setTimeout(() => void run(), wait);
  };

  return {
    now() {
      if (!stopped && fails === 0) void run();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
    },
  };
}

/**
 * `poll` for a component: a new poller when `key` changes (the first read at once), stopped when the
 * component goes; a read now when one of `triggers` changes. The options are read fresh at each use.
 */
export function usePoll<T>(key: string, read: (signal: AbortSignal) => Promise<T>, o: PollOptions<T>, triggers: unknown[]): void {
  const latest = useRef({ read, o });
  latest.current = { read, o };
  const poller = useRef<Poller | null>(null);
  useEffect(() => {
    const p = poll((signal) => latest.current.read(signal), {
      every: () => latest.current.o.every(),
      ok: (v) => latest.current.o.ok?.(v) ?? true,
      onValue: (v) => latest.current.o.onValue(v),
      onError: (e) => latest.current.o.onError?.(e),
    });
    poller.current = p;
    p.now();
    return () => {
      p.stop();
      poller.current = null;
    };
  }, [key]);
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current) poller.current?.now();
    seen.current = true;
  }, triggers);
}
