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
 * version started, a sweep, the sandbox probe. They show under "everything" and under daemon alike.
 */
export const DAEMON_SHOWN = ["digest", "digest.failed", "machine.slept", "service.installed", "service.removed", "version.started", "sweep", "sweep.reaped", "worktree.removed", "loop.restarted", "github.paused", "github.resumed", "runs.closed", "runs.close-failed", "sandbox.probe", "sandbox.probe-open", "sandbox.probe-failed"];

/** What "everything" leaves out: the daemon's own plumbing, shown only under its chip. */
export const PLUMBING = { types: ["project.serve", "spool.read", "cleanup", "import"], prefixes: [] as string[] };

/** The event types of every kind but runs: the types named, and every type that starts with a prefix. Runs is the rest. */
export const KIND_TYPES: Record<Exclude<ActivityKind, "runs">, { types: string[]; prefixes: string[] }> = {
  prs: { types: ["pr", "fix.conflict", "fix.update", "fix.fresh", "fix.base", "checks.wait", "blocked.pr", "fix.first"], prefixes: ["pr.", "merge.", "base.", "checks.rerun", "train."] },
  cards: { types: ["card", "answer", "permission", "secret.skipped"], prefixes: ["card.", "notify.", "triage.", "park.", "proposal.", "verify."] },
  settings: { types: ["settings", "host.allowed", "secret.granted", "secret.revoked", "mode", "setup", "env", "machine", "secret", "phone.test", "project.add", "project.order", "project.team", "project.reserve", "account.add", "account.remove", "account.pin", "board.linked", "role.add", "role.change", "role.remove"], prefixes: ["settings.", "hr.", "pm.", "owner.note", "remote."] },
  labels: { types: ["tracker", "issue.opened", "issue.comment"], prefixes: ["tracker.", "issues."] },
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
  "fix.fresh": "fixing the push",
  "fix.base": "fixing the base",
  "checks.wait": "waiting for checks",
  "base.red": "base is red",
  "base.green": "base is green",
  "checks.rerun": "checks run again",
  "checks.rerun.failed": "checks not run again",
  "pr.ready": "marked ready",
  "merge.held": "left to owner",
  "merge.failed": "not merged",
  "merge.refused": "merge refused",
  "train.formed": "train formed",
  "train.green": "train green",
  "train.merged": "train merged",
  "train.red": "train red",
  "train.rerun": "train checked again",
  "train.split": "train split",
  "train.left": "left the train",
  "train.held": "train waits for base",
  "train.stale": "train formed again",
  "train.stuck": "train stopped",
  "train.blamed": "red alone on a train",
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

/** A row as the page draws it: the event, and the status changes it caused folded in (`working → done`), oldest first. */
export interface ActivityItem {
  row: ActivityRow;
  statuses: string[];
}

/** A day's events of one issue (of one run, with no issue) under its title, every run of it folded in; `key` (project, issue, day) stays while newer rows arrive. */
export interface IssueGroup {
  key: string;
  project: string;
  /** Its newest run, which the title opens; `runs` are all of them, newest first. */
  run_id: string;
  runs: string[];
  issue: string | null;
  title: string | null;
  items: ActivityItem[];
}

/** A day's events of one project (`project` null on a single project's page): issue groups, and rows of no run. */
export interface ProjectBlock {
  key: string;
  project: string | null;
  newest: number;
  oldest: number;
  count: number;
  parts: Array<{ group: IssueGroup } | { item: ActivityItem }>;
}

/** A day's blocks, under its line. */
export interface ActivityDay {
  day: string;
  ts: number;
  blocks: ProjectBlock[];
}

/** How close a status change must be to the event that caused it to fold into it. */
export const STATUS_FOLD_MS = 5_000;

/**
 * The page's rows, newest first, grouped: by day, then by project (only across projects; one block a day each), then
 * by issue (one group a day each, every run of it folded in, where its newest row falls). A `status` change of a run folds into its run's event just before it (or else just after it)
 * when they are seconds apart; a status change with no such neighbour stays a row.
 */
export function activityGroups(rows: ActivityRow[], across: boolean): ActivityDay[] {
  const folded = new Map<number, string[]>();
  const gone = new Set<number>();
  const near = (a: ActivityRow | undefined, b: ActivityRow) => a && a.type !== "status" && a.run_id === b.run_id && a.project === b.project && Math.abs(a.ts - b.ts) <= STATUS_FOLD_MS && dayKey(a.ts) === dayKey(b.ts);
  rows.forEach((r, i) => {
    if (r.type !== "status" || !r.run_id) return;
    // Rows are newest first: the event before it in time is the next row.
    const into = near(rows[i + 1], r) ? rows[i + 1] : near(rows[i - 1], r) ? rows[i - 1] : null;
    if (!into) return;
    folded.set(into.id, [...(folded.get(into.id) ?? []), r.summary]);
    gone.add(r.id);
  });

  const days: ActivityDay[] = [];
  const blocks = new Map<string, ProjectBlock>();
  const groups = new Map<string, IssueGroup>();
  for (const row of rows) {
    if (gone.has(row.id)) continue;
    const item: ActivityItem = { row, statuses: (folded.get(row.id) ?? []).reverse() };
    const dk = dayKey(row.ts);
    let day = days.at(-1);
    if (!day || day.day !== dk) days.push((day = { day: dk, ts: row.ts, blocks: [] }));
    const project = across ? row.project : null;
    const blockKey = `${row.project}|${dk}`;
    let block = blocks.get(blockKey);
    if (!block) {
      blocks.set(blockKey, (block = { key: blockKey, project, newest: row.ts, oldest: row.ts, count: 0, parts: [] }));
      day.blocks.push(block);
    }
    block.oldest = row.ts;
    block.count += 1 + item.statuses.length;
    if (!row.run_id) {
      block.parts.push({ item });
      continue;
    }
    const groupKey = `${row.project}|${row.issue != null ? `issue:${row.issue}` : `run:${row.run_id}`}|${dk}`;
    const group = groups.get(groupKey);
    if (group) {
      group.items.push(item);
      if (!group.runs.includes(row.run_id)) group.runs.push(row.run_id);
    } else {
      const created: IssueGroup = { key: groupKey, project: row.project, run_id: row.run_id, runs: [row.run_id], issue: row.issue, title: row.title, items: [item] };
      groups.set(groupKey, created);
      block.parts.push({ group: created });
    }
  }
  return days;
}

/** A block's time span in the page's words: `3m ago`, or `3m–14m ago` from its newest to its oldest row. */
export function spanAgo(newest: number, oldest: number, ago: (ts: number) => string): string {
  const a = ago(newest);
  const b = ago(oldest);
  return a === b ? `${a} ago` : `${a}–${b} ago`;
}
