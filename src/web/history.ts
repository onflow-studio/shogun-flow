// The History page: each issue where it ended up, newest first, its runs under it; filtered by the issue's state and by role.
import { classifyMessage, classifyPlan, type Ending, endingOf } from "../core/outcome.ts";
import type { FinishedRun, Run } from "../core/types.ts";

/** The page a run lives on: Development while it is live, History once it ended. */
export function runPage(run: Pick<Run, "ended_at">): "development" | "history" {
  return run.ended_at === null ? "development" : "history";
}

/** Where an issue ended up, from its runs: merged, with the owner (a pull request or a plan handed over), blocked, failed, stopped, or still at work. */
export const ISSUE_STATES = ["merged", "with you", "blocked", "failed", "stopped", "at work"] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export interface IssueFilter {
  role: string | null;
  state: IssueState | null;
}

/** A run on History: an ended one, or a live one of an issue that has ended runs. */
export type HistoryRun = FinishedRun | (Run & { touches?: number });

export interface IssueHistory {
  issue: string;
  title: string;
  state: IssueState;
  /** The pull request it ended on: the merged one, else the latest a run had. */
  pr: number | null;
  /** When it got there: merged, the last run's end, or the live run's start. */
  at: number;
  /** Its runs, oldest first. */
  runs: HistoryRun[];
}

const STATE_OF: Record<Ending, IssueState> = {
  merged: "merged",
  "handed over": "with you",
  "review ok": "with you",
  "changes asked": "with you",
  "to ci-fixer": "with you",
  blocked: "blocked",
  failed: "failed",
  lost: "failed",
  stopped: "stopped",
};

/** An issue's state from its runs: merged once any run merged, at work while one is live, else as its last run ended. */
export function issueState(runs: HistoryRun[]): IssueState {
  if (runs.some((r) => r.merged_at)) return "merged";
  if (runs.some((r) => r.ended_at === null)) return "at work";
  const last = runs.reduce((a, b) => (b.ended_at! > a.ended_at! ? b : a));
  return STATE_OF[endingOf(last) ?? "stopped"];
}

const HUE_OF_STATE: Record<IssueState, string> = {
  merged: "var(--color-stage-merged)",
  "with you": "var(--color-accent)",
  blocked: "var(--color-warning)",
  failed: "var(--color-danger)",
  stopped: "var(--color-muted)",
  "at work": "var(--color-info)",
};

/** An issue state's hue. */
export function stateHue(state: IssueState): string {
  return HUE_OF_STATE[state];
}

/**
 * History's issues: every issue with an ended run, its live runs too, newest first. A role filter keeps the
 * issues one of its runs worked on, and only those runs under them; the state filter, the issues in that state.
 */
export function historyIssues(ended: FinishedRun[], live: Run[], filter: IssueFilter): IssueHistory[] {
  const by = new Map<string, HistoryRun[]>();
  for (const r of ended) if (r.ended_at !== null) by.set(r.issue, [...(by.get(r.issue) ?? []), r]);
  for (const r of live) by.get(r.issue)?.push(r);
  const out: IssueHistory[] = [];
  for (const [issue, all] of by) {
    const runs = [...all].sort((a, b) => a.started_at - b.started_at);
    const state = issueState(runs);
    if (filter.state && state !== filter.state) continue;
    const shown = filter.role ? runs.filter((r) => r.role === filter.role) : runs;
    if (!shown.length) continue;
    const merged = runs.find((r) => r.merged_at);
    const pr = merged?.pr ?? [...runs].reverse().find((r) => r.pr)?.pr ?? null;
    const at = merged ? merged.merged_at! : state === "at work" ? Math.max(...runs.filter((r) => r.ended_at === null).map((r) => r.started_at)) : Math.max(...runs.map((r) => r.ended_at!));
    out.push({ issue, title: runs.at(-1)!.title, state, pr, at, runs: shown });
  }
  return out.sort((a, b) => b.at - a.at);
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
  "to ci-fixer": "var(--color-stage-waiting)",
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
  if (run.outcome === "no-pr") {
    const m = classifyMessage(run.last_message ?? "");
    return m.kind === "done" ? m.note : "";
  }
  return "";
}
