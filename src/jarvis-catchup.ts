// What changed since the owner last talked to Jarvis: a short spoken catch-up a new talk opens with,
// and the longer list the brief carries so Jarvis can say more when asked. Pure: the daemon reads the
// events over every served project since the last talk ended (`LAST_TALK`, kept by the daemon, never
// only in the browser) and the cards opened since that still wait.
import type { Card, EventRow } from "./core/types.ts";

/** The setting the last moment a talk was live is kept in: a talk's start, each brief it asked for, its end. */
export const LAST_TALK = "machine:jarvis.last";
/** The catch-up looks back this far at most, however long the owner was away. */
export const CATCHUP_WINDOW_MS = 7 * 24 * 3_600_000;
/** At most this many sentences in the greeting; the brief carries up to `CATCHUP_BRIEF`. */
export const CATCHUP_SPOKEN = 3;
export const CATCHUP_BRIEF = 10;

/** Cards about a run that stopped, rather than a question: the run got stuck. */
const STUCK_KINDS = new Set(["blocked", "failed", "idle", "stuck"]);

export interface CatchUpInput {
  /** When the last talk ended; null before the first talk ever. */
  since: number | null;
  now: number;
  events: Array<Pick<EventRow, "project" | "ts" | "type" | "summary">>;
  /** The cards open now (the inbox's), with when each opened. */
  cards: Array<Pick<Card, "project" | "kind" | "ts">>;
}

export interface CatchUp {
  since: number;
  /** Plain spoken sentences, what matters most first. */
  lines: string[];
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const count = (n: number) => WORDS[n] ?? String(n);
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const short = (project: string) => project.slice(project.indexOf("/") + 1);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** `widgets and gadgets`, `widgets, gadgets and tools`. */
function names(projects: string[]): string {
  const list = [...new Set(projects.map(short))];
  return list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** `pull request 41 on widgets`, `pull requests 41 and 43 on widgets`, by project. */
function prsSaid(items: Array<{ project: string; n: string }>): string {
  const groups = new Map<string, string[]>();
  for (const x of items) {
    const list = groups.get(x.project) ?? [];
    if (!list.includes(x.n)) list.push(x.n);
    groups.set(x.project, list);
  }
  return [...groups]
    .map(([p, ns]) => {
      const shown = ns.length > 3 ? [...ns.slice(0, 2), `${count(ns.length - 2)} more`] : ns;
      const joined = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
      return `${ns.length === 1 ? "pull request" : "pull requests"} ${joined} on ${short(p)}`;
    })
    .join(", and ");
}

const prOf = (summary: string) => summary.match(/pull request #(\d+)/)?.[1] ?? null;
const issueOf = (summary: string) => summary.match(/^#?([A-Za-z]*-?\d+)/)?.[1] ?? null;
const spokenIssue = (id: string) => (/^\d+$/.test(id) ? `issue ${id}` : id);

/**
 * The catch-up since the last talk: new questions for the owner, failed deploys, pull requests still
 * red, runs that got stuck, what merged and went live, issues parked or back. Null on the first talk
 * ever or when nothing worth saying happened.
 */
export function jarvisCatchUp(input: CatchUpInput): CatchUp | null {
  if (input.since === null) return null;
  const since = Math.max(input.since, input.now - CATCHUP_WINDOW_MS);
  const events = input.events.filter((e) => e.ts > since && e.ts <= input.now);
  const fresh = input.cards.filter((c) => c.ts > since);
  const lines: string[] = [];

  const asks = fresh.filter((c) => !STUCK_KINDS.has(c.kind));
  if (asks.length) lines.push(`${cap(plural(asks.length, "new question"))} ${asks.length === 1 ? "waits" : "wait"} for you, on ${names(asks.map((c) => c.project))}.`);

  const failed = events.filter((e) => e.type === "deploy.failed");
  if (failed.length) lines.push(failed.length === 1 ? `A deploy failed on ${short(failed[0]!.project)}.` : `${cap(plural(failed.length, "deploy"))} failed, on ${names(failed.map((e) => e.project))}.`);

  // A pull request that turned red and is red still at the end of the window.
  const state = new Map<string, { project: string; n: string; red: boolean }>();
  for (const e of events) {
    if (e.type !== "pr.red" && e.type !== "pr.green") continue;
    const n = prOf(e.summary);
    if (n) state.set(`${e.project}#${n}`, { project: e.project, n, red: e.type === "pr.red" });
  }
  const red = [...state.values()].filter((s) => s.red);
  if (red.length) lines.push(`${cap(prsSaid(red))} turned red.`);

  const stuck = fresh.filter((c) => STUCK_KINDS.has(c.kind));
  if (stuck.length) lines.push(`${cap(plural(stuck.length, "run"))} got stuck, on ${names(stuck.map((c) => c.project))}.`);

  const merged = events.filter((e) => e.type === "pr.merged").flatMap((e) => (prOf(e.summary) ? [{ project: e.project, n: prOf(e.summary)! }] : []));
  const live = events.filter((e) => e.type === "deploy.live" && prOf(e.summary)).length;
  if (merged.length) lines.push(`${cap(prsSaid(merged))} merged${live ? `, and ${live === 1 ? "one deploy" : `${count(live)} deploys`} went live` : ""}.`);
  else if (live) lines.push(`${cap(plural(live, "deploy"))} went live.`);

  const parked = events.filter((e) => e.type === "issues.park").flatMap((e) => (issueOf(e.summary) ? [{ project: e.project, id: issueOf(e.summary)! }] : []));
  const back = events.filter((e) => e.type === "issues.unpark").flatMap((e) => (issueOf(e.summary) ? [{ project: e.project, id: issueOf(e.summary)! }] : []));
  const issues = (xs: typeof parked) => (xs.length === 1 ? `${spokenIssue(xs[0]!.id)} on ${short(xs[0]!.project)}` : `${plural(xs.length, "issue")} on ${names(xs.map((x) => x.project))}`);
  if (parked.length) lines.push(`${cap(issues(parked))} ${parked.length === 1 ? "was" : "were"} parked.`);
  if (back.length) lines.push(`${cap(issues(back))} came back to the queue.`);

  return lines.length ? { since, lines: lines.slice(0, CATCHUP_BRIEF) } : null;
}

/** The greeting's words after the salute: `Since we last talked, …`, at most `CATCHUP_SPOKEN` sentences. */
export function catchUpSpoken(c: CatchUp): string {
  const [first, ...rest] = c.lines.slice(0, CATCHUP_SPOKEN);
  if (!first) return "";
  return [`Since we last talked, ${first.charAt(0).toLowerCase()}${first.slice(1)}`, ...rest].join(" ");
}

/** The brief's section, so Jarvis can say more when asked. */
export function catchUpBrief(c: CatchUp): string {
  const at = new Date(c.since).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" });
  return [`## Since the owner's last talk (${at})`, ...c.lines].join("\n");
}
