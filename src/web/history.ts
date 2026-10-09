// The History page's runs: finished, failed and stopped ones, newest first, filtered by role and by how they ended.
import { classifyMessage, classifyPlan, type Ending, endingOf, ENDINGS } from "../core/outcome.ts";
import type { FinishedRun, Run } from "../core/types.ts";

/** The outcome filter's options: exactly the endings a row shows. */
export const OUTCOMES = ENDINGS;
export type Outcome = Ending;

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
    .filter((r) => r.ended_at !== null && (!filter.role || r.role === filter.role) && (!filter.outcome || endingOf(r) === filter.outcome))
    .sort((a, b) => b.ended_at! - a.ended_at!);
}

/** The roles to filter by: those of the runs, in their order of first appearance. */
export function historyRoles(runs: FinishedRun[]): string[] {
  return [...new Set(runs.map((r) => r.role))];
}

const HUE: Record<Ending, string> = {
  "handed over": "var(--color-accent)",
  merged: "var(--color-stage-merged)",
  "review ok": "var(--color-info)",
  "changes asked": "var(--color-stage-waiting)",
  blocked: "var(--color-warning)",
  failed: "var(--color-danger)",
  stopped: "var(--color-muted)",
  lost: "var(--color-muted)",
};

/** An ending's hue. */
export function endingHue(ending: Ending): string {
  return HUE[ending];
}

export type OutcomeChip = { label: Ending; color: string };

/** An ended run's outcome as a chip, in its hue: merged green, handed over in the accent, failed in danger, stopped dim. */
export function outcomeChip(run: Pick<Run, "status" | "outcome" | "merged_at" | "last_message">): OutcomeChip {
  const label = endingOf(run) ?? "stopped";
  return { label, color: endingHue(label) };
}

/** Why a run ended that way, when there is more to say than its chip: a failure's reason, what blocked it. */
export function outcomeWhy(run: Pick<Run, "status" | "outcome" | "merged_at" | "last_message">): string {
  const ending = endingOf(run);
  if (ending === "failed" || ending === "lost") return run.outcome ?? "";
  if (ending === "blocked") {
    const said = run.last_message ?? "";
    const m = classifyMessage(said);
    if (m.kind === "blocked") return m.reason;
    const p = classifyPlan(said);
    return p?.kind === "blocked" ? p.reason : "";
  }
  return "";
}
