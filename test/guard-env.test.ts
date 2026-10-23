import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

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
