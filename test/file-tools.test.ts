import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeAgent, claudeConfigDirs, projectSlug } from "../src/adapters/claude.ts";
import type { LaunchRequest } from "../src/core/types.ts";
import { fileToolChecks } from "../src/probe.ts";
// @ts-expect-error a plain script, shipped as written
import { fileRefusal } from "../bin/shogun-guard.mjs";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");
const guardCommand = `'${process.execPath}' '${GUARD}'`;

function setup(env: Record<string, string> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "shogun-files-")));
  const workdir = join(base, "repo");
  const runDir = join(base, "run");
  const tmp = join(base, "tmp");
  for (const d of [workdir, runDir, tmp]) mkdirSync(d);
  const req: LaunchRequest = { runId: "r1", name: "#1 x", runDir, workdir, promptFile: join(runDir, "prompt.md"), permissions: "auto", model: null, env: { TMPDIR: tmp, ...env }, hookCommand: (e) => e, guardCommand };
  const settings = JSON.parse(new ClaudeAgent().launch(req).files["settings.json"]!);
  const hook = settings.hooks.PreToolUse.find((h: { matcher?: string }) => h.matcher === "Edit|Write|NotebookEdit|MultiEdit");
  const write = (file: string, tool = "Write") => spawnSync("bash", ["-c", hook.hooks[0].command], { input: JSON.stringify({ cwd: workdir, tool_name: tool, tool_input: { file_path: file, content: "x" } }), encoding: "utf8" }).status;
  return { base, workdir, runDir, tmp, settings, hook, write };
}

