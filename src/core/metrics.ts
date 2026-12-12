// The machine's samples over time (pure): what one sample holds, how often one is taken, how long they
// are kept, and how a window of them is thinned for the board. The daemon takes one every `SAMPLE_MS`
// from what it already knows (the live runs, the day's events, the machine gauge, the accounts' headroom);
// Status draws the last day, or the last week, as four small bar charts (`slicesOf`).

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
  /** The share of the CPU in use over the minute before `ts`, 0 to 1; null where it was not measured (a sample from before it was, or a platform without CPU times). */
  cpu?: number | null;
  /** Free memory as a share of the total, 0 to 1. */
  memory: number;
  /** Each account's headroom, 0 to 1, by name; empty without a pool. */
  headroom: Record<string, number>;
  /** The places each served project held under its own cap (`dispatch.maxAgents`), by project; null on a sample from before they were kept. */
  projects?: Record<string, number> | null;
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
  machine: { loadPerCore: number; cpuBusy?: number | null; freeMemory: number } | null;
  headroom: Record<string, number>;
  projects?: Record<string, number>;
}): Sample {
  const num = (n: number) => (Number.isFinite(n) ? n : 0);
  return {
    ts: at.ts,
    agents: num(at.agents),
    merges: num(at.merges),
    opened: num(at.opened),
    answered: num(at.answered),
    load: num(at.machine?.loadPerCore ?? 0),
    cpu: at.machine?.cpuBusy != null && Number.isFinite(at.machine.cpuBusy) ? at.machine.cpuBusy : null,
    memory: num(at.machine?.freeMemory ?? 0),
    headroom: Object.fromEntries(Object.entries(at.headroom).map(([k, v]) => [k, Math.min(1, Math.max(0, num(v)))])),
    projects: at.projects ? Object.fromEntries(Object.entries(at.projects).map(([k, v]) => [k, Math.max(0, num(v))])) : null,
  };
}

/** One bar of Status's graphs: a slice of the window, its exact counts and what the samples in it read (null with none). */
export interface Slice {
  from: number;
  to: number;
  /** The most runs at work at once. */
  agents: number | null;
  merges: number;
  opened: number;
  answered: number;
  /** The mean load per core. */
  load: number | null;
  /** The least free memory. */
  memory: number | null;
}

/**
 * A window cut into whole slices: 12 of two hours for a day, 7 of a day for a week, the last one ending on the next
 * whole hour (a day's slice at the next local midnight), so each bar is a span a person names.
 */
export function slices(hours: number, now: number): Array<{ from: number; to: number }> {
  const end = new Date(now);
  if (hours > 24) end.setHours(24, 0, 0, 0);
  else end.setHours(end.getHours() + (end.getHours() % 2 ? 1 : 2), 0, 0, 0);
  const n = hours > 24 ? 7 : 12;
  const step = (hours > 24 ? 24 : 2) * 3_600_000;
  return Array.from({ length: n }, (_, i) => ({ from: end.getTime() - (n - i) * step, to: end.getTime() - (n - i - 1) * step }));
}

/** One account's five-hour usage over the window, for Status's graph: each slice's peak % used (null for a slice without a reading). */
export interface AccountSeries {
  name: string;
  /** The agent's kind: `claude`, `codex`. */
  agent: string;
  points: Array<{ from: number; to: number; used5: number | null }>;
  /** The % used at the last reading in the window; null without one. */
  now: number | null;
}

/**
 * An account's readings of its windows (`account_usage`, shares 0 to 1) cut into the graph's slices: each slice's
 * peak five-hour %, so a bar says how close the account came to its limit in that stretch, and the last reading
 * as what stands now. A slice no reading fell in is null, never zero.
 */
export function accountSeries(account: { name: string; agent: string }, spans: Array<{ from: number; to: number }>, samples: Array<{ at: number; fiveHour: number | null }>): AccountSeries {
  const pct = (share: number) => Math.round(Math.max(0, Math.min(1, share)) * 100);
  const points = spans.map(({ from, to }) => {
    const inside = samples.filter((s) => s.at >= from && s.at < to && s.fiveHour != null).map((s) => pct(s.fiveHour!));
    return { from, to, used5: inside.length ? Math.max(...inside) : null };
  });
  const last = [...samples].filter((s) => s.fiveHour != null).sort((a, b) => a.at - b.at).at(-1);
  return { name: account.name, agent: account.agent, points, now: last ? pct(last.fiveHour!) : null };
}

/** Each slice with its counts (exact, from `count`) and its samples read: the peak of agents, the mean load, the least free memory. */
export function slicesOf(spans: Array<{ from: number; to: number }>, samples: Sample[], count: (from: number, to: number) => { merges: number; opened: number; answered: number }): Slice[] {
  return spans.map(({ from, to }) => {
    const inside = samples.filter((s) => s.ts >= from && s.ts < to);
    const any = inside.length > 0;
    return {
      from,
      to,
      ...count(from, to - 1),
      agents: any ? Math.max(...inside.map((s) => s.agents)) : null,
      load: any ? inside.reduce((t, s) => t + s.load, 0) / inside.length : null,
      memory: any ? Math.min(...inside.map((s) => s.memory)) : null,
    };
  });
}
