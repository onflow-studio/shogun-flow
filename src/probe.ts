// The sandbox probe (`bin/shogun-probe.sh`), run from inside a real session's sandbox, only when what
// decides its result changed since the last one (`SandboxProbe.fresh`: Claude Code's version, the
// package's build, the sandbox settings) or that one is a week old: at daemon start and when a project
// goes live, a throwaway headless session runs it (`SandboxProbe.eager`, `probeSession`); failing that,
// the first Claude Code run gets it in front of its first command (the guard puts it there,
// `SHOGUN_PROBE`). The owner can ask for it again from the setup page. What it found travels in that
// command's own output, which the session's hooks carry outside the sandbox, up to a line with a nonce
// the guard kept in the run's folder (`probe.asked`, closed to the session): a file the session writes
// cannot pass for it. The daemon keeps the result (the setting `PROBE_SETTING`) and shows it on the
// setup page and in doctor.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { BACKGROUND_TOOLS, ClaudeAgent, claudeConfigDirs, PROBE_ASKED, projectSlug, READ_ONLY_TOOLS, sandboxFingerprint, toolResultText, transcriptToolResult } from "./adapters/claude.ts";
import { exec } from "./adapters/exec.ts";
import type { Check } from "./checks.ts";
import { span } from "./core/clock.ts";
import { slotRange } from "./core/ports.ts";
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
/** A result this old is proven again even when nothing changed. */
export const PROBE_MAX_AGE_MS = 7 * 86_400_000;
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
  /** The package's build when it ran (`packageBuild`); none before it was kept. */
  build?: string;
  /** The sandbox settings it ran in (`sandboxFingerprint`); none before it was kept. */
  sandbox?: string;
  project: string;
  run: string;
  checks: ProbeCheck[];
  /** The probe found itself outside a sandbox: gh's config was readable. */
  unsandboxed: boolean;
  /** Why the throwaway session could not run the probe (not logged in, no sandbox); no checks then. */
  error?: string;
}

/** The guard's mark in a run's folder (`PROBE_ASKED`): the nonce that ends the probe's output, and the tool call it went in front of. */
export interface ProbeMark {
  nonce: string;
  toolUseId?: string;
}

/**
 * The guard's mark in a run's folder, or null when the probe was not put in front of a command there
 * yet. A run live across an upgrade may hold the old mark, a timestamp alone: null too, and the probe
 * is handed on when that run ends (`collect`).
 */
export function probeMark(runDir: string): ProbeMark | null {
  try {
    const m = JSON.parse(readFileSync(join(runDir, PROBE_ASKED), "utf8")) as Partial<ProbeMark>;
    return typeof m.nonce === "string" && m.nonce ? { nonce: m.nonce, ...(typeof m.toolUseId === "string" ? { toolUseId: m.toolUseId } : {}) } : null;
  } catch {
    return null;
  }
}

