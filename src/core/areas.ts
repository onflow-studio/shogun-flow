// Builders kept apart (pure): two builders in the same area of the code at once end in conflicts
// and runs made again. An area is known from what exists: a lane the issue's plan names
// (`lane: db`), an `area:` label, the folders of the paths its description names, and for a live
// builder the folders of the files its worktree changed (and the lanes those files touch). The
// dispatcher (`planDispatch`) starts first the ready issues whose areas no live builder is in; an
// issue passed over that way says so, and only for so long (`dispatch.apart.maxWaitMinutes`):
// after that it takes its turn as any other. An issue that is the only ready work is never held.
import { type Lane, lanesOf, lanesTouched } from "./lanes.ts";
import { issueRef } from "./outcome.ts";
import type { Issue } from "./types.ts";

/** How long an issue is passed over at most, unless the project says otherwise: two hours. */
export const APART_MAX_MINUTES = 120;
/** How many folders deep an area is: `apps/web/src/a.ts` is in `apps/web`. */
export const AREA_DEPTH = 2;
/** The label prefixes that name an area: `area:billing`, `area/billing`. */
const LABEL = /^area[:/]\s*(.+)$/i;
/** A path as an issue's description writes it: in backticks, with at least one folder. */
const PATH = /`([\w.@-]+(?:\/[\w.@()[\]-]+)+)\/?`/g;

/** A builder at work and the areas it is in. */
export interface Busy {
  issue: string;
  areas: string[];
}

/** What `planDispatch` is given to keep builders apart; left out, nothing is passed over. */
export interface Apart {
  /** The live builders, each with its areas. */
  busy: Busy[];
  /** Each queued issue's areas, by issue. */
  areas: Record<string, string[]>;
  /** When each issue was first passed over, by issue: past `maxWaitMs` it is no longer. */
  since: Record<string, number>;
  now: number;
  maxWaitMs: number;
}

/** A file's area: its first `AREA_DEPTH` folders; null for a file at the repository's root, which is nobody's area (a lockfile, a config every change touches). */
export function pathArea(path: string, depth = AREA_DEPTH): string | null {
  const parts = path.replace(/^\.?\//, "").split("/").filter(Boolean);
  if (parts.length < 2) return null;
  return parts.slice(0, Math.min(depth, parts.length - 1)).join("/");
}

const unique = (list: string[]) => [...new Set(list)];

/** The areas of a set of changed files: their folders, and the lanes they touch as `lane:<name>`. */
export function areasOfFiles(files: string[] | null, lanes: Lane[] = []): string[] {
  if (!files) return [];
  return unique([...lanesTouched(files, lanes).map((name) => `lane:${name}`), ...files.flatMap((f) => pathArea(f) ?? [])]);
}

/** The areas an issue says it is in: the lanes its plan names, its `area:` labels, and the folders of the paths its description names in backticks. */
export function areasOfIssue(issue: Pick<Issue, "body" | "labels">, lanes: Lane[] = []): string[] {
  const labels = issue.labels.flatMap((l) => {
    const m = LABEL.exec(l.trim());
    return m ? [`area:${m[1]!.trim().toLowerCase()}`] : [];
  });
  const paths = [...issue.body.matchAll(PATH)].flatMap((m) => pathArea(m[1]!.includes(".") || m[1]!.split("/").length > AREA_DEPTH ? m[1]! : `${m[1]!}/x`) ?? []);
  return unique([...lanesOf(issue, lanes).map((name) => `lane:${name}`), ...labels, ...paths]);
}

/** Whether two areas are the same place: equal, or one folder inside the other. A lane or a label only matches itself. */
export function sameArea(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.includes(":") || b.includes(":")) return false;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** The first live builder in one of these areas, with the area, but the issue's own run; null when it is clear. */
export function crowdedBy(issue: string, areas: string[], busy: Busy[]): { issue: string; area: string } | null {
  for (const b of busy) {
    if (b.issue === issue) continue;
    const area = areas.find((a) => b.areas.some((x) => sameArea(a, x)));
    if (area) return { issue: b.issue, area };
  }
  return null;
}

/** Whether the issue was passed over long enough: it takes its turn again. */
export function waitedOut(issue: string, apart: Pick<Apart, "since" | "now" | "maxWaitMs">): boolean {
  const since = apart.since[issue];
  return since !== undefined && apart.now - since >= apart.maxWaitMs;
}

const named = (area: string) => (area.startsWith("lane:") ? `the ${area.slice(5)} lane` : area.startsWith("area:") ? `the ${area.slice(5)} area` : area);

/** Why an issue was passed over, as the dispatch line says it: `waits while #41 builds in apps/web: other work goes first`. */
export function apartWords(by: { issue: string; area: string }): string {
  return `waits while ${issueRef(by.issue)} builds in ${named(by.area)}: other work goes first`;
}

/** The setting an issue's areas are kept in from its start, so its live builder is known by them before it changed a file. */
export const areasKey = (project: string, issue: string) => `${project}:apart.areas:${issue}`;
/** The setting that keeps when an issue was first passed over. */
export const sinceKey = (project: string, issue: string) => `${project}:apart.since:${issue}`;
