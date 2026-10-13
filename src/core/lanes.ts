// Serial lanes: pull requests that touch a path pattern merge one at a time. A lane (`dispatch.lanes`:
// a name and its path patterns) is held while an open pull request of the project touches a matching
// file, or while a run builds an issue whose plan names the lane. The dispatcher does not start an
// issue in a held lane, the merge line merges the lane's pull request first, and a builder in a held
// lane is told the number. All pure: the run manager and the daemon bring the pull requests and runs.
import { issueRef } from "./outcome.ts";
import type { Issue } from "./types.ts";

export interface Lane {
  name: string;
  /** Path patterns from the repository's root: `*` matches within one segment, `**` across segments. */
  paths: string[];
}

/** Who holds a lane: the pull request touching its files, or the run building an issue in it (by its issue). */
export interface LaneHold {
  name: string;
  /** The pull request holding it, when one does. */
  pr: number | null;
  /** The issue holding it: the pull request's, or the run's. */
  issue: string;
}

/** An open pull request as the lanes read it. */
export interface LanePr {
  pr: number;
  issue: string;
  files: string[] | null;
}

/** Whether a path matches a pattern: `*` within a segment, `**` across them, anything else literal; a pattern without `/` matches a file's basename anywhere. */
export function matchPath(pattern: string, path: string): boolean {
  const p = pattern.replace(/^\.?\//, "");
  const target = p.includes("/") ? path : (path.split("/").pop() ?? path);
  const re = p
    .split("**")
    .map((part) => part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${re}$`).test(target);
}

/** The lanes a pull request holds: those with a pattern one of its files matches; none while its files are unknown. */
export function lanesTouched(files: string[] | null, lanes: Lane[]): string[] {
  if (!files) return [];
  return lanes.filter((l) => l.paths.some((pattern) => files.some((f) => matchPath(pattern, f)))).map((l) => l.name);
}

/**
 * The lanes an issue's plan names: `lane: db` lines (one name, or several with commas), case
 * insensitive, of the lanes the project has. A name the project does not have is ignored.
 */
export function lanesOf(issue: Pick<Issue, "body">, lanes: Lane[]): string[] {
  const known = new Map(lanes.map((l) => [l.name.toLowerCase(), l.name]));
  const found: string[] = [];
  for (const m of issue.body.matchAll(/^\s*(?:[-*]\s*)?lane:\s*(.+?)\s*$/gim)) {
    for (const raw of m[1]!.split(/[,\s]+/)) {
      const name = known.get(raw.replace(/^`|`$/g, "").toLowerCase());
      if (name && !found.includes(name)) found.push(name);
    }
  }
  return found;
}

/**
 * Who holds each lane: of the open pull requests, the lowest-numbered one touching the lane's files
 * (the one the merge line takes first); failing that, a run building an issue whose plan names it
 * (`building`: the live runs' issues with the lanes each names). One hold per lane.
 */
export function laneHeld(prs: LanePr[], lanes: Lane[], building: Array<{ issue: string; lanes: string[] }> = []): LaneHold[] {
  const holds: LaneHold[] = [];
  for (const lane of lanes) {
    const pr = [...prs].sort((a, b) => a.pr - b.pr).find((p) => lanesTouched(p.files, [lane]).length);
    if (pr) holds.push({ name: lane.name, pr: pr.pr, issue: pr.issue });
    else {
      const run = building.find((b) => b.lanes.includes(lane.name));
      if (run) holds.push({ name: lane.name, pr: null, issue: run.issue });
    }
  }
  return holds;
}

/** Why an issue waits for a lane, or null when none of its lanes is held by another issue: `waits for the db lane (#41)`. */
export function laneWait(issue: Pick<Issue, "id" | "body">, lanes: Lane[], holds: LaneHold[]): string | null {
  for (const name of lanesOf(issue, lanes)) {
    const hold = holds.find((h) => h.name === name && h.issue !== issue.id);
    if (hold) return `waits for the ${name} lane (${hold.pr ? `#${hold.pr}` : issueRef(hold.issue)})`;
  }
  return null;
}

/** The lanes for a prompt: `db: packages/db/migrations/*` per line, or `(none)`. */
export function lanesText(lanes: Lane[]): string {
  return lanes.length ? lanes.map((l) => `${l.name}: ${l.paths.join(", ")}`).join("\n") : "(none)";
}

/** The line a builder in a lane is told, or an empty string: the lane and who holds it, so it knows what it waits behind. */
export function laneText(issue: Pick<Issue, "id" | "body">, lanes: Lane[], holds: LaneHold[]): string {
  const mine = lanesOf(issue, lanes);
  if (!mine.length) return "";
  const held = mine.map((name) => {
    const hold = holds.find((h) => h.name === name && h.issue !== issue.id);
    return hold ? `the ${name} lane, held by ${hold.pr ? `pull request #${hold.pr}` : issueRef(hold.issue)}: your pull request merges after it` : `the ${name} lane: its pull requests merge one at a time, and yours holds it until it merges`;
  });
  return `This issue is in ${held.join("; ")}.`;
}
