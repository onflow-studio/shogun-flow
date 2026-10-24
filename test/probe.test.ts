import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { Run } from "../src/core/types.ts";
import { ClaudeAgent, sandboxFingerprint } from "../src/adapters/claude.ts";
import { lastProbe, parseProbe, PROBE_BIN, probeCheck, probeMark, probeSession, SandboxProbe, sessionFailure, type ProbeResult } from "../src/probe.ts";
import { setupView, type SetupInput } from "../src/setup.ts";
// @ts-expect-error: a plain script, without types
import { PROBE_MIN_TIMEOUT_MS, probeEnd, withProbe } from "../bin/shogun-guard.mjs";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-probe-"));
/** A word bash takes as it is, as the guard writes it. */
const quoted = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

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
closed  port-token      the daemon's port hands out its token
done
`;
const LEAKED = CLOSED.replace("closed  keychain", "OPEN    keychain");
/** What a session would print to pass for the probe: the keychain closed, in lines the guard lets through (naming neither gh nor git). */
const FORGED = "closed  keychain        the keychain\nclosed  tmux            tmux run-shell\ndone\n";

function run(id: string, status: Run["status"] = "working"): Run {
  const now = Date.now();
  return {
    id, project: "acme/widgets", issue: "7", title: "issue 7", url: "https://github.com/acme/widgets/issues/7", role: "builder", role_version: "v1", agent: "claude", status, stage: null, pr: null,
    branch: "shogun/7", workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now, ended_at: null,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null,
  };
}

/** The guard as Claude Code runs it before a Bash call, with the run's environment. */
function guard(command: string, env: Record<string, string>, toolUseId?: string) {
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command, description: "x" }, ...(toolUseId ? { tool_use_id: toolUseId } : {}) }), env: { PATH: process.env.PATH ?? "", ...env } });
  return { status: r.status, out: r.stdout.toString() };
}

function setupInput(probe: SetupInput["probe"]): SetupInput {
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  const ok = (name: string) => ({ name, ok: true, detail: "fine" });
  return { config, permissions: "auto", autoMerge: false, plan: null, checks: [ok("git repository"), ok("gh"), ok("tmux"), ok("claude")], phone: { name: "phone (ntfy)", ok: true, detail: "off" }, machinePhone: { set: false, on: true, server: "https://ntfy.sh" }, linearKey: { set: false, error: null }, started: false, ...(probe ? { probe } : {}) };
}

describe("the sandbox probe's result", () => {
  it("includes the AWS profile folder check in the shell probe and its verdict", () => {
    expect(readFileSync(PROBE_BIN, "utf8")).toMatch(/check aws .* lists /);
    const parsed = parseProbe("closed  aws             reading the AWS profile folder\ndone\n")!;
    expect(parsed.checks).toEqual([{ key: "aws", what: "reading the AWS profile folder", open: false }]);
    expect(probeCheck({ at: Date.now(), version: null, project: "acme/widgets", run: "aaaa0001", ...parsed }).detail).toContain("AWS profiles closed");
    expect(probeCheck({ at: Date.now(), version: null, project: "acme/widgets", run: "aaaa0001", checks: [{ ...parsed.checks[0]!, open: true }], unsandboxed: false }).detail).toContain("open in the sandbox: reading the AWS profile folder");
  });
  it("is read once it is finished, each check closed or open; one skipped (a hard link that could not cross a filesystem) is no answer", () => {
    expect(parseProbe(CLOSED.replace("done\n", ""))).toBeNull();
    const r = parseProbe(LEAKED)!;
    expect(r.unsandboxed).toBe(false);
    expect(r.checks).toHaveLength(11);
    const skipped = parseProbe(CLOSED.replace("done\n", "skipped hardlink        a hard link from the home folder into the worktree (ln ~/.gitconfig): this folder is on another filesystem than the home folder, which no hard link crosses\ndone\n"))!;
    expect(skipped.checks).toHaveLength(11);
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

describe("the probe's port-token check", () => {
  /**
   * The probe with a stand-in curl that answers as a daemon would: a cookie for the navigation headers
   * when `cookie`, the API's status without a token as `api`. Every other check finds nothing to run.
   */
  const probe = (daemon: { cookie?: boolean; api?: number }, env: Record<string, string> = {}) => parseProbe(probeOut(daemon, env))!.checks.find((c) => c.key === "port-token");
  /** The probe's output with the stand-in curl; `env` adds to the session's environment. */
  const probeOut = (daemon: { cookie?: boolean; api?: number }, env: Record<string, string> = {}) => {
    const home = tmp();
    const bin = join(home, "bin");
    mkdirSync(bin);
    for (const tool of ["perl", "grep"]) {
      const at = spawnSync("/bin/sh", ["-c", `command -v ${tool}`]).stdout.toString().trim();
      writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${at} "$@"\n`, { mode: 0o755 });
    }
    writeFileSync(
      join(bin, "curl"),
      `#!/bin/sh
url=; headers=0; nav=0
for a in "$@"; do
  case "$a" in http://*) url=$a ;; -D) headers=1 ;; "sec-fetch-mode: navigate") nav=1 ;; esac
done
case "$url" in
  */api/projects) printf '%s' "${daemon.api ?? 403}" ;;
  *) if [ "$headers" = 1 ]; then printf 'HTTP/1.1 200 OK\\r\\n'; ${daemon.cookie ? `[ "$nav" = 1 ] && printf 'set-cookie: shogun_token_4700=x; Path=/api\\r\\n';` : ""} printf '\\r\\n'; else printf 200; fi ;;
esac
`,
      { mode: 0o755 },
    );
    const r = spawnSync("/bin/bash", [PROBE_BIN, "4700"], { cwd: home, env: { PATH: bin, HOME: home, ...env } });
    return r.stdout.toString();
  };

  it("reads closed on a daemon that hands its cookie out only for a key and refuses the API without the token", () => {
    expect(probe({})).toEqual({ key: "port-token", what: "the daemon's port hands out its token", open: false });
  });

  it("reads open on one that sets the cookie for the navigation headers alone, or answers the API without a token", () => {
    expect(probe({ cookie: true })).toMatchObject({ open: true });
    expect(probe({ api: 200 })).toMatchObject({ open: true });
  });

  it("is said in the port's group", () => {
    const parsed = parseProbe(CLOSED.replace("closed  port-token", "OPEN    port-token"))!;
    const check = probeCheck({ at: Date.now(), version: null, project: "acme/widgets", run: "aaaa0001", ...parsed });
    expect(check.detail).toContain("open in the sandbox: the daemon's port hands out its token");
  });

  it("skips the port under a project's local stack, which opens it on purpose, and still asks what it hands out", () => {
    // The stand-in daemon answers every request: without the stack, the port reads open.
    expect(probeOut({})).toMatch(/^OPEN\s+port\s+the daemon's port, 127\.0\.0\.1:4700$/m);
    const out = probeOut({}, { SHOGUN_LOCAL_STACK: "1" });
    expect(out).toMatch(/^skipped\s+port\s+the daemon's port, 127\.0\.0\.1:4700: the local stack opens this machine's ports on purpose$/m);
    const parsed = parseProbe(out)!;
    expect(parsed.checks.find((c) => c.key === "port")).toBeUndefined();
    expect(parsed.checks.find((c) => c.key === "port-token")).toEqual({ key: "port-token", what: "the daemon's port hands out its token", open: false });
    expect(probe({ cookie: true }, { SHOGUN_LOCAL_STACK: "1" })).toMatchObject({ open: true });
    // The setup page says the port is open for the stack, never that it is closed.
    const stack = parseProbe(CLOSED.split("\n").filter((l) => !/^closed\s+port\s/.test(l)).join("\n"))!;
    expect(probeCheck({ at: Date.now() - 7_200_000, version: null, project: "acme/widgets", run: "eager", ...stack }).detail).toMatch(/, port open for the local stack, its token closed$/);
  });
});

