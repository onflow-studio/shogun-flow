import { issueOrder, issueRef } from "./outcome.ts";
import { type Apart, apartWords, crowdedBy, waitedOut } from "./areas.ts";
import { type Lane, type LaneHold, lanesOf, laneWait } from "./lanes.ts";
import type { Issue, Run } from "./types.ts";

export type Mode = "dry" | "live";

/** What the machine is doing right now. Measured outside, so the plan stays pure. */
export interface Machine {
  /** The 1-minute load average divided by the number of cores: every thread that waits to run, whatever its priority. It holds the starts only without `cpuBusy`. */
  loadPerCore: number;
  /** The share of CPU time in use over the last minute, 0 to 1; null or absent where the CPU's times cannot be read. */
  cpuBusy?: number | null;
  /** Free memory as a share of the total, 0 to 1. */
  freeMemory: number;
}

export interface MachineLimits {
  /** New starts are held above this share of the CPU in use, 0 to 1; `MACHINE_LIMITS`'s when left out. */
  maxCpuBusy?: number;
  /** New starts are held above this load per core, where the CPU's share cannot be read. */
  maxLoadPerCore: number;
  /** New starts are held below this share of free memory, 0 to 1. */
  minFreeMemory: number;
}

export const MACHINE_LIMITS: Required<MachineLimits> = { maxCpuBusy: 0.85, maxLoadPerCore: 2, minFreeMemory: 0.1 };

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
  /** Those of `live` whose runs all wait for the owner (`placesOf`): the issue starts no other run, and holds no place. */
  waiting?: string[];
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
  /** The live builders' areas and the queued issues' (`src/core/areas.ts`): a build in an area a builder is in lets other ready work start first. */
  apart?: Apart;
}

/** What holds an issue now. */
export type WaitNow =
  | { kind: "run" }
  | { kind: "label"; label: string }
  | { kind: "blockers"; ids: string[] }
  | { kind: "children"; ids: string[] }
  | { kind: "lane"; text: string }
  | { kind: "area"; text: string; by: string }
  | { kind: "limit"; text: string }
  | { kind: "hold"; text: string }
  | { kind: "cap"; cap: number }
  | { kind: "machine-cap"; cap: number };

/** Why a queued issue is not started: what it waits to do, what holds it now, and what will hold it afterwards. */
export interface Wait {
  /** `plan` for an issue queued to be planned, `build` for one ready to build. */
  to: "plan" | "build";
  now: WaitNow;
  /** What will hold the build once planned: the open blockers (less those the owner skipped) and sub-issues. Empty for a build, whose `now` says it. */
  then: { blockers: string[]; children: string[] };
}

export interface Waiting {
  issue: Issue;
  /** `wait` in words (`waitWords`). */
  reason: string;
  /** Always set by `planDispatch` and `shareCap`; a plan made by hand may carry the words alone. */
  wait?: Wait;
}

export interface DispatchPlan {
  mode: Mode;
  /** In live mode these are started; in a dry run they are what would be. */
  start: Issue[];
  /** The issues in `start` and `waiting` that a planner takes, not a builder. */
  planning: string[];
  waiting: Waiting[];
  free: number;
  /** Why nothing new starts while the machine is busy, or null. */
  held: string | null;
}

const short = (n: number): string => String(Number(n.toFixed(2)));
const percent = (share: number): string => `${Math.round(share * 100)}%`;

/**
 * Why new starts are held on this machine, or null when it has room. The CPU's busy share decides
 * where it is measured: the load average counts every thread that waits to run, background ones
 * queued on a few slow cores among them, and reads high on a machine that is mostly idle.
 */
export function heldReason(machine: Machine, limits: MachineLimits = MACHINE_LIMITS): string | null {
  const maxCpuBusy = limits.maxCpuBusy ?? MACHINE_LIMITS.maxCpuBusy;
  if (machine.cpuBusy != null) {
    if (machine.cpuBusy > maxCpuBusy) return `held: CPU ${percent(machine.cpuBusy)} busy (limit ${percent(maxCpuBusy)})`;
  } else if (machine.loadPerCore > limits.maxLoadPerCore) return `held: load ${short(machine.loadPerCore)} per core (limit ${short(limits.maxLoadPerCore)})`;
  if (machine.freeMemory < limits.minFreeMemory) return `held: ${percent(machine.freeMemory)} memory free (limit ${percent(limits.minFreeMemory)})`;
  return null;
}

/** The issues that block `issue`, less those the owner skips the wait on. */
export function blockersOf(issue: Issue, skipped: string[] = []): string[] {
  return (issue.blockedBy ?? []).filter((id) => !skipped.includes(id));
}

/** The open sub-issues of `issue`. */
export const childrenOf = (issue: Issue): string[] => issue.openChildren ?? [];

const refs = (ids: string[]): string => ids.map(issueRef).join(", ");

