import { describe, expect, it } from "vitest";
import { type Account, type AccountUsage, accountViews, anyHeadroom, EXHAUSTED_FOR_MS, exhausted, headroomOf, hit, lifted, NO_USAGE, pickAccount, reported, usageKey } from "../src/core/accounts.ts";
import { HomeConfigSchema } from "../src/home.ts";

const NOW = new Date(2026, 9, 10, 12, 0).getTime();
const HOUR = 3_600_000;
const pool: Account[] = [
  { name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main" },
  { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" },
  { name: "codex-one", agent: "codex", home: "/home/sample/.shogun/accounts/codex-one" },
];
const usageOf = (table: Record<string, Partial<AccountUsage>>) => (name: string): AccountUsage => ({ ...NO_USAGE, ...table[name] });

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
    expect(reported(NO_USAGE, NOW, 1.2, null)).toMatchObject({ used: 1, exhaustedAt: NOW });
    expect(usageKey("main")).toBe("account:main:usage");
  });

  it("picks the account with the most headroom for the agent, the pinned one first, and never one to avoid", () => {
    const even = usageOf({});
    expect(pickAccount(pool, even, "claude", NOW)?.name).toBe("main");
    expect(pickAccount(pool, usageOf({ main: { used: 0.7, heardAt: NOW } }), "claude", NOW)?.name).toBe("spare");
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

  it("views each account with its headroom, reset and live runs, and never a secret", () => {
    const views = accountViews(pool.slice(0, 2), usageOf({ main: hit(NO_USAGE, NOW, NOW + HOUR) }), (n) => (n === "spare" ? 2 : 0), NOW);
    expect(views.map((v) => [v.name, v.headroom, v.exhausted, v.resetsAt, v.runs])).toEqual([
      ["main", 0, true, NOW + HOUR, 0],
      ["spare", 1, false, null, 2],
    ]);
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
