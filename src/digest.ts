// The digest: a short note twice a day of what shipped, what is stuck and what waits for the owner,
// over every project the daemon serves. Pure: the daemon gathers the window's events, the open
// cards, the stalls it knows and the accounts, and sends the lines to the board (an event) and the
// phone (one notification). A window with nothing shipped, nothing stuck and nothing waiting is no
// digest: nothing is written and nothing is sent.
import { issueRef } from "./core/outcome.ts";
import { dueSlot, parseSlots, type Slot } from "./core/schedule.ts";
import type { AccountView } from "./core/accounts.ts";
import type { Card, EventRow } from "./core/types.ts";

/** At most this many lines: a digest is read on a phone. */
export const DIGEST_LINES = 10;
/** The window a digest covers when there was no digest before: the last 12 hours. */
export const DIGEST_WINDOW_MS = 12 * 3_600_000;
/** The default times of day. */
export const DIGEST_AT = "08:30, 18:30";
/** The setting the last digest's slot is kept in, so a slot sends once. */
export const DIGEST_SLOT_SETTING = "machine:digest.slot";
/** The setting the last digest's time is kept in: the next window starts there. */
export const DIGEST_AT_SETTING = "machine:digest.at";

/** What stopped moving in a project, as the daemon knows it: the usage limit, a hold, a parked issue, a red base. */
export interface DigestStall {
  project: string;
  /** Plain words: `Claude's usage limit, resumes ~11:00`, `#204 waits for a vendor fix since Tuesday`. */
  reason: string;
}

export interface DigestInput {
  /** The window's start and end. */
  since: number;
  now: number;
  /** Every served project's events in the window. */
  events: Array<Pick<EventRow, "project" | "ts" | "type" | "summary">>;
  /** The open cards, across projects, oldest first. The owner's own tasks are left out: the digest goes to the phone, and they never do. */
  cards: Array<Pick<Card, "id" | "project" | "kind" | "question" | "ts">>;
  stalls: DigestStall[];
  accounts: Array<Pick<AccountView, "name" | "agent" | "headroom" | "exhausted" | "resetsAt"> & Partial<Pick<AccountView, "heardAt">>>;
  /** A project's short name on the board. */
  name: (project: string) => string;
}

/** One line of the digest; a line about a card carries the card's address on the board. */
export interface DigestLine {
  text: string;
  href?: string;
}

