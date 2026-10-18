// The pool of agent accounts on this machine, pure: which one a run takes, which one a run stopped
// on its usage limit moves to, and how much headroom each has. The accounts themselves live in
// `~/.shogun/config.json` (`src/home.ts`): a name, the agent's kind and where its login lives,
// never a token. Their usage is the daemon's reading of the agent's own words (a limit hit, a reset
// time), kept as a setting per account (`usageKey`).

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

/** What the daemon knows of an account's window: how much is used (0 to 1) and when it resets; null fields when it never said. */
export interface AccountUsage {
  used: number | null;
  resetsAt: number | null;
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

/** The account's headroom, 0 to 1: none while exhausted, all of it once its window reset, else what the window leaves when known. */
export function headroomOf(usage: AccountUsage, now: number): number {
  if (exhausted(usage, now)) return 0;
  // A window that reset since the account was last heard from is a fresh one.
  if (usage.used == null || (usage.resetsAt != null && now >= usage.resetsAt) || (usage.exhaustedAt != null && usage.resetsAt == null)) return 1;
  return Math.max(0, Math.min(1, 1 - usage.used));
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

/** The usage after the account hit its limit: exhausted from now, with the reset time when one was said. */
export function hit(usage: AccountUsage, now: number, resetsAt: number | null): AccountUsage {
  return { ...usage, used: 1, exhaustedAt: now, resetsAt: resetsAt ?? usage.resetsAt, heardAt: now };
}

/** The usage once the limit lifted: the window is open again, what the agent said of it when it did. */
export function lifted(usage: AccountUsage, now: number, used: number | null = null): AccountUsage {
  return { used, resetsAt: null, exhaustedAt: null, heardAt: now };
}

/** The usage as the agent's own status says it: a share used and when it resets. */
export function reported(usage: AccountUsage, now: number, used: number, resetsAt: number | null): AccountUsage {
  const u = Math.max(0, Math.min(1, used));
  return { ...usage, used: u, resetsAt: resetsAt ?? usage.resetsAt, exhaustedAt: u >= 1 ? (usage.exhaustedAt ?? now) : null, heardAt: now };
}

/** One account as the board shows it: its headroom, when it resets, whether a run may take it now. */
export interface AccountView extends Account {
  headroom: number;
  exhausted: boolean;
  resetsAt: number | null;
  heardAt: number | null;
  /** Live runs on it now. */
  runs: number;
  /** The tiers of the live runs on it (`src/core/tiers.ts`), highest first, one per run with a tier. */
  tiers: string[];
}

export function accountViews(accounts: Account[], usage: (name: string) => AccountUsage, runsOn: (name: string) => number, now: number, tiersOn: (name: string) => string[] = () => []): AccountView[] {
  return accounts.map((a) => {
    const u = usage(a.name);
    return { ...a, headroom: headroomOf(u, now), exhausted: exhausted(u, now), resetsAt: u.resetsAt, heardAt: u.heardAt, runs: runsOn(a.name), tiers: tiersOn(a.name) };
  });
}
