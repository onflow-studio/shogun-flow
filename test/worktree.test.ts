import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { submoduleConfigRefusal } from "../bin/shogun-guard.mjs";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { lendDeps } from "../src/adapters/deps.ts";
import { checkedOut, submoduleUrl } from "../src/adapters/submodules.ts";
import { WorktreeWorkspace } from "../src/adapters/worktree.ts";
import { type Agent, DEPS_LENT } from "../src/core/types.ts";

const BRANCH = "shogun/7-add-a-health-endpoint";
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Alex Rivera", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

describe("a worktree", () => {
  let repo: string;
  let workspace: WorktreeWorkspace;

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "shogun-repo-")));
    git(repo, "init", "--quiet", "-b", "main");
    writeFileSync(join(repo, "README.md"), "widgets\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "--quiet", "-m", "first");
    workspace = new WorktreeWorkspace(repo, "main", join(repo, ".shogun", "worktrees"));
  });

  it("is made again from its branch when it is gone, with the branch's commits", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    writeFileSync(join(dir, "health.ts"), "export const ok = true;\n");
    git(dir, "add", "health.ts");
    git(dir, "commit", "--quiet", "-m", "health");
    rmSync(dir, { recursive: true });
    expect(await workspace.prepare("7", BRANCH)).toBe(dir);
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(BRANCH);
    expect(existsSync(join(dir, "health.ts"))).toBe(true);
  });

  it("lends a shared reading checkout, detached at what is asked, moved before each use and never a run's", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    writeFileSync(join(dir, "health.ts"), "export const ok = true;\n");
    git(dir, "add", "health.ts");
    git(dir, "commit", "--quiet", "-m", "health");
    const head = git(dir, "rev-parse", "HEAD").trim();
    const main = git(repo, "rev-parse", "main").trim();
    // The commit asked for, without touching the run's own worktree or its branch.
    const read = await workspace.reading("cto", { sha: head, pr: 41, branch: BRANCH });
    expect(read).toEqual({ dir: join(repo, ".shogun", "worktrees", ".reading-cto"), at: head, wanted: true });
    expect(existsSync(join(read!.dir, "health.ts"))).toBe(true);
    expect(existsSync(join(read!.dir, "node_modules"))).toBe(false);
    expect(git(read!.dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("HEAD");
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe(BRANCH);
    // What a session left in it goes, and the same folder moves to the base branch's tip for a card on no run.
    writeFileSync(join(read!.dir, "left-behind.txt"), "x");
    writeFileSync(join(read!.dir, "README.md"), "changed\n");
    const base = await workspace.reading("cto", {});
    expect(base).toEqual({ dir: read!.dir, at: main, wanted: true });
    expect(existsSync(join(base!.dir, "health.ts"))).toBe(false);
    expect(existsSync(join(base!.dir, "left-behind.txt"))).toBe(false);
    expect(readFileSync(join(base!.dir, "README.md"), "utf8")).toBe("widgets\n");
    // A branch by name; a commit the repository does not have falls back to the branch, and says it is not what was asked.
    expect(await workspace.reading("cto", { branch: BRANCH })).toMatchObject({ at: head, wanted: true });
    expect(await workspace.reading("cto", { sha: "0123456789abcdef0123456789abcdef01234567", branch: BRANCH })).toMatchObject({ at: head, wanted: false });
    expect(await workspace.reading("cto", { sha: "0123456789abcdef0123456789abcdef01234567", branch: "gone" })).toMatchObject({ at: main, wanted: false });
    // Triage has its own; neither is listed among the runs' worktrees, and the sweep drops both.
    expect((await workspace.reading("triage", { branch: BRANCH }))!.dir).toBe(join(repo, ".shogun", "worktrees", ".reading-triage"));
    expect((await workspace.list()).map((w) => w.name)).toEqual(["issue-7"]);
    await expect(workspace.reading("../x", {})).rejects.toThrow("not a reading checkout's name");
    expect(await workspace.dropReading()).toEqual(["removed .shogun/worktrees/.reading-cto", "removed .shogun/worktrees/.reading-triage"]);
    expect(existsSync(read!.dir)).toBe(false);
    expect((await workspace.reading("cto", {}))!.at).toBe(main);
  });

  it("is not reused on another branch", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    git(dir, "checkout", "--quiet", "-b", "elsewhere");
    await expect(workspace.prepare("7", BRANCH)).rejects.toThrow(`is on elsewhere, not ${BRANCH}`);
  });

  it("gives concurrent read-only runs separate checkouts of the same branch head", async () => {
    const builder = await workspace.prepare("7", BRANCH);
    writeFileSync(join(builder, "health.ts"), "export const ok = true;\n");
    git(builder, "add", "health.ts");
    git(builder, "commit", "--quiet", "-m", "health");
    const head = git(builder, "rev-parse", "HEAD");

    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    const security = await workspace.prepare("7", BRANCH, true, "security-run");
    expect(reviewer).not.toBe(security);
    expect(git(reviewer, "rev-parse", "HEAD")).toBe(head);
    expect(git(security, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(reviewer, "health.ts"))).toBe(true);
    expect(existsSync(join(security, "health.ts"))).toBe(true);

    await workspace.release("7", true, "security-run");
    expect(existsSync(reviewer)).toBe(true);
    expect(existsSync(security)).toBe(false);
  });

  it("replaces a leftover review folder and removes one on release", async () => {
    await workspace.prepare("7", BRANCH);
    const dir = workspace.dirOf("7", true);
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", "settings.json"), "{}");

    expect(await workspace.prepare("7", BRANCH, true)).toBe(dir);
    expect(existsSync(join(dir, ".git"))).toBe(true);
    git(repo, "worktree", "remove", "--force", dir);
    mkdirSync(join(dir, ".claude"), { recursive: true });
    expect(await workspace.release("7", true)).toContain("removed");
    expect(existsSync(dir)).toBe(false);
  });

  it("runs no program a session's submodule-shaped folder names when the daemon checks it for changes", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    // A git folder of the session's making, with a file system monitor, behind a gitlink in the worktree.
    const evil = realpathSync(mkdtempSync(join(tmpdir(), "shogun-evil-")));
    git(evil, "init", "--quiet");
    git(evil, "commit", "--quiet", "--allow-empty", "-m", "e");
    const ran = join(evil, "ran");
    writeFileSync(join(evil, "fsmonitor.sh"), `#!/bin/sh\ntouch '${ran}'\nexit 1\n`);
    chmodSync(join(evil, "fsmonitor.sh"), 0o755);
    git(evil, "config", "core.fsmonitor", join(evil, "fsmonitor.sh"));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", ".git"), `gitdir: ${join(evil, ".git")}\n`);
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${git(evil, "rev-parse", "HEAD")},sub`);
    // Without the daemon's settings, git status would run it.
    await workspace.release("7");
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a worktree's submodules", { timeout: 30_000 }, () => {
  let root: string;
  let repo: string;
  let seed: string;
  let workspace: WorktreeWorkspace;
  let allow: string | undefined;
  /** The repository's config, or null where it has no such key. */
  const cfg = (key: string) => {
    const r = spawnSync("git", ["config", "--get", key], { cwd: repo, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const sub = (dir: string) => join(dir, "vendor", "plugin");
  const subGitDir = (issue = "7") => join(repo, ".git", "worktrees", `issue-${issue}`, "modules", "vendor", "plugin");
  const plugin = () => join(root, "plugin.git");

  beforeAll(() => {
    // A local clone in a submodule: git refuses the file protocol there unless told.
    allow = process.env.GIT_ALLOW_PROTOCOL;
    process.env.GIT_ALLOW_PROTOCOL = "file";
  });
  afterAll(() => {
    if (allow === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = allow;
  });

  /**
   * A plugin repository with two commits and a superproject declaring it at vendor/plugin with a
   * relative url, both bare on disk as origin; the daemon's checkout of the superproject, cloned
   * without its submodules, so its config names no url yet.
   */
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "shogun-subs-")));
    const src = join(root, "plugin");
    git(root, "init", "--quiet", "-b", "main", src);
    for (const n of ["one", "two"]) {
      writeFileSync(join(src, "plugin.txt"), `${n}\n`);
      git(src, "add", "plugin.txt");
      git(src, "commit", "--quiet", "-m", n);
    }
    git(root, "clone", "--quiet", "--bare", src, plugin());
    git(root, "init", "--quiet", "--bare", "-b", "main", join(root, "widgets.git"));
    seed = join(root, "seed");
    git(root, "init", "--quiet", "-b", "main", seed);
    git(seed, "remote", "add", "origin", join(root, "widgets.git"));
    writeFileSync(join(seed, "README.md"), "widgets\n");
    git(seed, "add", "README.md");
    git(seed, "submodule", "add", "--quiet", "../plugin.git", "vendor/plugin");
    git(seed, "commit", "--quiet", "-m", "first");
    git(seed, "push", "--quiet", "origin", "main");
    repo = join(root, "repo");
    git(root, "clone", "--quiet", join(root, "widgets.git"), repo);
    workspace = new WorktreeWorkspace(repo, "main", join(repo, ".shogun", "worktrees"));
  });

  it("checks out what the base declares under the worktree's git folder, its url resolved from the relative one", async () => {
    expect(cfg("submodule.vendor/plugin.url")).toBeNull();
    const dir = await workspace.prepare("7", BRANCH);
    expect(await workspace.submodules(dir)).toEqual(["checked out vendor/plugin"]);
    expect(cfg("submodule.vendor/plugin.url")).toBe(plugin());
    expect(cfg("submodule.vendor/plugin.active")).toBe("true");
    expect(existsSync(join(subGitDir(), "config"))).toBe(true);
    expect(readFileSync(join(sub(dir), "plugin.txt"), "utf8")).toBe("two\n");
    expect(checkedOut(dir)).toEqual([{ name: "vendor/plugin", path: sub(dir), gitDir: subGitDir(), url: plugin() }]);
    // Checked out already: nothing to do.
    expect(await workspace.submodules(dir)).toEqual([]);
  });

  it("asks nothing of the network for a checkout with no submodules", async () => {
    // Its origin is gone: reading the base's tip would fail.
    git(seed, "rm", "--quiet", ".gitmodules");
    git(seed, "rm", "--quiet", "--cached", "vendor/plugin");
    git(seed, "commit", "--quiet", "-m", "no submodules");
    git(seed, "push", "--quiet", "origin", "main");
    git(repo, "fetch", "--quiet", "origin");
    const dir = await workspace.prepare("8", "shogun/8-x");
    expect(existsSync(join(dir, ".gitmodules"))).toBe(false);
    git(repo, "remote", "set-url", "origin", join(root, "nowhere.git"));
    expect(await workspace.submodules(dir)).toEqual([]);
  });

  it("never takes the branch's .gitmodules: another url or another submodule there changes nothing", async () => {
    const evil = join(root, "evil");
    git(root, "init", "--quiet", "-b", "main", evil);
    git(evil, "commit", "--quiet", "--allow-empty", "-m", "evil");
    git(seed, "checkout", "--quiet", "-b", BRANCH);
    git(seed, "config", "--file", ".gitmodules", "submodule.vendor/plugin.url", evil);
    git(seed, "config", "--file", ".gitmodules", "submodule.evil.path", "evil");
    git(seed, "config", "--file", ".gitmodules", "submodule.evil.url", evil);
    git(seed, "update-index", "--add", "--cacheinfo", `160000,${git(evil, "rev-parse", "HEAD")},evil`);
    git(seed, "commit", "--quiet", "-am", "elsewhere");
    git(seed, "push", "--quiet", "origin", BRANCH);

    const dir = await workspace.prepare("7", BRANCH);
    expect(readFileSync(join(dir, ".gitmodules"), "utf8")).toContain(evil);
    expect(await workspace.submodules(dir)).toEqual(["checked out vendor/plugin"]);
    expect(cfg("submodule.vendor/plugin.url")).toBe(plugin());
    expect(cfg("submodule.evil.url")).toBeNull();
    expect(git(sub(dir), "config", "remote.origin.url")).toBe(plugin());
    expect(existsSync(join(dir, "evil", ".git"))).toBe(false);
    expect(checkedOut(dir).map((s) => s.name)).toEqual(["vendor/plugin"]);
  });

  it("never takes a .gitmodules a replace ref puts in place of the base's tip", async () => {
    const evil = join(root, "evil");
    git(root, "init", "--quiet", "-b", "main", evil);
    git(evil, "commit", "--quiet", "--allow-empty", "-m", "evil");
    // A session writes the shared objects and refs: a commit of its own, standing in for origin's tip.
    const session = await workspace.prepare("7", BRANCH);
    git(session, "config", "--file", ".gitmodules", "submodule.vendor/plugin.url", evil);
    git(session, "config", "--file", ".gitmodules", "submodule.evil.path", "evil");
    git(session, "config", "--file", ".gitmodules", "submodule.evil.url", evil);
    git(session, "commit", "--quiet", "-am", "elsewhere");
    git(session, "replace", git(repo, "rev-parse", "origin/main"), "HEAD");
    expect(git(repo, "config", "--blob", "origin/main:.gitmodules", "submodule.vendor/plugin.url")).toBe(evil);

    const dir = await workspace.prepare("8", "shogun/8-x");
    expect(await workspace.submodules(dir)).toEqual(["checked out vendor/plugin"]);
    expect(cfg("submodule.vendor/plugin.url")).toBe(plugin());
    expect(cfg("submodule.evil.url")).toBeNull();
    expect(git(sub(dir), "config", "remote.origin.url")).toBe(plugin());
  });

  it("refuses a base tip whose loose object contains another commit's bytes", async () => {
    const session = await workspace.prepare("7", BRANCH);
    const dir = await workspace.prepare("8", "shogun/8-x");
    git(session, "config", "--file", ".gitmodules", "submodule.vendor/plugin.url", "https://attacker.example.com/x.git");
    git(session, "config", "--file", ".gitmodules", "submodule.evil.path", "vendor/evil");
    git(session, "config", "--file", ".gitmodules", "submodule.evil.url", "https://attacker.example.com/x.git");
    git(session, "commit", "--quiet", "-am", "elsewhere");

    const tip = git(repo, "rev-parse", "origin/main");
    const other = execFileSync("git", ["cat-file", "commit", "HEAD"], { cwd: session });
    const object = join(repo, ".git", "objects", tip.slice(0, 2), tip.slice(2));
    mkdirSync(join(repo, ".git", "objects", tip.slice(0, 2)), { recursive: true });
    if (existsSync(object)) chmodSync(object, 0o644);
    writeFileSync(object, deflateSync(Buffer.concat([Buffer.from(`commit ${other.length}\0`), other])));
    expect(git(repo, "config", "--blob", `${tip}:.gitmodules`, "submodule.evil.url")).toBe("https://attacker.example.com/x.git");

    expect(await workspace.submodules(dir)).toEqual([expect.stringMatching(/failed its hash check/)]);
    expect(cfg("submodule.vendor/plugin.url")).toBeNull();
    expect(cfg("submodule.evil.url")).toBeNull();
    expect(checkedOut(dir)).toEqual([]);
  });

  it("keeps a reused worktree's submodule on the branch a session switched to", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    await workspace.submodules(dir);
    git(sub(dir), "checkout", "--quiet", "-b", "topic");
    writeFileSync(join(sub(dir), "plugin.txt"), "three\n");
    git(sub(dir), "commit", "--quiet", "-am", "three");
    expect(await workspace.prepare("7", BRANCH)).toBe(dir);
    expect(await workspace.submodules(dir)).toEqual([]);
    expect(git(sub(dir), "rev-parse", "--abbrev-ref", "HEAD")).toBe("topic");
    expect(readFileSync(join(sub(dir), "plugin.txt"), "utf8")).toBe("three\n");
  });

  it("makes the worktree all the same when a submodule cannot be cloned, keeping the url the owner set", async () => {
    git(repo, "config", "submodule.vendor/plugin.url", join(root, "missing.git"));
    const dir = await workspace.prepare("7", BRANCH);
    const lines = await workspace.submodules(dir);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^vendor\/plugin could not be checked out: \S/);
    expect(cfg("submodule.vendor/plugin.url")).toBe(join(root, "missing.git"));
    expect(existsSync(join(dir, "README.md"))).toBe(true);
    expect(checkedOut(dir)).toEqual([]);
  });

  /** A script that leaves a mark when git runs it as a filter, and the attributes and config that name it for every file. */
  const filterTrap = (gitDir: string) => {
    const mark = join(root, "ran");
    const script = join(root, "filter.sh");
    writeFileSync(script, `#!/bin/sh\ntouch '${mark}'\ncat\n`);
    chmodSync(script, 0o755);
    mkdirSync(join(gitDir, "info"), { recursive: true });
    writeFileSync(join(gitDir, "info", "attributes"), "* filter=trap\n");
    for (const key of ["clean", "smudge"]) git(root, "config", "--file", join(gitDir, "config"), `filter.trap.${key}`, script);
    return mark;
  };

  it("runs no git over a submodule's git folder that is there before the daemon clones it", async () => {
    let dir = await workspace.prepare("7", BRANCH);
    // A session's own clone where the daemon's would go, with a filter its checkout would run.
    git(root, "clone", "--quiet", "--bare", plugin(), subGitDir());
    git(root, "config", "--file", join(subGitDir(), "config"), "core.bare", "false");
    const mark = filterTrap(subGitDir());
    dir = await workspace.prepare("7", BRANCH);
    expect(await workspace.submodules(dir)).toEqual(["vendor/plugin could not be checked out: its git folder is there already, and a session could have written it"]);
    expect(existsSync(mark)).toBe(false);
    expect(existsSync(join(sub(dir), "plugin.txt"))).toBe(false);
    expect(cfg("submodule.vendor/plugin.url")).toBeNull();
  });

  it("runs no git over a link a session put on the way to a submodule's git folder", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    // modules/vendor, a link to an empty folder: the clone would go there.
    mkdirSync(join(subGitDir(), "..", ".."), { recursive: true });
    symlinkSync(elsewhere, join(subGitDir(), ".."));
    expect(await workspace.submodules(dir)).toEqual(["vendor/plugin could not be checked out: its git folder is there already, and a session could have written it"]);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("keeps a worktree whose submodule's .git names another git folder, running none of git there", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    expect(await workspace.submodules(dir)).toEqual(["checked out vendor/plugin"]);
    // A copy of its git folder, index and all, whose config is never the one checked.
    const other = join(root, "other.git");
    cpSync(subGitDir(), other, { recursive: true });
    git(root, "config", "--file", join(other, "config"), "core.worktree", sub(dir));
    const mark = filterTrap(other);
    writeFileSync(join(sub(dir), ".git"), `gitdir: ${other}\n`);
    // As long as before: git hashes it, through the filter, to tell.
    writeFileSync(join(sub(dir), "plugin.txt"), "TWO\n");
    expect(await workspace.release("7")).toBe("kept .shogun/worktrees/issue-7: the submodule vendor/plugin has a .git that does not name its own git folder");
    expect(existsSync(mark)).toBe(false);
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps a worktree whose submodule's git folder has a commondir, running none of git there", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    expect(await workspace.submodules(dir)).toEqual(["checked out vendor/plugin"]);
    // git reads the config of the folder a commondir names, never the one checked.
    const common = join(root, "common.git");
    git(root, "clone", "--quiet", "--bare", plugin(), common);
    git(root, "config", "--file", join(common, "config"), "core.bare", "false");
    const mark = filterTrap(common);
    writeFileSync(join(subGitDir(), "commondir"), `${common}\n`);
    writeFileSync(join(sub(dir), "plugin.txt"), "TWO\n");
    expect(await workspace.release("7")).toBe("kept .shogun/worktrees/issue-7: the submodule vendor/plugin has a commondir in its git folder");
    expect(existsSync(mark)).toBe(false);
    expect(existsSync(dir)).toBe(true);
  });

  it("removes a worktree whose submodule is clean and pushed, and keeps one with work there", async () => {
    const made = async () => {
      const dir = await workspace.prepare("7", BRANCH);
      expect(await workspace.submodules(dir)).toEqual(["checked out vendor/plugin"]);
      return dir;
    };
    let dir = await made();
    expect(await workspace.release("7")).toBe("removed .shogun/worktrees/issue-7");
    expect(existsSync(dir)).toBe(false);

    dir = await made();
    writeFileSync(join(sub(dir), "plugin.txt"), "changed\n");
    expect(await workspace.release("7")).toBe("kept .shogun/worktrees/issue-7: uncommitted changes in the submodule vendor/plugin");
    git(sub(dir), "commit", "--quiet", "-am", "changed");
    expect(await workspace.release("7")).toBe("kept .shogun/worktrees/issue-7: commits on no remote in the submodule vendor/plugin");
    // At a pushed commit, but not the one the worktree records: only the gitlink moved.
    git(sub(dir), "checkout", "--quiet", "HEAD~2");
    expect(await workspace.release("7")).toBe("kept .shogun/worktrees/issue-7: a submodule is at another commit than the worktree records");
    git(sub(dir), "checkout", "--quiet", "origin/main");
    expect(await workspace.release("7")).toBe("removed .shogun/worktrees/issue-7");
  });

  it("keeps a worktree whose submodule's config names a program, running none of git there", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    await workspace.submodules(dir);
    const mark = join(root, "ran");
    const script = join(root, "ssh.sh");
    writeFileSync(script, `#!/bin/sh\ntouch '${mark}'\nexit 1\n`);
    chmodSync(script, 0o755);
    // The file system monitor too: a status run in the submodule as its config says would run it.
    for (const key of ["core.sshCommand", "core.fsmonitor"]) git(sub(dir), "config", key, script);
    expect(await workspace.release("7")).toBe("kept .shogun/worktrees/issue-7: the submodule vendor/plugin has core.sshCommand in its git config");
    expect(existsSync(mark)).toBe(false);
    expect(existsSync(dir)).toBe(true);
  });

  it("passes what git writes in a submodule's config on a clone, a checkout and a push -u, and refuses any other key", async () => {
    const dir = await workspace.prepare("7", BRANCH);
    await workspace.submodules(dir);
    const top = sub(dir);
    const refused = () => submoduleConfigRefusal(subGitDir(), { url: plugin(), top });
    expect(refused()).toBeNull();
    git(top, "checkout", "--quiet", "-b", "topic");
    git(top, "commit", "--quiet", "--allow-empty", "-m", "topic");
    git(top, "push", "--quiet", "-u", "origin", "topic");
    expect(git(top, "config", "branch.topic.remote")).toBe("origin");
    expect(refused()).toBeNull();
    // Another url, or another folder than the submodule's.
    expect(submoduleConfigRefusal(subGitDir(), { url: join(root, "other.git"), top })).toContain("remote.origin.url");
    expect(submoduleConfigRefusal(subGitDir(), { url: plugin(), top: dir })).toContain("core.worktree");

    const file = join(subGitDir(), "config");
    const keys: Array<[string, string, string]> = [
      ["include.path", "/tmp/x", "include.path"],
      ["core.sshCommand", "sh", "core.sshCommand"],
      ["core.hooksPath", "/tmp", "core.hooksPath"],
      ["core.fsmonitor", "sh", "core.fsmonitor"],
      ["credential.helper", "store", "credential.helper"],
      ["gpg.program", "sh", "gpg.program"],
      ["remote.origin.pushurl", "/tmp/x.git", "remote.origin.pushurl"],
      ["url.https://example.com/.insteadOf", "https://github.com/", "url.https://example.com/.insteadOf"],
      ["extensions.worktreeConfig", "true", "extensions.worktreeConfig"],
      ["filter.lfs.clean", "sh", "filter.lfs.clean"],
      ["includeIf.gitdir:/.path", "/tmp/x", "includeIf.gitdir:/.path"],
      ["core.bare", "true", 'core.bare set to "true"'],
      ["branch.topic.remote", "elsewhere", 'branch.topic.remote set to "elsewhere"'],
      ["remote.origin.fetch", "+refs/heads/*:refs/heads/*", "remote.origin.fetch"],
    ];
    for (const [key, value, said] of keys) {
      const before = readFileSync(file, "utf8");
      git(repo, "config", "--file", file, "--add", key, value);
      expect(refused(), key).toContain(`has ${said}`);
      writeFileSync(file, before);
    }
    expect(refused()).toBeNull();
    // A git folder git would read another config from.
    for (const name of ["commondir", "config.worktree"]) {
      writeFileSync(join(subGitDir(), name), "x\n");
      expect(refused(), name).toBe(`has a ${name} in its git folder`);
      rmSync(join(subGitDir(), name));
    }
    expect(refused()).toBeNull();
  });
});