export interface Digest {
  at: number;
  lines: DigestLine[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const two = (n: number) => String(n).padStart(2, "0");
const clock = (ts: number) => {
  const d = new Date(ts);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** The pull request a merge or deploy event names, as `#41`; null when it names none. */
const prOf = (summary: string): string | null => summary.match(/pull request #(\d+)/)?.[1] ?? null;

/** The card's question on one line, cut for a phone. */
function firstLine(question: string, max = 90): string {
  const line = question.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** `widgets #41, #43 · gadgets #100`: the pull requests by project, in the order they came. */
function byProject(items: Array<{ project: string; pr: string }>, name: (p: string) => string): string {
  const groups = new Map<string, string[]>();
  for (const x of items) {
    const list = groups.get(x.project) ?? [];
    if (!list.includes(x.pr)) list.push(x.pr);
    groups.set(x.project, list);
  }
  return [...groups].map(([p, prs]) => `${name(p)} ${prs.map((n) => `#${n}`).join(", ")}`).join(" · ");
}

/**
 * The digest's lines from the window, at most ten: shipped (merges and deploys), stuck (each stall
 * with why), what waits for the owner (each open card with its address), and one line on the
 * accounts' headroom. Null when nothing shipped, nothing is stuck and nothing waits: an empty day
 * sends nothing, headroom alone is not news.
 */
export function digestView(input: DigestInput): Digest | null {
  const { name } = input;
  const inWindow = input.events.filter((e) => e.ts > input.since && e.ts <= input.now);
  const merged = inWindow.filter((e) => e.type === "pr.merged").flatMap((e) => (prOf(e.summary) ? [{ project: e.project, pr: prOf(e.summary)! }] : []));
  const live = inWindow.filter((e) => e.type === "deploy.live").flatMap((e) => (prOf(e.summary) ? [{ project: e.project, pr: prOf(e.summary)! }] : []));
  const failedDeploys = inWindow.filter((e) => e.type === "deploy.failed").length;
  const cards = input.cards.filter((c) => c.kind !== "task").sort((a, b) => a.ts - b.ts);
  if (!merged.length && !live.length && !failedDeploys && !input.stalls.length && !cards.length) return null;

  const lines: DigestLine[] = [];
  if (merged.length || live.length) {
    const parts = [merged.length ? `${plural(merged.length, "merge")}: ${byProject(merged, name)}` : "", live.length ? `${plural(live.length, "deploy")} live${merged.length ? "" : `: ${byProject(live, name)}`}` : ""].filter(Boolean);
    lines.push({ text: `Shipped: ${parts.join("; ")}` });
  } else if (!failedDeploys) {
    lines.push({ text: "Shipped: nothing" });
  }
  if (failedDeploys) lines.push({ text: `${plural(failedDeploys, "deploy")} failed: see Done` });

  const stalls = input.stalls.slice(0, 3);
  for (const s of stalls) lines.push({ text: `Stuck: ${name(s.project)}, ${s.reason}` });
  if (input.stalls.length > stalls.length) lines.push({ text: `and ${plural(input.stalls.length - stalls.length, "more stall")}` });

  if (cards.length) {
    lines.push({ text: `${plural(cards.length, "decision")} waiting on you`, href: "#/inbox" });
    const room = Math.max(0, DIGEST_LINES - lines.length - 1);
    for (const c of cards.slice(0, room)) lines.push({ text: `${name(c.project)}: ${firstLine(c.question)}`, href: `#/inbox/${c.id}` });
    if (cards.length > room && room > 0) lines[lines.length - 1] = { text: `${name(cards[room - 1]!.project)}: ${firstLine(cards[room - 1]!.question, 60)} and ${cards.length - room} more`, href: "#/inbox" };
  }

  if (input.accounts.length) {
    // An account nobody measured yet counts as half for the pool, but the digest says so rather than a number.
    const words = input.accounts.map((a) => (a.exhausted ? `${a.name} out${a.resetsAt ? ` until ${clock(a.resetsAt)}` : ""}` : a.heardAt === null ? `${a.name} not measured yet` : `${a.name} ${Math.round(a.headroom * 100)}% left`));
    lines.push({ text: `Headroom: ${words.join(", ")}` });
  }
  return { at: input.now, lines: lines.slice(0, DIGEST_LINES) };
}

/** The digest as one text, for the phone and the event. */
export function digestText(digest: Pick<Digest, "lines">): string {
  return digest.lines.map((l) => l.text).join("\n");
}

/** The lines back from the event's text, for the board. A line naming a card (`#/inbox/12` kept in parentheses) carries its address. */
export function digestLines(text: string): DigestLine[] {
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const m = l.match(/^(.*?)\s*\((#\/inbox(?:\/\d+)?)\)$/);
      return m ? { text: m[1]!, href: m[2]! } : { text: l };
    });
}

/** The event's text: each line with its address in parentheses, so the board reads it back. */
export function digestEventText(digest: Pick<Digest, "lines">): string {
  return digest.lines.map((l) => (l.href ? `${l.text} (${l.href})` : l.text)).join("\n");
}

/** The digest's times of day as the machine keeps them; null when the text is not times of day. */
export function digestSlots(at: string): Slot[] | null {
  return parseSlots(at);
}

/**
 * Whether a digest is due now: the machine's digest is on, one of its slots has passed today and
 * was not sent yet (`last` is the slot sent last, kept as a setting). The slot's key, or null.
 */
export function digestDue(config: { on: boolean; at: string }, now: Date, last: string | null): string | null {
  if (!config.on) return null;
  const slots = parseSlots(config.at);
  if (!slots) return null;
  return dueSlot(slots, now, last);
}

/** The label Home gives the latest digest: this morning's, this evening's, yesterday's, or the day it was written. */
export function digestLabel(at: number, now: number): string {
  const d = new Date(at);
  const n = new Date(now);
  const sameDay = d.toDateString() === n.toDateString();
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1).toDateString() === d.toDateString();
  const part = d.getHours() < 12 ? "morning" : "evening";
  if (sameDay) return `this ${part}'s digest`;
  if (yesterday) return `yesterday ${part}'s digest`;
  return `the digest of ${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}`;
}

export { issueRef };
