// GitHub Issues through the `gh` CLI, so there is no token to create: whoever is logged in to
// `gh` is who shogun-flow acts as. An issue is ready when it carries the ready label.
import type { Checks, Issue, MergeMethod, PrState, Tracker } from "../core/types.ts";
import { exec, type ExecResult } from "./exec.ts";

export interface GithubLabels {
  ready: string;
  plan: string;
  working: string;
  review: string;
  hold: string;
}

interface RollupItem {
  status?: string;
  conclusion?: string | null;
  state?: string;
}

const RED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

/** One verdict for a pull request's checks (check runs and commit statuses alike). */
export function rollup(items: RollupItem[]): Checks {
  if (!items.length) return "none";
  if (items.some((i) => RED.has(i.conclusion ?? "") || RED.has(i.state ?? ""))) return "red";
  if (items.some((i) => (i.status !== undefined && i.status !== "COMPLETED") || i.state === "PENDING" || i.state === "EXPECTED")) return "pending";
  return "green";
}

interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  url: string;
  labels: Array<{ name: string }>;
}

function toIssue(i: GhIssue): Issue {
  return { number: i.number, title: i.title, body: i.body ?? "", url: i.url, labels: i.labels.map((l) => l.name) };
}

const ISSUE_FIELDS = "number,title,body,url,labels";

export class GithubTracker implements Tracker {
  readonly kind = "github";

  constructor(
    private repo: string,
    private labels: () => GithubLabels,
    private comments: () => boolean,
    private run: (args: string[], cwd: string) => Promise<ExecResult> = (args, cwd) => exec("gh", args, cwd),
  ) {}

  private async gh(args: string[]): Promise<string> {
    const r = await this.run(args, this.repo);
    if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.stderr.trim().slice(0, 300)}`);
    return r.stdout;
  }

  async repoInfo(): Promise<{ slug: string; baseBranch: string }> {
    const r = JSON.parse(await this.gh(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"])) as { nameWithOwner: string; defaultBranchRef: { name: string } | null };
    return { slug: r.nameWithOwner, baseBranch: r.defaultBranchRef?.name || "main" };
  }

  /** Creates the labels that are missing; an existing one keeps its colour and description. */
  async setup(): Promise<string[]> {
    const l = this.labels();
    const existing = new Set((JSON.parse(await this.gh(["label", "list", "--limit", "200", "--json", "name"])) as Array<{ name: string }>).map((x) => x.name));
    const wanted: Array<[string, string, string]> = [
      [l.ready, "00E1FF", "Ready for an agent: shogun-flow starts a run on it"],
      [l.plan, "B4F0FF", "Rough: a planner writes it up for a builder, and the owner decides"],
      [l.working, "8C9EFF", "An agent is working on it"],
      [l.review, "FF2BD6", "Its pull request is waiting for review"],
      [l.hold, "FFB454", "On a pull request: shogun-flow does not merge it on its own"],
    ];
    const made: string[] = [];
    for (const [name, color, description] of wanted) {
      if (existing.has(name)) continue;
      await this.gh(["label", "create", name, "--color", color, "--description", description]);
      made.push(name);
    }
    return made;
  }

  async ready(): Promise<Issue[]> {
    return this.labelled(this.labels().ready);
  }

  async toPlan(): Promise<Issue[]> {
    return this.labelled(this.labels().plan);
  }

  private async labelled(label: string): Promise<Issue[]> {
    const out = await this.gh(["issue", "list", "--state", "open", "--label", label, "--limit", "50", "--json", ISSUE_FIELDS]);
    return (JSON.parse(out) as GhIssue[]).map(toIssue).sort((a, b) => a.number - b.number);
  }

  async issue(number: number): Promise<Issue | null> {
    const r = await this.run(["issue", "view", String(number), "--json", ISSUE_FIELDS], this.repo);
    return r.code === 0 ? toIssue(JSON.parse(r.stdout) as GhIssue) : null;
  }

  private async relabel(issue: number, add: string | null, remove: string[], note: string): Promise<void> {
    const args = ["issue", "edit", String(issue)];
    if (add) args.push("--add-label", add);
    for (const r of remove) args.push("--remove-label", r);
    await this.gh(args);
    if (this.comments()) await this.gh(["issue", "comment", String(issue), "--body", note]);
  }

  async claim(issue: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, l.working, [l.ready, l.plan, l.review], note);
  }

  async markReady(issue: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, l.ready, [l.plan], note);
  }

  async handOver(issue: number, _pr: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, l.review, [l.ready, l.working], note);
  }

  async release(issue: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, null, [l.ready, l.working], note);
  }

  async prForBranch(branch: string): Promise<number | null> {
    const out = await this.gh(["pr", "list", "--head", branch, "--state", "all", "--limit", "1", "--json", "number"]);
    return (JSON.parse(out) as Array<{ number: number }>)[0]?.number ?? null;
  }

  async pr(number: number): Promise<PrState | null> {
    const r = await this.run(["pr", "view", String(number), "--json", "number,url,state,mergedAt,statusCheckRollup,headRefName,headRefOid,mergeable,labels"], this.repo);
    if (r.code !== 0) return null;
    const pr = JSON.parse(r.stdout) as { number: number; url: string; state: string; mergedAt: string | null; statusCheckRollup: RollupItem[] | null; headRefName: string; headRefOid: string; mergeable: string; labels: Array<{ name: string }> | null };
    return {
      number: pr.number,
      url: pr.url,
      state: pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : "open",
      checks: rollup(pr.statusCheckRollup ?? []),
      mergedAt: pr.mergedAt ? Date.parse(pr.mergedAt) : null,
      branch: pr.headRefName,
      head: pr.headRefOid,
      mergeable: pr.mergeable === "MERGEABLE" ? true : pr.mergeable === "CONFLICTING" ? false : null,
      held: (pr.labels ?? []).some((l) => l.name === this.labels().hold),
    };
  }

  async merge(pr: number, method: MergeMethod, head: string): Promise<void> {
    await this.gh(["pr", "merge", String(pr), `--${method}`, "--match-head-commit", head]);
  }

  async merged(issue: number, _pr: number, note: string): Promise<void> {
    const l = this.labels();
    await this.relabel(issue, null, [l.ready, l.working, l.review], note);
  }
}
