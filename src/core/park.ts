// A parked issue waits for the world to change: a date, a URL that answers, a package version on
// the registry, an issue elsewhere closed, a pull request merged, or the project's own work landing
// (another of its issues, one of its pull requests, the base branch green again). The owner parks it
// from a stuck or blocked card ("wait until 2026-10-20", "wait for pkg@1.2.3", "wait for #41"); a
// builder blocked only on the project's own work (`waitOf`) or triage's `waits` parks it with no
// card. The daemon probes it (read only, no shell) and puts the issue back on its queue when the
// probe clears. A builder whose line opens with such a wait but asks more keeps its card and its
// live session, watched on the same probe (`waitHead`, `Watch`): once the work lands the session is
// told to carry on. Everything here is pure: the run manager fetches and keeps the setting.
import { issueRef } from "./outcome.ts";
import type { Checks } from "./types.ts";

/** What a parked issue waits for. */
export type Probe =
  | { kind: "date"; until: number }
  | { kind: "url"; url: string }
  | { kind: "package"; name: string; version: string }
  | { kind: "issue"; repo: string; number: number }
  | { kind: "pr"; repo: string; number: number }
  /** An issue of this project, by its tracker id (`41`, `ENG-12`): landed once closed, or a run on it merged. */
  | { kind: "work"; issue: string }
  /** A pull request of this project: landed once merged. */
  | { kind: "work-pr"; pr: number }
  /** The base branch's checks: green again. */
  | { kind: "base"; branch: string };

/** The probes on the project's own work. */
const WORK: Probe["kind"][] = ["work", "work-pr", "base"];

/** Whether the probe waits on the project's own work, read every pass of the follow rather than hourly. */
export function onWork(probe: Probe): boolean {
  return WORK.includes(probe.kind);
}

/** A park as the setting keeps it (`<project>:park:<issue>`). */
export interface Park {
  probe: Probe;
  /** When the owner parked it. */
  since: number;
  /** The last probe's time; absent before the first. */
  probed?: number;
  /** Whether the owner was asked once about a probe failing for a month. */
  asked?: boolean;
  /** The card the ask opened, while it is open. */
  card?: number;
  /** Parked by shogun-flow or triage on the project's own work, not by the owner: asked about after a day. */
  auto?: boolean;
  /** The queue it goes back to: to plan; absent, to build. */
  back?: "plan";
  /** The issue's title and address, kept when it was parked, so the board shows it without a tracker read. */
  title?: string;
  url?: string;
}

/**
 * A watch, as the setting keeps it (`<project>:watch:<run>`): a live builder held on its blocked card,
 * whose line opened with a wait on open work of the project and asked more. Once the work lands its
 * session is told to carry on (`landedText`). Reset on every turn's end of the run.
 */
export interface Watch {
  probe: Probe;
  /** When the builder's turn ended on the line. */
  since: number;
  /** The last probe's time; absent before the first. */
  probed?: number;
}

/** How often a probe runs. */
export const PROBE_EVERY_MS = 60 * 60_000;
/** How often a probe on the project's own work runs: every pass of the follow. */
export const WORK_PROBE_MS = 3 * 60_000;
/** A probe failing this long asks the owner once. */
export const PARK_ASK_MS = 30 * 86_400_000;
/** A park shogun-flow or triage made, still waiting this long, asks the owner once. */
export const PARK_WORK_ASK_MS = 86_400_000;

const PACKAGE = /^(@?[a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)?)@(\d+\.\d+\.\d+(?:[-+][\w.]+)?)$/i;
const REPO = "[\\w.-]+\\/[\\w.-]+";

/** A piece of the project's own work, named on its own: an issue, a pull request, or the base branch. */
export type WorkRef = { kind: "issue"; id: string } | { kind: "pr"; pr: number } | { kind: "base" };

/**
 * A bare reference to the project's own work: `#41`, `41` or `ENG-12` (an issue), `PR #41`, `PR 41`
 * or `pull request #41` (a pull request), `base` (the base branch). Null for anything else.
 */
