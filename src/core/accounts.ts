// The pool of agent accounts on this machine, pure: which one a run takes, which one a run stopped
// on its usage limit moves to, and how much headroom each has. The accounts themselves live in
// `~/.shogun/config.json` (`src/home.ts`): a name, the agent's kind and where its login lives,
// never a token. Their usage is the daemon's reading of the agent's own words: the two windows a
// plan has (five hours and seven days) as the agent's status line or its CLI reports them after
// each turn (`readStatusLine`, `codexReport`), and a limit hit with its reset time, kept as a
// setting per account (`usageKey`). The daemon never reads a token or opens an account's folder:
// every number here was printed by the agent itself.

/** One account of an agent: where its login lives (a config folder for Claude Code, a home for Codex). */
export interface Account {
  name: string;
  /** The agent's kind: `claude`, `codex`. */
  agent: string;
  /** Claude Code: the folder `CLAUDE_CONFIG_DIR` names; empty or missing for the owner's own login (`~/.claude`). */
  configDir?: string;
  /** Codex: the folder `CODEX_HOME` names; empty or missing for the owner's own (`~/.codex`). */
  home?: string;
  /** Pinned: every run of the agent takes it; the others are only taken when it is exhausted. */
  pinned?: boolean;
}

/** One window of an account's plan: how much is used (0 to 1) and when it resets; null fields when the agent never said. */
export interface UsageWindow {
  used: number | null;
  resetsAt: number | null;
}

/** Where a reading came from: the agent's status line after a turn, its CLI asked by the daemon, or a limit the session stopped on. */
export type UsageSource = "statusline" | "agent" | "limit";

/** What the daemon knows of an account: its two windows, whether it hit its limit, when it was last heard from and how. */
export interface AccountUsage {
  /** The five-hour window; says nothing on a plan without one (`has5h` false). */
  fiveHour: UsageWindow;
  /** The seven-day window. */
  sevenDay: UsageWindow;
  /** False when the plan has no five-hour window (weekly only), as Codex says of some plans. */
  has5h: boolean;
  /** When the account hit its limit, until the full window's reset (or `EXHAUSTED_FOR_MS` when no reset time was given); null when it did not. */
  exhaustedAt: number | null;
  /** When the daemon last heard from the account about its windows. */
  heardAt: number | null;
  source: UsageSource | null;
}

/** What an agent reports of its windows in one reading: a window left null was not said. */
export interface UsageReport {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  /** False when the plan has no five-hour window at all. */
  has5h: boolean;
}

const NO_WINDOW: UsageWindow = { used: null, resetsAt: null };
export const NO_USAGE: AccountUsage = { fiveHour: NO_WINDOW, sevenDay: NO_WINDOW, has5h: true, exhaustedAt: null, heardAt: null, source: null };

/** What a window nobody measured counts as: half used, so an idle login is neither first nor last in line. */
export const UNKNOWN_USED = 0.5;
/** A reading with no reset time counts as unknown once it is this old: the window has turned over since. */
export const STALE_MS = 6 * 3_600_000;

/** The setting an account's usage is kept under. */
export const usageKey = (account: string) => `account:${account}:usage`;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** A window as a setting holds it, from this build's shape or an older one's. */
function windowOf(v: unknown): UsageWindow {
  if (!v || typeof v !== "object") return NO_WINDOW;
  const w = v as Record<string, unknown>;
  const used = num(w.used);
  return { used: used == null ? null : clamp(used), resetsAt: num(w.resetsAt) };
}

/** The usage a setting holds; nothing known when it is missing or unreadable. An older setting, one window only, is read as the five-hour one. */
export function readUsage(raw: string | null | undefined): AccountUsage {
  if (!raw) return NO_USAGE;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (!p || typeof p !== "object") return NO_USAGE;
    const fiveHour = "fiveHour" in p ? windowOf(p.fiveHour) : windowOf({ used: p.used, resetsAt: p.resetsAt });
    const source = p.source === "statusline" || p.source === "agent" || p.source === "limit" ? p.source : null;
    return { fiveHour, sevenDay: windowOf(p.sevenDay), has5h: p.has5h !== false, exhaustedAt: num(p.exhaustedAt), heardAt: num(p.heardAt), source };
  } catch {
    return NO_USAGE;
  }
}

