// The product manager's proposals (pure): the lines its report or its chat turn ends with, each a
// move on one issue the owner accepts or rejects on What's next (a `suggestion` card, never the
// inbox's); nothing moves without a click or a learnt rule. The grammar is fixed so the run manager
// reads it and the role cannot move anything itself:
//
//   PROPOSE build #10: <why>              the issue is queued to build
//   PROPOSE plan #11: <why>               the issue is queued to plan: a planner writes it up first
//   PROPOSE next #12 at 2: <why>          the issue joins the next list at that rank
//   PROPOSE later #13: <why>              the issue waits for a later batch
//   PROPOSE wont-do #14: <why>            the issue is marked as not to be done
//   PROPOSE done #19: <why>               the issue is closed as done: the work is already there
//   PROPOSE human #20: <why>              the issue is the owner's own task: labelled `human task`, no agent takes it
//   PROPOSE duplicate #15 of #9: <why>    the issue is closed as a duplicate, with a comment
//   PROPOSE split #16: <title> | <title>  the owner gets the pieces as a comment, never new issues
//   PROPOSE file: <title>                 a new issue, its body on the lines up to `END PROPOSE`
//   <the what, the why, a Done when: line>   (or up to the next PROPOSE line, or the end)
//   END PROPOSE
//   PROPOSE file and build: <title>       the same, queued to build once filed
//
// A move to next or later is harmless and auto-accepted two hours later unless the owner asked to
// be asked every time; starting work, closing, a duplicate, a split and a new issue wait for the click.
import type { Card, Choice } from "./types.ts";
import { issueRef } from "./outcome.ts";

export type Move = "build" | "plan" | "next" | "later" | "wont-do" | "done" | "human" | "duplicate" | "split" | "file";

/** One proposal as the setting `<project>:hr.proposal:<card>` keeps it, beside HR's own kinds. */
export interface IssueProposal {
  kind: "issue";
  move: Move;
  /** The issue the move is on; empty for `file`: a new issue, not filed until the owner accepts. */
  issue: string;
  /** For `next`: the rank asked for, 1 first; null for the end of the list. */
  rank: number | null;
  /** For `duplicate`: the issue it duplicates. */
  of: string | null;
  /** For `split`: the pieces' titles. */
  titles: string[];
  why: string;
  /** What the move is, in a few words, for events and the card. */
  what: string;
  /** For `file`: the new issue's title, its body as the product manager wrote it, and whether it is queued to build once filed. */
  title?: string;
  body?: string;
  build?: boolean;
}

export const MOVES: readonly Move[] = ["build", "plan", "next", "later", "wont-do", "done", "human", "duplicate", "split", "file"];
/** The moves accepted on their own after `AUTO_ACCEPT_MS` without a word from the owner. */
export const HARMLESS: readonly Move[] = ["next", "later"];
export const AUTO_ACCEPT_MS = 2 * 3_600_000;
/** A new issue's title and body at most: what the board's own "new issue" form takes (`issues/new`). */
export const TITLE_MAX = 250;
export const BODY_MAX = 20_000;
/** A new issue's body on its card, and the chars of it What's next shows as why. */
const CARD_BODY_CHARS = 1500;
const WHY_CHARS = 240;
/** The card's choices, in order: the owner's click is one of them by index. */
export const PROPOSAL_CHOICES: Choice[] = [
  { label: "accept", description: "make the move the product manager proposes" },
  { label: "reject", description: "leave the issue as it is" },
];
/** A proposal's pattern for triage's rules: `ask me each time` on it refuses the auto-accept. */
export const proposalPattern = (move: Move): string => `proposal: ${move}`;

