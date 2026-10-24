// Codex as a builder: the git commit the guard makes for a session outside the sandbox (`--commit`:
// `loneGit`, `runCommit`), whether a session can commit in a checkout (`codexCommitReady`, the
// readiness check's second half), how text typed into its input is submitted (`codexUnsent`,
// `typedText`), and the folder it trusts (`trustConfig`).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

/**
 * The guard as Codex runs it on a shell command: the payload on stdin, the run's environment, `--commit` with what git is set to
 * (`gitDir`: the repository's git folder, the checkout's own unless said). Without `--commit` (`commit: false`), as a Claude Code session's guard.
 */
const guard = (dir: string, command: string, extra: Record<string, string> = {}, o: { gitDir?: string; commit?: boolean } = {}) => {
  const flags = o.commit === false ? [] : ["--commit", JSON.stringify(hooksPinned(o.gitDir ?? join(dir, ".git")))];
  const r = spawnSync(process.execPath, [GUARD, "--closed", "[]", ...flags], { input: JSON.stringify({ cwd: dir, tool_name: "Bash", tool_input: { command } }), env: { ...env(dir), SHOGUN_WORKTREE: dir, ...extra }, encoding: "utf8" });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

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
      "git -C a -C b commit -m x",
      "git -C commit -m x",
      "git --git-dir=sub/.git commit -m x",
      "git -c user.name=x -C sub commit -m x",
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

  it("takes one -C <path> before the verb out of git's arguments, as the folder to make it in", () => {
    expect(loneGit("git -C vendor/plugin commit -m x")).toEqual({ args: ["commit", "-m", "x"], verb: "commit", dir: "vendor/plugin" });
    expect(loneGit("git -C /elsewhere commit -m x")).toEqual({ args: ["commit", "-m", "x"], verb: "commit", dir: "/elsewhere" });
    expect(loneGit("git --no-pager -C 'vendor/my plugin' push origin HEAD")).toEqual({ args: ["--no-pager", "push", "origin", "HEAD"], verb: "push", dir: "vendor/my plugin" });
    expect(loneGit("git -C ~/plugin commit -m x")).toMatchObject({ why: expect.stringContaining("~") });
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
    expect(new CodexAgent().signals("GuardCommit", { exit: 0, line: "[detached HEAD 5d6e7f8] Fix the plugin", dir: "vendor/plugin" })).toEqual([{ kind: "guard-commit", verb: "commit", exit: 0, line: "[detached HEAD 5d6e7f8] Fix the plugin", dir: "vendor/plugin" }]);
  });
});

