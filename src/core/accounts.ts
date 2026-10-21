// The pool of agent accounts on this machine, pure: which one a run takes, which one a run stopped
// on its usage limit moves to, and how much headroom each has. The accounts themselves live in
// `~/.shogun/config.json` (`src/home.ts`): a name, the agent's kind and where its login lives,
// never a token. Their usage is the daemon's reading of the agent's own words: the two windows a
// plan has (five hours and seven days) as the agent's status line or its CLI reports them after
// each turn (`readStatusLine`, `codexReport`), and a limit hit with its reset time, kept as a
// setting per account (`usageKey`). The daemon never reads a token or opens an account's folder:
// every number here was printed by the agent itself.
//
// The pick is a pace-aware score (`scoreAccount`, `rankAccounts`): it looks at where each window will
// be once the new run has spent two hours on the account, not where it is now. An account that resets
// in twenty minutes is fine at 80%; one that resets in four hours is not. Lowest score wins; ties go to
// fewer live runs, then the list's order. Each account carries a verdict (`ok`, `pacing`, `full`,
// `busy`, `held`) and the reason in words, so the run's `run.start` event can say why it went where
// it went. The constants are the machine's (`balance` in `~/.shogun/config.json`, `BALANCE`).
//
// The Machine page, `shogun-flow accounts` and Jarvis's `list_accounts` all read `AccountView` and say it in the
// same words (`accountRow`, `accountTable`, `verdictWords`, `paceWords`, `windowWords`), so the terminal's table
// matches the page.
import type { Tier } from "./tiers.ts";

