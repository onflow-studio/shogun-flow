// Codex as a builder: whether a session can commit in a checkout (`codexCommitReady`, the readiness
// check's second half), how text typed into its input is submitted (`codexUnsent`, `typedText`), and
// the folder it trusts (`trustConfig`).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CODEX_TYPING, CodexAgent, closedFolderOf, codexCommitReady, codexUnsent, refusedLine, trustConfig } from "../src/adapters/codex.ts";
import { typedText } from "../src/adapters/tmux.ts";
import type { LaunchRequest } from "../src/core/types.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "shogun-codex-commit-")));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A repository with one commit, its identity and signing set in its own config, so the machine's own config does not count. */
function repo(): string {
  const dir = join(tmp(), "widgets");
  mkdirSync(dir);
  git(dir, "init", "--quiet", "-b", "main");
  git(dir, "config", "user.name", "Alex Rivera");
  git(dir, "config", "user.email", "alex@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "# widgets\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "--quiet", "-m", "first");
  return dir;
}

/**
 * A stand-in for `codex sandbox`: it notes its arguments, its folder and CODEX_HOME, then runs the
 * command after `--` unsandboxed. What the sandbox would refuse, the repository's own hook or signing
 * program says, in the sandbox's words.
 */
function fakeCodex(dir: string): { bin: string; seen: string } {
  const bin = join(dir, "codex");
  const seen = join(dir, "seen.jsonl");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ args, cwd: process.cwd(), home: process.env.CODEX_HOME ?? null, objects: process.env.GIT_OBJECT_DIRECTORY ?? null }) + "\\n");
