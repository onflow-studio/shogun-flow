// Now (SPEC "Now"), pure: the board of issues an agent has in hand, in four columns from each project's pipeline, the
// overview's live runs and open cards. What is queued and waits for an agent is Next's (`queuedOnly`). `NowView.tsx` draws it; `IssuePanel.tsx` reads one issue's state with the same rules.

import type { StageKey } from "../pipeline.ts";
import type { BoardCard, PipelineItem, PipelineView, Run } from "./api.ts";
import { issueRef } from "./api.ts";

/** An issue's steps on its way, in their order: the pipeline's stages but merged and live. The issue panel's track. */
export type ColumnKey = Exclude<StageKey, "merged" | "live">;
export const TRACK: Array<{ key: ColumnKey; name: string }> = [
  { key: "planning", name: "Writing up" },
  { key: "waiting", name: "Queued" },
  { key: "building", name: "Building" },
  { key: "reviewing", name: "Review" },
  { key: "ready", name: "To merge" },
];
/** Now's columns: the steps an agent works in. Queued is Next's list, not a column here. */
export const COLUMNS = TRACK.filter((c) => c.key !== "waiting");

/**
 * Whether an issue on a stage only waits for an agent, so it is Next's and not Now's: one queued to build, or
 * queued to be written up with no planner on it yet (no run).
 */
export function queuedOnly(stage: StageKey, item: Pick<PipelineItem, "run">): boolean {
  return stage === "waiting" || (stage === "planning" && !item.run);
}

/** A column shows this many cards, then `N more`. */
export const SHOW = 6;

/** The parent an issue is a part of: its title and how many open parts it has. */
export interface ParentOf {
  issue: string;
  title: string;
  total: number;
}

/** What one card says beyond its title. */
export interface NowState {
  /** An open card on its run (or on the issue): it needs the owner. */
  card: BoardCard | null;
  /** The card's first sentence, the summary under the title. */
  summary: string | null;
  /** What the owner must do, after `needs you · `. */
  verb: string | null;
  /** A live run not idle on it: the light. */
  live: Run | null;
  /** The role shown with its hue: the live run's, or the paused one's. */
  role: string | null;
  /** `waiting for checks`, `at work`, `paused`. */
  doing: string | null;
  /** The issues it waits for (`⏸ after …`). */
  after: string[] | null;
  /** Any other hold worth a muted line (a label, a lane, the usage limit); never the cap. */
  hold: string | null;
}

export interface NowCard {
  project: string;
  issue: string;
  title: string;
  stage: ColumnKey;
  item: PipelineItem;
  state: NowState;
  parent: ParentOf | null;
  /** 0 needs the owner, 1 an agent on it, 2 the rest. */
  rank: number;
}

export interface NowGroup {
  /** The parent the cards are parts of; null for cards on their own. */
  parent: ParentOf | null;
  /** How many of its parts the column holds (all of them, folded or not). */
  inColumn: number;
  cards: NowCard[];
}

export interface NowColumn {
  key: ColumnKey;
  name: string;
  /** Every card in the column, best first, groups kept together. */
  cards: NowCard[];
}

