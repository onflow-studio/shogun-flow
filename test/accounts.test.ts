import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  type Account,
  type AccountState,
  type AccountUsage,
  accountRow,
  accountsOf,
  accountTable,
  accountViews,
  onWords,
  paceWords,
  rehomeLine,
  rehomeMove,
  resetWords,
  verdictWords,
  windowWords,
  anyOpen,
  atCap,
  BALANCE,
  codexReport,
  dispatchPool,
  EXHAUSTED_FOR_MS,
  exhausted,
  headroomOf,
  hit,
  KEEP_USAGE_MS,
  lifted,
  nextReset,
  NO_USAGE,
  observedBurn,
  parseResetsAt,
  pickAccount,
  pickLine,
  rankAccounts,
  readSamples,
  readStatusLine,
  readUsage,
  reported,
  sampleMinute,
  SAMPLES_KEEP_MS,
  samplesKey,
  scoreAccount,
  STALE_MS,
  statusModel,
  UNKNOWN_USED,
  usageChanged,
  usageKey,
  windowUsed,
  withSample,
} from "../src/core/accounts.ts";
import { Db } from "../src/core/db.ts";
import { balanceOf, HomeConfigSchema, loginFolders } from "../src/home.ts";
import { bedrockCost, bedrockSpend, readBedrockThrottle } from "../src/core/bedrock.ts";