/** How long an exhausted account that named no reset time stays out: the usual five-hour window. */
export const EXHAUSTED_FOR_MS = 5 * 3_600_000;

/** The one implicit account an agent has when the owner configured none: the owner's own login. */
export const OWN_ACCOUNT = "own";

/** The name an account's folder is written under in `~/.shogun/accounts/`: letters, digits and dashes. */
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

const windows = (u: AccountUsage): UsageWindow[] => (u.has5h ? [u.fiveHour, u.sevenDay] : [u.sevenDay]);

/** Until when an exhausted account is out: the latest reset of a full window, else the five-hour window's reset, else the usual window after the hit. */
function exhaustedUntil(u: AccountUsage): number | null {
  if (u.exhaustedAt == null) return null;
  const full = windows(u).filter((w) => w.used != null && w.used >= 1 && w.resetsAt != null).map((w) => w.resetsAt!);
  if (full.length) return Math.max(...full);
  return u.fiveHour.resetsAt ?? u.exhaustedAt + EXHAUSTED_FOR_MS;
}

/** Whether the account is out until its reset: it hit its limit and the reset (or the window) is not past. */
export function exhausted(usage: AccountUsage, now: number): boolean {
  const until = exhaustedUntil(usage);
  return until != null && now < until;
}

/**
 * How much of a window is used now, 0 to 1: unknown (`UNKNOWN_USED`) when nothing was measured;
 * nothing once its reset time passed (a fresh window); and, with no reset time known, unknown again
 * once the reading is `STALE_MS` old, or once the exhaustion a full reading came with has passed.
 */
export function windowUsed(w: UsageWindow, usage: Pick<AccountUsage, "heardAt" | "exhaustedAt">, now: number): number {
  if (w.used == null) return UNKNOWN_USED;
  if (w.resetsAt != null) return now >= w.resetsAt ? 0 : clamp(w.used);
  const heard = usage.heardAt ?? 0;
  const aged = now - heard >= STALE_MS || (usage.exhaustedAt != null && w.used >= 1 && now >= usage.exhaustedAt + EXHAUSTED_FOR_MS);
  return aged ? UNKNOWN_USED : clamp(w.used);
}

/** The account's headroom, 0 to 1: none while exhausted, else what its fullest window leaves (half for a window nobody measured). */
export function headroomOf(usage: AccountUsage, now: number): number {
  if (exhausted(usage, now)) return 0;
  const used = Math.max(...windows(usage).map((w) => windowUsed(w, usage, now)));
  return clamp(1 - used);
}

/** The accounts of one agent kind, in the list's order. */
export function accountsOf(accounts: Account[], agent: string): Account[] {
  return accounts.filter((a) => a.agent === agent);
}

/**
 * The account a new run of `agent` takes: the pinned one while it has headroom, else the one with the
 * most headroom (the first on a tie), skipping `avoid` (the one a run just left). Null when the agent has
 * no account with headroom; with no account configured for the agent, null too: the run goes on the
 * owner's own login as it always did.
 */
export function pickAccount(accounts: Account[], usage: (name: string) => AccountUsage, agent: string, now: number, avoid: string[] = []): Account | null {
  const mine = accountsOf(accounts, agent).filter((a) => !avoid.includes(a.name));
  if (!mine.length) return null;
  const pinned = mine.find((a) => a.pinned);
  if (pinned && headroomOf(usage(pinned.name), now) > 0) return pinned;
  let best: Account | null = null;
  let most = 0;
  for (const a of mine) {
    const h = headroomOf(usage(a.name), now);
    if (h > most) {
      most = h;
      best = a;
    }
  }
  return best;
}

/** Whether the agent has any account with headroom: when none, dispatch pauses as it does without a pool. */
export function anyHeadroom(accounts: Account[], usage: (name: string) => AccountUsage, agent: string, now: number): boolean {
  return accountsOf(accounts, agent).some((a) => headroomOf(usage(a.name), now) > 0);
}

/** The usage after the account hit its limit: exhausted from now, the five-hour window full, with the reset time when one was said. */
export function hit(usage: AccountUsage, now: number, resetsAt: number | null): AccountUsage {
  return { ...usage, fiveHour: { used: 1, resetsAt: resetsAt ?? usage.fiveHour.resetsAt }, exhaustedAt: now, heardAt: now, source: "limit" };
}

