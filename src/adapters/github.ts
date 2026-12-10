// GitHub through the `gh` CLI, so there is no token to create: whoever is logged in to `gh` is who
// shogun-flow acts as. Two adapters: GitHub Issues as the tracker (an issue is ready when it
// carries the ready label), and GitHub as the code host of every setup's pull requests.
import type { BaseChecks, Checks, CodeHost, DeployJob, DeployRun, Issue, MergeMethod, PrState, Tracker } from "../core/types.ts";
import { commentsText } from "./comments.ts";
import { exec, type ExecResult } from "./exec.ts";

export interface GithubLabels {
  ready: string;
  plan: string;
  working: string;
  review: string;
  /** A parked issue carries it, off both queues, until its probe clears. */
  waiting: string;
  /** The "next" list, pulled into the queue as it empties. */
  next: string;
  /** The product manager's accepted moves: a later batch, and not to be done. */
  later: string;
  wontDo: string;
}

interface RollupItem {
  status?: string;
  conclusion?: string | null;
  state?: string;
  /** A check run's name. */
  name?: string;
  /** A commit status's name. */
  context?: string;
}

const RED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
/** A workflow run's statuses while it waits for a runner or runs (never one waiting on a person's approval). */
const UNDERWAY = new Set(["queued", "in_progress", "requested", "pending"]);
const DEPLOY_COMMIT_MARGIN_MS = 5 * 60_000;

const isRed = (i: RollupItem) => RED.has(i.conclusion ?? "") || RED.has(i.state ?? "");

/** One verdict for a pull request's checks (check runs and commit statuses alike). */
export function rollup(items: RollupItem[]): Checks {
  if (!items.length) return "none";
  if (items.some(isRed)) return "red";
  if (items.some((i) => (i.status !== undefined && i.status !== "COMPLETED") || i.state === "PENDING" || i.state === "EXPECTED")) return "pending";
  return "green";
}

/** The names of the checks that finished, whatever their verdict, each once. */
export function doneNames(items: RollupItem[]): string[] {
  const done = (i: RollupItem) => (i.status !== undefined ? i.status === "COMPLETED" : i.state !== "PENDING" && i.state !== "EXPECTED");
  return [...new Set(items.filter(done).map((i) => i.name ?? i.context ?? "").filter(Boolean))];
}

/** The names of the checks that fail, each once. */
export function failedNames(items: RollupItem[]): string[] {
  return [...new Set(items.filter(isRed).map((i) => i.name ?? i.context ?? "").filter(Boolean))];
}

/** The workflow run and the job an Actions check run's address names (`…/actions/runs/<run>/job/<job>`); null for any other. */
export function actionsIds(url: string): { run: number; job: number } | null {
  const m = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(url);
  return m ? { run: Number(m[1]), job: Number(m[2]) } : null;
}

/** Whether a step sets the runner up (the job's own setup, a checkout, a toolchain, installing tools or browsers) rather than testing anything. */
export function isSetupStep(name: string): boolean {
  return /^(set up|setup|checkout)\b/i.test(name) || /^run actions\/(checkout|setup-[\w-]+|cache|download-artifact)\b/i.test(name) || /\b(playwright install|install-deps|apt(-get)? install)\b/i.test(name) || /^install\b.*\b(browsers?|chrom(e|ium)|firefox|playwright|tools?|cli)\b/i.test(name);
}

/** The REST API says `completed` and `failure` where the pull request's rollup says `COMPLETED` and `FAILURE`. */
const upper = (s: string | null | undefined) => (s == null ? s : s.toUpperCase());

interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  url: string;
  labels: Array<{ name: string }>;
  state?: string;
}

function toIssue(i: GhIssue): Issue {
  return { id: String(i.number), title: i.title, body: i.body ?? "", url: i.url, labels: i.labels.map((l) => l.name), ...(i.state ? { closed: i.state !== "OPEN" } : {}) };
}

const ISSUE_FIELDS = "number,title,body,url,labels,state";

interface GhLinked {
  number: number;
  state: string;
  repository: { nameWithOwner: string };
}

/** The repository, with each ready issue under the alias `i<number>`. */
type GhDependencies = { nameWithOwner: string } & Record<string, { blockedBy: { nodes: GhLinked[] }; subIssues: { nodes: GhLinked[] } } | string | null>;