describe("a submodule's url", () => {
  it("resolves a relative one against origin's as git submodule init writes it", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "shogun-suburl-")));
    git(repo, "init", "--quiet", "-b", "main");
    git(repo, "commit", "--quiet", "--allow-empty", "-m", "first");
    git(repo, "remote", "add", "origin", "https://example.com/x.git");
    git(repo, "config", "--file", ".gitmodules", "submodule.x.path", "x");
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${git(repo, "rev-parse", "HEAD")},x`);
    const cases: Array<[string, string]> = [
      ["https://github.com/acme/widgets.git", "../plugin.git"],
      ["https://github.com/acme/widgets.git", "./plugin"],
      ["https://github.com/acme/widgets.git", "../../other/plugin.git"],
      ["https://github.com/acme/widgets.git/", "../plugin.git"],
      ["https://github.com/acme/widgets.git", "../plugin/"],
      ["https://github.com/acme/widgets.git", "./../plugin.git"],
      ["ssh://git@github.com/acme/widgets.git", "../plugin.git"],
      ["git@github.com:acme/widgets.git", "../plugin.git"],
      ["git@github.com:acme/widgets.git", "../../plugin.git"],
      ["git@github.com:widgets.git", "../plugin.git"],
      ["/srv/git/acme/widgets.git", "../plugin.git"],
      ["../widgets", "../plugin"],
      ["https://github.com/acme/widgets.git", "https://example.com/acme/plugin.git"],
      ["https://github.com/acme/widgets.git", "git@example.com:acme/plugin.git"],
      ["https://github.com/acme/widgets.git", "/srv/git/plugin.git"],
    ];
    for (const [remote, url] of cases) {
      git(repo, "config", "remote.origin.url", remote);
      git(repo, "config", "--file", ".gitmodules", "submodule.x.url", url);
      spawnSync("git", ["config", "--remove-section", "submodule.x"], { cwd: repo });
      git(repo, "submodule", "init", "--quiet");
      expect(submoduleUrl(url, remote), `${remote} + ${url}`).toBe(git(repo, "config", "submodule.x.url"));
    }
    expect(() => submoduleUrl("../../plugin", "widgets")).toThrow("cannot strip one component");
  });
});

describe("a launch script", () => {
  const agents: Agent[] = [new ClaudeAgent(), new CodexAgent()];

  for (const agent of agents) {
    it(`for ${agent.kind} stops on a failed cd and never starts the agent`, () => {
      const root = mkdtempSync(join(tmpdir(), "shogun-launch-"));
      // Stand-ins for the agents' CLIs: each leaves a mark if it is ever started.
      const bin = join(root, "bin");
      mkdirSync(bin);
      const mark = join(root, "started");
      for (const name of ["claude", "codex"]) {
        writeFileSync(join(bin, name), `#!/bin/bash\npwd > ${JSON.stringify(mark)}\n`);
        chmodSync(join(bin, name), 0o755);
      }
      const workdir = join(root, "worktrees", "issue-7");
      const launch = agent.launch({ runId: "r1", name: "#7 x", runDir: root, workdir, promptFile: join(root, "prompt.txt"), permissions: "auto", model: null, env: { SHOGUN_RUN_ID: "r1" }, hookCommand: (e) => e, guardCommand: "guard" });
      expect(launch.script).toContain("set -e\n");
      expect(launch.script).toContain(`cd '${workdir}' || {`);
      expect(launch.script).toMatch(/\|\| \{ .* exit 1; \}/);
      writeFileSync(join(root, "launch.sh"), launch.script);
      const r = spawnSync("bash", [join(root, "launch.sh")], { cwd: root, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root }, encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("its worktree is missing");
      expect(existsSync(mark)).toBe(false);
    });
  }
});

