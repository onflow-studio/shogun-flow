// The Activity page: every event of a project (or of every project), newest first, sorted into kinds the owner filters by.

import type { EventRow } from "./core/types.ts";

export const ACTIVITY_KINDS = ["runs", "prs", "cards", "settings", "labels", "daemon"] as const;
/** The kinds, and `merges`: the merges alone, within pull requests and merges, where "merged today" links to. */
export type ActivityKind = (typeof ACTIVITY_KINDS)[number] | "merges";

/** Each kind's name on the page. */
export const KIND_NAMES: Record<ActivityKind, string> = {
  runs: "runs",
  prs: "pull requests and merges",
  cards: "cards and answers",
  settings: "settings and HR",
  labels: "labels",
  daemon: "daemon",
  merges: "merges",
};

/**
 * The daemon's events an owner wants to see on day 30: the machine slept, the service installed or removed, a new
 * version started, a sweep. They show under "everything" and under daemon alike.
 */
export const DAEMON_SHOWN = ["machine.slept", "service.installed", "service.removed", "version.started", "sweep"];

/** What "everything" leaves out: the daemon's own plumbing, shown only under its chip. */
export const PLUMBING = { types: ["project.serve", "spool.read", "cleanup", "import"], prefixes: [] as string[] };

/** The event types of every kind but runs: the types named, and every type that starts with a prefix. Runs is the rest. */
export const KIND_TYPES: Record<Exclude<ActivityKind, "runs">, { types: string[]; prefixes: string[] }> = {
  prs: { types: ["pr", "fix.conflict", "fix.update"], prefixes: ["pr.", "merge."] },
  cards: { types: ["card", "answer", "permission"], prefixes: ["card.", "notify."] },
  settings: { types: ["settings", "mode", "setup", "env", "machine", "secret", "phone.test", "project.add", "project.order", "project.reserve", "role.add", "role.change", "role.remove"], prefixes: ["settings.", "hr."] },
  labels: { types: ["tracker"], prefixes: ["tracker.", "issues."] },
  daemon: { types: [...PLUMBING.types, ...DAEMON_SHOWN], prefixes: PLUMBING.prefixes },
  merges: { types: ["pr.merged"], prefixes: [] },
};

export function eventKind(type: string): (typeof ACTIVITY_KINDS)[number] {
  for (const [kind, { types, prefixes }] of Object.entries(KIND_TYPES)) {
    if (kind !== "merges" && (types.includes(type) || prefixes.some((p) => type.startsWith(p)))) return kind as (typeof ACTIVITY_KINDS)[number];
  }
  return "runs";
}

/** The merge line's steps, named in plain words in the type column; any other type shows as it is. */
const TYPE_NAMES: Record<string, string> = {
  "merge.wait": "in line",
  "merge.update": "updating branch",
  "merge.updated": "branch updated",
  "merge.reread": "read again",
  "merge.reread.place": "waits for a place",
  "merge.conflict": "conflict",
  "fix.conflict": "resolving conflict",
  "merge.red": "red after update",
  "fix.update": "fixing the update",
  "merge.held": "left to owner",
  "merge.failed": "not merged",
  "merge.refused": "merge refused",
};

export const typeName = (type: string): string => TYPE_NAMES[type] ?? type;

/** A search for a number (`#125`, `125`): an issue's or a pull request's, matched whole, never `#1250`. */
export const searchedNumber = (q: string): string | null => /^#?(\d+)$/.exec(q.trim())?.[1] ?? null;

export const isKind = (x: unknown): x is ActivityKind => typeof x === "string" && (x === "merges" || (ACTIVITY_KINDS as readonly string[]).includes(x));

/** One row of the page: the event, with its run's issue, title and role when it has a run. */
export interface ActivityRow extends EventRow {
  issue: string | null;
  title: string | null;
  role: string | null;
}

/** Who did it: an agent is named by its run's role; the owner, shogun-flow's parts and HR by themselves. */
export function who(e: { actor: string; role: string | null }): string {
  return e.actor === "agent" && e.role ? e.role : e.actor;
}

/**
 * A row's summary as the page shows it: a status change names its run's role (`builder: working → done`), a path
 * inside the repository reads relative to it (`.shogun/worktrees/issue-125`), the repository itself as `.`, and
 * any other path in the home directory from `~`.
 */
export function summaryOf(e: { type: string; summary: string; role: string | null }, repo: string | null, home: string | null): string {
  let s = e.summary;
  const strip = (dir: string | null, as: string) => {
    const d = dir?.replace(/\/+$/, "");
    if (!d) return;
    s = s.split(`${d}/`).join(as ? `${as}/` : "").replace(new RegExp(`${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g"), as || ".");
  };
  strip(repo, "");
  strip(home, "~");
  return e.type === "status" && e.role ? `${e.role}: ${s}` : s;
}

/** The local day an event happened, to draw a line between days. */
export const dayKey = (ts: number): string => new Date(ts).toDateString();

/** A day's line: `today`, `yesterday`, or `Mon 12 Oct` (with its year when not this year's). */
export function dayLabel(ts: number, now: number): string {
  const day = new Date(ts);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const back = Math.round((midnight(new Date(now)) - midnight(day)) / 86_400_000);
  if (back === 0) return "today";
  if (back === 1) return "yesterday";
  const weekday = day.toLocaleDateString("en-GB", { weekday: "short" });
  const date = day.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(day.getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) });
  return `${weekday} ${date}`;
}
