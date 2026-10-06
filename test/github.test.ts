import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/adapters/exec.ts";
import { GithubTracker } from "../src/adapters/github.ts";

const LABELS = { ready: "ready", plan: "plan", working: "working", review: "review", hold: "hold" };

/** A tracker whose `gh` gives `answer` and keeps the arguments of every call. */
function tracker(answer: Partial<ExecResult>) {
  const calls: string[][] = [];
  const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => {
    calls.push(args);
    return { code: 0, stdout: "", stderr: "", ...answer };
  });
  return { t, calls };
}

const PR = {
  number: 41,
  url: "https://github.com/acme/widgets/pull/41",
  state: "OPEN",
  mergedAt: null,
  statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
  headRefName: "shogun/7-add-a-health-endpoint",
  headRefOid: "1f3a9c0",
  mergeable: "MERGEABLE",
  labels: [{ name: "enhancement" }],
};

describe("the GitHub tracker", () => {
  const pr = (over: object) => tracker({ stdout: JSON.stringify({ ...PR, ...over }) }).t.pr(41);

  it("reads a pull request with its head commit", async () => {
    const { t, calls } = tracker({ stdout: JSON.stringify(PR) });
    expect(await t.pr(41)).toEqual({ number: 41, url: PR.url, state: "open", checks: "green", mergedAt: null, branch: PR.headRefName, head: "1f3a9c0", mergeable: true, held: false });
    expect(calls).toEqual([["pr", "view", "41", "--json", "number,url,state,mergedAt,statusCheckRollup,headRefName,headRefOid,mergeable,labels"]]);
  });

  it("maps whether it merges cleanly, the hold label and its state", async () => {
    expect(await pr({ mergeable: "CONFLICTING" })).toMatchObject({ mergeable: false });
    expect(await pr({ mergeable: "UNKNOWN" })).toMatchObject({ mergeable: null });
    expect(await pr({ labels: [{ name: "hold" }] })).toMatchObject({ held: true });
    expect(await pr({ labels: null, statusCheckRollup: null })).toMatchObject({ held: false, checks: "none" });
    expect(await pr({ state: "MERGED", mergedAt: "2026-01-05T10:00:00Z" })).toMatchObject({ state: "merged", mergedAt: Date.parse("2026-01-05T10:00:00Z") });
    expect(await pr({ state: "CLOSED" })).toMatchObject({ state: "closed" });
  });

  it("answers null for a pull request gh does not find", async () => {
    expect(await tracker({ code: 1, stderr: "no pull requests found" }).t.pr(41)).toBeNull();
  });

  it("merges only the commit it is given", async () => {
    const { t, calls } = tracker({});
    await t.merge(41, "squash", "1f3a9c0");
    expect(calls).toEqual([["pr", "merge", "41", "--squash", "--match-head-commit", "1f3a9c0"]]);
  });

  it("lists the issues to plan, and moves a planned one to ready", async () => {
    const { t, calls } = tracker({ stdout: "[]" });
    await t.toPlan();
    await t.markReady(9, "build it");
    expect(calls).toEqual([
      ["issue", "list", "--state", "open", "--label", "plan", "--limit", "50", "--json", "number,title,body,url,labels"],
      ["issue", "edit", "9", "--add-label", "ready", "--remove-label", "plan"],
    ]);
  });

  it("takes an issue off both queues when a run claims it", async () => {
    const { t, calls } = tracker({});
    await t.claim(9, "started");
    expect(calls).toEqual([["issue", "edit", "9", "--add-label", "working", "--remove-label", "ready", "--remove-label", "plan", "--remove-label", "review"]]);
  });

  it("throws with gh's reason when the merge is refused", async () => {
    const { t } = tracker({ code: 1, stderr: "Head branch was modified. Review and try the merge again.\n" });
    await expect(t.merge(41, "rebase", "1f3a9c0")).rejects.toThrow("gh pr merge: Head branch was modified");
  });
});
