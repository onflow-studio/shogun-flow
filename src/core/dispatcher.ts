import type { Issue } from "./types.ts";

export type Mode = "dry" | "live";

/** What the machine is doing right now. Measured outside, so the plan stays pure. */
export interface Machine {
  /** The 1-minute load average divided by the number of cores. */
  loadPerCore: number;
  /** Free memory as a share of the total, 0 to 1. */
  freeMemory: number;
}

export interface MachineLimits {
  /** New starts are held above this load per core. */
  maxLoadPerCore: number;
  /** New starts are held below this share of free memory, 0 to 1. */
  minFreeMemory: number;
}

export const MACHINE_LIMITS: MachineLimits = { maxLoadPerCore: 2, minFreeMemory: 0.1 };

export interface DispatchInput {
  mode: Mode;
  /** How many agents may work at once. */
  cap: number;
  /** Issues marked ready, oldest first. */
  ready: Issue[];
  /** Issues marked to be planned, oldest first. One also marked ready is built, not planned. */
  toPlan?: Issue[];
  /** Issue numbers that already have a live run. */
  live: number[];
  /** Starts still preparing their workspace elsewhere: each holds a place. */
  starting?: number;
  /** Left out, nothing is held. */
  machine?: Machine;
  limits?: MachineLimits;
}

export interface DispatchPlan {
  mode: Mode;
  /** In live mode these are started; in a dry run they are what would be. */
  start: Issue[];
  /** The issues in `start` and `waiting` that a planner takes, not a builder. */
  planning: number[];
  waiting: Array<{ issue: Issue; reason: string }>;
  free: number;
  /** Why nothing new starts while the machine is busy, or null. */
  held: string | null;
}

const short = (n: number): string => String(Number(n.toFixed(2)));
const percent = (share: number): string => `${Math.round(share * 100)}%`;

/** Why new starts are held on this machine, or null when it has room. */
export function heldReason(machine: Machine, limits: MachineLimits = MACHINE_LIMITS): string | null {
  if (machine.loadPerCore > limits.maxLoadPerCore) return `held: load ${short(machine.loadPerCore)} per core (limit ${short(limits.maxLoadPerCore)})`;
  if (machine.freeMemory < limits.minFreeMemory) return `held: ${percent(machine.freeMemory)} memory free (limit ${percent(limits.minFreeMemory)})`;
  return null;
}

/** Decides which ready issues, and issues to plan, take the free places under the cap. Pure: it starts nothing. */
export function planDispatch(input: DispatchInput): DispatchPlan {
  const live = new Set(input.live);
  let free = Math.max(0, input.cap - live.size - (input.starting ?? 0));
  const held = input.machine ? heldReason(input.machine, input.limits) : null;
  const ready = new Set(input.ready.map((i) => i.number));
  const toPlan = (input.toPlan ?? []).filter((i) => !ready.has(i.number));
  const plan: DispatchPlan = { mode: input.mode, start: [], planning: toPlan.map((i) => i.number), waiting: [], free, held };
  for (const issue of [...input.ready, ...toPlan].sort((a, b) => a.number - b.number)) {
    if (live.has(issue.number)) plan.waiting.push({ issue, reason: "already has a run" });
    else if (held) plan.waiting.push({ issue, reason: held });
    else if (free === 0) plan.waiting.push({ issue, reason: `the cap of ${input.cap} is reached` });
    else {
      plan.start.push(issue);
      free--;
    }
  }
  return plan;
}
