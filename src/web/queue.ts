// What the planning page lists above the open issues: what waits to start and what is being
// planned. The audit says which issues are queued, and it is read again after every action, so
// the page follows at once; the pipeline adds why each one is held, and the planner's runs and plans.
import type { IssueAudit } from "./api.ts";
import type { PipelineView } from "../pipeline.ts";

export interface PlanningRow {
  issue: string;
  title: string;
  url: string;
  /** `queued`: an issue not started, which the owner can move; `run`: the planner at work; `needs`: a run waiting for the owner (a plan to build, a question). */
  kind: "queued" | "run" | "needs";
  run: string | null;
  /** Why it does not move yet, or what is happening to it. */
  why: string;
}

export interface Planning {
  waiting: PlanningRow[];
  planning: PlanningRow[];
  /** Whether the planner role is on: off, nothing is planned. */
  planOn: boolean;
}

/** `live`: the issues with a live run, which are past these stages. */
export function planningView(audit: IssueAudit, pipeline: PipelineView | null, live: string[]): Planning {
  const busy = new Set(live);
  const stage = (key: "waiting" | "planning") => pipeline?.stages.find((s) => s.key === key);
  const queued = (state: "ready" | "plan", key: "waiting" | "planning"): PlanningRow[] =>
    audit.issues
      .filter((i) => i.state === state && !busy.has(i.id))
      .map((i) => {
        const known = stage(key)?.items.find((x) => x.issue === i.id && x.run == null);
        const why = known ? (known.held ?? (key === "waiting" ? "next to start" : "next to plan")) : (i.waits ?? "queued: the next pass picks it up");
        return { issue: i.id, title: i.title, url: i.url, kind: "queued" as const, run: null, why };
      });
  const at = (stage("planning")?.items ?? [])
    .filter((x) => x.run != null)
    .map((x): PlanningRow => (x.held ? { issue: x.issue, title: x.title, url: x.url, kind: "needs", run: x.run, why: x.held } : { issue: x.issue, title: x.title, url: x.url, kind: "run", run: x.run, why: "the planner is writing it up" }));
  const started = new Set(at.map((r) => r.issue));
  return {
    waiting: queued("ready", "waiting"),
    planning: [...queued("plan", "planning").filter((r) => !started.has(r.issue)), ...at],
    planOn: !pipeline || !!stage("planning"),
  };
}