/** What holds a build of `issue`, or null: an open issue blocks it (but one the owner skips the wait on), else it has open sub-issues. */
export function buildHold(issue: Issue, skipped: string[] = []): Extract<WaitNow, { kind: "blockers" | "children" }> | null {
  const blockers = blockersOf(issue, skipped);
  if (blockers.length) return { kind: "blockers", ids: blockers };
  const children = childrenOf(issue);
  return children.length ? { kind: "children", ids: children } : null;
}

/** Why a ready issue may not be built yet: an open issue blocks it (but one the owner skips the wait on), or it has open sub-issues. Null when nothing holds it. */
export function waitsFor(issue: Issue, skipped: string[] = []): string | null {
  const hold = buildHold(issue, skipped);
  return hold ? nowWords(hold) : null;
}

/** What holds an issue now, in words. */
function nowWords(now: WaitNow): string {
  switch (now.kind) {
    case "run": return "already has a run";
    case "label": return `labelled ${now.label}`;
    case "blockers": return `waits for ${refs(now.ids)}`;
    case "children": return `waits for its sub-issues (${refs(now.ids)})`;
    case "lane": case "area": case "limit": case "hold": return now.text;
    case "cap": return `the cap of ${now.cap} is reached`;
    case "machine-cap": return `the machine's cap of ${now.cap} is reached`;
  }
}

/** What will hold the build once the plan is written, in words (`waits for #2, #3`), or null when nothing will. */
export function thenWords(then: Wait["then"]): string | null {
  const parts = [then.blockers.length ? refs(then.blockers) : "", then.children.length ? `its sub-issues (${refs(then.children)})` : ""].filter(Boolean);
  return parts.length ? `waits for ${parts.join(" and ")}` : null;
}

/**
 * A wait in words. A build is held by what holds it now (`waits for ENG-126`, `the cap of 3 is reached`). An
 * issue to plan says what it waits to do and what will hold it afterwards: `to plan once a place is free (then
 * waits for ENG-126, ENG-127)`; with nothing to follow, the plain reason.
 */
export function waitWords(wait: Wait): string {
  const after = thenWords(wait.then);
  if (wait.to === "build" || !after) return nowWords(wait.now);
  const now = wait.now.kind === "cap" ? "to plan once a place is free" : wait.now.kind === "machine-cap" ? "to plan once the machine has a place" : nowWords(wait.now);
  return `${now} (then ${after})`;
}

/** Whether only a place holds the reason: the project's cap or the machine's, in any wording `waitWords` gives. */
export const forAPlace = (reason: string): boolean => /cap of \d+ is reached|once (a place is free|the machine has a place)/.test(reason);

/** Whether only a place holds this waiting issue. */
export const placeHeld = (w: Pick<Waiting, "reason" | "wait">): boolean => (w.wait ? w.wait.now.kind === "cap" || w.wait.now.kind === "machine-cap" : forAPlace(w.reason));