/** Issues per dependency query: GitHub refuses a query that asks too much at once. */
const DEPENDENCY_CHUNK = 50;

type Run = (args: string[], cwd: string) => Promise<ExecResult>;

const ghRun: Run = (args, cwd) => exec("gh", args, cwd);

/** `gh` in the repository, throwing with its reason when it fails. */
class Gh {
  constructor(
    protected repo: string,
    protected run: Run,
  ) {}

  protected async gh(args: string[]): Promise<string> {
    const r = await this.run(args, this.repo);
    if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.stderr.trim().slice(0, 300)}`);
    return r.stdout;
  }

  /** Creates the labels that are missing; an existing one keeps its colour and description. */
  protected async labelsMissing(wanted: Array<[string, string, string]>): Promise<string[]> {
    const existing = new Set((JSON.parse(await this.gh(["label", "list", "--limit", "200", "--json", "name"])) as Array<{ name: string }>).map((x) => x.name));
    const made: string[] = [];
    for (const [name, color, description] of wanted) {
      if (existing.has(name)) continue;
      await this.gh(["label", "create", name, "--color", color, "--description", description]);
      made.push(name);
    }
    return made;
  }
}

export class GithubTracker extends Gh implements Tracker {
  readonly kind = "github";

  constructor(
    repo: string,
    private labels: () => GithubLabels,
    private commentsOn: () => boolean,
    run: Run = ghRun,
  ) {
    super(repo, run);
  }

  async setup(): Promise<string[]> {
    const l = this.labels();
    return this.labelsMissing([
      [l.ready, "00E1FF", "Ready for an agent: shogun-flow starts a run on it"],
      [l.plan, "B4F0FF", "Rough: a planner writes it up for a builder, and the owner decides"],
      [l.working, "8C9EFF", "An agent is working on it"],
      [l.review, "FF2BD6", "Its pull request is waiting for review"],
      [l.waiting, "7FB2C2", "Parked: shogun-flow queues it again once what it waits for comes"],
      [l.next, "D8C8A0", "Lined up: shogun-flow pulls it into the queue as the queue empties"],
      [l.later, "3F6674", "Later: the product manager's move, accepted by the owner"],
      [l.wontDo, "3F6674", "Won't do: the product manager's move, accepted by the owner"],
    ]);
  }

  async ready(): Promise<Issue[]> {
    return this.withDependencies(await this.labelled(this.labels().ready));
  }

  /** Every open issue, oldest first, with what it waits for. The first 500: a backlog beyond that is audited in part. */
  async open(): Promise<Issue[]> {
    const out = await this.gh(["issue", "list", "--state", "open", "--limit", "500", "--json", ISSUE_FIELDS]);
    return this.withDependencies((JSON.parse(out) as GhIssue[]).map(toIssue).sort((a, b) => Number(a.id) - Number(b.id)));
  }

  /**
   * What each issue waits for, one GraphQL query per 50 issues: the open issues it is blocked by,
   * and its open sub-issues. One in another repository is named `owner/name#N`.
   */
  private async withDependencies(issues: Issue[]): Promise<Issue[]> {
    const out: Issue[] = [];
    for (let i = 0; i < issues.length; i += DEPENDENCY_CHUNK) out.push(...(await this.dependencies(issues.slice(i, i + DEPENDENCY_CHUNK))));
    return out;
  }