const ID = String.raw`#?([A-Za-z]+-\d+|\d+)`;
const LINE = new RegExp(String.raw`^PROPOSE\s+(build|plan|next|later|wont-do|won't-do|done|human|duplicate|split)\s+${ID}(?:\s+at\s+(\d+))?(?:\s+of\s+${ID})?\s*:\s*(.*)$`, "i");
/** `PROPOSE file: <title>` or `PROPOSE file and build: <title>`; the body follows on its own lines. */
const FILE_LINE = /^PROPOSE\s+file(\s+and\s+build)?\s*:\s*(.*)$/i;
const END_LINE = /^END\s+PROPOSE$/i;
/** `BRIEFING: <text>` or a `BRIEFING` … `END BRIEFING` block: the product manager's strategic opener for the Plan view. */
const BRIEFING_LINE = /^BRIEFING\s*:?\s*(.*)$/i;
const BRIEFING_END = /^END\s+BRIEFING$/i;
/** The briefing text kept, at most. */
export const BRIEFING_MAX = 600;
/** `GOAL: <text>` or a `GOAL` … `END GOAL` block, in capitals: the goal the product manager suggests when the project has none, or a vague one. */
const GOAL_LINE = /^GOAL(?:\s*:\s*(.*)|\s*)$/;
const GOAL_END = /^END\s+GOAL$/i;
/** The suggested goal kept, at most. */
export const GOAL_MAX = 400;
/** A briefing or goal block opening, as a new issue's body or another block stops at it: in capitals only, so a body's own words never end it. */
const BLOCK_START = /^(?:BRIEFING|GOAL)(?:\s*:.*|\s*)$/;

/** What a move is, in a few words. */
export function moveWords(p: Pick<IssueProposal, "move" | "issue" | "rank" | "of" | "titles" | "title" | "build">): string {
  const ref = issueRef(p.issue);
  switch (p.move) {
    case "build":
      return `queue ${ref} to build`;
    case "plan":
      return `queue ${ref} to plan`;
    case "next":
      return p.rank ? `move ${ref} to next, at ${p.rank}` : `move ${ref} to next`;
    case "later":
      return `move ${ref} to later`;
    case "wont-do":
      return `mark ${ref} as won't do`;
    case "done":
      return `close ${ref} as done`;
    case "human":
      return `make ${ref} your own task`;
    case "duplicate":
      return `close ${ref} as a duplicate of ${p.of ? issueRef(p.of) : "another issue"}`;
    case "split":
      return `split ${ref} into ${p.titles.length} ${p.titles.length === 1 ? "issue" : "issues"}`;
    case "file":
      return `file ${p.build ? "and build " : ""}a new issue: ${p.title ?? ""}`;
  }
}

/** The move in a few plain words for What's next, where the issue's title stands beside it: `build it now`, `line it up next, at 2`. */
export function moveLine(p: Pick<IssueProposal, "move" | "rank" | "of" | "titles" | "build">): string {
  switch (p.move) {
    case "build":
      return "build it now";
    case "plan":
      return "plan it first";
    case "next":
      return p.rank ? `line it up next, at ${p.rank}` : "line it up next";
    case "later":
      return "later";
    case "wont-do":
      return "won't do";
    case "done":
      return "already done: close it";
    case "human":
      return "yours to do, not an agent's";
    case "duplicate":
      return `duplicate of ${p.of ? issueRef(p.of) : "another issue"}`;
    case "split":
      return `split into ${p.titles.length}`;
    case "file":
      return p.build ? "file it and build it" : "file it";
  }
}

/** What a proposal is keyed by: its issue, or for a new issue its title; a later line on the same key replaces the earlier. */
export const proposalKeyOf = (p: Pick<IssueProposal, "move" | "issue" | "title">): string => (p.move === "file" ? `file:${(p.title ?? "").toLowerCase()}` : p.issue);

/** A body's first lines on one line, cut to `WHY_CHARS`: what What's next shows under a new issue's title. */
function firstLines(body: string): string {
  const para = body.split(/\n\s*\n/)[0] ?? "";
  const flat = para.replace(/\s+/g, " ").trim();
  if (!flat) return "(no description)";
  return flat.length > WHY_CHARS ? `${flat.slice(0, WHY_CHARS - 1)}…` : flat;
}

/**
 * The message's lines read in order: each `PROPOSE` line, and for `file` the body under it, which
 * runs to `END PROPOSE`, the next `PROPOSE` line, a `BRIEFING` or `GOAL` block, or the end of the
 * message; then the briefing and the suggested goal, each running to its own `END` line, the next
 * block or `PROPOSE` line, or the end. Any order parses, the prompts ask for proposals, briefing, goal.
 */
