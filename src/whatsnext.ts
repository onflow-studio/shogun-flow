// What's next (pure): the page where the owner talks to the product manager and sees its suggestions.
// `whatsNextView` is the page: the goal, the open suggestions with the issue's title and the move in
// plain words, and what is lined up (queued to build, queued to plan, the next list in rank order).
// `pmBrief` is what the product manager's chat session is told when it starts: the goal, the open
// issues as the daemon knows them through `Tracker.open()` (so GitHub and Linear read alike) and the
// suggestions already open. It lives outside the core because it reads the issues audit.
import type { AuditIssue } from "./audit.ts";
import type { HrView } from "./core/hr.ts";
import { issueRef } from "./core/outcome.ts";
import { AUTO_ACCEPT_MS, HARMLESS, type IssueProposal, type Move, moveLine, moveWords } from "./core/proposals.ts";
import type { Card, Issue } from "./core/types.ts";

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
  ts: number;
  /** When it is accepted on its own (a move to next or later), or null: it waits for the click. */
  autoAt: number | null;
}

/** An issue lined up, as one line. */
export interface LinedUpIssue {
  id: string;
  title: string;
  url: string;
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
  error: string | null;
  chat: HrView;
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
    return { card: card.id, issue: p.issue, title: issue?.title ?? titleOf(card, p.issue), url: issue?.url ?? null, move: p.move, line: moveLine(p), what: p.what || moveWords(p), why: p.why, ts: card.ts, autoAt: HARMLESS.includes(p.move) ? card.ts + AUTO_ACCEPT_MS : null };
  });
  const line = (i: AuditIssue): LinedUpIssue => ({ id: i.id, title: i.title, url: i.url });
  const issues = input.issues;
  const linedUp = issues
    ? {
        build: issues.filter((i) => i.state === "ready").map(line),
        plan: issues.filter((i) => i.state === "plan").map(line),
        next: (input.next ?? issues.filter((i) => i.state === "next").map((i) => i.id)).flatMap((id) => (byId.get(id)?.state === "next" ? [line(byId.get(id)!)] : [])),
      }
    : null;
  return { goal: input.goal, role: input.role, suggestions, linedUp, error: input.error, chat: input.chat };
}

const STATE_WORDS: Record<AuditIssue["state"], string> = {
  ready: "queued to build",
  plan: "queued to plan",
  working: "being built now",
  review: "in review",
  skipped: "skipped (a skip label)",
  next: "on the next list",
  open: "not queued",
};

const FLAG_WORDS: Record<AuditIssue["flags"][number], string> = { "no-done-when": "says nothing about when it is done", large: "looks larger than one pull request", parent: "has sub-issues" };

/** The issue's body on one line, cut to `BODY_CHARS`. */
function excerpt(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (!flat) return "(no description)";
  return flat.length > BODY_CHARS ? `${flat.slice(0, BODY_CHARS - 1)}…` : flat;
}

/**
 * What the product manager's prompt is filled with: `{{goal}}`, `{{issues}}` (each open issue: its ref and
 * title, where it stands, its labels or state, what could stall it, and the start of its body) and
 * `{{suggestions}}` (the ones open now, which it does not propose again).
 */
export function pmBrief(o: { goal: string; issues: Issue[]; audit: AuditIssue[]; next: string[]; proposals: IssueProposal[] }): { goal: string; issues: string; suggestions: string } {
  const audit = new Map(o.audit.map((i) => [i.id, i]));
  const rank = new Map(o.next.map((id, i) => [id, i + 1]));
  const shown = o.issues.slice(0, BRIEF_ISSUES);
  const lines = shown.map((i) => {
    const a = audit.get(i.id);
    const state = a ? (a.state === "next" && rank.has(i.id) ? `on the next list at ${rank.get(i.id)}` : STATE_WORDS[a.state]) : "not queued";
    const facts = [state, i.state ? `state: ${i.state}` : "", i.labels.length ? `labels: ${i.labels.join(", ")}` : "", ...(a?.flags ?? []).map((f) => FLAG_WORDS[f]), a?.waits ?? ""].filter(Boolean);
    return `- ${issueRef(i.id)} ${i.title}\n  ${facts.join(" · ")}\n  ${excerpt(i.body)}`;
  });
  const more = o.issues.length - shown.length;
  const issues = lines.length ? `${lines.join("\n")}${more > 0 ? `\n\n${more} more open issues are not shown.` : ""}` : "(no open issues)";
  const suggestions = o.proposals.length ? o.proposals.map((p) => `- ${p.what}: ${p.why}`).join("\n") : "(none open)";
  return { goal: o.goal || "(no goal yet)", issues, suggestions };
}
