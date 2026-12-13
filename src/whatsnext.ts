// What's next (pure): the page where the owner talks to the product manager and sees its suggestions.
// `whatsNextView` is the page: the goal, the open suggestions with the issue's title and the move in
// plain words, what is being worked on now (one line per live run on an issue, with its stage in the
// pipeline's words) and what is lined up (queued to build in the order the dispatcher would start
// them, queued to plan, the next list in rank order), each with what it waits for.
// `pmBrief` is what the product manager's chat session is told when it starts: the goal, the open
// issues as the daemon knows them through `Tracker.open()` (so GitHub and Linear read alike) and the
// suggestions already open. It lives outside the core because it reads the issues audit.
import { type AuditIssue, parkedAs, type ParkedLabels } from "./audit.ts";
import { type DispatchPlan, placeHeld, thenWords, type Waiting, waitNowKind } from "./core/dispatcher.ts";
import type { HrView } from "./core/hr.ts";
import { issueRef, SCHEDULED } from "./core/outcome.ts";
import type { ParkView } from "./core/park.ts";
import { AUTO_ACCEPT_MS, decidedText, fileRefusal, HARMLESS, type IssueProposal, type Move, moveLine, moveWords, suggestionsText } from "./core/proposals.ts";
import type { Card, Issue, Run } from "./core/types.ts";
import type { PipelineItem, PipelineView } from "./pipeline.ts";

/** How much of each issue's body the product manager is told. */
export const BODY_CHARS = 400;
/** The issues the product manager is told at most; the rest are counted. */
export const BRIEF_ISSUES = 150;

/** One open suggestion, as the page shows it. */
export interface Suggestion {
  card: number;
  issue: string;
  /** The issue's title, as the tracker has it, or the ref when the tracker did not answer. */
  title: string;
  url: string | null;
  move: Move;
  /** The move in a few plain words: `build it now`, `line it up next, at 2`. */
  line: string;
  /** The move in words with the issue named: `queue #10 to build` (`moveWords`). */
  what: string;
  why: string;
  /** For a new issue (`file`): the full body as the product manager wrote it, so the owner can read all of it and decide here; null for a move on an existing issue, where `why` is the whole rationale. */
  body: string | null;
  ts: number;
  /** When it is accepted on its own (a move to next or later), or null: it waits for the click. */
  autoAt: number | null;
  /** A new issue (`file`, `issue` empty) that cannot be filed as proposed: why, on the card; null otherwise. */
  refused: string | null;
}

/** An issue lined up, as one line. */
export interface LinedUpIssue {
  id: string;
  title: string;
  url: string;
  /** What it waits for, in the dispatcher's words (`waits for #379`, `waits for the db lane (#41)`), `next free place` when only a place; null when the next pass takes it. */
  waits: string | null;
}

/** Where a live run is, in the pipeline's words: the key names its chip (`now:<stage>`), `NOW_WORDS` what each says. */
export type NowStage = "planning" | "building" | "reviewing" | "checks" | "fixing" | "line";

export const NOW_WORDS: Record<NowStage, string> = {
  planning: "writing up",
  building: "building",
  reviewing: "reviewing",
  checks: "waiting on checks",
  fixing: "fixing checks",
  line: "in the merge line",
};

/** One live run on an issue, as the page's "now" block shows it. */
export interface NowItem {
  issue: string;
  title: string;
  url: string;
  run: string;
  role: string;
  stage: NowStage;
  /** The stage in words: `building`, `waiting on checks`, `in the merge line at place 2`. */
  word: string;
  /** Its place in the merge line, when it is in it. */
  place: number | null;
  /** When the run started: how long it has been at it. */
  since: number;
  /** What holds it on the owner (`waits for you: which port?`), or null. */
  held: string | null;
}

export interface LinedUp {
  build: LinedUpIssue[];
  plan: LinedUpIssue[];
  /** The next list in the owner's rank order. */
  next: LinedUpIssue[];
}

