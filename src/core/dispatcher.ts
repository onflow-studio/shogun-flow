import { issueOrder, issueRef } from "./outcome.ts";
import { type Lane, type LaneHold, lanesOf, laneWait } from "./lanes.ts";
import type { Issue, Run } from "./types.ts";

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
  /** Issues that already have a live run. */
  live: string[];
  /** An issue carrying one of these labels (whatever its case) never starts: it waits, and says why. */
  skipLabels?: string[];
  /** Starts still preparing their workspace elsewhere: each holds a place. */
  starting?: number;
  /** The agent's usage limit its sessions are stopped on (`Claude's usage limit, resumes ~11:00`): nothing new starts only to stop at once. */
  limit?: string | null;
  /** Left out, nothing is held. */
  machine?: Machine;
  limits?: MachineLimits;
  /** By issue, the blockers the owner chose to skip the wait on (`RunManager.unblock`): they do not hold it. */
  unblock?: Record<string, string[]>;
  /** The project's serial lanes and who holds each now (`laneHeld`): an issue whose plan names a held lane waits. */
  lanes?: { lanes: Lane[]; held: LaneHold[] };
}

export interface DispatchPlan {
  mode: Mode;
  /** In live mode these are started; in a dry run they are what would be. */
  start: Issue[];
  /** The issues in `start` and `waiting` that a planner takes, not a builder. */
  planning: string[];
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

/** The issues that block `issue`, less those the owner skips the wait on. */
export function blockersOf(issue: Issue, skipped: string[] = []): string[] {
  return (issue.blockedBy ?? []).filter((id) => !skipped.includes(id));
}

/** Why a ready issue may not be built yet: an open issue blocks it (but one the owner skips the wait on), or it has open sub-issues. Null when nothing holds it. */
export function waitsFor(issue: Issue, skipped: string[] = []): string | null {
  const blockers = blockersOf(issue, skipped);
  if (blockers.length) return `waits for ${blockers.map(issueRef).join(", ")}`;
  if (issue.openChildren?.length) return `waits for its sub-issues (${issue.openChildren.map(issueRef).join(", ")})`;
  return null;
}

/** A stuck issue's card reaches the phone only once it is this old: a day of waiting is the owner's to know, an hour is not. */
export const STUCK_PHONE_MS = 86_400_000;

/** A ready issue held by blockers nobody queued: nothing moves it until the owner does. */
export interface Stuck {
  issue: Issue;
  /** The blockers that are on no queue and have no run. */
  blockers: string[];
}

/**
 * The plan's ready issues that wait for blockers nobody queued, oldest first. Pure. `onTheWay`
 * are the issues that will move on their own: queued to build or to plan, with a run, or with a
 * pull request waiting for the owner. A blocker among them is a wait worth keeping.
 */
export function stuckOn(plan: DispatchPlan, onTheWay: Set<string>, skipped: Record<string, string[]> = {}): Stuck[] {
  const out: Stuck[] = [];
  for (const { issue, reason } of plan.waiting) {
    if (plan.planning.includes(issue.id) || !reason.startsWith("waits for ") || reason.startsWith("waits for its sub-issues")) continue;
    const blockers = blockersOf(issue, skipped[issue.id]).filter((id) => !onTheWay.has(id));
    if (blockers.length) out.push({ issue, blockers });
  }
  return out;
}

/** A queued issue held by its own sub-issues, and those of them nobody queued. */
export interface Parts {
  parent: Issue;
  parts: string[];
}

/**
 * The plan's ready issues that wait for open sub-issues nobody queued, oldest first. Pure. The owner
 * queued the whole, so its parts are queued with it: the run manager does it (`queueParts`), no card.
 */
export function partsOn(plan: DispatchPlan, onTheWay: Set<string>): Parts[] {
  const out: Parts[] = [];
  for (const { issue, reason } of plan.waiting) {
    if (plan.planning.includes(issue.id) || !reason.startsWith("waits for its sub-issues")) continue;
    const parts = (issue.openChildren ?? []).filter((id) => !onTheWay.has(id));
    if (parts.length) out.push({ parent: issue, parts });
  }
  return out;
}

/** The first of `skip` the issue carries, whatever its case, as the issue spells it; null when it carries none. */
export function skipLabel(issue: Issue, skip: string[] = []): string | null {
  const wanted = new Set(skip.map((l) => l.toLowerCase()));
  return issue.labels.find((l) => wanted.has(l.toLowerCase())) ?? null;
}

/** Decides which ready issues, and issues to plan, take the free places under the cap. Pure: it starts nothing. */
export function planDispatch(input: DispatchInput): DispatchPlan {
  const live = new Set(input.live);
  let free = Math.max(0, input.cap - live.size - (input.starting ?? 0));
  const held = input.machine ? heldReason(input.machine, input.limits) : null;
  const ready = new Set(input.ready.map((i) => i.id));
  const toPlan = (input.toPlan ?? []).filter((i) => !ready.has(i.id));
  const plan: DispatchPlan = { mode: input.mode, start: [], planning: toPlan.map((i) => i.id), waiting: [], free, held };
  const planning = new Set(plan.planning);
  // The lanes held now, and those the issues started on this pass take: two issues in one lane start one at a time.
  const holds = [...(input.lanes?.held ?? [])];
  for (const issue of [...input.ready, ...toPlan].sort((a, b) => issueOrder(a.id, b.id))) {
    // Only building waits on other issues: a plan can be written in any order.
    const waits = planning.has(issue.id) ? null : waitsFor(issue, input.unblock?.[issue.id]);
    const lane = planning.has(issue.id) || !input.lanes ? null : laneWait(issue, input.lanes.lanes, holds);
    const skipped = skipLabel(issue, input.skipLabels);
    if (live.has(issue.id)) plan.waiting.push({ issue, reason: "already has a run" });
    else if (skipped) plan.waiting.push({ issue, reason: `labelled ${skipped}` });
    else if (waits) plan.waiting.push({ issue, reason: waits });
    else if (lane) plan.waiting.push({ issue, reason: lane });
    else if (input.limit) plan.waiting.push({ issue, reason: input.limit });
    else if (held) plan.waiting.push({ issue, reason: held });
    else if (free === 0) plan.waiting.push({ issue, reason: `the cap of ${input.cap} is reached` });
    else {
      plan.start.push(issue);
      free--;
      if (input.lanes && !planning.has(issue.id)) for (const name of lanesOf(issue, input.lanes.lanes)) if (!holds.some((h) => h.name === name)) holds.push({ name, pr: null, issue: issue.id });
    }
  }
  return plan;
}

/** A plan that starts nothing: for a project whose planning failed, which still holds its places. */
export function emptyPlan(mode: Mode): DispatchPlan {
  return { mode, start: [], planning: [], waiting: [], free: 0, held: null };
}

export interface ProjectPlan {
  project: string;
  /** Places the project holds now: its live runs and its starts still preparing. */
  live: number;
  /** Its own plan, under its own cap. */
  plan: DispatchPlan;
}

/**
 * Shares the machine's cap between the projects' own plans. Pure, like `planDispatch`. While
 * places are free, the next one goes to the project holding the fewest (the earlier project on a
 * tie), so a busy project cannot starve a quiet one. Projects that are live share first; a dry run
 * shows what it would start with the places that are left. What does not fit waits.
 */
/**
 * Places on the machine held by projects the daemon does not serve: a repository taken off the
 * list, or one that failed to load. Their sessions go on in tmux, on the same machine and the same
 * agent account, so they count against the machine's cap. One place per issue, as for the others.
 */
export function unservedPlaces(live: Run[], served: Set<string>): number {
  return new Set(live.filter((r) => !served.has(r.project)).map((r) => `${r.project}#${r.issue}`)).size;
}

export function shareCap(cap: number, projects: ProjectPlan[]): Map<string, DispatchPlan> {
  let free = Math.max(0, cap - projects.reduce((n, p) => n + p.live, 0));
  const held = new Map(projects.map((p) => [p.project, p.live]));
  const queue = new Map(projects.map((p) => [p.project, [...p.plan.start]]));
  const out = new Map(projects.map((p) => [p.project, { ...p.plan, start: [] as Issue[], waiting: [...p.plan.waiting], free: Math.min(p.plan.free, free) }]));
  for (const mode of ["live", "dry"] as const) {
    for (;;) {
      const next = projects
        .filter((p) => p.plan.mode === mode && queue.get(p.project)!.length)
        .reduce<ProjectPlan | null>((best, p) => (best && held.get(best.project)! <= held.get(p.project)! ? best : p), null);
      if (!next || free === 0) break;
      out.get(next.project)!.start.push(queue.get(next.project)!.shift()!);
      held.set(next.project, held.get(next.project)! + 1);
      free--;
    }
  }
  for (const p of projects) {
    const plan = out.get(p.project)!;
    for (const issue of queue.get(p.project)!) plan.waiting.push({ issue, reason: `the machine's cap of ${cap} is reached` });
    plan.waiting.sort((a, b) => issueOrder(a.issue.id, b.issue.id));
  }
  return out;
}
