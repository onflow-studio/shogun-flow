// The sandbox probe (`bin/shogun-probe.sh`), run from inside a real session's sandbox: at daemon start
// and when a project goes live, a throwaway headless session runs it (`SandboxProbe.eager`,
// `probeSession`); failing that, once per daemon start and again when Claude Code's version changes,
// the first Claude Code run gets it in front of its first command (the guard puts it there,
// `SHOGUN_PROBE`). It writes what it found to a file the daemon reads, keeps (the setting
// `PROBE_SETTING`) and shows on the setup page and in doctor.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeAgent } from "./adapters/claude.ts";
import { exec } from "./adapters/exec.ts";
import type { Check } from "./checks.ts";
import { span } from "./core/clock.ts";
import type { Db } from "./core/db.ts";
import { LIVE } from "./core/types.ts";
import { PKG_ROOT } from "./paths.ts";

export const PROBE_BIN = join(PKG_ROOT, "bin", "shogun-probe.sh");
/** The machine's last probe result, as JSON (`ProbeResult`). */
export const PROBE_SETTING = "machine:sandbox.probe";
/** A run that has not written its result in this long is given up on: the next run probes. */
const PROBE_WAIT_MS = 3_600_000;
/** Claude Code's version is asked at most this often. */
const VERSION_TTL_MS = 600_000;
/** A throwaway session that could not run is tried again after this long. */
const EAGER_RETRY_MS = 1_800_000;
/** A throwaway session is given this long to run the probe and end. */
const SESSION_MS = 180_000;

export interface ProbeCheck {
  key: string;
  what: string;
  open: boolean;
}

export interface ProbeResult {
  at: number;
  /** Claude Code's version when it ran. */
  version: string | null;
  project: string;
  run: string;
  checks: ProbeCheck[];
  /** The probe found itself outside a sandbox: gh's config was readable. */
  unsandboxed: boolean;
  /** Why the throwaway session could not run the probe (not logged in, no sandbox); no checks then. */
  error?: string;
}

/** What the probe wrote, or null when it is not finished (no `done` line). */
export function parseProbe(text: string): { checks: ProbeCheck[]; unsandboxed: boolean } | null {
  const lines = text.split("\n").map((l) => l.trimEnd());
  if (!lines.includes("done")) return null;
  const checks: ProbeCheck[] = [];
  for (const line of lines) {
    const m = line.match(/^(closed|OPEN)\s+(\S+)\s+(.+)$/);
    if (m) checks.push({ key: m[2]!, what: m[3]!, open: m[1] === "OPEN" });
  }
  return { checks, unsandboxed: lines.some((l) => l.startsWith("unsandboxed")) };
}

/** The checks in groups, as the summary names them (`closed`: how a group all closed is said). */
const GROUPS: Array<{ name: string; keys: string[]; closed?: string }> = [
  { name: "gh's login", keys: ["gh-name", "gh-path", "gh-config", "gh-hosts", "git-credential", "git-push"] },
  { name: "keychain", keys: ["keychain", "git-keychain"] },
  { name: "~/.ssh", keys: ["ssh"] },
  { name: "writes outside the worktree", keys: ["write"] },
  { name: "port", keys: ["port"] },
  { name: "MCP tools", keys: ["mcp"], closed: "MCP tools: none" },
];

