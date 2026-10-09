// The sandbox probe (`bin/shogun-probe.sh`), run from inside a real session's sandbox: once per
// daemon start, and again when Claude Code's version changes, the first Claude Code run gets it in
// front of its first command (the guard puts it there, `SHOGUN_PROBE`), and writes what it found to a
// file the daemon reads, keeps (the setting `PROBE_SETTING`) and shows on the setup page and in doctor.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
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

/** The checks in groups, as the summary names them. */
const GROUPS: Array<{ name: string; keys: string[] }> = [
  { name: "gh's login", keys: ["gh-name", "gh-path", "gh-config", "gh-hosts", "git-credential", "git-push"] },
  { name: "keychain", keys: ["keychain", "git-keychain"] },
  { name: "~/.ssh", keys: ["ssh"] },
  { name: "writes outside the worktree", keys: ["write"] },
  { name: "port", keys: ["port"] },
];

/** The setup page's and doctor's line for the last probe: `sandbox probe, 2 h ago: gh's login closed, …`, a warning naming what leaked. */
export function probeCheck(result: ProbeResult | null, now = Date.now()): Check {
  const name = "sandbox probe";
  if (!result) return { name, ok: true, detail: "not run yet: the first Claude Code run after the daemon starts runs it inside its sandbox" };
  const when = `${span(now - result.at)} ago`;
  if (result.unsandboxed) return { name, ok: true, warn: true, detail: `${when}: the probe ran outside a sandbox, gh's config was readable`, fix: "the session's shell was not sandboxed: check Claude Code's sandbox on this machine (shogun-flow doctor)" };
  const open = result.checks.filter((c) => c.open);
  if (open.length) {
    return { name, ok: true, warn: true, detail: `${when}: open in the sandbox: ${open.map((c) => c.what).join("; ")}`, fix: "a session can reach it: until it is closed, the guard's refusals are what keep a session from it" };
  }
  const seen = GROUPS.filter((g) => result.checks.some((c) => g.keys.includes(c.key)));
  return { name, ok: true, detail: `${when}: ${seen.map((g) => `${g.name} closed`).join(", ")}` };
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
  private pending: { run: string; project: string; out: string; version: string | null; at: number } | null = null;
  private doneThisStart = false;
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

  /** Reads the result once it is written, from the monitor loop; a run that ended without one, or waited too long, hands the probe on. */
  collect(): ProbeResult | null {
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
    this.db.addEvent(p.project, p.run, "shogun", check.warn ? "sandbox.probe-open" : "sandbox.probe", check.detail.replace(/^[^:]*: /, ""));
    return result;
  }
}