export function workRef(text: string): WorkRef | null {
  const t = text.trim();
  if (/^base$/i.test(t)) return { kind: "base" };
  let m = /^(?:pr|pull request)\s*#?(\d+)$/i.exec(t);
  if (m) return { kind: "pr", pr: Number(m[1]) };
  m = /^#?(\d+)$/.exec(t);
  if (m) return { kind: "issue", id: m[1]! };
  if (/^[A-Z][A-Z0-9]*-\d+$/.test(t)) return { kind: "issue", id: t };
  return null;
}

const OPENS = "(?:waits? (?:for|on)|waiting (?:for|on)|after|until|blocked (?:by|on)|needs|depends on)";
/** `#41`, `issue #41`, `PR 41`, `pull request #41` or a key, never a bare number: `blocked by 403` is a status code. */
const REF = "(?:(?:pr|pull request)\\s*#?\\d+|(?:issue\\s+)?#\\d+|[a-z][a-z0-9]*-\\d+)";
const LANDS = "(?:\\s+(?:merges|is merged|to merge|to be merged|merged|lands|to land|has landed|closes|is closed|to close))?(?:\\s+first)?";
const WAIT_LINE = new RegExp(`^${OPENS}\\s+(${REF})${LANDS}`, "i");
/** What may come between the wait and its explanation. */
const WHY = /^(?:\s*[:;,]\s*|\s+[-—–]\s+|\.\s+)/;
/** An explanation that asks for something besides the wait, or joins more work on. */
const MORE = /\?|^(?:and|or|but|unless)\b|\b(?:also|too|as well|meanwhile|in the meantime|you|your|owner|please|confirm|decide|let me know|(?:should|shall|can|could) (?:i|we))\b/i;
/** Work an explanation names: `#42`, `issue 42`, `PR 42`, `pull request #42`, `ENG-12`. */
const NAMED = /(?:\b(?:[Pp][Rr]|[Pp]ull [Rr]equest|[Ii]ssue)\s*#?\d+|#\d+|\b[A-Z][A-Z0-9]*-\d+)\b/g;

/**
 * Whether an explanation names work besides `ref` (another issue or pull request, or a bare `42` opening it, as in `#41, 42`): the wait is on more than one.
 * The run's own issue (`own`) is no more work: `waits for PR #41: it adds the column #7 needs`, said on #7.
 */
function namesMore(why: string, ref: WorkRef, own?: string): boolean {
  if (/^\d+\b/.test(why)) return true;
  return [...why.matchAll(NAMED)].some((m) => {
    const named = workRef(m[0].replace(/^issue\s*/i, ""));
    if (named?.kind === "issue" && own != null && named.id === own) return false;
    if (named?.kind === "issue" && ref.kind === "issue") return named.id !== ref.id;
    if (named?.kind === "pr" && ref.kind === "pr") return named.pr !== ref.pr;
    return true;
  });
}

/** The wait a `BLOCKED` sentence opens with, and what follows it; null when it opens with none, or with the base. */
function opening(reason: string): { ref: Exclude<WorkRef, { kind: "base" }>; rest: string } | null {
  const text = reason.trim().replace(/^[*_`\s]+|[*_`\s]+$/g, "");
  const m = WAIT_LINE.exec(text);
  if (!m) return null;
  const ref = workRef(m[1]!.replace(/^issue\s+/i, ""));
  if (!ref || ref.kind === "base") return null;
  return { ref, rest: text.slice(m[0].length) };
}

/**
 * The issue or pull request of the project a builder's `BLOCKED` sentence opens with (`waits for
 * PR #41`, `after ENG-12 merges`), whatever follows: another ask, more work. Never the base; null
 * when the sentence opens with no wait.
 */
export function waitHead(reason: string): WorkRef | null {
  return opening(reason)?.ref ?? null;
}

/**
 * A builder's `BLOCKED` sentence as the one piece of the project's work it waits for (an issue or a
 * pull request, never the base), or null. The sentence must say only that: `waits for #41`, `after
 * ENG-12 merges`, `blocked by PR #41`, `needs #41 first`, then at most an explanation after `:`,
 * `;`, `,`, ` - `, ` — ` or a full stop that names no other work (the run's own issue, `own`, is
 * none). Two references (`#41, #42`, `#41; #42 has to merge first`), more joined with `and`, or a
 * line that also asks for something are null: they go to the owner as a card.
 */
export function waitOf(reason: string, own?: string): WorkRef | null {
  const open = opening(reason);
  if (!open) return null;
  const { ref, rest } = open;
  if (rest === "" || rest === ".") return ref;
  const sep = WHY.exec(rest);
  if (!sep) return null;
  const why = rest.slice(sep[0].length);
  return MORE.test(why) || namesMore(why, ref, own) ? null : ref;
}

/** More work joined onto the wait a sentence opens with: `, #42`, ` and ENG-13`, `, and PR 44 to merge`. */
const JOINED = new RegExp(`^(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)(${REF})${LANDS}`, "i");

/**
 * Every piece of the project's work a builder's `BLOCKED` sentence waits for, when waiting is all it says:
 * `waits for ENG-12 and ENG-13`, `after #41, #42 and PR 44 merge`, then at most an explanation that asks
 * nothing. Null when the sentence opens with no wait or also asks for something (`MORE`): that is a card.
 */
export function waitList(reason: string): Array<Exclude<WorkRef, { kind: "base" }>> | null {
  const open = opening(reason);
  if (!open) return null;
  const refs = [open.ref];
  let rest = open.rest;
  for (let m = JOINED.exec(rest); m; m = JOINED.exec(rest)) {
    const ref = workRef(m[1]!.replace(/^issue\s+/i, ""));
    if (!ref || ref.kind === "base") break;
    refs.push(ref);
    rest = rest.slice(m[0].length);
  }
  rest = rest.replace(/^\s+(?:merge|land|close|are merged|are closed|have landed)\b/i, "");
  if (rest !== "" && rest !== ".") {
    const sep = WHY.exec(rest);
    if (!sep || MORE.test(rest.slice(sep[0].length))) return null;
  }
  return refs;
}

/**
 * Where a piece of work a run or a card names stands, as the tracker and the code host say: `done` (closed,
 * or merged here), `open`, `own` (the run's own issue), `parent` (the open issue the run's issue is a
 * sub-issue of: a container, never something to wait for), `unknown` when nothing could be read.
 */
export interface WorkState {
  /** As shown: `#41`, `ENG-12`, `PR #41`. */
  ref: string;
  is: "done" | "open" | "own" | "parent" | "unknown";
  /** The tracker's own word for its state (`Done`, `In Progress`), where it has one. */
  state?: string;
  /** When it closed, when the tracker says. */
  closedAt?: number | null;
}

/** Whether nothing named is left to wait for: every one is done, the run's own issue or its parent, and something was named. */
export function waitOver(states: WorkState[]): boolean {
  return states.length > 0 && states.every((s) => s.is !== "open" && s.is !== "unknown") && states.some((s) => s.is !== "own");
}

/** `ENG-12 is done`, `ENG-12 and ENG-14 are done; ENG-13 is only the parent of this issue, not work to wait for`. */
export function overWords(states: WorkState[]): string {
  const list = (refs: string[]) => (refs.length <= 1 ? (refs[0] ?? "") : `${refs.slice(0, -1).join(", ")} and ${refs.at(-1)}`);
  const done = states.filter((s) => s.is === "done").map((s) => s.ref);
  const parents = states.filter((s) => s.is === "parent").map((s) => s.ref);
  return [...(done.length ? [`${list(done)} ${done.length === 1 ? "is" : "are"} done`] : []), ...(parents.length ? [`${list(parents)} ${parents.length === 1 ? "is only the parent" : "are only parents"} of this issue, not work to wait for`] : [])].join("; ");
}

/** What a builder that ended `BLOCKED` on work already done is told, as the owner would: the wait is over, build. */
export function overText(states: WorkState[], base: string): string {
  return `${overWords(states)}: build on ${base} now. Bring ${base} into your branch (git fetch origin, then merge origin/${base}), finish the issue, and end with READY PR <number>. If something else still holds you, end with BLOCKED: <one sentence> again.`;
}

/** How many pieces of work a card's states are read for. */
export const REFS_MAX = 6;

/** The work a text names (`#42`, `ENG-12`, `PR 42`), each once, in order, at most `REFS_MAX`: what a card's states are read for. */
export function refsIn(text: string): Array<Exclude<WorkRef, { kind: "base" }>> {
  const seen = new Set<string>();
  const out: Array<Exclude<WorkRef, { kind: "base" }>> = [];
  for (const m of text.matchAll(NAMED)) {
    const ref = workRef(m[0].replace(/^issue\s*/i, ""));
    if (!ref || ref.kind === "base") continue;
    const key = ref.kind === "pr" ? `pr ${ref.pr}` : ref.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length === REFS_MAX) break;
  }
  return out;
}

