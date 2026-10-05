// One git worktree per issue, under the repository's `.shogun/worktrees/`, on the run's branch
// from the base branch's tip on origin.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Workspace } from "../core/types.ts";
import { exec } from "./exec.ts";

export class WorktreeWorkspace implements Workspace {
  readonly kind = "worktree";

  constructor(
    private repo: string,
    private baseBranch: string,
    private root: string,
  ) {}

  private git(args: string[], timeoutMs?: number) {
    return exec("git", args, this.repo, timeoutMs);
  }

  dirOf(issue: number): string {
    return join(this.root, `issue-${issue}`);
  }

  /** Reuses the branch when it exists, locally or on origin, so a retry resumes the same work. */
  async prepare(issue: number, branch: string): Promise<string> {
    const dir = this.dirOf(issue);
    if (existsSync(join(dir, ".git"))) return dir;
    await this.git(["fetch", "--quiet", "origin"], 120_000);
    await this.git(["worktree", "prune"]);
    const has = async (ref: string) => (await this.git(["rev-parse", "--verify", "--quiet", ref])).code === 0;
    const args = (await has(`refs/heads/${branch}`))
      ? ["worktree", "add", dir, branch]
      : (await has(`refs/remotes/origin/${branch}`))
        ? ["worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`]
        : ["worktree", "add", "--no-track", "-b", branch, dir, (await has(`refs/remotes/origin/${this.baseBranch}`)) ? `origin/${this.baseBranch}` : this.baseBranch];
    const r = await this.git(args, 120_000);
    if (r.code !== 0) throw new Error(`git worktree add: ${r.stderr.trim().slice(0, 300)}`);
    return dir;
  }

  async release(issue: number): Promise<string> {
    const dir = this.dirOf(issue);
    if (!existsSync(dir)) return "no worktree";
    const dirty = (await exec("git", ["status", "--porcelain"], dir)).stdout.trim();
    if (dirty) return `kept ${dir}: uncommitted changes`;
    const r = await this.git(["worktree", "remove", dir]);
    return r.code === 0 ? `removed ${dir}` : `kept ${dir}: ${r.stderr.trim().slice(0, 200)}`;
  }
}