/** A hold that only means the issue waits for a place: said once on Queued's header, never on a row. */
export function placeOnly(held: string | null): boolean {
  return !!held && /^the (machine's )?cap of \d+ is reached$/.test(held);
}

/** An issue the owner does themselves: not a card on Now. */
export function humanTask(item: Pick<PipelineItem, "held">): boolean {
  return !!item.held && /^labelled .*\bhuman task\b/i.test(item.held);
}

/** The card's first sentence: on a card without a run its first line names the issue and is left out. */
export function firstSentence(card: Pick<BoardCard, "question" | "run_id">): string {
  const lines = card.question.split("\n").map((l) => l.trim()).filter(Boolean);
  const text = (card.run_id == null && lines.length > 1 ? lines.slice(1) : lines).join(" ").replace(/\s*<?https?:\/\/\S+/g, "").trim();
  const m = /^(.+?[.?!])(\s|$)/.exec(text);
  return (m ? m[1]! : text).trim();
}

/** What the owner does with a card, in the board's words. */
export function needsVerb(kind: BoardCard["kind"], stage: ColumnKey | null): string {
  if (kind === "permission") return "allow or deny";
  if (kind === "report") return stage === "ready" ? "decide on the merge" : "read the report";
  if (kind === "plan") return "decide on the plan";
  if (kind === "stuck" || kind === "proposal") return "decide";
  return "answer the agent";
}

/** The inbox button's words for a card. */
export function inboxButton(verb: string): string {
  return verb.startsWith("decide") || verb === "read the report" ? "Decide in the inbox" : "Answer in the inbox";
}

/** One card's state from its pipeline item, the live runs and the open cards. */
export function stateOf(project: string, item: PipelineItem, stage: ColumnKey | null, runs: Run[], cards: BoardCard[]): NowState {
  const card = (item.run ? cards.find((c) => c.project === project && c.run_id === item.run) : undefined) ?? cards.find((c) => c.project === project && c.run_id == null && c.issue === item.issue) ?? null;
  const run = item.run ? (runs.find((r) => r.id === item.run) ?? null) : null;
  const live = run && run.status !== "idle" ? run : null;
  const after = item.waitsOn && !item.waitsOn.sub ? item.waitsOn.ids : null;
  const hold = !card && !live && !after && item.held && !placeOnly(item.held) && !/^waits for you/.test(item.held) && !item.held.startsWith("waits for its sub-issues") ? item.held : null;
  if (card) {
    const verb = needsVerb(card.kind, stage);
    return { card, summary: firstSentence(card) || null, verb, live: null, role: item.role ?? run?.role ?? null, doing: item.role || run ? "paused" : null, after, hold: null };
  }
  if (live) return { card: null, summary: null, verb: null, live, role: live.role, doing: live.status === "checking" ? "waiting for checks" : "at work", after: null, hold: null };
  return { card: null, summary: null, verb: null, live: null, role: null, doing: null, after, hold };
}

/** The ids `query` keeps: a card matches by its ref (`#42`, `42`, `WID-12`) or by words of its title. */
export function matches(card: Pick<NowCard, "issue" | "title">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const ref = issueRef(card.issue).toLowerCase();
  return ref.includes(q) || card.issue.toLowerCase().includes(q.replace(/^#/, "")) || card.title.toLowerCase().includes(q);
}

export interface BoardInput {
  /** Each project's pipeline, in the owner's order. */
  pipelines: Array<{ project: string; view: PipelineView }>;
  runs: Run[];
  cards: BoardCard[];
  query?: string;
}

/** The four columns: what only waits for an agent, parents and the owner's own tasks left out, each column's cards best first, a parent's parts kept together. */
export function nowBoard({ pipelines, runs, cards, query = "" }: BoardInput): NowColumn[] {
  const parents = new Map<string, ParentOf>();
  for (const { project, view } of pipelines)
    for (const s of view.stages)
      for (const x of s.items) if (x.waitsOn?.sub) for (const id of x.waitsOn.ids) parents.set(`${project}|${id}`, { issue: x.issue, title: x.title, total: x.waitsOn.ids.length });
  return COLUMNS.map(({ key, name }) => {
    const all: NowCard[] = [];
    for (const { project, view } of pipelines) {
      const stage = view.stages.find((s) => s.key === key);
      for (const item of stage?.items ?? []) {
        if (queuedOnly(key, item) || item.waitsOn?.sub || humanTask(item)) continue;
        const state = stateOf(project, item, key, runs, cards);
        const card: NowCard = { project, issue: item.issue, title: item.title, stage: key, item, state, parent: parents.get(`${project}|${item.issue}`) ?? null, rank: state.card ? 0 : state.live ? 1 : 2 };
        if (matches(card, query)) all.push(card);
      }
    }
    return { key, name, cards: ordered(all) };
  });
}

const groupKey = (c: NowCard) => (c.parent ? `${c.project}|${c.parent.issue}` : `${c.project}|#${c.issue}`);

/** Best first; a parent's parts stay together, the group rising with its best card; otherwise the column's own order. */
export function ordered(cards: NowCard[]): NowCard[] {
  const units = new Map<string, { best: number; at: number; cards: NowCard[] }>();
  cards.forEach((c, at) => {
    const k = groupKey(c);
    const u = units.get(k) ?? { best: 3, at, cards: [] };
    u.best = Math.min(u.best, c.rank);
    u.cards.push(c);
    units.set(k, u);
  });
  return [...units.values()].sort((a, b) => a.best - b.best || a.at - b.at).flatMap((u) => u.cards.map((c, i) => ({ c, i })).sort((a, b) => a.c.rank - b.c.rank || a.i - b.i).map((x) => x.c));
}

/** The cards shown, cut into groups under their parent's heading: the first `SHOW` unless the column is open. */
export function groups(column: NowColumn, open: boolean): NowGroup[] {
  const shown = open ? column.cards : column.cards.slice(0, SHOW);
  const out: NowGroup[] = [];
  for (const c of shown) {
    const last = out.at(-1);
    if (last && c.parent && last.parent && groupKey(last.cards[0]!) === groupKey(c)) last.cards.push(c);
    else out.push({ parent: c.parent, inColumn: c.parent ? column.cards.filter((x) => groupKey(x) === groupKey(c)).length : 1, cards: [c] });
  }
  return out;
}

/** The header's pulse: agents at work, cards waiting for the owner, merges this week; for one project or all. */
export function pulseOf(project: string | null, runs: Run[], cards: BoardCard[], pipelines: Array<{ project: string; view: PipelineView }>): { agents: number; needs: number; merged: number } {
  const mine = <T extends { project: string }>(xs: T[]) => (project ? xs.filter((x) => x.project === project) : xs);
  return {
    agents: mine(runs).filter((r) => r.status !== "idle").length,
    needs: mine(cards).length,
    merged: mine(pipelines).reduce((n, p) => n + p.view.merged.week, 0),
  };
}

/** Queued's header note: how many start at a time; the project's cap, or the machine's across every project. */
export function capNote(cap: number | null | undefined): string | null {
  return cap && cap > 0 ? `${cap} at a time` : null;
}

/** The issue's place on the five-step track: the stage's index, or -1 when it is on none (merged, stopped, backlog). */
export function trackAt(stage: string | null | undefined): number {
  return TRACK.findIndex((c) => c.key === stage);
}

/** The labels the panel shows: the tracker's, without shogun-flow's own (`shogun:*`, the ready and next lists, tiers). */
export function shownLabels(labels: string[]): string[] {
  return [...new Set(labels)].filter((l) => !/^shogun:/i.test(l) && !/^tier:/i.test(l) && !["ready", "next", "later", "wont-do"].includes(l.toLowerCase()));
}

/** "So far": the last five steps that happened, and how many came before them. */
export function panelSteps<T extends { text: string; at: number | null }>(steps: T[], keep = 5): { steps: T[]; earlier: number } {
  const real = steps.filter((s) => s.text !== "…" && s.at != null);
  const shown = real.slice(-keep);
  return { steps: shown, earlier: real.length - shown.length };
}