function walk(message: string, on: { proposal(p: IssueProposal): void; words?(line: string): void; briefing?(text: string): void; goal?(text: string): void }): void {
  const lines = message.split("\n");
  const starts = (line: string) => FILE_LINE.test(line.trim()) || LINE.test(line.trim());
  const block = (line: string) => BRIEFING_LINE.test(line.trim()) || GOAL_LINE.test(line.trim());
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    const brief = raw.match(BRIEFING_LINE) ?? raw.match(GOAL_LINE);
    if (brief) {
      const end = BRIEFING_LINE.test(raw) ? BRIEFING_END : GOAL_END;
      const body: string[] = brief[1]?.trim() ? [brief[1].trim()] : [];
      while (i + 1 < lines.length && !end.test(lines[i + 1]!.trim()) && !starts(lines[i + 1]!) && !block(lines[i + 1]!)) body.push(lines[++i]!);
      if (i + 1 < lines.length && end.test(lines[i + 1]!.trim())) i++;
      const text = body.join(" ").replace(/\s+/g, " ").trim();
      if (end === BRIEFING_END) on.briefing?.(text);
      else on.goal?.(text);
      continue;
    }
    const file = raw.match(FILE_LINE);
    if (file) {
      const body: string[] = [];
      while (i + 1 < lines.length && !END_LINE.test(lines[i + 1]!.trim()) && !starts(lines[i + 1]!) && !BLOCK_START.test(lines[i + 1]!.trim())) body.push(lines[++i]!);
      if (i + 1 < lines.length && END_LINE.test(lines[i + 1]!.trim())) i++;
      const title = file[2]!.replace(/\s+/g, " ").trim();
      if (!title) continue;
      const text = body.join("\n").trim();
      const p: IssueProposal = { kind: "issue", move: "file", issue: "", rank: null, of: null, titles: [], why: firstLines(text), what: "", title, body: text, build: Boolean(file[1]) };
      p.what = moveWords(p);
      on.proposal(p);
      continue;
    }
    const m = raw.match(LINE);
    if (!m) {
      on.words?.(lines[i]!);
      continue;
    }
    const move = m[1]!.toLowerCase().replace("won't-do", "wont-do") as Move;
    const issue = m[2]!;
    const rank = m[3] ? Number(m[3]) : null;
    const of = m[4] ?? null;
    const rest = m[5]!.trim();
    if (move === "duplicate" && !of) continue;
    if (move !== "duplicate" && of) continue;
    const titles = move === "split" ? rest.split("|").map((t) => t.trim()).filter(Boolean) : [];
    if (move === "split" && titles.length < 2) continue;
    const why = move === "split" ? `split into: ${titles.join("; ")}` : rest;
    if (!why) continue;
    const p: IssueProposal = { kind: "issue", move, issue, rank: move === "next" && rank && rank > 0 ? rank : null, of, titles, why, what: "" };
    p.what = moveWords(p);
    on.proposal(p);
  }
}

/** The proposals a report's `PROPOSE …` lines name, in order, one per issue (a later line on the same issue, or a new issue of the same title, replaces the earlier); none without any. */
export function parseProposals(message: string): IssueProposal[] {
  const out = new Map<string, IssueProposal>();
  walk(message, {
    proposal(p) {
      const key = proposalKeyOf(p);
      out.delete(key);
      out.set(key, p);
    },
  });
  return [...out.values()];
}

/** The product manager's briefing in a message (`BRIEFING: …` or a `BRIEFING` block), the last one wins; null when it names none. */
export function parseBriefing(message: string): string | null {
  let out: string | null = null;
  walk(message, { proposal() {}, briefing: (t) => (t ? (out = t.slice(0, BRIEFING_MAX)) : undefined) });
  return out;
}

/** The goal the product manager suggests in a message (`GOAL: …` or a `GOAL` block), the last one wins; null when it names none. */
export function parseGoal(message: string): string | null {
  let out: string | null = null;
  walk(message, { proposal() {}, goal: (t) => (t ? (out = t.slice(0, GOAL_MAX)) : undefined) });
  return out;
}

/** A message with its `PROPOSE …` lines, its briefing and its suggested goal taken out (a new issue's body and its `END PROPOSE` with it): the chat shows the words, What's next the proposals. */
export function withoutProposals(message: string): string {
  const kept: string[] = [];
  walk(message, { proposal() {}, words: (line) => kept.push(line) });
  return kept.join("\n").trim();
}

