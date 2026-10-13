// A parked issue waits for the world to change: a date, a URL that answers, a package version on
// the registry, an issue elsewhere closed, a pull request merged. The owner parks it from a stuck or
// blocked card ("wait until 2026-10-20", "wait for pkg@1.2.3"), the daemon probes once an hour
// (read only, no shell) and puts the issue back to ready when the probe clears. Everything here is
// pure: the run manager fetches and keeps the setting.

/** What a parked issue waits for. */
export type Probe =
  | { kind: "date"; until: number }
  | { kind: "url"; url: string }
  | { kind: "package"; name: string; version: string }
  | { kind: "issue"; repo: string; number: number }
  | { kind: "pr"; repo: string; number: number };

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
}

/** How often a probe runs. */
export const PROBE_EVERY_MS = 60 * 60_000;
/** A probe failing this long asks the owner once. */
export const PARK_ASK_MS = 30 * 86_400_000;

const PACKAGE = /^(@?[a-z0-9][\w.-]*(?:\/[a-z0-9][\w.-]*)?)@(\d+\.\d+\.\d+(?:[-+][\w.]+)?)$/i;
const REPO = "[\\w.-]+\\/[\\w.-]+";

/**
 * The owner's words as a probe: `wait until 2026-10-20` (a date, local midnight; `wait until 3 days`
 * or `wait 3 days` counts from now), `wait for https://…` (answers 200), `wait for pkg@1.2.3` (on
 * npm's registry), `wait for owner/repo#12` (closed), `wait for owner/repo PR 34` (merged). Null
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
  return null;
}

/** The probe in a few words: `20 Oct`, `https://…`, `pkg 1.2.3 on the registry`, `owner/repo#12 closed`, `owner/repo PR 34 merged`. */
export function probeText(p: Probe): string {
  if (p.kind === "date") return new Date(p.until).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  if (p.kind === "url") return p.url;
  if (p.kind === "package") return `${p.name} ${p.version} on the registry`;
  if (p.kind === "issue") return `${p.repo}#${p.number} closed`;
  return `${p.repo} PR ${p.number} merged`;
}

/** What the probe needs read, so the run manager fetches only that. */
export type ProbeInput = { status?: number; versions?: string[]; issueState?: "open" | "closed"; prState?: "open" | "closed" | "merged" };

/** Whether the probe clears on what was read. A read that failed (nothing in the input) never clears. */
export function probeResult(p: Probe, input: ProbeInput, now = Date.now()): boolean {
  if (p.kind === "date") return now >= p.until;
  if (p.kind === "url") return input.status != null && input.status >= 200 && input.status < 300;
  if (p.kind === "package") return !!input.versions?.includes(p.version);
  if (p.kind === "issue") return input.issueState === "closed";
  return input.prState === "merged";
}

/** Whether the probe is due: never run, or an hour since the last. A date needs no read: it is due when it passes. */
export function probeDue(park: Park, now = Date.now()): boolean {
  if (park.probe.kind === "date") return now >= park.probe.until;
  return park.probed == null || now - park.probed >= PROBE_EVERY_MS;
}

/** Whether the park has failed its probes long enough to ask the owner once. */
export function parkStale(park: Park, now = Date.now()): boolean {
  return !park.asked && park.probe.kind !== "date" && now - park.since >= PARK_ASK_MS;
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
}

export function parkView(issue: string, park: Park, now = Date.now()): ParkView {
  return { issue, probe: park.probe, since: park.since, line: parkLine(park, now), what: probeText(park.probe) };
}