  private async dependencies(issues: Issue[]): Promise<Issue[]> {
    const node = "nodes { number state repository { nameWithOwner } }";
    const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner ${issues
      .map((i) => `i${i.id}: issue(number: ${i.id}) { blockedBy(first: 50) { ${node} } subIssues(first: 100) { ${node} } }`)
      .join(" ")} } }`;
    const out = JSON.parse(await this.gh(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${query}`])) as { data?: { repository?: GhDependencies | null } };
    const repo = out.data?.repository;
    if (!repo) throw new Error("gh api graphql: the repository's issue dependencies did not come back");
    const open = (nodes: GhLinked[]) => nodes.filter((n) => n.state === "OPEN").map((n) => (n.repository.nameWithOwner === repo.nameWithOwner ? String(n.number) : `${n.repository.nameWithOwner}#${n.number}`));
    return issues.map((i) => {
      const deps = repo[`i${i.id}`];
      return deps && typeof deps === "object" ? { ...i, blockedBy: open(deps.blockedBy.nodes), openChildren: open(deps.subIssues.nodes) } : i;
    });
  }

  async toPlan(): Promise<Issue[]> {
    return this.labelled(this.labels().plan);
  }

  /** Oldest first: the owner's rank on the board orders them, not the tracker. */
  async next(): Promise<Issue[]> {
    return this.labelled(this.labels().next);
  }

  async working(): Promise<string[]> {
    return (await this.labelled(this.labels().working)).map((i) => i.id);
  }

  private async labelled(label: string): Promise<Issue[]> {
    const out = await this.gh(["issue", "list", "--state", "open", "--label", label, "--limit", "50", "--json", ISSUE_FIELDS]);
    return (JSON.parse(out) as GhIssue[]).map(toIssue).sort((a, b) => Number(a.id) - Number(b.id));
  }

  async issue(id: string): Promise<Issue | null> {
    if (!/^\d+$/.test(id)) return null;
    const r = await this.run(["issue", "view", id, "--json", ISSUE_FIELDS], this.repo);
    return r.code === 0 ? toIssue(JSON.parse(r.stdout) as GhIssue) : null;
  }

  /** The issue's comments for `shogun-issue view`, as `commentsText` cuts them. */
  async comments(issue: string): Promise<string> {
    if (!/^\d+$/.test(issue)) throw new Error(`there is no issue ${issue} on GitHub: an issue is a number`);
    const { comments } = JSON.parse(await this.gh(["issue", "view", issue, "--json", "comments"])) as { comments: Array<{ author: { login: string } | null; body: string; createdAt: string }> | null };
    return commentsText((comments ?? []).map((c) => ({ author: c.author?.login ?? null, createdAt: c.createdAt, body: c.body })));
  }

  /** A comment on any issue of the repository, posted whatever `tracker.comment` says: a run asked for it. */
  async comment(issue: string, body: string): Promise<void> {
    if (!/^\d+$/.test(issue)) throw new Error(`there is no issue ${issue} on GitHub: an issue is a number`);
    await this.gh(["issue", "comment", issue, "--body", body]);
  }

  /** Issues in any state that GitHub's search matches the words to (titles and bodies), newest first. */
  async search(words: string, limit: number): Promise<Issue[]> {
    const out = await this.gh(["issue", "list", "--search", words, "--state", "all", "--limit", String(limit), "--json", "number,title,state,closedAt,labels,url,body"]);
    return (JSON.parse(out) as Array<GhIssue & { closedAt: string | null }>)
      .map((i) => ({ ...toIssue(i), closedAt: i.state !== "OPEN" && i.closedAt ? Date.parse(i.closedAt) : null }))
      .sort((a, b) => Number(b.id) - Number(a.id));
  }

  /** `comment`: the note goes on the issue even when comments are off. */
  private async relabel(issue: string, add: string | null, remove: string[], note: string, comment = false): Promise<void> {
    const args = ["issue", "edit", issue];
    if (add) args.push("--add-label", add);
    for (const r of remove) args.push("--remove-label", r);
    await this.gh(args);
    if (comment || this.commentsOn()) await this.gh(["issue", "comment", issue, "--body", note]);
  }

  async claim(issue: string, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, l.working, [l.ready, l.plan, l.review], note);
  }

  async markReady(issue: string, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, l.ready, [l.plan], note);
  }

  /** To build: the ready label, without the plan label. To plan: the plan label, without the ready label, so it is planned and not built. Off: neither. Either way the issue leaves the next list. */
  async mark(issue: string, as: "ready" | "plan" | "off" | "waiting" | "next" | "later" | "wont-do", note: string): Promise<void> {
    const l = this.labels();
    if (as === "next") return this.relabel(issue, l.next, [l.ready, l.plan, l.waiting, l.later, l.wontDo], note);
    if (as === "ready") await this.relabel(issue, l.ready, [l.plan, l.waiting, l.next, l.later, l.wontDo], note);
    else if (as === "plan") await this.relabel(issue, l.plan, [l.ready, l.waiting, l.next, l.later, l.wontDo], note);
    else if (as === "waiting") await this.relabel(issue, l.waiting, [l.ready, l.plan, l.next], note);
    else if (as === "later") await this.relabel(issue, l.later, [l.ready, l.plan, l.waiting, l.next, l.wontDo], note);
    else if (as === "wont-do") await this.relabel(issue, l.wontDo, [l.ready, l.plan, l.waiting, l.next, l.later], note);
    else await this.relabel(issue, null, [l.ready, l.plan, l.waiting, l.next], note);
  }

  /** Filed with no label: `gh issue create` prints the new issue's address, its number at the end. */
  async create(title: string, body: string): Promise<Issue> {
    const url = (await this.gh(["issue", "create", "--title", title, "--body", body])).trim().split("\n").pop()!.trim();
    const number = url.match(/\/issues\/(\d+)$/)?.[1];
    if (!number) throw new Error(`gh issue create: no issue address in its answer`);
    return { id: number, title, body, url, labels: [] };
  }

  /** Closed as not planned, the note as its comment, naming the original of a duplicate when the note does not. */
  async close(issue: string, note: string, of?: string): Promise<void> {
    const named = !of || new RegExp(`#${of}\\b`).test(note);
    await this.gh(["issue", "close", issue, "--reason", "not planned", "--comment", named ? note : `${note}\n\nDuplicate of #${of}.`]);
  }

  /** Closed as completed, the note as its comment: the owner did the task. */
  async complete(issue: string, note: string): Promise<void> {
    await this.gh(["issue", "close", issue, "--reason", "completed", "--comment", note]);
  }

  /** The label on the issue, made first when the repository has none of that name; the note as its comment. */
  async label(issue: string, label: string, note: string): Promise<void> {
    await this.labelsMissing([[label, "E6FBFF", "Yours: no agent takes it"]]).catch(() => []);
    await this.relabel(issue, label, [], note, true);
  }

  async unlabel(issue: string, label: string, note: string): Promise<void> {
    await this.relabel(issue, null, [label], note);
  }

  /** A parked issue's probe: an issue in any repository the login can read. */
  async issueState(repo: string, number: number): Promise<"open" | "closed" | null> {
    const out = await this.gh(["api", `repos/${repo}/issues/${number}`, "--jq", ".state"]).catch(() => null);
    return out == null ? null : out.trim() === "closed" ? "closed" : "open";
  }

  /** A parked issue's probe: a pull request in any repository the login can read. */
  async prState(repo: string, number: number): Promise<"open" | "closed" | "merged" | null> {
    const out = await this.gh(["api", `repos/${repo}/pulls/${number}`, "--jq", "[.state, (.merged // false)] | @tsv"]).catch(() => null);
    if (out == null) return null;
    const [state, merged] = out.trim().split("\t");
    return merged === "true" ? "merged" : state === "closed" ? "closed" : "open";
  }

  async handOver(issue: string, _pr: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, l.review, [l.ready, l.working], note);
  }

  async release(issue: string, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, null, [l.ready, l.working], note);
  }

  async merged(issue: string, _pr: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, null, [l.ready, l.working, l.review], note);
  }

  /** Reopened when it was closed, off both queues, and the note always said: the owner asked for the revert. */
  async reopen(issue: string, note: string): Promise<void> {
    const l = this.labels();
    const { state } = JSON.parse(await this.gh(["issue", "view", issue, "--json", "state"])) as { state: string };
    if (state !== "OPEN") await this.gh(["issue", "reopen", issue]);
    await this.relabel(issue, null, [l.ready, l.plan, l.working, l.review], note, true);
  }
}

