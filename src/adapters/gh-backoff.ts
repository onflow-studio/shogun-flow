// GitHub's patience, kept in one place for every project on the same login: a rate limit or an
// outage pauses every `gh` call to that host until the limit resets or the host answers again, said
// once when it starts and once when it ends. And how often a quiet repository is asked for its queue.
import { exec, type ExecResult } from "./exec.ts";

/** What a failed `gh` call says of GitHub itself, when it says anything. */
export type Trouble = { kind: "rate-limit"; resetAt: number | null; secondary: boolean; resource: "core" | "graphql" } | { kind: "outage" };

const RATE_LIMIT = /\brate limit|abuse detection|\bHTTP 429\b/i;
const SECONDARY = /secondary rate limit|abuse detection|\bHTTP 429\b/i;
const OUTAGE = /error connecting to|could not resolve host|no such host|dial tcp|i\/o timeout|connection (refused|reset)|TLS handshake timeout|network is unreachable|unexpected EOF|\bHTTP 50[234]\b/i;

const header = (text: string, name: string) => new RegExp(`^${name}:\\s*(\\d+)\\s*$`, "im").exec(text)?.[1];

/**
 * A failed call's words (gh's stderr, and the response's headers when the call asked for them with
 * `gh api -i`) as trouble with GitHub: a rate limit (HTTP 403 or 429 naming one, the secondary ones
 * too) with its reset time when `retry-after` or `x-ratelimit-reset` says it, or the host out of reach.
 * Null for any other failure: GitHub answered.
 */
export function readTrouble(text: string, now: number): Trouble | null {
  if (RATE_LIMIT.test(text)) {
    const retry = header(text, "retry-after");
    const reset = header(text, "x-ratelimit-reset");
    const spent = header(text, "x-ratelimit-remaining") === "0";
    const resetAt = retry ? now + Number(retry) * 1000 : reset && spent ? Number(reset) * 1000 : null;
    return { kind: "rate-limit", resetAt, secondary: SECONDARY.test(text), resource: /graphql/i.test(text) ? "graphql" : "core" };
  }
  return OUTAGE.test(text) ? { kind: "outage" } : null;
}

/** The first wait after an outage starts, doubled at each try that fails. */
export const OUTAGE_BASE_MS = 30_000;
/** A rate limit with no reset time (a secondary one): GitHub asks for a minute at least. */
export const LIMIT_BASE_MS = 60_000;
/** The longest wait between two tries while nobody knows when GitHub is back. */
export const BACKOFF_CAP_MS = 5 * 60_000;
/** Past the reset time, so the first call after it is not the one that finds the window still closed. */
export const RESET_MARGIN_MS = 5_000;
/** A reset time further away than GitHub's windows last is not believed. */
const RESET_MAX_MS = 65 * 60_000;
/** One call tries the host once its wait is over; the others wait for its answer this long at most. */
const PROBE_MS = 90_000;

/** The wait before try `tries` (0: the first): `base` doubled each time, `cap` at most. */
export function backoffMs(tries: number, base = OUTAGE_BASE_MS, cap = BACKOFF_CAP_MS): number {
  return Math.min(cap, base * 2 ** Math.max(0, tries));
}

/** How long the calls wait for a trouble met for the `tries`-th time in a row. */
export function pauseMs(trouble: Trouble, tries: number, now: number): number {
  if (trouble.kind === "outage") return backoffMs(tries);
  if (trouble.resetAt !== null && trouble.resetAt > now) return Math.min(RESET_MAX_MS, trouble.resetAt - now + RESET_MARGIN_MS);
  return backoffMs(tries, LIMIT_BASE_MS);
}

/** What a paused call fails with: the same words all through one pause, so nothing that compares them sees a change. */
export const PAUSED = "GitHub calls are paused";
export const isPaused = (text: string) => text.startsWith(PAUSED);

const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const spanWords = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

interface Pause {
  kind: Trouble["kind"];
  since: number;
  until: number;
  tries: number;
  /** When a call was let through to try the host, while its answer is awaited. */
  probing: number | null;
}

