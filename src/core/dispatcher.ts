import type { Issue } from "./types.ts";

export type Mode = "dry" | "live";

export interface DispatchInput {
  mode: Mode;
  /** How many agents may work at once. */
  cap: number;
  /** Issues marked ready, oldest first. */
  ready: Issue[];
  /** Issue numbers that already have a live run. */
  live: number[];
}

export interface DispatchPlan {
  mode: Mode;
  /** In live mode these are started; in a dry run they are what would be. */
  start: Issue[];
  waiting: Array<{ issue: Issue; reason: string }>;
  free: number;
}

/** Decides which ready issues take the free places under the cap. Pure: it starts nothing. */
export function planDispatch(input: DispatchInput): DispatchPlan {
  const live = new Set(input.live);
  let free = Math.max(0, input.cap - live.size);
  const plan: DispatchPlan = { mode: input.mode, start: [], waiting: [], free };
  for (const issue of input.ready) {
    if (live.has(issue.number)) plan.waiting.push({ issue, reason: "already has a run" });
    else if (free === 0) plan.waiting.push({ issue, reason: `the cap of ${input.cap} is reached` });
    else {
      plan.start.push(issue);
      free--;
    }
  }
  return plan;
}
