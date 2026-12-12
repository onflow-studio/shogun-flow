// One git worktree per issue, under the repository's `.shogun/worktrees/`, on the run's branch
// from the base branch's tip on origin.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { submoduleConfigRefusal } from "../../bin/shogun-guard.mjs";
import { DEPS_LENT, type ReadingCheckout, type Workspace } from "../core/types.ts";
import { lendDeps, lendsFrom } from "./deps.ts";
import { exec, GIT_SAFE } from "./exec.ts";
import { type CheckedOut, checkedOut, configuredUrls, declaredAt, firstError, gitDirThere, NO_REPLACE, submoduleUrl, withoutHooks } from "./submodules.ts";

/** git, set safe for a worktree a session could change (`GIT_SAFE`): the daemon runs it outside any sandbox. */
const git = (args: string[], cwd: string, timeoutMs?: number) => exec("git", [...Object.entries(GIT_SAFE).flatMap(([k, v]) => ["-c", `${k}=${v}`]), ...args], cwd, timeoutMs);
/** `git` with replace refs off (`NO_REPLACE`): what keeps a worktree for its submodules, read as it is. */
const unreplaced = (args: string[], cwd: string) => git([...Object.entries(NO_REPLACE).flatMap(([k, v]) => ["-c", `${k}=${v}`]), ...args], cwd);

