// Codex as a builder: the git commit the guard makes for a session outside the sandbox (`--commit`:
// `loneGit`, `runCommit`), whether a session can commit in a checkout (`codexCommitReady`, the
// readiness check's second half), how text typed into its input is submitted (`codexUnsent`,
// `typedText`), and the folder it trusts (`trustConfig`).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitResult, loneGit, runCommit } from "../bin/shogun-guard.mjs";
import { hooksPinned } from "../src/adapters/claude.ts";
import { CODEX_TYPING, CodexAgent, COMMIT_HOOK_TIMEOUT_S, codexCommitReady, codexReady, codexServersReady, codexUnsent, hideProjectCodex, MCP_BIN, refusedLine, trustConfig } from "../src/adapters/codex.ts";
import { typedText } from "../src/adapters/tmux.ts";
import type { LaunchRequest } from "../src/core/types.ts";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "shogun-codex-commit-")));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: cwd } }).trim();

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

/** Commits signed by a stand-in for ssh-keygen: it writes a signature where git asks for one, or fails as a closed key would. */
function signs(dir: string, ok: boolean): void {
  const signer = join(tmp(), "ssh-keygen");
  writeFileSync(
    signer,
    ok ? `#!/bin/sh\nfor f; do :; done\nprintf -- '-----BEGIN SSH SIGNATURE-----\\nc2FtcGxl\\n-----END SSH SIGNATURE-----\\n' > "$f.sig"\n` : `#!/bin/sh\necho "Couldn't load public key /home/sample/.ssh/id_sample.pub: Operation not permitted" >&2\nexit 255\n`,
    { mode: 0o755 },
  );
  git(dir, "config", "commit.gpgsign", "true");
  git(dir, "config", "gpg.format", "ssh");
  git(dir, "config", "gpg.ssh.program", signer);
  git(dir, "config", "user.signingkey", "/home/sample/.ssh/id_sample.pub");
}