/**
 * The pauses, one per host. Every project's adapters share one gate, so a limit one repository
 * runs into is not found again by the nine others: while a host is paused its calls fail at once
 * with `PAUSED`, without running gh. Once the wait is over one call goes through: an answer ends
 * the pause, the same trouble again starts a longer wait without another word.
 */
export class GhGate {
  private pauses = new Map<string, Pause>();
  /** Told once when a pause starts (`github.paused`) and once when it ends (`github.resumed`). */
  onChange: ((type: "github.paused" | "github.resumed", line: string) => void) | null = null;

  constructor(readonly now: () => number = Date.now) {}

  /** Why a call to the host may not run now, or null when it may (as the one that tries the host, once its wait is over). */
  blocked(host: string): string | null {
    const p = this.pauses.get(host);
    if (!p) return null;
    const now = this.now();
    if (now >= p.until && (p.probing === null || now - p.probing >= PROBE_MS)) {
      p.probing = now;
      return null;
    }
    return p.kind === "rate-limit" ? `${PAUSED} until ${clock(p.until)}: the API rate limit of ${host} was reached` : `${PAUSED}: ${host} cannot be reached, trying again shortly`;
  }

  /** The host answered (a failure of its own, a 404, is an answer too): a pause is over. */
  answered(host: string): void {
    const p = this.pauses.get(host);
    if (!p) return;
    this.pauses.delete(host);
    this.onChange?.("github.resumed", `${host} answers again after ${spanWords(this.now() - p.since)}: GitHub calls go on`);
  }

  /** A call met trouble: the pause starts, or goes on for longer when it was the call trying the host. */
  trouble(host: string, trouble: Trouble): void {
    const now = this.now();
    const p = this.pauses.get(host);
    if (p) {
      // Calls already under way when the pause started fail too: only the one trying the host lengthens it.
      if (p.probing === null && now < p.until) return;
      p.tries += p.kind === trouble.kind ? 1 : 0;
      p.kind = trouble.kind;
      p.until = now + pauseMs(trouble, p.tries, now);
      p.probing = null;
      return;
    }
    const until = now + pauseMs(trouble, 0, now);
    this.pauses.set(host, { kind: trouble.kind, since: now, until, tries: 0, probing: null });
    this.onChange?.(
      "github.paused",
      trouble.kind === "rate-limit"
        ? `the API rate limit of ${host} was reached: GitHub calls are paused until ${clock(until)}`
        : `${host} cannot be reached: GitHub calls are paused and tried again with a growing wait, ${spanWords(BACKOFF_CAP_MS)} at most`,
    );
  }

  /** A rate limit's reset time learnt after the pause started (gh's error does not carry it). */
  resetAt(host: string, at: number): void {
    const p = this.pauses.get(host);
    const now = this.now();
    if (p?.kind === "rate-limit" && at > now) p.until = now + Math.min(RESET_MAX_MS, at - now + RESET_MARGIN_MS);
  }

  /** Until when the host is paused; null when it is not. */
  pausedUntil(host: string): number | null {
    return this.pauses.get(host)?.until ?? null;
  }
}

/** The one gate of the daemon: every GitHub adapter's `gh` goes through it. */
export const githubGate = new GhGate();

type Run = (args: string[], cwd: string) => Promise<ExecResult>;