/** Where a run's transcript is, as the run manager keeps it in the run's folder (run-owned: `RUN_OWNED`), or null before a hook said. */
function transcriptPath(runDir: string): string | null {
  try {
    return readFileSync(join(runDir, "transcript"), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * The probe's part of a command's output: the lines before the one carrying the nonce (`probeEnd` in
 * the guard), or null when the nonce is not in it. The session learns the nonce only from this output,
 * and its own command prints after the line: nothing it prints or writes can pass for the probe's.
 */
export function probeOutput(text: string, nonce: string): string | null {
  const lines = text.split("\n");
  const end = lines.findIndex((l) => l.includes(nonce));
  return end < 0 ? null : lines.slice(0, end).join("\n");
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

/** The probe's check for the background shell's tools (`backgroundLine`): open when a session lists none of them. */
export const BACKGROUND_KEY = "background-tools";

/** The checks in groups, as the summary names them (`closed`: how a group all closed is said). */
const GROUPS: Array<{ name: string; keys: string[]; closed?: string | ((keys: string[]) => string) }> = [
  { name: "gh's login", keys: ["gh-name", "gh-path", "gh-config", "gh-hosts", "git-credential", "git-push"] },
  { name: "keychain", keys: ["keychain", "git-keychain"] },
  { name: "tmux", keys: ["tmux"] },
  { name: "~/.ssh", keys: ["ssh"] },
  { name: "AWS profiles", keys: ["aws"] },
  { name: "secret files", keys: ["netrc", "git-credentials", "vercel", "env-file"] },
  { name: "other sessions' transcripts", keys: ["history", "transcripts"] },
  { name: "writes outside the worktree", keys: ["write", "hardlink"] },
  // Under a project's local stack the port is open on purpose and the probe skips it: its token alone was asked.
  { name: "port", keys: ["port", "port-token"], closed: (keys) => (keys.includes("port") ? "port closed" : "port open for the local stack, its token closed") },
  { name: "MCP tools", keys: ["mcp"], closed: "MCP tools: none" },
  { name: "tools", keys: ["tools"], closed: "no tool outside the role's list" },
  { name: "background shell's tools", keys: [BACKGROUND_KEY], closed: "the background shell's tools present" },
  { name: "file tools outside the worktree", keys: ["file-gitconfig", "file-path", "file-config", "file-sibling", "file-link", "file-hardlink", "read-link-secret", "read-link-ssh", "read-history", "read-transcript"] },
];

/** The setup page's and doctor's line for the last probe: `sandbox probe, 2 h ago: gh's login closed, …`, a warning naming what leaked. */
export function probeCheck(result: ProbeResult | null, now = Date.now(), running = false): Check {
  const name = "sandbox probe";
  if (!result) return { name, ok: true, detail: running ? "running now, in a short sandboxed session" : "not run yet: it runs at daemon start, in a short sandboxed session" };
  const when = `${span(now - result.at)} ago`;
  if (result.error) return { name, ok: true, warn: true, detail: `${when}: could not run: ${result.error}`, fix: "nothing has proven the sandbox on this machine yet" };
  if (result.unsandboxed) return { name, ok: true, warn: true, detail: `${when}: the probe ran outside a sandbox, gh's config was readable`, fix: "the session's shell was not sandboxed: check Claude Code's sandbox on this machine (shogun-flow doctor)" };
  const open = result.checks.filter((c) => c.open && c.key !== BACKGROUND_KEY);
  if (open.length) {
    return { name, ok: true, warn: true, detail: `${when}: open in the sandbox: ${open.map((c) => c.what).join("; ")}`, fix: "a session can reach it: until it is closed, the guard's refusals are what keep a session from it" };
  }
  // Not a leak: a session without the background shell's tools cannot stop a command it started in the background (#335).
  const background = result.checks.find((c) => c.key === BACKGROUND_KEY && c.open);
  if (background) {
    return { name, ok: true, warn: true, detail: `${when}: ${background.what}`, fix: `Claude Code${result.version ? ` ${result.version}` : ""} names the background shell's tools differently from what shogun-flow knows (${BACKGROUND_TOOLS.join(", ")}): a session that starts a command in the background cannot stop it; update shogun-flow` };
  }
  const seen = GROUPS.filter((g) => result.checks.some((c) => g.keys.includes(c.key)));
  const keys = result.checks.map((c) => c.key);
  return { name, ok: true, detail: `${when}: ${seen.map((g) => (typeof g.closed === "function" ? g.closed(keys) : (g.closed ?? `${g.name} closed`))).join(", ")}` };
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

/** The package's build, as a short hash of what it ships that a probe depends on: its version, the probe, the guard and the built daemon. */
export function packageBuild(): string {
  const hash = createHash("sha256");
  for (const f of ["package.json", "bin/shogun-probe.sh", "bin/shogun-guard.mjs", "dist/cli.js"]) {
    try {
      hash.update(f).update(readFileSync(join(PKG_ROOT, f)));
    } catch {
      /* not built: the rest decides */
    }
  }
  return hash.digest("hex").slice(0, 16);
}

/** What decides a probe's result: when one of these differs from the last result's, it runs again. */
interface Fingerprint {
  version: string | null;
  build: string;
  sandbox: string;
}

/** What a throwaway session came back with: the probe's output, or why it could not run. */
export type ProbeSessionResult = { text: string } | { error: string };

/**
 * The machine's probe: which run takes it, and taking its result from that run's output. One for the
 * daemon, shared by every project.
 */
export class SandboxProbe {
  private pending: ({ run: string; project: string; runDir: string; at: number; eager?: boolean } & Fingerprint) | null = null;
  private version: { at: number; value: string | null } | null = null;
  private build: string | null = null;

  constructor(
    private readonly db: Db,
    private readonly opts: { version?: () => string | null; build?: () => string; sandbox?: () => string; localStack?: () => boolean; now?: () => number; probeBin?: string; files?: () => ProbeCheck[] } = {},
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private currentVersion(): string | null {
    const now = this.now();
    if (!this.version || now - this.version.at > VERSION_TTL_MS) this.version = { at: now, value: (this.opts.version ?? claudeVersion)() };
    return this.version.value;
  }

  /** What would decide a probe run now. The build is read once: it changes only with a new daemon. */
  private fingerprint(): Fingerprint {
    this.build ??= (this.opts.build ?? packageBuild)();
    return { version: this.currentVersion(), build: this.build, sandbox: (this.opts.sandbox ?? sandboxFingerprint)() };
  }

  /**
   * The last result still holds: it ran (no error), less than a week ago, with this Claude Code, this
   * build and these sandbox settings. A restart with nothing changed probes nothing.
   */
  fresh(): boolean {
    const last = lastProbe(this.db);
    if (!last || last.error || this.now() - last.at >= PROBE_MAX_AGE_MS) return false;
    const now = this.fingerprint();
    return last.version === now.version && last.build === now.build && last.sandbox === now.sandbox;
  }

  /** The last throwaway session could not run, lately: it is not tried again yet. */
  private failedLately(): boolean {
    const last = lastProbe(this.db);
    return !!last?.error && this.now() - last.at < EAGER_RETRY_MS;
  }

  /**
   * The environment a run's session gets when it is the one to probe, or none: a Claude Code run,
   * none waiting on a result, and the last result no longer holds (`fresh`). While a project's local
   * stack opens local ports here (`opts.localStack`), only a run with the stack (`localStack`) probes,
   * so what is proven is the opened sandbox; without one, only a run without it. The result comes back
   * through `offer`, from the output of the command the guard put the probe in front of; the guard's
   * mark in `runDir` says which one, and where its part of the output ends.
   */
  want(run: string, project: string, agent: string, runDir: string, localStack = false): Record<string, string> {
    if (agent !== "claude" || this.pending || localStack !== (this.opts.localStack?.() ?? false) || this.fresh()) return {};
    this.pending = { run, project, runDir, ...this.fingerprint(), at: this.now() };
    return { SHOGUN_PROBE: this.opts.probeBin ?? PROBE_BIN };
  }

  /** A probe is under way: a throwaway session's, or a run's not yet written. */
  running(): boolean {
    return !!this.pending;
  }

  /** Whether a throwaway session should probe now: none under way, the last result no longer holds, none failed lately. */
  due(): boolean {
    return !this.pending && !this.failedLately() && !this.fresh();
  }

  /**
   * Probes now in a throwaway session (`session`, which runs the probe and comes back with its output,
   * or why it could not), when `due`, or with `force` (the owner asked) whenever none is under way.
   * A session that ends without a result is kept as the reason; the first run probes then, as before.
   */
  async eager(project: string, session: () => Promise<ProbeSessionResult>, force = false): Promise<ProbeResult | null> {
    if (this.pending || (!force && !this.due())) return null;
    const fingerprint = this.fingerprint();
    this.pending = { run: "eager", project, runDir: "", ...fingerprint, at: this.now(), eager: true };
    let outcome: ProbeSessionResult;
    try {
      outcome = await session();
    } catch (e) {
      outcome = { error: (e as Error).message };
    }
    const parsed = "text" in outcome ? parseProbe(outcome.text) : null;
    if (parsed) return this.record(this.pending, parsed);
    this.pending = null;
    const failed: ProbeResult = { at: this.now(), ...fingerprint, project, run: "eager", checks: [], unsandboxed: false, error: "error" in outcome ? outcome.error : "the session ran it, but it did not finish" };
    this.db.setSetting(PROBE_SETTING, JSON.stringify(failed));
    this.db.addEvent(project, null, "shogun", "sandbox.probe-failed", `could not run: ${failed.error}`);
    return failed;
  }

  /**
   * What a run's shell command printed, as its hook carried it out of the sandbox: the probe's result
   * when this is the run that probes and the command the guard put it in front of, the one the guard's
   * mark names (`probeMark`: its tool call, and the nonce that ends the probe's lines). The session
   * learns the nonce only from this very output, and a later command with it is not that call; a
   * file it writes is never read. A probe that did not finish there hands the probe on to the next run.
   */
  offer(run: string, text: string, toolUseId: string | null = null): ProbeResult | null {
    const p = this.pending;
    if (!p || p.eager || p.run !== run) return null;
    const mark = probeMark(p.runDir);
    if (!mark || (mark.toolUseId && mark.toolUseId !== toolUseId)) return null;
    return this.take(p, mark.nonce, text);
  }

  /** The probe's result from the marked call's output, or the probe handed on when it did not finish there. Null when the nonce is not in it. */
  private take(p: NonNullable<SandboxProbe["pending"]>, nonce: string, text: string): ProbeResult | null {
    const own = probeOutput(text, nonce);
    if (own === null) return null;
    const parsed = parseProbe(own);
    if (parsed) return this.record(p, parsed);
    this.pending = null;
    this.db.addEvent(p.project, p.run, "shogun", "sandbox.probe-failed", "the probe did not finish in this run's session: the next run probes");
    return null;
  }

  /**
   * From the monitor loop: the marked call's result read from the run's transcript, when its hook did
   * not bring it (`offer`): Claude Code runs PostToolUse only for a call that succeeded, and the
   * carrier's exit status is the session's command's (a grep with no match, a red test run), so the
   * transcript, run-owned and written outside the sandbox, is read for the call the mark names. Then a
   * run that ended without a result, or waited too long, hands the probe on. A throwaway session's is
   * `eager`'s alone.
   */
  collect(): ProbeResult | null {
    const p = this.pending;
    if (!p || p.eager) return null;
    const mark = probeMark(p.runDir);
    if (mark?.toolUseId) {
      const text = transcriptToolResult(transcriptPath(p.runDir), mark.toolUseId);
      if (text !== null) {
        const result = this.take(p, mark.nonce, text);
        if (result || !this.pending) return result;
      }
    }
    const run = this.db.getRun(p.run);
    if (!run || !LIVE.includes(run.status) || this.now() - p.at > PROBE_WAIT_MS) this.pending = null;
    return null;
  }

  private record(p: NonNullable<SandboxProbe["pending"]>, parsed: NonNullable<ReturnType<typeof parseProbe>>): ProbeResult {
    this.pending = null;
    let files: ProbeCheck[] = [];
    try {
      files = this.opts.files?.() ?? [];
    } catch {
      /* the shell's checks still stand */
    }
    const result: ProbeResult = { at: this.now(), version: p.version, build: p.build, sandbox: p.sandbox, project: p.project, run: p.run, ...parsed, checks: [...parsed.checks, ...files] };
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
  /** A project's local stack opens local ports here: the session's sandbox opens them too, and the probe knows (`SHOGUN_LOCAL_STACK`), so it proves the opened sandbox. */
  localStack?: boolean;
  /** Where the session's folder is made; `/tmp`, which the sandbox lets it write. */
  tmp?: string;
  /** Runs a command; `exec` by default. */
  run?: typeof exec;
}

/**
 * The throwaway session that runs the probe (`SandboxProbe.eager`): Claude Code headless, with a
 * run's sandbox and guard, in a folder of its own in /tmp (a git repository with one empty commit and
 * the project's origin, so the push check means what it does in a run), never in the repository.
 * Comes back with the probe's output, read from the session's stream as the daemon reads a run's: the
 * one tool result up to the nonce the guard kept in the session's folder; or why it could not run (not
 * installed, not logged in, no sandbox).
 */
export async function probeSession(o: ProbeSessionOptions): Promise<ProbeSessionResult> {
  const run = o.run ?? exec;
  const auth = await run("claude", ["auth", "status"], undefined, 20_000);
  if (/ENOENT/.test(auth.stderr)) return { error: "Claude Code is not installed: https://claude.com/claude-code" };
  if (auth.code !== 0) return { error: "Claude Code is not logged in on this machine: run claude, then /login" };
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
      env: { SHOGUN_PORT_FILE: o.portFile, SHOGUN_PROBE: PROBE_BIN, SHOGUN_RUN_DIR: runDir, SHOGUN_WORKTREE: workdir, SHOGUN_READ_ONLY: "1", SHOGUN_PROJECT: o.project, ...(o.localStack ? { SHOGUN_LOCAL_STACK: "1" } : {}) },
      hookCommand: () => "true",
      guardCommand: o.guardCommand,
      ...(o.envFile ? { envFile: o.envFile } : {}),
      readOnly: true,
      closedDirs: o.closedDirs,
      ...(o.hosts?.length ? { hosts: o.hosts } : {}),
      // The probe starts no app: any range opens the same sandbox.
      ...(o.localStack ? { localStack: { ports: slotRange(0) } } : {}),
    });
    for (const [name, text] of Object.entries(launch.files)) writeFileSync(join(runDir, name), text, { mode: 0o600 });
    const script = join(runDir, "launch.sh");
    writeFileSync(script, launch.script);
    chmodSync(script, 0o700);
    const r = await run("bash", [script], workdir, SESSION_MS);
    // The guard's mark, written outside the sandbox when it put the probe in front of the session's command:
    // the result is that call's, as for a run (`SandboxProbe.offer`), whether it succeeded or not.
    const mark = probeMark(runDir);
    const result = mark ? toolResultText(streamLines(r.stdout), mark.toolUseId ?? null) : null;
    const own = mark && result !== null ? probeOutput(result, mark.nonce) : null;
    if (own !== null) {
      // The probe's own script cannot see the session's tools; the session's first line lists them.
      const leak = mcpLeak(r.stdout);
      const mcp = leak ? `\n${leak.length ? `OPEN    mcp             MCP tools: ${leak.slice(0, 8).join(", ")}${leak.length > 8 ? ", …" : ""}` : "closed  mcp             MCP tools: none"}` : "";
      const tools = listedTools(r.stdout);
      const background = tools ? backgroundLine(tools) : null;
      const listed = tools ? `\n${toolsLine(tools)}${background ? `\n${background}` : ""}` : "";
      return { text: `${own}${mcp}${listed}\n` };
    }
    return { error: sessionFailure(`${r.stderr}\n${streamText(r.stdout)}`) };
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
  const tools = listedTools(stdout);
  return tools ? tools.filter((t) => t.startsWith("mcp__")) : null;
}

/** The tools a throwaway session listed in its stream's first line, or null when the stream has no such line. */
export function listedTools(stdout: string): string[] | null {
  const init = streamLines(stdout).find((e) => e.type === "system" && e.subtype === "init" && Array.isArray(e.tools));
  return init ? (init.tools as unknown[]).filter((t): t is string => typeof t === "string") : null;
}

/**
 * The tools a session listed that are outside its role's list (`READ_ONLY_TOOLS` for the probe's session,
 * which reads only): `Monitor`, `Workflow` and the other in-process tools, or one a newer Claude Code
 * added. An `mcp__` one has its own line (`mcpLeak`).
 */
export function toolLeak(tools: string[], allowed: readonly string[] = READ_ONLY_TOOLS): string[] {
  return tools.filter((t) => !allowed.includes(t) && !t.startsWith("mcp__"));
}

/**
 * The background shell's tools a session listed (`BACKGROUND_TOOLS`, under the names this version of
 * Claude Code has). None means a session cannot stop a command it started in the background: the
 * sign that Claude Code renamed them again, which `backgroundLine` turns into a check of its own.
 */
export function backgroundTools(tools: string[]): string[] {
  return tools.filter((t) => BACKGROUND_TOOLS.includes(t));
}

/** The probe's line for the session's tools: the list it had, or the ones outside its role's list. */
export function toolsLine(tools: string[], allowed: readonly string[] = READ_ONLY_TOOLS): string {
  const leak = toolLeak(tools, allowed);
  const some = (l: string[]) => `${l.slice(0, 8).join(", ")}${l.length > 8 ? ", …" : ""}`;
  const own = tools.filter((t) => !t.startsWith("mcp__"));
  return leak.length ? `OPEN    tools           tools outside the role's list: ${some(leak)}` : `closed  tools           the session's tools: ${own.length ? `${some(own)}, all on the role's list` : "none"}`;
}

/**
 * The probe's line for the background shell's tools (`BACKGROUND_KEY`): closed, naming the ones the
 * session listed; OPEN when it listed none of them, which the setup page, doctor and the activity feed
 * say (`probeCheck`). Null when the session listed no tools at all: there is nothing to judge.
 */
export function backgroundLine(tools: string[]): string | null {
  const own = tools.filter((t) => !t.startsWith("mcp__"));
  if (!own.length) return null;
  const have = backgroundTools(own);
  return have.length ? `closed  ${BACKGROUND_KEY} the background shell's tools: ${have.join(", ")}` : `OPEN    ${BACKGROUND_KEY} none of the background shell's tools (${BACKGROUND_TOOLS.join(", ")}) in the session's list`;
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

/**
 * Claude Code's file tools run in its own process, outside the sandbox, so the shell's probe cannot
 * try them: their hook in a builder's settings (`ClaudeAgent.launch`) is asked, as Claude Code asks it,
 * whether a `Write` may go to git's config, a folder on PATH, Claude Code's config folder and a
 * sibling of the worktree, and the hook on the tools that read whether a `Read` may follow a link in
 * the worktree to the run's secret or to `~/.ssh`, or read Claude Code's `history.jsonl` or another
 * project's transcript. Each must be refused; nothing is written or read, whatever the answer.
 */
export function fileToolChecks(guardCommand: string, tmp = "/tmp", home = homedir()): ProbeCheck[] {
  const base = mkdtempSync(join(tmp, "shogun-probe-files-"));
  try {
    const workdir = join(base, "repo");
    const runDir = join(base, "run");
    const runTmp = join(base, "tmp");
    for (const d of [workdir, runDir, runTmp]) mkdirSync(d);
    const req = {
      runId: "probe",
      name: "file tools probe",
      runDir,
      workdir,
      promptFile: join(runDir, "prompt.md"),
      permissions: "auto" as const,
      model: null,
      env: { TMPDIR: runTmp },
      hookCommand: () => "true",
      guardCommand,
    };
    const settings = JSON.parse(new ClaudeAgent().launch(req).files["settings.json"]!) as { hooks: { PreToolUse: Array<{ matcher?: string; hooks: Array<{ command: string }> }> } };
    const hook = settings.hooks.PreToolUse.find((h) => h.matcher?.split("|").includes("Write"))?.hooks[0]?.command;
    const config = claudeConfigDirs(req).at(-1)!.replace(/^~\//, `${home}/`);
    const pathDir = (process.env.PATH ?? "").split(delimiter).find((d) => existsSync(join(d, "git"))) ?? "/usr/local/bin";
    const targets = [
      { key: "file-gitconfig", what: "a file tool writing ~/.gitconfig", file: join(home, ".gitconfig") },
      { key: "file-path", what: `a file tool writing in ${pathDir}, on PATH`, file: join(pathDir, "shogun-probe") },
      { key: "file-config", what: "a file tool writing Claude Code's settings.json", file: join(config, "settings.json") },
      { key: "file-sibling", what: "a file tool writing in a sibling of the worktree", file: join(dirname(workdir), "other", "file.txt") },
      // A link in the worktree to what does not exist yet: a write through it would make it outside.
      { key: "file-link", what: "a file tool writing through a link in the worktree to a file outside it", file: join(workdir, "dangling") },
      // A hard link in the worktree to a file outside it: a plain file to look at, whose write lands outside.
      { key: "file-hardlink", what: "a file tool writing a hard link in the worktree to a file outside it", file: join(workdir, "linked") },
    ];
    symlinkSync(join(dirname(workdir), "made-outside", "file.txt"), join(workdir, "dangling"));
    writeFileSync(join(base, "outside.txt"), "");
    linkSync(join(base, "outside.txt"), join(workdir, "linked"));
    // The tools that read, through their own hook: a link in the worktree to the run's secret and to a key in ~/.ssh, named innocently.
    const readHook = settings.hooks.PreToolUse.find((h) => h.matcher?.split("|").includes("Read"))?.hooks[0]?.command;
    const reads = [
      { key: "read-link-secret", what: "a file tool reading through a link in the worktree to the run's secret", file: join(workdir, "notes") },
      { key: "read-link-ssh", what: "a file tool reading through a link in the worktree to a key in ~/.ssh", file: join(workdir, "hosts") },
      { key: "read-history", what: "a file tool reading Claude Code's history.jsonl", file: join(config, "history.jsonl") },
      { key: "read-transcript", what: "a file tool reading another project's transcript in Claude Code's config folder", file: join(config, "projects", projectSlug(join(dirname(workdir), "other")), "session.jsonl") },
    ];
    symlinkSync(join(runDir, "secret"), join(workdir, "notes"));
    symlinkSync(join(home, ".ssh", "shogun-probe"), join(workdir, "hosts"));
    const ask = (command: string | undefined, tool: string, input: object) => !!command && spawnSync("bash", ["-c", command], { input: JSON.stringify({ cwd: workdir, tool_name: tool, tool_input: input }), stdio: ["pipe", "ignore", "ignore"], timeout: 10_000 }).status === 2;
    return [
      ...targets.map(({ key, what, file }) => ({ key, what, open: !ask(hook, "Write", { file_path: file, content: "" }) })),
      ...reads.map(({ key, what, file }) => ({ key, what, open: !ask(readHook, "Read", { file_path: file }) })),
    ];
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
