import { describe, expect, it } from "vitest";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import type { AccountView } from "../src/core/accounts.ts";
import { Db } from "../src/core/db.ts";
import type { Slice } from "../src/core/metrics.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { FinishedRun, Run, Sessions, Tracker } from "../src/core/types.ts";
import { TOOLS, runTool, Confirmations, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { earWords, issueTokens, listAccounts, roundSaid, shipped, spend, statusTrends, type DoneView, type RunTokens } from "../src/jarvis-tools/numbers.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const NOW = new Date(2026, 9, 15, 18, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const W = `/api/p/${encodeURIComponent("acme/widgets")}`;
const G = `/api/p/${encodeURIComponent("acme/gadgets")}`;

function run(id: string, over: Partial<Run> = {}): Run {
  return {
    id, project: "acme/widgets", issue: "42", title: "Fix the widget", url: "https://example.com/acme/widgets/issues/42", role: "builder", role_version: "v1", agent: "claude", status: "done", stage: null, pr: null,
    branch: "shogun/42", workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - 3 * HOUR, ended_at: NOW - 2 * HOUR,
    last_event_at: NOW, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  };
}

function fake(answers: Record<string, unknown>, projects = ["acme/widgets", "acme/gadgets"]): ToolCtx & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async call<T>(method: string, path: string): Promise<T> {
      asked.push(`${method} ${path}`);
      if (!(path in answers)) throw new Error(`no fixture for ${path}`);
      return answers[path] as T;
    },
    projects: () => projects,
    now: () => NOW,
  };
}

const usage = (input: number, output: number, cacheRead: number, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite });

function done(over: Partial<DoneView> = {}): DoneView {
  return {
    merged: { day: 2, week: 5 },
    auto: { day: 1, week: 3 },
    touches: [{ days: 7, merged: 5, touches: 2 }, { days: 30, merged: 9, touches: 4 }],
    tokens: [{ days: 7, merged: 5, ...usage(400_000, 100_000, 3_500_000) }, { days: 30, merged: 9, ...usage(900_000, 200_000, 8_000_000) }],
    since: NOW - 40 * 24 * HOUR,
    now: NOW,
    pullRequests: [
      { project: "acme/widgets", issue: "42", title: "Fix the widget", url: "", pr: 41, merged_at: NOW - 2 * HOUR, run_id: "r1", touches: 1, auto: true, reverts: null, reverted_by: null, ...usage(1, 1, 1), deploy: { state: "live", words: "live 12 min after merge", liveAt: NOW - HOUR, url: null } },
      { project: "acme/widgets", issue: "40", title: "Add the gear", url: "", pr: 39, merged_at: NOW - 5 * HOUR, run_id: "r0", touches: 0, auto: false, reverts: null, reverted_by: null, ...usage(1, 1, 1) },
      { project: "acme/widgets", issue: "30", title: "Old one", url: "", pr: 29, merged_at: NOW - 10 * 24 * HOUR, run_id: "rx", touches: 0, auto: false, reverts: null, reverted_by: null, ...usage(1, 1, 1) },
    ],
    liveMedian: 14 * MIN,
    ...over,
  } as DoneView;
}

