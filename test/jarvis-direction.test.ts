import { describe, expect, it } from "vitest";
import type { IssueAudit } from "../src/audit.ts";
import { answerSuggestion, projectDirection, rankArg, rankNext, setGoal } from "../src/jarvis-tools/direction.ts";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import type { WhatsNextView } from "../src/whatsnext.ts";

const P = "/api/p/acme%2Fwidgets";

const view = (over: Partial<WhatsNextView> = {}): WhatsNextView => ({
  goal: "Make checkout fast on phones.\nNothing else this month.",
  role: { exists: true, on: true },
  suggestions: [
    { card: 31, issue: "10", title: "Cache the cart", url: null, move: "build", line: "build it now", what: "queue #10 to build", why: "it is written up and blocks the checkout work.", body: null, ts: 0, autoAt: null, refused: null },
    { card: 32, issue: "12", title: "Lazy images", url: null, move: "next", line: "line it up next, at 1", what: "move #12 to next, at 1", why: "phones load too much", body: null, ts: 0, autoAt: 1, refused: null },
  ],
  now: [
    { issue: "20", title: "Cache the cart", url: "", run: "r20", role: "builder", stage: "building", word: "building", place: null, since: 1_000 - 25 * 60_000, held: null },
    { issue: "21", title: "Export orders", url: "", run: "r21", role: "reviewer", stage: "line", word: "in the merge line at place 1", place: 1, since: 1_000 - 2 * 3_600_000, held: null },
  ],
  linedUp: {
    build: [{ id: "3", title: "Faster totals", url: "", waits: "waits for #20" }],
    plan: [{ id: "5", title: "Rework payments", url: "", waits: null }],
    next: [
      { id: "12", title: "Lazy images", url: "", waits: null },
      { id: "9", title: "Smaller fonts", url: "", waits: null },
    ],
  },
  error: null,
  chat: { status: "none", messages: [], attach: null, quietSince: null } as unknown as WhatsNextView["chat"],
  ...over,
});

const audit = (): IssueAudit => ({
  counts: { open: 6, ready: 1, plan: 1, working: 0, review: 0, skipped: 0, waiting: 0 },
  pull: { on: true, target: 4, next: ["12", "9", "4"], line: "the next pass pulls #12 to plan: the queue holds 2 of 4" },
  findings: [
    { kind: "no-done-when", detail: "", issues: ["4", "7"] },
    { kind: "large", detail: "", issues: ["8"] },
  ],
  issues: [],
  skipLabels: [],
  canPlan: true,
  newIssue: { url: "https://example.com/new", where: "github" },
});

/** A board answering from memory, recording every request. */
function fake(v: WhatsNextView = view(), a: IssueAudit = audit()) {
  const sent: Array<{ method: string; path: string; body?: unknown }> = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, ...(body === undefined ? {} : { body }) });
      if (method === "GET" && path === `${P}/whats-next`) return v as T;
      if (method === "GET" && path === `${P}/issues/audit`) return a as T;
      return {} as T;
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method === "POST") };
}

const tokenOf = (text: string) => text.match(/confirm "([0-9a-f]+)"/)![1]!;

