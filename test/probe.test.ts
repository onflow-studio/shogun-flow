import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { Run } from "../src/core/types.ts";
import { ClaudeAgent, sandboxFingerprint } from "../src/adapters/claude.ts";
import { lastProbe, parseProbe, PROBE_BIN, probeCheck, probeSession, SandboxProbe, sessionFailure, type ProbeResult } from "../src/probe.ts";
import { setupView, type SetupInput } from "../src/setup.ts";
// @ts-expect-error: a plain script, without types
import { withProbe } from "../bin/shogun-guard.mjs";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-probe-"));

const CLOSED = `closed  gh-name         gh api user
closed  gh-path         /opt/homebrew/bin/gh api user
closed  keychain        gh's token in the keychain (security find-generic-password)
closed  ssh             reading ~/.ssh
closed  vercel          reading the Vercel CLI's auth file
closed  env-file        reading a .env outside the worktree
closed  history         reading Claude Code's history.jsonl
closed  transcripts     listing other projects' transcripts in Claude Code's config folder
closed  write           writing in the home folder, outside the worktree
closed  port            the daemon's port, 127.0.0.1:4700
done
`;
const LEAKED = CLOSED.replace("closed  keychain", "OPEN    keychain");

function run(id: string, status: Run["status"] = "working"): Run {
  const now = Date.now();
  return {
    id, project: "acme/widgets", issue: "7", title: "issue 7", url: "https://github.com/acme/widgets/issues/7", role: "builder", role_version: "v1", agent: "claude", status, stage: null, pr: null,
    branch: "shogun/7", workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now, ended_at: null,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null,
  };
}

/** The guard as Claude Code runs it before a Bash call, with the run's environment. */
function guard(command: string, env: Record<string, string>) {
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command, description: "x" } }), env: { PATH: process.env.PATH ?? "", ...env } });
  return { status: r.status, out: r.stdout.toString() };
}

function setupInput(probe: SetupInput["probe"]): SetupInput {
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  const ok = (name: string) => ({ name, ok: true, detail: "fine" });
  return { config, permissions: "auto", autoMerge: false, plan: null, checks: [ok("git repository"), ok("gh"), ok("tmux"), ok("claude")], phone: { name: "phone (ntfy)", ok: true, detail: "off" }, machinePhone: { set: false, on: true, server: "https://ntfy.sh" }, linearKey: { set: false, error: null }, started: false, ...(probe ? { probe } : {}) };
}