/** One account of an agent: where its login lives (a config folder for Claude Code, a home for Codex). */
export interface Account {
  name: string;
  /** The agent's kind: `claude`, `codex`. */
  agent: string;
  provider?: "bedrock";
  aws?: { profile: string; region: string };
  budget?: { credit: number; expires: string };
  /** Claude Code: the folder `CLAUDE_CONFIG_DIR` names; empty or missing for the owner's own login (`~/.claude`). */
  configDir?: string;
  /** Codex: the folder `CODEX_HOME` names; empty or missing for the owner's own (`~/.codex`). */
  home?: string;
  /** Pinned: a preference. Every run of the agent takes it while its verdict is `ok`; the others are only taken when it is not. */
  pinned?: boolean;
  /** Scales how many live runs the account takes at once (`busyAt` × weight); 1 unless said. */
  weight?: number;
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
/** The five-hour window, and the week. */
export const WINDOW_5H_MS = 5 * 3_600_000;
export const WINDOW_7D_MS = 7 * 86_400_000;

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
 * How much of a window is known to be used now, 0 to 1, or null when nothing holds: nothing measured;
 * nothing once its reset time passed (a fresh window: nothing used); and, with no reset time known, null
 * again once the reading is `STALE_MS` old, or once the exhaustion a full reading came with has passed.
 */
function knownUsed(w: UsageWindow, usage: Pick<AccountUsage, "heardAt" | "exhaustedAt">, now: number): number | null {
  if (w.used == null) return null;
  if (w.resetsAt != null) return now >= w.resetsAt ? 0 : clamp(w.used);
  const heard = usage.heardAt ?? 0;
  const aged = now - heard >= STALE_MS || (usage.exhaustedAt != null && w.used >= 1 && now >= usage.exhaustedAt + EXHAUSTED_FOR_MS);
  return aged ? null : clamp(w.used);
}

/** How much of a window is used now, 0 to 1: `knownUsed`, or `UNKNOWN_USED` when nothing holds. */
export function windowUsed(w: UsageWindow, usage: Pick<AccountUsage, "heardAt" | "exhaustedAt">, now: number): number {
  return knownUsed(w, usage, now) ?? UNKNOWN_USED;
}

/** The account's headroom, 0 to 1: none while exhausted, else what its fullest window leaves (half for a window nobody measured). */
export function headroomOf(usage: AccountUsage, now: number): number {
  if (exhausted(usage, now)) return 0;
  const used = Math.max(...windows(usage).map((w) => windowUsed(w, usage, now)));
  return clamp(1 - used);
}

/** The agent kinds a pick spans: one, or several (`agent: auto`, `src/core/auto.ts`), in the list's order. */
export type Kinds = string | readonly string[];

/** The accounts of one agent kind, or of several (a mixed pool), in the list's order. */
export function accountsOf(accounts: Account[], agent: Kinds): Account[] {
  const kinds = typeof agent === "string" ? [agent] : agent;
  return accounts.filter((a) => kinds.includes(a.agent));
}

/**
 * The accounts dispatch weighs (`anyOpen`, `atCap`, `nextReset`): those of the kinds, but a Bedrock
 * account out of credit or past its expiry. No reset brings one back and the pick never takes it
 * (`pickAccount`), so it is never a reason to wait: a pool of only such accounts is no pool, and the
 * runs go on the owner's own login as they did before it was added.
 */
export function dispatchPool(accounts: Account[], state: (name: string) => AccountState, agent: Kinds, now: number, balance: Balance = BALANCE): Account[] {
  return accountsOf(accounts, agent).filter((a) => !(a.provider === "bedrock" && scoreAccount(a, state(a.name), now, DEFAULT_TIER, balance).verdict === "full"));
}

// ---- the score ----

/** The constants of the pick, the machine's (`balance` in `~/.shogun/config.json`). */
export interface Balance {
  /** The % of the five-hour window one run spends per hour, by tier (`src/core/tiers.ts`), until enough samples say otherwise. */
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

export const BALANCE: Balance = { burn: { low: 6, medium: 10, high: 18, xhigh: 25 }, horizonHours: 2, full5: 85, full7: 90, pacing: 15, busyAt: 3, livePenalty: 10, unknownUsed: UNKNOWN_USED * 100 };

/** The tier a run has when nobody said. */
export const DEFAULT_TIER: Tier = "medium";

/** One reading of an account's windows, with the live runs on it then; what the burn is observed from. */
export interface BurnSample {
  at: number;
  /** The five-hour window's % used; null when unknown then. */
  used5: number | null;
  /** The weekly window's % used; null when unknown then. */
  used7: number | null;
  live: number;
}

/** The setting an account's burn samples are kept under. */
export const samplesKey = (account: string) => `account:${account}:samples`;
/** How long burn samples are kept: the last hour of the window reads the burn, with room for a reset in between. */
export const SAMPLES_KEEP_MS = 2 * 3_600_000;
/** The burn is read over the last hour. */
export const BURN_SPAN_MS = 3_600_000;
/** Fewer minutes of samples than this say nothing: the tier's default holds. */
export const BURN_MIN_MS = 20 * 60_000;

/** The burn samples a setting holds; none when missing or unreadable. */
export function readSamples(raw: string | null | undefined): BurnSample[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list.filter((s): s is BurnSample => typeof s === "object" && s !== null && typeof (s as BurnSample).at === "number") : [];
  } catch {
    return [];
  }
}

/** The samples with one more, the ones older than `SAMPLES_KEEP_MS` dropped. */
export function withSample(samples: BurnSample[], sample: BurnSample): BurnSample[] {
  return [...samples.filter((s) => s.at > sample.at - SAMPLES_KEEP_MS && s.at < sample.at), sample];
}

const percent = (share: number) => Math.round(clamp(share) * 1000) / 10;

/** The five-hour window's % used as a sample reads it: 100 while exhausted; null while unknown, or on a plan without one. */
export function used5Of(usage: AccountUsage, now: number): number | null {
  if (!usage.has5h) return null;
  if (exhausted(usage, now)) return 100;
  const k = knownUsed(usage.fiveHour, usage, now);
  return k == null ? null : percent(k);
}

/** The weekly window's % used; null while unknown. */
export function used7Of(usage: AccountUsage, now: number): number | null {
  const k = knownUsed(usage.sevenDay, usage, now);
  return k == null ? null : percent(k);
}

/**
 * The % of the five-hour window one live run spends per hour on the account, observed from the last
 * hour of the current window: the rise in 5h% over the span, per hour, per mean live run. Null when
 * the samples say nothing: fewer than `BURN_MIN_MS` of them, none with a reading, a reset in between
 * (the % fell), or no run live meanwhile.
 */
export function observedBurn(samples: BurnSample[], now: number, resetsAt: number | null): number | null {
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

export type Verdict = "ok" | "spend" | "pacing" | "full" | "busy" | "held";

/** What the score knows of one account: its usage, the live runs on it, its samples. */
export interface AccountState {
  usage: AccountUsage;
  live: number;
  samples?: BurnSample[];
  /** Estimated Bedrock charges from this account's recorded run tokens. */
  spent?: number;
  /** Observed dollars per day, over the account's recorded runs. */
  burnPerDay?: number;
  unknownSpend?: boolean;
}

/** One account scored: its verdict, the numbers behind it and the reason in words. */
export interface AccountScore {
  name: string;
  /** The agent the account belongs to: `claude`, `codex`. */
  agent: string;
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
  if (account.provider === "bedrock" && account.budget) {
    const { credit, expires } = account.budget;
    const left = Math.max(0, credit - (state.spent ?? 0));
    const expiry = Date.parse(`${expires}T23:59:59.999Z`);
    const days = Math.max(0, (expiry - now) / 86_400_000);
    const daily = state.burnPerDay ?? 0;
    const unused = Math.max(0, left - days * daily);
    const live = Math.max(0, state.live);
    const weight = account.weight && account.weight > 0 ? account.weight : 1;
    const verdict: Verdict = left <= 0 || days <= 0 ? "full" : live >= weight * balance.busyAt ? "busy" : unused > 0 ? "spend" : "ok";
    const date = new Date(expiry).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    // A model the price table does not know was charged at the highest rate: the credit left is a floor, never a reason to stop.
    const reason = `credit expires ${date} · $${left.toFixed(2)} left${state.unknownSpend ? " (some at the highest rate)" : ""}${daily > 0 ? ` · $${daily.toFixed(2)}/day` : ""}${unused > 0 ? ` · ~$${unused.toFixed(0)} unused at this pace` : ""}`;
    // Prepaid credit ranks before every subscription while it lasts (their scores are never below 0).
    return { name: account.name, agent: account.agent, verdict, score: Math.round(-left * 10) / 10, live, used5: null, projected5: 0, used7: null, pace7: null, burn: 0, observed: daily > 0, resetsAt: null, reason };
  }
  const { usage } = state;
  const live = Math.max(0, state.live);
  const weight = account.weight && account.weight > 0 ? account.weight : 1;
  const resetsAt = usage.fiveHour.resetsAt != null && usage.fiveHour.resetsAt > now ? usage.fiveHour.resetsAt : null;
  const known5 = used5Of(usage, now);
  // A plan with no five-hour window has nothing to project: the week alone decides.
  const used5 = known5 ?? (usage.has5h ? balance.unknownUsed : 0);
  const known7 = used7Of(usage, now);
  const used7 = known7 ?? balance.unknownUsed;
  const observed = observedBurn(state.samples ?? [], now, usage.fiveHour.resetsAt);
  const burn = observed ?? balance.burn[DEFAULT_TIER];
  const demand = balance.burn[tier] ?? balance.burn[DEFAULT_TIER];
  const hoursToReset = resetsAt != null ? (resetsAt - now) / 3_600_000 : balance.horizonHours;
  const horizon = Math.min(balance.horizonHours, hoursToReset);
  const projected5 = usage.has5h ? Math.min(100, used5 + (live * burn + demand) * horizon) : 0;
  const week = usage.sevenDay.resetsAt;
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
    if (usage.has5h) parts.push(`5h ${known5 != null ? pct(known5) : `${pct(used5)}?`} now, ~${pct(projected5)} in ${hoursWords(horizon)}${resetsAt != null ? `, resets ${clock(resetsAt)}` : ""}`);
    else parts.push("no 5h window");
    if (known7 != null) parts.push(`7d ${pct(known7)}${pace7 != null && pace7 > 0 ? `, ${Math.round(pace7)} ahead of pace` : ""}`);
    if (verdict === "busy") parts.push(`${live} live, its cap`);
    else if (live) parts.push(`${live} live`);
  }
  return { name: account.name, agent: account.agent, verdict, score, live, used5: known5, projected5: Math.round(projected5 * 10) / 10, used7: known7, pace7, burn, observed: observed != null, resetsAt, reason: parts.join(" · ") };
}

/** The verdicts a run may start on. */
export const OPEN: Verdict[] = ["spend", "ok", "pacing"];

/**
 * The accounts of `agent` (one kind, or the kinds of a mixed pool) scored and ranked for a new run of `tier`: the open ones first (`ok` before
 * `pacing`), then the `full` and `busy` ones (the least bad first, for a run that must start anyway),
 * each group by score, then fewer live runs, then the list's order; the `held` ones last, in the
 * list's order. `avoid` (the account a run just left) is left out.
 */
export function rankAccounts(accounts: Account[], state: (name: string) => AccountState, agent: Kinds, now: number, tier: Tier = DEFAULT_TIER, balance: Balance = BALANCE, avoid: string[] = []): AccountScore[] {
  const mine = accountsOf(accounts, agent).filter((a) => !avoid.includes(a.name));
  const order = new Map(mine.map((a, i) => [a.name, i]));
  const scored = mine.map((a) => scoreAccount(a, state(a.name), now, tier, balance));
  const rank = (v: Verdict) => (v === "spend" ? -1 : v === "ok" ? 0 : v === "pacing" ? 1 : v === "held" ? 3 : 2);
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
export function pickAccount(accounts: Account[], state: (name: string) => AccountState, agent: Kinds, now: number, tier: Tier = DEFAULT_TIER, balance: Balance = BALANCE, avoid: string[] = []): AccountPick {
  const ranked = rankAccounts(accounts, state, agent, now, tier, balance, avoid);
  const mine = accountsOf(accounts, agent).filter((a) => !avoid.includes(a.name));
  const byName = (name: string) => mine.find((a) => a.name === name) ?? null;
  const pinned = mine.find((a) => a.pinned);
  if (pinned && ranked.find((s) => s.name === pinned.name && (s.verdict === "ok" || s.verdict === "spend"))) return { account: pinned, ranked, taken: false };
  const best = ranked.find((s) => OPEN.includes(s.verdict));
  if (best) return { account: byName(best.name), ranked, taken: false };
  const least = ranked.find((s) => s.verdict !== "held" && !(mine.find((a) => a.name === s.name)?.provider === "bedrock" && s.verdict === "full"));
  return { account: least ? byName(least.name) : null, ranked, taken: least != null };
}

/** One line on the pick, for the run's `run.start` event: the account and why (taken though none is open, when so), and the accounts passed over. */
export function pickLine(pick: AccountPick): string {
  const chosen = pick.account ? pick.ranked.find((s) => s.name === pick.account!.name) : null;
  // In a mixed pool each account is named with its agent, so the line says which kind the run went on.
  const mixed = new Set(pick.ranked.map((s) => s.agent)).size > 1;
  const named = (s: AccountScore) => (mixed ? `${s.name} (${s.agent})` : s.name);
  if (!chosen) return pick.ranked.length ? `no open account: ${pick.ranked.map((s) => `${named(s)} ${s.verdict}`).join(", ")}` : "the owner's own login";
  const others = pick.ranked.filter((s) => s.name !== chosen.name).map((s) => `${named(s)} ${s.verdict}${s.verdict === "held" ? "" : ` ${s.score}`}`);
  const how = pick.taken ? `${chosen.verdict}, taken: no account is open` : `${chosen.verdict}${pick.account?.pinned ? ", pinned" : ""}`;
  return `account ${named(chosen)} (${how}, score ${chosen.score}: ${chosen.verdict === "spend" ? "spend: " : ""}${chosen.reason})${others.length ? ` over ${others.join(", ")}` : ""}`;
}

/** Whether the agent has any account a run may start on (`ok` or `pacing`): when none, dispatch pauses as it does without a pool. */
export function anyOpen(accounts: Account[], state: (name: string) => AccountState, agent: Kinds, now: number, balance: Balance = BALANCE): boolean {
  return rankAccounts(accounts, state, agent, now, DEFAULT_TIER, balance).some((s) => OPEN.includes(s.verdict));
}

/**
 * Whether the agent's pool is at its cap of live runs: no account open, at least one merely `busy`
 * and none `held`. Dispatch holds, but nothing has stalled: every account works. Raising a `weight`
 * takes more. False with an open account, and false once an account is full or held, when the hold
 * is the limit's (`nextReset` says until when).
 */
export function atCap(accounts: Account[], state: (name: string) => AccountState, agent: Kinds, now: number, balance: Balance = BALANCE): boolean {
  const ranked = rankAccounts(accounts, state, agent, now, DEFAULT_TIER, balance);
  return ranked.length > 0 && !ranked.some((s) => OPEN.includes(s.verdict) || s.verdict === "held") && ranked.some((s) => s.verdict === "busy");
}

/** The earliest reset among the agent's accounts that are not open; null when none says. */
export function nextReset(accounts: Account[], state: (name: string) => AccountState, agent: Kinds, now: number, balance: Balance = BALANCE): number | null {
  const resets = rankAccounts(accounts, state, agent, now, DEFAULT_TIER, balance)
    .filter((s) => !OPEN.includes(s.verdict) && s.resetsAt != null)
    .map((s) => s.resetsAt!);
  return resets.length ? Math.min(...resets) : null;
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
  const pctOf = (w: UsageWindow) => (w.used == null ? null : Math.round(w.used * 100));
  const key = (u: AccountUsage) => JSON.stringify([pctOf(u.fiveHour), u.fiveHour.resetsAt, pctOf(u.sevenDay), u.sevenDay.resetsAt, u.has5h, u.exhaustedAt != null]);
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

/** One account as the board shows it: its headroom, its windows, when it resets, whether a run may take it now, its verdict and why. */
export interface AccountView extends Account {
  creditLeft?: number;
  burnPerDay?: number;
  runsOutAt?: number | null;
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
  verdict: Verdict;
  /** The verdict in words (`5h 62% now, ~81% in 2 h, resets 14:10`). */
  reason: string;
  score: number;
  /** The five-hour % used now; null when unknown (the bar is then drawn empty and says so). */
  used5: number | null;
  /** The five-hour % once a new run has spent `horizonHours` on it: what the score looks at. */
  projected5: number;
  /** The weekly % used now; null when unknown. */
  used7: number | null;
  /** Points ahead (positive) or behind an even week; null when the week is unknown. */
  pace7: number | null;
  /** The verdict as a line says it: `held until 14:10`, else the verdict (`verdictWords`). */
  words: string;
  /** The pace in words (`+12% ahead of the week`); null when the week is unknown. */
  pace: string | null;
}

export function accountViews(accounts: Account[], usage: (name: string) => AccountUsage, runsOn: (name: string) => number, now: number, tiersOn: (name: string) => string[] = () => [], samples: (name: string) => BurnSample[] = () => [], balance: Balance = BALANCE, spend: (name: string) => { spent: number; burnPerDay: number; unknown: boolean } = () => ({ spent: 0, burnPerDay: 0, unknown: false })): AccountView[] {
  return accounts.map((a) => {
    const u = usage(a.name);
    const cost = a.provider === "bedrock" ? spend(a.name) : null;
    const s = scoreAccount(a, { usage: u, live: runsOn(a.name), samples: samples(a.name), spent: cost?.spent, burnPerDay: cost?.burnPerDay, unknownSpend: cost?.unknown }, now, DEFAULT_TIER, balance);
    const out = a.provider === "bedrock" ? s.verdict === "full" : exhausted(u, now);
    return {
      ...a,
      headroom: a.provider === "bedrock" && a.budget ? Math.max(0, 1 - (cost?.spent ?? 0) / a.budget.credit) : headroomOf(u, now),
      ...(a.provider === "bedrock" && a.budget ? { creditLeft: Math.max(0, a.budget.credit - (cost?.spent ?? 0)), burnPerDay: cost?.burnPerDay ?? 0, runsOutAt: cost?.burnPerDay ? now + Math.max(0, a.budget.credit - (cost?.spent ?? 0)) / cost.burnPerDay * 86_400_000 : null } : {}),
      exhausted: out,
      resetsAt: u.fiveHour.resetsAt,
      heardAt: u.heardAt,
      fiveHour: u.fiveHour,
      sevenDay: u.sevenDay,
      has5h: u.has5h,
      source: u.source,
      runs: s.live,
      tiers: tiersOn(a.name),
      verdict: s.verdict,
      reason: s.reason,
      score: s.score,
      used5: s.used5,
      projected5: s.projected5,
      used7: s.used7,
      pace7: s.pace7,
      words: verdictWords({ verdict: s.verdict, resetsAt: out && a.provider !== "bedrock" ? exhaustedUntil(u) : null }, now),
      pace: paceWords(s.pace7),
    };
  });
}

// ---- the words the Machine page, the terminal and the voice share ----

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** When a reset comes, in words: `14:10` today, `tomorrow 09:00`, `Thu 09:00` further on. */
export function resetWords(at: number, now: number): string {
  const d = new Date(at);
  if (d.toDateString() === new Date(now).toDateString()) return clock(at);
  if (d.toDateString() === new Date(now + 86_400_000).toDateString()) return `tomorrow ${clock(at)}`;
  return `${DAYS[d.getDay()]} ${clock(at)}`;
}

/** The verdict as a line says it: `held until 14:10` (`held` when no reset is known), else the verdict itself. */
export function verdictWords(a: { verdict: Verdict; resetsAt: number | null }, now: number): string {
  if (a.verdict !== "held") return a.verdict;
  return a.resetsAt != null && a.resetsAt > now ? `held until ${resetWords(a.resetsAt, now)}` : "held";
}

/** The pace in words: `+12% ahead of the week`, `8% behind the week`, `on pace` within a point; null when the week is unknown. */
export function paceWords(pace7: number | null): string | null {
  if (pace7 == null) return null;
  const n = Math.round(pace7);
  if (Math.abs(n) < 1) return "on pace";
  return n > 0 ? `+${n}% ahead of the week` : `${-n}% behind the week`;
}

/** One window in words, for a bar's label and the terminal: `62% used · resets 14:10`; `no reading` when unknown; `none` on a plan without one. */
export function windowWords(used: number | null, resetsAt: number | null, now: number, has = true): string {
  if (!has) return "none";
  if (used == null) return "no reading";
  const resets = resetsAt != null && resetsAt > now ? ` · resets ${resetWords(resetsAt, now)}` : "";
  return `${Math.round(used)}% used${resets}`;
}

/** One account as a row of the table the Machine page and `shogun-flow accounts` both show: every cell in words. */
export interface AccountRow {
  name: string;
  /** The agent's kind: `claude`, `codex`. */
  kind: string;
  /** `×1`, `×2`. */
  weight: string;
  fiveHour: string;
  sevenDay: string;
  /** `+12% ahead of the week`; `week unknown` when nothing was read. */
  pace: string;
  /** `2 live`, `none live`. */
  live: string;
  score: string;
  /** `ok`, `pacing`, `full`, `busy`, `held until 14:10`; `· pinned` added when so. */
  verdict: string;
}

export function accountRow(a: AccountView, now: number): AccountRow {
  const weight = a.weight && a.weight > 0 ? a.weight : 1;
  const limit = a.resetsAt != null && a.resetsAt > now ? ` · resets ${resetWords(a.resetsAt, now)}` : "";
  if (a.provider === "bedrock") {
    const expires = a.budget?.expires ?? "?";
    const out = a.runsOutAt != null ? `spends out ~${new Date(a.runsOutAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "run-out unknown";
    return { name: a.name, kind: "claude / bedrock", weight: `×${weight}`, fiveHour: `$${(a.creditLeft ?? 0).toFixed(2)} credit left`, sevenDay: `expires ${expires}`, pace: `$${(a.burnPerDay ?? 0).toFixed(2)}/day · ${out}`, live: a.runs ? `${a.runs} live` : "none live", score: String(a.score), verdict: `${a.words}${a.pinned ? " · pinned" : ""}` };
  }
  return {
    name: a.name,
    kind: a.agent,
    weight: `×${weight}`,
    fiveHour: a.exhausted ? `at its limit${limit}` : windowWords(a.used5, a.fiveHour.resetsAt, now, a.has5h),
    sevenDay: windowWords(a.used7, a.sevenDay.resetsAt, now),
    pace: a.pace ?? "week unknown",
    live: a.runs ? `${a.runs} live` : "none live",
    score: String(a.score),
    verdict: `${a.words}${a.pinned ? " · pinned" : ""}`,
  };
}

const COLUMNS: Array<[keyof AccountRow, string]> = [
  ["name", "account"],
  ["kind", "kind"],
  ["weight", "weight"],
  ["fiveHour", "5h"],
  ["sevenDay", "7d"],
  ["pace", "pace"],
  ["live", "live"],
  ["score", "score"],
  ["verdict", "verdict"],
];

/** The accounts as `shogun-flow accounts` prints them: a header and one line per account, the same cells the Machine page shows. */
export function accountTable(views: AccountView[], now: number): string {
  const rows = views.map((a) => accountRow(a, now));
  const width = (k: keyof AccountRow, head: string) => Math.max(head.length, ...rows.map((r) => r[k].length));
  const line = (cell: (k: keyof AccountRow, head: string) => string) => COLUMNS.map(([k, head]) => cell(k, head).padEnd(width(k, head))).join("  ").trimEnd();
  return [line((_, head) => head), ...rows.map((r) => line((k) => r[k]))].join("\n");
}

/** What a `run.rehome` line names as the account a run on the owner's own login left. */
const OWN_LOGIN = "its own login";

/**
 * The `run.rehome` event's line, kept beside `rehomeMove`, its reader, so the run page and the timeline
 * read what the run manager wrote: `claude on main hit its limit (Claude's usage limit, resumes ~15:00):
 * goes on as codex on account cx (codex) (ok, score 70: …) over main (claude) full 120`. The account the
 * run left is `its own login` when it had none; `pick` is `pickLine`'s words for the one it took.
 */
export function rehomeLine(move: { fromAgent: string; from: string | null; limit: string; toAgent: string; pick: string }): string {
  return `${move.fromAgent} on ${move.from ?? OWN_LOGIN} hit its limit (${move.limit}): goes on as ${move.toAgent} on ${move.pick}`;
}

/** A run's move between accounts as a `run.rehome` event says it: each side's agent and account (`from` null for the owner's own login). */
export interface RehomeMove {
  fromAgent: string;
  from: string | null;
  toAgent: string;
  to: string;
}

/** The move a `run.rehome` event's summary says (`rehomeLine`'s); null when it does not read as one. */
export function rehomeMove(summary: string): RehomeMove | null {
  const m = summary.match(/^(\S+) on (its own login|\S+) hit its limit \(.*\): goes on as (\S+) on account (\S+)/);
  return m ? { fromAgent: m[1]!, from: m[2] === OWN_LOGIN ? null : m[2]!, toAgent: m[3]!, to: m[4]! } : null;
}

/** Where a run is, in words: `on main (claude) · high`; `on claude` for the owner's own login. */
export function onWords(run: { agent: string; account: string | null; tier?: string | null }): string {
  const where = run.account ? `on ${run.account} (${run.agent})` : `on ${run.agent}`;
  return run.tier ? `${where} · ${run.tier}` : where;
}
