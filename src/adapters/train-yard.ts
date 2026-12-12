// Where a merge train's branch is built: a checkout of the daemon's own beside the worktrees, never
// a run's. Plain git on the repository (fetch, merge, push); the code host is asked nothing here.
import { existsSync, rmSync } from "node:fs";
import { trainOf } from "../core/train.ts";
import type { TrainYard } from "../core/trains.ts";
import { exec, GIT_SAFE, type ExecResult } from "./exec.ts";

/** git as the daemon runs it in a checkout sessions never touch: safe settings, and none of the repository's hooks. */
const SAFE = [...Object.entries({ ...GIT_SAFE, "core.hooksPath": "/dev/null" }).flatMap(([k, v]) => ["-c", `${k}=${v}`])];
const REMOTE_MS = 120_000;
/** Where the yard keeps what it fetched: refs of its own, no branch. */
const REFS = "refs/shogun/train";

export type Git = (args: string[], cwd: string, timeoutMs?: number) => Promise<ExecResult>;
const realGit: Git = (args, cwd, timeoutMs) => exec("git", [...SAFE, ...args], cwd, timeoutMs);

/** The train branches a `git ls-remote --heads` answer lists. */
export function trainBranches(lsRemote: string): string[] {
  return lsRemote
    .split("\n")
    .map((line) => /\srefs\/heads\/(\S+)$/.exec(line.trim())?.[1] ?? "")
    .filter((b) => trainOf(b) !== null);
}

export class GitTrainYard implements TrainYard {
  constructor(
    private repo: string,
    /** The yard's checkout, in the repository's `.shogun/`. */
    private dir: string,
    private git: Git = realGit,
  ) {}

  private async must(args: string[], cwd: string, what: string, timeoutMs?: number): Promise<string> {
    const r = await this.git(args, cwd, timeoutMs);
    if (r.code !== 0) throw new Error(`${what}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return r.stdout.trim();
  }

  /** The checkout, detached at `ref` with nothing of an earlier build left in it. */
  private async checkout(ref: string): Promise<void> {
    if (existsSync(`${this.dir}/.git`)) {
      await this.git(["merge", "--abort"], this.dir);
      await this.must(["checkout", "--detach", "--force", ref], this.dir, "git checkout");
      await this.must(["clean", "-fdq"], this.dir, "git clean");
      return;
    }
    if (existsSync(this.dir)) rmSync(this.dir, { recursive: true, force: true });
    await this.git(["worktree", "prune"], this.repo);
    await this.must(["worktree", "add", "--detach", "--force", this.dir, ref], this.repo, "git worktree add", REMOTE_MS);
  }

  async build(o: { branch: string; base: string; n: number; riders: Array<{ pr: number; head: string; branch: string; title: string }> }): Promise<{ head: string; base: string; taken: number[]; left: Array<{ pr: number; why: string }> }> {
    if (trainOf(o.branch) === null) throw new Error(`${o.branch} is not a train's branch`);
    await this.must(["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${o.base}:${REFS}/base`], this.repo, "git fetch", REMOTE_MS);
    const base = await this.must(["rev-parse", `${REFS}/base`], this.repo, "git rev-parse");
    await this.checkout(base);
    const taken: number[] = [];
    const left: Array<{ pr: number; why: string }> = [];
    for (const r of o.riders) {
      const ref = `${REFS}/pr-${r.pr}`;
      const fetched = r.branch ? await this.git(["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${r.branch}:${ref}`], this.repo, REMOTE_MS) : null;
      const at = fetched?.code === 0 ? (await this.git(["rev-parse", ref], this.repo)).stdout.trim() : null;
      if (at !== r.head) {
        left.push({ pr: r.pr, why: at ? "its branch moved since the review" : "its branch could not be fetched" });
        continue;
      }
      const merged = await this.git(["merge", "--no-ff", "--no-edit", "-m", `Train ${o.n}: merge pull request #${r.pr}\n\n${r.title}`.trim(), r.head], this.dir);
      if (merged.code === 0) {
        taken.push(r.pr);
        continue;
      }
      // Unmerged paths say it stopped on a conflict, in whatever language git answers; anything else fails the build.
      const conflict = (await this.git(["ls-files", "--unmerged"], this.dir)).stdout.trim() !== "";
      await this.git(["merge", "--abort"], this.dir);
      if (!conflict) throw new Error(`git merge of pull request #${r.pr}: ${(merged.stderr || merged.stdout).trim().slice(0, 300)}`);
      left.push({ pr: r.pr, why: taken.length ? `it conflicts with ${taken.map((p) => `#${p}`).join(", ")} ahead of it` : `it conflicts with ${o.base}` });
    }
    const head = await this.must(["rev-parse", "HEAD"], this.dir, "git rev-parse");
    // The branch is the daemon's own: one left by an earlier train of the same number is replaced.
    if (taken.length) await this.must(["push", "--quiet", "origin", `+HEAD:refs/heads/${o.branch}`], this.dir, "git push", REMOTE_MS);
    return { head, base, taken, left };
  }

  async drop(branch: string): Promise<void> {
    if (trainOf(branch) === null) throw new Error(`${branch} is not a train's branch`);
    const r = await this.git(["push", "--quiet", "origin", "--delete", branch], this.repo, REMOTE_MS);
    if (r.code === 0) return;
    // Refused because it is not there (said in git's own language): the remote is asked whether it is.
    const there = await this.git(["ls-remote", "--heads", "origin", branch], this.repo, REMOTE_MS);
    if (there.code !== 0 || there.stdout.trim() !== "") throw new Error(`git push --delete: ${r.stderr.trim().slice(0, 300)}`);
  }

  async branches(): Promise<string[]> {
    return trainBranches(await this.must(["ls-remote", "--heads", "origin", "shogun/train-*"], this.repo, "git ls-remote", REMOTE_MS));
  }

  async clean(): Promise<void> {
    if (!existsSync(this.dir)) return;
    const r = await this.git(["worktree", "remove", "--force", this.dir], this.repo);
    if (r.code !== 0) rmSync(this.dir, { recursive: true, force: true });
    await this.git(["worktree", "prune"], this.repo);
  }
}
