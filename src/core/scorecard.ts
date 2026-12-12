// The scorecard (pure): whether the work reaches the owner less and moves faster, per day and over a
// week, for one project or the machine. It reads only what the database already keeps: the cards
// (who settled each, how long it waited), the runs, the events that mark a pull request's life
// (`pr`, `pr.merged`, the checks' waits) and the machine's samples (the machine's count against the
// machine's cap, each project's places against its own). Nothing is measured for it.
//
// What is approximate is said where it is computed, and gathered in `APPROXIMATE` for the board.
import { OWNER_WAITS, type CardKind } from "./types.ts";

/** The days a scorecard covers, today included. */
export const SCORE_DAYS = 7;
/** How far back the pull requests' events are read, so one merged this week knows when it was opened. */
export const SCORE_LOOKBACK_MS = 30 * 86_400_000;

/** The card kinds counted: what the inbox shows. The product manager's suggestions and the owner's own tasks are neither questions nor settled by anyone. */
export const SCORE_KINDS: CardKind[] = ["ask", "blocked", "report", "failed", "plan", "idle", "permission", "screen", "stuck", "proposal"];

/** The event types the scorecard reads: `Db.eventsOfTypes` is asked for these alone. */
export const SCORE_EVENTS = [
  "pr", "pr.merged", "pr.closed", "pr.red", "pr.green",
  "checks.wait", "checks.rerun", "merge.wait", "merge.update", "merge.updated", "merge.red",
  "review.start", "review.pass", "fix.start", "fix.fresh", "fix.update", "base.red", "nudge",
  "cto.decided", "cto.escalated", "cto.failed", "cto.skipped", "cto.overruled",
  "ask.recommended", "dispatch.held", "dispatch.resumed",
];

/** A pull request's checks start being waited for at these events. */
const CHECKS_OPEN = new Set(["checks.wait", "checks.rerun", "merge.update"]);
/** And the wait is over at the next of these on the same pull request: the checks said green or red, or it merged or closed. */
const CHECKS_CLOSE = new Set(["review.start", "review.pass", "fix.start", "fix.fresh", "fix.update", "pr.red", "pr.merged", "pr.closed", "merge.updated", "merge.red", "base.red", "nudge"]);

/** What the board says under the table: each figure that is an estimate, and why. */
export const APPROXIMATE = [
  "A card counts on the day it opened; its wait on the day it was answered.",
  "A card the daemon closed (its issue moved on, its pull request merged) may have sat in the inbox first: it counts as settled without you.",
  "A report closed as merged counts as yours only when you merged its pull request from the board.",
  "The wait for you starts when the card opened, so it includes the time triage and the CTO read it.",
  "A pull request is opened at the first time a run reported it, and merged when the daemon saw it merged.",
  "Waiting on checks is the time between the daemon starting to wait for a pull request's checks and its next step on it, read every monitor pass (about a minute).",
  "Places used are sampled every 30 seconds; time at a cap is the share of samples at or over it: the machine's count against the machine's cap, each project's places against its own cap (dispatch.maxAgents as it is set now, never more than the machine's).",
  "A project's time at its cap is empty for the days sampled before each project's places were kept.",
];

export type Settler = "owner" | "triage" | "cto" | "rule" | "daemon";

export interface ScoreCard {
  project: string;
  kind: string;
  ts: number;
  status: string;
  answer: string | null;
  answered_at: number | null;
  triage: string | null;
  pattern: string | null;
  /** The CTO's verdict on the card, and whether the owner overruled it. */
  cto: { verdict: string; overruled?: unknown } | null;
  run_id: string | null;
  /** The card's run: when it ended (null while live, or with no run) and its pull request. */
  run_ended_at: number | null;
  run_pr: number | null;
}

export interface ScoreRun {
  project: string;
  role: string;
  status: string;
  started_at: number;
  ended_at: number | null;
}

export interface ScoreEvent {
  project: string;
  ts: number;
  actor: string;
  type: string;
  summary: string;
}

