import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/adapters/exec.ts";
import { answer, GithubCodeHost, GithubTracker, isSetupStep, parseStatusDeploys } from "../src/adapters/github.ts";
import { planDispatch } from "../src/core/dispatcher.ts";
import { isExpected, isQuiet } from "../src/log.ts";

const LABELS = { ready: "ready", plan: "plan", working: "working", review: "review", waiting: "waiting", next: "next", later: "later", wontDo: "wont-do" };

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
    const nodes = numbers.map((number) => ({ number, title: `issue ${number}`, body: null, url: `https://github.com/acme/widgets/issues/${number}`, state: "OPEN", labels: { nodes: [{ name: "ready" }] }, blockedBy: { nodes: waits[number]?.blockedBy ?? [] }, subIssues: { nodes: waits[number]?.subIssues ?? [] } }));
    return { code: 0, stdout: queues({ ready: nodes }), stderr: "" };
  });
  return { t, calls };
}

/** The answer to the one query that reads the three queues. */
function queues(lists: { ready?: unknown[]; plan?: unknown[]; next?: unknown[] }): string {
  return JSON.stringify({ data: { repository: { nameWithOwner: "acme/widgets", ready: { nodes: lists.ready ?? [] }, plan: { nodes: lists.plan ?? [] }, next: { nodes: lists.next ?? [] } } } });
}

const queued = (number: number, label: string) => ({ number, title: `issue ${number}`, body: null, url: `https://github.com/acme/widgets/issues/${number}`, state: "OPEN", labels: { nodes: [{ name: label }] } });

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
  commits: [{ oid: "1f3a9c0", committedDate: "2026-10-22T12:00:00Z" }],
  mergeable: "MERGEABLE",
  labels: [{ name: "enhancement" }],
  files: [{ path: "src/health.ts" }],
  changedFiles: 1,
};