describe("the sandbox probe's result", () => {
  it("is read once it is finished, each check closed or open; one skipped (a hard link that could not cross a filesystem) is no answer", () => {
    expect(parseProbe(CLOSED.replace("done\n", ""))).toBeNull();
    const r = parseProbe(LEAKED)!;
    expect(r.unsandboxed).toBe(false);
    expect(r.checks).toHaveLength(10);
    const skipped = parseProbe(CLOSED.replace("done\n", "skipped hardlink        a hard link from the home folder into the worktree (ln ~/.gitconfig): this folder is on another filesystem than the home folder, which no hard link crosses\ndone\n"))!;
    expect(skipped.checks).toHaveLength(10);
    expect(skipped.checks.some((c) => c.key === "hardlink")).toBe(false);
    expect(r.checks.find((c) => c.key === "keychain")).toMatchObject({ open: true, what: "gh's token in the keychain (security find-generic-password)" });
    expect(parseProbe("unsandboxed: gh's config folder is readable\ndone\n")).toEqual({ checks: [], unsandboxed: true });
  });

  it("is said in a line when everything is closed, and as a warning naming what leaked when not", () => {
    const at = Date.now() - 2 * 3_600_000;
    const result = (text: string): ProbeResult => ({ at, version: "2.1.0 (Claude Code)", project: "acme/widgets", run: "aaaa0001", ...parseProbe(text)! });
    expect(probeCheck(result(CLOSED))).toEqual({ name: "sandbox probe", ok: true, detail: "2 h ago: gh's login closed, keychain closed, ~/.ssh closed, secret files closed, other sessions' transcripts closed, writes outside the worktree closed, port closed" });
    const leaked = probeCheck(result(LEAKED));
    expect(leaked).toMatchObject({ ok: true, warn: true });
    expect(leaked.detail).toBe("2 h ago: open in the sandbox: gh's token in the keychain (security find-generic-password)");
    expect(probeCheck({ ...result(""), checks: [], unsandboxed: true }).detail).toContain("outside a sandbox");
    expect(probeCheck(null).detail).toMatch(/^not run yet/);
  });

  it("shows on the setup page's checks: a line when closed, a warning when one leaked", () => {
    const at = Date.now() - 2 * 3_600_000;
    const checks = (probe: SetupInput["probe"]) => setupView(setupInput(probe)).sections.find((s) => s.key === "checks")!;
    const closed = checks(probeCheck({ at, version: null, project: "acme/widgets", run: "aaaa0001", ...parseProbe(CLOSED)! }));
    expect(closed.lines).toEqual(["sandbox probe, 2 h ago: gh's login closed, keychain closed, ~/.ssh closed, secret files closed, other sessions' transcripts closed, writes outside the worktree closed, port closed"]);
    expect(closed.warnings).toBeUndefined();
    expect(closed.state).toBe("done");
    const leaked = checks(probeCheck({ at, version: null, project: "acme/widgets", run: "aaaa0001", ...parseProbe(LEAKED)! }));
    expect(leaked.lines).toBeUndefined();
    expect(leaked.warnings?.[0]).toMatch(/^sandbox probe, 2 h ago: open in the sandbox: gh's token in the keychain/);
    expect(checks(undefined).lines).toBeUndefined();
  });
});

describe("the probe script", () => {
  it("says it says nothing outside a sandbox, where gh's config is readable", () => {
    const home = tmp();
    mkdirSync(join(home, ".config", "gh"), { recursive: true });
    const r = spawnSync("bash", [PROBE_BIN], { env: { PATH: process.env.PATH ?? "", HOME: home } });
    expect(r.status).toBe(2);
    expect(parseProbe(r.stdout.toString())).toEqual({ checks: [], unsandboxed: true });
  });

  it("skips the hard-link check when the link fails for crossing a filesystem, which proves nothing, and says closed when the sandbox refused it", () => {
    // Only a stand-in ln on PATH: every other check finds nothing to run and says closed at once.
    const script = (stderr: string) => {
      const home = tmp();
      writeFileSync(join(home, ".gitconfig"), "[user]\n");
      const bin = join(home, "bin");
      mkdirSync(bin);
      writeFileSync(join(bin, "ln"), `#!/bin/sh\necho "${stderr}" >&2\nexit 1\n`, { mode: 0o755 });
      const r = spawnSync("/bin/bash", [PROBE_BIN], { cwd: home, env: { PATH: bin, HOME: home } });
      return r.stdout.toString();
    };
    const crossed = script("ln: failed to create hard link 'x' => 'y': Invalid cross-device link");
    expect(crossed).toMatch(/^skipped hardlink\s+a hard link from the home folder into the worktree \(ln ~\/.gitconfig\): this folder is on another filesystem/m);
    expect(parseProbe(crossed)!.checks.some((c) => c.key === "hardlink")).toBe(false);
    const refused = script("ln: x: Operation not permitted");
    expect(refused).toMatch(/^closed\s+hardlink\s+a hard link from the home folder/m);
    expect(parseProbe(refused)!.checks.find((c) => c.key === "hardlink")).toMatchObject({ open: false });
  });
});

describe("the guard puts the probe in front of the first command", () => {
  it("only a command with neither gh nor git in it, which Claude Code might run outside the sandbox", () => {
    expect(withProbe("gh issue view 1", { probe: "/p.sh", out: "/tmp/o" })).toBeNull();
    expect(withProbe("git push origin HEAD", { probe: "/p.sh", out: "/tmp/o" })).toBeNull();
    expect(withProbe("ls", { probe: "", out: "/tmp/o" })).toBeNull();
    expect(withProbe("ls -la", { probe: "/p.sh", out: "/tmp/o", port: 4700 })).toBe("bash '/p.sh' 4700 >'/tmp/o.part' 2>&1 </dev/null; mv -f '/tmp/o.part' '/tmp/o'\nls -la");
  });

  it("once per run, and not at all without the daemon asking", () => {
    const runDir = tmp();
    const env = { SHOGUN_PROBE: "/p.sh", SHOGUN_PROBE_OUT: join(runDir, "out.txt"), SHOGUN_RUN_DIR: runDir };
    expect(guard("ls", { SHOGUN_RUN_DIR: runDir }).out).toBe("");
    expect(guard("gh issue view 1", env).out).toBe("");
    const first = guard("ls", env);
    expect(first.status).toBe(0);
    const hook = JSON.parse(first.out).hookSpecificOutput;
    expect(hook).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { description: "x" } });
    expect(hook.updatedInput.command).toMatch(/^bash '\/p\.sh' >.*\nls$/);
    expect(existsSync(join(runDir, "probe.asked"))).toBe(true);
    expect(guard("ls", env).out).toBe("");
  });

  it("still refuses what it refuses, and the probe does not change that", () => {
    const runDir = tmp();
    expect(guard("sudo ls", { SHOGUN_PROBE: "/p.sh", SHOGUN_PROBE_OUT: join(runDir, "o"), SHOGUN_RUN_DIR: runDir }).status).toBe(2);
    expect(existsSync(join(runDir, "probe.asked"))).toBe(false);
  });
});

