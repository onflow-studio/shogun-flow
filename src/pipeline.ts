// The pipeline: which stage each piece of a project's work is in, from what is already known (the
// latest dispatch plan, the live runs, the open cards, the handed-over and merged pull requests).
// Nothing is kept for it and the tracker carries no stage. Pure: the API gathers the inputs.
import type { Config } from "./config.ts";
import type { ShipState } from "./core/deploys.ts";
import { waitsFor, waitNowKind, type DispatchPlan, type Mode } from "./core/dispatcher.ts";
import { issueRef } from "./core/outcome.ts";
import type { ParkView } from "./core/park.ts";
import type { LineItem } from "./core/runs.ts";
import type { Card, Issue, Run } from "./core/types.ts";
import { ageText, coversAll } from "./windows.ts";

export type StageKey = "waiting" | "planning" | "building" | "reviewing" | "ready" | "merged" | "live";

/** One piece of work in a stage: an issue not started yet, a run, or a pull request. */
export interface PipelineItem {
  issue: string;
  title: string;
  url: string;
  /** The run it is, or the last one on its pull request; null for an issue not started. */
  run: string | null;
  role: string | null;
  pr: number | null;
  /** Why it does not move: the cap, a blocking issue, a card waiting for the owner. Null when it moves. */
  held: string | null;
  /** When it is held by other issues: the ones it waits for, and whether they are its sub-issues. */
  waitsOn?: { ids: string[]; sub: boolean };
  /** Stuck: the issues it waits for that are on no stage, so nothing will move it until the owner queues them. */
  stuck?: string[];
  /** In the merge line: what it waits for there, in plain words (`next`, `waiting for checks`). It waits for no one but shogun-flow. */
  line?: string;
  /** Parked by shogun-flow or triage on the project's own work (`held` says what): it starts again on its own once that lands. */
  parked?: boolean;
  /** When it entered the stage as far as is known: the run's start, the hand-over, the merge, the deploy that took it live. Null for an issue not started. */
  at: number | null;
  /** On live: when it merged, `at` being when its deploy went live. */
  mergedAt?: number;
}

export interface PipelineStage {
  key: StageKey;
  count: number;
  /** One line: what is in it and, when it is held, why; the last stage's names each figure with its window. */
  detail: string;
  /** The last stage only (live while deploys are followed, else merged): the window its count covers, named once in its head (`this week`, `since the project started, 4 days`). */
  window?: string;
  /** The last stage only: today's count (null when today is the whole window) and how many merged on their own in the window, for the overview to add up. */
  figures?: { day: number | null; auto: number };
  /** `held`: nothing in it moves. */
  state: "empty" | "moving" | "held";
  items: PipelineItem[];
}

/** `GET /api/p/:project/pipeline`, as the board's `Pipeline`. */
export interface PipelineView {
  /** In this order: waiting, planning (only while the planner is on), building, reviewing, ready, merged, live (only while deploys are followed). */
  stages: PipelineStage[];
  /** Merged pull requests in the last 24 hours and the last 7 days, live or not, and how many of the week's auto-merge merged on its own. */
  merged: { day: number; week: number; auto: number };
}

export interface PipelineInput {
  config: Config;
  mode: Mode;
  /** The latest dispatch plan, null before the first one. */
  plan: Pick<DispatchPlan, "start" | "waiting" | "planning"> | null;
  live: Run[];
  /** The project's open cards, each with its run. */
  cards: Array<Card & { run: Run | null }>;
  /** Runs that handed a pull request over which is neither merged nor closed yet, oldest first. */
  handed: Run[];
  /** Runs whose pull request merged in the last 7 days. */
  merged: Run[];
  /** The pull requests auto-merge merged on its own. */
  autoMerged?: number[];
  /** The merge line: its pull requests are ready to merge, and merge on their own one at a time. */
  line?: LineItem[];
  /** When the project started (its first event or run): a week longer than its life is said as such. */
  since?: number | null;
  /** The parked issues (`RunManager.parks`): those shogun-flow or triage parked wait where they would start. */
  parks?: ParkView[];
  /** Where each merged pull request's deploy stands, by pull request, given only while deploys are followed (`deploySource`): a live one moves on to the live stage. */
  shipped?: Map<number, { state: ShipState; liveAt: number | null }>;
  now: number;
}