/** Why a new issue cannot be filed as proposed (no title, or over the tracker's limits), or null. */
export function fileRefusal(p: Pick<IssueProposal, "move" | "title" | "body">): string | null {
  if (p.move !== "file") return null;
  const title = (p.title ?? "").trim();
  if (!title) return "the issue needs a title";
  if (title.length > TITLE_MAX) return `a title of at most ${TITLE_MAX} characters (this one has ${title.length})`;
  const body = p.body ?? "";
  if (body.length > BODY_MAX) return `a description of at most ${BODY_MAX} characters (this one has ${body.length})`;
  return null;
}

/** A new issue's body as its card shows it: cut to `CARD_BODY_CHARS`, the full text stays in the proposal. */
function cardBody(body: string): string {
  const text = body.trim();
  if (!text) return "(no description)";
  return text.length > CARD_BODY_CHARS ? `${text.slice(0, CARD_BODY_CHARS - 1)}…` : text;
}

/** The card's text: the move on its first line, why under it; a new issue's title first, its body under. */
export function proposalCardText(p: IssueProposal, title: string | null): { question: string; detail: string } {
  if (p.move === "file") {
    return { question: `${p.title ?? ""}\nThe product manager proposes to file this as a new issue${p.build ? " and build it" : ""}.`, detail: cardBody(p.body ?? "") };
  }
  const ref = issueRef(p.issue);
  const head = title ? `${ref} ${title}` : ref;
  return { question: `${head}\nThe product manager proposes to ${p.what}.`, detail: `${p.why}${p.titles.length ? `\n\nPieces:\n${p.titles.map((t) => `- ${t}`).join("\n")}` : ""}` };
}

/** An open suggestion nobody answered lapses once it is this old: the product manager makes it again if it still holds. */
export const SUGGESTION_LAPSE_MS = 14 * 86_400_000;

/** Whether an open suggestion has waited past `SUGGESTION_LAPSE_MS` without an answer. */
export function lapsed(card: Pick<Card, "ts">, now: number): boolean {
  return now - card.ts >= SUGGESTION_LAPSE_MS;
}

/**
 * Why an open suggestion about an issue no longer holds, or null: the issue is closed or its pull request merged,
 * or a run works on it. It then lapses as an old one does: the product manager makes it again if it still holds.
 */
export function movedOn(issue: string, is: { closed: boolean; merged: boolean; live: boolean }): string | null {
  const ref = issueRef(issue);
  return is.merged ? `${ref} is merged` : is.closed ? `${ref} is closed` : is.live ? `a run works on ${ref}` : null;
}

/** Whether an open suggestion card is on the issue a new proposal is on, by the card's own issue or its proposal's key, whatever the case: the new one replaces it. */
export function sameIssue(open: { issue: string | null; key: string | null }, p: Pick<IssueProposal, "move" | "issue" | "title">): boolean {
  const key = proposalKeyOf(p).toLowerCase();
  if (open.key?.toLowerCase() === key) return true;
  return p.move !== "file" && !!open.issue && open.issue.toLowerCase() === p.issue.toLowerCase();
}

/** Whether a proposal says what an open one already says: the same move on the same issue (`what` names both, a duplicate's original and a split's pieces too), and for a new issue the same body. The reason's wording is not a change. */
export function sameProposal(open: Pick<IssueProposal, "what" | "body">, p: Pick<IssueProposal, "what" | "body">): boolean {
  return open.what === p.what && (open.body ?? "") === (p.body ?? "");
}

/**
 * The open suggestions as a role or the chat is told them, one a line (`- queue #10 to build: why`), so it
 * does not make them again and keeps to what it chose (the original of a set of duplicates); `(none open)` without any.
 */
export function suggestionsText(proposals: Array<Pick<IssueProposal, "what" | "why">>): string {
  return proposals.length ? proposals.map((p) => `- ${p.what}: ${p.why}`).join("\n") : "(none open)";
}

/** The events a decision on a suggestion writes: the owner's accept, the accept after the wait, the owner's reject. */
export const DECIDED_TYPES = ["proposal.accepted", "proposal.auto", "proposal.rejected"] as const;
/** How far back the product manager is told what was decided, and how many decisions at most. */
export const DECIDED_MS = 30 * 86_400_000;
export const DECIDED_MAX = 60;
const DECIDED_WORDS: Record<(typeof DECIDED_TYPES)[number], string> = {
  "proposal.accepted": "accepted by the owner",
  "proposal.auto": "accepted on its own after two hours without an answer",
  "proposal.rejected": "declined by the owner",
};

