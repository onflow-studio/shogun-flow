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
}

/** A worktree under the workspace's root, with the run that used it last. */
export interface WorktreeState {
  name: string;
  dir: string;
  /** The run on it, by its workdir; null for a folder no run of the database names. */
  run: Pick<Run, "id" | "issue" | "status" | "ended_at"> | null;
  live: boolean;
}

export interface Orphan {
  pid: number;
  command: string;
  /** The worktree it worked in, relative to the root. */
  worktree: string;
  why: "the worktree is gone" | "its run ended";
}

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

/**
 * The processes to end: those working under the worktrees' root whose worktree is gone, or whose
 * run ended more than `ORPHAN_AFTER_MS` ago. A live run's processes, the daemon's own (`self`), and
 * anything outside the root are never touched: this reaps only what shogun-flow's own runs left.
 */
export function orphansOf(procs: Proc[], worktrees: WorktreeState[], root: string, now: number, self: number[] = []): Orphan[] {
  const byName = new Map(worktrees.map((w) => [w.name, w]));
  const out: Orphan[] = [];
  for (const p of procs) {
    if (!p.cwd || self.includes(p.pid) || !under(p.cwd, root)) continue;
    const name = worktreeOf(p.cwd, root);
    const w = byName.get(name);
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

/** The worktrees no live run uses: those of ended runs `cleanup` missed, and folders no run names. */
export function staleWorktrees(worktrees: WorktreeState[]): WorktreeState[] {
  return worktrees.filter((w) => !w.live);
}

/** The worktrees as the folder and the runs give them: each folder with the newest run whose workdir it is. */
export function worktreeStates(dirs: string[], runs: Array<Pick<Run, "id" | "issue" | "status" | "ended_at" | "workdir">>, live: (status: Run["status"]) => boolean): WorktreeState[] {
  return dirs.map((dir) => {
    const mine = runs.filter((r) => r.workdir === dir).sort((a, b) => (b.ended_at ?? Number.MAX_SAFE_INTEGER) - (a.ended_at ?? Number.MAX_SAFE_INTEGER));
    const run = mine.find((r) => live(r.status)) ?? mine[0] ?? null;
    return { name: basename(dir), dir, run: run ? { id: run.id, issue: run.issue, status: run.status, ended_at: run.ended_at } : null, live: run ? live(run.status) : false };
  });
}
