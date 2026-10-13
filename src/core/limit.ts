// A session stopped on its agent's usage limit, read off its screen or its last message: what it is
// and when it lifts. Pure: the adapters say the words, the run manager and the dispatcher act on it.

export interface AgentLimit {
  /** The limit, named by the agent: "Claude's usage limit". */
  what: string;
  /** When the limit lifts, when the agent says; null when it does not. */
  resetsAt: number | null;
}

/** A limit the daemon's runs are stopped on: the agent whose limit it is, since when, and how many runs it holds. */
export interface LimitState extends AgentLimit {
  agent: string;
  /** The account the runs are stopped on; null on the owner's own login. */
  account?: string | null;
  since: number;
  runs: number;
}

/** The lines that say a limit was hit; "has reset" is the agent resuming, never a hit. */
const HIT = [/\bhit your (?:usage |rate )?limit\b/i, /\busage limit\b/i, /\brate limit\b.*\b(?:reached|exceeded|hit|resets?)\b/i, /\b(?:reached|exceeded|hit)\b.*\brate limit\b/i, /\blimit reached\b/i];
const NOT_A_HIT = /\b(?:has|have|was|were) (?:been )?reset\b|\blimit reset\b/i;
/** How many of the last non-empty lines are read: a screen's tail, or the end of a message. */
const TAIL = 12;

const AT = /\bresets?\b(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
const IN = /\bresets?\s+in\s+(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?\b/i;

/** The reset time a limit line names, as a time after `now`: `resets 11am`, `resets at 11:30`, `resets in 2h 15m`; null when it names none. */
export function resetTime(line: string, now: number): number | null {
  const rel = IN.exec(line);
  if (rel && (rel[1] || rel[2])) return now + Number(rel[1] ?? 0) * 3_600_000 + Number(rel[2] ?? 0) * 60_000;
  const abs = AT.exec(line);
  if (!abs) return null;
  let hours = Number(abs[1]);
  const minutes = Number(abs[2] ?? 0);
  const half = abs[3]?.toLowerCase();
  if (half === "pm" && hours < 12) hours += 12;
  if (half === "am" && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** The limit the text's tail says the session stopped on, named `what`; null when it says none. */
export function readLimit(text: string, now: number, what: string): AgentLimit | null {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-TAIL);
  for (const line of lines.reverse()) {
    if (NOT_A_HIT.test(line) || !HIT.some((re) => re.test(line))) continue;
    return { what, resetsAt: resetTime(line, now) };
  }
  return null;
}

const two = (n: number) => String(n).padStart(2, "0");

/** The reset time as a clock time, `~11:00`, and `tomorrow` when it is not today's. */
export function resumesAt(resetsAt: number, now: number): string {
  const at = new Date(resetsAt);
  const clock = `~${two(at.getHours())}:${two(at.getMinutes())}`;
  return at.toDateString() === new Date(now).toDateString() ? clock : `${clock} tomorrow`;
}

/** The one line everything says: `Claude's usage limit, resumes ~11:00`, or `Claude's usage limit, no reset time given`. */
export function limitLine(limit: AgentLimit, now: number): string {
  return `${limit.what}, ${limit.resetsAt != null ? `resumes ${resumesAt(limit.resetsAt, now)}` : "no reset time given"}`;
}

/** The limits runs are stopped on, one per agent: the latest reset time known, the earliest hit, the runs held. */
export function limitsByAgent(states: LimitState[]): Map<string, LimitState> {
  const out = new Map<string, LimitState>();
  for (const s of states) {
    const seen = out.get(s.agent);
    if (!seen) out.set(s.agent, { ...s });
    else {
      seen.runs += s.runs;
      seen.since = Math.min(seen.since, s.since);
      if (s.resetsAt != null && (seen.resetsAt == null || s.resetsAt > seen.resetsAt)) seen.resetsAt = s.resetsAt;
    }
  }
  return out;
}
