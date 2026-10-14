// Home's floor: what each project is doing now, drawn rather than listed. One panel per project with its agents
// (one per live run, as an orb thinking the way its role does, with the last line a person reads off its feed),
// its issues as dots on the stages, and its pulse, the events per hour over the last day. Pure: the API reads the
// database and hands this the rows.
import type { EventRow, Run } from "./core/types.ts";
import type { PipelineStage, StageKey } from "./pipeline.ts";
import { type FeedItem, feedItems } from "./team.ts";

/** How an agent thinks, as an orb (the states of `src/web/orb.ts` the floor uses); null when the run is not at work. */
export type AgentOrb = "connecting" | "working" | "searching" | "composing" | "solving" | "breathing";

/** One agent on the floor: a live run, its orb, and the last line a person would read off its feed. */
export interface FloorAgent {
  runId: string;
  role: string;
  issue: string;
  title: string;
  status: Run["status"];
  /** Its orb while it works; null when it waits on the owner, is idle, or has stopped. */
  orb: AgentOrb | null;
  /** It is held on a card: an answer, a permission. */
  waits: boolean;
  /** Its newest feed line: what it said, the tools it used summed up, a question, a pull request. Null before its first. */
  last: Pick<FeedItem, "kind" | "text" | "ts"> | null;
  startedAt: number;
}

/** A stage on the strip: the issues in it, in the pipeline's order. */
export interface FloorStage {
  key: StageKey;
  issues: string[];
}

export interface FloorView {
  agents: FloorAgent[];
  stages: FloorStage[];
  /** Events per hour over the last day, oldest hour first, 24 of them. */
  hours: number[];
  /** Nothing works and nothing is in motion: the panel folds to one line. */
  quiet: boolean;
}

/** The hours the pulse line covers. */
export const PULSE_HOURS = 24;
export const HOUR_MS = 3_600_000;

/** How a role thinks while it works (the same as the run row's: DESIGN.md, Run row). */
export function roleOrb(role: string): AgentOrb {
  return ({ reviewer: "searching", planner: "composing", "ci-fixer": "solving" } as Record<string, AgentOrb>)[role] ?? "working";
}

/** A run's orb: connecting while it starts, breathing on its checks, its role's way while it works; none otherwise. */
export function agentOrb(run: Pick<Run, "status" | "role">): AgentOrb | null {
  if (run.status === "starting") return "connecting";
  if (run.status === "checking") return "breathing";
  return run.status === "working" ? roleOrb(run.role) : null;
}

/** The start of the hour `PULSE_HOURS - 1` hours ago: the first bin of the pulse line. */
export function pulseSince(now: number): number {
  return Math.floor(now / HOUR_MS) * HOUR_MS - (PULSE_HOURS - 1) * HOUR_MS;
}

/** The pulse line's bins from `(hour offset, count)` rows, as the database answers them: missing hours are zero, hours outside the window dropped. */
export function pulseBins(rows: Array<{ hour: number; count: number }>): number[] {
  const bins = new Array<number>(PULSE_HOURS).fill(0);
  for (const r of rows) if (r.hour >= 0 && r.hour < PULSE_HOURS) bins[r.hour] = r.count;
  return bins;
}

export interface FloorInput {
  /** The project's live runs, with each one's latest feed events, newest first. */
  live: Array<{ run: Run; events: Array<Pick<EventRow, "id" | "ts" | "type" | "summary">> }>;
  stages: PipelineStage[];
  hours: number[];
  /** The open cards the inbox counts for it. */
  needs: number;
}

export function floorView(input: FloorInput): FloorView {
  const agents = input.live
    .map(({ run, events }) => {
      const item = feedItems(events)[0] ?? null;
      return { runId: run.id, role: run.role, issue: run.issue, title: run.title, status: run.status, orb: agentOrb(run), waits: run.status === "waiting", last: item && { kind: item.kind, text: item.text, ts: item.ts }, startedAt: run.started_at };
    })
    .sort((a, b) => a.startedAt - b.startedAt);
  const stages = input.stages.map((s) => ({ key: s.key, issues: s.items.map((x) => x.issue) }));
  const inMotion = input.stages.some((s) => (s.key === "building" || s.key === "reviewing" || s.key === "planning") && s.items.some((x) => x.run));
  return { agents, stages, hours: input.hours, quiet: agents.length === 0 && !inMotion && input.needs === 0 };
}