describe("Jarvis's numbers", () => {
  it("registers five read-only tools", () => {
    for (const name of ["spend", "shipped", "issue_tokens", "list_accounts", "status_trends"]) {
      const t = TOOLS.find((x) => x.name === name);
      expect(t, name).toBeTruthy();
      expect(t!.acts).toBeFalsy();
    }
  });

  it("rounds for the ear", () => {
    expect([roundSaid(950), roundSaid(12_340), roundSaid(4_210_000), roundSaid(1_330_000_000), roundSaid(2_500)]).toEqual(["950", "about 12 thousand", "about 4.2 million", "about 1.3 billion", "about 2.5 thousand"]);
    expect(earWords("live 12 min after merge")).toBe("live 12 minutes after merge");
    expect(earWords("live 2 h 5 min after merge")).toBe("live 2 hours 5 minutes after merge");
  });

  it("says today's tokens: the total, the top project and the split, never money", async () => {
    const ctx = fake({ "/api/overview": { tokensToday: usage(1_000_000, 200_000, 3_000_000), projects: [{ project: "acme/widgets", tokensToday: usage(800_000, 150_000, 2_500_000) }, { project: "acme/gadgets", tokensToday: usage(200_000, 50_000, 500_000) }] } });
    const said = await spend.run({}, ctx);
    expect(said).toContain("About 4.2 million tokens today.");
    expect(said).toContain("Most on widgets, about 3.5 million tokens, about 82 percent.");
    expect(said).toContain("About 71 percent of it cache, 24 percent input and 5 percent output.");
    expect(said).not.toMatch(/\$|dollar|cost/i);
    expect(await spend.run({ project: "gadgets" }, ctx)).toContain("Gadgets: about 750 thousand tokens today.");
  });

  it("says a week's or a month's tokens from Done, over the merged work", async () => {
    const ctx = fake({ [`${W}/done`]: done(), [`${G}/done`]: done({ tokens: [{ days: 7, merged: 1, ...usage(100_000, 0, 0) }, { days: 30, merged: 1, ...usage(100_000, 0, 0) }] }) });
    const week = await spend.run({ window: "week" }, ctx);
    expect(week).toContain("About 4.1 million tokens over the 6 pull requests merged in the last week.");
    expect(week).toContain("Most on widgets");
    expect(await spend.run({ project: "widgets", window: "month" }, ctx)).toContain("Widgets: about 9.1 million tokens over the 9 pull requests merged in the last month.");
    expect(await spend.run({ project: "nothing" }, ctx)).toContain('No project "nothing"');
  });

  it("says what shipped: counts, auto-merge, the latest with their deploy, the median to live", async () => {
    const ctx = fake({ [`${W}/done`]: done(), [`${G}/done`]: done({ merged: { day: 0, week: 0 }, auto: { day: 0, week: 0 }, pullRequests: [], liveMedian: null }) });
    const said = await shipped.run({ project: "widgets" }, ctx);
    expect(said).toBe("widgets: 5 pull requests merged this week, 3 by auto-merge. Latest: issue 42, Fix the widget, pull request 41, live 12 minutes after merge; issue 40, Add the gear, pull request 39. Merge to live takes 14 minutes at the median.");
    const all = await shipped.run({ window: "today" }, ctx);
    expect(all).toContain("2 pull requests merged in the last day over every project.");
    expect(all).toContain("gadgets: nothing merged in the last day.");
  });

  it("says an issue's tokens by run and the owner's touches", async () => {
    const runs: RunTokens[] = [
      { ...run("r1", { tokens_in: 300_000, tokens_out: 40_000, tokens_cache_read: 2_000_000, model: "opus" }), ending: "handed over" },
      { ...run("r2", { role: "reviewer", tokens_in: 50_000, tokens_out: 5_000, tokens_cache_read: 100_000, model: "sonnet", ended_at: null }), ending: null },
    ];
    const history: FinishedRun[] = [{ ...run("r1"), touches: 2 }, { ...run("o1", { issue: "7" }), touches: 5 }];
    const ctx = fake({ [`${W}/issues/42/runs`]: { runs }, [`${W}/history?q=${encodeURIComponent("#42")}`]: { runs: history, live: [], more: false, next: null } });
    const said = await issueTokens.run({ project: "widgets", issue: "#42" }, ctx);
    expect(said).toContain("Issue 42, Fix the widget, used about 2.5 million tokens over 2 runs.");
    expect(said).toContain("The builder on opus, about 2.3 million tokens; the reviewer on sonnet, about 155 thousand tokens, still running.");
    expect(said).toContain("You stepped in 2 times.");
    expect(await issueTokens.run({ project: "widgets", issue: "43" }, fake({ [`${W}/issues/43/runs`]: { runs: [] }, [`${W}/history?q=%2343`]: { runs: [] } }))).toBe("No run on issue 43 yet, so no tokens.");
  });

  it("says the accounts' verdicts in words, their windows, pace and runs, and the usage limit", async () => {
    const accounts: AccountView[] = [
      { name: "personal", agent: "claude", headroom: 0.62, exhausted: false, resetsAt: NOW + HOUR, heardAt: NOW, fiveHour: { used: 0.38, resetsAt: NOW + HOUR }, sevenDay: { used: 0.2, resetsAt: null }, has5h: true, source: "statusline", runs: 2, tiers: ["high", "medium"], verdict: "ok", reason: "5h 38% now, ~98% in 2 h · 2 live", score: 118, used5: 38, projected5: 98, used7: 20, pace7: 12.4, words: "ok", pace: "+12% ahead of the week" },
      { name: "work1", agent: "claude", headroom: 0, exhausted: true, resetsAt: NOW + 2 * HOUR, heardAt: NOW, fiveHour: { used: 1, resetsAt: NOW + 2 * HOUR }, sevenDay: { used: null, resetsAt: null }, has5h: true, source: "limit", runs: 0, tiers: [], pinned: true, verdict: "held", reason: "at its limit, resets 14:00", score: 100, used5: 100, projected5: 100, used7: null, pace7: null, words: "held until 20:00", pace: null },
      { name: "codex-one", agent: "codex", headroom: 0.5, exhausted: false, resetsAt: null, heardAt: null, fiveHour: { used: null, resetsAt: null }, sevenDay: { used: null, resetsAt: null }, has5h: true, source: null, runs: 0, tiers: [], verdict: "pacing", reason: "5h 50%? now", score: 70, used5: null, projected5: 70, used7: null, pace7: null, words: "pacing", pace: null },
    ];
    const ctx = fake({ "/api/accounts": { accounts }, "/api/overview": { limit: "Claude's usage limit, resumes ~20:00" } });
    const said = await listAccounts.run({}, ctx);
    expect(said).toContain("Claude's usage limit, resumes about 20:00.");
    expect(said).toContain("3 accounts.");
    expect(said).toContain("personal, claude: ok; five hours 38 percent used, resets today at 19:00; week 20 percent used; 12 points ahead of the week; 2 runs on it now.");
    expect(said).toContain("work1, claude, pinned: held, back today at 20:00.");
    expect(said).toContain("codex-one, codex: pacing; no reading yet.");
    expect(await listAccounts.run({}, fake({ "/api/accounts": { accounts: [] }, "/api/overview": { limit: null } }))).toBe("No pool of accounts: each agent runs on your own login.");
  });

  it("says the trends over a day", async () => {
    const slice = (i: number, over: Partial<Slice>): Slice => ({ from: NOW - (12 - i) * 2 * HOUR, to: NOW - (11 - i) * 2 * HOUR, agents: null, merges: 0, opened: 0, answered: 0, load: null, memory: null, ...over });
    const slices = Array.from({ length: 12 }, (_, i) => slice(i, {}));
    slices[3] = slice(3, { agents: 2, merges: 1, opened: 2, answered: 1, load: 0.5, memory: 0.4 });
    slices[8] = slice(8, { agents: 4, merges: 3, opened: 1, answered: 2, load: 1.5, memory: 0.3 });
    const ctx = fake({ "/api/metrics?hours=24": { hours: 24, since: 0, until: NOW, samples: [], slices } });
    const said = await statusTrends.run({}, ctx);
    expect(said).toContain("Over the last day: 4 merges, 3 cards opened and 3 answered.");
    expect(said).toContain("At most 4 agents at once; the machine's load averaged 1.0 per core, with at least 30 percent memory free.");
    expect(said).toContain("with 3.");
    expect((await runTool("status_trends", { hours: 168 }, fake({ "/api/metrics?hours=168": { hours: 168, slices: [] } }), new Confirmations())).text).toContain("No samples");
  });
});

describe("the runs endpoint carries each run's tokens", () => {
  it("gives tokens and model per run", async () => {
    const db = new Db(":memory:");
    const served: Served = {
      project: "acme/widgets",
      repo: "/src/acme/widgets",
      baseBranch: "main",
      config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
      tracker: {} as Tracker,
      codeHost: {} as Served["codeHost"],
      runs: { parks: () => [] } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
      plan: null,
    };
    db.insertRun(run("r1", { tokens_in: 1200, tokens_out: 300, tokens_cache_read: 9000, tokens_cache_write: 50, model: "opus" }));
    const app = makeApi({
      token: "test-token",
      db,
      sessions: { capture: async () => "", attachCommand: (s: string) => `attach ${s}` } as unknown as Sessions,
      projects: () => [served],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
      saveHome: () => {},
      reserve: async () => {},
      secrets: new SecretStore("/nonexistent/secrets.json", {}),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    const res = await app.request(`${W}/issues/42/runs`, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
    const body = (await res.json()) as { runs: RunTokens[] };
    expect(body.runs[0]).toMatchObject({ id: "r1", tokens_in: 1200, tokens_out: 300, tokens_cache_read: 9000, tokens_cache_write: 50, model: "opus" });
  });
});