/** `GET /api/p/:project/whats-next`, as the board's `WhatsNextData`. */
export interface WhatsNextView {
  goal: string;
  /** The product-manager role: whether the project has it, and whether it runs on its schedule. */
  role: { exists: boolean; on: boolean };
  suggestions: Suggestion[];
  /** What is being worked on now: one line per live run on an issue, in the pipeline's order. */
  now: NowItem[];
  /** Null when the issues could not be read; `error` says why. */
  linedUp: LinedUp | null;
  error: string | null;
  chat: HrView;
}

export interface WhatsNextInput {
  goal: string;
  role: { exists: boolean; on: boolean };
  proposals: Array<{ card: Pick<Card, "id" | "ts" | "question">; proposal: IssueProposal }>;
  /** The audit's issues, or null when the tracker did not answer. */
  issues: AuditIssue[] | null;
  /** The next list's ids in rank order, when the tracker has one. */
  next: string[] | null;
  /** The pipeline view, for where each live run is and why each queued issue waits; null before the first dispatch pass. */
  pipeline?: PipelineView | null;
  /** The project's live runs. */
  live?: LiveRun[];
  /** The latest dispatch plan, for an issue the pipeline does not list yet. */
  plan?: Pick<DispatchPlan, "start" | "waiting" | "free" | "held"> | null;
  /** The parked issues. */
  parks?: ParkView[];
  error: string | null;
  chat: HrView;
}

type LiveRun = Pick<Run, "id" | "issue" | "title" | "url" | "role" | "status" | "started_at">;

/** What a lined-up row says while only a place holds it. */
export const NEXT_FREE = "next free place";
/** A place-held reason says `next free place`, with what follows the plan when there is something (`next free place (then waits for #2)`). */
const placeOr = (w: Pick<Waiting, "reason" | "wait">): string => {
  if (!placeHeld(w)) return w.reason;
  const after = w.wait ? thenWords(w.wait.then) : null;
  return after ? `${NEXT_FREE} (then ${after})` : NEXT_FREE;
};

/**
 * What a queued issue waits for, in the words Planning uses: the pipeline's hold on it (a stuck one named as
 * such), else the dispatcher's reason, else the audit's blockers, else its park; `next free place` when only
 * a place holds it, and null when the next pass takes it.
 */
function waitOf(i: AuditIssue, item: PipelineItem | undefined, plan: WhatsNextInput["plan"], park: ParkView | undefined): string | null {
  const own = plan?.waiting.find((w) => w.issue.id === i.id && waitNowKind(w) !== "run");
  if (item) return item.held ? placeOr(own?.reason === item.held ? own : { reason: item.held }) : null;
  if (own) return placeOr(own);
  if (plan?.start.some((s) => s.id === i.id)) return null;
  if (i.waits) return i.waits;
  if (park) return park.line;
  if (plan?.held) return plan.held;
  if (plan && plan.free - plan.start.length <= 0) return NEXT_FREE;
  return null;
}

/** Where the pipeline put a live run: its stage, its item there and its place in the merge line. */
interface Placed {
  stage: string;
  item: PipelineItem;
  place: number | null;
}

/** The stage a live run is in, in the words every surface shares. */
function nowOf(r: LiveRun, where: Placed | undefined): Pick<NowItem, "stage" | "word" | "place"> {
  if (where?.place != null) return { stage: "line", word: `${NOW_WORDS.line} at place ${where.place}`, place: where.place };
  const stage: NowStage = where?.stage === "planning" || r.role === "planner" ? "planning" : r.status === "checking" ? "checks" : r.role === "ci-fixer" ? "fixing" : where?.stage === "reviewing" || r.role === "reviewer" ? "reviewing" : "building";
  return { stage, word: NOW_WORDS[stage], place: null };
}

