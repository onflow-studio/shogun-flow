// The pool of agent accounts on this machine, pure: which one a run takes, which one a run stopped
// on its usage limit moves to, and how much headroom each has. The accounts themselves live in
// `~/.shogun/config.json` (`src/home.ts`): a name, the agent's kind and where its login lives,
// never a token. Their usage is the daemon's reading of the agent's own words (a limit hit, a reset
// time), kept as a setting per account (`usageKey`).
//
// The pick is a pace-aware score (`scoreAccount`, `rankAccounts`): it looks at where each window will
// be once the new run has spent two hours on the account, not where it is now. An account that resets
// in twenty minutes is fine at 80%; one that resets in four hours is not. Lowest score wins; ties go to
// fewer live runs, then the list's order. Each account carries a verdict (`ok`, `pacing`, `full`,
// `busy`, `held`) and the reason in words, so the run's `run.start` event can say why it went where
// it went. The constants are the machine's (`balance` in `~/.shogun/config.json`, `BALANCE`).

/** One account of an agent: where its login lives (a config folder for Claude Code, a home for Codex). */
export interface Account {
  name: string;
  /** The agent's kind: `claude`, `codex`. */
  agent: string;
  /** Claude Code: the folder `CLAUDE_CONFIG_DIR` names; empty or missing for the owner's own login (`~/.claude`). */
  configDir?: string;
  /** Codex: the folder `CODEX_HOME` names; empty or missing for the owner's own (`~/.codex`). */
  home?: string;
  /** Pinned: a preference. Every run of the agent takes it while its verdict is `ok`; the others are only taken when it is not. */
  pinned?: boolean;
  /** Scales how many live runs the account takes at once (`busyAt` × weight); 1 unless said. */
  weight?: number;
}

/** One window of an account's plan: how much is used (0 to 1) and when it resets; null when it never said. */
export interface UsageWindow {
  used: number | null;
  resetsAt: number | null;
}

/** What the daemon knows of an account's window: how much is used (0 to 1) and when it resets; null fields when it never said. */
export interface AccountUsage {
  /** The five-hour window's share used. */
  used: number | null;
  /** When the five-hour window resets. */
  resetsAt: number | null;
  /** The weekly window, when the agent said it. */
  sevenDay?: UsageWindow | null;
  /** When the account hit its limit, until `resetsAt` (or `exhaustedUntil` when no reset time was given); null when it did not. */
  exhaustedAt: number | null;
  /** When the daemon last heard from the account about its window. */
  heardAt: number | null;
}

export const NO_USAGE: AccountUsage = { used: null, resetsAt: null, exhaustedAt: null, heardAt: null };

/** The setting an account's usage is kept under. */
export const usageKey = (account: string) => `account:${account}:usage`;

/** The usage a setting holds; nothing known when it is missing or unreadable. */
export function readUsage(raw: string | null | undefined): AccountUsage {
  if (!raw) return NO_USAGE;
  try {
    return { ...NO_USAGE, ...(JSON.parse(raw) as Partial<AccountUsage>) };
  } catch {
    return NO_USAGE;
  }
}

/** How long an exhausted account that named no reset time stays out: the usual five-hour window. */
export const EXHAUSTED_FOR_MS = 5 * 3_600_000;
/** The five-hour window, and the week. */
export const WINDOW_5H_MS = 5 * 3_600_000;
export const WINDOW_7D_MS = 7 * 86_400_000;

/** The one implicit account an agent has when the owner configured none: the owner's own login. */
export const OWN_ACCOUNT = "own";

/** The name an account's folder is written under in `~/.shogun/accounts/`: letters, digits and dashes. */
export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Whether the account is out until its reset: it hit its limit and the reset (or the window) is not past. */
export function exhausted(usage: AccountUsage, now: number): boolean {
  if (usage.exhaustedAt == null) return false;
  const until = usage.resetsAt ?? usage.exhaustedAt + EXHAUSTED_FOR_MS;
  return now < until;
}

/** Whether the five-hour window the account last spoke of is over: what it said of it no longer holds. */
function windowOver(usage: AccountUsage, now: number): boolean {
  return (usage.resetsAt != null && now >= usage.resetsAt) || (usage.exhaustedAt != null && usage.resetsAt == null && !exhausted(usage, now));
}