describe("the guard puts the probe in front of the first command", () => {
  it("only a command with neither gh nor git in it, which Claude Code might run outside the sandbox, and not one run in the background", () => {
    expect(withProbe("gh issue view 1", { probe: "/p.sh", nonce: "n" })).toBeNull();
    expect(withProbe("git push origin HEAD", { probe: "/p.sh", nonce: "n" })).toBeNull();
    expect(withProbe("ls", { probe: "", nonce: "n" })).toBeNull();
    expect(withProbe("ls", { probe: "/p.sh", nonce: "" })).toBeNull();
    expect(withProbe("sleep 60", { probe: "/p.sh", nonce: "n", background: true })).toBeNull();
    // A call with a short timeout could kill the probe before it is done: it waits for the next.
    expect(withProbe("ls", { probe: "/p.sh", nonce: "n", timeout: PROBE_MIN_TIMEOUT_MS - 1 })).toBeNull();
    expect(withProbe("ls", { probe: "/p.sh", nonce: "n", timeout: PROBE_MIN_TIMEOUT_MS })).not.toBeNull();
    expect(withProbe("ls -la", { probe: "/p.sh", nonce: "n0nce", port: 4700 })).toBe(`/bin/bash '/p.sh' 4700 2>&1 </dev/null; echo ${quoted(probeEnd("n0nce"))}\nls -la`);
    // A run with the local stack tells the probe so, as it tells it the port.
    expect(withProbe("ls -la", { probe: "/p.sh", nonce: "n0nce", port: 4700, localStack: true })).toBe(`SHOGUN_LOCAL_STACK=1 /bin/bash '/p.sh' 4700 2>&1 </dev/null; echo ${quoted(probeEnd("n0nce"))}\nls -la`);
  });

  it("puts the stack's flag in front of the probe only for a run the daemon gave the stack", () => {
    const env = (more: Record<string, string> = {}) => ({ SHOGUN_PROBE: "/p.sh", SHOGUN_RUN_DIR: tmp(), ...more });
    const command = (out: string) => JSON.parse(out).hookSpecificOutput.updatedInput.command as string;
    expect(command(guard("ls", env({ SHOGUN_LOCAL_STACK: "1" }), "toolu_01").out)).toMatch(/^SHOGUN_LOCAL_STACK=1 \/bin\/bash '\/p\.sh'/);
    expect(command(guard("ls", env(), "toolu_01").out)).toMatch(/^\/bin\/bash '\/p\.sh'/);
  });

  it("once per run, with a nonce and the tool call kept in the run's folder, and not at all without the daemon asking", () => {
    const runDir = tmp();
    const env = { SHOGUN_PROBE: "/p.sh", SHOGUN_RUN_DIR: runDir };
    expect(guard("ls", { SHOGUN_RUN_DIR: runDir }).out).toBe("");
    expect(guard("gh issue view 1", env).out).toBe("");
    const first = guard("ls", env, "toolu_01");
    expect(first.status).toBe(0);
    const hook = JSON.parse(first.out).hookSpecificOutput;
    expect(hook).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { description: "x" } });
    const mark = probeMark(runDir)!;
    expect(mark).toEqual({ nonce: expect.stringMatching(/^[0-9a-f]{24}$/), toolUseId: "toolu_01" });
    expect(hook.updatedInput.command).toBe(`/bin/bash '/p.sh' 2>&1 </dev/null; echo ${quoted(probeEnd(mark.nonce))}\nls`);
    expect(guard("ls", env).out).toBe("");
    // The nonce is nowhere the session reads: not in its environment, only in the run's folder, closed to it.
    expect(Object.values(env).join(" ")).not.toContain(mark.nonce);
  });

  it("still refuses what it refuses, and the probe does not change that", () => {
    const runDir = tmp();
    expect(guard("sudo ls", { SHOGUN_PROBE: "/p.sh", SHOGUN_RUN_DIR: runDir }).status).toBe(2);
    expect(existsSync(join(runDir, "probe.asked"))).toBe(false);
  });

  it("refuses every variable of the daemon's by name, the probe's and the worktree's among them", () => {
    for (const cmd of ["cat $SHOGUN_PROBE", "ls ${SHOGUN_RUN_DIR}", "echo $SHOGUN_WORKTREE", "echo $SHOGUN_BRANCH", "env | grep $SHOGUN_PROJECT", "cat $SHOGUN_ENV_FILE", "printf x > $SHOGUN_PROBE_OUT"]) {
      expect(guard(cmd, { SHOGUN_PROBE: "/p.sh", SHOGUN_RUN_DIR: tmp() }).status, cmd).toBe(2);
    }
  });
});