/**
 * What was decided on the product manager's suggestions lately, as a role or the chat is told it, newest
 * first, one a line with its day (`- 2026-12-13: move #13 to later (accepted on its own after …)`), read
 * from the decisions' own events (`DECIDED_TYPES`, whose summary names the move after its first colon).
 * One line per move, its latest decision; `(nothing decided lately)` without any. It is told so it does
 * not propose the same again: an accepted move is made, a declined one stays declined.
 */
export function decidedText(events: Array<{ ts: number; type: string; summary: string }>): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const e of [...events].reverse().sort((a, b) => b.ts - a.ts)) {
    const how = DECIDED_WORDS[e.type as (typeof DECIDED_TYPES)[number]];
    const cut = e.summary.indexOf(": ");
    if (!how || cut < 0) continue;
    const what = e.summary.slice(cut + 2).trim();
    if (!what || seen.has(what)) continue;
    seen.add(what);
    lines.push(`- ${new Date(e.ts).toISOString().slice(0, 10)}: ${what} (${how})`);
    if (lines.length >= DECIDED_MAX) break;
  }
  return lines.length ? lines.join("\n") : "(nothing decided lately)";
}

/**
 * Whether the issue already stands where a move would put it, in words (`set aside for later`), or null:
 * such a proposal changes nothing, so it makes no card. `queue`: the queue shogun-flow reads the issue on
 * (`ready`, `plan`, `next`), which wins over a label an older move left; `parked`: set aside by an accepted
 * later or won't do; `human`: labelled the owner's own task. A rank asked on the next list is a change.
 */
export function alreadyThere(p: Pick<IssueProposal, "move" | "rank">, at: { queue: string | null; parked: "later" | "wont-do" | null; human: boolean }): string | null {
  if (p.move === "build") return at.queue === "ready" ? "queued to build" : null;
  if (p.move === "plan") return at.queue === "plan" ? "queued to plan" : null;
  if (p.move === "next") return at.queue === "next" && p.rank === null ? "on the next list" : null;
  if (p.move === "human") return at.human ? "your own task" : null;
  if (at.queue) return null;
  if (p.move === "later") return at.parked === "later" ? "set aside for later" : null;
  if (p.move === "wont-do") return at.parked === "wont-do" ? "marked won't do" : null;
  return null;
}

/** Whether a move is accepted on its own after the wait: harmless, old enough, and not on a pattern the owner wants asked every time. */
export function autoAccepts(p: Pick<IssueProposal, "move">, card: Pick<Card, "ts">, askedEveryTime: (pattern: string) => boolean, now: number): boolean {
  if (!HARMLESS.includes(p.move)) return false;
  if (now - card.ts < AUTO_ACCEPT_MS) return false;
  return !askedEveryTime(proposalPattern(p.move));
}

/** The open proposals by issue, for the Planning page's chips: each the card and the move. HR's own proposals are another kind; a new issue is on none. */
export function proposalsByIssue(cards: Array<Pick<Card, "id" | "kind" | "status">>, of: (card: Pick<Card, "id">) => IssueProposal | null): Map<string, Array<{ card: number; move: Move; what: string }>> {
  const out = new Map<string, Array<{ card: number; move: Move; what: string }>>();
  for (const card of cards) {
    if (card.kind !== "suggestion" || card.status !== "open") continue;
    const p = of(card);
    if (!p || p.kind !== "issue" || !p.issue) continue;
    const list = out.get(p.issue) ?? [];
    list.push({ card: card.id, move: p.move, what: p.what });
    out.set(p.issue, list);
  }
  return out;
}

/** The rank setting with an issue put at a place (1 first), or at the end; the rest keep their order. */
export function withRank(rank: string[], issue: string, at: number | null): string[] {
  const rest = rank.filter((id) => id !== issue);
  if (at === null || at > rest.length) return [...rest, issue];
  rest.splice(Math.max(0, at - 1), 0, issue);
  return rest;
}
