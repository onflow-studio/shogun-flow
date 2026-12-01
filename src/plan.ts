// Plan (pure): the product manager's page. The owner talks to it there and, in a session, sorts the
// intake backlog one issue at a time. `planView` turns
// the audit's open issues, their bodies and the product manager's open proposals into a stack of cards —
// the ones the product manager has an opinion on first, then the rest, oldest first. Each card carries a
// recommended move (build / plan / not yet), a one-line why, and, when the product manager proposed the
// move, the suggestion card behind it. It lives outside the core because it reads the issues audit.
import type { AuditIssue } from "./audit.ts";
import type { HrView } from "./core/hr.ts";
import { issueRef } from "./core/outcome.ts";
import type { IssueProposal, Move } from "./core/proposals.ts";
import { isHumanTask } from "./core/tasks.ts";
import type { Card, HrMessage } from "./core/types.ts";

/** The three decisions the owner makes on a card: queue it to build, to plan first, or set it aside. */
export type PlanMove = "build" | "plan" | "later" | "done" | "human";

/** How much of an issue's body the card's detail shows. */
export const BODY_CHARS = 320;

/** One unqueued issue to sort, as the Plan view shows it. */
export interface PlanCard {
  id: string;
  /** `#58`, `ENG-123`. */
  ref: string;
  title: string;
  url: string;
  labels: string[];
  flags: Array<"no-done-when" | "large" | "parent">;
  /** The issue's body on one line, cut to `BODY_CHARS`, for the detail. */
  body: string;
  /** The recommended button: the product manager's move when it proposed one, else a heuristic from the flags. */
  rec: PlanMove;
  /** One sentence for why that move: the product manager's own, or the heuristic's. */
  why: string;
  /** The product manager's suggestion card behind the recommendation, or null when the heuristic recommended. */
  card: number | null;
  /** Whether the recommendation came from the product manager. */
  fromPm: boolean;
}

/** The pipeline at a glance, for the intro's factual line under the product manager's briefing. */
export interface PlanPipeline {
  /** Being built now. */
  building: number;
  /** In review or waiting on checks. */
  reviewing: number;
  /** Reviewed, waiting to merge. */
  ready: number;
  /** Queued to build or to plan, not started yet. */
  queued: number;
}

/** The product manager's cached strategic opener for the Plan view. */
export interface PlanBriefing {
  text: string;
  /** When it was written, for how fresh it is. */
  ts: number;
}

/** `GET /api/p/:project/plan`, as the board's `PlanData`. */
export interface PlanView {
  goal: string;
  /** The product-manager role: whether the project has it, and whether it runs on its schedule. */
  role: { exists: boolean; on: boolean };
  /** The product manager's briefing, when it has written one; null until it has. */
  briefing: PlanBriefing | null;
  /** The goal the product manager suggests, only while the project has none; null otherwise. */
  goalSuggestion: PlanBriefing | null;
  /** The pipeline at a glance; null when the issues could not be read. */
  pipeline: PlanPipeline | null;
  /** The unqueued issues to sort, the product manager's recommendations first. */
  cards: PlanCard[];
  /** How many are left to sort (`cards.length`). */
  waiting: number;
  /** The open issues labelled `human task`: the owner's own, which no agent takes, shown apart from the agents' backlog. */
  mine?: Array<{ id: string; ref: string; title: string; url: string }>;
  chat: HrView;
  /** Null when the issues could not be read; `error` says why. */
  error: string | null;
}

export interface PlanInput {
  goal: string;
  role: { exists: boolean; on: boolean };
  /** The product manager's cached briefing, or null. */
  briefing: PlanBriefing | null;
  /** The product manager's cached goal suggestion, or null; dropped once the project has a goal. */
  goalSuggestion: PlanBriefing | null;
  /** The pipeline counts, or null when unknown. */
  pipeline: PlanPipeline | null;
  /** The audit's issues, or null when the tracker did not answer. */
  issues: AuditIssue[] | null;
  /** Each open issue's body, by id, for the card detail. */
  bodies: Map<string, string>;
  /** The product manager's open proposals, each with its card. */
  proposals: Array<{ card: Pick<Card, "id" | "ts">; proposal: IssueProposal }>;
  error: string | null;
  chat: HrView;
}

/** A product manager move the owner can take on a card directly, or null when it is not one of the five. */
function asPlanMove(move: Move): PlanMove | null {
  if (move === "build") return "build";
  if (move === "plan") return "plan";
  if (move === "later" || move === "wont-do" || move === "next") return "later";
  if (move === "done") return "done";
  if (move === "human") return "human";
  return null;
}

/** The flag a heuristic recommendation leans on, in a few words. */
const FLAG_REASON: Record<AuditIssue["flags"][number], string> = {
  "no-done-when": "it says nothing about when it is done",
  large: "it looks larger than one pull request",
  parent: "it has sub-issues",
};

/** The issue's body on one line, cut to `BODY_CHARS`. */
function excerpt(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (!flat) return "(no description)";
  return flat.length > BODY_CHARS ? `${flat.slice(0, BODY_CHARS - 1)}…` : flat;
}

