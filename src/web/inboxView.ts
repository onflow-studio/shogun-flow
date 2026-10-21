// The redesign's inbox (SPEC "Inbox"), in pure form: each card's kind in plain words, what the work is for and what it
// asks, the agent's own text, the search, the issue's description in sections and the ages the list says.

import { issueRef } from "../core/outcome.ts";
import type { InboxItem, Verb } from "../inbox.ts";

/** The label a task for a person carries: such an issue is the owner's, never an agent's. */
export const HUMAN_TASK = "human task";

/** Each verb as the list's small caps label says it. */
export const KIND_LABELS: Record<Verb, string> = {
  ANSWER: "Answer",
  ALLOW: "Allow",
  DECIDE: "Decide",
  MERGE: "Merge",
  RETRY: "Retry",
  UNBLOCK: "Unblock",
  APPLY: "Proposal",
};

/** Whether an issue's labels make it the owner's own task. */
export function isHumanTask(labels: readonly string[] | null | undefined): boolean {
  return !!labels?.some((l) => l.trim().toLowerCase() === HUMAN_TASK);
}

/** The item's kind in words: `Your task` for the owner's own, else its verb's label. */
export function kindLabel(verb: Verb, labels?: readonly string[] | null): string {
  return isHumanTask(labels) ? "Your task" : KIND_LABELS[verb];
}

/** The labels worth showing: never shogun-flow's own (`shogun:plan`, `shogun:working`). */
export function shownLabels(labels: readonly string[]): string[] {
  return labels.filter((l) => !/^shogun[:/-]/i.test(l));
}

/** An age as the list says it: `now`, `5 min`, `2 h`, `3 d`. */
export function shortAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86_400)} d`;
}

/** The first `n` sentences of a text run together into one line, and whether anything was left out. */
export function sentences(text: string, n = 2, max = 320): { text: string; cut: boolean } {
  const line = text.replace(/\s+/g, " ").trim();
  // A sentence ends at . ! or ? before a space and a capital, a backtick or a digit; a version or a path never ends one.
  const ends = [...line.matchAll(/[.!?](?=\s+[A-Z`"(\d])/g)].map((m) => m.index! + 1);
  let out = ends.length >= n ? line.slice(0, ends[n - 1]) : line;
  if (out.length > max) {
    const cut = out.slice(0, max + 1);
    const at = cut.lastIndexOf(" ");
    out = `${(at > max / 2 ? cut.slice(0, at) : out.slice(0, max)).replace(/[\s,;:]+$/, "")}…`;
  }
  return { text: out, cut: out.length < line.length };
}

/** A tracker's name from an issue's address. */
export function sourceName(url: string | null | undefined): "Linear" | "GitHub" {
  return /linear\.app/.test(url ?? "") ? "Linear" : "GitHub";
}

/** What the detail says above and in the ask box: one line on what the work is for, and the ask in one or two sentences. */
export interface Ask {
  /** What the work is for; null when nothing says it. */
  purpose: string | null;
  /** What the owner is asked, one or two sentences. */
  ask: string;
  /** The ask left something of the card's own words out: the full text goes under "What the … wrote". */
  cut: boolean;
}

/**
 * The detail's two lines. On a card triage rewrote, its question is the plain words: the first line what the work is
 * for, the rest what is on the owner (one line alone is the ask, and the issue's description says what it is for). On
 * an agent's question, the question itself; on every other card, the one sentence the inbox says it needs.
 */
export function askOf(item: InboxItem, summary: string | null | undefined): Ask {
  const { card } = item;
  const fromIssue = summary ? sentences(summary.replace(/^(What|Goal)\.\s*/, ""), 1, 220).text || null : null;
  if (card.triage === "question" && card.before) {
    const lines = card.question.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      const rest = sentences(lines.slice(1).join(" "));
      return { purpose: lines[0]!, ask: rest.text, cut: rest.cut };
    }
    const one = sentences(lines[0] ?? item.needs);
    return { purpose: fromIssue, ask: one.text, cut: one.cut };
  }
  if (card.kind === "ask") {
    // A card without a run names its issue on its first line (`#12 The title`): the question is the rest.
    const rest = !card.run && card.issue ? card.question.split("\n").slice(1).join(" ").trim() : "";
    const q = rest || (card.issue ? card.question.replace(new RegExp(`^${escape(issueRef(card.issue))}\\s+`), "") : card.question);
    const s = sentences(q);
    return { purpose: fromIssue, ask: s.text, cut: s.cut };
  }
  return { purpose: fromIssue, ask: item.needs.replace(/\s*\n\s*/g, " "), cut: false };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What the agent wrote, whole: on a card triage rewrote, its own question and detail; else the card's detail; else, when
 * the ask box cut the agent's question short, the question itself. Null when the box already said all of it.
 */
export function agentText(item: InboxItem, ask: Ask): string | null {
  if (item.note) return item.note;
  if (item.message) return item.message;
  return ask.cut ? item.card.question : null;
}

/** Who wrote the card, as "What the … wrote" says it. */
export function writer(item: InboxItem): string {
  const role = item.card.run?.role;
  if (role) return role.replace(/-/g, " ");
  if (item.card.kind === "proposal") return item.card.choices.length === 3 ? "triage" : "HR";
  if (item.card.kind === "suggestion") return "product manager";
  return "agent";
}

/** Whether the item matches the search: by its reference (`#52`, `52`, `SKL-4`), its title, or any of its text. */
export function matches(item: InboxItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const { card } = item;
  const id = item.issue?.id ?? card.run?.issue ?? card.issue ?? null;
  const pr = card.run?.pr ?? null;
  const hay = [id ? issueRef(id) : "", id ?? "", pr !== null ? `pr #${pr}` : "", item.title, card.question, card.detail ?? "", card.before?.question ?? "", card.before?.detail ?? "", card.project]
    .join("\n")
    .toLowerCase();
  return q
    .split(/\s+/)
    .every((w) => hay.includes(w) || (id !== null && w.replace(/^#/, "") === id.toLowerCase()));
}

/**
 * An issue's description run together into one line (the card endpoint's summary), split back at its section words
 * (`Goal.`, `Context.`, `Done when.`, `Owner-only (billing).`) as markdown paragraphs with the word in bold.
 */
export function inSections(text: string): string {
  return text
    .replace(/\s*\b(Goal|Context|Background|Baseline(?: \([^)]*\))?|What|Why|How|Done when|Owner-only(?: \([^)]*\))?)\.\s+/g, (_m, w: string) => `\n\n**${w}.** `)
    .trim();
}
