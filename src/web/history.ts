// The History page's runs: finished, failed and stopped ones, newest first, filtered by role and outcome.
import type { FinishedRun, Run } from "../core/types.ts";

export const OUTCOMES = ["done", "failed", "stopped"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface HistoryFilter {
  role: string | null;
  outcome: Outcome | null;
}

/** The page a run lives on: Development while it is live, History once it ended. */
export function runPage(run: Pick<Run, "ended_at">): "development" | "history" {
  return run.ended_at === null ? "development" : "history";
}

export function historyRuns(runs: FinishedRun[], filter: HistoryFilter): FinishedRun[] {
  return runs
    .filter((r) => r.ended_at !== null && (!filter.role || r.role === filter.role) && (!filter.outcome || r.status === filter.outcome))
    .sort((a, b) => b.ended_at! - a.ended_at!);
}

/** The roles to filter by: those of the runs, in their order of first appearance. */
export function historyRoles(runs: FinishedRun[]): string[] {
  return [...new Set(runs.map((r) => r.role))];
}
