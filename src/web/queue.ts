// What the planning page lists above the open issues: what waits to start and what is being
// planned. The audit says which issues are queued, and it is read again after every action, so
// the page follows at once; the pipeline adds why each one is held, and the planner's runs and plans.
import type { IssueAudit } from "./api.ts";
import { type Hold, holdOf, type PipelineView } from "../pipeline.ts";
import type { DispatchPlan } from "../core/dispatcher.ts";
import type { Issue } from "../core/types.ts";

/** The latest dispatch plan, and the project's cap, for an issue the pipeline does not list yet. */
export interface PlanningPlan {
  plan: Pick<DispatchPlan, "start" | "waiting" | "free" | "held"> | null;
  cap: number;
}

const forAPlace = (reason: string) => /cap of \d+ is reached/.test(reason);
const QUEUED = "queued: the next pass picks it up";
/** The reasons of an issue that goes as soon as its turn comes. */
const MOVING = ["next to start", "next to plan", QUEUED];

/** What the dispatcher says, or would say on its next pass, of a queued issue the pipeline does not list. */
function dispatcherReason(id: string, waits: string | null, d: PlanningPlan | undefined): string {
  const plan = d?.plan;
  const own = plan?.waiting.find((w) => w.issue.id === id && w.reason !== "already has a run");
  if (own) return own.reason;
  if (plan?.start.some((i) => i.id === id)) return "next to start";
  if (waits) return waits;
  if (plan?.held) return plan.held;
  if (plan && plan.free - plan.start.length <= 0) return plan.waiting.find((w) => forAPlace(w.reason))?.reason ?? `the cap of ${d!.cap} is reached`;
  return QUEUED;
}


export interface PlanningRow {
  issue: string;
  title: string;
  url: string;
  /** `queued`: an issue not started, which the owner can move; `run`: the planner at work; `needs`: a run waiting for the owner (a plan to build, a question). */
  kind: "queued" | "run" | "needs";
  run: string | null;
  /** Why it does not move yet, or what is happening to it. */
  why: string;
  /** Whether something holds it beyond its turn: not the next to go, nor only waiting for a place. */
  held: boolean;
  /** Stuck: the issues it waits for that nobody queued, which the row offers to queue. */
  stuck?: string[];
}

export interface Planning {
  waiting: PlanningRow[];
  planning: PlanningRow[];
  /** Whether the planner role is on: off, nothing is planned. */
  planOn: boolean;
}

/** One issue on the next list, in the owner's order, with its place and whether the next pass pulls it. */
export interface NextRow {
  issue: string;
  title: string;
  url: string;
  /** 1-based, in the owner's order. */
  rank: number;
  /** Whether the next pass would pull this one (the audit's line names it). */
  pulls: boolean;
}

/** The next list as Planning shows it: the audit's ranked ids, each with the issue's title, and which one the next pass pulls. */
export function nextView(audit: Pick<IssueAudit, "issues" | "pull">): NextRow[] {
  const pull = audit.pull;
  if (!pull) return [];
  const byId = new Map(audit.issues.map((i) => [i.id, i]));
  const named = /pulls (\S+) to/.exec(pull.line)?.[1]?.replace(/^#/, "") ?? null;
  return pull.next.flatMap((id, k) => {
    const i = byId.get(id);
    return i ? [{ issue: id, title: i.title, url: i.url, rank: k + 1, pulls: id === named }] : [];
  });
}

/** `live`: the issues with a live run, which are past these stages; `dispatch`: the latest plan, for what the pipeline does not list yet. */
export function planningView(audit: IssueAudit, pipeline: PipelineView | null, live: string[], dispatch?: PlanningPlan): Planning {
  const busy = new Set(live);
  const stage = (key: "waiting" | "planning") => pipeline?.stages.find((s) => s.key === key);
  const queued = (state: "ready" | "plan", key: "waiting" | "planning"): PlanningRow[] =>
    audit.issues
      .filter((i) => i.state === state && !busy.has(i.id))
      .map((i) => {
        const known = stage(key)?.items.find((x) => x.issue === i.id && x.run == null);
        const { reason: why, stuck } = holdOf(known, known ? (key === "waiting" ? "next to start" : "next to plan") : dispatcherReason(i.id, i.waits, dispatch));
        return { issue: i.id, title: i.title, url: i.url, kind: "queued" as const, run: null, why, held: !MOVING.includes(why) && !forAPlace(why), ...(stuck ? { stuck } : {}) };
      });
  const at = (stage("planning")?.items ?? [])
    .filter((x) => x.run != null)
    .map((x): PlanningRow => (x.held ? { issue: x.issue, title: x.title, url: x.url, kind: "needs", run: x.run, why: x.held, held: false } : { issue: x.issue, title: x.title, url: x.url, kind: "run", run: x.run, why: "the planner is writing it up", held: false }));
  const started = new Set(at.map((r) => r.issue));
  return {
    waiting: queued("ready", "waiting"),
    planning: [...queued("plan", "planning").filter((r) => !started.has(r.issue)), ...at],
    planOn: !pipeline || !!stage("planning"),
  };
}

/**
 * Development's queue: what the latest plan starts and what waits, each with the reason Home and Planning show (a
 * stuck one with its fix, from the pipeline when it is read), without an issue already in Working: an issue is in one list only.
 */
export function queueRows(
  plan: Pick<DispatchPlan, "start" | "waiting" | "planning"> | null,
  runs: Array<{ issue: string }>,
  dry: boolean,
  pipeline?: PipelineView | null,
): Array<{ issue: Issue } & Hold> {
  if (!plan) return [];
  const working = new Set(runs.map((r) => r.issue));
  const items = (pipeline?.stages ?? []).filter((s) => s.key === "waiting" || s.key === "planning").flatMap((s) => s.items.filter((x) => x.run == null));
  return [
    ...plan.start.map((issue) => ({ issue, reason: plan.planning.includes(issue.id) ? (dry ? "would plan now" : "planning") : dry ? "would start now" : "starting" })),
    ...plan.waiting.filter((w) => w.reason !== "already has a run").map((w) => ({ issue: w.issue, ...holdOf(items.find((x) => x.issue === w.issue.id), w.reason) })),
  ].filter((q) => !working.has(q.issue.id));
}