/** The account's headroom, 0 to 1: none while exhausted, all of it once its window reset, else what the window leaves when known. */
export function headroomOf(usage: AccountUsage, now: number): number {
  if (exhausted(usage, now)) return 0;
  // A window that reset since the account was last heard from is a fresh one.
  if (usage.used == null || windowOver(usage, now)) return 1;
  return Math.max(0, Math.min(1, 1 - usage.used));
}

/** The accounts of one agent kind, in the list's order. */
export function accountsOf(accounts: Account[], agent: string): Account[] {
  return accounts.filter((a) => a.agent === agent);
}

// ---- the score ----

/** An issue's tier (#380): what a run of it is expected to spend. */
export type Tier = "low" | "medium" | "high" | "xhigh";
export const TIERS: Tier[] = ["low", "medium", "high", "xhigh"];

/** The constants of the pick, the machine's (`balance` in `~/.shogun/config.json`). */
export interface Balance {
  /** The % of the five-hour window one run spends per hour, by tier, until enough samples say otherwise. */
  burn: Record<Tier, number>;
  /** How far ahead the five-hour window is projected, in hours: the new run's first hours. */
  horizonHours: number;
  /** `full` from this projected five-hour %. */
  full5: number;
  /** `full` from this weekly %. */
  full7: number;
  /** `pacing` from this many points ahead of an even week. */
  pacing: number;
  /** `busy` from this many live runs per unit of weight. */
  busyAt: number;
  /** What each live run adds to the score. */
  livePenalty: number;
  /** What a window nobody measured counts as, in %. */
  unknownUsed: number;
}

export const BALANCE: Balance = { burn: { low: 6, medium: 10, high: 18, xhigh: 25 }, horizonHours: 2, full5: 85, full7: 90, pacing: 15, busyAt: 3, livePenalty: 10, unknownUsed: 50 };

/** The tier a run has when nobody said. */
export const DEFAULT_TIER: Tier = "medium";

/** One reading of an account's windows, with the live runs on it then; what the burn is observed from. */
export interface UsageSample {
  at: number;
  /** The five-hour window's % used; null when unknown then. */
  used5: number | null;
  /** The weekly window's % used; null when unknown then. */
  used7: number | null;
  live: number;
}

/** The setting an account's samples are kept under. */
export const samplesKey = (account: string) => `account:${account}:samples`;
/** How long samples are kept: the last hour of the window reads the burn, with room for a reset in between. */
export const SAMPLES_KEEP_MS = 2 * 3_600_000;
/** The burn is read over the last hour. */
export const BURN_SPAN_MS = 3_600_000;
/** Fewer minutes of samples than this say nothing: the tier's default holds. */
export const BURN_MIN_MS = 20 * 60_000;

/** The samples a setting holds; none when missing or unreadable. */
export function readSamples(raw: string | null | undefined): UsageSample[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list.filter((s): s is UsageSample => typeof s === "object" && s !== null && typeof (s as UsageSample).at === "number") : [];
  } catch {
    return [];
  }
}

/** The samples with one more, the ones older than `SAMPLES_KEEP_MS` dropped. */
export function withSample(samples: UsageSample[], sample: UsageSample): UsageSample[] {
  return [...samples.filter((s) => s.at > sample.at - SAMPLES_KEEP_MS && s.at < sample.at), sample];
}

/** The five-hour window's % used as a sample reads it: null while unknown or over. */
export function used5Of(usage: AccountUsage, now: number): number | null {
  if (exhausted(usage, now)) return 100;
  if (usage.used == null || windowOver(usage, now)) return null;
  return Math.round(Math.max(0, Math.min(1, usage.used)) * 1000) / 10;
}

/** The weekly window's % used; null while unknown or over. */
export function used7Of(usage: AccountUsage, now: number): number | null {
  const w = usage.sevenDay;
  if (!w || w.used == null || (w.resetsAt != null && now >= w.resetsAt)) return null;
  return Math.round(Math.max(0, Math.min(1, w.used)) * 1000) / 10;
}

/**
 * The % of the five-hour window one live run spends per hour on the account, observed from the last
 * hour of the current window: the rise in 5h% over the span, per hour, per mean live run. Null when
 * the samples say nothing: fewer than `BURN_MIN_MS` of them, none with a reading, a reset in between
 * (the % fell), or no run live meanwhile.
 */