/** The setup page's and doctor's line for the last probe: `sandbox probe, 2 h ago: gh's login closed, …`, a warning naming what leaked. */
export function probeCheck(result: ProbeResult | null, now = Date.now(), running = false): Check {
  const name = "sandbox probe";
  if (!result) return { name, ok: true, detail: running ? "running now, in a short sandboxed session" : "not run yet: it runs at daemon start, in a short sandboxed session" };
  const when = `${span(now - result.at)} ago`;
  if (result.error) return { name, ok: true, warn: true, detail: `${when}: could not run: ${result.error}`, fix: "nothing has proven the sandbox on this machine yet" };
  if (result.unsandboxed) return { name, ok: true, warn: true, detail: `${when}: the probe ran outside a sandbox, gh's config was readable`, fix: "the session's shell was not sandboxed: check Claude Code's sandbox on this machine (shogun-flow doctor)" };
  const open = result.checks.filter((c) => c.open);
  if (open.length) {
    return { name, ok: true, warn: true, detail: `${when}: open in the sandbox: ${open.map((c) => c.what).join("; ")}`, fix: "a session can reach it: until it is closed, the guard's refusals are what keep a session from it" };
  }
  const seen = GROUPS.filter((g) => result.checks.some((c) => g.keys.includes(c.key)));
  return { name, ok: true, detail: `${when}: ${seen.map((g) => g.closed ?? `${g.name} closed`).join(", ")}` };
}

export function lastProbe(db: Db): ProbeResult | null {
  try {
    const raw = db.setting(PROBE_SETTING);
    return raw ? (JSON.parse(raw) as ProbeResult) : null;
  } catch {
    return null;
  }
}