/** The recommendation when the product manager has no usable move: a plan for anything flagged, else build. */
function heuristic(flags: AuditIssue["flags"]): { rec: PlanMove; why: string } {
  const flag = flags[0];
  if (flag) return { rec: "plan", why: `${FLAG_REASON[flag]} — a plan first would sharpen it` };
  return { rec: "build", why: "small and self-contained — safe to build now" };
}

export function planView(input: PlanInput): PlanView {
  const base = { goal: input.goal, role: input.role, briefing: input.briefing, goalSuggestion: input.goal.trim() ? null : input.goalSuggestion, pipeline: input.pipeline, chat: input.chat };
  if (!input.issues) return { ...base, pipeline: null, cards: [], waiting: 0, error: input.error };

  // The product manager's recommendation on each issue: the newest proposal that maps to one of the three moves.
  const recs = new Map<string, { move: PlanMove; why: string; card: number; ts: number }>();
  for (const { card, proposal } of input.proposals) {
    if (!proposal.issue) continue;
    const move = asPlanMove(proposal.move);
    if (!move) continue;
    const prior = recs.get(proposal.issue);
    if (!prior || card.ts > prior.ts) recs.set(proposal.issue, { move, why: proposal.why.trim(), card: card.id, ts: card.ts });
  }

  // Only the unqueued issues (not ready, plan, working, review, next or skipped) are the owner's to sort.
  const open = input.issues.filter((i) => i.state === "open");
  const cards: PlanCard[] = open.map((i) => {
    const pm = recs.get(i.id);
    const guess = heuristic(i.flags);
    const rec = pm?.move ?? guess.rec;
    const why = (pm?.why || guess.why).trim();
    return { id: i.id, ref: issueRef(i.id), title: i.title, url: i.url, labels: i.labels, flags: i.flags, body: excerpt(input.bodies.get(i.id) ?? ""), rec, why, card: pm?.card ?? null, fromPm: !!pm };
  });
  // The ones the product manager weighed in on first (newest proposal first), then the rest in the audit's order.
  cards.sort((a, b) => Number(b.fromPm) - Number(a.fromPm) || (recs.get(b.id)?.ts ?? 0) - (recs.get(a.id)?.ts ?? 0));

  const mine = input.issues.filter((i) => isHumanTask(i.labels)).map((i) => ({ id: i.id, ref: issueRef(i.id), title: i.title, url: i.url }));
  return { ...base, cards, waiting: cards.length, mine, error: input.error };
}

/** A run of this many change lines in a row, or more, is folded into one in the conversation. */
export const FOLD_CHANGES = 3;

/** A conversation's lines as it is drawn: each message, or a run of change lines (`Accepted: …`) folded into one. */
export type ChatItem = { kind: "line"; message: HrMessage } | { kind: "changes"; id: number; lines: HrMessage[] };

/**
 * The conversation with its bookkeeping folded: `FOLD_CHANGES` or more change lines in a row (the moves accepted on
 * What's next, or on their own after two hours) become one item, so the panel reads as a chat and not as a log.
 */
export function foldChanges(messages: HrMessage[]): ChatItem[] {
  const out: ChatItem[] = [];
  let run: HrMessage[] = [];
  const flush = () => {
    if (run.length >= FOLD_CHANGES) out.push({ kind: "changes", id: run[0]!.id, lines: run });
    else for (const message of run) out.push({ kind: "line", message });
    run = [];
  };
  for (const m of messages) {
    if (m.who === "change") run.push(m);
    else {
      flush();
      out.push({ kind: "line", message: m });
    }
  }
  flush();
  return out;
}

/** The Plan page's two modes: talking to the product manager, or a session sorting the backlog. */
export type PlanMode = "talk" | "triage";

/** The mode an address names (`mode=triage` in the page's query); talk when it names none. */
export function planModeOf(hash: string): PlanMode {
  const query = hash.split("?")[1] ?? "";
  return new URLSearchParams(query).get("mode") === "triage" ? "triage" : "talk";
}

/** The address with the mode set: `mode=triage` added to its query, or taken out for talk. The rest is left as written. */
export function withPlanMode(hash: string, mode: PlanMode): string {
  const [path = "", query = ""] = hash.split("?");
  const kept = query.split("&").filter((x) => x && !x.startsWith("mode="));
  if (mode === "triage") kept.push("mode=triage");
  return kept.length ? `${path}?${kept.join("&")}` : path;
}

/** What a message about the issue in focus starts with, so the product manager knows which issue the owner means. */
export function aboutPrefix(card: Pick<PlanCard, "ref" | "title">): string {
  return `About ${card.ref} [${card.title}]: `;
}

/** The ref a message is about, from its prefix; null for a message about nothing in particular. */
export function aboutRefOf(text: string): string | null {
  return /^About (\S+) \[/.exec(text)?.[1] ?? null;
}

/** The lines of the chat about one issue: each of the owner's messages about it and the product manager's lines after it, up to the owner's next message. */
export function threadAbout(messages: HrMessage[], ref: string): HrMessage[] {
  let on = false;
  return messages.filter((m) => {
    if (m.who === "owner") on = aboutRefOf(m.text) === ref;
    return on;
  });
}
