import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { WorktreeWorkspace } from "../src/adapters/worktree.ts";
import type { Agent } from "../src/core/types.ts";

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
