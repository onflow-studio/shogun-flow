import { describe, expect, it } from "vitest";
import { Confirmations, runTool, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { FIND_MAX, matches, tokens } from "../src/jarvis-tools/find.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const W = `/api/p/${encodeURIComponent("acme/widgets")}`;
const G = `/api/p/${encodeURIComponent("acme/gadgets")}`;

/** A board answering from fixtures by path (the query left out unless given whole); a missing one throws; calls kept. */
function fake(answers: Record<string, unknown>, projects = ["acme/widgets", "acme/gadgets"]): ToolCtx & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async call<T>(method: string, path: string): Promise<T> {
      asked.push(`${method} ${path}`);
      const hit = path in answers ? answers[path] : answers[path.split("?")[0]!];
      if (hit === undefined) throw new Error(`no fixture for ${path}`);
      return hit as T;
    },
    projects: () => projects,
    now: () => NOW,
  };
}

const run = (over: Record<string, unknown>) => ({ id: "r1", project: "acme/widgets", issue: "42", title: "Fix the login bug", role: "builder", status: "done", started_at: NOW - 90 * MIN, ended_at: NOW - 60 * MIN, ...over });

const board = {
  "/api/inbox": {
    cards: [
      { id: 7, project: "acme/widgets", kind: "ask", question: "Which login provider should the fix keep?", issue: null, run: run({ status: "waiting", ended_at: null }) },
      { id: 8, project: "acme/widgets", kind: "permission", question: "Allow: Bash: curl login.example.com -H token", issue: null, run: run({}) },
      { id: 9, project: "acme/gadgets", kind: "ask", question: "Rename the gadget?", issue: null, run: null },
    ],
    snoozed: [{ id: 11, project: "acme/gadgets", kind: "stuck", question: "#77 waits for the login rewrite", issue: "77", run: null }],
  },
  [`${W}/merge`]: { pullRequests: [{ pr: 41, issue: "42", title: "Fix the login bug", url: "https://example.com/pull/41" }] },
  [`${W}/done`]: { pullRequests: [{ pr: 30, issue: "12", title: "Login page copy" }, { pr: 31, issue: "13", title: "Logout button" }] },
  [`${G}/merge`]: { pullRequests: [] },
  [`${G}/done`]: { pullRequests: [] },
  [`${W}/history`]: { runs: [run({}), run({ id: "r0", role: "reviewer" })], live: [] },
  [`${G}/history`]: { runs: [], live: [] },
  "/api/activity": { events: [{ id: 5, project: "acme/widgets", ts: NOW - 2 * MIN, type: "run.end", summary: "builder: handed over the login fix", issue: "42", title: "Fix the login bug" }] },
};

describe("find", () => {
  it("splits the words and matches every one", () => {
    expect(tokens("the Login bug on #42")).toEqual(["login", "bug", "42"]);
    expect(matches("Fix the login bug", ["login", "bug"])).toBe(true);
    expect(matches("Fix the login page", ["login", "bug"])).toBe(false);
  });

  it("finds cards, snoozed ones too, pull requests, runs and events by words, each with what to call next", async () => {
    const ctx = fake(board);
    const said = (await runTool("find", { words: "login" }, ctx, new Confirmations())).text;
    expect(said).toContain("Card 7, widgets, issue 42: Which login provider should the fix keep? Read it with read_card.");
    expect(said).toContain("Card 11, snoozed, gadgets, issue 77");
    // A permission card's command is never searched nor said.
    expect(said).not.toContain("Card 8");
    expect(said).not.toContain("curl");
    expect(said).toContain("Pull request 41 on widgets, waiting to merge: Fix the login bug. Read it with read_pr.");
    expect(said).toContain("Pull request 30 on widgets, merged: Login page copy.");
    expect(said).not.toContain("Logout");
    expect(said).toContain("issue 42 on widgets: Fix the login bug; reviewer ended 1 hour ago. Its story with issue_story.");
    expect(said).toContain("On widgets, 2 minutes ago: builder: handed over the login fix (issue 42).");
    expect(said).not.toMatch(/https?:/);
    // The searches ask for the word; the open issues are not read when something matched.
    expect(ctx.asked).toContain(`GET ${W}/history?q=login&limit=20`);
    expect(ctx.asked).toContain("GET /api/activity?q=login");
    expect(ctx.asked.some((a) => a.includes("/issues/audit"))).toBe(false);
  });

  it("keeps to one project and the kinds asked, and reads open issues when asked", async () => {
    const ctx = fake({ ...board, [`${W}/activity`]: { events: [] }, [`${W}/issues/audit`]: { issues: [{ id: "50", title: "Login with passkeys", state: "open" }, { id: "51", title: "Dark mode", state: "ready" }] } });
    const said = (await runTool("find", { words: "login", project: "widgets", kinds: "issues" }, ctx, new Confirmations())).text;
    expect(said).toBe("Open issues:\nissue 50 on widgets, open: Login with passkeys. Read it with read_issue.");
    expect(ctx.asked).toEqual([`GET ${W}/issues/audit`]);
  });

  it("falls back to the open issues when nothing else matched, and says when the board did not answer", async () => {
    const ctx = fake({ ...board, [`${W}/issues/audit`]: { issues: [{ id: "60", title: "Passkey support", state: "open" }] }, [`${G}/issues/audit`]: { issues: [] } });
    const said = (await runTool("find", { words: "passkey" }, ctx, new Confirmations())).text;
    expect(said).toContain("issue 60 on widgets, open: Passkey support.");
    const broken = fake({});
    expect((await runTool("find", { words: "passkey" }, broken, new Confirmations())).text).toMatch(/^Nothing matches "passkey"\. The board did not answer for cards, events/);
  });

  it("caps hits per kind and the whole answer", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: 100 + i, project: "acme/widgets", kind: "ask", question: `Login question ${i} ${"x".repeat(300)}`, issue: null, run: null }));
    const ctx = fake({ ...board, "/api/inbox": { cards: many, snoozed: [] } });
    const said = (await runTool("find", { words: "login", kinds: "cards" }, ctx, new Confirmations())).text;
    expect(said.match(/Card \d+/g)).toHaveLength(3);
    expect(said).toContain("and 5 more.");
    expect(said.length).toBeLessThanOrEqual(FIND_MAX + 30);
  });

  it("asks for words and a known project", async () => {
    expect((await runTool("find", { words: "the a" }, fake({}), new Confirmations())).text).toBe("Say what to look for, in a few words.");
    expect((await runTool("find", { words: "login", project: "nope" }, fake({}), new Confirmations())).text).toMatch(/No project "nope"/);
  });
});
