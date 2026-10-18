import { describe, expect, it } from "vitest";
import { type Account, type AccountUsage, accountViews, anyHeadroom, codexReport, EXHAUSTED_FOR_MS, exhausted, headroomOf, hit, KEEP_USAGE_MS, lifted, NO_USAGE, parseResetsAt, pickAccount, readStatusLine, readUsage, reported, sampleMinute, STALE_MS, statusModel, UNKNOWN_USED, usageChanged, usageKey, windowUsed } from "../src/core/accounts.ts";
import { Db } from "../src/core/db.ts";
import { HomeConfigSchema } from "../src/home.ts";

const NOW = new Date(2026, 9, 10, 12, 0).getTime();
const HOUR = 3_600_000;
const pool: Account[] = [
  { name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main" },
  { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" },
  { name: "codex-one", agent: "codex", home: "/home/sample/.shogun/accounts/codex-one" },
];
const usageOf = (table: Record<string, Partial<AccountUsage>>) => (name: string): AccountUsage => ({ ...NO_USAGE, ...table[name] });
/** A reading of both windows, as the status line gives it. */
const read = (five: number, seven: number, resetsAt: number | null = null) => ({ fiveHour: { used: five, resetsAt }, sevenDay: { used: seven, resetsAt: null }, has5h: true });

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
    expect(usageKey("main")).toBe("account:main:usage");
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

  it("picks the account with the most headroom for the agent, the pinned one first, and never one to avoid", () => {
    const even = usageOf({});
    expect(pickAccount(pool, even, "claude", NOW)?.name).toBe("main");
    expect(pickAccount(pool, usageOf({ main: reported(NO_USAGE, NOW, read(0.7, 0.1), "statusline") }), "claude", NOW)?.name).toBe("spare");
    // A measured account with more than half left beats one never measured.
    expect(pickAccount(pool, usageOf({ spare: reported(NO_USAGE, NOW, read(0.2, 0.1), "statusline") }), "claude", NOW)?.name).toBe("spare");
    expect(pickAccount(pool, even, "claude", NOW, ["main"])?.name).toBe("spare");
    expect(pickAccount(pool, even, "codex", NOW)?.name).toBe("codex-one");
    // No account of that kind, or none with headroom: null, and the run stays where it is.
    expect(pickAccount(pool, even, "other", NOW)).toBeNull();
    const dry = usageOf({ main: hit(NO_USAGE, NOW, NOW + HOUR), spare: hit(NO_USAGE, NOW, null) });
    expect(pickAccount(pool, dry, "claude", NOW)).toBeNull();
    expect(anyHeadroom(pool, dry, "claude", NOW)).toBe(false);
    expect(anyHeadroom(pool, dry, "claude", NOW + 2 * HOUR)).toBe(true); // main resets after an hour
    const pinned = pool.map((a) => (a.name === "spare" ? { ...a, pinned: true } : a));
    expect(pickAccount(pinned, even, "claude", NOW)?.name).toBe("spare");
    expect(pickAccount(pinned, usageOf({ spare: hit(NO_USAGE, NOW, NOW + HOUR) }), "claude", NOW)?.name).toBe("main");
  });

  it("views each account with its headroom, windows, reset and live runs, and never a secret", () => {
    const views = accountViews(pool.slice(0, 2), usageOf({ main: hit(NO_USAGE, NOW, NOW + HOUR), spare: reported(NO_USAGE, NOW, read(0.42, 0.18), "statusline") }), (n) => (n === "spare" ? 2 : 0), NOW);
    expect(views.map((v) => [v.name, Math.round(v.headroom * 100) / 100, v.exhausted, v.resetsAt, v.runs, v.source])).toEqual([
      ["main", 0, true, NOW + HOUR, 0, "limit"],
      ["spare", 0.58, false, null, 2, "statusline"],
    ]);
    expect(views[1]).toMatchObject({ fiveHour: { used: 0.42 }, sevenDay: { used: 0.18 }, has5h: true });
    expect(JSON.stringify(views)).not.toMatch(/token|secret|credential/i);
  });

  it("is kept in the machine's config as names and folders: a name of letters, digits and dashes, each once", () => {
    const parsed = HomeConfigSchema.parse({ accounts: [{ name: "main", agent: "claude", configDir: "/x/main" }, { name: "c1", agent: "codex", home: "/x/c1", pinned: true }] });
    expect(parsed.accounts).toHaveLength(2);
    expect(HomeConfigSchema.parse({}).accounts).toEqual([]);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "Main Account", agent: "claude" }] }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "a", agent: "claude" }, { name: "a", agent: "codex" }] }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ accounts: [{ name: "a", agent: "gemini" }] }).success).toBe(false);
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
