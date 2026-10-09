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

export type OutcomeChip = { label: "merged" | "ready" | "changes" | "failed" | "stopped" | "done"; color: string };

/** A finished run's outcome as a chip: merged green, a pull request handed over in the accent, changes asked in info, failed in danger, stopped dim. */
export function outcomeChip(run: Pick<Run, "status" | "outcome" | "pr" | "merged_at">): OutcomeChip {
  if (run.merged_at) return { label: "merged", color: "var(--color-stage-merged)" };
  if (run.status === "failed") return { label: "failed", color: "var(--color-danger)" };
  if (run.status === "stopped") return { label: "stopped", color: "var(--color-dim)" };
  if (run.outcome === "changes") return { label: "changes", color: "var(--color-info)" };
  if (run.pr || run.outcome === "ready" || run.outcome === "review") return { label: "ready", color: "var(--color-accent)" };
  return { label: "done", color: "var(--color-muted)" };
}
