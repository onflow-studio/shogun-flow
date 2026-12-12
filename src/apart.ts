// Builders kept apart, the daemon's side of `src/core/areas.ts`: what a dispatch pass reads before it
// plans (`apartFor`: the live builders' areas, from what each issue said at its start and what its
// worktree changed since, and the queued issues' own) and what it keeps after (`noteApart`: when an
// issue was first passed over, with one event, and the areas of the issues the pass starts).
import { touchedFiles } from "./adapters/touched.ts";
import { type Apart, areasKey, areasOfFiles, areasOfIssue, sinceKey } from "./core/areas.ts";
import type { Db } from "./core/db.ts";
import type { DispatchPlan } from "./core/dispatcher.ts";
import type { Lane } from "./core/lanes.ts";
import { issueRef } from "./core/outcome.ts";
import type { Issue, Run } from "./core/types.ts";

/** A worktree's changed files are read again after this long: a pass every minute reads each builder's once. */
const FILES_MS = 60_000;

export type ReadFiles = (workdir: string, baseBranch: string) => Promise<string[] | null>;

const list = (raw: string | null): string[] => {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** Reads the worktrees' changed files, each kept `FILES_MS`; one per daemon. */
export class TouchedCache {
  private kept = new Map<string, { at: number; files: string[] | null }>();
  constructor(private read: ReadFiles = touchedFiles) {}

  async files(run: Pick<Run, "id" | "workdir">, baseBranch: string, now: number): Promise<string[] | null> {
    const had = this.kept.get(run.id);
    if (had && now - had.at < FILES_MS) return had.files;
    const files = await this.read(run.workdir, baseBranch).catch(() => null);
    this.kept.set(run.id, { at: now, files });
    return files;
  }

  /** Forgets the runs no longer live. */
  keep(live: string[]): void {
    for (const id of this.kept.keys()) if (!live.includes(id)) this.kept.delete(id);
  }
}

export interface ApartInput {
  db: Db;
  project: string;
  /** `dispatch.apart` of the project: off, nothing is passed over. */
  config: { on: boolean; maxWaitMinutes: number };
  lanes: Lane[];
  baseBranch: string;
  /** The issues ready to build. */
  ready: Issue[];
  /** The live runs that build (a role at `build`). */
  builders: Array<Pick<Run, "id" | "issue" | "workdir">>;
  /** The issues with a live run or a start in progress: their kept areas stay. */
  held: string[];
  cache: TouchedCache;
  now: number;
}

/** What `planDispatch` needs to keep builders apart; undefined when the project turned it off. Forgets what it kept for issues that left the queue. */
export async function apartFor(o: ApartInput): Promise<Apart | undefined> {
  const { db, project } = o;
  const ready = new Set(o.ready.map((i) => i.id));
  for (const s of db.settingsLike(`${project}:apart.since:`)) if (!o.config.on || !ready.has(s.key.slice(`${project}:apart.since:`.length))) db.deleteSetting(s.key);
  for (const s of db.settingsLike(`${project}:apart.areas:`)) if (!o.held.includes(s.key.slice(`${project}:apart.areas:`.length))) db.deleteSetting(s.key);
  if (!o.config.on) return undefined;
  o.cache.keep(o.builders.map((r) => r.id));
  const busy = [];
  for (const run of o.builders) {
    const files = await o.cache.files(run, o.baseBranch, o.now);
    busy.push({ issue: run.issue, areas: [...new Set([...list(db.setting(areasKey(project, run.issue))), ...areasOfFiles(files, o.lanes)])] });
  }
  const since: Record<string, number> = {};
  for (const s of db.settingsLike(`${project}:apart.since:`)) since[s.key.slice(`${project}:apart.since:`.length)] = Number(s.value);
  return { busy, areas: Object.fromEntries(o.ready.map((i) => [i.id, areasOfIssue(i, o.lanes)])), since, now: o.now, maxWaitMs: o.config.maxWaitMinutes * 60_000 };
}

/**
 * After a pass: an issue passed over for the first time is noted with when (so it is not passed over
 * for ever) and one `dispatch.apart` event; each issue the pass starts to build keeps its areas, which
 * is how its builder is known before it changed a file. Live passes only.
 */
export function noteApart(db: Db, project: string, plan: DispatchPlan, apart: Apart | undefined, now: number): void {
  if (!apart || plan.mode !== "live") return;
  for (const w of plan.waiting) {
    if (w.wait?.now.kind !== "area" || db.setting(sinceKey(project, w.issue.id))) continue;
    db.setSetting(sinceKey(project, w.issue.id), String(now));
    db.addEvent(project, null, "dispatcher", "dispatch.apart", `${issueRef(w.issue.id)} ${w.reason}, for ${Math.round(apart.maxWaitMs / 60_000)} min at most`);
  }
  for (const issue of plan.start) if (!plan.planning.includes(issue.id)) db.setSetting(areasKey(project, issue.id), JSON.stringify(apart.areas[issue.id] ?? []));
}
