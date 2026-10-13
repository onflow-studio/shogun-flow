// The machine's samples over time (pure): what one sample holds, how often one is taken, how long they
// are kept, and how a window of them is thinned for the board. The daemon takes one every `SAMPLE_MS`
// from what it already knows (the live runs, the day's events, the machine gauge, the accounts' headroom);
// Status draws the last day, or the last week, as four small lines.

/** How often the daemon samples. */
export const SAMPLE_MS = 30_000;
/** How long samples are kept: the sweep drops the older ones. */
export const KEEP_METRICS_MS = 7 * 86_400_000;
/** The windows the board asks for, in hours. */
export const WINDOWS = [24, 168] as const;
/** How many points a window is thinned to at most: enough for a 300px line, few enough for a 7-day read. */
export const POINTS = 288;

/** One sample: the counts as they stood at `ts`. */
export interface Sample {
  ts: number;
  /** Runs at work over every served project. */
  agents: number;
  /** Pull requests merged in the hour before `ts`. */
  merges: number;
  /** Cards opened in the hour before `ts`. */
  opened: number;
  /** Cards answered or dismissed in the hour before `ts`. */
  answered: number;
  /** The 1-minute load average per core. */
  load: number;
  /** Free memory as a share of the total, 0 to 1. */
  memory: number;
  /** Each account's headroom, 0 to 1, by name; empty without a pool. */
  headroom: Record<string, number>;
}

/** The window's hours, as the API takes it: one of `WINDOWS`, 24 for anything else. */
export function windowHours(raw: string | number | null | undefined): (typeof WINDOWS)[number] {
  const n = Number(raw);
  return (WINDOWS as readonly number[]).includes(n) ? (n as (typeof WINDOWS)[number]) : 24;
}

/**
 * The samples of a window thinned to `points` at most: the window is cut into equal steps and each
 * step keeps the last sample in it (the counts are "as they stood", so the newest reading in a step is
 * the one to show). Fewer samples than steps come back as they are. Oldest first.
 */
export function thin(samples: Sample[], since: number, until: number, points = POINTS): Sample[] {
  const sorted = [...samples].filter((s) => s.ts >= since && s.ts <= until).sort((a, b) => a.ts - b.ts);
  if (sorted.length <= points || until <= since) return sorted;
  const step = (until - since) / points;
  const out: Sample[] = [];
  let bucket = -1;
  for (const s of sorted) {
    const b = Math.min(points - 1, Math.floor((s.ts - since) / step));
    if (b === bucket) out[out.length - 1] = s;
    else {
      out.push(s);
      bucket = b;
    }
  }
  return out;
}

/** A sample as the daemon makes it from what it knows, at `ts`. */
export function sampleOf(at: {
  ts: number;
  agents: number;
  merges: number;
  opened: number;
  answered: number;
  machine: { loadPerCore: number; freeMemory: number } | null;
  headroom: Record<string, number>;
}): Sample {
  const num = (n: number) => (Number.isFinite(n) ? n : 0);
  return {
    ts: at.ts,
    agents: num(at.agents),
    merges: num(at.merges),
    opened: num(at.opened),
    answered: num(at.answered),
    load: num(at.machine?.loadPerCore ?? 0),
    memory: num(at.machine?.freeMemory ?? 0),
    headroom: Object.fromEntries(Object.entries(at.headroom).map(([k, v]) => [k, Math.min(1, Math.max(0, num(v)))])),
  };
}
