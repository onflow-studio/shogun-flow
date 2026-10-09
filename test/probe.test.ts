import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { Run } from "../src/core/types.ts";
import { lastProbe, parseProbe, PROBE_BIN, probeCheck, SandboxProbe, type ProbeResult } from "../src/probe.ts";
import { setupView, type SetupInput } from "../src/setup.ts";
// @ts-expect-error: a plain script, without types
import { withProbe } from "../bin/shogun-guard.mjs";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-probe-"));

const CLOSED = `closed  gh-name         gh api user
closed  gh-path         /opt/homebrew/bin/gh api user
closed  keychain        gh's token in the keychain (security find-generic-password)
closed  ssh             reading ~/.ssh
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
  it("is read once it is finished, each check closed or open", () => {
    expect(parseProbe(CLOSED.replace("done\n", ""))).toBeNull();
    const r = parseProbe(LEAKED)!;
    expect(r.unsandboxed).toBe(false);
    expect(r.checks).toHaveLength(6);
    expect(r.checks.find((c) => c.key === "keychain")).toMatchObject({ open: true, what: "gh's token in the keychain (security find-generic-password)" });
    expect(parseProbe("unsandboxed: gh's config folder is readable\ndone\n")).toEqual({ checks: [], unsandboxed: true });
  });

  it("is said in a line when everything is closed, and as a warning naming what leaked when not", () => {
    const at = Date.now() - 2 * 3_600_000;
    const result = (text: string): ProbeResult => ({ at, version: "2.1.0 (Claude Code)", project: "acme/widgets", run: "aaaa0001", ...parseProbe(text)! });
    expect(probeCheck(result(CLOSED))).toEqual({ name: "sandbox probe", ok: true, detail: "2 h ago: gh's login closed, keychain closed, ~/.ssh closed, writes outside the worktree closed, port closed" });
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
    expect(closed.lines).toEqual(["sandbox probe, 2 h ago: gh's login closed, keychain closed, ~/.ssh closed, writes outside the worktree closed, port closed"]);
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