export interface ScoreInput {
  now: number;
  days?: number;
  /** The machine's cap of agents. */
  cap: number;
  cards: ScoreCard[];
  runs: ScoreRun[];
  /** The events of `SCORE_EVENTS`, from `SCORE_LOOKBACK_MS` before the window. */
  events: ScoreEvent[];
  /** Each project's own cap of agents (`dispatch.maxAgents`), for the projects the scorecard is over. */
  caps?: Array<{ project: string; cap: number }>;
  /** The machine's samples in the window; `projects`: the places each project held, where the sample kept them. */
  samples: Array<{ ts: number; agents: number; projects?: Record<string, number> | null }>;
  /** The rules the owner confirmed for triage. */
  rules: Array<{ project: string; kind: string; pattern: string }>;
}

/** One row of the scorecard: a figure per day, oldest first, and over the whole window. */
export interface ScoreRow {
  key: string;
  group: "cards" | "waits" | "cto" | "pull requests" | "runs" | "places";
  label: string;
  /** `n` a count, `ms` a span of time, `share` 0 to 1. */
  unit: "n" | "ms" | "share";
  days: Array<number | null>;
  week: number | null;
  /** Fewer is better (a wait, a card for the owner), more is (a merge), or neither. */
  better?: "less" | "more";
}

export interface Scorecard {
  at: number;
  /** Each day's start (local midnight), oldest first; the last is today. */
  days: number[];
  rows: ScoreRow[];
  approximate: string[];
}

/** The local midnights of the last `days` days, oldest first, and the end of today. */
export function dayStarts(now: number, days = SCORE_DAYS): number[] {
  const out: number[] = [];
  for (let i = days - 1; i >= -1; i--) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    out.push(d.getTime());
  }
  return out;
}

const norm = (s: string | null) => (s ?? "").trim().toLowerCase();

/**
 * Who settled a card: the owner (their answer, their dismissal, their overrule of the CTO), triage,
 * a rule the owner confirmed (triage applying it), the CTO, or the daemon itself (the issue moved on,
 * the pull request merged, a newer run's card took its place). `open` while it waits for the owner,
 * `reading` while triage or the CTO reads it. `ownerMerged`: whether the owner merged the card's
 * pull request from the board.
 */
