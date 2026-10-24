// A project's first page: its issues in motion, one line each (`#585  built → PR #608 → waiting on checks`), newest
// first, the merged ones at the bottom of their day, from the pipeline, the runs, the open cards and the pull
// requests the database already has. Each line opens into its steps with times, its runs, its cards and its pull
// request. Pure: the API gathers the inputs.
import { type ParkView } from "./core/park.ts";
import { dayLabel } from "./activity.ts";
import { type Ending, endingOf, issueRef } from "./core/outcome.ts";
import type { Card, EventRow, Run } from "./core/types.ts";
import { rehomeMove } from "./core/accounts.ts";
import type { PipelineItem, PipelineView, StageKey } from "./pipeline.ts";

/** Where a line is: a stage of the pipeline, or `stopped` for an issue whose last run ended without a pull request to follow. */
export type TimelineStage = StageKey | "stopped";

/** One step of an issue's way: what happened, when (null for one that has not happened, like `queued`), and the stage it put the issue in. */
export interface TimelineStep {
  text: string;
  at: number | null;
  stage: TimelineStage;
}

export interface TimelineRun {
  id: string;
  role: string;
  status: Run["status"];
  /** How it ended; null while it is live. */
  ending: Ending | null;
  started_at: number;
  ended_at: number | null;
  pr: number | null;
  /** The tier it started on (`src/core/tiers.ts`); null for a run with none. */
  tier: Run["tier"] | null;
  /** The agent's kind the run is on (`claude`, `codex`). */
  agent: string;
  /** The account its session is on (`src/core/accounts.ts`); null on the owner's own login. */
  account: string | null;
}

export interface TimelineCard {
  id: number;
  kind: Card["kind"];
  /** The question's first line. */
  question: string;
  ts: number;
}

export interface TimelineItem {
  issue: string;
  title: string;
  url: string;
  pr: number | null;
  stage: TimelineStage;
  /** The line: the last steps so far joined by `→`, `built → PR #608 → waiting on checks`; `…` first when older steps were left out. */
  line: string;
  /** The last step's words: what it is doing now. */
  now: string;
  steps: TimelineStep[];
  /** Its runs, oldest first. */
  runs: TimelineRun[];
  cards: TimelineCard[];
  /** The last sign of movement: the last step's time, a live run's last event. */
  at: number;
  merged: boolean;
  /** Merged by auto-merge, with no one in the loop. */
  auto: boolean;
  /** The merge's deploy went live (its chip reads `live`); a failed one reads as a step. False when deploys are not followed. */
  live: boolean;
  /** The page that digs into it: Planning, Development, Merge, Done or History, as a path. */
  page: string;
}

export interface TimelineDay {
  day: string;
  ts: number;
  items: TimelineItem[];
}

/** `GET /api/p/:project/timeline`. */
export interface TimelineView {
  days: TimelineDay[];
  /** How many lines, over every day. */
  count: number;
  /** How many of them move: not merged, not stopped. */
  moving: number;
}

export interface TimelineInput {
  pipeline: PipelineView;
  live: Run[];
  /** Ended runs, the newest few hundred; older issues fall off the timeline. */
  ended: Run[];
  cards: Array<Card & { run: Run | null }>;
  /** For a handed-over pull request, when its checks turned red; absent when they are not red. */
  redSince: Map<number, number>;
  /** The pull requests auto-merge merged on its own. */
  autoMerged: number[];
  autoMerge: boolean;
  /** The parked issues (`RunManager.parks`), the owner's and shogun-flow's: each a line on the timeline saying what it waits for. */
  parks?: ParkView[];
  /** Where each merged pull request's deploy stands, when the project follows deploys (`shipped`); absent otherwise. */
  shipped?: Map<number, { state: "live" | "deploying" | "failed" | "waiting"; liveAt: number | null }>;
  /** The issues the backlog pull queued lately, each with when (`Db.pulledIssues`); absent when none. */
  pulled?: Map<string, number>;
  /** The `run.rehome` events of the week (`Db.eventsOfType`): a run moved to another account on its usage limit reads as a step. */
  rehomes?: EventRow[];
  now: number;
}

const DAY = 86_400_000;
/** An issue whose last movement is older than this, and that no stage holds, is off the timeline. */
export const TIMELINE_DAYS = 7;
/** How many steps a line keeps; the rest are behind `…` and in the expanded line. */
export const LINE_STEPS = 4;

const firstLine = (s: string) => s.split("\n")[0]!.slice(0, 120);
const LIVE_OF: Record<string, TimelineStage> = { planner: "planning", reviewer: "reviewing", "ci-fixer": "reviewing" };
const STARTS: Record<string, string> = { builder: "building", planner: "planning", reviewer: "in review", "ci-fixer": "fixing checks" };
const PAGE: Record<TimelineStage, string> = { waiting: "/planning", planning: "/planning", building: "/development", reviewing: "/development", ready: "/merge", merged: "/done", live: "/done", stopped: "/history" };

