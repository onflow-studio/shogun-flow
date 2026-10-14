import { describe, expect, it } from "vitest";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import type { LineItem, MergeItem } from "../src/core/runs.ts";

const item = (over: Partial<MergeItem> = {}): MergeItem => ({
  issue: "12",
  title: "Fix the widget",
  url: "https://example.com/acme/widgets/issues/12",
  run: "r1",
  role: "builder",
  pr: 41,
  prUrl: "https://example.com/acme/widgets/pull/41",
  review: { verdict: "ok", reason: null },
  checks: "green",
  mergeable: true,
  held: false,
  reverts: null,
  auto: "auto-merge is off",
  refused: null,
  doing: null,
  queued: false,
  files: 3,
  at: 0,
  ...over,
});

interface Sent {
  method: string;
  path: string;
}

/** A board answering from memory, recording every request. */
function board(opts: { items?: MergeItem[]; line?: LineItem[]; post?: () => unknown; merged?: unknown[] } = {}) {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string): Promise<T> {
      sent.push({ method, path });
      if (method === "GET" && path.endsWith("/merge")) return { line: opts.line ?? [], pullRequests: opts.items ?? [] } as T;
      if (method === "GET" && path.endsWith("/done")) return { pullRequests: opts.merged ?? [] } as T;
      if (method === "POST") return (opts.post ?? (() => ({ ok: true, done: "merged" })))() as T;
      throw new Error(`unexpected ${method} ${path}`);
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method === "POST") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/)![1]!;

describe("Jarvis's merge tools", () => {
  it("are on the tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["merge_line", "merge_pr", "revert_pr"]));
  });

  it("reads the merge line of every project, without addresses", async () => {
    const b = board({ items: [item({ checks: "pending", held: true })], line: [{ place: 1, issue: "9", title: "Tidy the gadget", url: "", run: "r2", role: "reviewer", pr: 50, state: "next", text: "next" }] });
    const r = await runTool("merge_line", {}, b.ctx, new Confirmations());
    expect(r.text).toContain('pull request 41, issue 12, "Fix the widget": checks running, no conflicts, held by the hold label');
    expect(r.text).toContain("pull request 50, issue 9");
    expect(r.text).toContain("place 1 in the merge line, next");
    expect(r.text).not.toMatch(/https?:|#/);
    expect(b.sent.map((s) => s.path)).toEqual(["/api/p/acme%2Fwidgets/merge", "/api/p/acme%2Fgadgets/merge"]);
  });

  it("reads back a green pull request and merges it only after the yes, through the Merge page's endpoint", async () => {
    const b = board({ items: [item()] });
    const c = new Confirmations();
    const asked = await runTool("merge_pr", { project: "widgets", pr: "41" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe('Merge widgets pull request 41, "Fix the widget", green, no conflicts?');
    expect(b.posts()).toEqual([]);
    const done = await runTool("merge_pr", { project: "widgets", pr: "41", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/merge/41" }]);
    expect(done.text).toBe('Merged widgets pull request 41, "Fix the widget".');
  });

  it("offers to queue one still running checks, and says it was queued", async () => {
    const b = board({ items: [item({ checks: "pending" })], post: () => ({ ok: true, done: "queued" }) });
    const c = new Confirmations();
    const asked = await runTool("merge_pr", { project: "acme/widgets", pr: "#41" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe('widgets pull request 41, "Fix the widget": it is still running checks. Queue it to merge when green?');
    expect(b.posts()).toEqual([]);
    const done = await runTool("merge_pr", { project: "acme/widgets", pr: "#41", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.text).toBe('Queued widgets pull request 41, "Fix the widget": it merges once up to date and green; it is still running checks.');
  });

  it("says a conflict goes to a ci-fixer first", async () => {
    const b = board({ items: [item({ mergeable: false })] });
    const asked = await runTool("merge_pr", { project: "widgets", pr: "41" }, b.ctx, new Confirmations());
    expect(questionOf(asked.text)).toContain("it conflicts with the base, so a ci-fixer resolves it first");
    expect(questionOf(asked.text)).toMatch(/Queue it to merge when green\?$/);
    expect(b.posts()).toEqual([]);
  });

  it("refuses a red one before asking, and never posts", async () => {
    const b = board({ items: [item({ checks: "red", refused: "its checks are red" })] });
    const r = await runTool("merge_pr", { project: "widgets", pr: "41" }, b.ctx, new Confirmations());
    expect(r.acted).toBe(false);
    expect(r.text).toBe('It did not work: widgets pull request 41, "Fix the widget", cannot be merged: its checks are red.');
    expect(b.posts()).toEqual([]);
  });

  it("says when the pull request is not waiting, or the project is unknown", async () => {
    const b = board();
    expect((await runTool("merge_pr", { project: "widgets", pr: "99" }, b.ctx, new Confirmations())).text).toContain("widgets pull request 99 is not waiting for you to merge");
    expect((await runTool("merge_pr", { project: "sprockets", pr: "1" }, b.ctx, new Confirmations())).text).toContain('No project "sprockets"');
    expect((await runTool("merge_pr", { project: "widgets", pr: "abc" }, b.ctx, new Confirmations())).text).toContain("is not a pull request number");
  });

  it("passes the board's refusal on in plain words", async () => {
    const b = board({
      items: [item()],
      post: () => {
        throw new Error("pull request #41 was not merged: a run is working on it");
      },
    });
    const c = new Confirmations();
    const asked = await runTool("merge_pr", { project: "widgets", pr: "41" }, b.ctx, c);
    const r = await runTool("merge_pr", { project: "widgets", pr: "41", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(r.acted).toBe(false);
    expect(r.text).toBe("It did not work: pull request 41 was not merged: a run is working on it");
  });

  const merged = { project: "acme/widgets", issue: "12", title: "Fix the widget", url: "", pr: 41, merged_at: 0, run_id: "r1", touches: 1, auto: false, reverts: null, reverted_by: null };

  it("reads a revert's consequence back and reverts through the board's endpoint after the yes", async () => {
    const b = board({ merged: [merged], post: () => ({ ok: true, pr: 58 }) });
    const c = new Confirmations();
    const asked = await runTool("revert_pr", { project: "widgets", pr: "41" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe('Revert widgets pull request 41, "Fix the widget"? It opens a revert pull request that waits for you to merge it, and reopens issue 12. Nothing changes on the base until you merge the revert.');
    expect(b.posts()).toEqual([]);
    const done = await runTool("revert_pr", { project: "widgets", pr: "41", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/revert/41" }]);
    expect(done.text).toContain("Opened revert pull request 58 for widgets pull request 41");
  });

  it("refuses to revert what is already reverted, and drops the code host's address from a refusal", async () => {
    const already = board({ merged: [{ ...merged, reverted_by: 58 }] });
    expect((await runTool("revert_pr", { project: "widgets", pr: "41" }, already.ctx, new Confirmations())).text).toContain("already reverted in pull request 58");
    const b = board({
      merged: [merged],
      post: () => {
        throw new Error("pull request #41 was not reverted: it conflicts; revert it on the code host: https://example.com/acme/widgets/pull/41");
      },
    });
    const c = new Confirmations();
    const asked = await runTool("revert_pr", { project: "widgets", pr: "41" }, b.ctx, c);
    const r = await runTool("revert_pr", { project: "widgets", pr: "41", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(r.acted).toBe(false);
    expect(r.text).toBe("It did not work: pull request 41 was not reverted: it conflicts; revert it on the code host");
  });
});