describe("Jarvis's direction tools", () => {
  it("are on Jarvis's tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["project_direction", "set_goal", "answer_suggestion", "rank_next"]));
  });

  it("says where a project is going, spoken: goal, lined up, pull, suggestions, findings", async () => {
    const { ctx, posts } = fake();
    const out = await projectDirection.run({ project: "widgets" }, ctx);
    expect(out).toContain("The goal of widgets: Make checkout fast on phones. Nothing else this month.");
    expect(out).toContain('Being worked on now: issue 20 "Cache the cart", building for 25 minutes, issue 21 "Export orders", in the merge line at place 1 for 2 hours.');
    expect(out).toContain('Queued to build, in the order they start: issue 3 "Faster totals", waits for issue 20.');
    expect(out).toContain('Queued to plan: issue 5 "Rework payments".');
    expect(out).toContain('On the next list, in rank order: 1, issue 12 "Lazy images", 2, issue 9 "Smaller fonts".');
    expect(out).toContain("Pull is on, keeping 4 issues queued: the next pass pulls issue 12 to plan");
    expect(out).toContain('queue issue 10 to build "Cache the cart", because it is written up and blocks the checkout work');
    expect(out).toContain("In the backlog: 2 issues say nothing about when it is done; 1 issue looks larger than one pull request.");
    expect(out).not.toMatch(/#|https?:/);
    expect(posts()).toEqual([]);
  });

  it("says when there is no goal, no suggestion, and nothing in the way", async () => {
    const a = { ...audit(), pull: { ...audit().pull!, on: false }, findings: [{ kind: "nothing-ready" as const, detail: "", issues: [] }] };
    const { ctx } = fake(view({ goal: "", suggestions: [], role: { exists: true, on: false } }), a);
    const out = await projectDirection.run({ project: "acme/widgets" }, ctx);
    expect(out).toContain("widgets has no goal yet.");
    expect(out).toContain("No open suggestions from the product manager, which is off.");
    expect(out).toContain("Pull is off");
    expect(out).toContain("In the backlog: nothing is queued.");
  });

  it("names an unknown project instead of guessing", async () => {
    const { ctx, sent } = fake();
    expect(await projectDirection.run({ project: "nope" }, ctx)).toMatch(/No project "nope"/);
    expect(sent).toEqual([]);
  });

  it("sets the goal only after the yes, with the goal read back", async () => {
    const { ctx, posts } = fake();
    const c = new Confirmations();
    const asked = await runTool("set_goal", { project: "widgets", goal: "make checkout fast on phones" }, ctx, c, [setGoal]);
    expect(asked.text).toContain('"Set the goal of widgets to: Make checkout fast on phones. Right?"');
    expect(posts()).toEqual([]);
    const done = await runTool("set_goal", { project: "widgets", goal: "make checkout fast on phones", confirm: tokenOf(asked.text) }, ctx, c, [setGoal]);
    expect(done.acted).toBe(true);
    expect(posts()).toEqual([{ method: "POST", path: `${P}/goal`, body: { goal: "make checkout fast on phones" } }]);
  });

  it("accepts a suggestion by its issue after the yes, the move in words", async () => {
    const { ctx, posts } = fake();
    const c = new Confirmations();
    const args = { project: "widgets", suggestion: "#10", accept: true };
    const asked = await runTool("answer_suggestion", args, ctx, c, [answerSuggestion]);
    expect(asked.text).toContain("\"Accept the product manager's suggestion in widgets: queue issue 10 to build?\"");
    expect(posts()).toEqual([]);
    const done = await runTool("answer_suggestion", { ...args, confirm: tokenOf(asked.text) }, ctx, c, [answerSuggestion]);
    expect(done.acted).toBe(true);
    expect(posts()).toEqual([{ method: "POST", path: `${P}/suggestions/31/accept` }]);
  });

  it("rejects a suggestion through the reject endpoint, and refuses one that is not open", async () => {
    const { ctx, posts } = fake();
    const c = new Confirmations();
    const asked = await runTool("answer_suggestion", { project: "widgets", suggestion: "12", accept: false }, ctx, c, [answerSuggestion]);
    expect(asked.text).toContain("Reject the product manager's suggestion to move issue 12 to next, at 1, in widgets?");
    await runTool("answer_suggestion", { project: "widgets", suggestion: "12", accept: false, confirm: tokenOf(asked.text) }, ctx, c, [answerSuggestion]);
    expect(posts()).toEqual([{ method: "POST", path: `${P}/suggestions/32/reject` }]);
    const none = await runTool("answer_suggestion", { project: "widgets", suggestion: "99", accept: true }, ctx, c, [answerSuggestion]);
    expect(none.text).toMatch(/no open suggestion on issue 99 in widgets; there are on issue 10, issue 12/);
  });

  it("ranks the next list after the yes, only with issues on it", async () => {
    const { ctx, posts } = fake();
    const c = new Confirmations();
    const asked = await runTool("rank_next", { project: "widgets", issues: "9, #12" }, ctx, c, [rankNext]);
    expect(asked.text).toContain('"Rank the next list of widgets: issue 9, then issue 12, and the rest after?"');
    expect(posts()).toEqual([]);
    await runTool("rank_next", { project: "widgets", issues: "9, #12", confirm: tokenOf(asked.text) }, ctx, c, [rankNext]);
    expect(posts()).toEqual([{ method: "POST", path: `${P}/next/rank`, body: { order: ["9", "12"] } }]);
    const off = await runTool("rank_next", { project: "widgets", issues: "9, 77" }, ctx, c, [rankNext]);
    expect(off.text).toMatch(/issue 77 is not on the next list of widgets/);
  });

  it("reads the voice's list of issues", () => {
    expect(rankArg({ issues: "issue 12, 9 and #4, 12" })).toEqual(["12", "9", "4"]);
    expect(rankArg({ issues: "ENG-3; ENG-1" })).toEqual(["ENG-3", "ENG-1"]);
    expect(() => rankArg({ issues: "the big one" })).toThrow(/not an issue id/);
  });
});