/** The live runs on an issue (never a role on a schedule), in the pipeline's order: planning, building, reviewing, the merge line. */
export function nowView(pipeline: PipelineView | null | undefined, live: LiveRun[]): NowItem[] {
  const where = new Map<string, Placed>();
  const order = new Map<string, number>();
  for (const s of pipeline?.stages ?? []) {
    let place = 0;
    for (const x of s.items) {
      if (!x.run || where.has(x.run)) continue;
      where.set(x.run, { stage: s.key, item: x, place: s.key === "ready" && x.line != null ? ++place : null });
      order.set(x.run, order.size);
    }
  }
  return live
    .filter((r) => r.issue && !r.issue.startsWith(SCHEDULED))
    .map((r): NowItem => {
      const w = where.get(r.id);
      return { issue: r.issue, title: r.title, url: r.url, run: r.id, role: r.role, ...nowOf(r, w), since: r.started_at, held: w?.item.held ?? null };
    })
    .sort((a, b) => (order.get(a.run) ?? Infinity) - (order.get(b.run) ?? Infinity) || a.since - b.since);
}

/** A card's title from its first line (`#12 Fix the checkout`), when the tracker did not answer. */
function titleOf(card: Pick<Card, "question">, issue: string): string {
  const first = card.question.split("\n")[0] ?? "";
  const ref = issueRef(issue);
  return first.startsWith(`${ref} `) ? first.slice(ref.length + 1) : ref;
}

export function whatsNextView(input: WhatsNextInput): WhatsNextView {
  const byId = new Map((input.issues ?? []).map((i) => [i.id, i]));
  const suggestions = input.proposals.map(({ card, proposal: p }): Suggestion => {
    const issue = byId.get(p.issue);
    // A new issue has no issue yet: its title is the proposal's, its why the body's first lines.
    const title = p.move === "file" ? (p.title ?? "").trim() || "(no title)" : (issue?.title ?? titleOf(card, p.issue));
    return { card: card.id, issue: p.issue, title, url: issue?.url ?? null, move: p.move, line: moveLine(p), what: p.what || moveWords(p), why: p.why, body: p.move === "file" ? (p.body?.trim() || null) : null, ts: card.ts, autoAt: HARMLESS.includes(p.move) ? card.ts + AUTO_ACCEPT_MS : null, refused: fileRefusal(p) };
  });
  // The pipeline's queued items, in the order the dispatcher would start them: what starts first, then what waits.
  const queued = new Map<string, { item: PipelineItem; order: number }>();
  for (const s of input.pipeline?.stages ?? []) {
    if (s.key !== "waiting" && s.key !== "planning") continue;
    for (const x of s.items) if (!x.run && !queued.has(x.issue)) queued.set(x.issue, { item: x, order: queued.size });
  }
  const parks = new Map((input.parks ?? []).map((p) => [p.issue, p]));
  const line = (i: AuditIssue): LinedUpIssue => ({ id: i.id, title: i.title, url: i.url, waits: waitOf(i, queued.get(i.id)?.item, input.plan ?? null, parks.get(i.id)) });
  // An issue on the next list waits for the pull, not for a place: only its own blockers or its park are said.
  const nextLine = (i: AuditIssue): LinedUpIssue => ({ id: i.id, title: i.title, url: i.url, waits: i.waits ?? parks.get(i.id)?.line ?? null });
  const inOrder = (a: AuditIssue, b: AuditIssue) => (queued.get(a.id)?.order ?? Infinity) - (queued.get(b.id)?.order ?? Infinity);
  const issues = input.issues;
  const linedUp = issues
    ? {
        build: issues.filter((i) => i.state === "ready").sort(inOrder).map(line),
        plan: issues.filter((i) => i.state === "plan").sort(inOrder).map(line),
        next: (input.next ?? issues.filter((i) => i.state === "next").map((i) => i.id)).flatMap((id) => (byId.get(id)?.state === "next" ? [nextLine(byId.get(id)!)] : [])),
      }
    : null;
  return { goal: input.goal, role: input.role, suggestions, now: nowView(input.pipeline, input.live ?? []), linedUp, error: input.error, chat: input.chat };
}

