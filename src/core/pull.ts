// The backlog pull (pure): while the queue is short, the top of the owner's "next" list is pulled
// into it, one issue per dispatch pass. The daemon reads the lists and writes the tracker; this
// decides what, and what the board says the next pass will do.
import { issueRef } from "./outcome.ts";
import type { Issue } from "./types.ts";

export interface PullInput {
  /** The per-project switch: off, nothing is pulled. */
  on: boolean;
  /** How many issues the pull keeps queued ahead of the builders (`pullTarget`). */
  target: number;
  /** The issues queued now, to build or to plan, not counting those a run already took. */
  queued: number;
  /** The "next" list as the tracker gives it. */
  next: Issue[];
  /** The owner's rank: issue ids first to last; issues not in it follow in the tracker's order. */
  rank: string[];
  /** Whether the issue is written up already (the planner's plan, or a done-when): it goes straight to the ready queue. */
  planned: (issue: Issue) => boolean;
  /** Whether the tracker's issues can be planned at all; without it everything goes to ready. */
  canPlan: boolean;
  /** Issues not to be pulled now: queued already, with a run, or held by a skip label. */
  exclude?: Iterable<string>;
}

export interface Pull {
  issue: Issue;
  as: "ready" | "plan";
  /** Why, for the event: `the queue holds 1 of 6`. */
  why: string;
}

/** The pull's target: the setting, or twice the project's cap. */
export function pullTarget(setting: number | null | undefined, cap: number): number {
  return setting ?? Math.max(1, cap * 2);
}

/** The next list in the owner's order: ranked ids first, in their rank, then the rest as the tracker orders them. */
export function rankNext<T extends Pick<Issue, "id">>(next: T[], rank: string[]): T[] {
  const at = new Map(rank.map((id, i) => [id, i]));
  const ranked = next.filter((i) => at.has(i.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!);
  return [...ranked, ...next.filter((i) => !at.has(i.id))];
}

/** The rank with an issue moved to an index, over the ids the list holds now: ids the list no longer has are dropped, ids it has and the rank does not are appended in the list's order. */
export function rerank(rank: string[], ids: string[], issue: string, index: number): string[] {
  const known = new Set(ids);
  const order = [...rank.filter((id) => known.has(id)), ...ids.filter((id) => !rank.includes(id))];
  const from = order.indexOf(issue);
  if (from < 0) return order;
  order.splice(from, 1);
  order.splice(Math.max(0, Math.min(order.length, index)), 0, issue);
  return order;
}

/** What this pass pulls: the top of the ranked next list not excluded, while the queue is under the target; null otherwise. */
export function pullDecision(i: PullInput): Pull | null {
  if (!i.on || i.queued >= i.target) return null;
  const out = new Set(i.exclude ?? []);
  const top = rankNext(i.next, i.rank).find((issue) => !out.has(issue.id));
  if (!top) return null;
  const as = !i.canPlan || i.planned(top) ? "ready" : "plan";
  return { issue: top, as, why: `the queue holds ${i.queued} of ${i.target}` };
}

/** What the board says of the next pass: `the next pass pulls #12 to plan: the queue holds 1 of 6`, or why nothing. */
export function pullLine(i: PullInput): string {
  if (!i.on) return "pull is off";
  const d = pullDecision(i);
  if (d) return `the next pass pulls ${issueRef(d.issue.id)} to ${d.as === "ready" ? "build" : "plan"}: ${d.why}`;
  if (i.queued >= i.target) return `the queue holds ${i.queued} of ${i.target}: nothing to pull`;
  return "nothing on the next list";
}
