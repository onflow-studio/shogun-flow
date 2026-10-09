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

/** The kind "everything" leaves out: the daemon's own plumbing, shown only under its chip. */
export const HIDDEN_KIND = "daemon" satisfies ActivityKind;

/** The event types of every kind but runs: the types named, and every type that starts with a prefix. Runs is the rest. */
export const KIND_TYPES: Record<Exclude<ActivityKind, "runs">, { types: string[]; prefixes: string[] }> = {
  prs: { types: ["pr", "fix.conflict"], prefixes: ["pr.", "merge."] },
  cards: { types: ["card", "answer", "permission"], prefixes: ["card.", "notify."] },
  settings: { types: ["settings", "mode", "setup", "env", "machine", "secret", "phone.test", "project.add", "project.reserve", "role.add", "role.change", "role.remove"], prefixes: ["settings.", "hr."] },
  labels: { types: ["tracker"], prefixes: ["tracker.", "issues."] },
  daemon: { types: ["project.serve", "spool.read", "cleanup", "sweep", "import"], prefixes: [] },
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
  "merge.conflict": "conflict",
  "fix.conflict": "resolving conflict",
  "merge.held": "left to owner",
  "merge.failed": "not merged",
  "merge.refused": "merge refused",
};

export const typeName = (type: string): string => TYPE_NAMES[type] ?? type;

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