/**
 * The states as one line, for triage's `{{refs}}`, whose session cannot reach every tracker:
 * `ENG-12: Done (closed 2026-12-09), ENG-13: parent of this issue, open, #41: not read`.
 */
export function refsLine(states: WorkState[]): string {
  if (!states.length) return "(the card names no other issue or pull request)";
  const day = (ts: number) => new Date(ts).toISOString().slice(0, 10);
  return states
    .map((s) => {
      const word = s.is === "done" ? `${s.state ?? "done"}${s.closedAt ? ` (closed ${day(s.closedAt)})` : s.state ? " (closed)" : ""}` : s.is === "parent" ? "parent of this issue, open" : s.is === "own" ? "this run's own issue" : s.is === "open" ? `${s.state ? `${s.state}, ` : ""}open` : "not read";
      return `${s.ref}: ${word}`;
    })
    .join(", ");
}

/**
 * The owner's words as a probe: `wait until 2026-10-20` (a date, local midnight; `wait until 3 days`
 * or `wait 3 days` counts from now), `wait for https://…` (answers 200), `wait for pkg@1.2.3` (on
 * npm's registry), `wait for owner/repo#12` (closed), `wait for owner/repo PR 34` (merged), and the
 * project's own work: `wait for #41` or `wait for ENG-12` (landed), `wait for PR #41` (merged). Null
 * when the text is none of these.
 */