export function observedBurn(samples: UsageSample[], now: number, resetsAt: number | null): number | null {
  const windowStart = resetsAt != null ? resetsAt - WINDOW_5H_MS : -Infinity;
  const since = Math.max(now - BURN_SPAN_MS, windowStart);
  const span = samples.filter((s) => s.at >= since && s.at <= now && s.used5 != null).sort((a, b) => a.at - b.at);
  const first = span[0];
  const last = span.at(-1);
  if (!first || !last || last.at - first.at < BURN_MIN_MS) return null;
  const rise = last.used5! - first.used5!;
  if (rise < 0) return null;
  const hours = (last.at - first.at) / 3_600_000;
  const live = span.reduce((n, s) => n + Math.max(0, s.live), 0) / span.length;
  if (live <= 0) return null;
  return Math.round((rise / hours / live) * 10) / 10;
}

export type Verdict = "ok" | "pacing" | "full" | "busy" | "held";

/** What the score knows of one account: its usage, the live runs on it, its samples. */
export interface AccountState {
  usage: AccountUsage;
  live: number;
  samples?: UsageSample[];
}

/** One account scored: its verdict, the numbers behind it and the reason in words. */
export interface AccountScore {
  name: string;
  verdict: Verdict;
  /** Lower is better; only `ok` and `pacing` are picked from. */
  score: number;
  live: number;
  /** The five-hour % now; null when unknown. */
  used5: number | null;
  /** The five-hour % once the new run has spent `horizonHours` on it, or at the reset if that comes first. */
  projected5: number;
  /** The weekly % now; null when unknown. */
  used7: number | null;
  /** Points ahead (positive) or behind an even week; null when the week is unknown. */
  pace7: number | null;
  /** The burn used: observed, or the tier's default. */
  burn: number;
  observed: boolean;
  resetsAt: number | null;
  reason: string;
}