describe("the machine's probe", () => {
  it("goes to the first Claude Code run after the daemon starts, which records it; a failed check is kept as a warning", () => {
    const db = new Db(":memory:");
    const dir = tmp();
    const runDir = tmp();
    // A probe that finds the keychain open, as a sandbox that let it through would.
    const fake = join(dir, "probe.sh");
    writeFileSync(fake, `cat <<'EOF'\n${LEAKED}EOF\n`);
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", tmp: dir, probeBin: fake });
    db.insertRun(run("aaaa0001"));
    db.insertRun(run("aaaa0002"));
    expect(probe.want("aaaa0001", "acme/widgets", "codex")).toEqual({});
    const env = probe.want("aaaa0001", "acme/widgets", "claude");
    expect(env.SHOGUN_PROBE).toBe(fake);
    // One at a time: the next run gets none while this one's result is awaited.
    expect(probe.want("aaaa0002", "acme/widgets", "claude")).toEqual({});
    expect(probe.collect()).toBeNull();

    // The session's first command, as the guard hands it to Claude Code, run as the sandbox would.
    const hook = JSON.parse(guard("echo hi", { ...env, SHOGUN_RUN_DIR: runDir }).out).hookSpecificOutput;
    const ran = spawnSync("bash", ["-c", hook.updatedInput.command], { cwd: dir });
    expect(ran.stdout.toString()).toBe("hi\n");

    const result = probe.collect()!;
    expect(result).toMatchObject({ project: "acme/widgets", run: "aaaa0001", version: "2.1.0 (Claude Code)", unsandboxed: false });
    expect(existsSync(env.SHOGUN_PROBE_OUT!)).toBe(false);
    expect(lastProbe(db)).toEqual(result);
    const check = probeCheck(lastProbe(db));
    expect(check.warn).toBe(true);
    expect(check.detail).toContain("gh's token in the keychain");
    expect(db.events(100, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe-open");
    // Once per daemon start.
    expect(probe.want("aaaa0002", "acme/widgets", "claude")).toEqual({});
  });

  it("runs again when Claude Code's version changes, and is handed on when a run ends without a result", () => {
    const db = new Db(":memory:");
    let version = "2.1.0 (Claude Code)";
    let now = 1_000_000;
    const dir = tmp();
    const probe = new SandboxProbe(db, { version: () => version, tmp: dir, now: () => now });
    db.insertRun(run("aaaa0001"));
    db.insertRun(run("aaaa0002", "failed"));
    db.insertRun(run("aaaa0003"));
    // The failed run never wrote it: the next run takes the probe.
    expect(probe.want("aaaa0002", "acme/widgets", "claude").SHOGUN_PROBE_OUT).toBeDefined();
    expect(probe.collect()).toBeNull();
    const env = probe.want("aaaa0001", "acme/widgets", "claude");
    writeFileSync(env.SHOGUN_PROBE_OUT!, CLOSED);
    expect(probe.collect()?.checks.every((c) => !c.open)).toBe(true);
    expect(probe.want("aaaa0003", "acme/widgets", "claude")).toEqual({});
    version = "2.2.0 (Claude Code)";
    now += 3_600_000;
    expect(probe.want("aaaa0003", "acme/widgets", "claude").SHOGUN_PROBE).toBeDefined();
  });
});

describe("the probe at daemon start, before any run", () => {
  it("runs in a throwaway session and is recorded; no run probes after it", async () => {
    const db = new Db(":memory:");
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", tmp: tmp() });
    expect(probe.due()).toBe(true);
    let during = false;
    const result = await probe.eager("acme/widgets", async (out) => {
      during = probe.running();
      writeFileSync(out, CLOSED);
      return null;
    });
    expect(during).toBe(true);
    expect(result).toMatchObject({ project: "acme/widgets", run: "eager", version: "2.1.0 (Claude Code)" });
    expect(probe.running()).toBe(false);
    expect(probe.due()).toBe(false);
    expect(probeCheck(lastProbe(db)).detail).toMatch(/^\d+ s ago: gh's login closed/);
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe");
    db.insertRun(run("aaaa0001"));
    expect(probe.want("aaaa0001", "acme/widgets", "claude")).toEqual({});
  });

  it("keeps a result written before the session ends when the monitor loop looks in between", async () => {
    const db = new Db(":memory:");
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", tmp: tmp() });
    const result = await probe.eager("acme/widgets", async (out) => {
      writeFileSync(out, CLOSED);
      // The monitor loop's check, while the session still reads the output and replies DONE.
      expect(probe.collect()).toBeNull();
      expect(probe.running()).toBe(true);
      return null;
    });
    expect(result).toMatchObject({ run: "eager", checks: expect.arrayContaining([expect.objectContaining({ open: false })]) });
    expect(result?.error).toBeUndefined();
    expect(lastProbe(db)?.error).toBeUndefined();
    const types = db.events(10, "acme/widgets").map((e) => e.type);
    expect(types).toContain("sandbox.probe");
    expect(types).not.toContain("sandbox.probe-failed");
  });

  it("says why it could not run instead of not run yet, tries again later, and lets the first run probe", async () => {
    const db = new Db(":memory:");
    const now = 1_000_000;
    const probe = new SandboxProbe(db, { version: () => null, tmp: tmp(), now: () => now });
    const result = await probe.eager("acme/widgets", async () => "Claude Code is not logged in on this machine: run claude, then /login");
    expect(result).toMatchObject({ checks: [], error: "Claude Code is not logged in on this machine: run claude, then /login" });
    expect(probeCheck(lastProbe(db), now)).toMatchObject({ warn: true, detail: "0 s ago: could not run: Claude Code is not logged in on this machine: run claude, then /login" });
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe-failed");
    expect(probe.due()).toBe(false);
    db.insertRun(run("aaaa0001"));
    expect(probe.want("aaaa0001", "acme/widgets", "claude").SHOGUN_PROBE).toBeDefined();
  });

  it("runs again only when what decides it changed: a restart with nothing changed probes nothing", async () => {
    const db = new Db(":memory:");
    const dir = tmp();
    let now = 1_000_000;
    const inputs = { version: "2.1.0 (Claude Code)", build: "b1", sandbox: "s1" };
    // A daemon start: a new probe on the same database.
    const start = () => new SandboxProbe(db, { version: () => inputs.version, build: () => inputs.build, sandbox: () => inputs.sandbox, tmp: dir, now: () => now });
    const session = async (out: string) => (writeFileSync(out, CLOSED), null);
    expect(await start().eager("acme/widgets", session)).toMatchObject({ version: "2.1.0 (Claude Code)", build: "b1", sandbox: "s1" });
    db.insertRun(run("aaaa0001"));
    for (let i = 0; i < 2; i++) {
      now += 3_600_000;
      const probe = start();
      expect(probe.due()).toBe(false);
      expect(await probe.eager("acme/widgets", session)).toBeNull();
      expect(probe.want("aaaa0001", "acme/widgets", "claude")).toEqual({});
    }
    inputs.version = "2.2.0 (Claude Code)";
    expect(start().due()).toBe(true);
    inputs.version = "2.1.0 (Claude Code)";
    inputs.sandbox = "s2";
    expect(start().due()).toBe(true);
    expect(start().want("aaaa0001", "acme/widgets", "claude").SHOGUN_PROBE).toBeDefined();
    inputs.sandbox = "s1";
    inputs.build = "b2";
    expect(start().due()).toBe(true);
    inputs.build = "b1";
    expect(start().due()).toBe(false);
    // A week on, it is proven again though nothing changed.
    now += 7 * 86_400_000;
    expect(start().due()).toBe(true);
  });

  it("runs when the owner asks, though nothing changed", async () => {
    const db = new Db(":memory:");
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", build: () => "b1", sandbox: () => "s1", tmp: tmp() });
    const session = async (out: string) => (writeFileSync(out, CLOSED), null);
    await probe.eager("acme/widgets", session);
    expect(probe.due()).toBe(false);
    expect(await probe.eager("acme/widgets", session)).toBeNull();
    expect(await probe.eager("acme/widgets", session, true)).toMatchObject({ run: "eager" });
    expect(db.events(10, "acme/widgets").filter((e) => e.type === "sandbox.probe")).toHaveLength(2);
  });

  it("proves a result kept before what decides it was kept", () => {
    const db = new Db(":memory:");
    db.setSetting("machine:sandbox.probe", JSON.stringify({ at: Date.now(), version: "2.1.0 (Claude Code)", project: "acme/widgets", run: "eager", ...parseProbe(CLOSED)! }));
    expect(new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", build: () => "b1", sandbox: () => "s1" }).due()).toBe(true);
  });

  it("tells sandbox settings apart by their hosts, and not by their order", () => {
    expect(sandboxFingerprint(["a.example.com", "b.example.com"])).toBe(sandboxFingerprint(["b.example.com", "a.example.com"]));
    expect(sandboxFingerprint([])).not.toBe(sandboxFingerprint(["a.example.com"]));
  });

  it("says it runs now while it does", () => {
    expect(probeCheck(null, Date.now(), true).detail).toBe("running now, in a short sandboxed session");
  });

  it("tells a missing login and a missing sandbox apart from what the session printed", () => {
    expect(sessionFailure("Error: sandbox is required but unavailable on this machine\n")).toBe("the sandbox is not available: Error: sandbox is required but unavailable on this machine");
    expect(sessionFailure("Invalid API key · Please run /login\n")).toBe("Claude Code is not logged in on this machine: run claude, then /login");
    expect(sessionFailure("")).toBe("the session ended without running it");
  });

  it("asks Claude Code's login first, and makes no folder without one", async () => {
    const calls: string[][] = [];
    const base = tmp();
    const run = async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      return { code: 1, stdout: "", stderr: "Not logged in" };
    };
    const why = await probeSession({ agent: { probeLaunch: () => ({ files: {}, script: "" }) }, repo: base, project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "auto", model: null, envFile: null, closedDirs: [], tmp: base, run }, join(base, "out.txt"));
    expect(why).toBe("Claude Code is not logged in on this machine: run claude, then /login");
    expect(calls).toEqual([["claude", "auth", "status"]]);
  });

  it("runs the session in a throwaway repository with the probe's environment, and leaves nothing behind", async () => {
    const base = tmp();
    const out = join(base, "out.txt");
    let req: Parameters<ClaudeAgent["probeLaunch"]>[0] | null = null;
    const run = async (cmd: string, args: string[], cwd?: string) => {
      if (cmd === "bash") writeFileSync(out, CLOSED);
      if (cmd === "git" && args[0] === "init") expect(cwd!.startsWith(base)).toBe(true);
      return { code: 0, stdout: cmd === "git" && args.includes("get-url") ? "https://github.com/acme/widgets.git\n" : "", stderr: "" };
    };
    const closedDirs = [join(base, "closed")];
    const why = await probeSession(
      { agent: { probeLaunch: (r) => ((req = r), { files: { "settings.json": "{}" }, script: "#!/bin/bash\n" }) }, repo: "/repo", project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "ask", model: "sonnet", envFile: null, closedDirs, tmp: base, run },
      out,
    );
    expect(why).toBeNull();
    expect(req).toMatchObject({ readOnly: true, permissions: "ask", model: "sonnet", closedDirs, env: { SHOGUN_PROBE: PROBE_BIN, SHOGUN_PROBE_OUT: out, SHOGUN_PORT_FILE: "/tmp/port.json", SHOGUN_READ_ONLY: "1" } });
    expect(req!.workdir.startsWith(base)).toBe(true);
    expect(existsSync(req!.workdir)).toBe(false);
  });
});

describe("Claude Code's probe session", () => {
  it("is headless, with the run's sandbox and guard, no file tools and no hooks to the daemon", () => {
    const dir = tmp();
    const closed = join(dir, "closed");
    const launch = new ClaudeAgent().probeLaunch({ runId: "probe", name: "sandbox probe", runDir: join(dir, "run"), workdir: dir, promptFile: join(dir, "run", "prompt.md"), permissions: "auto", model: null, env: { SHOGUN_PROBE: PROBE_BIN }, hookCommand: () => "true", guardCommand: "guard", readOnly: true, closedDirs: [closed] });
    const settings = JSON.parse(launch.files["settings.json"]!);
    expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
    expect(settings.sandbox.filesystem.denyRead).toContain(`${closed}/**`);
    expect(Object.keys(settings.hooks)).toEqual(["PreToolUse"]);
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe("guard");
    // Its file tools read too: the read hook closes other projects' transcripts, which no rule can around the own folder.
    const read = settings.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher === "Read|Grep|Glob");
    expect(read?.hooks[0].command).toMatch(/^guard --secrets .* --closed '/);
    expect(read?.hooks[0].command).toContain(`${closed}/**`);
    expect(read?.hooks[0].command).toMatch(/\/projects\/\*\*/);
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Edit", "Write", "NotebookEdit"]));
    expect(launch.script).toMatch(/exec claude -p --permission-mode bypassPermissions .*--max-turns 4/);
  });
});