export function parseWait(text: string, now = Date.now()): Probe | null {
  const t = text.trim().replace(/[.!]+$/, "");
  let m = /^wait\s+(?:until\s+|for\s+)?(\d{4})-(\d{2})-(\d{2})$/i.exec(t);
  if (m) {
    const until = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    return Number.isFinite(until) ? { kind: "date", until } : null;
  }
  m = /^wait\s+(?:until\s+|for\s+)?(\d+)\s+(day|days|week|weeks|hour|hours)$/i.exec(t);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2]!.toLowerCase().startsWith("week") ? 7 * 86_400_000 : m[2]!.toLowerCase().startsWith("day") ? 86_400_000 : 3_600_000;
    return { kind: "date", until: now + n * unit };
  }
  m = /^wait\s+(?:for|until)\s+(\S+)$/i.exec(t) ?? /^wait\s+(?:for|until)\s+(.+)$/i.exec(t);
  if (!m) return null;
  const what = m[1]!.trim();
  if (/^https?:\/\/\S+$/i.test(what)) return { kind: "url", url: what };
  const pkg = PACKAGE.exec(what);
  if (pkg) return { kind: "package", name: pkg[1]!, version: pkg[2]! };
  const issue = new RegExp(`^(${REPO})#(\\d+)$`).exec(what);
  if (issue) return { kind: "issue", repo: issue[1]!, number: Number(issue[2]) };
  const pr = new RegExp(`^(${REPO})\\s+(?:pr|pull request)\\s*#?(\\d+)$`, "i").exec(what);
  if (pr) return { kind: "pr", repo: pr[1]!, number: Number(pr[2]) };
  // The project's own work, never a bare number: `wait for 41` says too little.
  const work = /^\d+$/.test(what) ? null : workRef(what);
  if (work?.kind === "issue") return { kind: "work", issue: work.id };
  if (work?.kind === "pr") return { kind: "work-pr", pr: work.pr };
  return null;
}

/** The probe in a few words: `20 Oct`, `https://…`, `pkg 1.2.3 on the registry`, `owner/repo#12 closed`, `owner/repo PR 34 merged`, `#41`, `pull request #41`, `main's checks`. */
export function probeText(p: Probe): string {
  if (p.kind === "date") return new Date(p.until).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  if (p.kind === "url") return p.url;
  if (p.kind === "package") return `${p.name} ${p.version} on the registry`;
  if (p.kind === "issue") return `${p.repo}#${p.number} closed`;
  if (p.kind === "work") return issueRef(p.issue);
  if (p.kind === "work-pr") return `pull request #${p.pr}`;
  if (p.kind === "base") return `${p.branch}'s checks`;
  return `${p.repo} PR ${p.number} merged`;
}