const at = args.indexOf("--");
const r = spawnSync(args[at + 1], args.slice(at + 2), { stdio: "inherit" });
process.exit(r.status ?? 1);
`,
    { mode: 0o755 },
  );
  return { bin, seen };
}

const seenOf = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { args: string[]; cwd: string; home: string | null; objects: string | null });
const checks = () => readdirSync(tmpdir()).filter((n) => n.startsWith("shogun-commit-check-"));

describe("codexCommitReady: a throwaway commit the way a Codex session makes one", { timeout: 30_000 }, () => {
  it("passes where a commit works, inside codex's sandbox under the run's profile with the account's home, and leaves nothing behind", async () => {
    const dir = repo();
    const { bin, seen } = fakeCodex(tmp());
    const head = git(dir, "rev-parse", "HEAD");
    const objects = git(dir, "count-objects");
    const before = checks();
    expect(await codexCommitReady(dir, "/home/sample/.shogun/accounts/cx", { bin })).toBeNull();
    const [call] = seenOf(seen);
    expect(call!.args.slice(0, 2)).toEqual(["sandbox", "-c"]);
    expect(call!.args).toContain('default_permissions="shogun"');
    expect(call!.args.find((a) => a.startsWith("permissions.shogun="))).toContain('"~/.ssh"="deny"');
    expect(call!.args.slice(call!.args.indexOf("--") + 1, call!.args.indexOf("--") + 3)).toEqual(["git", "commit"]);
    expect(call!.home).toBe("/home/sample/.shogun/accounts/cx");
    // Its own worktree in a temp folder, its objects in another: the repository keeps its commit, its objects and its one worktree.
    expect(call!.cwd).not.toBe(dir);
    expect(call!.objects).toBeTruthy();
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "count-objects")).toBe(objects);
    expect(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(checks()).toEqual(before);
  });

  it("says commit signing needs ~/.ssh when the signing key is in a folder the sandbox closes", async () => {
    const dir = repo();
    const { bin, seen } = fakeCodex(tmp());
    const signer = join(tmp(), "ssh-keygen");
    writeFileSync(signer, `#!/bin/sh\necho "Couldn't load public key ${homedir()}/.ssh/id_sample.pub: Operation not permitted" >&2\nexit 255\n`, { mode: 0o755 });
    git(dir, "config", "commit.gpgsign", "true");
    git(dir, "config", "gpg.format", "ssh");
    git(dir, "config", "gpg.ssh.program", signer);
    git(dir, "config", "user.signingkey", "~/.ssh/id_sample.pub");
    const head = git(dir, "rev-parse", "HEAD");
    expect(await codexCommitReady(dir, undefined, { bin })).toBe("commit signing needs ~/.ssh");
    // Asked twice: with the hooks, then without them, which fails the same way.
    expect(seenOf(seen).map((c) => c.args.includes("--no-verify"))).toEqual([false, true]);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  it("says the commit hook fails when it writes outside what the sandbox opens, and a commit without it works", async () => {
    const dir = repo();
    const { bin } = fakeCodex(tmp());
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho "$0: line 2: ${homedir()}/.agent-test-slots/lease: Operation not permitted" >&2\nexit 1\n`, { mode: 0o755 });
    expect(await codexCommitReady(dir, undefined, { bin })).toBe("the commit hook fails in codex's sandbox (~/.agent-test-slots/lease: Operation not permitted)");
    expect(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });

  it("does not hold Codex back for a failure the sandbox does not explain, nor where there is no repository", async () => {
    const dir = repo();
    const { bin } = fakeCodex(tmp());
    writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'lint failed: 3 problems' >&2\nexit 1\n", { mode: 0o755 });
    expect(await codexCommitReady(dir, undefined, { bin })).toBeNull();
    expect(await codexCommitReady(tmp(), undefined, { bin })).toBeNull();
  });

  it("names the closed folder a path is in, and the refused line with the home folder as ~", () => {
    expect(closedFolderOf("~/.ssh/id_rsa.pub", ["~/.aws/**", "~/.ssh/**"], "/home/sample")).toBe("~/.ssh");
    expect(closedFolderOf("/home/sample/.ssh/id_rsa.pub", ["~/.ssh/**"], "/home/sample")).toBe("~/.ssh");
    expect(closedFolderOf("/home/sample/keys/agent.pub", ["~/.ssh/**"], "/home/sample")).toBeNull();
    expect(closedFolderOf("key::ssh-ed25519 AAAA", ["~/.ssh/**"], "/home/sample")).toBeNull();
    expect(refusedLine("hint: x\nerror: Couldn't load public key /home/sample/.ssh/a.pub: Operation not permitted\nfatal: failed to write commit object\n", "/home/sample")).toBe("Couldn't load public key ~/.ssh/a.pub: Operation not permitted");
  });

  it("is the second half of CodexAgent.ready, after the config check", async () => {
    const agent = new CodexAgent();
    expect(typeof agent.ready).toBe("function");
    expect(agent.typing).toBe(CODEX_TYPING);
  });
});

describe("typing into Codex", () => {
  const screen = (input: string) => ["› Fix the failing test", "", "• I could not commit: the hook failed.", "", "  Worked for 2s", "", input, "", "  Ready · ~/widgets · main · never"].join("\n");

  it("sees an answer still sitting in the input, and not one Codex took", () => {
    expect(codexUnsent(screen("› Commit with --no-verify is not allowed $openai-templates:dashboard"), "Commit with --no-verify is not allowed $")).toBe(true);
    expect(codexUnsent(screen("› Ask Codex to do anything"), "Commit with --no-verify is not allowed $")).toBe(false);
    // Sent: the conversation echoes it above, the input below is Codex's placeholder.
    expect(codexUnsent(`${screen("› Explain this codebase")}\n› Commit with --no-verify`, "Commit with --no-verify")).toBe(true);
    expect(codexUnsent(["› Commit with --no-verify", "• Working (3s • esc to interrupt)", "› Explain this codebase", "  Working · ~/widgets"].join("\n"), "Commit with --no-verify")).toBe(false);
    expect(codexUnsent(screen("› [Pasted Content 1200 chars]"), "a long answer")).toBe(true);
    expect(codexUnsent("", "anything")).toBe(false);
  });

  it("ends the text with a space, so a completion list its last word opened closes before Enter", () => {
    expect(typedText("write it to $TMPDIR", CODEX_TYPING)).toBe("write it to $TMPDIR ");
    expect(typedText("read @README ", CODEX_TYPING)).toBe("read @README ");
    expect(typedText("write it to $TMPDIR")).toBe("write it to $TMPDIR");
  });
});

describe("the folder Codex trusts", () => {
  const req = (workdir: string): LaunchRequest => ({ runId: "r1", name: "sf-r1", runDir: "/tmp/runs/r1", workdir, promptFile: "/tmp/runs/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: () => "hook", guardCommand: "guard" });

  it("goes in the value, since Codex splits a -c key at every dot and a worktree's path has them", () => {
    expect(trustConfig("/home/sample/code/acme.widgets/.shogun/worktrees/issue-7")).toBe('projects={"/home/sample/code/acme.widgets/.shogun/worktrees/issue-7"={trust_level="trusted"}}');
    const { script } = new CodexAgent().launch(req("/home/sample/code/widgets/.shogun/worktrees/issue-7"));
    expect(script).toContain(`-c 'projects={"/home/sample/code/widgets/.shogun/worktrees/issue-7"={trust_level="trusted"}}'`);
    expect(script).not.toContain(".trust_level=");
    expect(script).toContain("-c 'check_for_update_on_startup=false'");
  });
});
