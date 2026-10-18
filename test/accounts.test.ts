import { describe, expect, it } from "vitest";
import {
  type Account,
  type AccountState,
  type AccountUsage,
  accountViews,
  anyOpen,
  atCap,
  BALANCE,
  EXHAUSTED_FOR_MS,
  exhausted,
  headroomOf,
  hit,
  lifted,
  nextReset,
  NO_USAGE,
  observedBurn,
  pickAccount,
  pickLine,
  rankAccounts,
  readSamples,
  reported,
  SAMPLES_KEEP_MS,
  samplesKey,
  scoreAccount,
  usageKey,
  withSample,
} from "../src/core/accounts.ts";
import { balanceOf, HomeConfigSchema } from "../src/home.ts";

const NOW = new Date(2026, 9, 10, 12, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const pool: Account[] = [
  { name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main" },
  { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" },
  { name: "codex-one", agent: "codex", home: "/home/sample/.shogun/accounts/codex-one" },
];
const usageOf = (table: Record<string, Partial<AccountUsage>>) => (name: string): AccountUsage => ({ ...NO_USAGE, ...table[name] });
/** Each account's usage and live runs, as the score takes them. */
const stateOf = (table: Record<string, Partial<AccountUsage> & { live?: number }>) => (name: string): AccountState => {
  const { live = 0, ...usage } = table[name] ?? {};
  return { usage: { ...NO_USAGE, ...usage }, live };
};
/** A window read at `NOW`: its share used and when it resets. */
const win = (used: number, resetsIn: number): AccountUsage => ({ used, resetsAt: NOW + resetsIn, exhaustedAt: null, heardAt: NOW });
/** Half the week gone: an even account would be at 50%. */
const week = (used: number) => ({ sevenDay: { used, resetsAt: NOW + 3.5 * DAY } });

describe("the pool of accounts", () => {
  it("knows an account's headroom: all of it until heard, what its window leaves, none while exhausted", () => {
    expect(headroomOf(NO_USAGE, NOW)).toBe(1);
    expect(headroomOf({ ...NO_USAGE, used: 0.4, heardAt: NOW }, NOW)).toBeCloseTo(0.6);
    const out = hit(NO_USAGE, NOW, NOW + 2 * HOUR);
    expect(exhausted(out, NOW)).toBe(true);
    expect(headroomOf(out, NOW)).toBe(0);
    expect(exhausted(out, NOW + 2 * HOUR + 1)).toBe(false);
    // No reset time said: out for the usual window.
    const vague = hit(NO_USAGE, NOW, null);
    expect(exhausted(vague, NOW + EXHAUSTED_FOR_MS - 1)).toBe(true);
    expect(exhausted(vague, NOW + EXHAUSTED_FOR_MS)).toBe(false);
    expect(lifted(out, NOW + 3 * HOUR)).toEqual({ used: null, resetsAt: null, exhaustedAt: null, heardAt: NOW + 3 * HOUR });
    // The week the account spoke of stays once the five-hour limit lifted.
    expect(lifted({ ...out, ...week(0.3) }, NOW + 3 * HOUR).sevenDay).toEqual({ used: 0.3, resetsAt: NOW + 3.5 * DAY });
    expect(reported(NO_USAGE, NOW, 1.2, null)).toMatchObject({ used: 1, exhaustedAt: NOW });
    expect(usageKey("main")).toBe("account:main:usage");
    expect(samplesKey("main")).toBe("account:main:samples");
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
    // The reason never carries a secret, and the settings can move every line.
    expect(JSON.stringify(s)).not.toMatch(/token|secret|credential/i);
    expect(scoreAccount(pool[0]!, { usage: win(0.62, 4 * HOUR), live: 0 }, NOW, "xhigh").projected5).toBe(100);
    expect(scoreAccount(pool[0]!, { usage: win(0.62, 4 * HOUR), live: 0 }, NOW, "low", { ...BALANCE, horizonHours: 1 }).projected5).toBe(68);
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

  it("views each account with its headroom, reset, live runs, verdict and reason, and never a secret", () => {
    const views = accountViews(pool.slice(0, 2), usageOf({ main: hit(NO_USAGE, NOW, NOW + HOUR) }), (n) => (n === "spare" ? 2 : 0), NOW);
    expect(views.map((v) => [v.name, v.headroom, v.exhausted, v.resetsAt, v.runs, v.verdict])).toEqual([
      ["main", 0, true, NOW + HOUR, 0, "held"],
      ["spare", 1, false, null, 2, "ok"],
    ]);
    expect(views[0]!.reason).toBe("at its limit, resets 13:00");
    expect(JSON.stringify(views)).not.toMatch(/token|secret|credential/i);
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