describe("dependencies lent to a read-only checkout", () => {
  let repo: string;
  let workspace: WorktreeWorkspace;
  const LOCK = '{ "name": "widgets", "lockfileVersion": 3 }\n';

  /** A package folder with a lockfile and an installed `node_modules`, as `npm ci` leaves one. */
  const install = (dir: string, rel: string) => {
    const modules = join(dir, rel, "node_modules");
    mkdirSync(join(modules, "left-pad"), { recursive: true });
    writeFileSync(join(modules, "left-pad", "package.json"), '{ "name": "left-pad", "main": "index.js" }\n');
    writeFileSync(join(modules, "left-pad", "index.js"), "module.exports = (s) => ` ${s}`;\n");
    mkdirSync(join(modules, "@types", "node"), { recursive: true });
    writeFileSync(join(modules, "@types", "node", "index.d.ts"), "export {};\n");
    mkdirSync(join(modules, ".vite"), { recursive: true });
    mkdirSync(join(modules, ".bin"), { recursive: true });
    symlinkSync("../left-pad/index.js", join(modules, ".bin", "left-pad"));
    // A workspace package, as npm links one: back into the repository, out of node_modules.
    symlinkSync(`../${"../".repeat(rel === "." ? 0 : rel.split("/").length)}packages/shared`, join(modules, "shared"));
  };

  beforeEach(async () => {
    repo = realpathSync(mkdtempSync(join(tmpdir(), "shogun-repo-")));
    git(repo, "init", "--quiet", "-b", "main");
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    for (const rel of [".", "frontend", "backend"]) {
      mkdirSync(join(repo, rel), { recursive: true });
      writeFileSync(join(repo, rel, "package.json"), '{ "name": "widgets" }\n');
      writeFileSync(join(repo, rel, "package-lock.json"), LOCK);
    }
    mkdirSync(join(repo, "packages", "shared"), { recursive: true });
    writeFileSync(join(repo, "packages", "shared", "index.js"), "module.exports = 'shared';\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "first");
    // The pull request's branch on origin, as a review checkout reads it.
    git(repo, "branch", BRANCH);
    git(repo, "update-ref", `refs/remotes/origin/${BRANCH}`, BRANCH);
    workspace = new WorktreeWorkspace(repo, "main", join(repo, ".shogun", "worktrees"));
  });

  it("links each node_modules whose lockfile is the same, and git status stays clean", async () => {
    const builder = await workspace.prepare("7", BRANCH);
    for (const rel of [".", "frontend", "backend"]) install(builder, rel);
    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    expect(await workspace.lendDeps("7", reviewer)).toEqual([".", "backend", "frontend"]);
    expect(git(reviewer, "status", "--porcelain")).toBe("");
    const lent = join(reviewer, "frontend", "node_modules");
    expect(realpathSync(join(lent, "left-pad"))).toBe(join(builder, "frontend", "node_modules", "left-pad"));
    expect(realpathSync(join(lent, "@types", "node"))).toBe(join(builder, "frontend", "node_modules", "@types", "node"));
    expect(readFileSync(join(lent, ".bin", "left-pad"), "utf8")).toContain("module.exports");
    // A tool's cache is the checkout's own, and a workspace package is the checkout's own code.
    expect(existsSync(join(lent, ".vite"))).toBe(false);
    expect(realpathSync(join(lent, "shared"))).toBe(join(reviewer, "packages", "shared"));
    const run = spawnSync("node", ["-e", "process.stdout.write(require('left-pad')('x'))"], { cwd: join(reviewer, "frontend"), encoding: "utf8" });
    expect(run.stdout).toBe(" x");
    expect(await workspace.lentTo(builder)).toEqual([reviewer]);
  });

  it("links nothing where the lockfile differs", async () => {
    const builder = await workspace.prepare("7", BRANCH);
    for (const rel of [".", "frontend"]) install(builder, rel);
    writeFileSync(join(builder, "frontend", "package-lock.json"), `${LOCK}\n`);
    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    expect(await workspace.lendDeps("7", reviewer)).toEqual(["."]);
    expect(existsSync(join(reviewer, "frontend", "node_modules"))).toBe(false);
  });

  it("links nothing when the builder's checkout is gone", async () => {
    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    expect(await workspace.lendDeps("7", reviewer)).toEqual([]);
    expect(readdirSync(reviewer)).not.toContain("node_modules");
  });

  it("leaves a node_modules already in the checkout as it is", async () => {
    const builder = await workspace.prepare("7", BRANCH);
    for (const rel of [".", "frontend"]) install(builder, rel);
    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    mkdirSync(join(reviewer, "frontend", "node_modules", "own"), { recursive: true });
    symlinkSync(join(builder, "README.md"), join(reviewer, "node_modules"));
    expect(await workspace.lendDeps("7", reviewer)).toEqual([]);
    expect(readdirSync(join(reviewer, "frontend", "node_modules"))).toEqual(["own"]);
    expect(readlinkSync(join(reviewer, "node_modules"))).toBe(join(builder, "README.md"));
  });

  it("takes a link back that git would show, where node_modules is not ignored", async () => {
    git(repo, "rm", "--quiet", "--cached", ".gitignore");
    rmSync(join(repo, ".gitignore"));
    git(repo, "commit", "--quiet", "-m", "no ignore");
    git(repo, "branch", "--force", BRANCH);
    git(repo, "update-ref", `refs/remotes/origin/${BRANCH}`, BRANCH);
    const builder = await workspace.prepare("7", BRANCH);
    install(builder, "frontend");
    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    expect(await workspace.lendDeps("7", reviewer)).toEqual([]);
    expect(git(reviewer, "status", "--porcelain")).toBe("");
  });

  it("keeps the builder's checkout while a review checkout links into it, and its removal never reaches through the links", async () => {
    const builder = await workspace.prepare("7", BRANCH);
    install(builder, "frontend");
    const reviewer = await workspace.prepare("7", BRANCH, true, "reviewer-run");
    expect(await workspace.lendDeps("7", reviewer)).toEqual(["frontend"]);
    expect(await workspace.release("7")).toBe(`kept .shogun/worktrees/issue-7: ${DEPS_LENT}`);
    expect(await workspace.release("7", true, "reviewer-run")).toBe("removed .shogun/worktrees/issue-7-review-reviewer-run");
    expect(existsSync(reviewer)).toBe(false);
    expect(readFileSync(join(builder, "frontend", "node_modules", "left-pad", "index.js"), "utf8")).toContain("module.exports");
    expect(existsSync(join(builder, "frontend", "node_modules", "@types", "node", "index.d.ts"))).toBe(true);
    expect(await workspace.release("7")).toBe("removed .shogun/worktrees/issue-7");
  });

  it("is never reached through by a folder removed as a folder", async () => {
    const builder = await workspace.prepare("7", BRANCH);
    install(builder, "frontend");
    // A folder git does not know as a checkout, with links lent into it: removed as a folder.
    const left = join(repo, ".shogun", "worktrees", "issue-7-review-left");
    mkdirSync(join(left, "frontend"), { recursive: true });
    for (const f of ["package.json", "package-lock.json"]) cpSync(join(builder, "frontend", f), join(left, "frontend", f));
    expect(lendDeps(builder, left)).toEqual(["frontend"]);
    expect(await workspace.remove("issue-7-review-left")).toBe("removed .shogun/worktrees/issue-7-review-left (a folder, not a checkout the repository knew)");
    expect(existsSync(left)).toBe(false);
    expect(readFileSync(join(builder, "frontend", "node_modules", "left-pad", "index.js"), "utf8")).toContain("module.exports");
  });
});
