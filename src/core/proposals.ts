// The product manager's proposals (pure): the lines its report ends with, each a move on one issue
// the owner accepts or rejects from the inbox; nothing moves without a click or a learnt rule. The
// grammar is fixed so the run manager reads it and the role cannot move anything itself:
//
//   PROPOSE next #12 at 2: <why>          the issue joins the next list at that rank
//   PROPOSE later #13: <why>              the issue waits for a later batch
//   PROPOSE wont-do #14: <why>            the issue is marked as not to be done
//   PROPOSE duplicate #15 of #9: <why>    the issue is closed as a duplicate, with a comment
//   PROPOSE split #16: <title> | <title>  the owner gets the pieces as a comment, never new issues
//
// A move to next or later is harmless and auto-accepted two hours later unless the owner asked to
// be asked every time; closing, a duplicate and a split wait for the click.
import type { Card, Choice } from "./types.ts";
import { issueRef } from "./outcome.ts";

export type Move = "next" | "later" | "wont-do" | "duplicate" | "split";

/** One proposal as the setting `<project>:hr.proposal:<card>` keeps it, beside HR's own kinds. */
export interface IssueProposal {
  kind: "issue";
  move: Move;
  issue: string;
  /** For `next`: the rank asked for, 1 first; null for the end of the list. */
  rank: number | null;
  /** For `duplicate`: the issue it duplicates. */
  of: string | null;
  /** For `split`: the pieces' titles. */
  titles: string[];
  why: string;
  /** What the move is, in a few words, for events and the inbox. */
  what: string;
}

export const MOVES: readonly Move[] = ["next", "later", "wont-do", "duplicate", "split"];
/** The moves accepted on their own after `AUTO_ACCEPT_MS` without a word from the owner. */
export const HARMLESS: readonly Move[] = ["next", "later"];
export const AUTO_ACCEPT_MS = 2 * 3_600_000;
/** The card's choices, in order: the owner's click is one of them by index. */
export const PROPOSAL_CHOICES: Choice[] = [
  { label: "accept", description: "make the move the product manager proposes" },
  { label: "reject", description: "leave the issue as it is" },
];
/** A proposal's pattern for triage's rules: `ask me each time` on it refuses the auto-accept. */
export const proposalPattern = (move: Move): string => `proposal: ${move}`;

const ID = String.raw`#?([A-Za-z]+-\d+|\d+)`;
const LINE = new RegExp(String.raw`^PROPOSE\s+(next|later|wont-do|won't-do|duplicate|split)\s+${ID}(?:\s+at\s+(\d+))?(?:\s+of\s+${ID})?\s*:\s*(.*)$`, "i");

/** What a move is, in a few words. */
export function moveWords(p: Pick<IssueProposal, "move" | "issue" | "rank" | "of" | "titles">): string {
  const ref = issueRef(p.issue);
  switch (p.move) {
    case "next":
      return p.rank ? `move ${ref} to next, at ${p.rank}` : `move ${ref} to next`;
    case "later":
      return `move ${ref} to later`;
    case "wont-do":
      return `mark ${ref} as won't do`;
    case "duplicate":
      return `close ${ref} as a duplicate of ${p.of ? issueRef(p.of) : "another issue"}`;
    case "split":
      return `split ${ref} into ${p.titles.length} ${p.titles.length === 1 ? "issue" : "issues"}`;
  }
}

/** The proposals a report's `PROPOSE …` lines name, in order, one per issue (a later line on the same issue replaces the earlier); none without any. */
export function parseProposals(message: string): IssueProposal[] {
  const out = new Map<string, IssueProposal>();
  for (const raw of message.split("\n")) {
    const m = raw.trim().match(LINE);
    if (!m) continue;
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
    out.delete(issue);
    out.set(issue, p);
  }
  return [...out.values()];
}

/** The card's text: the move on its first line, why under it. */
export function proposalCardText(p: IssueProposal, title: string | null): { question: string; detail: string } {
  const ref = issueRef(p.issue);
  const head = title ? `${ref} ${title}` : ref;
  return { question: `${head}\nThe product manager proposes to ${p.what}.`, detail: `${p.why}${p.titles.length ? `\n\nPieces:\n${p.titles.map((t) => `- ${t}`).join("\n")}` : ""}` };
}

/** Whether a move is accepted on its own after the wait: harmless, old enough, and not on a pattern the owner wants asked every time. */
export function autoAccepts(p: Pick<IssueProposal, "move">, card: Pick<Card, "ts">, askedEveryTime: (pattern: string) => boolean, now: number): boolean {
  if (!HARMLESS.includes(p.move)) return false;
  if (now - card.ts < AUTO_ACCEPT_MS) return false;
  return !askedEveryTime(proposalPattern(p.move));
}

/** The open proposals by issue, for the Planning page's chips: each the card and the move. */
export function proposalsByIssue(cards: Array<Pick<Card, "id" | "kind" | "status">>, of: (card: Pick<Card, "id">) => IssueProposal | null): Map<string, Array<{ card: number; move: Move; what: string }>> {
  const out = new Map<string, Array<{ card: number; move: Move; what: string }>>();
  for (const card of cards) {
    if (card.kind !== "proposal" || card.status !== "open") continue;
    const p = of(card);
    if (!p || p.kind !== "issue") continue;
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