/** The shared reading checkouts' folders under the root: a name `list` leaves out, so no sweep takes one for a run's. */
export const READING = ".reading-";
/** A fetch for a reading checkout gets this long: a session waits on it. */
const READING_FETCH_MS = 30_000;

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

  /**
   * The shared reading checkout `name` (`.reading-<name>` under the root), detached and moved to what
   * is asked: the commit when the repository has it after a fetch (a fork's pull request by its
   * `refs/pull/<n>/head`), else the branch's tip on origin or here, else the base branch's tip. What
   * a session left in it goes (`checkout --force`, `clean`); nothing is installed in it and no
   * submodule is checked out. A fetch that fails is not an error: what the repository has is used.
   * Null when there is no checkout and none could be made.
   */
  async reading(name: string, want: { sha?: string | null; branch?: string | null; pr?: number | null }): Promise<ReadingCheckout | null> {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error("not a reading checkout's name");
    const dir = join(this.root, `${READING}${name}`);
    const has = async (ref: string) => (await this.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
    const sha = want.sha && /^[0-9a-f]{7,64}$/i.test(want.sha) ? want.sha : null;
    await this.git(["fetch", "--quiet", "origin"], READING_FETCH_MS);
    if (sha && !(await has(sha)) && want.pr != null) await this.git(["fetch", "--quiet", "origin", `refs/pull/${want.pr}/head`], READING_FETCH_MS);
    const asked = [...(sha ? [sha] : []), ...(want.branch ? [`refs/remotes/origin/${want.branch}`, `refs/heads/${want.branch}`] : [])];
    const base = [`refs/remotes/origin/${this.baseBranch}`, `refs/heads/${this.baseBranch}`];
    let target: string | null = null;
    for (const ref of [...asked, ...base]) {
      if (await has(ref)) {
        target = ref;
        break;
      }
    }
    // With nothing asked for, the base branch's tip is what is wanted.
    let wanted = target !== null && (asked.length === 0 || asked.includes(target));
    if (!existsSync(join(dir, ".git"))) {
      rmSync(dir, { recursive: true, force: true });
      await this.git(["worktree", "prune"]);
      if (!target) return null;
      const r = await this.git(["worktree", "add", "--detach", dir, target], 120_000);
      if (r.code !== 0) return null;
    } else if (target) {
      const moved = await git(["checkout", "--quiet", "--force", "--detach", target], dir, 120_000);
      if (moved.code !== 0) wanted = false;
      await git(["clean", "-fdxq"], dir, 60_000);
    } else wanted = false;
    const at = await this.head(dir);
    return { dir, at, wanted: sha ? !!at && at.startsWith(sha) : wanted };
  }

  /** Drops every reading checkout under the root; each is made again on its next use. */
  async dropReading(): Promise<string[]> {
    if (!existsSync(this.root)) return [];
    const notes: string[] = [];
    for (const name of readdirSync(this.root).filter((n) => n.startsWith(READING))) {
      const dir = join(this.root, name);
      const at = relative(this.repo, dir) || ".";
      const r = await this.git(["worktree", "remove", "--force", dir]);
      if (r.code !== 0) {
        rmSync(dir, { recursive: true, force: true });
        await this.git(["worktree", "prune"]);
      }
      notes.push(`removed ${at}`);
    }
    return notes;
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

  /**
   * Checks out the submodules the base branch declares (`declaredAt`) under a checkout: a submodule the
   * repository's config names no url for gets one first, its url in the base's `.gitmodules` resolved
   * against origin's (`submoduleUrl`), and one the owner set there is kept; a name only the branch's
   * `.gitmodules` declares is never written. One already checked out is left as it is, with the branch
   * and the commits a session made there, and one whose git folder is there without it (`gitDirThere`)
   * is not checked out: git would read that folder as it is. One line per path checked out or not; a
   * failure fails nothing.
   */
  async submodules(dir: string): Promise<string[]> {
    const urls = configuredUrls(dir);
    if (!existsSync(join(dir, ".gitmodules")) && urls.size === 0) return [];
    let declared: Awaited<ReturnType<typeof declaredAt>>;
    try {
      declared = await declaredAt(this.repo, this.baseBranch);
    } catch (e) {
      return [`the submodules could not be checked out: ${(e as Error).message}`];
    }
    if (!declared.length) return [];
    const remote = (await this.git(["config", "--get", "remote.origin.url"])).stdout.trim() || this.repo;
    const have = new Set(checkedOut(dir).map((s) => s.path));
    return withoutHooks(async (git) => {
      const lines: string[] = [];
      for (const sub of declared) {
        const path = join(dir, sub.path);
        if (have.has(path)) continue;
        const failed = (why: string) => lines.push(`${sub.path} could not be checked out: ${why}`);
        if (gitDirThere(dir, sub.name)) {
          failed("its git folder is there already, and a session could have written it");
          continue;
        }
        if (!urls.has(sub.name)) {
          let url: string;
          try {
            url = submoduleUrl(sub.url, remote);
          } catch (e) {
            failed((e as Error).message);
            continue;
          }
          // git takes a url like an option for one.
          if (url.startsWith("-")) {
            failed(`its url ${url} is not one git can clone`);
            continue;
          }
          const set = await git(["config", `submodule.${sub.name}.url`, url], this.repo);
          const active = set.code === 0 ? await git(["config", `submodule.${sub.name}.active`, "true"], this.repo) : set;
          if (active.code !== 0) {
            failed(firstError(active.stderr));
            continue;
          }
        }
        const r = await git(["submodule", "update", "--", sub.path], dir, 300_000);
        if (checkedOut(dir).some((s) => s.path === path)) lines.push(`checked out ${sub.path}`);
        else failed(firstError(`${r.stderr}\n${r.stdout}`));
      }
      return lines;
    });
  }

  /** Where the base declares its submodules (`declaredAt`): a pull request moving a gitlink there is the owner's to merge. */
  async submodulePaths(): Promise<string[]> {
    return (await declaredAt(this.repo, this.baseBranch)).map((d) => d.path.replace(/\/+$/, ""));
  }

  async head(dir: string): Promise<string | null> {
    const r = await git(["rev-parse", "HEAD"], dir);
    return r.code === 0 ? r.stdout.trim() || null : null;
  }

  /**
   * Lends a read-only checkout the issue's own checkout's `node_modules` where the lockfiles match
   * (`lendDeps`); a package folder whose lent `node_modules` git would show as untracked is taken
   * back, so `git status` there stays clean.
   */
  async lendDeps(issue: string, dir: string): Promise<string[]> {
    const from = this.dirOf(issue);
    if (resolve(from) === resolve(dir) || !existsSync(join(from, ".git")) || !existsSync(dir)) return [];
    const lent = lendDeps(from, dir);
    if (!lent.length) return [];
    const paths = lent.map((rel) => (rel === "." ? "node_modules" : join(rel, "node_modules")));
    const shown = (await git(["status", "--porcelain", "--untracked-files=normal", "--", ...paths], dir)).stdout;
    return lent.filter((rel, i) => {
      if (!shown.split("\n").some((line) => line.slice(3).replace(/\/$/, "").startsWith(paths[i]!))) return true;
      rmSync(join(dir, paths[i]!), { recursive: true, force: true });
      return false;
    });
  }

  /** The issue's read-only checkouts (`issue-<n>-review…`) holding links into `dir`. */
  async lentTo(dir: string): Promise<string[]> {
    if (!existsSync(this.root)) return [];
    const prefix = `${basename(dir)}-review`;
    return readdirSync(this.root)
      .filter((name) => name.startsWith(prefix))
      .map((name) => join(this.root, name))
      .filter((d) => lendsFrom(d, dir));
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
    if ((await this.lentTo(dir)).length) return `kept ${at}: ${DEPS_LENT}`;
    const subs = checkedOut(dir);
    const kept = await keptFor(dir, subs);
    if (kept) return `kept ${at}: ${kept}`;
    // git removes a worktree holding submodules only when forced.
    const r = await this.git(["worktree", "remove", ...(subs.length ? ["--force"] : []), dir]);
    return r.code === 0 ? `removed ${at}` : `kept ${at}: ${r.stderr.trim().slice(0, 200)}`;
  }
}

/** Whether a submodule's `.git` is a file naming its own git folder, as git writes it, so git finds no other from there. */
function namesOwn(sub: CheckedOut): boolean {
  const file = join(sub.path, ".git");
  try {
    if (!lstatSync(file).isFile()) return false;
    const text = readFileSync(file, "utf8").replace(/[\r\n]+$/, "");
    if (!text.startsWith("gitdir: ") || /[\r\n]/.test(text)) return false;
    return realpathSync(resolve(sub.path, text.slice("gitdir: ".length))) === realpathSync(sub.gitDir);
  } catch {
    return false;
  }
}

/**
 * Why a checkout's submodules keep it, or null: a `.git` naming another git folder than its own
 * (`namesOwn`) or a git config the guard refuses there (`submoduleConfigRefusal`), both read before
 * any git runs in one; then, with git told the git folder so it looks for none, uncommitted changes,
 * commits on no remote, or a gitlink moved in the worktree, which `GIT_SAFE`'s
 * `diff.ignoreSubmodules` hides from a plain status; with replace refs off, so none makes a session's
 * own commits read as pushed.
 */
async function keptFor(dir: string, subs: CheckedOut[]): Promise<string | null> {
  if (!subs.length) return null;
  for (const sub of subs) {
    const why = namesOwn(sub) ? submoduleConfigRefusal(sub.gitDir, { url: sub.url, top: sub.path }) : "has a .git that does not name its own git folder";
    if (why) return `the submodule ${relative(dir, sub.path)} ${why}`;
  }
  for (const sub of subs) {
    const rel = relative(dir, sub.path);
    const there = ["--git-dir", sub.gitDir, "--work-tree", sub.path];
    const status = await unreplaced([...there, "status", "--porcelain"], sub.path);
    if (status.code !== 0) return `git cannot read the submodule ${rel}: ${firstError(status.stderr)}`;
    if (status.stdout.trim()) return `uncommitted changes in the submodule ${rel}`;
    const ahead = await unreplaced([...there, "rev-list", "--count", "HEAD", "--branches", "--not", "--remotes"], sub.path);
    if (ahead.code !== 0) return `git cannot read the submodule ${rel}: ${firstError(ahead.stderr)}`;
    if (Number(ahead.stdout.trim()) > 0) return `commits on no remote in the submodule ${rel}`;
  }
  const moved = (await unreplaced(["status", "--porcelain", "--ignore-submodules=dirty"], dir)).stdout.trim();
  return moved ? "a submodule is at another commit than the worktree records" : null;
}