const NOW = new Date(2026, 9, 10, 12, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const pool: Account[] = [
  { name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main" },
  { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" },
  { name: "codex-one", agent: "codex", home: "/home/sample/.shogun/accounts/codex-one" },
];
const bedrock: Account = { name: "credits", agent: "claude", provider: "bedrock", aws: { profile: "credits", region: "us-east-1" }, budget: { credit: 100, expires: "2026-12-31" } };
const usageOf = (table: Record<string, Partial<AccountUsage>>) => (name: string): AccountUsage => ({ ...NO_USAGE, ...table[name] });
/** A reading of both windows, as the status line gives it. */
const read = (five: number, seven: number, resetsAt: number | null = null) => ({ fiveHour: { used: five, resetsAt }, sevenDay: { used: seven, resetsAt: null }, has5h: true });
/** Each account's usage and live runs, as the score takes them. */
const stateOf = (table: Record<string, Partial<AccountUsage> & { live?: number }>) => (name: string): AccountState => {
  const { live = 0, ...usage } = table[name] ?? {};
  return { usage: { ...NO_USAGE, ...usage }, live };
};
/** A five-hour window read at `NOW`: its share used and when it resets. */
const win = (used: number, resetsIn: number): AccountUsage => ({ ...NO_USAGE, fiveHour: { used, resetsAt: NOW + resetsIn }, heardAt: NOW, source: "statusline" });
/** Half the week gone: an even account would be at 50%. */
const week = (used: number) => ({ sevenDay: { used, resetsAt: NOW + 3.5 * DAY } });

describe("the pool of accounts", () => {
  it("knows an account's headroom: half until heard, what its fullest window leaves, none while exhausted", () => {
    // Nothing measured: an idle login counts as half used in both windows, neither first nor last in line.
    expect(headroomOf(NO_USAGE, NOW)).toBe(UNKNOWN_USED);
    expect(headroomOf(reported(NO_USAGE, NOW, read(0.4, 0.1), "statusline"), NOW)).toBeCloseTo(0.6);
    // The weekly window is the fuller one: it is the headroom.
    expect(headroomOf(reported(NO_USAGE, NOW, read(0.2, 0.9), "statusline"), NOW)).toBeCloseTo(0.1);
    const out = hit(NO_USAGE, NOW, NOW + 2 * HOUR);
    expect(out).toMatchObject({ fiveHour: { used: 1, resetsAt: NOW + 2 * HOUR }, exhaustedAt: NOW, heardAt: NOW, source: "limit" });
    expect(exhausted(out, NOW)).toBe(true);
    expect(headroomOf(out, NOW)).toBe(0);
    expect(exhausted(out, NOW + 2 * HOUR + 1)).toBe(false);
    // Once the window reset it is a fresh one, and the weekly one was never read: half.
    expect(headroomOf(out, NOW + 2 * HOUR + 1)).toBe(UNKNOWN_USED);
    // No reset time said: out for the usual window, then unknown again, never full for a sixth hour.
    const vague = hit(NO_USAGE, NOW, null);
    expect(exhausted(vague, NOW + EXHAUSTED_FOR_MS - 1)).toBe(true);
    expect(exhausted(vague, NOW + EXHAUSTED_FOR_MS)).toBe(false);
    expect(headroomOf(vague, NOW + EXHAUSTED_FOR_MS)).toBe(UNKNOWN_USED);
    expect(lifted(out, NOW + 3 * HOUR)).toEqual({ ...NO_USAGE, fiveHour: { used: null, resetsAt: null }, exhaustedAt: null, heardAt: NOW + 3 * HOUR, source: "limit" });
    // The week the account spoke of stays once the five-hour limit lifted.
    expect(lifted({ ...out, ...week(0.3) }, NOW + 3 * HOUR).sevenDay).toEqual({ used: 0.3, resetsAt: NOW + 3.5 * DAY });
    expect(usageKey("main")).toBe("account:main:usage");
    expect(samplesKey("main")).toBe("account:main:samples");
  });

  it("reads a window as unknown once a reading with no reset time is six hours old, and as fresh once its reset passed", () => {
    const u = reported(NO_USAGE, NOW, read(0.8, 0.3), "statusline");
    expect(windowUsed(u.fiveHour, u, NOW + STALE_MS - 1)).toBeCloseTo(0.8);
    expect(windowUsed(u.fiveHour, u, NOW + STALE_MS)).toBe(UNKNOWN_USED);
    expect(headroomOf(u, NOW + STALE_MS)).toBe(UNKNOWN_USED);
    const timed = reported(NO_USAGE, NOW, read(0.8, 0.3, NOW + HOUR), "statusline");
    // With a reset time the reading holds until it, however old.
    expect(windowUsed(timed.fiveHour, timed, NOW + HOUR - 1)).toBeCloseTo(0.8);
    expect(windowUsed(timed.fiveHour, timed, NOW + HOUR)).toBe(0);
    expect(headroomOf(timed, NOW + STALE_MS)).toBe(UNKNOWN_USED); // the weekly reading, with no reset, aged out
  });

  it("takes a reading of the windows: each one named replaces the kept one, a full one marks the account exhausted, room clears it", () => {
    const first = reported(NO_USAGE, NOW, read(0.42, 0.18, NOW + 3 * HOUR), "statusline");
    expect(first).toEqual({ fiveHour: { used: 0.42, resetsAt: NOW + 3 * HOUR }, sevenDay: { used: 0.18, resetsAt: null }, has5h: true, exhaustedAt: null, heardAt: NOW, source: "statusline" });
    // Only the weekly window in a later reading: the five-hour one stays as it was.
    const weekly = reported(first, NOW + HOUR, { fiveHour: null, sevenDay: { used: 0.2, resetsAt: NOW + 6 * 86_400_000 }, has5h: true }, "agent");
    expect(weekly.fiveHour).toEqual(first.fiveHour);
    expect(weekly).toMatchObject({ sevenDay: { used: 0.2, resetsAt: NOW + 6 * 86_400_000 }, heardAt: NOW + HOUR, source: "agent" });
    // Over the top is full, and full is exhausted, as a limit hit is.
    const full = reported(first, NOW + HOUR, read(1.2, 0.3, NOW + 3 * HOUR), "statusline");
    expect(full).toMatchObject({ fiveHour: { used: 1 }, exhaustedAt: NOW + HOUR });
    expect(exhausted(full, NOW + 2 * HOUR)).toBe(true);
    expect(exhausted(full, NOW + 3 * HOUR)).toBe(false);
    // A later reading with room clears the exhaustion.
    expect(reported(full, NOW + 2 * HOUR, read(0.1, 0.3), "statusline").exhaustedAt).toBeNull();
    // A plan with no five-hour window: the weekly one alone decides.
    const weeklyOnly = reported(NO_USAGE, NOW, { fiveHour: null, sevenDay: { used: 0.7, resetsAt: null }, has5h: false }, "agent");
    expect(weeklyOnly.has5h).toBe(false);
    expect(headroomOf(weeklyOnly, NOW)).toBeCloseTo(0.3);
    // What the board shows changed: a whole percent, a reset, the exhaustion.
    expect(usageChanged(first, reported(first, NOW + 1, read(0.424, 0.18, NOW + 3 * HOUR), "statusline"))).toBe(false);
    expect(usageChanged(first, reported(first, NOW + 1, read(0.43, 0.18, NOW + 3 * HOUR), "statusline"))).toBe(true);
    expect(usageChanged(first, full)).toBe(true);
  });

  it("reads the setting back, this build's shape or the older one-window one, and nothing from a broken one", () => {
    const u = reported(NO_USAGE, NOW, read(0.42, 0.18, NOW + 3 * HOUR), "statusline");
    expect(readUsage(JSON.stringify(u))).toEqual(u);
    expect(readUsage(JSON.stringify({ used: 0.8, resetsAt: NOW + HOUR, exhaustedAt: null, heardAt: NOW }))).toEqual({ ...NO_USAGE, fiveHour: { used: 0.8, resetsAt: NOW + HOUR }, heardAt: NOW });
    expect(readUsage(JSON.stringify({ used: 1, resetsAt: null, exhaustedAt: NOW, heardAt: NOW }))).toMatchObject({ fiveHour: { used: 1, resetsAt: null }, exhaustedAt: NOW });
    expect(readUsage(null)).toEqual(NO_USAGE);
    expect(readUsage("not json")).toEqual(NO_USAGE);
  });

  it("scores an account by where its windows will be, with a verdict and the reason in words", () => {
    // 62% now, one run of the medium tier for two hours: ~82% at a reset four hours away.
    const s = scoreAccount(pool[0]!, { usage: win(0.62, 4 * HOUR), live: 0 }, NOW);
    expect(s).toMatchObject({ verdict: "ok", used5: 62, projected5: 82, score: 82, burn: 10, observed: false });
    expect(s.reason).toBe("5h 62% now, ~82% in 2 h, resets 16:00");
    // The same account resetting in twenty minutes: only those minutes count.
    const soon = scoreAccount(pool[0]!, { usage: win(0.8, 20 * 60_000), live: 0 }, NOW);
    expect(soon.verdict).toBe("ok");
    expect(soon.projected5).toBeCloseTo(80 + 10 / 3, 1);
    expect(soon.reason).toBe("5h 80% now, ~83% in 20 min, resets 12:20");
    // With a run on it too, the twenty minutes carry it over the line.
    expect(scoreAccount(pool[0]!, { usage: win(0.8, 20 * 60_000), live: 1 }, NOW)).toMatchObject({ verdict: "full", projected5: 86.7 });
    // The week: half gone at 70% is twenty points ahead of pace.
    const ahead = scoreAccount(pool[0]!, { usage: { ...win(0.1, 4 * HOUR), ...week(0.7) }, live: 0 }, NOW);
    expect(ahead).toMatchObject({ verdict: "pacing", used7: 70, pace7: 20, score: 90 });
    expect(ahead.reason).toBe("5h 10% now, ~30% in 2 h, resets 16:00 · 7d 70%, 20 ahead of pace");
    // Nothing measured yet: the guess ranks it, but never makes it full.
    const unknown = scoreAccount(pool[0]!, { usage: NO_USAGE, live: 2 }, NOW);
    expect(unknown).toMatchObject({ verdict: "ok", used5: null, used7: null, pace7: null, projected5: 100, score: 120 });
    expect(unknown.reason).toBe("5h 50%? now, ~100% in 2 h · 2 live");
    // A plan with no five-hour window: nothing to project, the week alone decides.
    const weeklyOnly = scoreAccount(pool[0]!, { usage: { ...NO_USAGE, has5h: false, ...week(0.3), heardAt: NOW }, live: 0 }, NOW);
    expect(weeklyOnly).toMatchObject({ verdict: "ok", used5: null, projected5: 0, used7: 30, pace7: -20, score: 30 });
    expect(weeklyOnly.reason).toBe("no 5h window · 7d 30%");
    // The reason never carries a secret, and the settings can move every line.
    expect(JSON.stringify(s)).not.toMatch(/token|secret|credential/i);
    expect(scoreAccount(pool[0]!, { usage: win(0.62, 4 * HOUR), live: 0 }, NOW, "xhigh").projected5).toBe(100);
    expect(scoreAccount(pool[0]!, { usage: win(0.62, 4 * HOUR), live: 0 }, NOW, "low", { ...BALANCE, horizonHours: 1 }).projected5).toBe(68);
  });

  it("spends expiring Bedrock credit before an open subscription, then stops at its budget", () => {
    const state = (name: string): AccountState => name === "credits" ? { usage: NO_USAGE, live: 0, spent: 12, burnPerDay: 0.5 } : { usage: win(0.1, 4 * HOUR), live: 0 };
    const picked = pickAccount([pool[0]!, bedrock], state, "claude", NOW);
    expect(picked.account?.name).toBe("credits");
    expect(picked.ranked[0]?.verdict).toBe("spend");
    expect(pickLine(picked)).toContain("spend: credit expires");
    expect(pickAccount([{ ...pool[0]!, pinned: true }, bedrock], state, "claude", NOW).account?.name).toBe("main");
    expect(pickAccount([bedrock, pool[0]!], (n) => n === "credits" ? { ...state(n), spent: 100 } : state(n), "claude", NOW).account?.name).toBe("main");
    const view = accountViews([bedrock], () => NO_USAGE, () => 0, NOW, undefined, undefined, undefined, () => ({ spent: 12, burnPerDay: 0.5, unknown: false }))[0]!;
    expect(view.creditLeft).toBe(88);
    expect(accountRow(view, NOW)).toMatchObject({ fiveHour: "$88.00 credit left", pace: expect.stringContaining("$0.50/day"), verdict: "spend" });
  });

  it("leaves a Bedrock account out of credit or past its expiry out of dispatch's pool, so it never holds dispatch", () => {
    const spent = (name: string): AccountState => (name === "credits" ? { usage: NO_USAGE, live: 0, spent: 100, burnPerDay: 1 } : { usage: win(0.1, 4 * HOUR), live: 0 });
    // Alone, a spent credit is no pool: nothing open, nothing at its cap, and no reset to wait for; the runs go on the owner's own login.
    expect(anyOpen([bedrock], spent, "claude", NOW)).toBe(false);
    expect(nextReset([bedrock], spent, "claude", NOW)).toBeNull();
    expect(dispatchPool([bedrock], spent, "claude", NOW)).toEqual([]);
    expect(pickAccount([bedrock], spent, "claude", NOW).account).toBeNull();
    // Past its expiry, the same.
    const late = Date.parse("2027-01-02T12:00:00Z");
    expect(dispatchPool([bedrock], () => ({ usage: NO_USAGE, live: 0, spent: 0 }), "claude", late)).toEqual([]);
    // Beside a subscription, the pool is the subscription, whose own verdict decides.
    expect(dispatchPool([bedrock, pool[0]!], spent, "claude", NOW).map((a) => a.name)).toEqual(["main"]);
    // With credit, or merely busy, it stays: a busy credit is a pool at its cap, not a stall.
    expect(dispatchPool([bedrock], () => ({ usage: NO_USAGE, live: 0, spent: 12 }), "claude", NOW).map((a) => a.name)).toEqual(["credits"]);
    const busy = () => ({ usage: NO_USAGE, live: 5, spent: 12 });
    expect(dispatchPool([bedrock], busy, "claude", NOW).map((a) => a.name)).toEqual(["credits"]);
    expect(atCap(dispatchPool([bedrock], busy, "claude", NOW), busy, "claude", NOW)).toBe(true);
  });

  it("gives each usage row of an older database the account of its run, once", () => {
    const file = join(mkdtempSync(join(tmpdir(), "shogun-usage-")), "shogun.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE runs (id TEXT PRIMARY KEY, project TEXT NOT NULL, issue TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, role TEXT NOT NULL, role_version TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, branch TEXT NOT NULL, workdir TEXT NOT NULL, session TEXT NOT NULL, started_at INTEGER NOT NULL, last_event_at INTEGER NOT NULL, account TEXT)");
    old.exec("CREATE TABLE run_usage (run_id TEXT NOT NULL, source TEXT NOT NULL, model TEXT, ts INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, PRIMARY KEY (run_id, source))");
    old.exec("INSERT INTO runs VALUES ('aaaa0001', 'acme/widgets', '7', 't', 'u', 'builder', 'v', 'claude', 'done', 'b', '/w', 's', 1, 1, 'credits')");
    old.exec("INSERT INTO run_usage VALUES ('aaaa0001', 't', 'opus', 1, 1000000, 0, 0, 0)");
    old.close();
    const db = new Db(file);
    expect(db.bedrockTokens("credits").map((t) => t.input)).toEqual([1_000_000]);
    // A new reading of the same transcript keeps its account, whatever the run's account is now.
    db.updateRun("aaaa0001", { account: "main" });
    db.recordUsage("aaaa0001", { source: "t", model: "opus", input: 2_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(db.bedrockTokens("credits").map((t) => t.input)).toEqual([2_000_000]);
    expect(db.bedrockTokens("main")).toEqual([]);
  });

  it("accepts a Bedrock profile and budget without a login folder", () => {
    expect(HomeConfigSchema.parse({ accounts: [bedrock] }).accounts[0]).toMatchObject(bedrock);
    expect(HomeConfigSchema.safeParse({ accounts: [{ ...bedrock, configDir: "/tmp/login" }] }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ accounts: [{ ...bedrock, aws: undefined }] }).success).toBe(false);
  });

  it("prices recorded Bedrock tokens once, including cache reads and writes", () => {
    const row = { model: "global.anthropic.claude-sonnet-4-5-20250929-v1:0", input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000, at: NOW - DAY };
    expect(bedrockCost(row)).toBeCloseTo(22.05);
    expect(bedrockSpend([row], NOW)).toMatchObject({ spent: 22.05, burnPerDay: 22.05, unknown: false });
    expect(bedrockCost({ ...row, model: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(0);
    expect(bedrockSpend([{ ...row, model: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }], NOW)).toMatchObject({ spent: 0, unknown: false });
    // Haiku and the Opus aliases are priced; a model the table does not know, or none, at the highest rate.
    const million = { ...row, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(bedrockCost({ ...million, model: "global.anthropic.claude-haiku-4-5-20251001-v1:0" })).toBe(1);
    expect(bedrockCost({ ...million, model: "opus" })).toBe(5);
    expect(bedrockCost({ ...million, model: "anthropic.claude-opus-4-1-20250805-v1:0" })).toBe(15);
    expect(bedrockCost({ ...million, model: "anthropic.claude-future-9" })).toBe(15);
    expect(bedrockCost({ ...million, model: null })).toBe(15);
    expect(bedrockSpend([{ ...million, model: "anthropic.claude-future-9" }], NOW)).toMatchObject({ spent: 15, unknown: true });
  });

  it("keeps a Bedrock account open after a model the price table does not know, its credit charged at the highest rate", () => {
    const spend = bedrockSpend([{ model: "anthropic.claude-future-9", input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, at: NOW - DAY }], NOW);
    const s = scoreAccount(bedrock, { usage: NO_USAGE, live: 0, spent: spend.spent, burnPerDay: spend.burnPerDay, unknownSpend: spend.unknown }, NOW);
    // At $15 a day it would spend out before the expiry: open, not full.
    expect(s.verdict).toBe("ok");
    expect(s.score).toBe(-85);
    expect(s.reason).toContain("$85.00 left (some at the highest rate)");
  });

  it("reads only Claude Code's Bedrock throttle error near the end", () => {
    expect(readBedrockThrottle("API Error: ThrottlingException: Rate exceeded", NOW)).toEqual({ what: "Bedrock throttled requests", resetsAt: NOW + 5 * 60_000 });
    expect(readBedrockThrottle("test output: 429 Too Many Requests", NOW)).toBeNull();
    expect(readBedrockThrottle(`API Error: ThrottlingException\n${"later output\n".repeat(12)}`, NOW)).toBeNull();
  });

  it("with three accounts at different usage and live runs, a new run takes the lowest score", () => {
    const state = stateOf({
      main: { ...win(0.4, 3 * HOUR), live: 1 }, // 40 + (10 + 10) × 2 = 80, + 10 live
      spare: { ...win(0.2, 4 * HOUR), live: 2 }, // 20 + (20 + 10) × 2 = 80, + 20 live
      "codex-one": {},
    });
    const three = [...pool, { name: "third", agent: "claude", configDir: "/home/sample/.shogun/accounts/third" }];
    const withThird = (name: string) => (name === "third" ? { usage: win(0.6, HOUR), live: 0 } : state(name)); // 60 + 10 × 1 = 70
    const pick = pickAccount(three, withThird, "claude", NOW);
    expect(pick.account?.name).toBe("third");
    expect(pick.ranked.map((s) => [s.name, s.verdict, s.score])).toEqual([
      ["third", "ok", 70],
      ["main", "ok", 90],
      ["spare", "ok", 100],
    ]);
    expect(pickLine(pick)).toBe("account third (ok, score 70: 5h 60% now, ~70% in 1 h, resets 13:00) over main ok 90, spare ok 100");
    // A tie goes to fewer live runs, then the list's order.
    const tied = stateOf({ main: { ...win(0.4, 4 * HOUR), live: 1 }, spare: { ...win(0.5, 4 * HOUR), live: 0 } }); // both 90
    expect(pickAccount(pool, tied, "claude", NOW).account?.name).toBe("spare");
    const even = stateOf({ main: win(0.4, 4 * HOUR), spare: win(0.4, 4 * HOUR) });
    expect(pickAccount(pool, even, "claude", NOW).account?.name).toBe("main");
    // The one a run just left is never picked again, and an agent with no account has no pick.
    expect(pickAccount(pool, even, "claude", NOW, undefined, undefined, ["main"]).account?.name).toBe("spare");
    expect(pickAccount(pool, even, "codex", NOW).account?.name).toBe("codex-one");
    expect(pickAccount(pool, even, "other", NOW)).toEqual({ account: null, ranked: [], taken: false });
    expect(pickLine({ account: null, ranked: [], taken: false })).toBe("the owner's own login");
  });

  it("an account near its reset beats a fresh one with runs on it", () => {
    // 80% but resetting in twenty minutes: ~83% by then. 10% with two runs and four hours to go: 70% in two hours, and two runs' weight.
    const state = stateOf({ main: { ...win(0.8, 20 * 60_000), ...week(0.3) }, spare: { ...win(0.1, 4 * HOUR), ...week(0.3), live: 2 } });
    const pick = pickAccount(pool, state, "claude", NOW);
    expect(pick.account?.name).toBe("main");
    expect(pick.ranked.map((s) => [s.name, s.verdict, s.score])).toEqual([
      ["main", "ok", 83.3],
      ["spare", "ok", 90],
    ]);
  });

  it("uses a pacing account only when no account is ok", () => {
    // Pacing scores lower (82) than the ok one (84) and still loses; it is taken once the ok one is out.
    const state = stateOf({ main: { ...win(0.1, 4 * HOUR), ...week(0.66) }, spare: { ...win(0.64, 4 * HOUR), ...week(0.4) } });
    const pick = pickAccount(pool, state, "claude", NOW);
    expect(pick.ranked.map((s) => [s.name, s.verdict, s.score])).toEqual([
      ["spare", "ok", 84],
      ["main", "pacing", 82],
    ]);
    expect(pick.account?.name).toBe("spare");
    const out = stateOf({ main: { ...win(0.1, 4 * HOUR), ...week(0.66) }, spare: { ...hit(NO_USAGE, NOW, NOW + HOUR) } });
    expect(pickAccount(pool, out, "claude", NOW).account?.name).toBe("main");
    expect(anyOpen(pool, out, "claude", NOW)).toBe(true);
  });

  it("skips a full, busy or held account outright, and says so when none is open", () => {
    const four = [...pool, { name: "third", agent: "claude", configDir: "/x/third" }, { name: "wide", agent: "claude", configDir: "/x/wide", weight: 2 }];
    const state = stateOf({
      main: win(0.7, 4 * HOUR), // ~90% in two hours: full
      spare: { ...win(0.1, 4 * HOUR), ...week(0.92) }, // the week nearly spent: full
      third: { ...win(0.1, 30 * 60_000), live: 3 }, // three live runs on weight 1: busy
      wide: { ...win(0.1, 30 * 60_000), live: 3 }, // three on weight 2: room for six
    });
    const ranked = rankAccounts(four, state, "claude", NOW);
    // The skipped ones rank by score too, the least bad first, for a run that must start anyway.
    expect(ranked.map((s) => [s.name, s.verdict, s.score])).toEqual([
      ["wide", "ok", 80],
      ["third", "busy", 80],
      ["main", "full", 90],
      ["spare", "full", 134],
    ]);
    expect(ranked.find((s) => s.name === "third")?.reason).toBe("5h 10% now, ~30% in 30 min, resets 12:30 · 3 live, its cap");
    expect(pickAccount(four, state, "claude", NOW)).toMatchObject({ account: { name: "wide" }, taken: false });
    // Held: at its limit until the reset.
    const held = stateOf({ main: hit(NO_USAGE, NOW, NOW + HOUR), spare: hit(NO_USAGE, NOW, null) });
    const none = pickAccount(pool, held, "claude", NOW);
    expect(none).toMatchObject({ account: null, taken: false });
    expect(none.ranked.map((s) => s.verdict)).toEqual(["held", "held"]);
    expect(none.ranked[0]!.reason).toBe("at its limit, resets 13:00");
    expect(pickLine(none)).toBe("no open account: main held, spare held");
    expect(anyOpen(pool, held, "claude", NOW)).toBe(false);
    expect(nextReset(pool, held, "claude", NOW)).toBe(NOW + HOUR);
    expect(anyOpen(pool, held, "claude", NOW + 2 * HOUR)).toBe(true); // main resets after an hour
    // A window read full by the agent itself holds the account the same way.
    const fullRead = stateOf({ main: reported(NO_USAGE, NOW, read(1, 0.3, NOW + HOUR), "statusline") });
    expect(pickAccount(pool.slice(0, 1), fullRead, "claude", NOW).ranked[0]).toMatchObject({ verdict: "held", reason: "at its limit, resets 13:00" });
  });

  it("a run that must start while no account is open takes the least bad one that is not held, and says so", () => {
    const three = [...pool, { name: "third", agent: "claude", configDir: "/x/third" }];
    const state = stateOf({
      main: win(0.7, 4 * HOUR), // full, 90
      spare: { ...win(0.1, 30 * 60_000), live: 3 }, // busy, 80: the least bad
      third: hit(NO_USAGE, NOW, NOW + HOUR), // held: never
    });
    const pick = pickAccount(three, state, "claude", NOW);
    expect(pick).toMatchObject({ account: { name: "spare" }, taken: true });
    expect(pick.ranked.map((s) => [s.name, s.verdict])).toEqual([
      ["spare", "busy"],
      ["main", "full"],
      ["third", "held"],
    ]);
    expect(pickLine(pick)).toBe("account spare (busy, taken: no account is open, score 80: 5h 10% now, ~30% in 30 min, resets 12:30 · 3 live, its cap) over main full 90, third held");
    // The pool is not open, and not at its cap either while an account is full or held.
    expect(anyOpen(three, state, "claude", NOW)).toBe(false);
    expect(atCap(three, state, "claude", NOW)).toBe(false);
    // A full one is taken over the owner's own login too; the pin is no order.
    const pinned = pool.map((a) => (a.name === "main" ? { ...a, pinned: true } : a));
    expect(pickAccount(pinned, stateOf({ main: win(0.9, 4 * HOUR), spare: win(0.7, 4 * HOUR) }), "claude", NOW)).toMatchObject({ account: { name: "spare" }, taken: true });
    // Every account merely busy: the pool is at its cap, at work and not stalled; a weight takes more.
    const busy = stateOf({ main: { ...win(0.1, HOUR), live: 3 }, spare: { ...win(0.2, HOUR), live: 3 } });
    expect(atCap(pool, busy, "claude", NOW)).toBe(true);
    expect(atCap(pool.map((a) => ({ ...a, weight: 2 })), busy, "claude", NOW)).toBe(false);
    expect(atCap(pool, busy, "codex", NOW)).toBe(false);
    expect(atCap(pool, busy, "other", NOW)).toBe(false);
  });

  it("takes the pinned account while it is ok, and the best other one when it is not", () => {
    const pinned = pool.map((a) => (a.name === "spare" ? { ...a, pinned: true } : a));
    const even = stateOf({ main: win(0.1, 4 * HOUR), spare: win(0.5, 4 * HOUR) });
    expect(pickAccount(pinned, even, "claude", NOW).account?.name).toBe("spare");
    expect(pickLine(pickAccount(pinned, even, "claude", NOW))).toMatch(/^account spare \(ok, pinned, score 70: /);
    // Pacing is not ok: the pin is a preference, not an order.
    expect(pickAccount(pinned, stateOf({ main: win(0.1, 4 * HOUR), spare: { ...win(0.1, 4 * HOUR), ...week(0.7) } }), "claude", NOW).account?.name).toBe("main");
    expect(pickAccount(pinned, stateOf({ main: win(0.1, 4 * HOUR), spare: hit(NO_USAGE, NOW, NOW + HOUR) }), "claude", NOW).account?.name).toBe("main");
  });

  it("reads the burn one run spends per hour from the last hour of samples, else the tier's default", () => {
    const at = (min: number, used5: number, live = 1) => ({ at: NOW + min * 60_000, used5, used7: null, live });
    expect(observedBurn([at(-60, 10), at(-30, 30), at(0, 40)], NOW, null)).toBe(30);
    expect(observedBurn([at(-60, 10, 2), at(0, 40, 2)], NOW, null)).toBe(15);
    // Only the current window counts: a reset half an hour ago leaves the last half hour.
    expect(observedBurn([at(-60, 10), at(-30, 30), at(0, 40)], NOW, NOW + 4.5 * HOUR)).toBe(20);
    // Too few minutes, a fall (a reset in between), no run live, or no reading: nothing.
    expect(observedBurn([at(-10, 10), at(0, 20)], NOW, null)).toBeNull();
    expect(observedBurn([at(-60, 80), at(0, 10)], NOW, null)).toBeNull();
    expect(observedBurn([at(-60, 10, 0), at(0, 40, 0)], NOW, null)).toBeNull();
    expect(observedBurn([{ at: NOW - HOUR, used5: null, used7: null, live: 1 }, at(0, 40)], NOW, null)).toBeNull();
    // Observed, the burn replaces the default for the runs already on the account.
    const samples = [at(-60, 10), at(0, 40)];
    const s = scoreAccount(pool[0]!, { usage: win(0.4, 4 * HOUR), live: 1, samples }, NOW);
    expect(s).toMatchObject({ burn: 30, observed: true, projected5: 100, verdict: "full" });
    // The samples are kept two hours, newest last, and read back from their setting.
    const kept = withSample([at(-180, 5), at(-60, 10)], at(0, 40));
    expect(kept.map((x) => x.used5)).toEqual([10, 40]);
    expect(readSamples(JSON.stringify(kept))).toEqual(kept);
    expect(readSamples("not json")).toEqual([]);
    expect(readSamples(JSON.stringify([{ nope: 1 }, at(0, 1)]))).toEqual([at(0, 1)]);
    expect(SAMPLES_KEEP_MS).toBe(2 * HOUR);
  });

  it("views each account with its headroom, windows, reset, live runs, verdict and reason, and never a secret", () => {
    const views = accountViews(pool.slice(0, 2), usageOf({ main: hit(NO_USAGE, NOW, NOW + HOUR), spare: reported(NO_USAGE, NOW, read(0.42, 0.18), "statusline") }), (n) => (n === "spare" ? 2 : 0), NOW, (n) => (n === "spare" ? ["high", "medium"] : []));
    // Two runs already on spare for two more hours would exhaust it: full, whatever is left now.
    expect(views.map((v) => [v.name, Math.round(v.headroom * 100) / 100, v.exhausted, v.resetsAt, v.runs, v.source, v.verdict])).toEqual([
      ["main", 0, true, NOW + HOUR, 0, "limit", "held"],
      ["spare", 0.58, false, null, 2, "statusline", "full"],
    ]);
    expect(views[0]!.reason).toBe("at its limit, resets 13:00");
    expect(views[1]).toMatchObject({ fiveHour: { used: 0.42 }, sevenDay: { used: 0.18 }, has5h: true, tiers: ["high", "medium"] });
    expect(views[1]!.reason).toBe("5h 42% now, ~100% in 2 h · 7d 18% · 2 live");
    expect(JSON.stringify(views)).not.toMatch(/token|secret|credential/i);
    // The numbers the page draws its bars and pace from, and the words beside them.
    expect(views[0]).toMatchObject({ used5: 100, used7: null, pace7: null, words: "held until 13:00", pace: null });
    expect(views[1]).toMatchObject({ used5: 42, projected5: 100, used7: 18, pace7: null, words: "full", pace: null });
  });

  it("says each account in the words the Machine page, the terminal and the voice share: the verdict, the pace, each window, the table", () => {
    expect(verdictWords({ verdict: "ok", resetsAt: NOW + HOUR }, NOW)).toBe("ok");
    expect(verdictWords({ verdict: "held", resetsAt: NOW + 2 * HOUR }, NOW)).toBe("held until 14:00");
    expect(verdictWords({ verdict: "held", resetsAt: NOW + 20 * HOUR }, NOW)).toBe("held until tomorrow 08:00");
    expect(verdictWords({ verdict: "held", resetsAt: null }, NOW)).toBe("held");
    expect(resetWords(NOW + 3 * DAY, NOW)).toBe("Tue 12:00");
    expect([paceWords(12.4), paceWords(-8), paceWords(0.4), paceWords(null)]).toEqual(["+12% ahead of the week", "8% behind the week", "on pace", null]);
    expect(windowWords(62.4, NOW + HOUR, NOW)).toBe("62% used · resets 13:00");
    expect(windowWords(62, NOW - HOUR, NOW)).toBe("62% used");
    expect(windowWords(null, null, NOW)).toBe("no reading");
    expect(windowWords(50, null, NOW, false)).toBe("none");
    // A pool of three: one ahead of its week with two runs, one held, one Codex account fresh with half its week gone.
    const views = accountViews(
      [{ ...pool[0]!, pinned: true, weight: 2 }, pool[1]!, pool[2]!],
      usageOf({
        main: { ...win(0.38, 2 * HOUR), ...week(0.62) },
        spare: hit(NO_USAGE, NOW, NOW + 3 * HOUR),
        "codex-one": { ...win(0.12, 4 * HOUR), ...week(0.45) },
      }),
      (n) => (n === "main" ? 1 : 0),
      NOW,
      (n) => (n === "main" ? ["high"] : []),
    );
    const rows = views.map((v) => accountRow(v, NOW));
    // NOW is a Saturday noon: half a week on is Wednesday midnight.
    expect(rows[0]).toEqual({ name: "main", kind: "claude", weight: "×2", fiveHour: "38% used · resets 14:00", sevenDay: "62% used · resets Wed 00:00", pace: "+12% ahead of the week", live: "1 live", score: String(views[0]!.score), verdict: "ok · pinned" });
    expect(rows[1]).toEqual({ name: "spare", kind: "claude", weight: "×1", fiveHour: "at its limit · resets 15:00", sevenDay: "no reading", pace: "week unknown", live: "none live", score: String(views[1]!.score), verdict: "held until 15:00" });
    expect(rows[2]).toMatchObject({ name: "codex-one", kind: "codex", weight: "×1", fiveHour: "12% used · resets 16:00", sevenDay: "45% used · resets Wed 00:00", pace: "5% behind the week", live: "none live", verdict: "ok" });
    // The terminal's table: a header and the same cells, aligned.
    const table = accountTable(views, NOW).split("\n");
    expect(table[0]).toMatch(/^account\s+kind\s+weight\s+5h\s+7d\s+pace\s+live\s+score\s+verdict$/);
    expect(table[1]).toMatch(/^main\s+claude\s+×2\s+38% used · resets 14:00\s+62% used · resets Wed 00:00\s+\+12% ahead of the week\s+1 live\s+\d+(\.\d+)?\s+ok · pinned$/);
    expect(table[2]).toMatch(/^spare\s+claude\s+×1\s+at its limit · resets 15:00\s+no reading\s+week unknown\s+none live\s+\d+(\.\d+)?\s+held until 15:00$/);
    expect(table).toHaveLength(4);
    // Nothing read at all, as the terminal prints without the daemon: every window `no reading`.
    expect(accountRow(accountViews(pool.slice(0, 1), () => NO_USAGE, () => 0, NOW)[0]!, NOW)).toMatchObject({ fiveHour: "no reading", sevenDay: "no reading", pace: "week unknown", verdict: "ok" });
    expect(JSON.stringify(accountTable(views, NOW))).not.toMatch(/token|secret|credential/i);
  });

  it("suggests the login folders found on the machine, reading only whether a login file is there and who uses each already", () => {
    const home = "/home/sample";
    const tree: Record<string, string[]> = {
      [home]: [".claude", ".claude-work", ".claude-old", ".codex", ".codex-team", ".shogun", "code", ".claude-notes"],
      [`${home}/.shogun/accounts`]: ["spare", "c2"],
    };
    const files = new Set([
      `${home}/.claude/.credentials.json`,
      `${home}/.claude-work/.credentials.json`,
      `${home}/.claude-old/.claude.json`, // used once, logged out: offered, no login
      `${home}/.codex/auth.json`,
      `${home}/.codex-team/auth.json`,
      `${home}/.shogun/accounts/spare/.credentials.json`,
      `${home}/.shogun/accounts/c2/config.toml`,
    ]);
    const exists = (p: string) => files.has(p) || p in tree || [...files].some((f) => f.startsWith(`${p}/`));
    const out = loginFolders(home, [{ name: "work", configDir: `${home}/.claude-work` }], { list: (d) => tree[d] ?? [], exists });
    expect(out.map((f) => [f.dir, f.agent, f.login, f.inUse])).toEqual([
      ["~/.claude", "claude", true, null],
      ["~/.claude-old", "claude", false, null],
      ["~/.claude-work", "claude", true, "work"],
      ["~/.codex", "codex", true, null],
      ["~/.codex-team", "codex", true, null],
      ["~/.shogun/accounts/c2", "codex", false, null],
      ["~/.shogun/accounts/spare", "claude", true, null],
    ]);
    // `.claude-notes` holds neither a login nor Claude Code's config: not a login folder. Every path is absolute for the form.
    expect(out.map((f) => f.path)).toEqual(expect.arrayContaining([`${home}/.claude`, `${home}/.codex-team`]));
    expect(out.find((f) => f.dir === "~/.claude-notes")).toBeUndefined();
    expect(loginFolders(home, [], { list: () => [], exists: () => false })).toEqual([]);
  });

  it("says where a run is, and reads the move off a re-home event", () => {
    expect(onWords({ agent: "claude", account: "main", tier: "high" })).toBe("on main (claude) · high");
    expect(onWords({ agent: "codex", account: null, tier: null })).toBe("on codex");
    expect(onWords({ agent: "claude", account: "spare" })).toBe("on spare (claude)");
    // The reader reads what the run manager writes: the line and its parse round-trip, in a pool of one agent and in a mixed one.
    const line = rehomeLine({ fromAgent: "claude", from: "spare", limit: "Claude's usage limit, resumes ~15:00", toAgent: "claude", pick: "account main (ok, score 58: 5h 38% now, ~78% in 2 h, resets 15:00 · 7d 62%, 12 ahead of pace · 1 live) over codex-one (codex) ok 61" });
    expect(line).toBe("claude on spare hit its limit (Claude's usage limit, resumes ~15:00): goes on as claude on account main (ok, score 58: 5h 38% now, ~78% in 2 h, resets 15:00 · 7d 62%, 12 ahead of pace · 1 live) over codex-one (codex) ok 61");
    expect(rehomeMove(line)).toEqual({ fromAgent: "claude", from: "spare", toAgent: "claude", to: "main" });
    const mixed = rehomeLine({ fromAgent: "claude", from: "main", limit: "Claude's usage limit, resumes ~15:00", toAgent: "codex", pick: "account cx (codex) (ok, score 70: 5h 50%? now, ~70% in 2 h) over main (claude) held" });
    expect(rehomeMove(mixed)).toEqual({ fromAgent: "claude", from: "main", toAgent: "codex", to: "cx" });
    // A run on the owner's own login had no account to leave.
    expect(rehomeMove(rehomeLine({ fromAgent: "claude", from: null, limit: "Claude's usage limit", toAgent: "claude", pick: "account spare (ok, score 10: 5h 1% now)" }))).toEqual({ fromAgent: "claude", from: null, toAgent: "claude", to: "spare" });
    // The wording before the line was settled, and anything else, reads as no move.
    expect(rehomeMove("Claude's usage limit, resumes ~15:00 on account spare: the run goes on on account main (ok, score 58: 5h 38% now)")).toBeNull();
    expect(rehomeMove("the run goes on")).toBeNull();
  });

  it("is kept in the machine's config as names and folders: a name of letters, digits and dashes, each once, a weight, and the balance", () => {
    const parsed = HomeConfigSchema.parse({ accounts: [{ name: "main", agent: "claude", configDir: "/x/main", weight: 2 }, { name: "c1", agent: "codex", home: "/x/c1", pinned: true }] });
    expect(parsed.accounts).toHaveLength(2);
    expect(parsed.accounts[0]!.weight).toBe(2);
    expect(HomeConfigSchema.parse({}).accounts).toEqual([]);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "Main Account", agent: "claude" }] }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "a", agent: "claude" }, { name: "a", agent: "codex" }] }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "a", agent: "gemini" }] }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "a", agent: "claude", weight: 0 }] }).success).toBe(false);
    // The balance: the defaults with what the file sets.
    expect(balanceOf(HomeConfigSchema.parse({}))).toEqual(BALANCE);
    expect(balanceOf(HomeConfigSchema.parse({ balance: { full5: 70, burn: { high: 20 } } }))).toEqual({ ...BALANCE, full5: 70, burn: { ...BALANCE.burn, high: 20 } });
    expect(HomeConfigSchema.safeParse({ balance: { full5: 0 } }).success).toBe(false);
  });
});

