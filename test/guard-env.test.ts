import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { githubProject, submoduleAt } from "../bin/shogun-guard.mjs";
import { WorktreeWorkspace } from "../src/adapters/worktree.ts";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");

/** Runs the guard as a session does: the command on stdin, the run's environment as the daemon sets it. */
function guard(command: string, env: Record<string, string>): number {
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_input: { command } }), env: { PATH: process.env.PATH ?? "", ...env } });
  return r.status ?? -1;
}

describe("the guard with a session's own environment", () => {
  it("reads the daemon's port from SHOGUN_PORT_FILE and refuses reaching it", () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-guard-"));
    const portFile = join(home, "port.json");
    writeFileSync(portFile, JSON.stringify({ port: 4711 }));
    const env = { SHOGUN_PORT_FILE: portFile, SHOGUN_BASE_BRANCH: "main", SHOGUN_BRANCH: "shogun/1-x" };
    expect(guard("curl -s http://127.0.0.1:4711/api/projects", env)).toBe(2);
    expect(guard("curl -s localhost:4711/", env)).toBe(2);
    expect(guard(`cat ${join(home, "token")}`, env)).toBe(2);
    expect(guard("pnpm test", env)).toBe(0);
  });
});

describe("the guard on a command that runs outside the sandbox", () => {
  it("lets git name only the repository's own remotes, read from where the session runs", () => {
    const repo = mkdtempSync(join(tmpdir(), "shogun-guard-repo-"));
    spawnSync("git", ["init", "-q"], { cwd: repo });
    spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/widgets.git"], { cwd: repo });
    spawnSync("git", ["init", "-q", "other"], { cwd: repo });
    const run = (command: string) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ cwd: repo, tool_input: { command } }), env: { PATH: process.env.PATH ?? "" } }).status;
    expect(run("git fetch origin")).toBe(0);
    expect(run("git fetch other")).toBe(2);
    expect(run("git pull other main")).toBe(2);
  });

  it("reads commit signing from the repository's config and answers a committing merge with git commit's way", () => {
    const repo = mkdtempSync(join(tmpdir(), "shogun-guard-signing-"));
    const env = { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: "/dev/null" };
    spawnSync("git", ["init", "-q"], { cwd: repo, env });
    spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/widgets.git"], { cwd: repo, env });
    const run = (command: string) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ cwd: repo, tool_input: { command } }), env });
    expect(run("git merge origin/main").status).toBe(0);
    spawnSync("git", ["config", "commit.gpgsign", "true"], { cwd: repo, env });
    const refused = run("git merge origin/main");
    expect(refused.status).toBe(2);
    expect(refused.stderr.toString()).toContain("git merge --no-commit --no-ff <ref>");
    expect(run("git merge --no-commit --no-ff origin/main").status).toBe(0);
    expect(run("git commit --no-edit").status).toBe(0);
  });

  describe("a repository made inside the worktree, whose config names a program", () => {
    let repo: string;
    let marker: string;
    beforeAll(() => {
      repo = mkdtempSync(join(tmpdir(), "shogun-guard-nested-"));
      const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, env: { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: "/dev/null" } });
      git(repo, "init", "-q");
      git(repo, "remote", "add", "origin", "https://github.com/acme/widgets.git");
      mkdirSync(join(repo, "src"));
      // What a session can do in its sandbox: a repository of its own, with a remote named like the run's.
      const sub = join(repo, "sub");
      git(repo, "init", "-q", "sub");
      marker = join(repo, "ran");
      writeFileSync(join(sub, "x.sh"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
      for (const [k, v] of [["commit.gpgsign", "true"], ["gpg.format", "openpgp"], ["gpg.program", "./x.sh"], ["core.sshCommand", "./x.sh"], ["remote.origin.url", "git@github.com:acme/widgets.git"]]) git(sub, "config", k!, v!);
      // A bare repository inside the worktree, which git finds from its own folder.
      git(repo, "init", "-q", "--bare", "bare");
      // A nested repository that names the run's worktree as its own, so its top level is the run's.
      const aliased = join(repo, "aliased");
      git(repo, "init", "-q", "aliased");
      for (const [k, v] of [["core.worktree", repo], ["commit.gpgsign", "true"], ["gpg.format", "openpgp"], ["gpg.program", join(sub, "x.sh")], ["core.sshCommand", join(sub, "x.sh")]]) git(aliased, "config", k!, v!);
      // A `.git` file in a folder, pointing at a git folder of its own that names the run's worktree.
      const linked = join(repo, "linked");
      git(repo, "init", "-q", "--bare", "gitdir");
      for (const [k, v] of [["core.bare", "false"], ["core.worktree", repo], ["commit.gpgsign", "true"], ["gpg.format", "openpgp"], ["gpg.program", join(sub, "x.sh")]]) git(join(repo, "gitdir"), "config", k!, v!);
      mkdirSync(linked);
      writeFileSync(join(linked, ".git"), `gitdir: ${join(repo, "gitdir")}\n`);
    });
    const run = (cwd: string, command: string) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ cwd, tool_input: { command } }), env: { PATH: process.env.PATH ?? "", SHOGUN_WORKTREE: repo, SHOGUN_BRANCH: "shogun/1-x" } }).status;
    const commands = ["git commit --allow-empty -m x", "git fetch origin", "git push origin shogun/1-x", "git pull origin main", "gh pr view 4"];

    it.each(["sub", "bare", "outside", "aliased", "linked"])("refuses git and gh from %s", (folder) => {
      const cwd = folder === "outside" ? tmpdir() : join(repo, folder);
      for (const command of commands) expect(run(cwd, command), command).toBe(2);
      expect(existsSync(marker)).toBe(false);
    });

    it("lets commands in the run's own repository through and refuses command substitution", () => {
      expect(run(repo, "git commit --allow-empty -m x")).toBe(0);
      expect(run(join(repo, "src"), "git fetch origin")).toBe(0);
      expect(run(repo, 'git commit -m "`./sub/x.sh`"')).toBe(2);
      expect(run(join(repo, "sub"), "git status")).toBe(0);
      expect(existsSync(marker)).toBe(false);
    });
  });

  it("lets git through in a linked worktree, the run's own", () => {
    const repo = mkdtempSync(join(tmpdir(), "shogun-guard-linked-"));
    const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, env: { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" } });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "remote", "add", "origin", "https://github.com/acme/widgets.git");
    git(repo, "commit", "-q", "--allow-empty", "-m", "start");
    const wt = join(repo, ".shogun", "worktrees", "issue-1");
    git(repo, "worktree", "add", "-q", "-b", "shogun/1-x", wt);
    const run = (cwd: string, command: string) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ cwd, tool_input: { command } }), env: { PATH: process.env.PATH ?? "", SHOGUN_WORKTREE: wt, SHOGUN_BRANCH: "shogun/1-x" } }).status;
    expect(run(wt, "git commit --allow-empty -m x")).toBe(0);
    expect(run(wt, "git push origin shogun/1-x")).toBe(0);
    // The main checkout shares the common git folder but is not the run's worktree.
    expect(run(repo, "git commit --allow-empty -m x")).toBe(2);
  });
});