/** The usage once the limit lifted: the five-hour window is open again (what the agent said of it when it did), the weekly one as it was. */
export function lifted(usage: AccountUsage, now: number, used: number | null = null): AccountUsage {
  return { ...usage, fiveHour: { used: used == null ? null : clamp(used), resetsAt: null }, exhaustedAt: null, heardAt: now, source: "limit" };
}

/**
 * The usage as the agent's own reading says it: each window it named replaces the one kept, a window
 * it left out stays. A window read full marks the account exhausted (as a limit hit does); one read
 * with room clears an exhaustion that was.
 */
export function reported(usage: AccountUsage, now: number, report: UsageReport, source: UsageSource): AccountUsage {
  const take = (w: UsageWindow | null, kept: UsageWindow): UsageWindow => (w ? { used: w.used == null ? null : clamp(w.used), resetsAt: w.resetsAt } : kept);
  const next: AccountUsage = { ...usage, fiveHour: take(report.fiveHour, usage.fiveHour), sevenDay: take(report.sevenDay, usage.sevenDay), has5h: report.has5h, heardAt: now, source };
  const full = windows(next).some((w) => w.used != null && w.used >= 1);
  return { ...next, exhaustedAt: full ? (usage.exhaustedAt ?? now) : null };
}

/** Whether two readings differ as the board shows them: a window's whole percent, its reset, the exhaustion. */
export function usageChanged(a: AccountUsage, b: AccountUsage): boolean {
  const pct = (w: UsageWindow) => (w.used == null ? null : Math.round(w.used * 100));
  const key = (u: AccountUsage) => JSON.stringify([pct(u.fiveHour), u.fiveHour.resetsAt, pct(u.sevenDay), u.sevenDay.resetsAt, u.has5h, u.exhaustedAt != null]);
  return key(a) !== key(b);
}

// ---- readings ----

/** A reset time as agents write it: seconds since the epoch, milliseconds, or an ISO date; null for anything else or a time in the far past. */
export function parseResetsAt(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === "string" && v.trim()) {
    const asNumber = Number(v);
    if (Number.isFinite(asNumber) && /^\d+(\.\d+)?$/.test(v.trim())) return parseResetsAt(asNumber);
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** A share used as agents write it: a percentage (`42`, `"42%"`) or a fraction already (`0.42` when `fraction`); clamped to 0..1. */
export function parseUsed(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.replace(/%$/, "")) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return clamp(n / 100);
}

/**
 * The windows in Claude Code's status-line input, `rate_limits.five_hour` and `rate_limits.seven_day`,
 * each with `used_percentage` (0 to 100) and `resets_at` (seconds since the epoch; a date is read too).
 * Null without `rate_limits`, or with nothing readable in it. A plan reporting only the weekly window has no five-hour one.
 */
export function readStatusLine(payload: Record<string, unknown>): UsageReport | null {
  const limits = payload.rate_limits;
  if (!limits || typeof limits !== "object") return null;
  const window = (v: unknown): UsageWindow | null => {
    if (!v || typeof v !== "object") return null;
    const w = v as Record<string, unknown>;
    const used = parseUsed(w.used_percentage ?? w.usedPercentage ?? w.used_percent ?? w.usedPercent);
    const resetsAt = parseResetsAt(w.resets_at ?? w.resetsAt);
    return used == null && resetsAt == null ? null : { used, resetsAt };
  };
  const l = limits as Record<string, unknown>;
  const fiveHour = window(l.five_hour ?? l.fiveHour);
  const sevenDay = window(l.seven_day ?? l.sevenDay);
  if (!fiveHour && !sevenDay) return null;
  return { fiveHour, sevenDay, has5h: !!fiveHour || !sevenDay };
}

/** The model's name in Claude Code's status-line input, for the line the script prints. */
export function statusModel(payload: Record<string, unknown>): string | null {
  const m = payload.model;
  if (!m || typeof m !== "object") return typeof m === "string" ? m : null;
  const r = m as Record<string, unknown>;
  return (typeof r.display_name === "string" && r.display_name) || (typeof r.id === "string" && r.id) || null;
}