describe("GitHub as the code host", () => {
  const pr = (over: object) => host({ stdout: JSON.stringify({ ...PR, ...over }) }).t.pr(41);

  it("reads a pull request with its head commit", async () => {
    const { t, calls } = host({ stdout: JSON.stringify(PR) });
    expect(await t.pr(41)).toEqual({ number: 41, url: PR.url, state: "open", checks: "green", failed: [], pending: [], mergedAt: null, branch: PR.headRefName, head: "1f3a9c0", headAt: Date.parse("2026-10-22T12:00:00Z"), mergeable: true, held: false, draft: false, files: ["src/health.ts"], commits: expect.any(Array) });
    expect(calls).toEqual([
      ["pr", "view", "41", "--json", "number,url,state,mergedAt,statusCheckRollup,headRefName,headRefOid,mergeable,isDraft,labels,files,changedFiles,commits"],
      ["run", "list", "--commit", "1f3a9c0", "--limit", "50", "--json", "status"],
    ]);
  });

  it("lists a pull request's commits with the read it already makes, and its last comments in one more", async () => {
    const commits = [
      { oid: "aaaaaaa", committedDate: "2026-10-22T11:00:00Z", messageHeadline: "Add the health endpoint" },
      { oid: "1f3a9c0", committedDate: "2026-10-22T12:00:00Z", messageHeadline: "Test it" },
    ];
    const first = host({ stdout: JSON.stringify({ ...PR, commits }) });
    expect((await first.t.pr(41))!.commits).toEqual([
      { sha: "aaaaaaa", at: Date.parse("2026-10-22T11:00:00Z"), subject: "Add the health endpoint" },
      { sha: "1f3a9c0", at: Date.parse("2026-10-22T12:00:00Z"), subject: "Test it" },
    ]);
    const talk = host({ stdout: JSON.stringify({ comments: [{ author: { login: "alex" }, body: "pushed the fix", createdAt: "2026-10-22T12:05:00Z" }], reviews: [] }) });
    expect(await talk.t.prComments(41, 3)).toEqual([{ by: "alex", at: Date.parse("2026-10-22T12:05:00Z"), text: "pushed the fix" }]);
    expect(talk.calls).toEqual([["pr", "view", "41", "--json", "comments,reviews"]]);
  });

  it("reads a green rollup as pending while a workflow run at the head waits for a runner", async () => {
    const reading = (runs: object[] | string, code = 0, over: object = {}) => {
      const calls: string[][] = [];
      const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
        calls.push(args);
        if (args[0] === "run") return { code, stdout: typeof runs === "string" ? runs : JSON.stringify(runs), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ ...PR, statusCheckRollup: [{ name: "screenshots", status: "COMPLETED", conclusion: "SUCCESS" }], ...over }), stderr: "" };
      });
      return { read: () => t.pr(41), calls };
    };
    expect(await reading([{ status: "completed" }, { status: "queued" }]).read()).toMatchObject({ checks: "pending" });
    expect(await reading([{ status: "in_progress" }]).read()).toMatchObject({ checks: "pending" });
    expect(await reading([{ status: "completed" }]).read()).toMatchObject({ checks: "green" });
    // A run waiting on a person's approval is no runner's to pick up; a failed read keeps the rollup's word.
    expect(await reading([{ status: "waiting" }]).read()).toMatchObject({ checks: "green" });
    expect(await reading("", 1).read()).toMatchObject({ checks: "green" });
    // Only a green reading asks: a red rollup, or a merged pull request, makes no second call.
    const red = reading([{ status: "queued" }], 0, { statusCheckRollup: [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }] });
    expect(await red.read()).toMatchObject({ checks: "red" });
    expect(red.calls).toHaveLength(1);
    const merged = reading([{ status: "queued" }], 0, { state: "MERGED", mergedAt: "2026-10-22T12:30:00Z" });
    expect(await merged.read()).toMatchObject({ checks: "green" });
    expect(merged.calls).toHaveLength(1);
  });

  it("reads whether a pull request is a draft, and marks it ready", async () => {
    expect(await pr({ isDraft: true })).toMatchObject({ draft: true });
    expect(await pr({ isDraft: false })).toMatchObject({ draft: false });
    const { t, calls } = host({});
    await t.readyForReview(41);
    expect(calls).toEqual([["pr", "ready", "41"]]);
  });

  it("maps whether it merges cleanly, the hold label and its state", async () => {
    expect(await pr({ mergeable: "CONFLICTING" })).toMatchObject({ mergeable: false });
    expect(await pr({ mergeable: "UNKNOWN" })).toMatchObject({ mergeable: null });
    expect(await pr({ labels: [{ name: "hold" }] })).toMatchObject({ held: true });
    expect(await pr({ labels: null, statusCheckRollup: null })).toMatchObject({ held: false, checks: "none" });
    expect(await pr({ state: "MERGED", mergedAt: "2026-01-05T10:00:00Z" })).toMatchObject({ state: "merged", mergedAt: Date.parse("2026-01-05T10:00:00Z") });
    expect(await pr({ state: "CLOSED" })).toMatchObject({ state: "closed" });
    // gh lists only the first 100 files: a longer diff's files are not known.
    expect(await pr({ changedFiles: 101 })).toMatchObject({ files: null });
  });

  it("answers null for a pull request gh does not find", async () => {
    expect(await host({ code: 1, stderr: "GraphQL: Could not resolve to a PullRequest with the number of 41. (repository.pullRequest)" }).t.pr(41)).toBeNull();
    expect(await host({ code: 1, stderr: "HTTP 404: Not Found" }).t.pr(41)).toBeNull();
  });

  it("throws when gh cannot read the pull request", async () => {
    for (const stderr of ["dial tcp: network is unreachable", "TLS handshake timeout", "HTTP 503: Service Unavailable", "HTTP 403: rate limit exceeded"]) {
      await expect(host({ code: 1, stderr }).t.pr(41)).rejects.toThrow(stderr);
    }
  });

  it("names the checks that have not finished, apart from those that fail", async () => {
    const state = await pr({ statusCheckRollup: [{ name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }, { name: "E2E (1)", status: "QUEUED", conclusion: null }, { name: "E2E (2)", status: "COMPLETED", conclusion: "FAILURE" }, { context: "E2E (3)", state: "EXPECTED" }] });
    expect(state).toMatchObject({ checks: "red", failed: ["E2E (2)"], pending: ["E2E (1)", "E2E (3)"] });
  });

  it("opens a merge train's pull request into the base it is given, in one call", async () => {
    const { t, calls } = host({ stdout: "https://github.com/acme/widgets/pull/90\n" });
    expect(await t.openPr({ branch: "shogun/train-3", base: "main", title: "Train 3: #41, #42", body: "- #41" })).toEqual({ number: 90, url: "https://github.com/acme/widgets/pull/90" });
    expect(calls).toEqual([["pr", "create", "--head", "shogun/train-3", "--base", "main", "--title", "Train 3: #41, #42", "--body", "- #41"]]);
    await expect(host({ stdout: "" }).t.openPr({ branch: "shogun/train-3", base: "main", title: "t", body: "b" })).rejects.toThrow("no pull request address");
  });

  it("closes a pull request with a comment saying where it went", async () => {
    const { t, calls } = host({});
    await t.closePr(41, "Merged with train 3 in #90.");
    expect(calls).toEqual([["pr", "close", "41", "--comment", "Merged with train 3 in #90."]]);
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

  it("updates the branch with a merge, only from the commit it is given", async () => {
    const { t, calls } = host({});
    await t.updateBranch(41, "1f3a9c0");
    expect(calls).toEqual([["api", "--method", "PUT", "repos/{owner}/{repo}/pulls/41/update-branch", "-f", "expected_head_sha=1f3a9c0"]]);
  });

  it("reads a deploy run's jobs and reruns all of it or only its failed jobs", async () => {
    const { t, calls } = host({ stdout: JSON.stringify([{ name: "deploy", conclusion: "SUCCESS" }, { name: "smoke", conclusion: "failure" }, { name: "notify", conclusion: null }]) });
    expect(await t.deployJobs(9000)).toEqual([{ name: "deploy", conclusion: "success" }, { name: "smoke", conclusion: "failure" }, { name: "notify", conclusion: null }]);
    await t.rerunWorkflow(9000);
    await t.rerunWorkflow(9000, true);
    expect(calls).toEqual([
      ["run", "view", "9000", "--json", "jobs", "--jq", "[.jobs[] | {name, conclusion}]"],
      ["run", "rerun", "9000"],
      ["run", "rerun", "9000", "--failed"],
    ]);
  });

  it("names a pull request's failing checks, each once", async () => {
    expect(await pr({ statusCheckRollup: [{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }, { name: "test", status: "COMPLETED", conclusion: "FAILURE" }, { context: "ci/lint", state: "ERROR" }, { name: "build", status: "COMPLETED", conclusion: "SUCCESS" }] })).toMatchObject({ checks: "red", failed: ["test", "ci/lint"] });
  });

  it("lists the deploy workflow's runs on the base branch since a time, in the daemon's terms, and runs one again", async () => {
    const calls: string[][] = [];
    const rows = [
      { databaseId: 9001, name: "Deploy", status: "in_progress", conclusion: null, headSha: "abc", createdAt: "2026-10-08T12:00:00Z", startedAt: "2026-10-08T12:00:30Z", updatedAt: "2026-10-08T12:05:00Z", url: "https://github.com/acme/widgets/actions/runs/9001" },
      { databaseId: 9000, name: "Deploy", status: "completed", conclusion: "FAILURE", headSha: "abb", createdAt: "2026-10-08T11:00:00Z", updatedAt: "2026-10-08T11:09:00Z", url: "https://github.com/acme/widgets/actions/runs/9000" },
      { databaseId: 8999, name: "Deploy", status: "completed", conclusion: "success", headSha: "aba", createdAt: "2026-10-07T11:00:00Z", updatedAt: "2026-10-07T11:09:00Z", url: "https://github.com/acme/widgets/actions/runs/8999" },
    ];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), { code: 0, stdout: args[1] === "list" ? JSON.stringify(rows) : "", stderr: "" }));
    const runs = await t.deploys("deploy.yml", "main", Date.parse("2026-10-08T00:00:00Z"));
    expect(calls[0]).toEqual(["run", "list", "--workflow", "deploy.yml", "--branch", "main", "--limit", "30", "--json", "databaseId,name,status,conclusion,headSha,createdAt,startedAt,updatedAt,url"]);
    expect(runs.map((r) => [r.id, r.status, r.conclusion, r.startedAt, r.finishedAt])).toEqual([
      [9001, "in_progress", null, Date.parse("2026-10-08T12:00:30Z"), null],
      [9000, "completed", "failure", Date.parse("2026-10-08T11:00:00Z"), Date.parse("2026-10-08T11:09:00Z")],
    ]);
    expect(runs[0]).toMatchObject({ name: "Deploy", head: "abc", url: "https://github.com/acme/widgets/actions/runs/9001" });
    await t.rerunWorkflow(9000);
    expect(calls[1]).toEqual(["run", "rerun", "9000"]);
  });

  it("lists the base branch's commits since a time, then each one's statuses, as deploys", async () => {
    const calls: string[][] = [];
    const commits = [{ sha: "bbb", html_url: "https://github.com/acme/widgets/commit/bbb" }, { sha: "aaa", html_url: "https://github.com/acme/widgets/commit/aaa" }, { sha: "old", html_url: "https://github.com/acme/widgets/commit/old" }];
    const statuses: Record<string, unknown[]> = {
      bbb: [{ id: 12, state: "pending", context: "deploy/production", target_url: "https://deploy.example.com/b", created_at: "2026-10-08T12:00:00Z" }],
      aaa: [{ id: 11, state: "success", context: "deploy/production", target_url: "https://deploy.example.com/a", created_at: "2026-10-08T11:05:00Z" }, { id: 10, state: "pending", context: "deploy/production", target_url: null, created_at: "2026-10-08T11:00:00Z" }],
      old: [{ id: 5, state: "success", context: "deploy/production", target_url: null, created_at: "2026-10-07T09:00:00Z" }],
    };
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
      calls.push(args);
      const sha = /commits\/(\w+)\/statuses/.exec(args[1] ?? "")?.[1];
      return { code: 0, stdout: JSON.stringify(sha ? statuses[sha] : commits), stderr: "" };
    });
    const runs = await t.deployStatuses("deploy/production", "main", Date.parse("2026-10-08T00:00:00Z"));
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}/commits?sha=main&since=2026-10-07T23:55:00.000Z&per_page=30", "--jq", "[.[] | {sha, html_url}]", "-i"]);
    expect(calls.slice(1).map((c) => c[1])).toEqual(["repos/{owner}/{repo}/commits/bbb/statuses?per_page=100", "repos/{owner}/{repo}/commits/aaa/statuses?per_page=100", "repos/{owner}/{repo}/commits/old/statuses?per_page=100"]);
    expect(calls[1]![2]).toBe("--jq");
    expect(calls[1]![3]).toBe("[.[] | {id, state, context, target_url, created_at}]");
    // The commit read for its statuses that started before `since` is left out.
    expect(runs.map((r) => [r.id, r.head, r.status, r.conclusion])).toEqual([[12, "bbb", "in_progress", null], [10, "aaa", "completed", "success"]]);
  });

  it("reads a merge commit dated before the merge time when its deploy status starts after it", async () => {
    const mergedAt = Date.parse("2026-10-08T12:00:00Z");
    const commitDate = Date.parse("2026-10-08T11:59:58Z");
    const commit = { sha: "merge", html_url: "https://github.com/acme/widgets/commit/merge" };
    const calls: string[][] = [];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
      calls.push(args);
      if (args[1]?.includes("/statuses?")) return { code: 0, stdout: JSON.stringify([{ id: 42, state: "success", context: "deploy/production", target_url: null, created_at: "2026-10-08T12:00:02Z" }]), stderr: "" };
      const listedSince = Date.parse(new URL(`https://api.github.com/${args[1]}`).searchParams.get("since")!);
      return { code: 0, stdout: JSON.stringify(listedSince <= commitDate ? [commit] : []), stderr: "" };
    });

    const runs = await t.deployStatuses("deploy/production", "main", mergedAt);
    expect(calls[0]![1]).toContain("since=2026-10-08T11:55:00.000Z");
    expect(calls[1]![1]).toBe("repos/{owner}/{repo}/commits/merge/statuses?per_page=100");
    expect(runs).toMatchObject([{ id: 42, head: "merge", startedAt: Date.parse("2026-10-08T12:00:02Z"), conclusion: "success" }]);
  });

  it("reads a commit's statuses of one context as a deploy: the earliest status starts it, the latest says where it stands", () => {
    const commit = { sha: "aaa", html_url: "https://github.com/acme/widgets/commit/aaa" };
    const row = (id: number, state: string, created_at: string, over: Record<string, unknown> = {}) => ({ id, state, context: "deploy/production", target_url: `https://deploy.example.com/${id}`, created_at, ...over });
    const read = (rows: unknown[]) => parseStatusDeploys(commit, JSON.stringify(rows), "deploy/production");
    expect(read([row(10, "pending", "2026-10-08T11:00:00Z")])).toEqual({ id: 10, name: "deploy/production", status: "in_progress", conclusion: null, head: "aaa", startedAt: Date.parse("2026-10-08T11:00:00Z"), finishedAt: null, url: "https://deploy.example.com/10" });
    // GitHub lists the latest first; the id and the start stay the first status's.
    expect(read([row(11, "success", "2026-10-08T11:05:00Z"), row(10, "pending", "2026-10-08T11:00:00Z")])).toEqual({ id: 10, name: "deploy/production", status: "completed", conclusion: "success", head: "aaa", startedAt: Date.parse("2026-10-08T11:00:00Z"), finishedAt: Date.parse("2026-10-08T11:05:00Z"), url: "https://deploy.example.com/11" });
    expect(read([row(11, "error", "2026-10-08T11:05:00Z"), row(10, "pending", "2026-10-08T11:00:00Z")])).toMatchObject({ status: "completed", conclusion: "failure" });
    expect(read([row(11, "failure", "2026-10-08T11:05:00Z")])).toMatchObject({ conclusion: "failure" });
    // Other contexts are ignored, and a status with no link falls back to the commit's page.
    expect(read([row(12, "failure", "2026-10-08T11:09:00Z", { context: "ci/test" }), row(10, "success", "2026-10-08T11:05:00Z", { target_url: null })])).toMatchObject({ id: 10, conclusion: "success", url: "https://github.com/acme/widgets/commit/aaa" });
    expect(read([row(12, "success", "2026-10-08T11:09:00Z", { context: "ci/test" })])).toBeNull();
    expect(read([])).toBeNull();
  });

  it("reads the base branch's checks at its head, check runs and statuses alike, with the names of the failing ones", async () => {
    const calls: string[][] = [];
    const answers = [
      JSON.stringify({ sha: "deadbeef1234", html_url: "https://github.com/acme/widgets/commit/deadbeef1234" }),
      JSON.stringify([{ id: 1, name: "test", status: "completed", conclusion: "failure" }, { id: 2, name: "lint", status: "completed", conclusion: "success" }]),
      JSON.stringify([{ context: "ci/deploy", state: "pending" }]),
    ];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), { code: 0, stdout: answers.shift()!, stderr: "" }));
    expect(await t.baseChecks("main")).toEqual({ head: "deadbeef1234", checks: "red", failed: ["test"], done: ["test", "lint"], url: "https://github.com/acme/widgets/commit/deadbeef1234" });
    expect(calls[0]).toEqual(["api", "repos/{owner}/{repo}/commits/main", "--jq", "{sha, html_url}", "-i"]);
    expect(calls[1]![1]).toBe("repos/{owner}/{repo}/commits/deadbeef1234/check-runs?per_page=100");
    expect(calls[2]![1]).toBe("repos/{owner}/{repo}/commits/deadbeef1234/status");
  });

  it("leaves the deploy workflow's jobs and a job that failed while setting the runner up out of the base's failing checks", async () => {
    const calls: string[][] = [];
    const job = (run: number, id: number) => `https://github.com/acme/widgets/actions/runs/${run}/job/${id}`;
    const checkRuns = [
      { id: 1, name: "test", status: "completed", conclusion: "success", details_url: job(100, 1001) },
      { id: 2, name: "Smoke check production", status: "completed", conclusion: "failure", details_url: job(200, 2001) },
      { id: 3, name: "Smoke inconclusive production", status: "completed", conclusion: "failure", details_url: job(300, 3001) },
      { id: 4, name: "lint", status: "completed", conclusion: "failure", details_url: job(100, 1002) },
    ];
    const steps: Record<string, unknown> = {
      "3001": [{ name: "Set up job", conclusion: "success" }, { name: "Run pnpm exec playwright install-deps", conclusion: "failure" }, { name: "Run smoke", conclusion: "skipped" }],
      "1002": [{ name: "Set up job", conclusion: "success" }, { name: "Run pnpm lint", conclusion: "failure" }],
    };
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
      calls.push(args);
      if (args[0] === "run") return { code: 0, stdout: JSON.stringify([{ databaseId: 200 }]), stderr: "" };
      if (args[1]?.endsWith("/commits/main")) return { code: 0, stdout: JSON.stringify({ sha: "deadbeef1234", html_url: "https://github.com/acme/widgets/commit/deadbeef1234" }), stderr: "" };
      if (args[1]?.includes("/check-runs")) return { code: 0, stdout: JSON.stringify(checkRuns), stderr: "" };
      if (args[1]?.endsWith("/status")) return { code: 0, stdout: "[]", stderr: "" };
      return { code: 0, stdout: JSON.stringify(steps[args[1]!.split("/").pop()!]), stderr: "" };
    });
    expect(await t.baseChecks("main", "deploy.yml")).toMatchObject({ checks: "red", failed: ["lint"] });
    expect(calls.find((c) => c[0] === "run")).toEqual(["run", "list", "--workflow", "deploy.yml", "--commit", "deadbeef1234", "--limit", "30", "--json", "databaseId"]);
    // Without a deploy workflow only the setup failure is left out.
    expect(await t.baseChecks("main")).toMatchObject({ failed: ["Smoke check production", "lint"] });
    checkRuns.pop();
    expect(await t.baseChecks("main", "deploy.yml")).toMatchObject({ checks: "green", failed: [] });
  });

  it("tells the steps that set a runner up from the ones that test", () => {
    for (const name of ["Set up job", "Run actions/checkout@v4", "Run actions/setup-node@v4", "Install Playwright browsers", "Run pnpm exec playwright install-deps"]) expect(isSetupStep(name), name).toBe(true);
    for (const name of ["Run pnpm test", "Run pnpm lint", "Run smoke", "Build"]) expect(isSetupStep(name), name).toBe(false);
  });

  it("asks for each failing check run at the pull request's head again, and refuses when there is none", async () => {
    const calls: string[][] = [];
    const answers = [JSON.stringify({ headRefOid: "1f3a9c0" }), JSON.stringify([{ id: 7, name: "test", status: "completed", conclusion: "failure" }, { id: 8, name: "lint", status: "completed", conclusion: "success" }]), "[]", ""];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), { code: 0, stdout: answers.shift()!, stderr: "" }));
    await t.rerunChecks(41);
    expect(calls[3]).toEqual(["api", "--method", "POST", "repos/{owner}/{repo}/check-runs/7/rerequest"]);
    const none = [JSON.stringify({ headRefOid: "1f3a9c0" }), "[]", "[]"];
    const u = new GithubCodeHost("/tmp/widgets", () => "hold", async () => ({ code: 0, stdout: none.shift()!, stderr: "" }));
    await expect(u.rerunChecks(41)).rejects.toThrow("no failing check run to run again");
  });

  it("tells a branch behind its base from one up to date, against the pull request's own base", async () => {
    const calls: string[][] = [];
    // The pull request's base is asked once: it rarely changes.
    const answers = [JSON.stringify({ baseRefName: "main" }), "3\n", "0\n"];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), { code: 0, stdout: answers.shift()!, stderr: "" }));
    expect(await t.behind(41, "1f3a9c0")).toBe(true);
    expect(await t.behind(41, "5a6b7c8")).toBe(false);
    expect(calls).toEqual([
      ["pr", "view", "41", "--json", "baseRefName"],
      ["api", "repos/{owner}/{repo}/compare/main...1f3a9c0", "--jq", ".behind_by", "-i"],
      ["api", "repos/{owner}/{repo}/compare/main...5a6b7c8", "--jq", ".behind_by", "-i"],
    ]);
  });

  it("asks again with the ETag of what it read, and keeps that answer on GitHub's 304", async () => {
    const calls: string[][] = [];
    const answers = [
      { code: 0, stdout: JSON.stringify({ baseRefName: "main" }), stderr: "" },
      { code: 0, stdout: 'HTTP/2.0 200 OK\r\nEtag: W/"abc"\r\nX-Ratelimit-Remaining: 4000\r\n\r\n2\n', stderr: "" },
      { code: 1, stdout: "HTTP/2.0 304 Not Modified\r\nX-Ratelimit-Remaining: 4000\r\n\r\n", stderr: "gh: HTTP 304" },
      { code: 0, stdout: 'HTTP/2.0 200 OK\r\nEtag: W/"def"\r\n\r\n0\n', stderr: "" },
    ];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), answers.shift()!));
    expect(await t.behind(41, "1f3a9c0")).toBe(true);
    expect(await t.behind(41, "1f3a9c0")).toBe(true);
    expect(await t.behind(41, "1f3a9c0")).toBe(false);
    expect(calls[1]).toEqual(["api", "repos/{owner}/{repo}/compare/main...1f3a9c0", "--jq", ".behind_by", "-i"]);
    expect(calls[2]!.slice(4)).toEqual(["-i", "-H", 'If-None-Match: W/"abc"']);
    expect(calls[3]!.slice(4)).toEqual(["-i", "-H", 'If-None-Match: W/"abc"']);
  });

  it("reads a pull request once for the reads a pass makes of it in a row, and again after a write or a sign of activity", async () => {
    let now = 0;
    const calls: string[][] = [];
    const view = JSON.stringify({ number: 41, url: "https://github.com/acme/widgets/pull/41", state: "OPEN", mergedAt: null, statusCheckRollup: [{ name: "test", status: "IN_PROGRESS" }], headRefName: "shogun/9", headRefOid: "1f3a9c0", mergeable: "MERGEABLE", labels: [], files: [], changedFiles: 0 });
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), { code: 0, stdout: args[1] === "view" ? view : "", stderr: "" }), () => now);
    const views = () => calls.filter((c) => c[1] === "view").length;
    expect((await t.pr(41))?.checks).toBe("pending");
    now += 2_000;
    await t.pr(41);
    expect(views()).toBe(1);
    await t.pr(42);
    expect(views()).toBe(2);
    t.active();
    await t.pr(41);
    expect(views()).toBe(3);
    await t.updateBranch(41, "1f3a9c0");
    await t.pr(41);
    expect(views()).toBe(4);
    now += 15_000;
    await t.pr(41);
    expect(views()).toBe(5);
  });

  it("does not keep a read of a pull request that failed", async () => {
    const answers = [{ code: 1, stdout: "", stderr: "HTTP 502: Bad Gateway" }, { code: 0, stdout: JSON.stringify({ number: 41, url: "u", state: "MERGED", mergedAt: "2026-10-08T12:00:00Z", statusCheckRollup: [], headRefName: "shogun/9", headRefOid: "1f3a9c0", mergeable: "UNKNOWN", labels: [], files: [], changedFiles: 0 }), stderr: "" }];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async () => answers.shift()!, () => 0);
    await expect(t.pr(41)).rejects.toThrow("gh pr view: HTTP 502");
    expect((await t.pr(41))?.state).toBe("merged");
  });

  it("opens GitHub's own revert of a merged pull request, titled after it", async () => {
    const calls: string[][] = [];
    const answers = [JSON.stringify({ id: "PR_kw41", title: "Add a health endpoint", state: "MERGED" }), JSON.stringify({ data: { revertPullRequest: { revertPullRequest: { number: 43, url: "https://github.com/acme/widgets/pull/43", headRefName: "revert-41-shogun/7-add-a-health-endpoint" } } } })];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (calls.push(args), { code: 0, stdout: answers.shift()!, stderr: "" }));
    expect(await t.revert(41)).toEqual({ number: 43, url: "https://github.com/acme/widgets/pull/43", branch: "revert-41-shogun/7-add-a-health-endpoint" });
    expect(calls[1]).toContain("id=PR_kw41");
    expect(calls[1]).toContain("title=Revert #41: Add a health endpoint");
  });

  it("refuses to revert a pull request that is not merged, and says why when GitHub refuses", async () => {
    await expect(host({ stdout: JSON.stringify({ id: "PR_kw41", title: "x", state: "OPEN" }) }).t.revert(41)).rejects.toThrow("pull request #41 is open, not merged");
    await expect(host({ code: 1, stderr: "could not revert automatically" }).t.revert(41)).rejects.toThrow("could not revert automatically");
  });

  it("tells which of the pull request's files an update changed", async () => {
    const calls: string[][] = [];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
      calls.push(args);
      return { code: 0, stderr: "", stdout: args[0] === "pr" ? JSON.stringify({ files: [{ path: "src/health.ts" }, { path: "README.md" }] }) : JSON.stringify(["src/version.ts", "README.md"]) };
    });
    expect(await t.touched(41, "1f3a9c0", "9b2e7d4")).toEqual(["README.md"]);
    expect(calls[1]).toEqual(["api", "repos/{owner}/{repo}/compare/1f3a9c0...9b2e7d4", "--jq", "[.files[]?.filename]"]);
  });

  it("expects checks when recent pull requests had them, or a workflow runs on pull requests", async () => {
    const answer = (byArgs: (args: string[]) => string) => new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => ({ code: 0, stderr: "", stdout: byArgs(args) }));
    expect(await answer(() => JSON.stringify([{ statusCheckRollup: [] }, { statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] }])).checksExpected()).toBe(true);
    const workflows = (ci: string) => answer((args) => (args[0] === "pr" ? JSON.stringify([{ statusCheckRollup: [] }]) : args[0] === "repo" ? JSON.stringify({ nameWithOwner: "acme/widgets", defaultBranchRef: { name: "main" } }) : args[1]!.endsWith("required_status_checks") ? JSON.stringify({ contexts: [], checks: [] }) : args[1]!.endsWith("/workflows") ? JSON.stringify([".github/workflows/ci.yml"]) : ci));
    expect(await workflows("on:\n  pull_request:\n    branches: [main]\n").checksExpected()).toBe(true);
    expect(await workflows("on:\n  push:\n    tags: ['v*']\n").checksExpected()).toBe(false);
    const required = answer((args) => args[0] === "pr" ? "[]" : args[0] === "repo" ? JSON.stringify({ nameWithOwner: "acme/widgets", defaultBranchRef: { name: "main" } }) : args[1]!.endsWith("/workflows") ? "[]" : JSON.stringify({ contexts: ["test"], checks: [] }));
    expect(await required.checksExpected()).toBe(true);
    const none = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => (args[0] === "pr" ? { code: 0, stderr: "", stdout: "[]" } : args[0] === "repo" ? { code: 0, stderr: "", stdout: JSON.stringify({ nameWithOwner: "acme/widgets", defaultBranchRef: { name: "main" } }) } : { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }));
    expect(await none.checksExpected()).toBe(false);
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
    // One call: the ready issues come with what they wait for.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 12)).toEqual(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", "ready=ready", "-f", "plan=plan", "-f", "next=next"]);
    expect(calls[0]![13]).toContain("blockedBy(first: 50)");
  });

  it("reads the three queues in one call for the reads a pass makes in a row, and again on the next pass", async () => {
    let now = 0;
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => (calls.push(args), { code: 0, stdout: queues({ ready: [queued(4, "ready")], plan: [queued(6, "plan")], next: [queued(8, "next")] }), stderr: "" }), () => now);
    expect([(await t.ready()).map((i) => i.id), (await t.toPlan()).map((i) => i.id), (await t.next()).map((i) => i.id)]).toEqual([["4"], ["6"], ["8"]]);
    expect(calls).toHaveLength(1);
    now += 60_000;
    await t.ready();
    await t.toPlan();
    expect(calls).toHaveLength(2);
  });

  it("reads a quiet repository's queues less and less often, five minutes apart at most, and at once again on a sign of activity", async () => {
    let now = 0;
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => (calls.push(args), { code: 0, stdout: args[0] === "api" ? queues({ next: [queued(8, "next")] }) : "", stderr: "" }), () => now);
    const reads: number[] = [];
    // A dispatch pass a minute for half an hour: when the queues were really read.
    for (let minute = 0; minute < 30; minute++) {
      now = minute * 60_000;
      const before = calls.length;
      expect(await t.ready()).toEqual([]);
      expect((await t.next()).map((i) => i.id)).toEqual(["8"]);
      if (calls.length > before) reads.push(minute);
    }
    expect(reads).toEqual([0, 1, 3, 7, 12, 17, 22, 27]);
    // A run at work, the owner on the page: the next pass reads.
    now += 60_000;
    t.active();
    await t.ready();
    expect(calls).toHaveLength(reads.length + 1);
    // And so does the pass after a write, whatever was read a moment before.
    await t.mark("8", "ready", "queued");
    await t.ready();
    expect(calls.filter((c) => c[0] === "api")).toHaveLength(reads.length + 2);
  });

  it("keeps reading every pass while an issue is ready or to plan", async () => {
    let now = 0;
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => (calls.push(args), { code: 0, stdout: queues({ plan: [queued(6, "plan")] }), stderr: "" }), () => now);
    for (let minute = 0; minute < 10; minute++) {
      now = minute * 60_000;
      await t.ready();
    }
    expect(calls).toHaveLength(10);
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
    const { t, calls } = tracker({ stdout: queues({ plan: [queued(9, "plan"), queued(2, "plan")] }) });
    expect((await t.toPlan()).map((i) => [i.id, i.labels])).toEqual([["2", ["plan"]], ["9", ["plan"]]]);
    await t.markReady("9", "build it");
    expect(calls.map((c) => c.slice(0, 2))).toEqual([["api", "graphql"], ["issue", "edit"]]);
    expect(calls[1]).toEqual(["issue", "edit", "9", "--add-label", "ready", "--remove-label", "plan"]);
  });

  it("lists every open issue, oldest first, asking what they wait for 50 issues at a time", async () => {
    const numbers = Array.from({ length: 120 }, (_, i) => 120 - i);
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => {
      calls.push(args);
      if (args[0] === "api") {
        const asked = [...args.at(-1)!.matchAll(/i(\d+): issue/g)].map((m) => Number(m[1]));
        const repository = Object.fromEntries([["nameWithOwner", "acme/widgets"], ...asked.map((n) => [`i${n}`, { blockedBy: { nodes: n === 77 ? [linked(3), linked(4, "CLOSED")] : [] }, subIssues: { nodes: n === 101 ? [linked(102)] : [] } }])]);
        return { code: 0, stdout: JSON.stringify({ data: { repository } }), stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify(numbers.map((number) => ({ number, title: `issue ${number}`, body: number === 5 ? null : "Done when it works.", url: `https://github.com/acme/widgets/issues/${number}`, labels: number === 9 ? [{ name: "blocked" }] : [] }))), stderr: "" };
    });
    const open = await t.open();
    expect(calls[0]).toEqual(["issue", "list", "--state", "open", "--limit", "500", "--json", "number,title,body,url,labels,state"]);
    expect(open.map((i) => Number(i.id))).toEqual([...numbers].reverse());
    const graphql = calls.filter((c) => c[1] === "graphql");
    expect(graphql.map((c) => [...c.at(-1)!.matchAll(/i\d+: issue/g)].length)).toEqual([50, 50, 20]);
    expect(open.find((i) => i.id === "77")).toMatchObject({ blockedBy: ["3"], openChildren: [] });
    expect(open.find((i) => i.id === "101")).toMatchObject({ blockedBy: [], openChildren: ["102"] });
    expect(open.find((i) => i.id === "5")).toMatchObject({ body: "", labels: [] });
    expect(open.find((i) => i.id === "9")!.labels).toEqual(["blocked"]);
  });

  it("marks an issue to build or to plan, one queue at a time, commenting when told to", async () => {
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => true, async (args) => (calls.push(args), { code: 0, stdout: "", stderr: "" }));
    await t.mark("9", "ready", "queued to build");
    await t.mark("12", "plan", "queued to plan");
    await t.mark("7", "off", "taken off");
    await t.mark("8", "later", "later");
    await t.mark("6", "wont-do", "won't do");
    await t.close("5", "a duplicate of #4", "4");
    await t.close("3", "the same crash", "2");
    expect(calls).toEqual([
      ["issue", "edit", "9", "--add-label", "ready", "--remove-label", "plan", "--remove-label", "waiting", "--remove-label", "next", "--remove-label", "later", "--remove-label", "wont-do"],
      ["issue", "comment", "9", "--body", "queued to build"],
      ["issue", "edit", "12", "--add-label", "plan", "--remove-label", "ready", "--remove-label", "waiting", "--remove-label", "next", "--remove-label", "later", "--remove-label", "wont-do"],
      ["issue", "comment", "12", "--body", "queued to plan"],
      ["issue", "edit", "7", "--remove-label", "ready", "--remove-label", "plan", "--remove-label", "waiting", "--remove-label", "next"],
      ["issue", "comment", "7", "--body", "taken off"],
      ["issue", "edit", "8", "--add-label", "later", "--remove-label", "ready", "--remove-label", "plan", "--remove-label", "waiting", "--remove-label", "next", "--remove-label", "wont-do"],
      ["issue", "comment", "8", "--body", "later"],
      ["issue", "edit", "6", "--add-label", "wont-do", "--remove-label", "ready", "--remove-label", "plan", "--remove-label", "waiting", "--remove-label", "next", "--remove-label", "later"],
      ["issue", "comment", "6", "--body", "won't do"],
      ["issue", "close", "5", "--reason", "not planned", "--comment", "a duplicate of #4"],
      ["issue", "close", "3", "--reason", "not planned", "--comment", "the same crash\n\nDuplicate of #2."],
    ]);
  });

  it("closes the owner's task as completed with the note, and takes one label off, commenting only when told to", async () => {
    const calls: string[][] = [];
    const t = (comments: boolean) => new GithubTracker("/tmp/widgets", () => LABELS, () => comments, async (args) => (calls.push(args), { code: 0, stdout: "", stderr: "" }));
    await t(false).complete("12", "done from the inbox");
    await t(false).unlabel("12", "Human Task", "not mine");
    await t(true).unlabel("13", "human task", "not mine either");
    expect(calls).toEqual([
      ["issue", "close", "12", "--reason", "completed", "--comment", "done from the inbox"],
      ["issue", "edit", "12", "--remove-label", "Human Task"],
      ["issue", "edit", "13", "--remove-label", "human task"],
      ["issue", "comment", "13", "--body", "not mine either"],
    ]);
  });

  it("files a new issue with no label, and reads its number off the address gh prints", async () => {
    const { t, calls } = tracker({ stdout: "https://github.com/acme/widgets/issues/12\n" });
    expect(await t.create("Pause the exam timer when the tab is hidden", "Done when: it pauses.")).toEqual({ id: "12", title: "Pause the exam timer when the tab is hidden", body: "Done when: it pauses.", url: "https://github.com/acme/widgets/issues/12", labels: [] });
    expect(calls).toEqual([["issue", "create", "--title", "Pause the exam timer when the tab is hidden", "--body", "Done when: it pauses."]]);
    await expect(tracker({ stdout: "" }).t.create("x", "")).rejects.toThrow(/no issue address/);
  });

  it("comments on any issue, whether issue comments are on or off, and never on an id that is not a number", async () => {
    const { t, calls } = tracker({});
    await t.comment("12", "Filed #31 for the part this leaves out.");
    expect(calls).toEqual([["issue", "comment", "12", "--body", "Filed #31 for the part this leaves out."]]);
    await expect(t.comment("ENG-12", "x")).rejects.toThrow("an issue is a number");
    expect(calls).toHaveLength(1);
  });

  it("searches issues in any state, newest first, saying when a closed one closed", async () => {
    const found = [
      { number: 7, title: "Bump vite to 8.2", state: "CLOSED", closedAt: "2026-10-02T09:00:00Z", labels: [{ name: "dependencies" }], url: "https://github.com/acme/widgets/issues/7", body: "Done." },
      { number: 31, title: "Bump vite to 8.3", state: "OPEN", closedAt: null, labels: [], url: "https://github.com/acme/widgets/issues/31", body: null },
    ];
    const { t, calls } = tracker({ stdout: JSON.stringify(found) });
    expect(await t.search("bump vite", 20)).toEqual([
      { id: "31", title: "Bump vite to 8.3", body: "", url: "https://github.com/acme/widgets/issues/31", labels: [], closed: false, closedAt: null },
      { id: "7", title: "Bump vite to 8.2", body: "Done.", url: "https://github.com/acme/widgets/issues/7", labels: ["dependencies"], closed: true, closedAt: Date.parse("2026-10-02T09:00:00Z") },
    ]);
    expect(calls).toEqual([["issue", "list", "--search", "bump vite", "--state", "all", "--limit", "20", "--json", "number,title,state,closedAt,labels,url,body"]]);
  });

  it("reads an issue's comments, oldest first, cut as Linear's are", async () => {
    const comments = [
      { author: { login: "sam" }, body: "Second.", createdAt: "2026-10-03T10:00:00Z" },
      { author: null, body: " First. ", createdAt: "2026-10-01T10:00:00Z" },
    ];
    const { t, calls } = tracker({ stdout: JSON.stringify({ comments }) });
    expect(await t.comments("12")).toBe("someone, 2026-10-01:\nFirst.\n\nsam, 2026-10-03:\nSecond.");
    expect(calls).toEqual([["issue", "view", "12", "--json", "comments"]]);
    expect(await tracker({ stdout: JSON.stringify({ comments: [] }) }).t.comments("12")).toBe("(no comments)");
    const many = Array.from({ length: 25 }, (_, i) => ({ author: { login: "sam" }, body: `note ${i}`, createdAt: `2026-10-${String(i + 1).padStart(2, "0")}T10:00:00Z` }));
    const cut = await tracker({ stdout: JSON.stringify({ comments: many }) }).t.comments("12");
    expect(cut.startsWith("(5 older comments left out)\n\nsam, 2026-10-06:\nnote 5")).toBe(true);
  });

  it("lists the next list by its label, oldest first, and leaves the rank to the board", async () => {
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => {
      calls.push(args);
      return { code: 0, stdout: queues({ next: [12, 3].map((number) => queued(number, "next")) }), stderr: "" };
    });
    expect((await t.next()).map((i) => i.id)).toEqual(["3", "12"]);
    expect(calls[0]).toContain("next=next");
  });

  it("marks GitHub's own troubles as errors to expect, a held-back call as a quiet one, and leaves any other failure as it was", async () => {
    const failing = async (stderr: string) => tracker({ code: 1, stderr }).t.ready().catch((e: Error) => e);
    const limited = await failing("HTTP 403: API rate limit exceeded for user ID 1234.");
    expect([(limited as Error).message, isExpected(limited), isQuiet(limited)]).toEqual(["gh api graphql: HTTP 403: API rate limit exceeded for user ID 1234.", true, false]);
    const away = await failing("error connecting to api.github.com");
    expect([isExpected(away), isQuiet(away)]).toEqual([true, false]);
    const paused = await failing("GitHub calls are paused until 14:10: the API rate limit of github.com was reached");
    expect([isExpected(paused), isQuiet(paused)]).toEqual([true, true]);
    const other = await failing("GraphQL: Could not resolve to a Repository");
    expect([isExpected(other), isQuiet(other)]).toEqual([false, false]);
    const pr = await host({ code: 1, stderr: "GitHub calls are paused: github.com cannot be reached, trying again shortly" }).t.pr(41).catch((e: Error) => e);
    expect([(pr as Error).message.startsWith("gh pr view: GitHub calls are paused"), isQuiet(pr)]).toEqual([true, true]);
  });

  it("reads an answer as JSON, and an empty one or one that is not JSON as a failed read to expect, named after its call", () => {
    expect(answer<{ data: number[] }>("gh api graphql", ' {"data": [1, 2]}\n')).toEqual({ data: [1, 2] });
    expect(answer("gh pr list", "[]")).toEqual([]);
    expect(answer("gh api", "null")).toBeNull();
    const read = (text: string) => {
      try {
        return answer("gh api graphql", text);
      } catch (e) {
        return e;
      }
    };
    for (const [text, message] of [
      ["", "gh api graphql: an empty answer"],
      [" \n", "gh api graphql: an empty answer"],
      ['{"data": {"repository"', "gh api graphql: an answer that is not JSON"],
      ["<html>Bad gateway</html>", "gh api graphql: an answer that is not JSON"],
    ] as const) {
      const e = read(text);
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(SyntaxError);
      expect([(e as Error).message, isExpected(e), isQuiet(e)]).toEqual([message, true, false]);
    }
  });

  it("reads a gh that ended well with nothing to say as a failed read of the queues, and asks again at the next read", async () => {
    let stdout = "";
    const calls: string[][] = [];
    const t = new GithubTracker("/tmp/widgets", () => LABELS, () => false, async (args) => (calls.push(args), { code: 0, stdout, stderr: "" }));
    const empty = await t.ready().catch((e: Error) => e);
    expect([(empty as Error).message, isExpected(empty), isQuiet(empty)]).toEqual(["gh api graphql: an empty answer", true, false]);
    stdout = queues({ ready: [queued(4, "ready")] }).slice(0, 40);
    const cut = await t.toPlan().catch((e: Error) => e);
    expect([(cut as Error).message, isExpected(cut)]).toEqual(["gh api graphql: an answer that is not JSON", true]);
    // Nothing of a failed read is kept: the next one asks GitHub again.
    stdout = queues({ ready: [queued(4, "ready")] });
    expect((await t.ready()).map((i) => i.id)).toEqual(["4"]);
    expect(calls).toHaveLength(3);
  });

  it("reads an empty answer about an issue, a pull request or the base branch as a failed read too", async () => {
    const failing = async (read: Promise<unknown>) => ((await read.catch((e: Error) => e)) as Error).message;
    expect(await failing(tracker({}).t.issue("7"))).toBe("gh issue view: an empty answer");
    expect(await failing(tracker({}).t.open())).toBe("gh issue list: an empty answer");
    expect(await failing(host({}).t.pr(41))).toBe("gh pr view: an empty answer");
    expect(await failing(host({}).t.prForBranch("shogun/7"))).toBe("gh pr list: an empty answer");
    expect(await failing(host({}).t.baseChecks("main"))).toBe("gh api repos/{owner}/{repo}/commits/main: an empty answer");
  });

  it("never keeps an empty answer with its ETag: a 304 after it would have nothing to hand back", async () => {
    const answers = ['HTTP/2.0 200 OK\nEtag: "a1"\n\n', 'HTTP/2.0 200 OK\nEtag: "a2"\n\n3\n'];
    const calls: string[][] = [];
    const t = new GithubCodeHost("/tmp/widgets", () => "hold", async (args) => {
      calls.push(args);
      return { code: 0, stdout: args[0] === "pr" ? JSON.stringify({ baseRefName: "main" }) : answers.shift()!, stderr: "" };
    });
    expect(await t.behind(41, "1f3a9c0")).toBe(false);
    expect(await t.behind(41, "1f3a9c0")).toBe(true);
    // The second read carried no ETag of the empty answer.
    expect(calls.filter((c) => c[0] === "api").map((c) => c.includes("-H"))).toEqual([false, false]);
  });

  it("takes an issue off both queues when a run claims it", async () => {
    const { t, calls } = tracker({});
    await t.claim("9", "started");
    expect(calls).toEqual([["issue", "edit", "9", "--add-label", "working", "--remove-label", "ready", "--remove-label", "plan", "--remove-label", "review"]]);
  });
});