describe("a mixed pool", () => {
  it("spans the kinds a run may take: the score picks across them, the line names each account's agent, and one kind alone sees only its own", () => {
    const state = stateOf({ main: win(0.7, 4 * HOUR), spare: win(0.8, 4 * HOUR), "codex-one": win(0.2, 4 * HOUR) });
    expect(accountsOf(pool, ["claude", "codex"]).map((a) => a.name)).toEqual(["main", "spare", "codex-one"]);
    expect(accountsOf(pool, "codex").map((a) => a.name)).toEqual(["codex-one"]);
    expect(accountsOf(pool, []).length).toBe(0);
    // Both Claude accounts project full; the Codex one has room, so a run that may take either goes there.
    const pick = pickAccount(pool, state, ["claude", "codex"], NOW);
    expect(pick).toMatchObject({ account: { name: "codex-one", agent: "codex" }, taken: false });
    expect(pick.ranked.map((s) => [s.name, s.agent, s.verdict])).toEqual([
      ["codex-one", "codex", "ok"],
      ["main", "claude", "full"],
      ["spare", "claude", "full"],
    ]);
    expect(pickLine(pick)).toBe("account codex-one (codex) (ok, score 50: 5h 20% now, ~40% in 2 h, resets 16:00) over main (claude) full 90, spare (claude) full 100");
    // Claude alone, the same accounts: nothing open, a run that must start is taken onto the least bad one, and the line names no agent.
    const claude = pickAccount(pool, state, "claude", NOW);
    expect(claude).toMatchObject({ account: { name: "main" }, taken: true });
    expect(pickLine(claude)).toMatch(/^account main \(full, taken: no account is open, score 90: /);
    expect(anyOpen(pool, state, "claude", NOW)).toBe(false);
    expect(anyOpen(pool, state, ["claude", "codex"], NOW)).toBe(true);
    expect(atCap(pool, state, ["claude", "codex"], NOW)).toBe(false);
    // Every account of the two kinds held: the earliest reset among them.
    const held = stateOf({ main: hit(NO_USAGE, NOW, NOW + 2 * HOUR), spare: hit(NO_USAGE, NOW, NOW + 3 * HOUR), "codex-one": hit(NO_USAGE, NOW, NOW + HOUR) });
    expect(pickAccount(pool, held, ["claude", "codex"], NOW).account).toBeNull();
    expect(nextReset(pool, held, ["claude", "codex"], NOW)).toBe(NOW + HOUR);
    expect(nextReset(pool, held, "claude", NOW)).toBe(NOW + 2 * HOUR);
  });
});

describe("the agents' own readings of their windows", () => {
  it("reads Claude Code's status-line JSON: percentages to shares, reset times in seconds, milliseconds or ISO, nothing without rate_limits", () => {
    const seconds = Math.floor((NOW + 3 * HOUR) / 1000);
    const r = readStatusLine({ hook_event_name: "Status", model: { id: "claude-opus-5-5", display_name: "Opus" }, rate_limits: { five_hour: { used_percentage: 42, resets_at: seconds }, seven_day: { used_percentage: 18.4, resets_at: new Date(NOW + 5 * 86_400_000).toISOString() } } });
    expect(r).toEqual({ fiveHour: { used: 0.42, resetsAt: seconds * 1000 }, sevenDay: { used: 0.184, resetsAt: NOW + 5 * 86_400_000 }, has5h: true });
    expect(readStatusLine({ rate_limits: { five_hour: { used_percentage: 100, resets_at: NOW + HOUR } } })).toEqual({ fiveHour: { used: 1, resetsAt: NOW + HOUR }, sevenDay: null, has5h: true });
    // The weekly window alone: no five-hour one on this plan.
    expect(readStatusLine({ rate_limits: { seven_day: { used_percentage: 7 } } })).toEqual({ fiveHour: null, sevenDay: { used: 0.07, resetsAt: null }, has5h: false });
    // Nothing to read.
    expect(readStatusLine({ model: { id: "x" } })).toBeNull();
    expect(readStatusLine({ rate_limits: null })).toBeNull();
    expect(readStatusLine({ rate_limits: {} })).toBeNull();
    expect(readStatusLine({ rate_limits: { five_hour: { used_percentage: "n/a" } } })).toBeNull();
    // A percentage as a string, and over 100, still a share.
    expect(readStatusLine({ rate_limits: { five_hour: { used_percentage: "130%" } } })).toEqual({ fiveHour: { used: 1, resetsAt: null }, sevenDay: null, has5h: true });
    expect(statusModel({ model: { display_name: "Opus", id: "claude-opus-5-5" } })).toBe("Opus");
    expect(statusModel({ model: { id: "claude-opus-5-5" } })).toBe("claude-opus-5-5");
    expect(statusModel({})).toBeNull();
    expect(parseResetsAt(1_760_000_000)).toBe(1_760_000_000_000);
    expect(parseResetsAt(1_760_000_000_000)).toBe(1_760_000_000_000);
    expect(parseResetsAt("1760000000")).toBe(1_760_000_000_000);
    expect(parseResetsAt("2026-10-10T12:00:00Z")).toBe(Date.UTC(2026, 9, 10, 12));
    expect(parseResetsAt("soon")).toBeNull();
    expect(parseResetsAt(0)).toBeNull();
    expect(parseResetsAt(null)).toBeNull();
  });

  it("reads Codex's rate limits: the primary and secondary windows told apart by their length, a weekly-only plan said so", () => {
    const seconds = Math.floor((NOW + 2 * HOUR) / 1000);
    const both = codexReport({ rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: seconds }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: seconds + 86_400 }, planType: "plus" } });
    expect(both).toEqual({ fiveHour: { used: 0.35, resetsAt: seconds * 1000 }, sevenDay: { used: 0.12, resetsAt: (seconds + 86_400) * 1000 }, has5h: true });
    // The windows the other way round: the length decides, not the slot.
    expect(codexReport({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: null }, secondary: { usedPercent: 35, windowDurationMins: 300, resetsAt: null } } })).toMatchObject({ fiveHour: { used: 0.35 }, sevenDay: { used: 0.12 }, has5h: true });
    // Only a weekly window: no five-hour one.
    expect(codexReport({ rateLimits: { primary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: null }, secondary: null } })).toEqual({ fiveHour: null, sevenDay: { used: 0.6, resetsAt: null }, has5h: false });
    // No lengths: the primary is the five-hour one.
    expect(codexReport({ rateLimits: { primary: { usedPercent: 10 }, secondary: { usedPercent: 20 } } })).toMatchObject({ fiveHour: { used: 0.1 }, sevenDay: { used: 0.2 } });
    expect(codexReport({ rateLimits: { primary: null, secondary: null } })).toBeNull();
    expect(codexReport(null)).toBeNull();
    expect(codexReport("x")).toBeNull();
  });
});