/** How long what `checksExpected` found is kept: workflows change rarely. */
const EXPECTED_MS = 10 * 60_000;

/** A workflow file that runs on pull requests. */
export function onPullRequests(workflow: string): boolean {
  return /\bpull_request(_target)?\b/.test(workflow);
}

export class GithubCodeHost extends Gh implements CodeHost {
  readonly kind = "github";
  private expected: { at: number; value: boolean } | null = null;

  constructor(
    repo: string,
    /** A pull request carrying it is never merged by the daemon. */
    private holdLabel: () => string,
    run: Run = ghRun,
  ) {
    super(repo, run);
  }

  async repoInfo(): Promise<{ slug: string; baseBranch: string }> {
    const r = JSON.parse(await this.gh(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"])) as { nameWithOwner: string; defaultBranchRef: { name: string } | null };
    return { slug: r.nameWithOwner, baseBranch: r.defaultBranchRef?.name || "main" };
  }

  async setup(): Promise<string[]> {
    return this.labelsMissing([[this.holdLabel(), "FFB454", "On a pull request: shogun-flow does not merge it on its own"]]);
  }

  async prForBranch(branch: string): Promise<number | null> {
    const out = await this.gh(["pr", "list", "--head", branch, "--state", "all", "--limit", "1", "--json", "number"]);
    return (JSON.parse(out) as Array<{ number: number }>)[0]?.number ?? null;
  }

  async pr(number: number): Promise<PrState | null> {
    const r = await this.run(["pr", "view", String(number), "--json", "number,url,state,mergedAt,statusCheckRollup,headRefName,headRefOid,mergeable,isDraft,labels,files,changedFiles,commits"], this.repo);
    if (r.code !== 0) {
      if (/Could not resolve to a PullRequest|\bHTTP 404\b/i.test(r.stderr)) return null;
      throw new Error(`gh pr view: ${r.stderr.trim().slice(0, 300)}`);
    }
    const pr = JSON.parse(r.stdout) as { number: number; url: string; state: string; mergedAt: string | null; statusCheckRollup: RollupItem[] | null; headRefName: string; headRefOid: string; mergeable: string; isDraft?: boolean; labels: Array<{ name: string }> | null; files: Array<{ path: string }> | null; changedFiles: number; commits?: Array<{ oid: string; committedDate: string }> };
    const files = (pr.files ?? []).map((f) => f.path);
    let checks = rollup(pr.statusCheckRollup ?? []);
    if (checks === "green" && pr.state === "OPEN" && (await this.runsUnderway(pr.headRefOid))) checks = "pending";
    const headDate = pr.commits?.findLast((commit) => commit.oid === pr.headRefOid)?.committedDate;
    return {
      number: pr.number,
      url: pr.url,
      state: pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : "open",
      checks,
      failed: failedNames(pr.statusCheckRollup ?? []),
      mergedAt: pr.mergedAt ? Date.parse(pr.mergedAt) : null,
      branch: pr.headRefName,
      head: pr.headRefOid,
      headAt: headDate ? Date.parse(headDate) : null,
      mergeable: pr.mergeable === "MERGEABLE" ? true : pr.mergeable === "CONFLICTING" ? false : null,
      held: (pr.labels ?? []).some((l) => l.name === this.holdLabel()),
      draft: pr.isDraft === true,
      // gh lists the first 100 files; a longer diff is not known whole.
      files: files.length >= pr.changedFiles ? files : null,
    };
  }

  /**
   * Whether a workflow run at the commit is queued or running: one that waits for a runner has no
   * check yet, so a rollup of what already finished is not the whole story. A failed read says no.
   */
  private async runsUnderway(sha: string): Promise<boolean> {
    const out = await this.run(["run", "list", "--commit", sha, "--limit", "50", "--json", "status"], this.repo);
    if (out.code !== 0) return false;
    let rows: unknown;
    try {
      rows = JSON.parse(out.stdout || "[]");
    } catch {
      return false;
    }
    return Array.isArray(rows) && rows.some((r: { status?: string }) => UNDERWAY.has(r?.status ?? ""));
  }

  async merge(pr: number, method: MergeMethod, head: string): Promise<void> {
    await this.gh(["pr", "merge", String(pr), `--${method}`, "--match-head-commit", head]);
  }

  async readyForReview(pr: number): Promise<void> {
    await this.gh(["pr", "ready", String(pr)]);
  }

  async updateBranch(pr: number, head: string): Promise<void> {
    await this.gh(["api", "--method", "PUT", `repos/{owner}/{repo}/pulls/${pr}/update-branch`, "-f", `expected_head_sha=${head}`]);
  }

  /** The base branch's head, its check runs and its commit statuses there, as one rollup. */
  async baseChecks(base: string, deployWorkflow: string | null = null): Promise<BaseChecks> {
    const commit = JSON.parse(await this.gh(["api", `repos/{owner}/{repo}/commits/${encodeURIComponent(base)}`, "--jq", "{sha, html_url}"])) as { sha: string; html_url: string };
    const items = await this.testingChecks(await this.checkItems(commit.sha), commit.sha, deployWorkflow);
    return { head: commit.sha, checks: rollup(items), failed: failedNames(items), done: doneNames(items), url: commit.html_url };
  }

  /**
   * The checks that test the code: those of the deploy workflow's runs at the commit are the deploy
   * card's, and a job that failed in a setup step (installing tools or browsers) ran no test. What
   * cannot be read stays in, so a base that is red is still found red.
   */
  private async testingChecks(items: Array<RollupItem & { id?: number; url?: string }>, sha: string, deployWorkflow: string | null): Promise<RollupItem[]> {
    const red = items.filter((i) => isRed(i) && i.url && actionsIds(i.url));
    if (!red.length) return items;
    const deploys = new Set<number>();
    if (deployWorkflow) {
      const out = await this.run(["run", "list", "--workflow", deployWorkflow, "--commit", sha, "--limit", "30", "--json", "databaseId"], this.repo);
      if (out.code === 0) for (const r of JSON.parse(out.stdout || "[]") as Array<{ databaseId: number }>) deploys.add(r.databaseId);
    }
    const left = new Set<RollupItem>();
    for (const i of red) {
      const ids = actionsIds(i.url!)!;
      if (deploys.has(ids.run) || (await this.failedInSetup(ids.job))) left.add(i);
    }
    return items.filter((i) => !left.has(i));
  }

  /** Whether the job's first failing step is one that sets the runner up. */
  private async failedInSetup(job: number): Promise<boolean> {
    const out = await this.run(["api", `repos/{owner}/{repo}/actions/jobs/${job}`, "--jq", "[.steps[]? | {name, conclusion}]"], this.repo);
    if (out.code !== 0) return false;
    const steps = JSON.parse(out.stdout || "[]") as Array<{ name: string; conclusion: string | null }>;
    const failed = steps.find((s) => s.conclusion != null && s.conclusion !== "success" && s.conclusion !== "skipped" && s.conclusion !== "neutral");
    return !!failed && isSetupStep(failed.name);
  }

  /** A commit's check runs and statuses, in the rollup's terms. */
  private async checkItems(sha: string): Promise<Array<RollupItem & { id?: number; url?: string }>> {
    const runs = JSON.parse(await this.gh(["api", `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, "--jq", "[.check_runs[] | {id, name, status, conclusion, details_url}]"])) as Array<{ id: number; name: string; status: string; conclusion: string | null; details_url?: string | null }>;
    const statuses = JSON.parse(await this.gh(["api", `repos/{owner}/{repo}/commits/${sha}/status`, "--jq", "[.statuses[] | {context, state}]"])) as Array<{ context: string; state: string }>;
    return [...runs.map((r) => ({ id: r.id, name: r.name, status: upper(r.status)!, conclusion: upper(r.conclusion), ...(r.details_url ? { url: r.details_url } : {}) })), ...statuses.map((s) => ({ context: s.context, state: upper(s.state)! }))];
  }

  /** The deploy workflow's runs on the base branch since `since`, newest first: `gh run list` on the workflow, the 30 latest. */
  async deploys(workflow: string, base: string, since: number): Promise<DeployRun[]> {
    const out = await this.gh(["run", "list", "--workflow", workflow, "--branch", base, "--limit", "30", "--json", "databaseId,name,status,conclusion,headSha,createdAt,startedAt,updatedAt,url"]);
    return parseDeploys(out).filter((r) => r.startedAt >= since);
  }

  /** The base branch's commits around `since` that carry the commit status `context`, one deploy each: the commits first, then each one's statuses. */
  async deployStatuses(context: string, base: string, since: number): Promise<DeployRun[]> {
    const commits = JSON.parse(await this.gh(["api", `repos/{owner}/{repo}/commits?sha=${encodeURIComponent(base)}&since=${new Date(since - DEPLOY_COMMIT_MARGIN_MS).toISOString()}&per_page=30`, "--jq", "[.[] | {sha, html_url}]"])) as Array<{ sha: string; html_url: string }>;
    const runs: DeployRun[] = [];
    for (const commit of commits) {
      const statuses = await this.gh(["api", `repos/{owner}/{repo}/commits/${commit.sha}/statuses?per_page=100`, "--jq", "[.[] | {id, state, context, target_url, created_at}]"]);
      const run = parseStatusDeploys(commit, statuses, context);
      if (run && run.startedAt >= since) runs.push(run);
    }
    return runs;
  }

  /** A workflow run's jobs and their conclusions, in lower case. */
  async deployJobs(runId: number): Promise<DeployJob[]> {
    const rows = JSON.parse(await this.gh(["run", "view", String(runId), "--json", "jobs", "--jq", "[.jobs[] | {name, conclusion}]"]) || "[]") as Array<{ name: string; conclusion: string | null }>;
    return rows.map((j) => ({ name: j.name, conclusion: j.conclusion ? j.conclusion.toLowerCase() : null }));
  }

  /** Starts a workflow run again: all of its jobs, or only those that failed. */
  async rerunWorkflow(runId: number, failedOnly = false): Promise<void> {
    await this.gh(["run", "rerun", String(runId), ...(failedOnly ? ["--failed"] : [])]);
  }

  /** Asks for each failing check run at the pull request's head again; a commit status cannot be asked for. */
  async rerunChecks(pr: number): Promise<void> {
    const { headRefOid } = JSON.parse(await this.gh(["pr", "view", String(pr), "--json", "headRefOid"])) as { headRefOid: string };
    const failed = (await this.checkItems(headRefOid)).filter((i) => isRed(i) && i.id != null);
    if (!failed.length) throw new Error(`pull request #${pr} has no failing check run to run again`);
    for (const i of failed) await this.gh(["api", "--method", "POST", `repos/{owner}/{repo}/check-runs/${i.id}/rerequest`]);
  }

  async behind(pr: number, head: string): Promise<boolean> {
    const { baseRefName } = JSON.parse(await this.gh(["pr", "view", String(pr), "--json", "baseRefName"])) as { baseRefName: string };
    const by = await this.gh(["api", `repos/{owner}/{repo}/compare/${encodeURIComponent(baseRefName)}...${head}`, "--jq", ".behind_by"]);
    return Number(by.trim()) > 0;
  }

  /** GitHub's own revert (the button on a merged pull request): a branch from the base with the merge or squash commit reverted. A revert that conflicts is refused, never forced. */
  async revert(pr: number): Promise<{ number: number; url: string; branch: string }> {
    const info = JSON.parse(await this.gh(["pr", "view", String(pr), "--json", "id,title,state"])) as { id: string; title: string; state: string };
    if (info.state !== "MERGED") throw new Error(`pull request #${pr} is ${info.state.toLowerCase()}, not merged`);
    const query = "mutation($id: ID!, $title: String!, $body: String!) { revertPullRequest(input: { pullRequestId: $id, title: $title, body: $body }) { revertPullRequest { number url headRefName } } }";
    const body = `Reverts #${pr}. Opened from shogun-flow's board by the owner: it is never merged on its own.`;
    const out = JSON.parse(await this.gh(["api", "graphql", "-f", `query=${query}`, "-f", `id=${info.id}`, "-f", `title=Revert #${pr}: ${info.title}`, "-f", `body=${body}`])) as {
      data?: { revertPullRequest?: { revertPullRequest?: { number: number; url: string; headRefName: string } | null } | null };
    };
    const made = out.data?.revertPullRequest?.revertPullRequest;
    if (!made) throw new Error(`gh api graphql: GitHub did not open a revert of #${pr}`);
    return { number: made.number, url: made.url, branch: made.headRefName };
  }

  /** Checks on recent pull requests, a PR workflow, or required checks on the base branch. */
  async checksExpected(): Promise<boolean> {
    if (this.expected && Date.now() - this.expected.at < EXPECTED_MS) return this.expected.value;
    const recent = JSON.parse(await this.gh(["pr", "list", "--state", "all", "--limit", "10", "--json", "statusCheckRollup"])) as Array<{ statusCheckRollup: RollupItem[] | null }>;
    const value = recent.some((p) => (p.statusCheckRollup ?? []).length > 0) || (await this.prWorkflows()) || (await this.requiredChecks());
    this.expected = { at: Date.now(), value };
    return value;
  }

  private async requiredChecks(): Promise<boolean> {
    const { baseBranch } = await this.repoInfo();
    const r = await this.run(["api", `repos/{owner}/{repo}/branches/${encodeURIComponent(baseBranch)}/protection/required_status_checks`], this.repo);
    if (r.code !== 0) {
      if (/not found|404/i.test(r.stderr)) return false;
      throw new Error(`gh api: ${r.stderr.trim().slice(0, 300)}`);
    }
    const required = JSON.parse(r.stdout) as { contexts?: string[]; checks?: unknown[] };
    return !!required.contexts?.length || !!required.checks?.length;
  }

  private async prWorkflows(): Promise<boolean> {
    const r = await this.run(["api", "repos/{owner}/{repo}/contents/.github/workflows", "--jq", '[.[] | select(.type == "file") | .path]'], this.repo);
    if (r.code !== 0) {
      if (/not found|404/i.test(r.stderr)) return false;
      throw new Error(`gh api: ${r.stderr.trim().slice(0, 300)}`);
    }
    for (const path of (JSON.parse(r.stdout) as string[]).filter((p) => /\.ya?ml$/.test(p))) {
      if (onPullRequests(await this.gh(["api", `repos/{owner}/{repo}/contents/${path}`, "-H", "Accept: application/vnd.github.raw"]))) return true;
    }
    return false;
  }

  async touched(pr: number, from: string, to: string): Promise<string[]> {
    const own = new Set(((JSON.parse(await this.gh(["pr", "view", String(pr), "--json", "files"])) as { files: Array<{ path: string }> | null }).files ?? []).map((f) => f.path));
    const changed = JSON.parse(await this.gh(["api", `repos/{owner}/{repo}/compare/${from}...${to}`, "--jq", "[.files[]?.filename]"])) as string[];
    return changed.filter((f) => own.has(f));
  }
}

/**
 * A commit's statuses of one context as a deploy: the earliest status is when it started (and its id the
 * deploy's, the same while it goes from pending to done), the latest says where it stands. Null when the
 * commit carries no status of that context.
 */
export function parseStatusDeploys(commit: { sha: string; html_url: string }, statusesJson: string, context: string): DeployRun | null {
  const rows = (JSON.parse(statusesJson || "[]") as Array<{ id: number; state: string; context: string; target_url?: string | null; created_at: string }>)
    .filter((s) => s.context === context)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return null;
  const pending = last.state === "pending";
  const conclusion: DeployRun["conclusion"] = pending ? null : last.state === "success" ? "success" : "failure";
  return {
    id: first.id,
    name: context,
    status: pending ? "in_progress" : "completed",
    conclusion,
    head: commit.sha,
    startedAt: Date.parse(first.created_at),
    finishedAt: pending ? null : Date.parse(last.created_at),
    url: last.target_url || commit.html_url,
  };
}

/** `gh run list --json …` as deploy runs: status and conclusion in lower case, the times as numbers; a row that is not a run is left out. */
export function parseDeploys(json: string): DeployRun[] {
  const rows = JSON.parse(json || "[]") as Array<{ databaseId: number; name: string; status: string; conclusion: string | null; headSha: string; createdAt: string; startedAt?: string; updatedAt: string; url: string }>;
  return rows
    .filter((r) => typeof r.databaseId === "number")
    .map((r) => {
      const status: DeployRun["status"] = r.status === "completed" ? "completed" : r.status === "in_progress" ? "in_progress" : "queued";
      const conclusion = status === "completed" ? ((r.conclusion?.toLowerCase() || "neutral") as DeployRun["conclusion"]) : null;
      return { id: r.databaseId, name: r.name, status, conclusion, head: r.headSha, startedAt: Date.parse(r.startedAt || r.createdAt), finishedAt: status === "completed" ? Date.parse(r.updatedAt) : null, url: r.url };
    });
}