/** How long a window may last and still be the five-hour one, in minutes: anything longer is the weekly. */
const SHORT_WINDOW_MIN = 12 * 60;

/**
 * The windows as Codex's app-server answers `account/rateLimits/read`: `rateLimits.primary` and
 * `.secondary`, each with `usedPercent`, `windowDurationMins` and `resetsAt` (seconds since the epoch).
 * Which is which is told by the duration: up to twelve hours is the five-hour window, longer the weekly;
 * without durations the primary is the five-hour one. A plan with only a weekly window is said so.
 * Null when the answer names no window.
 */
export function codexReport(result: unknown): UsageReport | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  const snapshot = (r.rateLimits ?? r.rate_limits ?? r) as Record<string, unknown>;
  if (!snapshot || typeof snapshot !== "object") return null;
  const read = (v: unknown): { window: UsageWindow; minutes: number | null } | null => {
    if (!v || typeof v !== "object") return null;
    const w = v as Record<string, unknown>;
    const used = parseUsed(w.usedPercent ?? w.used_percent ?? w.usedPercentage ?? w.used_percentage);
    const resetsAt = parseResetsAt(w.resetsAt ?? w.resets_at) ?? (num(w.resetsInSeconds ?? w.resets_in_seconds) != null ? Date.now() + num(w.resetsInSeconds ?? w.resets_in_seconds)! * 1000 : null);
    if (used == null && resetsAt == null) return null;
    return { window: { used, resetsAt }, minutes: num(w.windowDurationMins ?? w.window_duration_mins ?? w.windowMinutes ?? w.window_minutes) };
  };
  const primary = read(snapshot.primary);
  const secondary = read(snapshot.secondary);
  if (!primary && !secondary) return null;
  const slots: Record<"fiveHour" | "sevenDay", UsageWindow | null> = { fiveHour: null, sevenDay: null };
  for (const [w, fallback] of [
    [primary, "fiveHour"],
    [secondary, "sevenDay"],
  ] as const) {
    if (!w) continue;
    let slot: "fiveHour" | "sevenDay" = w.minutes == null ? fallback : w.minutes <= SHORT_WINDOW_MIN ? "fiveHour" : "sevenDay";
    // Two windows of one length: the second takes the other slot rather than being lost.
    if (slots[slot]) slot = slot === "fiveHour" ? "sevenDay" : "fiveHour";
    if (!slots[slot]) slots[slot] = w.window;
  }
  return { ...slots, has5h: !!slots.fiveHour };
}

// ---- the history of readings ----

/** How long the samples of each account's windows are kept (for the burn rate): the sweep drops the older ones. */
export const KEEP_USAGE_MS = 14 * 86_400_000;

/** One sample of an account's windows, as the history keeps it. */
export interface UsageSample {
  account: string;
  at: number;
  fiveHour: number | null;
  sevenDay: number | null;
}

/** The instant a sample is kept under: the minute, so a chatty status line leaves one sample a minute at most. */
export const sampleMinute = (at: number) => Math.floor(at / 60_000) * 60_000;

/** One account as the board shows it: its headroom, its windows, when it resets, whether a run may take it now. */
export interface AccountView extends Account {
  headroom: number;
  exhausted: boolean;
  /** The five-hour window's reset, as before. */
  resetsAt: number | null;
  heardAt: number | null;
  fiveHour: UsageWindow;
  sevenDay: UsageWindow;
  has5h: boolean;
  source: UsageSource | null;
  /** Live runs on it now. */
  runs: number;
  /** The tiers of the live runs on it (`src/core/tiers.ts`), highest first, one per run with a tier. */
  tiers: string[];
}

export function accountViews(accounts: Account[], usage: (name: string) => AccountUsage, runsOn: (name: string) => number, now: number, tiersOn: (name: string) => string[] = () => []): AccountView[] {
  return accounts.map((a) => {
    const u = usage(a.name);
    return { ...a, headroom: headroomOf(u, now), exhausted: exhausted(u, now), resetsAt: u.fiveHour.resetsAt, heardAt: u.heardAt, fiveHour: u.fiveHour, sevenDay: u.sevenDay, has5h: u.has5h, source: u.source, runs: runsOn(a.name), tiers: tiersOn(a.name) };
  });
}
