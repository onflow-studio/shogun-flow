// A real sandboxed shell, under the profile a Codex session gets: `codex sandbox` runs a command
// the way a session's shell would, with no model and no login. Skipped where Codex is not installed.
// Claude Code has no such command; its settings are read in core.test.ts.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodexAgent } from "../src/adapters/codex.ts";
import { writeLaunch } from "../src/core/rundir.ts";

// Run where Codex is installed and can start its sandbox: not from inside another one.
const codex = (process.platform === "darwin" || process.platform === "linux") && spawnSync("codex", ["sandbox", "--", "true"], { cwd: tmpdir(), timeout: 30_000 }).status === 0;

describe.skipIf(!codex)("a Codex session's shell, in its sandbox", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-sandbox-")));
  const home = join(root, "home");
  const daemonHome = join(home, ".shogun");
  const runDir = join(daemonHome, "..", "run");
  const repo = join(root, "repo");
  const workdir = join(repo, ".shogun", "worktrees", "issue-1");
  let daemon: Server;
  let port = 0;

  beforeAll(async () => {
    for (const d of [daemonHome, runDir, repo, join(home, ".codex")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, ".zprofile"), "# profile\n");
    writeFileSync(join(daemonHome, "token"), "daemon-token\n");
    // The daemon: a server on this machine the session must not reach.
    daemon = createServer((_q, r) => r.end("daemon"));
    await new Promise<void>((done) => daemon.listen(0, "127.0.0.1", done));
    port = (daemon.address() as AddressInfo).port;
    writeFileSync(join(daemonHome, "port.json"), JSON.stringify({ port }));
    // The run's worktree, as the daemon makes it: its git folder is the repository's, outside it.
    const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Alex", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
    const git = (...args: string[]) => gitIn(repo, ...args);
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "start");
    // A submodule, checked out in the worktree before the launch as the daemon does it.
    gitIn(root, "init", "-q", "-b", "main", "plugin");
    gitIn(join(root, "plugin"), "commit", "-q", "--allow-empty", "-m", "plugin");
    git("submodule", "add", "-q", join(root, "plugin"), "vendor/plugin");
    git("commit", "-q", "-m", "plugin");
    git("worktree", "add", "-q", "-b", "shogun/1-x", workdir);
    gitIn(workdir, "submodule", "update", "-q", "--", "vendor/plugin");
    const launch = new CodexAgent().launch({ runId: "r1", name: "#1 x", runDir, workdir, promptFile: join(runDir, "prompt.txt"), permissions: "auto", model: null, env: { SHOGUN_RUN_ID: "r1", SHOGUN_PORT_FILE: join(daemonHome, "port.json") }, hookCommand: (e) => `hook ${e}`, guardCommand: "guard" });
    writeLaunch(runDir, launch, "run-secret");
  });

  afterAll(() => new Promise<void>((done) => daemon.close(() => done())));

  /** Runs a shell command as the session would, under the run's profile; its output and whether it succeeded. */
  function shell(command: string): { ok: boolean; out: string } {
    const profile = execFileSync("cat", [join(runDir, "permissions.toml")], { encoding: "utf8" }).trim();
    const r = spawnSync("codex", ["sandbox", "-c", 'default_permissions="shogun"', "-c", "features.network_proxy=true", "-c", profile, "--", "sh", "-c", command], {
      cwd: workdir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: join(home, ".codex"), GIT_CONFIG_GLOBAL: "/dev/null" },
      timeout: 30_000,
    });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  }

  it("refuses writing a shell profile", () => {
    expect(shell(`printf x >> ${home}/.zprofile`).ok).toBe(false);
  });

  it("refuses reading the daemon's token and the run's secret", () => {
    expect(shell(`cat ${daemonHome}/token`).ok).toBe(false);
    expect(shell(`cat ${daemonHome}/tok*`).out).not.toContain("daemon-token");
    expect(shell(`cat ${runDir}/secret`).ok).toBe(false);
  });

  it("refuses changing the run's own files", () => {
    expect(shell(`printf x >> ${runDir}/permissions.toml`).ok).toBe(false);
    expect(shell(`printf x >> ${runDir}/launch.sh`).ok).toBe(false);
  });

  it("refuses connecting to the daemon's port, however it is spelled", () => {
    for (const url of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://127.1:${port}/`]) {
      const r = shell(`curl -s -m 5 ${url}`);
      expect(r.out, url).not.toContain("daemon");
    }
  });

  it("builds and commits in the worktree", () => {
    const r = shell("printf 'hello\\n' > a.txt && cat a.txt && git add a.txt && git -c user.name=Alex -c user.email=alex@example.com commit -q -m one && git log --oneline | wc -l");
    expect(r.out).toContain("hello");
    expect(r.ok, r.out).toBe(true);
    expect(r.out.trim().endsWith("3")).toBe(true);
  });

  it("refuses changing what makes git run a program: the repository's config and hooks, the worktree's pointer", () => {
    expect(shell(`printf x >> ${repo}/.git/config`).ok).toBe(false);
    expect(shell(`printf x > ${repo}/.git/hooks/pre-push`).ok).toBe(false);
    expect(shell(`printf x >> .git`).ok).toBe(false);
    // The worktree's pointers to the git folder, which could send git to a config of the session's making.
    const own = join(repo, ".git", "worktrees", "issue-1");
    for (const f of ["commondir", "gitdir"]) expect(shell(`printf x >> ${own}/${f}`).ok, f).toBe(false);
    expect(shell(`printf x > ${own}/config.worktree`).ok).toBe(false);
    // Nor the rest of the git folder a commit does not need.
    expect(shell(`printf x > ${repo}/.git/info/attributes`).ok).toBe(false);
  });

  it("refuses changing a submodule's git setup, and adds and commits inside it", () => {
    const gitDir = join(repo, ".git", "worktrees", "issue-1", "modules", "vendor", "plugin");
    expect(shell(`printf x >> ${gitDir}/config`).ok).toBe(false);
    expect(shell(`printf x > ${gitDir}/hooks/pre-commit`).ok).toBe(false);
    expect(shell(`printf x > ${gitDir}/info/attributes`).ok).toBe(false);
    expect(shell("printf x >> vendor/plugin/.git").ok).toBe(false);
    const r = shell("cd vendor/plugin && printf 'two\\n' > b.txt && git add b.txt && git -c user.name=Alex -c user.email=alex@example.com commit -q -m two && git log --oneline | wc -l");
    expect(r.ok, r.out).toBe(true);
    expect(r.out.trim().endsWith("2")).toBe(true);
  });
});
