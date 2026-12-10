import { describe, expect, it } from "vitest";
import type { PrCommit, PrState } from "../src/core/types.ts";
import { checkoutText, commitsSince, headMoved, sinceReviewText, workText } from "../src/core/work-facts.ts";

const T = Date.parse("2026-12-10T09:00:00Z");
const MIN = 60_000;
const commits: PrCommit[] = [
  { sha: "aaaaaaaaa1", at: T, subject: "Add the health endpoint" },
  { sha: "bbbbbbbbb2", at: T + 30 * MIN, subject: "Answer the review: test the endpoint" },
  { sha: "ccccccccc3", at: T + 47 * MIN, subject: "Fix the status code" },
];
const pr = (more: Partial<PrState> = {}): PrState => ({ number: 999, url: "https://github.com/acme/widgets/pull/999", state: "open", checks: "red", branch: "shogun/991-health", head: "ccccccccc3", headAt: T + 47 * MIN, mergeable: true, held: false, files: [], failed: ["lint", "test (node 22)"], commits, ...more });
const reviewer = (head: string | null, startedAt = T + 10 * MIN) => ({ role: "reviewer", head, startedAt });

describe("the commits since a review", () => {
  it("are those after the commit it read", () => {
    expect(commitsSince(commits, reviewer("aaaaaaaaa1"))!.map((c) => c.sha)).toEqual(["bbbbbbbbb2", "ccccccccc3"]);
    expect(commitsSince(commits, reviewer("ccccccccc3"))).toEqual([]);
  });

  it("are those made after it started when the commit it read is not kept or no longer listed", () => {
    expect(commitsSince(commits, reviewer(null, T + 40 * MIN))!.map((c) => c.sha)).toEqual(["ccccccccc3"]);
    expect(commitsSince(commits, reviewer("0000000000", T + 10 * MIN))!.map((c) => c.sha)).toEqual(["bbbbbbbbb2", "ccccccccc3"]);
  });

  it("cannot be told when the code host lists none", () => {
    expect(commitsSince(undefined, reviewer("aaaaaaaaa1"))).toBeNull();
    expect(sinceReviewText(pr({ commits: undefined }), reviewer("aaaaaaaaa1"))).toEqual(["the reviewer read aaaaaaaaa; the commits since are not listed: compare with the head above"]);
  });
});

describe("what a session reading a card is told", () => {
  it("names every commit the reviewer's verdict never saw, and what that means for the card", () => {
    const lines = sinceReviewText(pr(), reviewer("aaaaaaaaa1"));
    expect(lines[0]).toMatch(/^2 commits since the reviewer's verdict \(the reviewer read aaaaaaaaa\): what it asked for may be done already\. Read them before deciding; when they answer the findings, the card's "read it again" is the answer, not another builder\.$/);
    expect(lines.slice(1)).toEqual(["- bbbbbbbbb 2026-12-10 09:30 Answer the review: test the endpoint", "- ccccccccc 2026-12-10 09:47 Fix the status code"]);
  });

  it("says so when the reviewer read the current head, and nothing without a review", () => {
    expect(sinceReviewText(pr(), reviewer("ccccccccc3"))).toEqual(["the reviewer read ccccccccc, the current head: 0 commits since the reviewer's verdict"]);
    expect(sinceReviewText(pr(), null)).toEqual([]);
  });

  it("lists the last ten of many commits", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ sha: `${String(i).padStart(2, "0")}aaaaaaaa`, at: T + i * MIN, subject: `step ${i}` }));
    const lines = sinceReviewText(pr({ commits: many, head: many.at(-1)!.sha }), reviewer(many[0]!.sha));
    expect(lines[0]).toMatch(/^13 commits since/);
    expect(lines[1]).toBe("- … 3 earlier");
    expect(lines).toHaveLength(12);
  });

  it("gathers the head, the failing checks, the commits since, the last comments and the checkout", () => {
    const text = workText({
      pr: pr(),
      review: reviewer("aaaaaaaaa1"),
      comments: [
        { by: "alex", at: T + 5 * MIN, text: "first" },
        { by: "sam (review, changes requested)", at: T + 20 * MIN, text: "REVIEW CHANGES:\n1. no test\n2. wrong status" },
      ],
      checkout: { kind: "reading", at: "ccccccccc3", wanted: true, of: "pull request #999" },
      now: T + 60 * MIN,
    });
    expect(text.split("\n")).toEqual([
      "its head ccccccccc was made 2026-12-10 09:47 UTC, 13 min ago",
      "failing checks: lint, test (node 22)",
      expect.stringMatching(/^2 commits since the reviewer's verdict/),
      "- bbbbbbbbb 2026-12-10 09:30 Answer the review: test the endpoint",
      "- ccccccccc 2026-12-10 09:47 Fix the status code",
      "its last comments, oldest first:",
      "- alex, 2026-12-10 09:05: first",
      "- sam (review, changes requested), 2026-12-10 09:20: REVIEW CHANGES: 1. no test 2. wrong status",
      "your checkout: read-only, of pull request #999 at ccccccccc; nothing is installed in it",
    ]);
  });

  it("says where it stands on a card on no run, with the base branch's failing checks", () => {
    expect(workText({ pr: null, review: null, comments: null, checkout: { kind: "reading", at: "1f3a9c0d2", wanted: true, of: "the base branch main" }, now: T, baseFailing: ["lint"] }).split("\n")).toEqual([
      "the base branch's failing checks, as shogun-flow last read them: lint",
      "your checkout: read-only, of the base branch main at 1f3a9c0d2; nothing is installed in it",
    ]);
  });

  it("says plainly when there is no code to read, or when the checkout is behind the pull request", () => {
    expect(checkoutText({ kind: "none" }, null)).toMatch(/^your checkout: none, an empty folder\. The code is not here: read it through gh/);
    expect(checkoutText({ kind: "run" }, pr())).toBe("your checkout: the run's own worktree, as the run left it");
    expect(checkoutText({ kind: "reading", at: "bbbbbbbbb2", wanted: false, of: "pull request #999" }, pr())).toBe("your checkout: read-only, of pull request #999 at bbbbbbbbb, which is NOT pull request #999's head (ccccccccc could not be fetched): read the newer commits with `gh pr diff 999`");
    expect(checkoutText({ kind: "reading", at: "1f3a9c0d2", wanted: false, of: "the base branch main" }, null)).toBe("your checkout: read-only, of the base branch main at 1f3a9c0d2 (what was asked for could not be fetched); nothing is installed in it");
  });
});

describe("a decision rests on the head it was shown", () => {
  it("stands while the head is the same, or the pull request is no longer open", () => {
    expect(headMoved(pr(), pr())).toBeNull();
    expect(headMoved(pr(), pr({ head: "ddddddddd4", state: "merged" }))).toBeNull();
    expect(headMoved(null, pr())).toBeNull();
    expect(headMoved(pr(), null)).toBeNull();
  });

  it("does not once the head moved", () => {
    expect(headMoved(pr(), pr({ head: "ddddddddd4" }))).toBe("pull request #999 moved from ccccccccc to ddddddddd while the CTO read it: its decision rests on a commit that is no longer the head");
  });
});