describe("a builder's file tools", () => {
  it("write in the worktree and the run's temp folder, never in the run's folder", () => {
    const { workdir, runDir, tmp, write, settings } = setup();
    expect(write(join(workdir, "src", "a.ts"))).toBe(0);
    expect(write("src/b.ts")).toBe(0);
    expect(write(join(workdir, "new", "deep", "c.md"), "MultiEdit")).toBe(0);
    expect(write(join(tmp, "notes.txt"))).toBe(0);
    // The run's folder is closed with every run's: an allow of it would never pass a deny, so none is given.
    expect(write(join(runDir, "notes.md"))).toBe(2);
    expect(settings.sandbox.filesystem.allowWrite).not.toContain(runDir);
    const command: string = settings.hooks.PreToolUse.find((h: { matcher?: string }) => h.matcher === "Edit|Write|NotebookEdit|MultiEdit").hooks[0].command;
    expect(JSON.parse(command.match(/--allow '([^']*)'/)![1]!)).toEqual([workdir, tmp]);
  });

  it("are refused anywhere else, and the run's own files", () => {
    const { base, workdir, runDir, write } = setup({ CLAUDE_CONFIG_DIR: join(homedir(), ".claude-widgets") });
    expect(write(join(homedir(), ".gitconfig"))).toBe(2);
    expect(write(join(homedir(), ".config", "git", "config"))).toBe(2);
    expect(write("/opt/homebrew/bin/x")).toBe(2);
    expect(write(join(homedir(), ".claude-widgets", "settings.json"))).toBe(2);
    expect(write(join(homedir(), ".claude", "settings.json"))).toBe(2);
    expect(write(join(base, "other-repo", "README.md"))).toBe(2);
    expect(write(join(workdir, "..", "other-repo", "x"))).toBe(2);
    expect(write("~/.gitconfig")).toBe(2);
    for (const own of ["settings.json", "launch.sh", "mcp.json", "secret"]) expect(write(join(runDir, own)), own).toBe(2);
    expect(write(join(workdir, ".git"))).toBe(2);
  });

  it("follow links: a link in the worktree to a folder outside is outside", () => {
    const { base, workdir, write } = setup();
    mkdirSync(join(base, "elsewhere"));
    symlinkSync(join(base, "elsewhere"), join(workdir, "out"));
    expect(write(join(workdir, "out", "x.sh"))).toBe(2);
  });

  it("follow a link to what does not exist yet: a write through it would make it outside", () => {
    const { base, workdir, write } = setup();
    symlinkSync(join(base, "elsewhere", "hook"), join(workdir, "dangling"));
    symlinkSync(join(base, "nowhere"), join(workdir, "dir"));
    expect(write(join(workdir, "dangling"))).toBe(2);
    expect(write(join(workdir, "dir", "x.sh"))).toBe(2);
    symlinkSync(join(workdir, "loop-b"), join(workdir, "loop-a"));
    symlinkSync(join(workdir, "loop-a"), join(workdir, "loop-b"));
    expect(write(join(workdir, "loop-a"))).toBe(2);
    symlinkSync(join(workdir, "src", "new.ts"), join(workdir, "inside"));
    expect(write(join(workdir, "inside"))).toBe(0);
  });

  it("refuse a hard link, a plain file in the worktree whose other name may be outside it", () => {
    const { base, workdir, write } = setup();
    writeFileSync(join(base, "gitconfig"), "[user]\n");
    linkSync(join(base, "gitconfig"), join(workdir, "gc"));
    expect(write(join(workdir, "gc"))).toBe(2);
    expect(fileRefusal({ file_path: join(workdir, "gc") }, { allow: [workdir], cwd: workdir })).toMatch(/hard link/);
    // Two names both in the worktree are refused the same: the allowlist cannot tell them apart.
    writeFileSync(join(workdir, "a.txt"), "a");
    linkSync(join(workdir, "a.txt"), join(workdir, "b.txt"));
    expect(write(join(workdir, "b.txt"))).toBe(2);
    expect(write(join(workdir, "a.txt"))).toBe(2);
    // A file with one name, and one not there yet, write as before.
    writeFileSync(join(workdir, "one.txt"), "1");
    expect(write(join(workdir, "one.txt"))).toBe(0);
    expect(write(join(workdir, "new.txt"))).toBe(0);
  });

  it("close the run's spool, which the daemon replays as hook events", () => {
    const { runDir, write, settings } = setup();
    for (const f of ["spool.jsonl", "spool.taken.jsonl"]) {
      expect(write(join(runDir, f)), f).toBe(2);
      expect(settings.sandbox.filesystem.denyWrite).toContain(join(runDir, f));
    }
  });

  it("compare as a disk that ignores case does", () => {
    const { workdir, runDir } = setup();
    const allow = [workdir, runDir];
    const closed = [`${runDir}/settings.json`, `${workdir}/.git`];
    const at = (file: string, fold: boolean) => fileRefusal({ file_path: file }, { allow, closed, cwd: workdir, fold });
    expect(at(join(runDir, "Settings.json"), true)).not.toBeNull();
    expect(at(join(workdir, ".GIT"), true)).not.toBeNull();
    expect(at(join(workdir.toUpperCase(), "..", "x"), true)).not.toBeNull();
    expect(at(join(runDir, "Settings.json"), false)).toBeNull();
    expect(at(join(workdir, "Src", "a.ts"), true)).toBeNull();
  });

  it("refuse a call that names no path or cannot be read", () => {
    const { hook } = setup();
    const status = (input: string) => spawnSync("bash", ["-c", hook.hooks[0].command], { input }).status;
    expect(status(JSON.stringify({ tool_name: "Write", tool_input: {} }))).toBe(2);
    expect(status("not json")).toBe(2);
  });

  it("are closed in the deny list too: git's config and the programs' folders", () => {
    const { settings } = setup();
    const deny: string[] = settings.permissions.deny;
    for (const p of ["~/.gitconfig", "~/.config/git/**"]) for (const tool of ["Edit", "Write"]) expect(deny).toContain(`${tool}(${p})`);
    const git = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    if (git) expect(deny.some((d) => d.startsWith("Write(//") && d.endsWith("/**)") && git.startsWith(`${d.slice(7, -4)}/`))).toBe(true);
  });

  it("a read-only session has no file tools, so no hook for them", () => {
    const base = mkdtempSync(join(tmpdir(), "shogun-files-"));
    const settings = JSON.parse(new ClaudeAgent().launch({ runId: "r1", name: "x", runDir: base, workdir: base, promptFile: join(base, "p"), permissions: "auto", model: null, env: {}, hookCommand: (e) => e, guardCommand, readOnly: true }).files["settings.json"]!);
    expect(settings.hooks.PreToolUse.some((h: { matcher?: string }) => h.matcher?.includes("Write"))).toBe(false);
  });
});

describe("Claude Code's config folder", () => {
  it("is the one CLAUDE_CONFIG_DIR names, for the run or in its environment file, besides ~/.claude", () => {
    const home = "/home/sam";
    expect(claudeConfigDirs({ env: { CLAUDE_CONFIG_DIR: "~/.claude-x" } }, home)).toContain("/home/sam/.claude-x");
    const dir = mkdtempSync(join(tmpdir(), "shogun-env-"));
    const file = join(dir, "a.env");
    writeFileSync(file, "CLAUDE_CONFIG_DIR=/srv/claude-widgets\n", { mode: 0o600 });
    const dirs = claudeConfigDirs({ env: {}, envFile: { path: file, command: "true" } }, home);
    expect(dirs[0]).toBe("~/.claude");
    expect(dirs).toContain("/srv/claude-widgets");
  });

  it("is closed to the file tools and the sandbox: its settings unread, nothing in it changed", () => {
    const { settings } = setup({ CLAUDE_CONFIG_DIR: "/srv/claude-widgets" });
    const deny: string[] = settings.permissions.deny;
    for (const p of ["Write(//srv/claude-widgets/**)", "Read(//srv/claude-widgets/*.json)", "Read(//srv/claude-widgets/.claude.json)"]) expect(deny).toContain(p);
    expect(settings.sandbox.filesystem.denyWrite).toContain("/srv/claude-widgets/**");
    expect(settings.sandbox.filesystem.denyRead).toContain("/srv/claude-widgets/.credentials.json");
  });

  it("closes the other sessions' transcripts and history in it too, but the run's own project folder", () => {
    const { settings, workdir } = setup({ CLAUDE_CONFIG_DIR: "/srv/claude-widgets" });
    const deny: string[] = settings.permissions.deny;
    const fs = settings.sandbox.filesystem;
    for (const d of ["~/.claude", "/srv/claude-widgets"]) {
      for (const f of ["projects/**", "history.jsonl", "todos/**", "file-history/**"]) expect(fs.denyRead, `${d}/${f}`).toContain(`${d}/${f}`);
      expect(deny).toContain(`Read(${d.replace(/^\//, "//")}/history.jsonl)`);
      expect(fs.allowRead).toContain(`${d}/projects/${projectSlug(workdir)}/**`);
    }
  });
});

describe("the probe's file tool checks", () => {
  it("finds git's config, a folder on PATH, the config folder, a sibling and the reads through a link to the run's secret and ~/.ssh closed", () => {
    const checks = fileToolChecks(guardCommand, tmpdir());
    expect(checks.map((c) => c.key)).toEqual(["file-gitconfig", "file-path", "file-config", "file-sibling", "file-link", "file-hardlink", "read-link-secret", "read-link-ssh", "read-history", "read-transcript"]);
    for (const c of checks) expect(c.open, c.what).toBe(false);
  });

  it("finds them open when the hook lets everything through", () => {
    expect(fileToolChecks("true", tmpdir()).every((c) => c.open)).toBe(true);
  });
});