export function settledBy(c: ScoreCard, rules: ScoreInput["rules"] = [], ownerMerged = false): Settler | "open" | "reading" {
  if (c.status === "pending") return "reading";
  if (c.status === "open") return "open";
  if (c.cto && ["decided", "waits", "note"].includes(c.cto.verdict)) return c.cto.overruled ? "owner" : "cto";
  if (c.triage === "handled") return rules.some((r) => r.project === c.project && r.kind === c.kind && norm(r.pattern) === norm(c.pattern) && norm(c.pattern)) ? "rule" : "triage";
  if (c.status === "dismissed") {
    if (c.triage === "note" || c.triage === "waits") return "triage";
    return c.answer === null ? "owner" : "daemon";
  }
  if (c.answer === "merged by the owner") return "owner";
  if (c.answer === "merged" || c.answer === "closed") return ownerMerged ? "owner" : "daemon";
  if (c.answer === "merged by auto-merge" || c.answer === "handed over again") return "daemon";
  return "owner";
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const worst = (values: number[]): number | null => (values.length ? Math.max(...values) : null);
const prOf = (summary: string): number | null => {
  const m = /pull request #(\d+)/.exec(summary);
  return m ? Number(m[1]) : null;
};

/** One merged pull request's life, from the events that name it. */
export interface PrLife {
  project: string;
  pr: number;
  opened: number | null;
  merged: number | null;
  /** The time spent waiting on checks between opened and merged. */
  checks: number;
}

/**
 * Each pull request's life from its events, oldest first: opened at the first `pr` event a run
 * wrote for it, merged at its `pr.merged`, and the time on checks as the sum of the spans from an
 * event that starts a wait (`checks.wait`, a rerun, an update with the base) to the next event that
 * ends one. A wait still open at the merge ends there; one never ended counts for nothing.
 */
export function prLives(events: ScoreEvent[]): PrLife[] {
  const lives = new Map<string, PrLife & { since: number | null }>();
  for (const e of [...events].sort((a, b) => a.ts - b.ts)) {
    const pr = prOf(e.summary);
    if (pr === null) continue;
    const key = `${e.project}#${pr}`;
    let life = lives.get(key);
    if (!life) lives.set(key, (life = { project: e.project, pr, opened: null, merged: null, checks: 0, since: null }));
    if (life.merged !== null) continue;
    if (e.type === "pr" && life.opened === null) life.opened = e.ts;
    if (CHECKS_OPEN.has(e.type) || (e.type === "merge.wait" && /checks/.test(e.summary))) life.since ??= e.ts;
    else if (CHECKS_CLOSE.has(e.type) && life.since !== null) {
      life.checks += e.ts - life.since;
      life.since = null;
    }
    if (e.type === "pr.merged") life.merged = e.ts;
  }
  return [...lives.values()].map(({ since: _, ...life }) => life);
}

/** The spans dispatch was held by the machine's gate (CPU, load, memory) inside `[from, to)`, per project, from its `dispatch.held` and `dispatch.resumed` events. */
function heldSpans(events: ScoreEvent[], from: number, to: number, now: number): { times: number; ms: number } {
  const since = new Map<string, number>();
  let times = 0;
  let ms = 0;
  const add = (a: number, b: number) => (ms += Math.max(0, Math.min(b, to) - Math.max(a, from)));
  for (const e of events) {
    if (e.type === "dispatch.held") {
      if (e.ts >= from && e.ts < to) times++;
      if (!since.has(e.project)) since.set(e.project, e.ts);
    } else if (e.type === "dispatch.resumed" && since.has(e.project)) {
      add(since.get(e.project)!, e.ts);
      since.delete(e.project);
    }
  }
  for (const start of since.values()) add(start, now);
  return { times, ms };
}

interface Figures {
  reached: Record<string, number>;
  without: Record<Exclude<Settler, "owner">, number>;
  ownerWaits: number[];
  blocked: number[];
  cto: { decided: number; escalated: number; failed: number; skipped: number; overruled: number };
  opened: number;
  merged: number;
  toMerge: number[];
  checks: number;
  checksOf: number;
  started: number;
  failed: number;
  stopped: number;
  peak: number | null;
  mean: number | null;
  atCap: number | null;
  /** Per project: the share of the samples that kept its places where it was at or over its own cap; null with none. */
  atOwnCap: Record<string, number | null>;
  held: { times: number; ms: number };
}

/** Each project's cap as dispatch applies it: its own, never more than the machine's. */
const ownCaps = (input: ScoreInput) => (input.caps ?? []).map((c) => ({ project: c.project, cap: Math.min(c.cap, input.cap) }));

/** Every figure over `[from, to)`. */
function figures(input: ScoreInput, lives: PrLife[], ownerMerges: Set<string>, sorted: ScoreEvent[], from: number, to: number): Figures {
  const within = (t: number | null) => t !== null && t >= from && t < to;
  const f: Figures = { reached: {}, without: { triage: 0, cto: 0, rule: 0, daemon: 0 }, ownerWaits: [], blocked: [], cto: { decided: 0, escalated: 0, failed: 0, skipped: 0, overruled: 0 }, opened: 0, merged: 0, toMerge: [], checks: 0, checksOf: 0, started: 0, failed: 0, stopped: 0, peak: null, mean: null, atCap: null, atOwnCap: {}, held: { times: 0, ms: 0 } };
  for (const c of input.cards) {
    if (!SCORE_KINDS.includes(c.kind as CardKind)) continue;
    // A card another of its kind replaced on the same run is that card: counted once, as the newer one.
    if (c.status === "dismissed" && c.answer === "replaced") continue;
    const who = settledBy(c, input.rules, c.run_pr !== null && ownerMerges.has(`${c.project}#${c.run_pr}`));
    if (within(c.ts)) {
      if (who === "owner" || who === "open") f.reached[c.kind] = (f.reached[c.kind] ?? 0) + 1;
      else if (who !== "reading") f.without[who]++;
    }
    if (c.answered_at !== null && within(c.answered_at)) {
      if (who === "owner") f.ownerWaits.push(c.answered_at - c.ts);
      // A run sat blocked on a card that only an answer closes, from the card to its answer or the run's end, whichever came first.
      if (c.run_id && OWNER_WAITS.includes(c.kind as CardKind) && (c.run_ended_at === null || c.run_ended_at > c.ts)) f.blocked.push(Math.min(c.answered_at, c.run_ended_at ?? Infinity) - c.ts);
    }
  }
  for (const e of sorted) {
    if (!within(e.ts)) continue;
    if (e.type === "cto.decided") f.cto.decided++;
    else if (e.type === "cto.escalated") f.cto.escalated++;
    else if (e.type === "cto.failed") f.cto.failed++;
    else if (e.type === "cto.skipped") f.cto.skipped++;
    else if (e.type === "cto.overruled") f.cto.overruled++;
    else if (e.type === "ask.recommended") {
      // The planner's recommendation the daemon took after an hour reads on the card as any answer: moved from the owner's count to the daemon's.
      f.without.daemon++;
      if (f.reached.ask) f.reached.ask--;
    }
  }
  for (const life of lives) {
    if (within(life.opened)) f.opened++;
    if (!within(life.merged)) continue;
    f.merged++;
    if (life.opened === null) continue;
    f.toMerge.push(life.merged! - life.opened);
    f.checks += Math.min(life.checks, life.merged! - life.opened);
    f.checksOf += life.merged! - life.opened;
  }
  for (const r of input.runs) {
    if (within(r.started_at)) f.started++;
    if (within(r.ended_at) && r.status === "failed") f.failed++;
    if (within(r.ended_at) && r.status === "stopped") f.stopped++;
  }
  const samples = input.samples.filter((s) => within(s.ts));
  if (samples.length) {
    f.peak = Math.max(...samples.map((s) => s.agents));
    f.mean = samples.reduce((t, s) => t + s.agents, 0) / samples.length;
    f.atCap = samples.filter((s) => s.agents >= input.cap).length / samples.length;
  }
  for (const { project, cap } of ownCaps(input)) {
    const kept = samples.filter((s) => s.projects && project in s.projects);
    f.atOwnCap[project] = kept.length ? kept.filter((s) => s.projects![project]! >= cap).length / kept.length : null;
  }
  f.held = heldSpans(sorted, from, to, input.now);
  return f;
}

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

/**
 * The scorecard: every figure per day over the last `days` days and over the whole window. The
 * input is already scoped: one project's cards, runs and events, or every served project's.
 */
export function scorecard(input: ScoreInput): Scorecard {
  const edges = dayStarts(input.now, input.days ?? SCORE_DAYS);
  const days = edges.slice(0, -1);
  const sorted = [...input.events].sort((a, b) => a.ts - b.ts);
  const lives = prLives(sorted);
  const ownerMerges = new Set(sorted.filter((e) => e.type === "pr.merged" && e.actor === "owner" && prOf(e.summary) !== null).map((e) => `${e.project}#${prOf(e.summary)}`));
  const perDay = days.map((from, i) => figures(input, lives, ownerMerges, sorted, from, edges[i + 1]!));
  const week = figures(input, lives, ownerMerges, sorted, days[0]!, edges.at(-1)!);

  const rows: ScoreRow[] = [];
  const row = (key: string, group: ScoreRow["group"], label: string, unit: ScoreRow["unit"], read: (f: Figures) => number | null, better?: ScoreRow["better"]) => rows.push({ key, group, label, unit, days: perDay.map(read), week: read(week), ...(better ? { better } : {}) });

  row("reached", "cards", "cards that reached you", "n", (f) => sum(f.reached), "less");
  for (const kind of SCORE_KINDS) if (week.reached[kind]) row(`reached.${kind}`, "cards", `· ${kind}`, "n", (f) => f.reached[kind] ?? 0);
  row("without", "cards", "settled without you", "n", (f) => sum(f.without), "more");
  row("without.triage", "cards", "· by triage", "n", (f) => f.without.triage);
  row("without.rule", "cards", "· by a rule you confirmed", "n", (f) => f.without.rule);
  row("without.cto", "cards", "· by the CTO", "n", (f) => f.without.cto);
  row("without.daemon", "cards", "· by shogun-flow itself", "n", (f) => f.without.daemon);

  row("wait.median", "waits", "a card waited for you, median", "ms", (f) => median(f.ownerWaits), "less");
  row("wait.worst", "waits", "a card waited for you, worst", "ms", (f) => worst(f.ownerWaits), "less");
  row("blocked.median", "waits", "a run sat blocked on a card, median", "ms", (f) => median(f.blocked), "less");
  row("blocked.total", "waits", "runs sat blocked on cards, in all", "ms", (f) => (f.blocked.length ? f.blocked.reduce((a, b) => a + b, 0) : null), "less");

  row("cto.decided", "cto", "the CTO decided", "n", (f) => f.cto.decided);
  row("cto.escalated", "cto", "escalated to you", "n", (f) => f.cto.escalated + f.cto.failed);
  row("cto.overruled", "cto", "you overruled", "n", (f) => f.cto.overruled, "less");
  row("cto.rate", "cto", "overrule rate", "share", (f) => (f.cto.decided ? Math.min(1, f.cto.overruled / f.cto.decided) : null), "less");

  row("pr.opened", "pull requests", "opened", "n", (f) => f.opened);
  row("pr.merged", "pull requests", "merged", "n", (f) => f.merged, "more");
  row("pr.time", "pull requests", "opened to merged, median", "ms", (f) => median(f.toMerge), "less");
  row("pr.checks", "pull requests", "of that, waiting on checks", "share", (f) => (f.checksOf ? f.checks / f.checksOf : null), "less");

  row("runs.started", "runs", "started", "n", (f) => f.started);
  row("runs.failed", "runs", "failed", "n", (f) => f.failed, "less");
  row("runs.stopped", "runs", "stopped", "n", (f) => f.stopped);

  row("places.peak", "places", `most places used at once, of ${input.cap}`, "n", (f) => f.peak);
  row("places.cap", "places", `time at the machine's cap of ${input.cap}`, "share", (f) => f.atCap);
  for (const { project, cap } of ownCaps(input)) row(`places.cap.${project}`, "places", `· ${project} at its own cap of ${cap}`, "share", (f) => f.atOwnCap[project] ?? null);
  row("places.held", "places", "times the machine's gate held new starts", "n", (f) => f.held.times, "less");
  row("places.heldFor", "places", "held by the gate for", "ms", (f) => (f.held.ms ? f.held.ms : f.held.times ? 0 : null), "less");

  return { at: input.now, days, rows, approximate: APPROXIMATE };
}

/** A figure in words: `12`, `2 h 10 min`, `38%`, `–` for none. */
export function figureWords(value: number | null, unit: ScoreRow["unit"]): string {
  if (value === null || !Number.isFinite(value)) return "–";
  if (unit === "n") return String(Math.round(value));
  if (unit === "share") return `${Math.round(value * 100)}%`;
  const min = Math.round(value / 60_000);
  if (min < 1) return `${Math.round(value / 1000)} s`;
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
  return `${Math.round(min / 1440)} d`;
}

/**
 * The digest's two lines from a scorecard: today's cards and merges, each beside the daily mean of
 * the six days before it. Empty when nothing happened in the window.
 */
export function scoreLines(card: Scorecard): string[] {
  const of = (key: string) => card.rows.find((r) => r.key === key);
  const today = (key: string) => of(key)?.days.at(-1) ?? null;
  const before = (key: string) => {
    const r = of(key);
    const past = (r?.days.slice(0, -1) ?? []).filter((v): v is number => v !== null);
    return past.length ? past.reduce((a, b) => a + b, 0) / past.length : null;
  };
  const versus = (key: string) => {
    const b = before(key);
    return b === null ? "" : ` (${Math.round(b * 10) / 10} a day before)`;
  };
  if (!(of("reached")?.week || of("without")?.week || of("pr.merged")?.week || of("runs.started")?.week)) return [];
  const without = ["triage", "rule", "cto", "daemon"].map((k) => [k === "daemon" ? "shogun-flow" : k === "cto" ? "the CTO" : k === "rule" ? "a rule" : k, today(`without.${k}`) ?? 0] as const).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`);
  const lines = [`Today: ${today("reached") ?? 0} cards reached you${versus("reached")}, ${today("without") ?? 0} settled without you${without.length ? ` (${without.join(", ")})` : ""}`];
  const wait = today("wait.median");
  const time = today("pr.time");
  lines.push(`${today("pr.merged") ?? 0} merged${versus("pr.merged")}${time !== null ? `, ${figureWords(time, "ms")} from opened to merged` : ""}${wait !== null ? `; a card waited ${figureWords(wait, "ms")} for you` : ""}`);
  return lines;
}