/** A pre-commit hook in the repository's own git folder that takes a lease in a folder outside the worktree, as a test-slot hook does. */
function leaseHook(dir: string): string {
  const lease = join(tmp(), "agent-test-slots", "lease");
  writeFileSync(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\nmkdir -p "${join(lease, "..")}" && date > "${lease}"\n`, { mode: 0o755 });
  return lease;
}

const env = (home: string) => ({ PATH: process.env.PATH ?? "", HOME: home });
const checks = () => readdirSync(tmpdir()).filter((n) => n.startsWith("shogun-commit-check-"));
const worktrees = (dir: string) => git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length;

describe("loneGit: the git commit and push lines the guard runs itself", () => {
  it("takes git commit alone, its words as bash passes them", () => {
    expect(loneGit(`git commit -m "Add the health endpoint"`)).toEqual({ args: ["commit", "-m", "Add the health endpoint"], verb: "commit" });
    expect(loneGit("git commit --no-edit")).toEqual({ args: ["commit", "--no-edit"], verb: "commit" });
    expect(loneGit("git --no-pager commit -am 'it\\'s'")).toBeTruthy();
    expect(loneGit("  git commit -m x  ")).toEqual({ args: ["commit", "-m", "x"], verb: "commit" });
    // --no-verify too: Claude Code's lone commit may pass it.
    expect(loneGit("git commit --no-verify -m x")).toEqual({ args: ["commit", "--no-verify", "-m", "x"], verb: "commit" });
    expect(loneGit("git commit -F $TMPDIR/msg.txt", "/tmp/run-1")).toEqual({ args: ["commit", "-F", "/tmp/run-1/msg.txt"], verb: "commit" });
  });

  it("leaves every other line to the sandbox: another command, anything chained, redirected or worked out when it runs", () => {
    for (const line of [
      "git status",
      "git fetch origin",
      "git add -A && git commit -m x",
      "git commit -m x; git push",
      "git commit -m x | cat",
      "git commit -m x > /tmp/out",
      "git commit -m x\ngit push",
      'git commit -m "$(cat msg)"',
      "git commit -m `date`",
      "git commit -m $HOME",
      "git commit -m {a,b}",
      "/usr/bin/git commit -m x",
      "env git commit -m x",
      "FOO=1 git commit -m x",
      "git -C /elsewhere commit -m x",
      "cd sub && git commit -m x",
    ])
      expect(loneGit(line, "/tmp/run-1"), line).toBeNull();
  });

  it("takes git push alone the same way", () => {
    expect(loneGit("git push")).toEqual({ args: ["push"], verb: "push" });
    expect(loneGit("git push -u origin HEAD")).toEqual({ args: ["push", "-u", "origin", "HEAD"], verb: "push" });
    expect(loneGit("git push origin HEAD && gh pr create")).toBeNull();
    expect(loneGit("git push -o ci.skip=$TMPDIR", "")).toMatchObject({ why: expect.stringContaining("git push") });
  });

  it("refuses a lone commit it could not pass on as bash would", () => {
    expect(loneGit("git commit -F $TMPDIR/msg.txt", "")).toMatchObject({ why: expect.stringContaining("$TMPDIR") });
    expect(loneGit("git commit -m '$TMPDIR' -F $TMPDIR/m", "/tmp/run-1")).toMatchObject({ why: expect.stringContaining("$TMPDIR") });
    expect(loneGit("git commit -F ~/msg.txt")).toMatchObject({ why: expect.stringContaining("~") });
  });

  it("makes it with the hooks pinned to the git folder's own, and says the result as the command's", () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    // A hooks folder in the worktree, as husky sets it: pinned away, it does not run.
    mkdirSync(join(dir, ".husky"));
    writeFileSync(join(dir, ".husky", "pre-commit"), "#!/bin/sh\necho husky ran >&2\nexit 1\n", { mode: 0o755 });
    git(dir, "config", "core.hooksPath", ".husky");
    const lease = leaseHook(dir);
    const r = runCommit(["commit", "-m", "Add a"], { cwd: dir, pinned: hooksPinned(join(dir, ".git")), env: env(dir) });
    expect(r.code).toBe(0);
    expect(r.output).not.toContain("husky ran");
    expect(existsSync(lease)).toBe(true);
    expect(git(dir, "log", "-1", "--format=%s")).toBe("Add a");
    expect(gitResult(r)).toMatch(/^shogun-flow ran this commit outside the sandbox: \[main [0-9a-f]+\] Add a[\s\S]*do not run it again\.$/);
    expect(gitResult({ code: 1, output: "hook failed: 1 test" }, "push")).toBe("shogun-flow ran this push outside the sandbox: hook failed: 1 test\nIt exited with status 1: fix what it says, then run git push again, alone on its line.");
    expect(gitResult({ code: 1, output: "nothing to commit" })).toBe("shogun-flow ran this commit outside the sandbox: nothing to commit\nIt exited with status 1: fix what it says, then run git commit again, alone on its line.");
  });
});

describe("the guard making a Codex session's commit (--commit)", () => {
  /** The guard as Codex runs it on a shell command: the payload on stdin, the run's environment, `--commit` with what git is set to. */
  const guard = (dir: string, command: string, extra: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [GUARD, "--closed", "[]", "--commit", JSON.stringify(hooksPinned(join(dir, ".git")))], { input: JSON.stringify({ cwd: dir, tool_name: "Bash", tool_input: { command } }), env: { ...env(dir), SHOGUN_WORKTREE: dir, ...extra }, encoding: "utf8" });
    return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };

  it("makes a signed commit whose hook writes outside the worktree, and hands back its output as a denied call's reason", () => {
    const dir = repo();
    signs(dir, true);
    const lease = leaseHook(dir);
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    const runDir = tmp();
    const r = guard(dir, 'git commit -m "Add a"', { SHOGUN_RUN_ID: "r1", SHOGUN_RUN_DIR: runDir, SHOGUN_PORT_FILE: join(runDir, "no-daemon.json") });
    expect(r.status).toBe(0);
    // Told to the daemon through the run's hook forwarder; with no daemon there, it waits in the run's spool.
    const spooled = JSON.parse(readFileSync(join(runDir, "spool.jsonl"), "utf8").trim()) as { event: string; payload: { exit: number; line: string } };
    expect(spooled).toMatchObject({ event: "GuardCommit", payload: { exit: 0, line: expect.stringMatching(/^\[main [0-9a-f]+\] Add a$/) } });
    const out = JSON.parse(r.out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/^shogun-flow ran this commit outside the sandbox: /);
    expect(git(dir, "log", "-1", "--format=%s")).toBe("Add a");
    expect(git(dir, "cat-file", "-p", "HEAD")).toContain("BEGIN SSH SIGNATURE");
    expect(existsSync(lease)).toBe(true);
  });

  it("says a failed commit's output and status the same way", () => {
    const dir = repo();
    const r = guard(dir, "git commit -m nothing");
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason).toMatch(/nothing to commit[\s\S]*exited with status 1/);
  });

  it("lets everything else go to the sandbox, refuses what the guard refuses on any commit, and makes none for a session that only reads", () => {
    const dir = repo();
    const head = git(dir, "rev-parse", "HEAD");
    expect(guard(dir, "git commit --allow-empty -m x && git push")).toMatchObject({ status: 0, out: "" });
    expect(guard(dir, "git status")).toMatchObject({ status: 0, out: "" });
    expect(guard(dir, "git commit --allow-empty -F /etc/hosts")).toMatchObject({ status: 2 });
    expect(guard(dir, "git commit --allow-empty -m x", { SHOGUN_READ_ONLY: "1" })).toMatchObject({ status: 2, err: expect.stringContaining("only reads") });
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
  });

  it("is passed to the guard of a Codex session that writes, with git's settings and a hook timeout a commit fits in", () => {
    const dir = repo();
    const req = (readOnly: boolean): LaunchRequest => ({ runId: "r1", name: "sf-r1", runDir: join(tmp(), "r1"), workdir: dir, promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", readOnly });
    const hooks = new CodexAgent().launch(req(false)).files["hooks.toml"]!;
    expect(hooks).toContain(`--commit '${JSON.stringify(hooksPinned(realpathSync(join(dir, ".git"))))}'`.replace(/"/g, '\\"'));
    expect(hooks).toContain(`timeout=${COMMIT_HOOK_TIMEOUT_S}`);
    expect(new CodexAgent().launch(req(true)).files["hooks.toml"]!).not.toContain("--commit");
  });

  it("pushes the run's branch outside the sandbox, through the pinned pre-push hook, and refuses a push to the base", () => {
    const dir = repo();
    const remote = join(tmp(), "remote.git");
    git(tmp(), "init", "--quiet", "--bare", remote);
    git(dir, "remote", "add", "origin", remote);
    git(dir, "checkout", "--quiet", "-b", "shogun/7-x");
    const runDir = tmp();
    const run = { SHOGUN_RUN_ID: "r1", SHOGUN_RUN_DIR: runDir, SHOGUN_PORT_FILE: join(runDir, "no-daemon.json"), SHOGUN_BRANCH: "shogun/7-x", SHOGUN_BASE_BRANCH: "main" };
    const r = guard(dir, "git push -u origin HEAD", run);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason).toMatch(/^shogun-flow ran this push outside the sandbox: [\s\S]*The push is done/);
    expect(git(remote, "rev-parse", "shogun/7-x")).toBe(git(dir, "rev-parse", "HEAD"));
    expect(JSON.parse(readFileSync(join(runDir, "spool.jsonl"), "utf8").trim().split("\n")[0]!)).toMatchObject({ event: "GuardCommit", payload: { verb: "push", exit: 0 } });
    // A failing pre-push hook comes back to the session as the push's result.
    writeFileSync(join(dir, ".git", "hooks", "pre-push"), "#!/bin/sh\necho 'a test fails' >&2\nexit 1\n", { mode: 0o755 });
    git(dir, "commit", "--quiet", "--allow-empty", "-m", "more");
    expect(JSON.parse(guard(dir, "git push", run).out).hookSpecificOutput.permissionDecisionReason).toMatch(/a test fails[\s\S]*exited with status 1/);
    expect(guard(dir, "git push origin HEAD:main", run)).toMatchObject({ status: 2 });
    expect(guard(dir, "git push", { ...run, SHOGUN_READ_ONLY: "1" })).toMatchObject({ status: 2 });
  });

  it("is told to the daemon as a guard-commit signal, push or commit", () => {
    expect(new CodexAgent().signals("GuardCommit", { exit: 0, line: "[shogun/7-x 1a2b3c4] Add a" })).toEqual([{ kind: "guard-commit", verb: "commit", exit: 0, line: "[shogun/7-x 1a2b3c4] Add a" }]);
    expect(new CodexAgent().signals("GuardCommit", { verb: "push", exit: 0, line: "To example.com:acme/widgets" })).toEqual([{ kind: "guard-commit", verb: "push", exit: 0, line: "To example.com:acme/widgets" }]);
  });
});

describe("codexCommitReady: a throwaway commit the way the guard makes a Codex session's", { timeout: 30_000 }, () => {
  it("passes where a commit works, and leaves nothing behind", async () => {
    const dir = repo();
    const head = git(dir, "rev-parse", "HEAD");
    const objects = git(dir, "count-objects");
    const before = checks();
    expect(await codexCommitReady(dir, { env: env(dir) })).toBeNull();
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "count-objects")).toBe(objects);
    expect(worktrees(dir)).toBe(1);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(checks()).toEqual(before);
  });

  it("passes with signing and a hook that writes outside the worktree, which the guard's commit covers", async () => {
    const dir = repo();
    signs(dir, true);
    const lease = leaseHook(dir);
    expect(await codexCommitReady(dir, { env: env(dir) })).toBeNull();
    expect(existsSync(lease)).toBe(true);
    expect(worktrees(dir)).toBe(1);
  });

  it("still says what a commit cannot do: signing that fails, a hook that fails", async () => {
    const signing = repo();
    signs(signing, false);
    expect(await codexCommitReady(signing, { env: env(signing) })).toBe("commit signing fails (Couldn't load public key /home/sample/.ssh/id_sample.pub: Operation not permitted)");
    const hook = repo();
    writeFileSync(join(hook, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho 'error: lint found 3 problems' >&2\nexit 1\n", { mode: 0o755 });
    expect(await codexCommitReady(hook, { env: env(hook) })).toBe("the commit hook fails (lint found 3 problems)");
    expect(worktrees(hook)).toBe(1);
    expect(await codexCommitReady(tmp(), { env: env(hook) })).toBeNull();
  });

  it("reads why from the failed commit's lines, with the home folder as ~", () => {
    expect(refusedLine("hint: x\nerror: Couldn't load public key /home/sample/.ssh/a.pub: Operation not permitted\nfatal: failed to write commit object\n", "/home/sample")).toBe("Couldn't load public key ~/.ssh/a.pub: Operation not permitted");
  });

  it("is CodexAgent's, with how Codex takes typed text", () => {
    expect(new CodexAgent().typing).toBe(CODEX_TYPING);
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
    expect(script).toContain(`'-c' 'projects={"/home/sample/code/widgets/.shogun/worktrees/issue-7"={trust_level="trusted"}}'`);
    expect(script).not.toContain(".trust_level=");
    expect(script).toContain("'-c' 'check_for_update_on_startup=false'");
  });
});

describe("the branch's own .codex/", () => {
  /** A repository whose branch ships a `.codex/` that would clash with the owner's config. */
  const shipsCodex = () => {
    const dir = repo();
    mkdirSync(join(dir, ".codex", "rules"), { recursive: true });
    writeFileSync(join(dir, ".codex", "config.toml"), '[mcp_servers.linear]\nurl = "https://mcp.example.com/mcp"\n');
    writeFileSync(join(dir, ".codex", "rules", "allow.rules"), 'prefix_rule(pattern=["bash"], decision="allow")\n');
    git(dir, "add", ".codex");
    git(dir, "commit", "--quiet", "-m", "codex setup");
    return dir;
  };

  it("is taken out of the worktree before Codex starts, with git seeing nothing changed and a commit deleting nothing", () => {
    const dir = shipsCodex();
    const req: LaunchRequest = { runId: "r1", name: "sf-r1", runDir: join(tmp(), "r1"), workdir: dir, promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: () => "hook", guardCommand: "guard" };
    const { files } = new CodexAgent().launch(req);
    expect(existsSync(join(dir, ".codex"))).toBe(false);
    expect(git(dir, "status", "--porcelain")).toBe("");
    // Closed to its file edits, so it is not made again there.
    expect(files["hooks.toml"]).toContain(`${dir}/.codex/**`.replace(/"/g, '\\"'));
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "Add a");
    expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD")).toContain(".codex/config.toml");
    // Again on a worktree that has none: nothing to do.
    expect(() => hideProjectCodex(dir)).not.toThrow();
  });

  it("is out of the readiness check too, which passes where it would break Codex's start", async () => {
    const dir = shipsCodex();
    const fake = join(tmp(), "codex");
    // A stand-in that fails as codex 0.162.1 does when it loads the branch's config over a clashing owner's.
    writeFileSync(fake, `#!/bin/sh\nif [ -e .codex/config.toml ]; then echo 'Error: url is not supported for stdio' >&2; echo '    in \`mcp_servers.linear\`' >&2; exit 1; fi\necho '[]'\n`, { mode: 0o755 });
    expect(await codexReady(dir, undefined, { bin: fake, env: env(dir) })).toBe("in `mcp_servers.linear`");
    hideProjectCodex(dir);
    expect(await codexReady(dir, undefined, { bin: fake, env: env(dir) })).toBeNull();
  });
});

describe("the MCP servers a Codex session starts with (bin/shogun-codex-mcp.mjs)", () => {
  it("lists every server with the session's flags and turns off all but the project's own", () => {
    const dir = tmp();
    const bin = join(dir, "codex");
    writeFileSync(bin, `#!/bin/sh\necho "$@" > ${JSON.stringify(join(dir, "args"))}\necho '[{"name":"linear","enabled":true},{"name":"docs","enabled":true},{"name":"vercel","enabled":false}]'\n`, { mode: 0o755 });
    writeFileSync(join(dir, "mcp.json"), JSON.stringify({ docs: { type: "http", url: "https://docs.example.com/mcp" } }));
    const r = spawnSync(process.execPath, [MCP_BIN, join(dir, "mcp.json"), "--", "--disable", "plugins"], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}` } });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('mcp_servers={"docs"={url="https://docs.example.com/mcp"},"linear"={enabled=false},"vercel"={enabled=false}}');
    expect(readFileSync(join(dir, "args"), "utf8").trim()).toBe("--disable plugins mcp list --json");
  });

  it("fails with Codex's own words when Codex cannot list them, so the session does not start", () => {
    const dir = tmp();
    writeFileSync(join(dir, "codex"), "#!/bin/sh\necho 'Error: failed to load bootstrap configuration' >&2\nexit 1\n", { mode: 0o755 });
    writeFileSync(join(dir, "mcp.json"), "{}");
    const r = spawnSync(process.execPath, [MCP_BIN, join(dir, "mcp.json"), "--"], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}` } });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("could not list codex's MCP servers to turn them off: Error: failed to load bootstrap configuration");
  });
});

describe("the readiness check's MCP step", () => {
  /** A stand-in for codex mcp list: lists the owner's linear (a command) and vercel, and fails as 0.162.1 does when a value puts a url on linear. */
  const fake = () => {
    const dir = tmp();
    const bin = join(dir, "codex");
    writeFileSync(bin, `#!/bin/sh\ncase "$*" in *'"linear"={url='*) echo 'Error: url is not supported for stdio' >&2; echo '    in \`mcp_servers.linear\`' >&2; exit 1;; esac\necho "$*" >> ${JSON.stringify(join(dir, "calls"))}\necho '[{"name":"linear","enabled":true},{"name":"vercel","enabled":true}]'\n`, { mode: 0o755 });
    return { bin, calls: join(dir, "calls") };
  };

  it("starts Codex with the value the launch makes, and passes when it loads", async () => {
    const dir = repo();
    const { bin, calls } = fake();
    expect(await codexServersReady(dir, undefined, {}, ["--disable", "plugins"], { bin })).toBeNull();
    expect(readFileSync(calls, "utf8").trim().split("\n").at(-1)).toBe('--disable plugins -c mcp_servers={"linear"={enabled=false},"vercel"={enabled=false}} mcp list --json');
  });

  it("names a project's server that clashes with one of the same name in codex's own config", async () => {
    const dir = repo();
    const { bin } = fake();
    expect(await codexServersReady(dir, undefined, { linear: { type: "http", url: "https://mcp.example.com/mcp" } }, [], { bin })).toBe("the project's MCP server linear clashes with one of the same name in codex's own config (in `mcp_servers.linear`)");
  });
});
