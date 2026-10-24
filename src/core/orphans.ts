// What a week of runs leaves behind, in pure form: the processes still working inside a run's
// worktree once the run is over (a test runner, a browser daemon, a dev server), and the worktrees
// no run uses. The daemon reads the process table and the folder, these functions say what goes.
import { basename, relative, sep } from "node:path";
import type { Run } from "./types.ts";

/** A process as the table lists it: its command line and where it works. */
export interface Proc {
  pid: number;
  ppid: number;
  /** The command line, program first. */
  command: string;
  /** Its working directory; null when it could not be read. */
  cwd: string | null;
  /** The run that started it, from the `SHOGUN_RUN_ID` its session and children inherit; null when unread (a sandboxed command hides its environment) or absent. */
  run?: string | null;
  /** The run whose owner's session it is part of (`OWNER_MARKER`, which that session and its children inherit); null when unread or absent. */
  owner?: string | null;
  /** When it started; null when it could not be read. */
  started?: number | null;
}

/** A worktree under the workspace's root, with the run that used it last. */
export interface WorktreeState {
  name: string;
  dir: string;
  /** The run on it, by its workdir; null for a folder no run of the database names. */
  run: Pick<Run, "id" | "issue" | "status" | "ended_at"> | null;
  live: boolean;
  /** When the runs on it worked there: each one's start and end. */
  worked?: Array<[number, number | null]>;
}

export interface Orphan {
  pid: number;
  command: string;
  /** The worktree it worked in, relative to the root. */
  worktree: string;
  why: "the worktree is gone" | "its run ended";
}

/** What the owner's own session in a run's worktree (`RunManager.byHand`) carries in its environment: the run's id. */
export const OWNER_MARKER = "SHOGUN_OWNER_OF";

/** A process is reaped only once its run has been over this long: a finishing session may still write for a while. */
export const ORPHAN_AFTER_MS = 3_600_000;

/** The command line as an event says it: 120 characters at most, and never a value that looks like a secret. */
export function commandLine(command: string): string {
  const words = command.split(/\s+/).map((w) => {
    const m = /^(--?[\w-]*(?:token|secret|key|password|passwd|auth)[\w-]*=)(.+)$/i.exec(w);
    if (m) return `${m[1]}…`;
    if (/^[A-Za-z0-9_-]{32,}$/.test(w)) return "…";
    return w;
  });
  const line = words.join(" ");
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/** Whether `path` is inside `root` (never `root` itself). */
export function under(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel);
}

/** The first folder of a path under `root`: the worktree a process works in. */
function worktreeOf(path: string, root: string): string {
  return relative(root, path).split(sep)[0]!;
}

/** The run a process belongs to (`key`: its `SHOGUN_RUN_ID`, or `owner`, the run whose owner's session it is in): its own, else the nearest ancestor's. */
function runOf(p: Proc, byPid: Map<number, Proc>, key: "run" | "owner" = "run"): string | null {
  const seen = new Set<number>();
  for (let q: Proc | undefined = p; q && !seen.has(q.pid); q = byPid.get(q.ppid)) {
    if (q[key]) return q[key];
    seen.add(q.pid);
  }
  return null;
}

/**
 * A run's process: one carrying a run's marker or descending from one, or, as a sandboxed command
 * hides its environment, one that started while a run worked in that worktree. A process that
 * started after (the owner's own session that went into the folder) is never a run's, nor one of
 * the session a run opened for the owner (`OWNER_MARKER`), which the run's cleanup ends with it.
 */
function runs(p: Proc, byPid: Map<number, Proc>, w: WorktreeState | undefined): boolean {
  if (runOf(p, byPid, "owner")) return false;
  if (runOf(p, byPid)) return true;
  if (!w || p.started == null) return false;
  const at = p.started;
  return (w.worked ?? []).some(([from, to]) => at >= from && (to === null || at <= to));
}

/**
 * The processes to end: a run's (`runs`) working under the worktrees' root whose worktree is gone,
 * or whose run ended more than `ORPHAN_AFTER_MS` ago. A live run's processes, the daemon's own
 * (`self`), one no run started (`leftAlone` lists those) and anything outside the root are never
 * touched.
 */
export function orphansOf(procs: Proc[], worktrees: WorktreeState[], root: string, now: number, self: number[] = []): Orphan[] {
  const byName = new Map(worktrees.map((w) => [w.name, w]));
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out: Orphan[] = [];
  for (const p of procs) {
    if (!p.cwd || self.includes(p.pid) || !under(p.cwd, root)) continue;
    const name = worktreeOf(p.cwd, root);
    const w = byName.get(name);
    if (!runs(p, byPid, w)) continue;
    if (!w) {
      out.push({ pid: p.pid, command: commandLine(p.command), worktree: name, why: "the worktree is gone" });
      continue;
    }
    if (w.live) continue;
    const ended = w.run?.ended_at ?? null;
    if (ended !== null && now - ended >= ORPHAN_AFTER_MS) out.push({ pid: p.pid, command: commandLine(p.command), worktree: name, why: "its run ended" });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

/** The processes no run started working in a worktree no live run uses: listed for the owner, never ended. */
export function leftAlone(procs: Proc[], worktrees: WorktreeState[], root: string, self: number[] = []): Array<Pick<Orphan, "pid" | "command" | "worktree">> {
  const byName = new Map(worktrees.map((w) => [w.name, w]));
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  return procs
    .filter((p) => {
      if (!p.cwd || self.includes(p.pid) || !under(p.cwd, root)) return false;
      const w = byName.get(worktreeOf(p.cwd, root));
      return !w?.live && !runs(p, byPid, w);
    })
    .map((p) => ({ pid: p.pid, command: commandLine(p.command), worktree: worktreeOf(p.cwd!, root) }))
    .sort((a, b) => a.pid - b.pid);
}

/** The worktrees no live run uses: those of ended runs `cleanup` missed, and folders no run names. */
export function staleWorktrees(worktrees: WorktreeState[]): WorktreeState[] {
  return worktrees.filter((w) => !w.live);
}

/** The worktrees as the folder and the runs give them: each folder with the newest run whose workdir it is. */
export function worktreeStates(dirs: string[], runs: Array<Pick<Run, "id" | "issue" | "status" | "started_at" | "ended_at" | "workdir">>, live: (status: Run["status"]) => boolean): WorktreeState[] {
  return dirs.map((dir) => {
    const mine = runs.filter((r) => r.workdir === dir).sort((a, b) => (b.ended_at ?? Number.MAX_SAFE_INTEGER) - (a.ended_at ?? Number.MAX_SAFE_INTEGER));
    const run = mine.find((r) => live(r.status)) ?? mine[0] ?? null;
    return { name: basename(dir), dir, run: run ? { id: run.id, issue: run.issue, status: run.status, ended_at: run.ended_at } : null, live: run ? live(run.status) : false, worked: mine.map((r) => [r.started_at, r.ended_at] as [number, number | null]) };
  });
}