const DAY = 86_400_000;
const REVIEWING = ["reviewer", "ci-fixer"];
const PLANNER = "planner";
/** Cards that hold a run until the owner answers; a report or a plan only tells. */
const BLOCKING: Card["kind"][] = ["ask", "permission", "screen", "idle", "blocked", "failed"];

/** The window the last stage's count covers: this week, or on a project younger than a week its whole life. */
const mergedWindow = (since: number | null, now: number): string => (coversAll(7, since, now) ? `since the project started, ${ageText(since!, now)}` : "this week");

/**
 * The last stage's line under its count (merged's, or live's while deploys are followed), each figure with its window so none reads as a part of another: today's (null when
 * today is the whole window) and how many merged on their own in the window: `58 today · 90 on their own this week`.
 */
export function mergedLine(day: number | null, auto: number, window: string): string {
  const own = auto ? `${auto} on their own${day == null ? "" : window === "this week" ? " this week" : " since the start"}` : "";
  return [day == null ? "" : `${day} today`, own].filter(Boolean).join(" · ");
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstLine = (s: string) => s.split("\n")[0]!.slice(0, 120);

/** What a stuck issue reads, wherever it is shown: Home, Planning, the overview and Development's queue. */
export function stuckReason(ids: string[], sub: boolean): string {
  const refs = ids.map(issueRef).join(", ");
  return `stuck: ${sub ? `waits for its sub-issues (${refs})` : `waits for ${refs}`}, which ${ids.length === 1 ? "isn't" : "aren't"} queued`;
}

/** Why a waiting issue does not move and, when it is stuck, its fix: the issues to queue. */
export interface Hold {
  reason: string;
  stuck?: string[];
}

/**
 * A waiting issue's line and fix, from its pipeline item, or `otherwise` when the pipeline does not
 * hold it: the one Home, Planning and Development's queue show, so a stuck issue reads the same and
 * offers the same `queue #N` everywhere.
 */
export function holdOf(x: Pick<PipelineItem, "held" | "stuck"> | undefined, otherwise: string): Hold {
  return { reason: x?.held ?? otherwise, ...(x?.stuck ? { stuck: x.stuck } : {}) };
}

/** The last run of each pull request: the one that speaks for it. */
function byPr(runs: Run[]): Run[] {
  const last = new Map<number, Run>();
  for (const r of runs) if (r.pr != null) last.set(r.pr, r);
  return [...last.values()];
}

export function pipelineView(i: PipelineInput): PipelineView {
  const planOn = i.config.roles.plan;
  const cardFor = new Map<string, Card>();
  for (const c of i.cards) if (c.run_id && !cardFor.has(c.run_id)) cardFor.set(c.run_id, c);

  const issueItem = (issue: Issue, held: string | null): PipelineItem => {
    const item: PipelineItem = { issue: issue.id, title: issue.title, url: issue.url, run: null, role: null, pr: null, held, at: null };
    if (held != null && held === waitsFor(issue)) item.waitsOn = issue.blockedBy?.length ? { ids: issue.blockedBy, sub: false } : { ids: issue.openChildren!, sub: true };
    return item;
  };
  const runItem = (r: Run, at = r.started_at): PipelineItem => {
    const card = cardFor.get(r.id);
    const held = card && BLOCKING.includes(card.kind) ? `waits for you: ${firstLine(card.question)}` : null;
    return { issue: r.issue, title: r.title, url: r.url, run: r.id, role: r.role, pr: r.pr, held, at };
  };

  // Not started: what the plan would start (in a dry run, held until it goes live) and what waits,
  // without what already has a run (it is in a later stage, and in one list only).
  const toPlan = new Set(i.plan?.planning ?? []);
  const started = new Set(i.live.map((r) => r.issue));
  const queued: Array<{ issue: Issue; held: string | null }> = [
    ...(i.plan?.start ?? []).map((issue) => ({ issue, held: i.mode === "dry" ? "off until the project is live" : null })),
    ...(i.plan?.waiting ?? []).filter((w) => waitNowKind(w) !== "run").map((w) => ({ issue: w.issue, held: w.reason })),
  ].filter((q) => !started.has(q.issue.id));
  const waiting = queued.filter((q) => !toPlan.has(q.issue.id)).map((q) => issueItem(q.issue, q.held));

  const planning: PipelineItem[] = [];
  const building: PipelineItem[] = [];
  const reviewing: PipelineItem[] = [];
  const lined = new Map((i.line ?? []).filter((x) => x.place != null).map((x) => [x.run, x]));
  const inLine: PipelineItem[] = [];
  for (const r of i.live) {
    const place = lined.get(r.id);
    if (place) inLine.push({ ...runItem(r), held: null, line: place.text });
    else if (r.role === PLANNER && planOn) planning.push(runItem(r));
    else if (REVIEWING.includes(r.role) || r.status === "checking") reviewing.push(runItem(r));
    else building.push(runItem(r));
  }
  if (planOn) {
    planning.unshift(...queued.filter((q) => toPlan.has(q.issue.id)).map((q) => issueItem(q.issue, q.held)));
    // A plan written and waiting for the owner to say build it stays here until they answer.
    for (const c of i.cards.filter((c) => c.kind === "plan" && c.run)) {
      const r = c.run!;
      planning.push({ issue: r.issue, title: r.title, url: r.url, run: r.id, role: r.role, pr: null, held: "waits for you: build it?", at: c.ts });
    }
  }

  // Parked on the project's own work by shogun-flow or triage: it waits where it would start, saying what for.
  const listed = new Set([...started, ...queued.map((q) => q.issue.id)]);
  for (const p of (i.parks ?? []).filter((p) => p.auto && !listed.has(p.issue))) {
    const item: PipelineItem = { issue: p.issue, title: p.title ?? issueRef(p.issue), url: p.url ?? "", run: null, role: null, pr: null, held: p.line, at: p.since, parked: true, ...(p.probe.kind === "work" ? { waitsOn: { ids: [p.probe.issue], sub: false } } : {}) };
    (p.back === "plan" && planOn ? planning : waiting).push(item);
  }

  // A pull request with a live run on it (a ci-fixer on red checks) is still being worked on.
  const working = new Set(i.live.map((r) => r.pr).filter((pr) => pr != null));
  const ready = [...inLine.sort((a, b) => lined.get(a.run!)!.place! - lined.get(b.run!)!.place!), ...byPr(i.handed).filter((r) => !working.has(r.pr!)).map((r) => ({ ...runItem(r, r.ended_at ?? r.started_at), held: null }))];
  const week = byPr(i.merged)
    .filter((r) => r.merged_at != null && r.merged_at >= i.now - 7 * DAY)
    .sort((a, b) => b.merged_at! - a.merged_at!)
    .map((r): PipelineItem => ({ ...runItem(r, r.merged_at!), held: null }));
  // While deploys are followed a merge whose deploy went live moves on to live, at the time it went live; the others
  // wait in merged for their deploy, and one whose deploy failed is held there (its card asks the owner).
  const ship = (x: PipelineItem) => (x.pr != null ? i.shipped?.get(x.pr) : undefined);
  const live = i.shipped
    ? week
        .filter((x) => ship(x)?.state === "live")
        .map((x) => ({ ...x, at: ship(x)!.liveAt ?? x.at, mergedAt: x.at! }))
        .sort((a, b) => b.at! - a.at!)
    : [];
  const merged = i.shipped ? week.filter((x) => ship(x)?.state !== "live").map((x) => (ship(x)?.state === "failed" ? { ...x, held: "deploy failed" } : x)) : week;
  const own = new Set(i.autoMerged ?? []);
  const autoOf = (items: PipelineItem[]) => items.filter((m) => m.pr != null && own.has(m.pr)).length;
  const dayOf = (items: PipelineItem[]) => items.filter((m) => m.at! >= i.now - DAY).length;
  // The week's figures are the last stage's: live's while deploys are followed, counted over its own items.
  const last = i.shipped ? live : merged;
  const auto = autoOf(last);
  const window = mergedWindow(i.since ?? null, i.now);
  const today = coversAll(1, i.since ?? null, i.now) ? null : dayOf(last);
  // What merged's merges wait for while deploys are followed, in the deploy's words: `1 deploying · 2 waiting for a deploy`.
  const toShip = () => {
    const deploying = merged.filter((x) => ship(x)?.state === "deploying").length;
    const waiting = merged.filter((x) => !x.held).length - deploying;
    return [deploying ? `${deploying} deploying` : "", waiting ? `${waiting} waiting for a deploy` : ""].filter(Boolean).join(" · ");
  };

  // An issue that waits for issues on no stage is stuck: nothing moves it until the owner queues them.
  const onTheWay = new Set([...waiting, ...planning, ...building, ...reviewing, ...ready].map((x) => x.issue));
  for (const x of [...waiting, ...planning].filter((x) => !x.run && x.waitsOn)) {
    const still = x.waitsOn!.ids.filter((id) => !onTheWay.has(id));
    if (!still.length) continue;
    x.stuck = still;
    x.held = stuckReason(still, x.waitsOn!.sub);
  }

  const stage = (key: StageKey, items: PipelineItem[], moving: (n: number) => string, empty = EMPTY[key]): PipelineStage => {
    const held = items.filter((x) => x.held);
    const state = !items.length ? "empty" : held.length === items.length ? "held" : "moving";
    // The reason most of them share says why the stage is held.
    const reasons = new Map<string, number>();
    for (const x of held) reasons.set(x.held!, (reasons.get(x.held!) ?? 0) + 1);
    const top = [...reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const detail = !items.length ? empty : state === "held" ? (reasons.size === 1 ? top! : `${held.length} held, mostly: ${top}`) : `${moving(items.length - held.length)}${held.length ? ` · ${held.length} held${reasons.size === 1 ? `: ${top}` : ""}` : ""}`;
    return { key, count: items.length, detail, state, items };
  };
  const stages = [
    stage("waiting", waiting, (n) => `${count(n, "issue")} ${i.mode === "live" ? "starting" : "would start"}`),
    ...(planOn ? [stage("planning", planning, (n) => `${count(n, "plan")} being written`)] : []),
    stage("building", building, (n) => `${count(n, "builder")} at work`),
    stage("reviewing", reviewing, (n) => `${n} in review or checks`),
    stage("ready", ready, (n) => [inLine.length ? `${inLine.length} in line` : "", n > inLine.length ? `${n - inLine.length} ${i.config.merge.auto ? "kept for you" : "for you to merge"}` : ""].filter(Boolean).join(" · ")),
    ...(i.shipped
      ? [stage("merged", merged, toShip, "nothing waiting to go live"), stage("live", live, () => mergedLine(today, auto, window))]
      : [stage("merged", merged, () => mergedLine(today, auto, window))]),
  ];
  Object.assign(stages.at(-1)!, { window, figures: { day: today, auto } });
  // Every merge of the week, live or not, by when it merged.
  return { stages, merged: { day: dayOf(week), week: week.length, auto: autoOf(week) } };
}

const EMPTY: Record<StageKey, string> = {
  waiting: "nothing ready to start",
  planning: "nothing to plan",
  building: "no builder at work",
  reviewing: "nothing under review",
  ready: "nothing to merge",
  merged: "nothing merged",
  live: "nothing live this week",
};
