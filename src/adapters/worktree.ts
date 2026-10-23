// One git worktree per issue, under the repository's `.shogun/worktrees/`, on the run's branch
// from the base branch's tip on origin.
import { existsSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { Workspace } from "../core/types.ts";
import { exec, GIT_SAFE } from "./exec.ts";

/** git, set safe for a worktree a session could change (`GIT_SAFE`): the daemon runs it outside any sandbox. */
const git = (args: string[], cwd: string, timeoutMs?: number) => exec("git", [...Object.entries(GIT_SAFE).flatMap(([k, v]) => ["-c", `${k}=${v}`]), ...args], cwd, timeoutMs);

export class WorktreeWorkspace implements Workspace {
  readonly kind = "worktree";

  constructor(
    private repo: string,
    private baseBranch: string,
    private root: string,
  ) {}

  private git(args: string[], timeoutMs?: number) {
    return git(args, this.repo, timeoutMs);
  }

  dirOf(issue: string, readOnly = false, runId?: string): string {
    return join(this.root, `issue-${issue}${readOnly ? `-review${runId ? `-${runId}` : ""}` : ""}`);
  }

  /**
   * Reuses the branch when it exists, locally or on origin, so a retry resumes the same work. A
   * read-only run gets a second worktree, detached at the branch's tip on origin: git allows a
   * branch in one worktree only, and nothing in this one is kept.
   */
  async prepare(issue: string, branch: string, readOnly = false, runId?: string): Promise<string> {
    const dir = this.dirOf(issue, readOnly, runId);
    if (!readOnly && existsSync(join(dir, ".git"))) return this.check(dir, branch);
    await this.git(["fetch", "--quiet", "origin"], 120_000);
    await this.git(["worktree", "prune"]);
    const has = async (ref: string) => (await this.git(["rev-parse", "--verify", "--quiet", ref])).code === 0;
    if (readOnly) {
      if (existsSync(dir)) {
        const removed = await this.git(["worktree", "remove", "--force", dir]);
        if (removed.code !== 0) {
          rmSync(dir, { recursive: true, force: true });
          await this.git(["worktree", "prune"]);
        }
      }
      const r = await this.git(["worktree", "add", "--detach", dir, (await has(`refs/remotes/origin/${branch}`)) ? `origin/${branch}` : branch], 120_000);
      if (r.code !== 0) throw new Error(`git worktree add: ${r.stderr.trim().slice(0, 300)}`);
      return dir;
    }
    const args = (await has(`refs/heads/${branch}`))
      ? ["worktree", "add", dir, branch]
      : (await has(`refs/remotes/origin/${branch}`))
        ? ["worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`]
        : ["worktree", "add", "--no-track", "-b", branch, dir, (await has(`refs/remotes/origin/${this.baseBranch}`)) ? `origin/${this.baseBranch}` : this.baseBranch];
    const r = await this.git(args, 120_000);
    if (r.code !== 0) throw new Error(`git worktree add: ${r.stderr.trim().slice(0, 300)}`);
    return dir;
  }

  /** A checkout reused only when it is a worktree of this repository on the run's branch. */
  private async check(dir: string, branch: string): Promise<string> {
    const common = async (cwd: string) => {
      const r = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
      return r.code === 0 ? realpathSync(r.stdout.trim()) : null;
    };
    const at = relative(this.repo, dir) || ".";
    const theirs = await common(dir);
    if (!theirs || theirs !== (await common(this.repo))) throw new Error(`${at} is not a worktree of this repository`);
    const on = (await git(["rev-parse", "--abbrev-ref", "HEAD"], dir)).stdout.trim();
    if (on !== branch) throw new Error(`${at} is on ${on || "no branch"}, not ${branch}`);
    return dir;
  }

  async head(dir: string): Promise<string | null> {
    const r = await git(["rev-parse", "HEAD"], dir);
    return r.code === 0 ? r.stdout.trim() || null : null;
  }

  /** Every folder under the root, checkout or not: what a run left is listed too. */
  async list(): Promise<Array<{ name: string; dir: string }>> {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root)
      .filter((name) => !name.startsWith(".") && statSync(join(this.root, name)).isDirectory())
      .sort()
      .map((name) => ({ name, dir: join(this.root, name) }));
  }

  /** Drops a checkout by name with whatever it holds; a folder the repository does not know as a worktree goes as a folder. */
  async remove(name: string): Promise<string> {
    if (name.includes("/") || name.includes("\\") || name.startsWith(".")) throw new Error("not a worktree name");
    const dir = join(this.root, name);
    if (!existsSync(dir)) return "no worktree";
    const at = relative(this.repo, dir) || ".";
    const r = await this.git(["worktree", "remove", "--force", dir]);
    if (r.code === 0) return `removed ${at}`;
    rmSync(dir, { recursive: true, force: true });
    await this.git(["worktree", "prune"]);
    return `removed ${at} (a folder, not a checkout the repository knew)`;
  }

  /** The note says where, relative to the repository, so no event holds a home path. */
  async release(issue: string, readOnly = false, runId?: string): Promise<string> {
    const dir = this.dirOf(issue, readOnly, runId);
    if (!existsSync(dir)) return "no worktree";
    const at = relative(this.repo, dir) || ".";
    if (readOnly) {
      const r = await this.git(["worktree", "remove", "--force", dir]);
      if (r.code === 0) return `removed ${at}`;
      rmSync(dir, { recursive: true, force: true });
      await this.git(["worktree", "prune"]);
      return `removed ${at} (a folder, not a checkout the repository knew)`;
    }
    const dirty = (await git(["status", "--porcelain"], dir)).stdout.trim();
    if (dirty) return `kept ${at}: uncommitted changes`;
    const r = await this.git(["worktree", "remove", dir]);
    return r.code === 0 ? `removed ${at}` : `kept ${at}: ${r.stderr.trim().slice(0, 200)}`;
  }
}