/** What a run's ending reads as a step: a builder `built`, a reviewer `review ok`, a planner `plan ready`. */
function endingStep(r: Run, ending: Ending): string {
  if (ending === "handed over") {
    if (r.role === "builder") return r.pr != null ? "built" : "done";
    if (r.role === "planner") return "plan ready";
    if (r.role === "ci-fixer") return "checks fixed";
    return r.role === "reviewer" ? "reviewed" : `${r.role} done`;
  }
  if (ending === "blocked") return `blocked: ${blockedReason(r)}`;
  return ending;
}

function blockedReason(r: Run): string {
  const m = (r.last_message ?? "").match(/BLOCKED:\s*(.+)/);
  return (m?.[1] ?? "").trim().slice(0, 80) || "the agent said why";
}

/** What a live run is doing now, as a step. */
function liveStep(r: Run, card: Card | undefined): string {
  if (card && ["ask", "permission", "screen", "idle", "blocked", "failed"].includes(card.kind)) return `waiting on you: ${firstLine(card.question)}`;
  if (r.status === "checking") return "waiting on checks";
  if (r.status === "starting") return "starting";
  if (r.status === "idle") return "idle";
  return STARTS[r.role] ?? r.role;
}

export function timelineView(i: TimelineInput): TimelineView {
  const cardFor = new Map<string, Card[]>();
  // A card on no run (the dispatcher's `stuck`) is about a queued issue: its line says what it waits for already.
  for (const c of i.cards) if (c.run_id) cardFor.set(c.run_id, [...(cardFor.get(c.run_id) ?? []), c]);
  const auto = new Set(i.autoMerged);

  // Where the pipeline puts each issue, and its item there: the latest stage wins when one is in two (a plan with a build).
  const inStage = new Map<string, { stage: StageKey; item: PipelineItem }>();
  for (const s of i.pipeline.stages) for (const x of s.items) inStage.set(x.issue, { stage: s.key, item: x });

  const runsOf = new Map<string, Run[]>();
  for (const r of [...i.ended, ...i.live]) runsOf.set(r.issue, [...(runsOf.get(r.issue) ?? []), r]);
  const rehomesOf = new Map<string, EventRow[]>();
  for (const e of i.rehomes ?? []) if (e.run_id) rehomesOf.set(e.run_id, [...(rehomesOf.get(e.run_id) ?? []), e]);

  const parked = new Map((i.parks ?? []).map((p) => [p.issue, p]));
  const issues = new Set<string>([...inStage.keys(), ...runsOf.keys(), ...parked.keys()]);
  const items: TimelineItem[] = [];
  for (const issue of issues) {
    const runs = (runsOf.get(issue) ?? []).sort((a, b) => a.started_at - b.started_at);
    const staged = inStage.get(issue);
    const last = runs.at(-1);
    const park = parked.get(issue);
    const title = staged?.item.title ?? last?.title ?? "";
    const url = staged?.item.url ?? last?.url ?? "";

    const steps: TimelineStep[] = [];
    const cards: TimelineCard[] = [];
    const stage: TimelineStage = staged?.stage ?? "stopped";
    for (const r of runs) {
      // The merge is the issue's step, once, after its runs: a run reads as it ended on its own.
      const ending = endingOf({ ...r, merged_at: null });
      const own = cardFor.get(r.id) ?? [];
      for (const c of own) cards.push({ id: c.id, kind: c.kind, question: firstLine(c.question), ts: c.ts });
      const liveStage: TimelineStage = LIVE_OF[r.role] ?? "building";
      // The start step carries the run's tier, so a retry one tier up reads as such: `building (high)`.
      const start = STARTS[r.role] ?? r.role;
      steps.push({ text: `${start}${r.tier ? ` (${r.tier})` : ""}`, at: r.started_at, stage: liveStage });
      // Re-homed on its usage limit: the move to the other account is a step of its own, with when.
      for (const e of rehomesOf.get(r.id) ?? []) {
        const move = rehomeMove(e.summary);
        // Across agents the step names the one it went on as: `moved to cx (codex)`.
        if (move) steps.push({ text: `moved to ${move.to}${move.toAgent !== move.fromAgent ? ` (${move.toAgent})` : ""}`, at: e.ts, stage: liveStage });
      }
      if (r.ended_at === null) {
        const open = own.find((c) => c.status === "open");
        const now = liveStep(r, open);
        if (r.pr != null && r.status === "checking") steps.push({ text: `PR #${r.pr}`, at: r.last_event_at, stage: "building" });
        if (now !== start && now !== steps.at(-1)!.text) steps.push({ text: now, at: open?.ts ?? r.last_event_at, stage: liveStage });
        continue;
      }
      const text = endingStep(r, ending ?? "stopped");
      const fail = ending === "blocked" || ending === "failed" || ending === "lost" || ending === "stopped";
      steps.push({ text, at: r.ended_at, stage: fail ? "stopped" : r.role === "planner" ? "planning" : "reviewing" });
      if (r.pr != null && r.role === "builder" && !fail) steps.push({ text: `PR #${r.pr}`, at: r.ended_at, stage: "reviewing" });
    }
    const mergedAt = runs.filter((r) => r.merged_at != null).map((r) => r.merged_at!);
    let live = false;
    if (mergedAt.length) {
      const pr = runs.find((r) => r.merged_at != null)!.pr;
      steps.push({ text: pr != null && auto.has(pr) ? "merged on its own" : "merged", at: Math.min(...mergedAt), stage: "merged" });
      // The merge's deploy, when the project follows them: live, deploying, or failed (which the stuck card on the issue asks about).
      const ship = pr != null ? i.shipped?.get(pr) : undefined;
      if (ship?.state === "live") {
        live = true;
        steps.push({ text: "live", at: ship.liveAt, stage: "merged" });
      } else if (ship?.state === "deploying") steps.push({ text: "deploying", at: null, stage: "merged" });
      else if (ship?.state === "failed") steps.push({ text: "deploy failed", at: null, stage: "stopped" });
    }
    // The plan written and waiting for the owner, and a handed-over pull request, say what they wait for. A parked one is not queued: its park says it below.
    if (staged && !staged.item.run && !staged.item.parked && (staged.stage === "waiting" || staged.stage === "planning")) {
      const pulledAt = i.pulled?.get(issue);
      if (pulledAt != null) steps.push({ text: "pulled from next", at: pulledAt, stage: staged.stage });
      steps.push({ text: staged.stage === "planning" ? "queued to plan" : "queued", at: null, stage: staged.stage });
      steps.push({ text: staged.item.held ?? "starts on the next pass", at: null, stage: staged.stage });
    } else if (staged?.stage === "planning" && staged.item.held) {
      steps.push({ text: staged.item.held, at: staged.item.at, stage: "planning" });
    } else if (staged?.stage === "ready") {
      const x = staged.item;
      const red = x.pr != null ? i.redSince.get(x.pr) : undefined;
      const text = x.line ? `in line: ${x.line}` : red != null ? "red checks" : i.autoMerge ? "ready to merge" : "waits for you to merge";
      steps.push({ text, at: red ?? x.at, stage: "ready" });
    }
    // Parked by the owner: what it waits for, since when; it stays on the timeline while it waits.
    if (park) steps.push({ text: park.line, at: park.since, stage: "stopped" });
    if (!steps.length) continue;
    const pr = runs.find((r) => r.merged_at)?.pr ?? [...runs].reverse().find((r) => r.pr)?.pr ?? null;
    // A live one is merged too: it keeps its place at the bottom of its day.
    const merged = stage === "merged" || stage === "live";
    const times = [...steps.map((s) => s.at), ...cards.map((c) => c.ts), ...runs.filter((r) => r.ended_at === null).map((r) => r.last_event_at)].filter((t): t is number => t != null);
    const at = times.length ? Math.max(...times) : i.now;
    // Off the timeline: an issue nothing holds whose last movement is a week old.
    if (!staged && !park && i.now - at > TIMELINE_DAYS * DAY) continue;
    const texts = steps.map((s) => s.text).filter((t, k, all) => k === 0 || t !== all[k - 1]);
    const kept = texts.slice(-LINE_STEPS);
    items.push({
      issue, title, url, pr, stage,
      line: `${kept.length < texts.length ? "… → " : ""}${kept.join(" → ")}`,
      now: kept.at(-1)!,
      steps, cards: cards.sort((a, b) => a.ts - b.ts),
      runs: runs.map((r) => ({ id: r.id, role: r.role, status: r.status, ending: endingOf(r), started_at: r.started_at, ended_at: r.ended_at, pr: r.pr, tier: r.tier ?? null, agent: r.agent, account: r.account })),
      at, merged, auto: merged && pr != null && auto.has(pr), live, page: PAGE[stage],
    });
  }

  // Newest first; within a day the merged ones go to the bottom.
  const byDay = new Map<string, TimelineDay>();
  for (const x of items.sort((a, b) => b.at - a.at)) {
    const day = dayLabel(x.at, i.now);
    const d = byDay.get(day) ?? { day, ts: x.at, items: [] };
    d.items.push(x);
    byDay.set(day, d);
  }
  const days = [...byDay.values()].sort((a, b) => b.ts - a.ts);
  for (const d of days) d.items.sort((a, b) => Number(a.merged) - Number(b.merged) || b.at - a.at);
  return { days, count: items.length, moving: items.filter((x) => !x.merged && x.stage !== "stopped").length };
}

/** An item's ref and line as one string, for a test or a log: `#585  built → PR #608 → waiting on checks`. */
export function timelineLine(x: Pick<TimelineItem, "issue" | "line">): string {
  return `${issueRef(x.issue)}  ${x.line}`;
}
