// GitHub through the `gh` CLI, so there is no token to create: whoever is logged in to `gh` is who
// shogun-flow acts as. Two adapters: GitHub Issues as the tracker (an issue is ready when it
// carries the ready label), and GitHub as the code host of every setup's pull requests.
import type { BaseChecks, Checks, CodeHost, DeployJob, DeployRun, Issue, MergeMethod, PrComment, PrState, Tracker } from "../core/types.ts";
import { commentsText } from "./comments.ts";
import { expected } from "../log.ts";
import type { ExecResult } from "./exec.ts";
import { ghRun, IdlePace, isPaused, readTrouble, splitResponse } from "./gh-backoff.ts";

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

/** The names of the checks that have not finished, each once. */
export function pendingNames(items: RollupItem[]): string[] {
  const waits = (i: RollupItem) => !isRed(i) && ((i.status !== undefined && i.status !== "COMPLETED") || i.state === "PENDING" || i.state === "EXPECTED");
  return [...new Set(items.filter(waits).map((i) => i.name ?? i.context ?? "").filter(Boolean))];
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

/** How long one read answers the same read again: a pass asks for the same lists and pull requests several times in a row. */
const PASS_MS = 5_000;
/** The answers `get` keeps with their ETags, the oldest dropped past this many. */
const ETAGS_MAX = 300;

/**
 * A failed call as an error. GitHub's own troubles (a rate limit, the host out of reach) are
 * expected: the log keeps one line of them, and nothing of a call held back while the calls are paused.
 */
function failed(what: string, stderr: string): Error {
  const text = stderr.trim().slice(0, 300);
  const e = new Error(`${what}: ${text}`);
  return isPaused(text) ? expected(e, true) : readTrouble(text, 0) ? expected(e) : e;
}

/** What a `gh` answer says, when it says anything: undefined for an empty one and for one that is not JSON. */
function parsed<T>(text: string): T | undefined {
  if (!text?.trim()) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/**
 * A `gh` answer as JSON. An empty one, or one that is not JSON (a `gh` cut short, a machine too
 * busy to hand its output over), is a failed read named after its call, and one to expect: the
 * next read asks again.
 */
export function answer<T>(what: string, text: string): T {
  const value = parsed<T>(text);
  if (value === undefined) throw expected(new Error(`${what}: ${text?.trim() ? "an answer that is not JSON" : "an empty answer"}`));
  return value;
}

interface PrTalk {
  comments?: Array<{ author?: { login?: string } | null; body?: string; createdAt?: string }> | null;
  reviews?: Array<{ author?: { login?: string } | null; body?: string; state?: string; submittedAt?: string }> | null;
}

/** A pull request's comments and the reviews that say something, as one conversation, oldest first, the last `limit`. */
export function prCommentsOf(talk: PrTalk, limit: number): PrComment[] {
  const time = (t: string | undefined) => (t && Number.isFinite(Date.parse(t)) ? Date.parse(t) : null);
  const all = [
    ...(talk.comments ?? []).map((c) => ({ by: c.author?.login ?? "someone", at: time(c.createdAt), text: c.body ?? "" })),
    ...(talk.reviews ?? []).map((r) => ({ by: `${r.author?.login ?? "someone"} (review${r.state ? `, ${r.state.toLowerCase().replace(/_/g, " ")}` : ""})`, at: time(r.submittedAt), text: r.body ?? "" })),
  ].filter((c) => c.text.trim());
  return all.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(-Math.max(0, limit));
}

/** A call as its errors name it: `gh api graphql`, `gh pr view`. */
const named = (args: string[]) => `gh ${args.slice(0, 2).join(" ")}`;

/** `gh` in the repository, throwing with its reason when it fails. */
class Gh {
  /** What each `get` last answered, by its address and filter, with the ETag it came with. */
  private etags = new Map<string, { etag: string; body: string }>();

  constructor(
    protected repo: string,
    protected run: Run,
  ) {}

  protected async gh(args: string[]): Promise<string> {
    const r = await this.run(args, this.repo);
    if (r.code !== 0) throw failed(named(args), r.stderr);
    return r.stdout;
  }

  /** A call that answers in JSON (`answer`). */
  protected async json<T>(args: string[]): Promise<T> {
    return answer<T>(named(args), await this.gh(args));
  }

  /**
   * A read through `gh api`, as a conditional request: the ETag of the last answer goes with it, and
   * GitHub's 304 (which it does not count against the rate limit) means that answer still stands.
   */
  protected async get(path: string, jq: string): Promise<string> {
    const key = `${path}\n${jq}`;
    const kept = this.etags.get(key);
    const r = await this.run(["api", path, "--jq", jq, "-i", ...(kept ? ["-H", `If-None-Match: ${kept.etag}`] : [])], this.repo);
    const { status, etag, body } = splitResponse(r.stdout);
    if (kept && status === 304) return kept.body;
    if (r.code !== 0) throw failed(`gh api ${path}`, r.stderr);
    // An empty answer is never kept: a 304 would hand it back for as long as GitHub's own does not change.
    if (etag && body.trim()) {
      this.etags.delete(key);
      this.etags.set(key, { etag, body });
      if (this.etags.size > ETAGS_MAX) this.etags.delete(this.etags.keys().next().value!);
    }
    return body;
  }

  /** A `get` that answers in JSON (`answer`). */
  protected async getJson<T>(path: string, jq: string): Promise<T> {
    return answer<T>(`gh api ${path}`, await this.get(path, jq));
  }

  /** Creates the labels that are missing; an existing one keeps its colour and description. */
  protected async labelsMissing(wanted: Array<[string, string, string]>): Promise<string[]> {
    const existing = new Set((await this.json<Array<{ name: string }>>(["label", "list", "--limit", "200", "--json", "name"])).map((x) => x.name));
    const made: string[] = [];
    for (const [name, color, description] of wanted) {
      if (existing.has(name)) continue;
      await this.gh(["label", "create", name, "--color", color, "--description", description]);
      made.push(name);
    }
    return made;
  }
}

type Queue = "ready" | "plan" | "next";

/** The three queues in one query: the ready issues with what they wait for, the issues to plan, the next list; the 50 newest of each, as `gh issue list` reads them. */
const QUEUES_QUERY = (() => {
  const linked = "nodes { number state repository { nameWithOwner } }";
  const list = (label: string, more = "") => `issues(first: 50, states: OPEN, filterBy: { labels: [$${label}] }, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ...I ${more} } }`;
  return `query($owner: String!, $name: String!, $ready: String!, $plan: String!, $next: String!) { repository(owner: $owner, name: $name) { nameWithOwner ready: ${list("ready", `blockedBy(first: 50) { ${linked} } subIssues(first: 100) { ${linked} }`)} plan: ${list("plan")} next: ${list("next")} } } fragment I on Issue { number title body url state labels(first: 100) { nodes { name } } }`;
})();

type GhQueued = Omit<GhIssue, "labels"> & { labels: { nodes: Array<{ name: string }> } | null; blockedBy?: { nodes: GhLinked[] }; subIssues?: { nodes: GhLinked[] } };

export class GithubTracker extends Gh implements Tracker {
  readonly kind = "github";
  /** How quiet the repository is: its queues, and its open issues, are read less often while nothing is to do. */
  private pace = new IdlePace();
  private queues: { at: number; key: string; lists: Promise<Record<Queue, Issue[]>> } | null = null;
  private opened: { at: number; issues: Issue[] } | null = null;

  constructor(
    repo: string,
    private labels: () => GithubLabels,
    private commentsOn: () => boolean,
    run: Run = ghRun,
    private now: () => number = Date.now,
  ) {
    super(repo, run);
  }

  /** A sign of activity on the project (a run at work, the owner on its page, a hook): the next reads are not put off. */
  active(): void {
    this.pace.active();
  }

  /** The tracker was written to: what was read before no longer stands. */
  private changed(): void {
    this.queues = null;
    this.opened = null;
    this.pace.active();
  }

  /**
   * One of the queues, from one read of the three: a pass asks for them in a row (`PASS_MS`), and a
   * repository with nothing ready and nothing to plan is read again only after its pace's interval.
   */
  private async queue(which: Queue): Promise<Issue[]> {
    const l = this.labels();
    const key = [l.ready, l.plan, l.next].join("\n");
    const now = this.now();
    let kept = this.queues;
    if (!kept || kept.key !== key || now - kept.at >= Math.max(PASS_MS, this.pace.interval())) {
      const mine = { at: now, key, lists: this.readQueues(l) };
      kept = this.queues = mine;
      mine.lists.then(
        (q) => this.pace.read(!q.ready.length && !q.plan.length),
        () => {
          if (this.queues === mine) this.queues = null;
        },
      );
    }
    return (await kept.lists)[which].map((i) => ({ ...i }));
  }

  private async readQueues(l: GithubLabels): Promise<Record<Queue, Issue[]>> {
    const out = await this.json<{ data?: { repository?: ({ nameWithOwner: string } & Record<Queue, { nodes: GhQueued[] }>) | null } }>(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `ready=${l.ready}`, "-f", `plan=${l.plan}`, "-f", `next=${l.next}`, "-f", `query=${QUEUES_QUERY}`]);
    const repo = out.data?.repository;
    if (!repo) throw new Error("gh api graphql: the repository's queues did not come back");
    const open = (nodes: GhLinked[]) => nodes.filter((n) => n.state === "OPEN").map((n) => (n.repository.nameWithOwner === repo.nameWithOwner ? String(n.number) : `${n.repository.nameWithOwner}#${n.number}`));
    const list = (nodes: GhQueued[]) =>
      nodes
        .map((n) => ({ ...toIssue({ number: n.number, title: n.title, body: n.body, url: n.url, state: n.state, labels: n.labels?.nodes ?? [] }), ...(n.blockedBy && n.subIssues ? { blockedBy: open(n.blockedBy.nodes), openChildren: open(n.subIssues.nodes) } : {}) }))
        .sort((a, b) => Number(a.id) - Number(b.id));
    return { ready: list(repo.ready.nodes), plan: list(repo.plan.nodes), next: list(repo.next.nodes) };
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
    return this.queue("ready");
  }

  /** Every open issue, oldest first, with what it waits for. The first 500: a backlog beyond that is audited in part. A quiet repository's are kept for its pace's interval. */
  async open(): Promise<Issue[]> {
    const now = this.now();
    if (this.opened && now - this.opened.at < this.pace.interval()) return this.opened.issues.map((i) => ({ ...i }));
    const out = await this.json<GhIssue[]>(["issue", "list", "--state", "open", "--limit", "500", "--json", ISSUE_FIELDS]);
    const issues = await this.withDependencies(out.map(toIssue).sort((a, b) => Number(a.id) - Number(b.id)));
    this.opened = { at: now, issues };
    return issues.map((i) => ({ ...i }));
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
    const out = await this.json<{ data?: { repository?: GhDependencies | null } }>(["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${query}`]);
    const repo = out.data?.repository;
    if (!repo) throw new Error("gh api graphql: the repository's issue dependencies did not come back");
    const open = (nodes: GhLinked[]) => nodes.filter((n) => n.state === "OPEN").map((n) => (n.repository.nameWithOwner === repo.nameWithOwner ? String(n.number) : `${n.repository.nameWithOwner}#${n.number}`));
    return issues.map((i) => {
      const deps = repo[`i${i.id}`];
      return deps && typeof deps === "object" ? { ...i, blockedBy: open(deps.blockedBy.nodes), openChildren: open(deps.subIssues.nodes) } : i;
    });
  }

  async toPlan(): Promise<Issue[]> {
    return this.queue("plan");
  }

  /** Oldest first: the owner's rank on the board orders them, not the tracker. */
  async next(): Promise<Issue[]> {
    return this.queue("next");
  }

  async working(): Promise<string[]> {
    return (await this.labelled(this.labels().working)).map((i) => i.id);
  }

  private async labelled(label: string): Promise<Issue[]> {
    const out = await this.json<GhIssue[]>(["issue", "list", "--state", "open", "--label", label, "--limit", "50", "--json", ISSUE_FIELDS]);
    return out.map(toIssue).sort((a, b) => Number(a.id) - Number(b.id));
  }

  async issue(id: string): Promise<Issue | null> {
    if (!/^\d+$/.test(id)) return null;
    const r = await this.run(["issue", "view", id, "--json", ISSUE_FIELDS], this.repo);
    return r.code === 0 ? toIssue(answer<GhIssue>("gh issue view", r.stdout)) : null;
  }

  /** The issue's comments for `shogun-issue view`, as `commentsText` cuts them. */
  async comments(issue: string): Promise<string> {
    if (!/^\d+$/.test(issue)) throw new Error(`there is no issue ${issue} on GitHub: an issue is a number`);
    const { comments } = await this.json<{ comments: Array<{ author: { login: string } | null; body: string; createdAt: string }> | null }>(["issue", "view", issue, "--json", "comments"]);
    return commentsText((comments ?? []).map((c) => ({ author: c.author?.login ?? null, createdAt: c.createdAt, body: c.body })));
  }

  /** A comment on any issue of the repository, posted whatever `tracker.comment` says: a run asked for it. */
  async comment(issue: string, body: string): Promise<void> {
    if (!/^\d+$/.test(issue)) throw new Error(`there is no issue ${issue} on GitHub: an issue is a number`);
    await this.gh(["issue", "comment", issue, "--body", body]);
  }

  /** Issues in any state that GitHub's search matches the words to (titles and bodies), newest first. */
  async search(words: string, limit: number): Promise<Issue[]> {
    const out = await this.json<Array<GhIssue & { closedAt: string | null }>>(["issue", "list", "--search", words, "--state", "all", "--limit", String(limit), "--json", "number,title,state,closedAt,labels,url,body"]);
    return out
      .map((i) => ({ ...toIssue(i), closedAt: i.state !== "OPEN" && i.closedAt ? Date.parse(i.closedAt) : null }))
      .sort((a, b) => Number(b.id) - Number(a.id));
  }

  /** `comment`: the note goes on the issue even when comments are off. */
  private async relabel(issue: string, add: string | null, remove: string[], note: string, comment = false): Promise<void> {
    const args = ["issue", "edit", issue];
    if (add) args.push("--add-label", add);
    for (const r of remove) args.push("--remove-label", r);
    this.changed();
    await this.gh(args);
    this.changed();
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
    this.changed();
    const number = url.match(/\/issues\/(\d+)$/)?.[1];
    if (!number) throw new Error(`gh issue create: no issue address in its answer`);
    return { id: number, title, body, url, labels: [] };
  }

  /** Closed as not planned, the note as its comment, naming the original of a duplicate when the note does not. */
  async close(issue: string, note: string, of?: string): Promise<void> {
    const named = !of || new RegExp(`#${of}\\b`).test(note);
    await this.gh(["issue", "close", issue, "--reason", "not planned", "--comment", named ? note : `${note}\n\nDuplicate of #${of}.`]);
    this.changed();
  }

  /** Closed as completed, the note as its comment: the owner did the task. */
  async complete(issue: string, note: string): Promise<void> {
    await this.gh(["issue", "close", issue, "--reason", "completed", "--comment", note]);
    this.changed();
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
    const { state } = await this.json<{ state: string }>(["issue", "view", issue, "--json", "state"]);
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
  /** Each pull request as last read, for the reads of the same pass (`PASS_MS`). */
  private prs = new Map<number, { at: number; state: Promise<PrState | null> }>();
  /** Each pull request's base branch, which rarely changes: kept as long as `expected`. */
  private bases = new Map<number, { at: number; name: string }>();

  constructor(
    repo: string,
    /** A pull request carrying it is never merged by the daemon. */
    private holdLabel: () => string,
    run: Run = ghRun,
    private now: () => number = Date.now,
  ) {
    super(repo, run);
  }

  /** A sign of activity (an agent's hook, the owner's click): what follows reads the pull requests as they are now, not as a pass just read them. */
  active(): void {
    this.prs.clear();
  }

  /** A write: what was read of the pull requests before no longer stands. */
  private async wrote(args: string[]): Promise<string> {
    this.prs.clear();
    try {
      return await this.gh(args);
    } finally {
      this.prs.clear();
    }
  }

  async repoInfo(): Promise<{ slug: string; baseBranch: string }> {
    const r = await this.json<{ nameWithOwner: string; defaultBranchRef: { name: string } | null }>(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"]);
    return { slug: r.nameWithOwner, baseBranch: r.defaultBranchRef?.name || "main" };
  }

  async setup(): Promise<string[]> {
    return this.labelsMissing([[this.holdLabel(), "FFB454", "On a pull request: shogun-flow does not merge it on its own"]]);
  }

  async prForBranch(branch: string): Promise<number | null> {
    const out = await this.json<Array<{ number: number }>>(["pr", "list", "--head", branch, "--state", "all", "--limit", "1", "--json", "number"]);
    return out[0]?.number ?? null;
  }

  /** A pull request, read once for the reads a pass makes of it in a row. */
  async pr(number: number): Promise<PrState | null> {
    const now = this.now();
    let kept = this.prs.get(number);
    if (!kept || now - kept.at >= PASS_MS) {
      for (const [n, old] of this.prs) if (now - old.at >= PASS_MS) this.prs.delete(n);
      const mine = { at: now, state: this.readPr(number) };
      kept = mine;
      this.prs.set(number, mine);
      mine.state.catch(() => {
        if (this.prs.get(number) === mine) this.prs.delete(number);
      });
    }
    const state = await kept.state;
    return state && structuredClone(state);
  }

  private async readPr(number: number): Promise<PrState | null> {
    const r = await this.run(["pr", "view", String(number), "--json", "number,url,state,mergedAt,statusCheckRollup,headRefName,headRefOid,mergeable,isDraft,labels,files,changedFiles,commits"], this.repo);
    if (r.code !== 0) {
      if (/Could not resolve to a PullRequest|\bHTTP 404\b/i.test(r.stderr)) return null;
      throw failed("gh pr view", r.stderr);
    }
    const pr = answer<{ number: number; url: string; state: string; mergedAt: string | null; statusCheckRollup: RollupItem[] | null; headRefName: string; headRefOid: string; mergeable: string; isDraft?: boolean; labels: Array<{ name: string }> | null; files: Array<{ path: string }> | null; changedFiles: number; commits?: Array<{ oid: string; committedDate: string; messageHeadline?: string }> }>("gh pr view", r.stdout);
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
      pending: pendingNames(pr.statusCheckRollup ?? []),
      mergedAt: pr.mergedAt ? Date.parse(pr.mergedAt) : null,
      branch: pr.headRefName,
      head: pr.headRefOid,
      headAt: headDate ? Date.parse(headDate) : null,
      mergeable: pr.mergeable === "MERGEABLE" ? true : pr.mergeable === "CONFLICTING" ? false : null,
      held: (pr.labels ?? []).some((l) => l.name === this.holdLabel()),
      draft: pr.isDraft === true,
      // gh lists the first 100 files; a longer diff is not known whole.
      files: files.length >= pr.changedFiles ? files : null,
      ...(pr.commits ? { commits: pr.commits.map((c) => ({ sha: c.oid, at: Number.isFinite(Date.parse(c.committedDate)) ? Date.parse(c.committedDate) : null, subject: c.messageHeadline ?? "" })) } : {}),
    };
  }

  /** The pull request's last comments and its reviews' own words, oldest first: one read, for a session that reads a card. */
  async prComments(number: number, limit: number): Promise<PrComment[]> {
    const r = await this.run(["pr", "view", String(number), "--json", "comments,reviews"], this.repo);
    if (r.code !== 0) throw failed("gh pr view", r.stderr);
    return prCommentsOf(answer<PrTalk>("gh pr view", r.stdout), limit);
  }

  /**
   * Whether a workflow run at the commit is queued or running: one that waits for a runner has no
   * check yet, so a rollup of what already finished is not the whole story. A failed read says no.
   */
  private async runsUnderway(sha: string): Promise<boolean> {
    const out = await this.run(["run", "list", "--commit", sha, "--limit", "50", "--json", "status"], this.repo);
    if (out.code !== 0) return false;
    const rows = parsed<unknown>(out.stdout);
    return Array.isArray(rows) && rows.some((r: { status?: string }) => UNDERWAY.has(r?.status ?? ""));
  }

  async merge(pr: number, method: MergeMethod, head: string): Promise<void> {
    await this.wrote(["pr", "merge", String(pr), `--${method}`, "--match-head-commit", head]);
  }

  async readyForReview(pr: number): Promise<void> {
    await this.wrote(["pr", "ready", String(pr)]);
  }

  async updateBranch(pr: number, head: string): Promise<void> {
    await this.wrote(["api", "--method", "PUT", `repos/{owner}/{repo}/pulls/${pr}/update-branch`, "-f", `expected_head_sha=${head}`]);
  }

  /** The base branch's head, its check runs and its commit statuses there, as one rollup. */
  async baseChecks(base: string, deployWorkflow: string | null = null): Promise<BaseChecks> {
    const commit = await this.getJson<{ sha: string; html_url: string }>(`repos/{owner}/{repo}/commits/${encodeURIComponent(base)}`, "{sha, html_url}");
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
      if (out.code === 0) for (const r of parsed<Array<{ databaseId: number }>>(out.stdout) ?? []) deploys.add(r.databaseId);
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
    const steps = parsed<Array<{ name: string; conclusion: string | null }>>(out.stdout) ?? [];
    const failed = steps.find((s) => s.conclusion != null && s.conclusion !== "success" && s.conclusion !== "skipped" && s.conclusion !== "neutral");
    return !!failed && isSetupStep(failed.name);
  }

  /** A commit's check runs and statuses, in the rollup's terms. */
  private async checkItems(sha: string): Promise<Array<RollupItem & { id?: number; url?: string }>> {
    const runs = await this.getJson<Array<{ id: number; name: string; status: string; conclusion: string | null; details_url?: string | null }>>(`repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, "[.check_runs[] | {id, name, status, conclusion, details_url}]");
    const statuses = await this.getJson<Array<{ context: string; state: string }>>(`repos/{owner}/{repo}/commits/${sha}/status`, "[.statuses[] | {context, state}]");
    return [...runs.map((r) => ({ id: r.id, name: r.name, status: upper(r.status)!, conclusion: upper(r.conclusion), ...(r.details_url ? { url: r.details_url } : {}) })), ...statuses.map((s) => ({ context: s.context, state: upper(s.state)! }))];
  }

  /** The deploy workflow's runs on the base branch since `since`, newest first: `gh run list` on the workflow, the 30 latest. */
  async deploys(workflow: string, base: string, since: number): Promise<DeployRun[]> {
    const out = await this.gh(["run", "list", "--workflow", workflow, "--branch", base, "--limit", "30", "--json", "databaseId,name,status,conclusion,headSha,createdAt,startedAt,updatedAt,url"]);
    return parseDeploys(out).filter((r) => r.startedAt >= since);
  }

  /** The base branch's commits around `since` that carry the commit status `context`, one deploy each: the commits first, then each one's statuses. */
  async deployStatuses(context: string, base: string, since: number): Promise<DeployRun[]> {
    const commits = await this.getJson<Array<{ sha: string; html_url: string }>>(`repos/{owner}/{repo}/commits?sha=${encodeURIComponent(base)}&since=${new Date(since - DEPLOY_COMMIT_MARGIN_MS).toISOString()}&per_page=30`, "[.[] | {sha, html_url}]");
    const runs: DeployRun[] = [];
    for (const commit of commits) {
      const statuses = await this.get(`repos/{owner}/{repo}/commits/${commit.sha}/statuses?per_page=100`, "[.[] | {id, state, context, target_url, created_at}]");
      const run = parseStatusDeploys(commit, statuses, context);
      if (run && run.startedAt >= since) runs.push(run);
    }
    return runs;
  }

  /** A workflow run's jobs and their conclusions, in lower case. */
  async deployJobs(runId: number): Promise<DeployJob[]> {
    const rows = await this.json<Array<{ name: string; conclusion: string | null }>>(["run", "view", String(runId), "--json", "jobs", "--jq", "[.jobs[] | {name, conclusion}]"]);
    return rows.map((j) => ({ name: j.name, conclusion: j.conclusion ? j.conclusion.toLowerCase() : null }));
  }

  /** Starts a workflow run again: all of its jobs, or only those that failed. */
  async rerunWorkflow(runId: number, failedOnly = false): Promise<void> {
    await this.wrote(["run", "rerun", String(runId), ...(failedOnly ? ["--failed"] : [])]);
  }

  /** Asks for each failing check run at the pull request's head again; a commit status cannot be asked for. */
  async rerunChecks(pr: number): Promise<void> {
    const { headRefOid } = await this.json<{ headRefOid: string }>(["pr", "view", String(pr), "--json", "headRefOid"]);
    const failed = (await this.checkItems(headRefOid)).filter((i) => isRed(i) && i.id != null);
    if (!failed.length) throw new Error(`pull request #${pr} has no failing check run to run again`);
    for (const i of failed) await this.wrote(["api", "--method", "POST", `repos/{owner}/{repo}/check-runs/${i.id}/rerequest`]);
  }

  async behind(pr: number, head: string): Promise<boolean> {
    const now = this.now();
    let base = this.bases.get(pr);
    if (!base || now - base.at >= EXPECTED_MS) {
      const { baseRefName } = await this.json<{ baseRefName: string }>(["pr", "view", String(pr), "--json", "baseRefName"]);
      base = { at: now, name: baseRefName };
      this.bases.set(pr, base);
    }
    const by = await this.get(`repos/{owner}/{repo}/compare/${encodeURIComponent(base.name)}...${head}`, ".behind_by");
    return Number(by.trim()) > 0;
  }

  /** GitHub's own revert (the button on a merged pull request): a branch from the base with the merge or squash commit reverted. A revert that conflicts is refused, never forced. */
  async revert(pr: number): Promise<{ number: number; url: string; branch: string }> {
    const info = await this.json<{ id: string; title: string; state: string }>(["pr", "view", String(pr), "--json", "id,title,state"]);
    if (info.state !== "MERGED") throw new Error(`pull request #${pr} is ${info.state.toLowerCase()}, not merged`);
    const query = "mutation($id: ID!, $title: String!, $body: String!) { revertPullRequest(input: { pullRequestId: $id, title: $title, body: $body }) { revertPullRequest { number url headRefName } } }";
    const body = `Reverts #${pr}. Opened from shogun-flow's board by the owner: it is never merged on its own.`;
    const out = await this.json<{ data?: { revertPullRequest?: { revertPullRequest?: { number: number; url: string; headRefName: string } | null } | null } }>(["api", "graphql", "-f", `query=${query}`, "-f", `id=${info.id}`, "-f", `title=Revert #${pr}: ${info.title}`, "-f", `body=${body}`]);
    const made = out.data?.revertPullRequest?.revertPullRequest;
    if (!made) throw new Error(`gh api graphql: GitHub did not open a revert of #${pr}`);
    return { number: made.number, url: made.url, branch: made.headRefName };
  }

  /** A merge train's pull request: from a branch the daemon pushed, into the base branch. One call. */
  async openPr(o: { branch: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }> {
    const out = await this.wrote(["pr", "create", "--head", o.branch, "--base", o.base, "--title", o.title, "--body", o.body]);
    const made = /https?:\/\/\S+\/pull\/(\d+)/.exec(out);
    if (!made) throw new Error("gh pr create: no pull request address in its answer");
    return { number: Number(made[1]), url: made[0] };
  }

  async closePr(pr: number, comment: string): Promise<void> {
    await this.wrote(["pr", "close", String(pr), "--comment", comment]);
  }

  /** Checks on recent pull requests, a PR workflow, or required checks on the base branch. */
  async checksExpected(): Promise<boolean> {
    if (this.expected && Date.now() - this.expected.at < EXPECTED_MS) return this.expected.value;
    const recent = await this.json<Array<{ statusCheckRollup: RollupItem[] | null }>>(["pr", "list", "--state", "all", "--limit", "10", "--json", "statusCheckRollup"]);
    const value = recent.some((p) => (p.statusCheckRollup ?? []).length > 0) || (await this.prWorkflows()) || (await this.requiredChecks());
    this.expected = { at: Date.now(), value };
    return value;
  }

  private async requiredChecks(): Promise<boolean> {
    const { baseBranch } = await this.repoInfo();
    const r = await this.run(["api", `repos/{owner}/{repo}/branches/${encodeURIComponent(baseBranch)}/protection/required_status_checks`], this.repo);
    if (r.code !== 0) {
      if (/not found|404/i.test(r.stderr)) return false;
      throw failed("gh api", r.stderr);
    }
    const required = answer<{ contexts?: string[]; checks?: unknown[] }>("gh api", r.stdout);
    return !!required.contexts?.length || !!required.checks?.length;
  }

  private async prWorkflows(): Promise<boolean> {
    const r = await this.run(["api", "repos/{owner}/{repo}/contents/.github/workflows", "--jq", '[.[] | select(.type == "file") | .path]'], this.repo);
    if (r.code !== 0) {
      if (/not found|404/i.test(r.stderr)) return false;
      throw failed("gh api", r.stderr);
    }
    for (const path of answer<string[]>("gh api", r.stdout).filter((p) => /\.ya?ml$/.test(p))) {
      if (onPullRequests(await this.gh(["api", `repos/{owner}/{repo}/contents/${path}`, "-H", "Accept: application/vnd.github.raw"]))) return true;
    }
    return false;
  }

  async touched(pr: number, from: string, to: string): Promise<string[]> {
    const own = new Set(((await this.json<{ files: Array<{ path: string }> | null }>(["pr", "view", String(pr), "--json", "files"])).files ?? []).map((f) => f.path));
    const changed = await this.json<string[]>(["api", `repos/{owner}/{repo}/compare/${from}...${to}`, "--jq", "[.files[]?.filename]"]);
    return changed.filter((f) => own.has(f));
  }
}

/**
 * A commit's statuses of one context as a deploy: the earliest status is when it started (and its id the
 * deploy's, the same while it goes from pending to done), the latest says where it stands. Null when the
 * commit carries no status of that context.
 */
export function parseStatusDeploys(commit: { sha: string; html_url: string }, statusesJson: string, context: string): DeployRun | null {
  const rows = answer<Array<{ id: number; state: string; context: string; target_url?: string | null; created_at: string }>>("gh api, a commit's statuses", statusesJson)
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
  const rows = answer<Array<{ databaseId: number; name: string; status: string; conclusion: string | null; headSha: string; createdAt: string; startedAt?: string; updatedAt: string; url: string }>>("gh run list", json);
  return rows
    .filter((r) => typeof r.databaseId === "number")
    .map((r) => {
      const status: DeployRun["status"] = r.status === "completed" ? "completed" : r.status === "in_progress" ? "in_progress" : "queued";
      const conclusion = status === "completed" ? ((r.conclusion?.toLowerCase() || "neutral") as DeployRun["conclusion"]) : null;
      return { id: r.databaseId, name: r.name, status, conclusion, head: r.headSha, startedAt: Date.parse(r.startedAt || r.createdAt), finishedAt: status === "completed" ? Date.parse(r.updatedAt) : null, url: r.url };
    });
}