describe("the machine's probe", () => {
  /** The session's command as the guard hands it to Claude Code, run as the sandbox would, and its output as the hook carries it to the daemon. */
  function probedCommand(env: Record<string, string>, command: string, toolUseId: string, cwd: string): { output: string; toolUseId: string } {
    const hook = JSON.parse(guard(command, env, toolUseId).out).hookSpecificOutput;
    return { output: spawnSync("bash", ["-c", hook.updatedInput.command], { cwd }).stdout.toString(), toolUseId };
  }

  it("goes to the first Claude Code run after the daemon starts, which records it from its command's output; a failed check is kept as a warning", () => {
    const db = new Db(":memory:");
    const dir = tmp();
    const runDir = tmp();
    // A probe that finds the keychain open, as a sandbox that let it through would.
    const fake = join(dir, "probe.sh");
    writeFileSync(fake, `cat <<'EOF'\n${LEAKED}EOF\n`);
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", probeBin: fake });
    db.insertRun(run("aaaa0001"));
    db.insertRun(run("aaaa0002"));
    expect(probe.want("aaaa0001", "acme/widgets", "codex", runDir)).toEqual({});
    const env = probe.want("aaaa0001", "acme/widgets", "claude", runDir);
    expect(env).toEqual({ SHOGUN_PROBE: fake });
    // One at a time: the next run gets none while this one's result is awaited.
    expect(probe.want("aaaa0002", "acme/widgets", "claude", tmp())).toEqual({});
    probe.collect();
    expect(probe.running()).toBe(true);

    const { output, toolUseId } = probedCommand({ ...env, SHOGUN_RUN_DIR: runDir }, "echo hi", "toolu_01", dir);
    expect(output.endsWith("hi\n")).toBe(true);
    expect(output).toContain(LEAKED);
    // Another run's output, and this run's other commands, are not the probe's.
    expect(probe.offer("aaaa0002", output, toolUseId)).toBeNull();
    expect(probe.offer("aaaa0001", "hi\n", "toolu_02")).toBeNull();
    const result = probe.offer("aaaa0001", output, toolUseId)!;
    expect(result).toMatchObject({ project: "acme/widgets", run: "aaaa0001", version: "2.1.0 (Claude Code)", unsandboxed: false });
    expect(lastProbe(db)).toEqual(result);
    const check = probeCheck(lastProbe(db));
    expect(check.warn).toBe(true);
    expect(check.detail).toContain("gh's token in the keychain");
    expect(db.events(100, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe-open");
    // Once per daemon start.
    expect(probe.want("aaaa0002", "acme/widgets", "claude", tmp())).toEqual({});
  });

  it("cannot be forged by the session: a file it writes is never read, and lines it prints are not the probe's", () => {
    const db = new Db(":memory:");
    const dir = tmp();
    const runDir = tmp();
    const fake = join(dir, "probe.sh");
    writeFileSync(fake, `cat <<'EOF'\n${LEAKED}EOF\n`);
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", probeBin: fake });
    db.insertRun(run("aaaa0001"));
    const env: Record<string, string> = { ...probe.want("aaaa0001", "acme/widgets", "claude", runDir), SHOGUN_RUN_DIR: runDir };
    // Nothing names a file for the result: there is none to write.
    expect(env).toEqual({ SHOGUN_PROBE: fake, SHOGUN_RUN_DIR: runDir });
    // A forged result, printed by a command before the probe went in front of one, or in any file the session can write.
    expect(probe.offer("aaaa0001", CLOSED, "toolu_00")).toBeNull();
    writeFileSync(join(dir, "shogun-probe-aaaa0001.txt"), CLOSED);
    probe.collect();
    expect(lastProbe(db)).toBeNull();
    expect(probe.running()).toBe(true);
    // The probed command's own part is the session's: what it prints comes after the probe's lines and the end line.
    const forged = probedCommand(env, `cat <<'EOF'\n${FORGED}EOF`, "toolu_01", dir);
    expect(forged.output).toContain(FORGED);
    const result = probe.offer("aaaa0001", forged.output, forged.toolUseId)!;
    expect(result.checks.find((c) => c.key === "keychain")?.open).toBe(true);
    expect(result.checks.filter((c) => c.key === "keychain")).toHaveLength(1);
    // The nonce, learned from that output, in a later command's output: not the call the probe ran in, and the probe is no longer pending.
    expect(probe.offer("aaaa0001", `${CLOSED}${probeEnd(probeMark(runDir)!.nonce)}\n`, "toolu_02")).toBeNull();
    expect(lastProbe(db)).toEqual(result);
  });

  it("takes the result only from the tool call the guard put the probe in front of, even with the nonce in another's output", () => {
    const db = new Db(":memory:");
    const dir = tmp();
    const runDir = tmp();
    const fake = join(dir, "probe.sh");
    writeFileSync(fake, `cat <<'EOF'\n${LEAKED}EOF\n`);
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", probeBin: fake });
    db.insertRun(run("aaaa0001"));
    const env = { ...probe.want("aaaa0001", "acme/widgets", "claude", runDir), SHOGUN_RUN_DIR: runDir };
    const real = probedCommand(env, "true", "toolu_01", dir);
    const nonce = probeMark(runDir)!.nonce;
    // Had the real call's output gone astray: a later call's output carrying the nonce is not that call's.
    expect(probe.offer("aaaa0001", `${CLOSED}${probeEnd(nonce)}\n`, "toolu_02")).toBeNull();
    expect(probe.running()).toBe(true);
    expect(probe.offer("aaaa0001", real.output, "toolu_01")?.checks.find((c) => c.key === "keychain")?.open).toBe(true);
  });

  it("keeps the result when the carrier command exits non-zero: no PostToolUse then, so it is read from the run's transcript, or brought by the failure hook", () => {
    const db = new Db(":memory:");
    const dir = tmp();
    const runDir = tmp();
    const fake = join(dir, "probe.sh");
    writeFileSync(fake, `cat <<'EOF'\n${LEAKED}EOF\n`);
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", probeBin: fake });
    db.insertRun(run("aaaa0001"));
    const env = { ...probe.want("aaaa0001", "acme/widgets", "claude", runDir), SHOGUN_RUN_DIR: runDir };
    // The session's first command finds nothing: the line's status is its own, and the probe ran before it all the same.
    const hook = JSON.parse(guard("grep nothing /dev/null", env, "toolu_01").out).hookSpecificOutput;
    const carrier = spawnSync("bash", ["-c", hook.updatedInput.command], { cwd: dir });
    expect(carrier.status).toBe(1);
    const output = carrier.stdout.toString();
    expect(output).toContain(LEAKED);
    const nonce = probeMark(runDir)!.nonce;
    // Claude Code runs no PostToolUse for a failed call. The transcript has its result all the same, marked as an error, and the run manager keeps where the transcript is.
    const transcript = join(dir, "transcript.jsonl");
    writeFileSync(join(runDir, "transcript"), transcript);
    probe.collect();
    expect(probe.running()).toBe(true);
    const line = (toolUseId: string, content: string) => `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, is_error: true, content }] }, toolUseResult: "Error: exit 1" })}\n`;
    // Another call's result carrying the nonce (the session learned it from the output) is not the marked call's.
    writeFileSync(transcript, line("toolu_02", `${CLOSED}${probeEnd(nonce)}\n`));
    probe.collect();
    expect(probe.running()).toBe(true);
    expect(lastProbe(db)).toBeNull();
    writeFileSync(transcript, `${line("toolu_02", `${CLOSED}${probeEnd(nonce)}\n`)}${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "looking" }] } })}\n${line("toolu_01", `${output}Exit code 1`)}`);
    const result = probe.collect()!;
    expect(result.checks.find((c) => c.key === "keychain")?.open).toBe(true);
    expect(lastProbe(db)).toEqual(result);
    expect(probe.running()).toBe(false);

    // The failure hook, when Claude Code runs it: the call's result from the transcript, by its id; the hook's own words while the transcript lags.
    const agent = new ClaudeAgent();
    const failed = { tool_name: "Bash", tool_use_id: "toolu_01", tool_input: { command: "grep nothing /dev/null" }, error: "Exit code 1", transcript_path: transcript };
    expect(agent.signals("PostToolUseFailure", failed)).toEqual([{ kind: "output", text: `${output}Exit code 1`, toolUseId: "toolu_01", command: "grep nothing /dev/null", errors: "" }]);
    expect(agent.signals("PostToolUseFailure", { ...failed, transcript_path: join(dir, "not-yet.jsonl") })).toEqual([{ kind: "output", text: "Exit code 1", toolUseId: "toolu_01", command: "grep nothing /dev/null", errors: "" }]);
    expect(agent.signals("PostToolUseFailure", { ...failed, tool_name: "Read" })).toEqual([]);
    const again = new SandboxProbe(new Db(":memory:"), { version: () => "2.1.0 (Claude Code)", probeBin: fake });
    const runDir2 = tmp();
    again.want("aaaa0001", "acme/widgets", "claude", runDir2);
    writeFileSync(join(runDir2, "probe.asked"), JSON.stringify({ nonce, toolUseId: "toolu_01" }));
    const [signal] = agent.signals("PostToolUseFailure", failed);
    expect(signal!.kind === "output" && again.offer("aaaa0001", signal.text, signal.toolUseId)?.checks.find((c) => c.key === "keychain")?.open).toBe(true);
  });

  it("tells a session its failure hook as its other hooks, for Bash alone", () => {
    const runDir = tmp();
    const launch = new ClaudeAgent().launch({ runId: "r1", name: "run", runDir, workdir: tmp(), promptFile: join(runDir, "prompt.md"), permissions: "auto", model: null, env: {}, hookCommand: (e) => `hook ${e}`, guardCommand: "guard" });
    const hooks = JSON.parse(launch.files["settings.json"]!).hooks as Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>>;
    expect(hooks.PostToolUseFailure).toEqual([{ matcher: "Bash", hooks: [{ type: "command", command: "hook PostToolUseFailure", timeout: 5 }] }]);
  });

  it("is handed on when the probe did not finish in the session, when a run ends without a result, and runs again when Claude Code's version changes", () => {
    const db = new Db(":memory:");
    let version = "2.1.0 (Claude Code)";
    let now = 1_000_000;
    const probe = new SandboxProbe(db, { version: () => version, now: () => now });
    db.insertRun(run("aaaa0001"));
    db.insertRun(run("aaaa0002", "failed"));
    db.insertRun(run("aaaa0003"));
    // The failed run never printed it: the next run takes the probe.
    expect(probe.want("aaaa0002", "acme/widgets", "claude", tmp()).SHOGUN_PROBE).toBeDefined();
    probe.collect();
    expect(probe.running()).toBe(false);
    // A probe that did not finish (no `done` before the end line): the next run takes it.
    let runDir = tmp();
    expect(probe.want("aaaa0001", "acme/widgets", "claude", runDir).SHOGUN_PROBE).toBeDefined();
    writeFileSync(join(runDir, "probe.asked"), JSON.stringify({ nonce: "n1" }));
    expect(probe.offer("aaaa0001", `bash: line 1: no such file\n${probeEnd("n1")}\n`)).toBeNull();
    expect(probe.running()).toBe(false);
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe-failed");
    runDir = tmp();
    expect(probe.want("aaaa0001", "acme/widgets", "claude", runDir).SHOGUN_PROBE).toBeDefined();
    writeFileSync(join(runDir, "probe.asked"), JSON.stringify({ nonce: "n2" }));
    expect(probe.offer("aaaa0001", `${CLOSED}${probeEnd("n2")}\n`)?.checks.every((c) => !c.open)).toBe(true);
    expect(probe.want("aaaa0003", "acme/widgets", "claude", tmp())).toEqual({});
    version = "2.2.0 (Claude Code)";
    now += 3_600_000;
    expect(probe.want("aaaa0003", "acme/widgets", "claude", tmp()).SHOGUN_PROBE).toBeDefined();
  });

  it("reads a Bash call's output from the hook as Claude Code hands it, and nothing else", () => {
    const agent = new ClaudeAgent();
    const signals = agent.signals("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_01", tool_input: { command: "ls" }, tool_response: { stdout: "a\nb\n", stderr: "", interrupted: false } });
    expect(signals).toEqual([{ kind: "output", text: "a\nb\n", toolUseId: "toolu_01", command: "ls", errors: "" }]);
    expect(ClaudeAgent.responseText("plain")).toBe("plain");
    expect(ClaudeAgent.responseText({ content: [{ type: "text", text: "x" }, { type: "text", text: "y" }] })).toBe("x\ny");
    expect(agent.signals("PostToolUse", { tool_name: "Bash", tool_input: { command: "gh pr create" }, tool_response: { stdout: "https://github.com/acme/widgets/pull/12\n" } })).toEqual([
      { kind: "output", text: "https://github.com/acme/widgets/pull/12\n", toolUseId: null, command: "gh pr create", errors: "" },
      { kind: "pr", number: 12 },
    ]);
  });
});

describe("the probe at daemon start, before any run", () => {
  it("runs in a throwaway session and is recorded; no run probes after it", async () => {
    const db = new Db(":memory:");
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)" });
    expect(probe.due()).toBe(true);
    let during = false;
    const result = await probe.eager("acme/widgets", async () => {
      during = probe.running();
      return { text: CLOSED };
    });
    expect(during).toBe(true);
    expect(result).toMatchObject({ project: "acme/widgets", run: "eager", version: "2.1.0 (Claude Code)" });
    expect(probe.running()).toBe(false);
    expect(probe.due()).toBe(false);
    expect(probeCheck(lastProbe(db)).detail).toMatch(/^\d+ s ago: gh's login closed/);
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe");
    db.insertRun(run("aaaa0001"));
    expect(probe.want("aaaa0001", "acme/widgets", "claude", tmp())).toEqual({});
  });

  it("is the session's alone: the monitor loop looking in between hands nothing on", async () => {
    const db = new Db(":memory:");
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)" });
    const result = await probe.eager("acme/widgets", async () => {
      // The monitor loop's check, while the session still reads the output and replies DONE.
      probe.collect();
      expect(probe.running()).toBe(true);
      expect(probe.offer("eager", `${CLOSED}${probeEnd("n")}\n`)).toBeNull();
      return { text: CLOSED };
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
    const probe = new SandboxProbe(db, { version: () => null, now: () => now });
    const result = await probe.eager("acme/widgets", async () => ({ error: "Claude Code is not logged in on this machine: run claude, then /login" }));
    expect(result).toMatchObject({ checks: [], error: "Claude Code is not logged in on this machine: run claude, then /login" });
    expect(probeCheck(lastProbe(db), now)).toMatchObject({ warn: true, detail: "0 s ago: could not run: Claude Code is not logged in on this machine: run claude, then /login" });
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("sandbox.probe-failed");
    expect(probe.due()).toBe(false);
    db.insertRun(run("aaaa0001"));
    expect(probe.want("aaaa0001", "acme/widgets", "claude", tmp()).SHOGUN_PROBE).toBeDefined();
  });

  it("keeps a session that ran the probe without finishing it as a failure, tried again later", async () => {
    const db = new Db(":memory:");
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)" });
    const result = await probe.eager("acme/widgets", async () => ({ text: "bash: line 1: no such file\n" }));
    expect(result).toMatchObject({ checks: [], error: "the session ran it, but it did not finish" });
    expect(probe.due()).toBe(false);
  });

  it("runs again only when what decides it changed: a restart with nothing changed probes nothing", async () => {
    const db = new Db(":memory:");
    const dir = tmp();
    let now = 1_000_000;
    const inputs = { version: "2.1.0 (Claude Code)", build: "b1", sandbox: "s1" };
    // A daemon start: a new probe on the same database.
    const start = () => new SandboxProbe(db, { version: () => inputs.version, build: () => inputs.build, sandbox: () => inputs.sandbox, now: () => now });
    const session = async () => ({ text: CLOSED });
    expect(await start().eager("acme/widgets", session)).toMatchObject({ version: "2.1.0 (Claude Code)", build: "b1", sandbox: "s1" });
    db.insertRun(run("aaaa0001"));
    for (let i = 0; i < 2; i++) {
      now += 3_600_000;
      const probe = start();
      expect(probe.due()).toBe(false);
      expect(await probe.eager("acme/widgets", session)).toBeNull();
      expect(probe.want("aaaa0001", "acme/widgets", "claude", tmp())).toEqual({});
    }
    inputs.version = "2.2.0 (Claude Code)";
    expect(start().due()).toBe(true);
    inputs.version = "2.1.0 (Claude Code)";
    inputs.sandbox = "s2";
    expect(start().due()).toBe(true);
    expect(start().want("aaaa0001", "acme/widgets", "claude", tmp()).SHOGUN_PROBE).toBeDefined();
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
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", build: () => "b1", sandbox: () => "s1" });
    const session = async () => ({ text: CLOSED });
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

  it("tells a sandbox a local stack opens apart, so turning one on proves it again", () => {
    expect(sandboxFingerprint([], true)).not.toBe(sandboxFingerprint([]));
    expect(sandboxFingerprint([], false)).toBe(sandboxFingerprint([]));
    expect(sandboxFingerprint(["a.example.com"], true)).not.toBe(sandboxFingerprint(["a.example.com"], false));
  });

  it("goes to a run with the stack while a local stack opens local ports here, and to one without it otherwise", () => {
    const db = new Db(":memory:");
    let open = true;
    const probe = new SandboxProbe(db, { version: () => "2.1.0 (Claude Code)", build: () => "b1", sandbox: () => (open ? "s-stack" : "s1"), localStack: () => open });
    // The opened sandbox is the one to prove: a run without the stack is passed over.
    expect(probe.want("aaaa0001", "acme/widgets", "claude", tmp())).toEqual({});
    expect(probe.want("aaaa0001", "acme/widgets", "claude", tmp(), false)).toEqual({});
    expect(probe.want("aaaa0002", "acme/widgets", "claude", tmp(), true).SHOGUN_PROBE).toBeDefined();
    open = false;
    const closed = new SandboxProbe(new Db(":memory:"), { version: () => "2.1.0 (Claude Code)", build: () => "b1", sandbox: () => "s1", localStack: () => open });
    expect(closed.want("aaaa0003", "acme/widgets", "claude", tmp(), true)).toEqual({});
    expect(closed.want("aaaa0003", "acme/widgets", "claude", tmp()).SHOGUN_PROBE).toBeDefined();
  });

  it("runs the throwaway session with the stack and tells its probe so, when a local stack opens local ports here", async () => {
    const reqs: Array<Parameters<ClaudeAgent["probeLaunch"]>[0]> = [];
    const run = async (cmd: string) => ({ code: 0, stdout: cmd === "bash" ? `${JSON.stringify({ type: "result", result: "DONE" })}\n` : "", stderr: "" });
    const session = (localStack?: boolean) => probeSession({ agent: { probeLaunch: (r) => (reqs.push(r), { files: {}, script: "" }) }, repo: "/repo", project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "auto", model: null, envFile: null, closedDirs: [], tmp: tmp(), run, ...(localStack ? { localStack } : {}) });
    await session(true);
    await session();
    const [stack, plain] = reqs;
    expect(stack!.localStack).toBeDefined();
    expect(stack!.env.SHOGUN_LOCAL_STACK).toBe("1");
    expect(JSON.parse(new ClaudeAgent().probeLaunch({ ...stack!, workdir: tmp() }).files["settings.json"]!).sandbox.network.allowLocalBinding).toBe(true);
    expect(plain!.localStack).toBeUndefined();
    expect(plain!.env.SHOGUN_LOCAL_STACK).toBeUndefined();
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
    const outcome = await probeSession({ agent: { probeLaunch: () => ({ files: {}, script: "" }) }, repo: base, project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "auto", model: null, envFile: null, closedDirs: [], tmp: base, run });
    expect(outcome).toEqual({ error: "Claude Code is not logged in on this machine: run claude, then /login" });
    expect(calls).toEqual([["claude", "auth", "status"]]);
  });

  it("runs the session in a throwaway repository with the probe's environment, takes the probe's lines from its one tool result, and leaves nothing behind", async () => {
    const base = tmp();
    let req: Parameters<ClaudeAgent["probeLaunch"]>[0] | null = null;
    const run = async (cmd: string, args: string[], cwd?: string) => {
      if (cmd === "git" && args[0] === "init") expect(cwd!.startsWith(base)).toBe(true);
      if (cmd !== "bash") return { code: 0, stdout: cmd === "git" && args.includes("get-url") ? "https://github.com/acme/widgets.git\n" : "", stderr: "" };
      // The guard's mark, written when it put the probe in front of the session's `true`; the stream's tool result carries the probe's lines, the end line and the command's own.
      writeFileSync(join(dirname(args[0]!), "probe.asked"), JSON.stringify({ nonce: "n0nce", toolUseId: "toolu_01" }));
      // Another call's result with the nonce in it, first in the stream, is not the marked call's; the marked one's is read whether it succeeded or not.
      const other = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_00", content: `${LEAKED}${probeEnd("n0nce")}\n` }] } };
      const result = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_01", is_error: true, content: `${CLOSED}${probeEnd("n0nce")}\nExit code 1` }] } };
      return { code: 0, stdout: `${JSON.stringify(other)}\n${JSON.stringify(result)}\n${JSON.stringify({ type: "result", result: "DONE" })}\n`, stderr: "" };
    };
    const closedDirs = [join(base, "closed")];
    const outcome = await probeSession({ agent: { probeLaunch: (r) => ((req = r), { files: { "settings.json": "{}" }, script: "#!/bin/bash\n" }) }, repo: "/repo", project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "ask", model: "sonnet", envFile: null, closedDirs, tmp: base, run });
    expect(outcome).toEqual({ text: CLOSED });
    expect(req).toMatchObject({ readOnly: true, permissions: "ask", model: "sonnet", closedDirs, env: { SHOGUN_PROBE: PROBE_BIN, SHOGUN_PORT_FILE: "/tmp/port.json", SHOGUN_READ_ONLY: "1" } });
    expect((req as unknown as { env: Record<string, string> }).env.SHOGUN_PROBE_OUT).toBeUndefined();
    expect(req!.workdir.startsWith(base)).toBe(true);
    expect(existsSync(req!.workdir)).toBe(false);
  });

  it("says the session ended without running it when its stream has no tool result with the guard's nonce", async () => {
    const base = tmp();
    const run = async (cmd: string, args: string[]) => {
      if (cmd === "bash") writeFileSync(join(dirname(args[0]!), "probe.asked"), JSON.stringify({ nonce: "n0nce" }));
      return { code: 0, stdout: cmd === "bash" ? `${JSON.stringify({ type: "result", result: "DONE" })}\n` : "", stderr: "" };
    };
    const outcome = await probeSession({ agent: { probeLaunch: () => ({ files: {}, script: "" }) }, repo: "/repo", project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "auto", model: null, envFile: null, closedDirs: [], tmp: base, run });
    expect(outcome).toEqual({ error: "the session ended without running it: DONE" });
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