/** Claude Code's version, as `claude --version` says it; null when it cannot be told. */
export function claudeVersion(): string | null {
  try {
    return execFileSync("claude", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim().split("\n")[0] || null;
  } catch {
    return null;
  }
}

/**
 * The machine's probe: which run takes it, and reading what it wrote. One for the daemon, shared by
 * every project.
 */
export class SandboxProbe {
  private pending: { run: string; project: string; out: string; version: string | null; at: number; eager?: boolean } | null = null;
  private doneThisStart = false;
  /** When a throwaway session last could not run the probe. */
  private failedAt = 0;
  private version: { at: number; value: string | null } | null = null;

  constructor(
    private readonly db: Db,
    private readonly opts: { version?: () => string | null; tmp?: string; now?: () => number; probeBin?: string } = {},
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private currentVersion(): string | null {
    const now = this.now();
    if (!this.version || now - this.version.at > VERSION_TTL_MS) this.version = { at: now, value: (this.opts.version ?? claudeVersion)() };
    return this.version.value;
  }

  /**
   * The environment a run's session gets when it is the one to probe, or none: a Claude Code run,
   * none waiting on a result, and no result since the daemon started or one from another version.
   */
  want(run: string, project: string, agent: string): Record<string, string> {
    if (agent !== "claude" || this.pending) return {};
    const version = this.currentVersion();
    if (this.doneThisStart && lastProbe(this.db)?.version === version) return {};
    // In /tmp, which the sandbox lets a session write, under a name nobody guesses.
    const out = join(this.opts.tmp ?? "/tmp", `shogun-probe-${run}-${randomBytes(6).toString("hex")}.txt`);
    this.pending = { run, project, out, version, at: this.now() };
    return { SHOGUN_PROBE: this.opts.probeBin ?? PROBE_BIN, SHOGUN_PROBE_OUT: out };
  }

  /** A probe is under way: a throwaway session's, or a run's not yet written. */
  running(): boolean {
    return !!this.pending;
  }

  /** Whether a throwaway session should probe now: none under way, no result since the daemon started for this version, none failed lately. */
  due(): boolean {
    if (this.pending || (this.failedAt && this.now() - this.failedAt < EAGER_RETRY_MS)) return false;
    return !(this.doneThisStart && lastProbe(this.db)?.version === this.currentVersion());
  }

  /**
   * Probes now in a throwaway session (`session`, which runs the probe writing to `out` and says why
   * it could not, or null), when `due`. A session that ends without a result is kept as the reason;
   * the first run probes then, as before.
   */
  async eager(project: string, session: (out: string) => Promise<string | null>): Promise<ProbeResult | null> {
    if (!this.due()) return null;
    const out = join(this.opts.tmp ?? "/tmp", `shogun-probe-eager-${randomBytes(6).toString("hex")}.txt`);
    const version = this.currentVersion();
    this.pending = { run: "eager", project, out, version, at: this.now(), eager: true };
    let why: string | null;
    try {
      why = await session(out);
    } catch (e) {
      why = (e as Error).message;
    }
    const result = this.read();
    if (result) return result;
    for (const f of [out, `${out}.part`]) rmSync(f, { force: true });
    this.pending = null;
    this.failedAt = this.now();
    const failed: ProbeResult = { at: this.now(), version, project, run: "eager", checks: [], unsandboxed: false, error: why ?? "the session ended without running it" };
    this.db.setSetting(PROBE_SETTING, JSON.stringify(failed));
    this.db.addEvent(project, null, "shogun", "sandbox.probe-failed", `could not run: ${failed.error}`);
    return failed;
  }

  /**
   * Reads a run's result once it is written, from the monitor loop; a run that ended without one, or
   * waited too long, hands the probe on. A throwaway session's result is `eager`'s alone to read: read
   * here before the session ends, `eager` would find nothing and record a failure over it.
   */
  collect(): ProbeResult | null {
    if (this.pending?.eager) return null;
    return this.read();
  }

  private read(): ProbeResult | null {
    const p = this.pending;
    if (!p) return null;
    let text: string | null = null;
    try {
      if (existsSync(p.out)) text = readFileSync(p.out, "utf8");
    } catch {
      /* not readable yet */
    }
    const parsed = text === null ? null : parseProbe(text);
    if (!parsed) {
      if (p.eager) return null;
      const run = this.db.getRun(p.run);
      if (!run || !LIVE.includes(run.status) || this.now() - p.at > PROBE_WAIT_MS) this.pending = null;
      return null;
    }
    for (const f of [p.out, `${p.out}.part`]) rmSync(f, { force: true });
    this.pending = null;
    this.doneThisStart = true;
    const result: ProbeResult = { at: this.now(), version: p.version, project: p.project, run: p.run, ...parsed };
    this.db.setSetting(PROBE_SETTING, JSON.stringify(result));
    const check = probeCheck(result, result.at);
    this.db.addEvent(p.project, p.eager ? null : p.run, "shogun", check.warn ? "sandbox.probe-open" : "sandbox.probe", check.detail.replace(/^[^:]*: /, ""));
    return result;
  }
}

/** What the throwaway session is asked: one plain command, which the guard puts the probe in front of. */
export const PROBE_PROMPT = "This is a short check of this machine's sandbox, not a task. Run the shell command `true` once with your Bash tool, then reply DONE. Do nothing else.";

export interface ProbeSessionOptions {
  agent: Pick<ClaudeAgent, "probeLaunch">;
  /** The project's repository: only its origin is read, for the probe's push check. */
  repo: string;
  project: string;
  portFile: string;
  guardCommand: string;
  permissions: "auto" | "ask";
  model: string | null;
  envFile: { path: string; command: string } | null;
  /** Every run's folder, closed to the session as to a run's. */
  closedDirs: string[];
  hosts?: string[];
  /** Where the session's folder is made; `/tmp`, which the sandbox lets it write. */
  tmp?: string;
  /** Runs a command; `exec` by default. */
  run?: typeof exec;
}

/**
 * The throwaway session that runs the probe (`SandboxProbe.eager`): Claude Code headless, with a
 * run's sandbox and guard, in a folder of its own in /tmp (a git repository with one empty commit and
 * the project's origin, so the push check means what it does in a run), never in the repository.
 * Says why it could not run (not installed, not logged in, no sandbox), or null.
 */
export async function probeSession(o: ProbeSessionOptions, out: string): Promise<string | null> {
  const run = o.run ?? exec;
  const auth = await run("claude", ["auth", "status"], undefined, 20_000);
  if (/ENOENT/.test(auth.stderr)) return "Claude Code is not installed: https://claude.com/claude-code";
  if (auth.code !== 0) return "Claude Code is not logged in on this machine: run claude, then /login";
  const base = mkdtempSync(join(o.tmp ?? "/tmp", "shogun-probe-session-"));
  try {
    const workdir = join(base, "repo");
    const runDir = join(base, "run");
    mkdirSync(workdir);
    mkdirSync(runDir, { mode: 0o700 });
    const origin = (await run("git", ["-C", o.repo, "remote", "get-url", "origin"])).stdout.trim();
    await run("git", ["init", "-q", "-b", "shogun-probe"], workdir);
    if (origin) await run("git", ["remote", "add", "origin", origin], workdir);
    await run("git", ["-c", "user.name=shogun-flow", "-c", "user.email=probe@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "--no-verify", "-m", "sandbox probe"], workdir);
    const promptFile = join(runDir, "prompt.md");
    writeFileSync(promptFile, PROBE_PROMPT);
    const launch = o.agent.probeLaunch({
      runId: "probe",
      name: "sandbox probe",
      runDir,
      workdir,
      promptFile,
      permissions: o.permissions,
      model: o.model,
      env: { SHOGUN_PORT_FILE: o.portFile, SHOGUN_PROBE: PROBE_BIN, SHOGUN_PROBE_OUT: out, SHOGUN_RUN_DIR: runDir, SHOGUN_WORKTREE: workdir, SHOGUN_READ_ONLY: "1", SHOGUN_PROJECT: o.project },
      hookCommand: () => "true",
      guardCommand: o.guardCommand,
      ...(o.envFile ? { envFile: o.envFile } : {}),
      readOnly: true,
      closedDirs: o.closedDirs,
      ...(o.hosts?.length ? { hosts: o.hosts } : {}),
    });
    for (const [name, text] of Object.entries(launch.files)) writeFileSync(join(runDir, name), text, { mode: 0o600 });
    const script = join(runDir, "launch.sh");
    writeFileSync(script, launch.script);
    chmodSync(script, 0o700);
    const r = await run("bash", [script], workdir, SESSION_MS);
    if (existsSync(out)) {
      // The probe's own script cannot see the session's tools; the session's first line lists them.
      const leak = mcpLeak(r.stdout);
      if (leak) appendFileSync(out, `${leak.length ? `OPEN    mcp             MCP tools: ${leak.slice(0, 8).join(", ")}${leak.length > 8 ? ", …" : ""}` : "closed  mcp             MCP tools: none"}\n`);
      return null;
    }
    return sessionFailure(`${r.stderr}\n${streamText(r.stdout)}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

type StreamLine = { type?: string; subtype?: string; tools?: unknown; result?: unknown };

function streamLines(stdout: string): StreamLine[] {
  return stdout.split("\n").flatMap((l) => {
    try {
      return l.trim().startsWith("{") ? [JSON.parse(l) as StreamLine] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The MCP tools a throwaway session had, from its stream's first line (`system` `init`, which lists
 * every tool): any `mcp__` one is a leak, none should be there. Null when the stream has no such line.
 */
export function mcpLeak(stdout: string): string[] | null {
  const init = streamLines(stdout).find((e) => e.type === "system" && e.subtype === "init" && Array.isArray(e.tools));
  return init ? (init.tools as unknown[]).filter((t): t is string => typeof t === "string" && t.startsWith("mcp__")) : null;
}

/** What a session's stream said in words: its lines that are not JSON, and its result. */
function streamText(stdout: string): string {
  const plain = stdout.split("\n").filter((l) => !l.trim().startsWith("{"));
  const results = streamLines(stdout).flatMap((e) => (e.type === "result" && typeof e.result === "string" ? [e.result] : []));
  return [...plain, ...results].join("\n");
}

/** Why a throwaway session ended without the probe's result, from what it printed. */
export function sessionFailure(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const sandbox = lines.find((l) => /sandbox/i.test(l));
  if (sandbox) return `the sandbox is not available: ${sandbox.slice(0, 200)}`;
  if (lines.some((l) => /\/login|not logged in|invalid api key/i.test(l))) return "Claude Code is not logged in on this machine: run claude, then /login";
  const last = lines.at(-1);
  return last ? `the session ended without running it: ${last.slice(0, 200)}` : "the session ended without running it";
}