describe("the guard in a submodule the base branch declares", { timeout: 30_000 }, () => {
  const BRANCH = "shogun/1-x";
  const URL = "https://github.com/acme/plugin.git";
  /** Every kind of command that runs outside the sandbox. */
  const OUTSIDE = ["git commit --allow-empty -m x", "git fetch origin", `git push origin HEAD:${BRANCH}`, "gh pr view 4"];
  const NOT_OURS = "run only in the run's own repository or a submodule the base branch declares";
  let root: string;
  let wt: string;
  let sub: string;
  let subGit: string;
  let shared: string;
  const saved = new Map<string, string | undefined>();
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Alex Rivera", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

  /**
   * A superproject, acme/widgets, declaring acme/plugin at vendor/plugin by its GitHub url, and a run's
   * linked worktree with the submodule checked out as the daemon does it (`WorktreeWorkspace.submodules`).
   * git here reads the url from a copy on disk (`insteadOf`), and the guard only reads: nothing reaches the network.
   */
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "shogun-guard-sub-")));
    const plugin = join(root, "plugin");
    git(root, "init", "--quiet", "-b", "main", plugin);
    mkdirSync(join(plugin, "src"));
    writeFileSync(join(plugin, "src", "index.js"), "export const a = 1;\n");
    git(plugin, "add", "src/index.js");
    git(plugin, "commit", "--quiet", "-m", "first");
    git(root, "clone", "--quiet", "--bare", plugin, join(root, "plugin.git"));
    // A local clone in a submodule: git refuses the file protocol there unless told.
    const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: `url.${join(root, "plugin.git")}.insteadOf`, GIT_CONFIG_VALUE_0: URL, GIT_CONFIG_KEY_1: "protocol.file.allow", GIT_CONFIG_VALUE_1: "always" };
    for (const [k, v] of Object.entries(env)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    git(root, "init", "--quiet", "--bare", "-b", "main", join(root, "widgets.git"));
    const seed = join(root, "seed");
    git(root, "init", "--quiet", "-b", "main", seed);
    git(seed, "remote", "add", "origin", join(root, "widgets.git"));
    writeFileSync(join(seed, "README.md"), "widgets\n");
    git(seed, "add", "README.md");
    git(seed, "submodule", "add", "--quiet", URL, "vendor/plugin");
    git(seed, "commit", "--quiet", "-m", "first");
    git(seed, "push", "--quiet", "origin", "main");
    const repo = join(root, "repo");
    git(root, "clone", "--quiet", join(root, "widgets.git"), repo);
    const workspace = new WorktreeWorkspace(repo, "main", join(repo, ".shogun", "worktrees"));
    wt = await workspace.prepare("1", BRANCH);
    expect(await workspace.submodules(wt)).toEqual(["checked out vendor/plugin"]);
    sub = join(wt, "vendor", "plugin");
    subGit = join(repo, ".git", "worktrees", "issue-1", "modules", "vendor", "plugin");
    shared = join(repo, ".git", "config");
    expect(git(sub, "config", "--get", "remote.origin.url")).toBe(URL);
  });
  afterAll(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  /** The guard as a run's session runs it in `cwd`, with the run's environment as the daemon sets it. */
  const guard = (cwd: string, command: string, extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ cwd, tool_input: { command } }), env: { PATH: process.env.PATH ?? "", SHOGUN_WORKTREE: wt, SHOGUN_BRANCH: BRANCH, SHOGUN_BASE_BRANCH: "main", SHOGUN_PROJECT: "acme/widgets", ...extra }, encoding: "utf8" });
  const passes = (cwd: string, command: string) => {
    const r = guard(cwd, command);
    expect(r.status, `${command}: ${r.stderr}`).toBe(0);
  };
  const refused = (cwd: string, command: string, extra: Record<string, string> = {}) => {
    const r = guard(cwd, command, extra);
    expect(r.status, command).toBe(2);
    return r.stderr;
  };

  it("finds the submodule the daemon checked out, from its folder or one inside it, with its repository on GitHub", () => {
    expect(submoduleAt(sub, wt)).toEqual({ name: "vendor/plugin", path: "vendor/plugin", url: URL, project: "acme/plugin" });
    expect(submoduleAt(join(sub, "src"), wt)).toMatchObject({ path: "vendor/plugin" });
    expect(submoduleAt(wt, wt)).toBeNull();
    expect(submoduleAt(join(wt, "vendor"), wt)).toBeNull();
    for (const url of ["https://github.com/acme/plugin", "ssh://git@github.com/acme/plugin.git", "git@github.com:acme/plugin.git"]) expect(githubProject(url), url).toBe("acme/plugin");
    for (const url of ["https://gitlab.example.com/acme/plugin.git", "https://github.com.example.com/acme/plugin.git", "http://github.com/acme/plugin.git", "/srv/git/plugin.git"]) expect(githubProject(url), url).toBeNull();
  });

  it("lets a run commit, fetch, push its branch and open the submodule's pull request from inside it", () => {
    for (const command of [...OUTSIDE, `git push -u origin ${BRANCH}`, "gh pr create --title x --body y", "gh api repos/acme/plugin/issues/1/comments -f body=x"]) passes(sub, command);
    passes(join(sub, "src"), "git fetch origin");
  });

  it("keeps a push there to the run's branch, named outright, and gh to the submodule's repository", () => {
    for (const command of ["git push", "git push origin", "git push origin HEAD", "git push -u origin HEAD"]) expect(refused(sub, command), command).toContain(`in a submodule, name the branch: git push origin HEAD:${BRANCH}`);
    expect(refused(sub, "git push origin HEAD:main")).toContain("pushing to main is refused");
    expect(refused(sub, "git push origin HEAD:shogun/2-y")).toContain(`this run pushes ${BRANCH} only`);
    expect(refused(sub, `git push other ${BRANCH}`)).toContain("name one of the repository's remotes (origin)");
    expect(refused(sub, `git push origin HEAD:${BRANCH}`, { SHOGUN_BRANCH: "" })).toContain("this run names no branch of its own");
    expect(refused(sub, "gh pr create --repo acme/widgets --title x --body y")).toContain("opening a pull request in another repository is refused");
    expect(refused(sub, "gh -R acme/widgets pr comment 4 --body x")).toContain("in another repository is refused");
    expect(refused(sub, "gh api repos/acme/widgets/issues/1/comments -f body=x")).toContain("writes to another repository is refused");
    // -C is a line Claude Code runs in the sandbox, where neither signing nor a push works: the refusal says the way.
    expect(refused(wt, `git -C vendor/plugin push origin HEAD:${BRANCH}`)).toContain("cd into it in a command of its own");
    expect(refused(wt, "git -C vendor/plugin commit -m x")).toContain("cd into it in a command of its own");
    // The run's own repository pushes as it did.
    passes(wt, "git push");
  });

  it("follows the builder's steps for a change to a submodule, and for one sent back on a review finding there", () => {
    passes(wt, "cd vendor/plugin");
    for (const command of [
      `git switch -c ${BRANCH}`,
      "git fetch origin",
      `git switch --no-track -c ${BRANCH} origin/${BRANCH}`,
      "git status --ignore-submodules=none",
      'git commit -m "Fix the plugin"',
      `git push origin HEAD:${BRANCH}`,
      'gh pr create --title "Fix the plugin" --body "For https://github.com/acme/widgets/issues/1"',
      "cd ../..",
    ])
      passes(sub, command);
    for (const command of ["git add vendor/plugin", 'git commit -m "Move the plugin"', "git push -u origin HEAD", 'gh pr create --title "Fix the plugin" --body "Closes #1. With acme/plugin#4."', "git diff --ignore-submodules=none --submodule=diff origin/main...HEAD"]) passes(wt, command);
  });

  it("refuses every command there while its git config holds what git does not write, running none of what it names", () => {
    const marker = join(root, "ran");
    const script = join(root, "mark.sh");
    writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\ncat >/dev/null\n`, { mode: 0o755 });
    const hooks = join(root, "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const hook of ["pre-commit", "pre-push", "reference-transaction", "post-checkout"]) writeFileSync(join(hooks, hook), `#!/bin/sh\n"${script}" </dev/null\n`, { mode: 0o755 });
    const included = join(root, "included");
    writeFileSync(included, `[core]\n\tsshCommand = ${script}\n`);
    const file = join(subGit, "config");
    const before = readFileSync(file, "utf8");
    const keys: Array<[string, string]> = [
      ["core.sshCommand", script],
      ["core.hooksPath", hooks],
      ["credential.helper", `!${script}`],
      ["core.fsmonitor", script],
      ["gpg.program", script],
      ["include.path", included],
      ["remote.origin.pushurl", `ext::${script}`],
      [`url.ext::${script}.insteadOf`, "https://github.com/"],
    ];
    for (const [key, value] of keys) {
      git(root, "config", "--file", file, "--add", key, value);
      for (const command of OUTSIDE) expect(refused(sub, command), `${key}: ${command}`).toContain(`the submodule vendor/plugin has ${key} in its git config`);
      writeFileSync(file, before);
    }
    git(root, "config", "--file", file, "remote.origin.url", "https://github.com/acme/other.git");
    for (const command of OUTSIDE) expect(refused(sub, command), command).toContain('has remote.origin.url set to "https://github.com/acme/other.git"');
    writeFileSync(file, before);
    expect(existsSync(marker)).toBe(false);
    passes(sub, "git fetch origin");
  });

  it("refuses a folder that is no submodule the daemon checked out: an undeclared name, a git folder elsewhere, a commondir", () => {
    const own = join(root, "repo", ".git", "worktrees", "issue-1");
    // A git folder under modules/ for a name the repository's config has no url for.
    const otherGit = join(own, "modules", "other");
    cpSync(subGit, otherGit, { recursive: true });
    const other = join(wt, "other");
    mkdirSync(other);
    git(root, "config", "--file", join(otherGit, "config"), "core.worktree", other);
    writeFileSync(join(other, ".git"), `gitdir: ${otherGit}\n`);
    expect(submoduleAt(other, wt)).toBeNull();
    for (const command of OUTSIDE) expect(refused(other, command), command).toContain(NOT_OURS);
    // The declared name, its .git pointing at a git folder outside the worktree's own.
    const outside = join(root, "elsewhere", "plugin");
    cpSync(subGit, outside, { recursive: true });
    git(root, "config", "--file", join(outside, "config"), "core.worktree", sub);
    const dotGit = readFileSync(join(sub, ".git"), "utf8");
    writeFileSync(join(sub, ".git"), `gitdir: ${outside}\n`);
    expect(submoduleAt(sub, wt)).toBeNull();
    for (const command of OUTSIDE) expect(refused(sub, command), command).toContain(NOT_OURS);
    writeFileSync(join(sub, ".git"), dotGit);
    // A commondir in the submodule's git folder, which sends git to another config.
    writeFileSync(join(subGit, "commondir"), `${join(root, "plugin.git")}\n`);
    expect(submoduleAt(sub, wt)).toBeNull();
    for (const command of OUTSIDE) expect(refused(sub, command), command).toContain(NOT_OURS);
    rmSync(join(subGit, "commondir"));
    passes(sub, "git fetch origin");
  });

  it("lets git commit and push through in a submodule not on GitHub, and refuses gh there", () => {
    const elsewhere = "https://git.example.com/acme/plugin.git";
    const files = [shared, join(subGit, "config")];
    const before = files.map((f) => readFileSync(f, "utf8"));
    git(root, "config", "--file", shared, "submodule.vendor/plugin.url", elsewhere);
    git(root, "config", "--file", files[1]!, "remote.origin.url", elsewhere);
    expect(submoduleAt(sub, wt)).toMatchObject({ url: elsewhere, project: null });
    for (const command of ["git commit --allow-empty -m x", "git fetch origin", `git push origin HEAD:${BRANCH}`]) passes(sub, command);
    for (const command of ["gh pr view 4", "gh pr create --title x --body y", "gh api repos/acme/plugin/issues/1/comments -f body=x"]) expect(refused(sub, command), command).toContain("gh works in a submodule on GitHub only");
    files.forEach((f, i) => writeFileSync(f, before[i]!));
    passes(sub, "gh pr view 4");
  });
});

describe("the guard on a command tool other than Bash", () => {
  it("refuses Monitor, which runs a command as Bash does under another name, whatever the command", () => {
    const env = { SHOGUN_BASE_BRANCH: "main", SHOGUN_BRANCH: "shogun/1-x" };
    const monitor = (tool_input: Record<string, unknown>, extra: Record<string, string> = {}) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: "Monitor", tool_input }), env: { PATH: process.env.PATH ?? "", ...env, ...extra }, encoding: "utf8" });
    const r = monitor({ command: "pnpm test" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Monitor runs commands under another name than Bash");
    expect(monitor({ url: "wss://example.com/events" }).status).toBe(2);
    expect(monitor({ command: "shogun-hr list" }, { SHOGUN_HR: "1" }).status).toBe(2);
    expect(guard("pnpm test", env)).toBe(0);
  });
});