/** The structured hold, with the older words-only plans still understood. */
export function waitNowKind(w: Pick<Waiting, "reason" | "wait">): WaitNow["kind"] | null {
  if (w.wait) return w.wait.now.kind;
  if (w.reason === "already has a run") return "run";
  if (w.reason.startsWith("labelled ")) return "label";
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
  for (const { issue, wait } of plan.waiting) {
    if (wait?.to !== "build" || wait.now.kind !== "blockers") continue;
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
  for (const { issue, wait } of plan.waiting) {
    if (wait?.to !== "build" || wait.now.kind !== "children") continue;
    const parts = childrenOf(issue).filter((id) => !onTheWay.has(id));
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
  const waiting = new Set((input.waiting ?? []).filter((id) => live.has(id)));
  // Runs the owner answered may be back at work over the cap: nothing new starts until places are free again.
  let free = Math.max(0, input.cap - (live.size - waiting.size) - (input.starting ?? 0));
  const held = input.machine ? heldReason(input.machine, input.limits) : null;
  const ready = new Set(input.ready.map((i) => i.id));
  const toPlan = (input.toPlan ?? []).filter((i) => !ready.has(i.id));
  const plan: DispatchPlan = { mode: input.mode, start: [], planning: toPlan.map((i) => i.id), waiting: [], free, held };
  const planning = new Set(plan.planning);
  // The lanes held now, and those the issues started on this pass take: two issues in one lane start one at a time.
  const holds = [...(input.lanes?.held ?? [])];
  // The builders at work, and those started on this pass: a build in one's area lets the other ready work go first.
  const busy = [...(input.apart?.busy ?? [])];
  const begin = (issue: Issue) => {
    plan.start.push(issue);
    free--;
    if (planning.has(issue.id)) return;
    if (input.lanes) for (const name of lanesOf(issue, input.lanes.lanes)) if (!holds.some((h) => h.name === name)) holds.push({ name, pr: null, issue: issue.id });
    if (input.apart) busy.push({ issue: issue.id, areas: input.apart.areas[issue.id] ?? [] });
  };
  /** What holds the issue now, a free place aside: null when only a place could. */
  const heldBy = (issue: Issue, to: Wait["to"]): WaitNow | null => {
    // Only building waits on other issues: a plan can be written in any order. What will hold the build is still said.
    const hold = buildHold(issue, input.unblock?.[issue.id]);
    const lane = to === "plan" || !input.lanes ? null : laneWait(issue, input.lanes.lanes, holds);
    const skipped = skipLabel(issue, input.skipLabels);
    return live.has(issue.id) ? { kind: "run" }
      : skipped ? { kind: "label", label: skipped }
      : to === "build" && hold ? hold
      : lane ? { kind: "lane", text: lane }
      : input.limit ? { kind: "limit", text: input.limit }
      : held ? { kind: "hold", text: held }
      : null;
  };
  const thenOf = (issue: Issue, to: Wait["to"]): Wait["then"] => (to === "plan" ? { blockers: blockersOf(issue, input.unblock?.[issue.id]), children: childrenOf(issue) } : { blockers: [], children: [] });
  const wait = (issue: Issue, to: Wait["to"], now: WaitNow) => {
    const w: Wait = { to, now, then: thenOf(issue, to) };
    plan.waiting.push({ issue, reason: waitWords(w), wait: w });
  };
  /** The live builder in the issue's area, while the issue has not been passed over for too long. */
  const crowd = (issue: Issue) => (input.apart && !waitedOut(issue.id, input.apart) ? crowdedBy(issue.id, input.apart.areas[issue.id] ?? [], busy) : null);
  // First the issues no builder is near, oldest first; one in a builder's area is set aside until they have had their turn.
  const aside: Issue[] = [];
  const passed: Issue[] = [];
  for (const issue of [...input.ready, ...toPlan].sort((a, b) => issueOrder(a.id, b.id))) {
    const to = planning.has(issue.id) ? "plan" : "build";
    const now: WaitNow | null = heldBy(issue, to) ?? (free === 0 ? { kind: "cap", cap: input.cap } : null);
    if (now) wait(issue, to, now);
    else if (to === "build" && crowd(issue)) aside.push(issue);
    else {
      begin(issue);
      if (aside.length) passed.push(issue);
    }
  }
  // Then those set aside take what places are left. One that other work went ahead of, and now has no place, says so.
  for (const issue of aside) {
    const now = heldBy(issue, "build");
    const by = crowd(issue);
    if (now) wait(issue, "build", now);
    else if (free > 0) begin(issue);
    else if (by && passed.some((p) => issueOrder(issue.id, p.id) < 0)) wait(issue, "build", { kind: "area", text: apartWords(by), by: by.issue });
    else wait(issue, "build", { kind: "cap", cap: input.cap });
  }
  plan.waiting.sort((a, b) => issueOrder(a.issue.id, b.issue.id));
  return plan;
}

/** A plan that starts nothing: for a project whose planning failed, which still holds its places. */
export function emptyPlan(mode: Mode): DispatchPlan {
  return { mode, start: [], planning: [], waiting: [], free: 0, held: null };
}

export interface ProjectPlan {
  project: string;
  /** Places the project holds now: its live runs, but those waiting for the owner, and its starts still preparing. */
  live: number;
  /** Its own plan, under its own cap. */
  plan: DispatchPlan;
  /** Blockers the owner chose not to wait for, also used when the machine cap holds a plan. */
  unblock?: Record<string, string[]>;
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

/**
 * The issues that hold a place under a cap, and those that hold none: one place per issue with a
 * live run, but an issue whose live runs all wait for the owner (`Db.waitingRuns`). A run the owner
 * answers is at work again and its issue holds its place again, over the cap when others started
 * meanwhile: the answer is never held, new starts are until the count is back under the cap.
 */
export function placesOf(live: Run[], waiting: Run[]): { held: string[]; waiting: string[] } {
  const idle = new Set(waiting.map((r) => r.id));
  const key = (r: Run) => `${r.project}#${r.issue}`;
  const held = new Set(live.filter((r) => !idle.has(r.id)).map(key));
  const issues = (of: (r: Run) => boolean) => [...new Map(live.filter(of).map((r) => [key(r), r.issue])).values()];
  return { held: issues((r) => held.has(key(r))), waiting: issues((r) => !held.has(key(r))) };
}

/** The places taken out of a cap, in words: `2 of 6 working, 4 waiting for you`. Those waiting for the owner hold none. */
export function placesWords(working: number, cap: number, waiting = 0): string {
  return `${working} of ${cap} working${waiting ? `, ${waiting} waiting for you` : ""}`;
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
    for (const issue of queue.get(p.project)!) {
      const to = p.plan.planning.includes(issue.id) ? "plan" : "build";
      // A build held by the machine's cap has no blockers (they would have held it first); a plan says what follows it.
      const wait: Wait = { to, now: { kind: "machine-cap", cap }, then: to === "plan" ? { blockers: blockersOf(issue, p.unblock?.[issue.id]), children: childrenOf(issue) } : { blockers: [], children: [] } };
      plan.waiting.push({ issue, reason: waitWords(wait), wait });
    }
    plan.waiting.sort((a, b) => issueOrder(a.issue.id, b.issue.id));
  }
  return out;
}