/** Where an issue stands, in the words the product manager's brief and `shogun-issue list` say it. */
export const STATE_WORDS: Record<AuditIssue["state"], string> = {
  ready: "queued to build",
  plan: "queued to plan",
  working: "being built now",
  review: "in review",
  skipped: "skipped (a skip label)",
  next: "on the next list",
  open: "not queued",
};

/** An issue an accepted move already set aside (`parkedAs`): decided, not waiting to be sorted. */
export const PARKED_WORDS: Record<"later" | "wont-do", string> = {
  later: "set aside for later (already decided: leave it)",
  "wont-do": "marked won't do (already decided: leave it)",
};

/** Where an issue stands in words: what queues or holds it first, then a move that set it aside, else not queued. */
export function standsWords(state: AuditIssue["state"], parked: "later" | "wont-do" | null): string {
  return state === "open" && parked ? PARKED_WORDS[parked] : STATE_WORDS[state];
}

const FLAG_WORDS: Record<AuditIssue["flags"][number], string> = { "no-done-when": "says nothing about when it is done", large: "looks larger than one pull request", parent: "has sub-issues" };

/** The issue's body on one line, cut to `BODY_CHARS`. */
function excerpt(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (!flat) return "(no description)";
  return flat.length > BODY_CHARS ? `${flat.slice(0, BODY_CHARS - 1)}…` : flat;
}

/** `{{filing}}`: whether a new issue the product manager proposes can be filed from here (`Tracker.create`). */
export const FILING_WORDS = {
  can: "Accepting a proposed new issue files it on the tracker as you wrote it: never say you cannot open an issue, propose it.",
  cannot: "This tracker cannot file an issue from here: do not propose a new issue. Write it out in the chat (a title, the what and why, a Done when: line) for the owner to file by hand.",
};

/**
 * What the product manager's prompt is filled with: `{{goal}}`, `{{issues}}` (each open issue: its ref and
 * title, where it stands, its labels or state, what could stall it, and the start of its body),
 * `{{suggestions}}` (the ones open now, which it does not propose again), `{{decided}}` (what was accepted
 * or declined lately, `decidedText`, which it does not propose again either) and `{{filing}}` (whether a new
 * issue it proposes can be filed from here). An issue an accepted move set aside (`parked`: the tracker's
 * later and won't-do labels or states) stands as that, not as not queued.
 */
export function pmBrief(o: { goal: string; issues: Issue[]; audit: AuditIssue[]; next: string[]; proposals: IssueProposal[]; canFile: boolean; parked?: ParkedLabels; decided?: string }): { goal: string; issues: string; suggestions: string; decided: string; filing: string } {
  const audit = new Map(o.audit.map((i) => [i.id, i]));
  const rank = new Map(o.next.map((id, i) => [id, i + 1]));
  const shown = o.issues.slice(0, BRIEF_ISSUES);
  const lines = shown.map((i) => {
    const a = audit.get(i.id);
    const state = a ? (a.state === "next" && rank.has(i.id) ? `on the next list at ${rank.get(i.id)}` : standsWords(a.state, parkedAs(i, o.parked ?? {}))) : "not queued";
    const facts = [state, i.state ? `state: ${i.state}` : "", i.labels.length ? `labels: ${i.labels.join(", ")}` : "", ...(a?.flags ?? []).map((f) => FLAG_WORDS[f]), a?.waits ?? ""].filter(Boolean);
    return `- ${issueRef(i.id)} ${i.title}\n  ${facts.join(" · ")}\n  ${excerpt(i.body)}`;
  });
  const more = o.issues.length - shown.length;
  const issues = lines.length ? `${lines.join("\n")}${more > 0 ? `\n\n${more} more open issues are not shown.` : ""}` : "(no open issues)";
  const suggestions = suggestionsText(o.proposals);
  return { goal: o.goal || "(no goal yet)", issues, suggestions, decided: o.decided ?? decidedText([]), filing: o.canFile ? FILING_WORDS.can : FILING_WORDS.cannot };
}
