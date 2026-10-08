import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/adapters/exec.ts";
import { GithubCodeHost, GithubTracker } from "../src/adapters/github.ts";
import { planDispatch } from "../src/core/dispatcher.ts";

const LABELS = { ready: "ready", plan: "plan", working: "working", review: "review" };

/** A tracker whose `gh` gives `answer` and keeps the arguments of every call. */
function tracker(answer: Partial<ExecResult>) {
  const calls: string[][] = [];
  const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => {
    calls.push(args);
    return { code: 0, stdout: "", stderr: "", ...answer };
  });
  return { t, calls };
}

const linked = (number: number, state = "OPEN", repo = "acme/widgets") => ({ number, state, repository: { nameWithOwner: repo } });

/** A tracker whose ready issues are `numbers`, each waiting for what `waits` says (nothing when left out). */
function deps(numbers: number[], waits: Record<number, { blockedBy: ReturnType<typeof linked>[]; subIssues: ReturnType<typeof linked>[] }>) {
  const calls: string[][] = [];
  const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => {
    calls.push(args);
    if (args[0] === "api") {
      const repository = Object.fromEntries([["nameWithOwner", "acme/widgets"], ...numbers.map((n) => [`i${n}`, { blockedBy: { nodes: waits[n]?.blockedBy ?? [] }, subIssues: { nodes: waits[n]?.subIssues ?? [] } }])]);
      return { code: 0, stdout: JSON.stringify({ data: { repository } }), stderr: "" };
    }
    return { code: 0, stdout: JSON.stringify(numbers.map((number) => ({ number, title: `issue ${number}`, body: null, url: `https://github.com/acme/widgets/issues/${number}`, labels: [{ name: "ready" }] }))), stderr: "" };
  });
  return { t, calls };
}

/** A code host whose `gh` gives `answer` and keeps the arguments of every call. */
function host(answer: Partial<ExecResult>) {
  const calls: string[][] = [];
  const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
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

describe("GitHub as the code host", () => {
  const pr = (over: object) => host({ stdout: JSON.stringify({ ...PR, ...over }) }).t.pr(41);

  it("reads a pull request with its head commit", async () => {
    const { t, calls } = host({ stdout: JSON.stringify(PR) });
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
    expect(await host({ code: 1, stderr: "no pull requests found" }).t.pr(41)).toBeNull();
  });

  it("merges only the commit it is given", async () => {
    const { t, calls } = host({});
    await t.merge(41, "squash", "1f3a9c0");
    expect(calls).toEqual([["pr", "merge", "41", "--squash", "--match-head-commit", "1f3a9c0"]]);
  });

  it("throws with gh's reason when the merge is refused", async () => {
    const { t } = host({ code: 1, stderr: "Head branch was modified. Review and try the merge again.\n" });
    await expect(t.merge(41, "rebase", "1f3a9c0")).rejects.toThrow("gh pr merge: Head branch was modified");
  });

  it("makes only the hold label", async () => {
    const { t, calls } = host({ stdout: "[]" });
    expect(await t.setup()).toEqual(["hold"]);
    expect(calls.at(-1)).toEqual(["label", "create", "hold", "--color", "FFB454", "--description", "On a pull request: shogun-flow does not merge it on its own"]);
  });
});

describe("GitHub Issues as the tracker", () => {
  it("names issues by their number, as text, oldest first", async () => {
    const { t } = deps([9, 3], {});
    expect((await t.ready()).map((i) => i.id)).toEqual(["3", "9"]);
  });

  it("asks once what the ready issues wait for, in the repository and beyond it", async () => {
    const { t, calls } = deps([5, 7], { 7: { blockedBy: [linked(3), linked(4, "CLOSED"), linked(12, "OPEN", "acme/gadgets")], subIssues: [linked(8), linked(9, "CLOSED")] } });
    const ready = await t.ready();
    expect(ready.map((i) => [i.id, i.blockedBy, i.openChildren])).toEqual([
      ["5", [], []],
      ["7", ["3", "acme/gadgets#12"], ["8"]],
    ]);
    const graphql = calls.filter((c) => c[1] === "graphql");
    expect(graphql).toHaveLength(1);
    expect(graphql[0]!.slice(0, 6)).toEqual(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}"]);
    expect(graphql[0]![7]).toContain("i5: issue(number: 5)");
  });

  it("does not ask about dependencies when nothing is ready", async () => {
    const { t, calls } = deps([], {});
    expect(await t.ready()).toEqual([]);
    expect(calls.some((c) => c[1] === "graphql")).toBe(false);
  });

  it("holds a blocked issue until its blocker closes, then starts it on the next pass", async () => {
    const pass = async (state: string) => planDispatch({ mode: "live", cap: 3, ready: await deps([3, 7], { 7: { blockedBy: [linked(3, state)], subIssues: [] } }).t.ready(), live: [] });
    const first = await pass("OPEN");
    expect(first.start.map((i) => i.id)).toEqual(["3"]);
    expect(first.waiting.map((w) => [w.issue.id, w.reason])).toEqual([["7", "waits for #3"]]);
    expect((await pass("CLOSED")).start.map((i) => i.id)).toEqual(["3", "7"]);
  });

  it("holds a parent while it has open sub-issues, and builds the ready ones", async () => {
    const pass = async (state: string) => planDispatch({ mode: "live", cap: 3, ready: await deps([10, 11], { 10: { blockedBy: [], subIssues: [linked(11, state), linked(12, state)] } }).t.ready(), live: [] });
    const first = await pass("OPEN");
    expect(first.start.map((i) => i.id)).toEqual(["11"]);
    expect(first.waiting.map((w) => [w.issue.id, w.reason])).toEqual([["10", "waits for its sub-issues (#11, #12)"]]);
    expect((await pass("CLOSED")).start.map((i) => i.id)).toEqual(["10", "11"]);
  });

  it("does not ask gh about an id that is not a number", async () => {
    const { t, calls } = tracker({});
    expect(await t.issue("ENG-1")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("lists the issues to plan, and moves a planned one to ready", async () => {
    const { t, calls } = tracker({ stdout: "[]" });
    await t.toPlan();
    await t.markReady("9", "build it");
    expect(calls).toEqual([
      ["issue", "list", "--state", "open", "--label", "plan", "--limit", "50", "--json", "number,title,body,url,labels"],
      ["issue", "edit", "9", "--add-label", "ready", "--remove-label", "plan"],
    ]);
  });

  it("takes an issue off both queues when a run claims it", async () => {
    const { t, calls } = tracker({});
    await t.claim("9", "started");
    expect(calls).toEqual([["issue", "edit", "9", "--add-label", "working", "--remove-label", "ready", "--remove-label", "plan", "--remove-label", "review"]]);
  });
});