/** Why the issue goes back to its queue once the probe cleared: `the date came, 20 Oct`, `#41 landed`, `main's checks are green again`. */
export function clearedText(p: Probe): string {
  if (p.kind === "date") return `the date came, ${probeText(p)}`;
  if (p.kind === "work" || p.kind === "work-pr") return `${probeText(p)} landed`;
  if (p.kind === "base") return `${probeText(p)} are green again`;
  return `what it waited for came: ${probeText(p)}`;
}

/**
 * What a live builder held on its blocked card is told once the work its line opened with landed
 * (a watch): bring the base in, finish, and end as any builder does.
 */
export function landedText(probe: Probe, base: string): string {
  const what = probe.kind === "work-pr" ? `${probeText(probe)} has merged into ${base}` : probe.kind === "work" ? `${probeText(probe)} has landed on ${base}` : clearedText(probe);
  return `${what}. Bring ${base} into your branch (git fetch origin, then merge origin/${base}), finish the issue, and end with READY PR <number>. If something else still holds you, end with BLOCKED: <one sentence> again.`;
}

/** What the probe needs read, so the run manager fetches only that. */
export type ProbeInput = { status?: number; versions?: string[]; issueState?: "open" | "closed"; prState?: "open" | "closed" | "merged"; work?: "open" | "closed" | "merged"; base?: Checks };

/** Whether the probe clears on what was read. A read that failed (nothing in the input) never clears. */
export function probeResult(p: Probe, input: ProbeInput, now = Date.now()): boolean {
  if (p.kind === "date") return now >= p.until;
  if (p.kind === "url") return input.status != null && input.status >= 200 && input.status < 300;
  if (p.kind === "package") return !!input.versions?.includes(p.version);
  if (p.kind === "issue") return input.issueState === "closed";
  if (p.kind === "work") return input.work === "closed" || input.work === "merged";
  if (p.kind === "base") return input.base === "green";
  return input.prState === "merged";
}

/** Whether the probe is due: never run, or an hour since the last (the project's own work: every pass of the follow). A date needs no read: it is due when it passes. A watch's too. */
export function probeDue(park: Pick<Park, "probe" | "probed">, now = Date.now()): boolean {
  if (park.probe.kind === "date") return now >= park.probe.until;
  return park.probed == null || now - park.probed >= (onWork(park.probe) ? WORK_PROBE_MS : PROBE_EVERY_MS);
}

/** Whether the park has failed its probes long enough to ask the owner once: a month for the owner's own, a day for one shogun-flow made. */
export function parkStale(park: Park, now = Date.now()): boolean {
  return !park.asked && park.probe.kind !== "date" && now - park.since >= (park.auto ? PARK_WORK_ASK_MS : PARK_ASK_MS);
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** When it was parked, in words a person reads: `Tuesday` within the week, else the date. */
export function sinceText(since: number, now = Date.now()): string {
  const d = new Date(since);
  if (now - since < 7 * 86_400_000) return DAY_NAMES[d.getDay()]!;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** The line Home and the Timeline say: `waiting for pkg 1.2.3 on the registry since Tuesday`; a date: `waiting until 20 Oct`. */
export function parkLine(park: Park, now = Date.now()): string {
  return park.probe.kind === "date" ? `waiting until ${probeText(park.probe)}` : `waiting for ${probeText(park.probe)} since ${sinceText(park.since, now)}`;
}

/** A park as the board reads it. */
export interface ParkView {
  issue: string;
  probe: Probe;
  since: number;
  line: string;
  what: string;
  /** Parked by shogun-flow or triage on the project's own work. */
  auto?: boolean;
  /** Goes back to the plan queue, not the build one. */
  back?: "plan";
  title?: string;
  url?: string;
}

export function parkView(issue: string, park: Park, now = Date.now()): ParkView {
  const { auto, back, title, url } = park;
  return { issue, probe: park.probe, since: park.since, line: parkLine(park, now), what: probeText(park.probe), ...(auto ? { auto } : {}), ...(back ? { back } : {}), ...(title ? { title } : {}), ...(url ? { url } : {}) };
}