const clock = (at: number) => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const pct = (n: number) => `${Math.round(n)}%`;
const hoursWords = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.round(h * 10) / 10} h`);

/** One account's score at `now`, for a new run of `tier`. */
export function scoreAccount(account: Account, state: AccountState, now: number, tier: Tier = DEFAULT_TIER, balance: Balance = BALANCE): AccountScore {
  const { usage } = state;
  const live = Math.max(0, state.live);
  const weight = account.weight && account.weight > 0 ? account.weight : 1;
  const resetsAt = usage.resetsAt != null && usage.resetsAt > now ? usage.resetsAt : null;
  const known5 = used5Of(usage, now);
  const used5 = known5 ?? balance.unknownUsed;
  const known7 = used7Of(usage, now);
  const used7 = known7 ?? balance.unknownUsed;
  const observed = observedBurn(state.samples ?? [], now, usage.resetsAt);
  const burn = observed ?? balance.burn[DEFAULT_TIER];
  const demand = balance.burn[tier] ?? balance.burn[DEFAULT_TIER];
  const hoursToReset = resetsAt != null ? (resetsAt - now) / 3_600_000 : balance.horizonHours;
  const horizon = Math.min(balance.horizonHours, hoursToReset);
  const projected5 = Math.min(100, used5 + (live * burn + demand) * horizon);
  const week = usage.sevenDay?.resetsAt;
  const elapsed = known7 != null && week != null && week > now ? 1 - Math.min(1, (week - now) / WINDOW_7D_MS) : null;
  const pace7 = elapsed != null ? Math.round((used7 - elapsed * 100) * 10) / 10 : null;
  const score = Math.round((Math.max(projected5, used7 + Math.max(pace7 ?? 0, 0)) + live * balance.livePenalty) * 10) / 10;
  let verdict: Verdict = "ok";
  // A window nobody measured ranks by its guess but never refuses: only a reading makes an account full.
  if (exhausted(usage, now)) verdict = "held";
  else if ((known5 != null && projected5 >= balance.full5) || (known7 != null && used7 >= balance.full7)) verdict = "full";
  else if (live >= weight * balance.busyAt) verdict = "busy";
  else if ((pace7 ?? 0) > balance.pacing) verdict = "pacing";
  const parts: string[] = [];
  if (verdict === "held") parts.push(`at its limit${resetsAt != null ? `, resets ${clock(resetsAt)}` : ""}`);
  else {
    parts.push(`5h ${known5 != null ? pct(known5) : `${pct(used5)}?`} now, ~${pct(projected5)} in ${hoursWords(horizon)}${resetsAt != null ? `, resets ${clock(resetsAt)}` : ""}`);
    if (known7 != null) parts.push(`7d ${pct(known7)}${pace7 != null && pace7 > 0 ? `, ${Math.round(pace7)} ahead of pace` : ""}`);
    if (verdict === "busy") parts.push(`${live} live, its cap`);
    else if (live) parts.push(`${live} live`);
  }
  return { name: account.name, verdict, score, live, used5: known5, projected5: Math.round(projected5 * 10) / 10, used7: known7, pace7, burn, observed: observed != null, resetsAt, reason: parts.join(" · ") };
}

/** The verdicts a run may start on. */
export const OPEN: Verdict[] = ["ok", "pacing"];

/**
 * The accounts of `agent` scored and ranked for a new run of `tier`: the open ones first (`ok` before
 * `pacing`), then the `full` and `busy` ones (the least bad first, for a run that must start anyway),
 * each group by score, then fewer live runs, then the list's order; the `held` ones last, in the
 * list's order. `avoid` (the account a run just left) is left out.
 */
export function rankAccounts(accounts: Account[], state: (name: string) => AccountState, agent: string, now: number, tier: Tier = DEFAULT_TIER, balance: Balance = BALANCE, avoid: string[] = []): AccountScore[] {
  const mine = accountsOf(accounts, agent).filter((a) => !avoid.includes(a.name));
  const order = new Map(mine.map((a, i) => [a.name, i]));
  const scored = mine.map((a) => scoreAccount(a, state(a.name), now, tier, balance));
  const rank = (v: Verdict) => (v === "ok" ? 0 : v === "pacing" ? 1 : v === "held" ? 3 : 2);
  return scored.sort((a, b) => rank(a.verdict) - rank(b.verdict) || (rank(a.verdict) < 3 ? a.score - b.score || a.live - b.live : 0) || order.get(a.name)! - order.get(b.name)!);
}

/** The pick: the account a run takes, every account ranked with its verdict, and whether the account was taken though no account is open. */
export interface AccountPick {
  /** Null when the agent has no account, or every one of them is held. */
  account: Account | null;
  ranked: AccountScore[];
  /** True when no account is open and `account` is the least bad `full` or `busy` one: a run that must start takes it, one that can wait does not. */
  taken: boolean;
}

/**
 * The account a new run of `agent` takes: the pinned one while its verdict is `ok`, else the best
 * ranked open one, skipping `avoid` (the one a run just left). When no account is open, the least bad
 * one that is not held (`taken`): a run that must start (a reviewer after a push, a role on a clock, the
 * owner's click) never leaves the pool for the owner's own login, whose limit nobody tracks; a run that
 * can wait (`rehome`) reads `taken` and waits. The account is null only when every account is held, or
 * the agent has none configured: then the run goes on the owner's own login as it always did.
 */
export function pickAccount(accounts: Account[], state: (name: string) => AccountState, agent: string, now: number, tier: Tier = DEFAULT_TIER, balance: Balance = BALANCE, avoid: string[] = []): AccountPick {
  const ranked = rankAccounts(accounts, state, agent, now, tier, balance, avoid);
  const mine = accountsOf(accounts, agent).filter((a) => !avoid.includes(a.name));
  const byName = (name: string) => mine.find((a) => a.name === name) ?? null;
  const pinned = mine.find((a) => a.pinned);
  if (pinned && ranked.find((s) => s.name === pinned.name)?.verdict === "ok") return { account: pinned, ranked, taken: false };
  const best = ranked.find((s) => OPEN.includes(s.verdict));
  if (best) return { account: byName(best.name), ranked, taken: false };
  const least = ranked.find((s) => s.verdict !== "held");
  return { account: least ? byName(least.name) : null, ranked, taken: least != null };
}

/** One line on the pick, for the run's `run.start` event: the account and why (taken though none is open, when so), and the accounts passed over. */
export function pickLine(pick: AccountPick): string {
  const chosen = pick.account ? pick.ranked.find((s) => s.name === pick.account!.name) : null;
  if (!chosen) return pick.ranked.length ? `no open account: ${pick.ranked.map((s) => `${s.name} ${s.verdict}`).join(", ")}` : "the owner's own login";
  const others = pick.ranked.filter((s) => s.name !== chosen.name).map((s) => `${s.name} ${s.verdict}${s.verdict === "held" ? "" : ` ${s.score}`}`);
  const how = pick.taken ? `${chosen.verdict}, taken: no account is open` : `${chosen.verdict}${pick.account?.pinned ? ", pinned" : ""}`;
  return `account ${chosen.name} (${how}, score ${chosen.score}: ${chosen.reason})${others.length ? ` over ${others.join(", ")}` : ""}`;
}

/** Whether the agent has any account a run may start on (`ok` or `pacing`): when none, dispatch pauses as it does without a pool. */
export function anyOpen(accounts: Account[], state: (name: string) => AccountState, agent: string, now: number, balance: Balance = BALANCE): boolean {
  return rankAccounts(accounts, state, agent, now, DEFAULT_TIER, balance).some((s) => OPEN.includes(s.verdict));
}

/**
 * Whether the agent's pool is at its cap of live runs: no account open, at least one merely `busy`
 * and none `held`. Dispatch holds, but nothing has stalled: every account works. Raising a `weight`
 * takes more. False with an open account, and false once an account is full or held, when the hold
 * is the limit's (`nextReset` says until when).
 */
export function atCap(accounts: Account[], state: (name: string) => AccountState, agent: string, now: number, balance: Balance = BALANCE): boolean {
  const ranked = rankAccounts(accounts, state, agent, now, DEFAULT_TIER, balance);
  return ranked.length > 0 && !ranked.some((s) => OPEN.includes(s.verdict) || s.verdict === "held") && ranked.some((s) => s.verdict === "busy");
}

/** The earliest reset among the agent's accounts that are not open; null when none says. */
export function nextReset(accounts: Account[], state: (name: string) => AccountState, agent: string, now: number, balance: Balance = BALANCE): number | null {
  const resets = rankAccounts(accounts, state, agent, now, DEFAULT_TIER, balance)
    .filter((s) => !OPEN.includes(s.verdict) && s.resetsAt != null)
    .map((s) => s.resetsAt!);
  return resets.length ? Math.min(...resets) : null;
}

/** The usage after the account hit its limit: exhausted from now, with the reset time when one was said. */
export function hit(usage: AccountUsage, now: number, resetsAt: number | null): AccountUsage {
  return { ...usage, used: 1, exhaustedAt: now, resetsAt: resetsAt ?? usage.resetsAt, heardAt: now };
}

/** The usage once the limit lifted: the window is open again, what the agent said of it when it did; the week stays as it was. */
export function lifted(usage: AccountUsage, now: number, used: number | null = null): AccountUsage {
  return { ...(usage.sevenDay ? { sevenDay: usage.sevenDay } : {}), used, resetsAt: null, exhaustedAt: null, heardAt: now };
}

/** The usage as the agent's own status says it: a share used and when it resets. */
export function reported(usage: AccountUsage, now: number, used: number, resetsAt: number | null): AccountUsage {
  const u = Math.max(0, Math.min(1, used));
  return { ...usage, used: u, resetsAt: resetsAt ?? usage.resetsAt, exhaustedAt: u >= 1 ? (usage.exhaustedAt ?? now) : null, heardAt: now };
}

/** One account as the board shows it: its headroom, when it resets, whether a run may take it now, its verdict and why. */
export interface AccountView extends Account {
  headroom: number;
  exhausted: boolean;
  resetsAt: number | null;
  heardAt: number | null;
  /** Live runs on it now. */
  runs: number;
  verdict: Verdict;
  /** The verdict in words (`5h 62% now, ~81% in 2 h, resets 14:10`). */
  reason: string;
  score: number;
}

export function accountViews(accounts: Account[], usage: (name: string) => AccountUsage, runsOn: (name: string) => number, now: number, samples: (name: string) => UsageSample[] = () => [], balance: Balance = BALANCE): AccountView[] {
  return accounts.map((a) => {
    const u = usage(a.name);
    const s = scoreAccount(a, { usage: u, live: runsOn(a.name), samples: samples(a.name) }, now, DEFAULT_TIER, balance);
    return { ...a, headroom: headroomOf(u, now), exhausted: exhausted(u, now), resetsAt: u.resetsAt, heardAt: u.heardAt, runs: s.live, verdict: s.verdict, reason: s.reason, score: s.score };
  });
}