describe("the history of an account's windows", () => {
  it("keeps one sample a minute per account, reads them back oldest first, prunes the old ones and forgets a removed account's", () => {
    const db = new Db(":memory:");
    db.usageSample("main", NOW, 0.4, 0.1);
    db.usageSample("main", NOW + 10_000, 0.41, 0.1); // the same minute: replaces the first
    db.usageSample("main", NOW + 60_000, 0.42, null);
    db.usageSample("main", NOW - KEEP_USAGE_MS - 1, 0.1, 0.1);
    db.usageSample("spare", NOW, 0.9, 0.7);
    expect(sampleMinute(NOW + 10_000)).toBe(NOW);
    expect(db.usageSamples("main", 0)).toEqual([
      { account: "main", at: sampleMinute(NOW - KEEP_USAGE_MS - 1), fiveHour: 0.1, sevenDay: 0.1 },
      { account: "main", at: NOW, fiveHour: 0.41, sevenDay: 0.1 },
      { account: "main", at: NOW + 60_000, fiveHour: 0.42, sevenDay: null },
    ]);
    expect(db.usageSamples("main", NOW + 1).map((s) => s.at)).toEqual([NOW + 60_000]);
    expect(db.pruneUsageSamples(NOW - KEEP_USAGE_MS)).toBe(1);
    expect(db.usageSamples("main", 0)).toHaveLength(2);
    db.deleteUsageSamples("spare");
    expect(db.usageSamples("spare", 0)).toEqual([]);
    expect(db.usageSamples("main", 0)).toHaveLength(2);
    expect(KEEP_USAGE_MS).toBe(14 * 86_400_000);
  });
});