/** The host of a git remote's address (`git@github.com:acme/widgets.git`, `https://github.com/acme/widgets`). */
export function remoteHost(url: string): string | null {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([^:/\s]+)[:/]/i.exec(url.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * `run` behind the gate: a call to a paused host fails at once, and each call that does run says
 * whether GitHub answered. `hostOf` names the host a folder's `gh` talks to; `reset` asks when a
 * spent rate limit resets, for an error that did not say.
 */
export function gated(run: Run, gate: GhGate, hostOf: (cwd: string) => Promise<string>, reset?: (cwd: string, resource: "core" | "graphql") => Promise<number | null>): Run {
  return async (args, cwd) => {
    const host = await hostOf(cwd);
    const why = gate.blocked(host);
    if (why) return { code: 1, stdout: "", stderr: why };
    const r = await run(args, cwd);
    // With `gh api -i` the response's headers come before its body: a rate limit's own reset time is there.
    const trouble = r.code === 0 ? null : readTrouble(`${r.stderr}\n${r.stdout.startsWith("HTTP/") ? r.stdout.slice(0, 4000) : ""}`, gate.now());
    // A gh that was ended on its timeout said nothing either way.
    if (!trouble && r.code !== 0 && r.stderr.startsWith("Command failed")) return r;
    if (!trouble) {
      gate.answered(host);
      return r;
    }
    gate.trouble(host, trouble);
    if (trouble.kind === "rate-limit" && trouble.resetAt === null && !trouble.secondary && reset) {
      const at = await reset(cwd, trouble.resource).catch(() => null);
      if (at) gate.resetAt(host, at);
    }
    return r;
  };
}

const hosts = new Map<string, Promise<string>>();

/** The host of the folder's origin, read once from its git config (no network): `GH_HOST` wins, github.com when it cannot be told. */
function originHost(cwd: string): Promise<string> {
  if (process.env.GH_HOST) return Promise.resolve(process.env.GH_HOST.toLowerCase());
  let host = hosts.get(cwd);
  if (!host) {
    host = exec("git", ["config", "--get", "remote.origin.url"], cwd, 10_000).then((r) => (r.code === 0 ? remoteHost(r.stdout) : null) ?? "github.com");
    hosts.set(cwd, host);
  }
  return host;
}

/** When the login's spent window resets: `gh api rate_limit`, which GitHub does not count against it. */
async function resetOf(cwd: string, resource: "core" | "graphql"): Promise<number | null> {
  const r = await exec("gh", ["api", "rate_limit", "--jq", `.resources.${resource} | select(.remaining == 0) | .reset`], cwd, 20_000);
  const at = r.code === 0 ? Number(r.stdout.trim()) * 1000 : NaN;
  return Number.isFinite(at) && at > 0 ? at : null;
}

/** `gh` as the adapters run it: behind the daemon's gate. */
export const ghRun: Run = gated((args, cwd) => exec("gh", args, cwd), githubGate, originHost, resetOf);

/**
 * How long a repository's queue is left unread while it is quiet: nothing after the first quiet
 * read (the next pass reads again), then `base` doubled at each quiet read, `cap` at most.
 */
export function idleInterval(quietReads: number, base = 60_000, cap = 5 * 60_000): number {
  return quietReads < 2 ? 0 : Math.min(cap, base * 2 ** (quietReads - 1));
}

/** A repository's pace: each read that finds nothing to do counts, and any sign of activity starts the count again. */
export class IdlePace {
  private quiet = 0;

  constructor(
    private readonly base = 60_000,
    private readonly cap = 5 * 60_000,
  ) {}

  /** A read came back, with work in the queue or without. */
  read(empty: boolean): void {
    this.quiet = empty ? this.quiet + 1 : 0;
  }

  /** A run at work, the owner on the project's page, something queued, a hook: the next read is not put off. */
  active(): void {
    this.quiet = 0;
  }

  interval(): number {
    return idleInterval(this.quiet, this.base, this.cap);
  }
}

/** A `gh api -i` answer: its status, its ETag and its body; one without headers (no `-i`) is all body. */
export function splitResponse(stdout: string): { status: number | null; etag: string | null; body: string } {
  if (!stdout.startsWith("HTTP/")) return { status: null, etag: null, body: stdout };
  const end = /\r?\n\r?\n/.exec(stdout);
  const head = end ? stdout.slice(0, end.index) : stdout;
  return { status: Number(/^HTTP\/\S+\s+(\d+)/.exec(head)?.[1] ?? NaN) || null, etag: /^etag:\s*(.+?)\s*$/im.exec(head)?.[1] ?? null, body: end ? stdout.slice(end.index + end[0].length) : "" };
}