describe("the guard making a Codex session's commit in a submodule of its worktree (git -C)", { timeout: 30_000 }, () => {
  const BRANCH = "shogun/7-fix-the-plugin";

  /** A script that leaves a mark when it runs: what the submodule's own hooks and config would run if git read them. */
  const marker = (name: string) => {
    const mark = join(tmp(), `${name}-ran`);
    const script = join(tmp(), name);
    writeFileSync(script, `#!/bin/sh\ndate > "${mark}"\ncat\n`, { mode: 0o755 });
    return { mark, script };
  };

  /**
   * A plugin repository, and a parent with it as a submodule; a linked worktree of the parent on the run's branch, with the
   * submodule set up, its git folder under the worktree's own folder's `modules/`. The submodule's own git folder carries a
   * pre-commit and a pre-push hook, a gpg.program, signing on and a clean filter, none of which may run.
   */
  const fixture = () => {
    const plugin = join(tmp(), "plugin");
    mkdirSync(plugin);
    git(plugin, "init", "--quiet", "-b", "main");
    git(plugin, "config", "user.name", "Sam Lee");
    git(plugin, "config", "user.email", "sam@example.com");
    writeFileSync(join(plugin, "index.js"), "export const a = 1;\n");
    git(plugin, "add", "index.js");
    git(plugin, "commit", "--quiet", "-m", "first");
    const parent = repo();
    git(parent, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", plugin, "vendor/plugin");
    git(parent, "commit", "--quiet", "-m", "Add the plugin");
    const wt = join(tmp(), "issue-7");
    git(parent, "worktree", "add", "--quiet", "-b", BRANCH, wt);
    git(wt, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "--quiet");
    const sub = join(wt, "vendor", "plugin");
    const subGit = join(parent, ".git", "worktrees", "issue-7", "modules", "vendor", "plugin");
    expect(realpathSync(join(sub, readFileSync(join(sub, ".git"), "utf8").replace(/^gitdir: /, "").trim()))).toBe(subGit);
    const hook = marker("pre-commit");
    const prePush = marker("pre-push");
    const signer = marker("gpg");
    const filter = marker("clean");
    writeFileSync(join(subGit, "hooks", "pre-commit"), `#!/bin/sh\n"${hook.script}" </dev/null\n`, { mode: 0o755 });
    writeFileSync(join(subGit, "hooks", "pre-push"), `#!/bin/sh\n"${prePush.script}" </dev/null\n`, { mode: 0o755 });
    git(sub, "config", "commit.gpgsign", "true");
    git(sub, "config", "gpg.program", signer.script);
    git(sub, "config", "filter.mark.clean", filter.script);
    const runDir = tmp();
    const run = { SHOGUN_RUN_ID: "r1", SHOGUN_RUN_DIR: runDir, SHOGUN_PORT_FILE: join(runDir, "no-daemon.json"), SHOGUN_BRANCH: BRANCH, SHOGUN_BASE_BRANCH: "main" };
    const at = (command: string, extra: Record<string, string> = {}, o: { commit?: boolean } = {}) => guard(wt, command, { ...run, ...extra }, { gitDir: join(parent, ".git"), ...o });
    const heads = () => [git(wt, "rev-parse", "HEAD"), git(sub, "rev-parse", "HEAD")];
    return { plugin, parent, wt, sub, subGit, runDir, run, at, heads, marks: [hook.mark, prePush.mark, signer.mark, filter.mark] };
  };

  /** A change staged in the submodule, then a tracked file touched under a filter its own config names, so a commit reading that config would run it. */
  const stage = (sub: string, n: number) => {
    writeFileSync(join(sub, `fix-${n}.js`), `export const fix = ${n};\n`);
    git(sub, "add", `fix-${n}.js`);
    writeFileSync(join(sub, ".gitattributes"), "index.js filter=mark\n");
    writeFileSync(join(sub, "index.js"), "export const a = 1;\n");
  };

  const reason = (r: { out: string }) => (JSON.parse(r.out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;

  it("makes the commit in the submodule through a git folder of its own, signing as the worktree's and running none of the submodule's hooks or config", () => {
    const { parent, wt, sub, runDir, at, marks } = fixture();
    const top = git(wt, "rev-parse", "HEAD");
    const before = git(sub, "rev-parse", "HEAD");
    stage(sub, 1);
    const r = at('git -C vendor/plugin commit -m "Fix the plugin"');
    expect(r).toMatchObject({ status: 0 });
    expect(reason(r).permissionDecision).toBe("deny");
    expect(reason(r).permissionDecisionReason).toMatch(/^shogun-flow ran this commit outside the sandbox: /);
    expect(reason(r).permissionDecisionReason).toContain("The commit is made in vendor/plugin");
    expect(reason(r).permissionDecisionReason).toContain("run git add vendor/plugin, then git commit alone on its line");
    // Detached, as a submodule is checked out: HEAD moved, with the reflog git keeps for a commit.
    expect(git(sub, "log", "-1", "--format=%s %an")).toBe("Fix the plugin Alex Rivera");
    expect(git(sub, "rev-parse", "HEAD^")).toBe(before);
    expect(git(sub, "log", "-g", "-1", "--format=%gs", "HEAD")).toBe("commit: Fix the plugin");
    expect(git(sub, "cat-file", "-p", "HEAD")).not.toContain("SIGNATURE");
    expect(git(wt, "rev-parse", "HEAD")).toBe(top);
    expect(JSON.parse(readFileSync(join(runDir, "spool.jsonl"), "utf8").trim())).toMatchObject({ event: "GuardCommit", payload: { verb: "commit", exit: 0, dir: "vendor/plugin" } });
    for (const mark of marks) expect(existsSync(mark), mark).toBe(false);
    // On a branch, with signing set in the repository's own config: the branch moves, and the commit is signed.
    // The filter's attributes out first: the test's own git reads the submodule's config.
    rmSync(join(sub, ".gitattributes"));
    signs(parent, true);
    git(sub, "checkout", "--quiet", "-b", BRANCH);
    stage(sub, 2);
    const signed = at("git -C vendor/plugin commit -m 'Fix it again'");
    expect(reason(signed).permissionDecisionReason).toMatch(/do not run it again/);
    expect(git(sub, "log", "-1", "--format=%s", BRANCH)).toBe("Fix it again");
    expect(git(sub, "symbolic-ref", "HEAD")).toBe(`refs/heads/${BRANCH}`);
    expect(git(sub, "cat-file", "-p", "HEAD")).toContain("BEGIN SSH SIGNATURE");
    expect(git(sub, "log", "-g", "-1", "--format=%gs", BRANCH)).toBe("commit: Fix it again");
    for (const mark of marks) expect(existsSync(mark), mark).toBe(false);
    expect(readdirSync(runDir)).toEqual(["spool.jsonl"]);
    // As the result says, the worktree records it once added by name.
    git(wt, "add", "vendor/plugin");
    expect(git(wt, "ls-files", "--stage", "vendor/plugin")).toContain(git(sub, "rev-parse", "HEAD"));
  });

  it("refuses a folder that is not a submodule of the worktree, a git folder anywhere but the worktree's own, and a commit with no run folder", () => {
    const { parent, wt, sub, at, heads } = fixture();
    stage(sub, 1);
    const outside = join(dirname(wt), "outside");
    mkdirSync(outside);
    git(outside, "init", "--quiet", "-b", "main");
    git(outside, "-c", "user.name=Sam Lee", "-c", "user.email=sam@example.com", "commit", "--quiet", "--allow-empty", "-m", "first");
    const nested = join(wt, "scratch");
    mkdirSync(nested);
    git(nested, "init", "--quiet", "-b", "main");
    const was = heads();
    const refused = (command: string, extra: Record<string, string> = {}) => {
      const r = at(command, extra);
      expect(r, command).toMatchObject({ status: 2, out: "" });
      return r.err;
    };
    expect(refused("git -C ../outside commit --allow-empty -m x")).toContain("only a submodule of the worktree");
    expect(refused(`git -C ${outside} commit --allow-empty -m x`)).toContain("only a submodule of the worktree");
    expect(refused("git -C scratch commit --allow-empty -m x")).toContain("only a submodule of the worktree");
    expect(refused("git -C vendor/plugin commit -m x", { SHOGUN_RUN_DIR: "" })).toContain("no run folder");
    // A .git file pointing at the main checkout's clone of the submodule, or at another repository.
    const dotGit = readFileSync(join(sub, ".git"), "utf8");
    for (const elsewhere of [join(parent, ".git", "modules", "vendor", "plugin"), join(outside, ".git")]) {
      expect(existsSync(elsewhere)).toBe(true);
      writeFileSync(join(sub, ".git"), `gitdir: ${elsewhere}\n`);
      expect(refused("git -C vendor/plugin commit -m x")).toContain("only a submodule of the worktree");
    }
    writeFileSync(join(sub, ".git"), dotGit);
    expect(heads()).toEqual(was);
    expect(git(outside, "log", "--format=%s")).toBe("first");
    // cd into it is answered with the -C form; a Claude Code session's guard, without --commit, refuses -C as it did.
    expect(refused("cd vendor/plugin && git commit -m x")).toContain("git -C vendor/plugin commit");
    expect(at("git -C vendor/plugin commit -m x", {}, { commit: false })).toMatchObject({ status: 2 });
    expect(heads()).toEqual(was);
  });

  it("pushes the submodule's HEAD to the run's branch at the url the repository's config names, and refuses any other branch", () => {
    const { parent, sub, at, runDir, marks } = fixture();
    const named = join(tmp(), "plugin.git");
    const decoy = join(tmp(), "decoy.git");
    for (const bare of [named, decoy]) git(tmp(), "init", "--quiet", "--bare", bare);
    git(parent, "config", "submodule.vendor/plugin.url", named);
    git(sub, "config", "remote.origin.url", decoy);
    stage(sub, 1);
    expect(at('git -C vendor/plugin commit -m "Fix the plugin"')).toMatchObject({ status: 0 });
    const r = at(`git -C vendor/plugin push -u origin HEAD:${BRANCH}`);
    expect(r).toMatchObject({ status: 0 });
    expect(reason(r).permissionDecisionReason).toMatch(/^shogun-flow ran this push outside the sandbox: [\s\S]*The push is done from vendor\/plugin/);
    expect(git(named, "rev-parse", BRANCH)).toBe(git(sub, "rev-parse", "HEAD"));
    expect(git(decoy, "for-each-ref")).toBe("");
    expect(readFileSync(join(runDir, "spool.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).payload)).toContainEqual(expect.objectContaining({ verb: "push", exit: 0, dir: "vendor/plugin" }));
    for (const command of ["git -C vendor/plugin push origin HEAD:main", "git -C vendor/plugin push origin HEAD:other", "git -C vendor/plugin push origin main", `git -C vendor/plugin push ${decoy} HEAD:${BRANCH}`, "git -C vendor/plugin push --force-with-lease origin HEAD"])
      expect(at(command), command).toMatchObject({ status: 2 });
    expect(at("git -C vendor/plugin push", { SHOGUN_BRANCH: "" })).toMatchObject({ status: 2 });
    git(parent, "config", "--unset", "submodule.vendor/plugin.url");
    expect(at("git -C vendor/plugin push").err).toContain("the repository's config names no url for the submodule vendor/plugin: run git submodule init in your own checkout");
    for (const mark of marks) expect(existsSync(mark), mark).toBe(false);
    expect(readdirSync(runDir)).toEqual(["spool.jsonl"]);
  });

  it("makes a lone commit and push from inside the submodule in the submodule itself, with the repository's hooks and none of the submodule's", () => {
    const { plugin, parent, wt, sub, subGit, runDir, run, marks } = fixture();
    const config = join(subGit, "config");
    const odd = readFileSync(config, "utf8");
    // As the daemon checks a submodule out (#448): nothing in its config but what git writes there.
    for (const key of ["commit.gpgsign", "gpg.program", "filter.mark.clean"]) git(sub, "config", "--unset", key);
    const clean = readFileSync(config, "utf8");
    const identity = { GIT_AUTHOR_NAME: "Alex Rivera", GIT_AUTHOR_EMAIL: "alex@example.com", GIT_COMMITTER_NAME: "Alex Rivera", GIT_COMMITTER_EMAIL: "alex@example.com" };
    const inSub = (command: string) => guard(sub, command, { ...run, ...identity, SHOGUN_WORKTREE: wt }, { gitDir: join(parent, ".git") });
    // The repository's own pre-commit hook runs, as on every commit the guard makes; the submodule's never does.
    const ours = join(tmp(), "ours-ran");
    writeFileSync(join(parent, ".git", "hooks", "pre-commit"), `#!/bin/sh\ndate > "${ours}"\n`, { mode: 0o755 });
    const before = git(sub, "rev-parse", "HEAD");
    // As the builder does: the run's branch first, so its push can name it from HEAD.
    git(sub, "switch", "--quiet", "-c", BRANCH);
    writeFileSync(join(sub, "fix.js"), "export const fix = 1;\n");
    git(sub, "add", "fix.js");
    const r = inSub('git commit -m "Fix the plugin"');
    expect(r).toMatchObject({ status: 0 });
    expect(reason(r).permissionDecisionReason).toMatch(/^shogun-flow ran this commit outside the sandbox: [\s\S]*The commit is made: this is the command's own result/);
    expect(git(sub, "log", "-1", "--format=%s %an")).toBe("Fix the plugin Alex Rivera");
    expect(git(sub, "rev-parse", "HEAD^")).toBe(before);
    expect(existsSync(ours)).toBe(true);
    // The push names the run's branch outright, and goes to the submodule's origin.
    for (const command of ["git push", "git push origin HEAD", `git push origin HEAD:main`]) expect(inSub(command), command).toMatchObject({ status: 2, out: "" });
    const p = inSub(`git push origin HEAD:${BRANCH}`);
    expect(p).toMatchObject({ status: 0 });
    expect(reason(p).permissionDecisionReason).toContain("The push is done");
    expect(git(plugin, "rev-parse", BRANCH)).toBe(git(sub, "rev-parse", "HEAD"));
    expect(readFileSync(join(runDir, "spool.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).payload)).toEqual([expect.objectContaining({ verb: "commit", exit: 0, dir: "vendor/plugin" }), expect.objectContaining({ verb: "push", exit: 0, dir: "vendor/plugin" })]);
    for (const mark of marks) expect(existsSync(mark), mark).toBe(false);
    // A config holding what git does not write there makes nothing.
    writeFileSync(config, odd);
    const head = git(sub, "rev-parse", "HEAD");
    expect(inSub("git commit --allow-empty -m again")).toMatchObject({ status: 2, err: expect.stringContaining("the submodule vendor/plugin has commit.gpgsign in its git config") });
    expect(git(sub, "rev-parse", "HEAD")).toBe(head);
    writeFileSync(config, clean);
    for (const mark of marks) expect(existsSync(mark), mark).toBe(false);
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
