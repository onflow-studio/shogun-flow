// The issues audit: every open issue, where it stands for shogun-flow, and what in the backlog
// would stall a run, with what fixes it. Pure: the API reads the tracker and the live runs. It
// reads label names and guesses from descriptions, so it lives outside the core.
import type { Config } from "./config.ts";
import { skipLabel, waitsFor } from "./core/dispatcher.ts";
import type { Issue } from "./core/types.ts";

/** One open issue, as the board's `AuditIssue`. */
export interface AuditIssue {
  id: string;
  title: string;
  url: string;
  labels: string[];
  state: "ready" | "plan" | "working" | "review" | "skipped" | "next" | "open";
  waits: string | null;
  flags: Array<"no-done-when" | "large" | "parent">;
}

/** Something that would stall shogun-flow, as the board's `AuditFinding`. */
export interface AuditFinding {
  kind: "nothing-ready" | "skip-label" | "no-done-when" | "large";
  detail: string;
  issues: string[];
  label?: string;
}

/** `GET /api/p/:project/issues/audit`, as the board's `IssueAudit`. */
/** The backlog pull as the board shows it: the switch, the target, the next list in the owner's order, and what the next pass does. */
export interface AuditPull {
  on: boolean;
  target: number;
  /** The next list's issue ids, ranked: the owner's order first, then the tracker's. */
  next: string[];
  /** `the next pass pulls #12 to plan: the queue holds 1 of 6`, `pull is off`, … */
  line: string;
}

export interface IssueAudit {
  counts: { open: number; ready: number; plan: number; working: number; review: number; skipped: number; waiting: number };
  /** The backlog pull; left out where the tracker has no next list. */
  pull?: AuditPull;
  findings: AuditFinding[];
  issues: AuditIssue[];
  skipLabels: string[];
  /** Whether issues can be queued to plan. */
  canPlan: boolean;
  /** Where the owner writes a new issue: the tracker's new-issue page, and its name. */
  newIssue: { url: string; where: "github" | "linear" };
  /** The product manager's open proposals, by the issue each concerns: the card to open, the move, and what it is in words. */
  proposals?: Record<string, Array<{ card: number; move: string; what: string }>>;
}

export interface AuditInput {
  tracker: Pick<Config["tracker"], "readyLabel" | "planLabel" | "workingLabel" | "reviewLabel" | "skipLabels"> & Partial<Pick<Config["tracker"], "nextLabel">>;
  /** Every open issue, oldest first. */
  issues: Issue[];
  /** Issues with a live run. */
  live: string[];
  /** Issues ready without the ready label (Linear's ready state). */
  ready?: string[];
  /** Issues on the next list without the next label (Linear's next state). */
  next?: string[];
  /** Whether the planner can work on this tracker's issues; true unless said otherwise. */
  canPlan?: boolean;
  /** Where a new issue is written: `newIssue(tracker, repo)`. */
  newIssue: IssueAudit["newIssue"];
}

/** Labels that usually mean "not now": an issue carrying one is better skipped than started. */
export const HOLD_LABELS = ["blocked", "on hold", "on-hold", "wip", "human task", "human", "needs-info", "question", "waiting", "wontfix", "won't do"];

/** A line that says when the issue is done, in English or Spanish, as a heading, bold or plain. */
const DONE_WHEN = /^[ \t>]*(?:#{1,6}[ \t]*|[*_]{1,2})?[ \t]*(?:done when|acceptance criteria|definition of done|criterios de aceptaci[oó]n|hecho cuando)/im;
const DONE_HEADING = /^[ \t]*#{1,6}[ \t]*done\b/im;
const CHECKLIST = /^[ \t>]*[-*+][ \t]+\[[ xX]\]/gm;

const LARGE_BODY = 6000;
const LARGE_CHECKLIST = 12;

/** What could stall a builder on the issue. */
export function issueFlags(issue: Issue): AuditIssue["flags"] {
  const flags: AuditIssue["flags"] = [];
  const checklist = issue.body.match(CHECKLIST)?.length ?? 0;
  if (!checklist && !DONE_WHEN.test(issue.body) && !DONE_HEADING.test(issue.body)) flags.push("no-done-when");
  if (issue.body.length > LARGE_BODY || checklist > LARGE_CHECKLIST) flags.push("large");
  if (issue.openChildren?.length || issue.labels.some((l) => l.toLowerCase() === "epic")) flags.push("parent");
  return flags;
}

const has = (issue: Issue, label: string) => issue.labels.some((l) => l.toLowerCase() === label.toLowerCase());
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Where the tracker keeps an accepted move to later or won't do: a label each, or on Linear a state. */
export type ParkedLabels = Partial<Pick<Config["tracker"], "laterLabel" | "wontDoLabel" | "laterState" | "wontDoState">>;

/**
 * Whether an issue was already set aside, as an accepted `later` or `wont-do` leaves it: in the state
 * the config names for it, else carrying its label. Such an issue stays open on the tracker, so this
 * is all that tells it from one nobody decided on.
 */
export function parkedAs(i: Pick<Issue, "labels" | "state">, t: ParkedLabels): "later" | "wont-do" | null {
  const at = (state: string | undefined, label: string | undefined) => (state ? i.state?.toLowerCase() === state.toLowerCase() : !!label && i.labels.some((l) => l.toLowerCase() === label.toLowerCase()));
  if (at(t.wontDoState, t.wontDoLabel)) return "wont-do";
  if (at(t.laterState, t.laterLabel)) return "later";
  return null;
}

/** Where an issue stands for shogun-flow: a skip label first, then a run, the review, ready, plan and the next list. */
export function auditState(input: Pick<AuditInput, "tracker" | "live" | "ready" | "next">): (i: Issue) => AuditIssue["state"] {
  const t = input.tracker;
  const live = new Set(input.live);
  const ready = new Set(input.ready ?? []);
  const next = new Set(input.next ?? []);
  return (i) => {
    if (skipLabel(i, t.skipLabels)) return "skipped";
    if (live.has(i.id) || has(i, t.workingLabel)) return "working";
    if (has(i, t.reviewLabel)) return "review";
    if (ready.has(i.id) || has(i, t.readyLabel)) return "ready";
    if (has(i, t.planLabel)) return "plan";
    if (next.has(i.id) || (t.nextLabel && has(i, t.nextLabel))) return "next";
    return "open";
  };
}

export function auditIssues(input: AuditInput): IssueAudit {
  const t = input.tracker;
  const state = auditState(input);
  const issues: AuditIssue[] = input.issues.map((i) => ({ id: i.id, title: i.title, url: i.url, labels: i.labels, state: state(i), waits: waitsFor(i), flags: issueFlags(i) }));

  const findings: AuditFinding[] = [];
  if (!issues.some((i) => i.state === "ready" || i.state === "plan" || i.state === "working")) findings.push({ kind: "nothing-ready", detail: "nothing is queued: pick a first batch below", issues: [] });

  const skipped = new Set(t.skipLabels.map((l) => l.toLowerCase()));
  const holds = new Map<string, { label: string; issues: string[] }>();
  for (const i of issues) {
    for (const label of i.labels) {
      const key = label.toLowerCase();
      if (!HOLD_LABELS.includes(key) || skipped.has(key)) continue;
      const hold = holds.get(key) ?? { label, issues: [] };
      hold.issues.push(i.id);
      holds.set(key, hold);
    }
  }
  for (const h of [...holds.values()].sort((a, b) => b.issues.length - a.issues.length || a.label.localeCompare(b.label))) {
    findings.push({ kind: "skip-label", detail: `${count(h.issues.length, "issue carries", "issues carry")} “${h.label}”: ${h.issues.length === 1 ? "skip it, or it starts as if nothing held it" : "skip them, or they start as if nothing held them"}`, issues: h.issues, label: h.label });
  }

  // Only issues a builder would take as they are: one queued to plan is written up first anyway.
  const buildable = issues.filter((i) => i.state === "open" || i.state === "ready");
  const vague = buildable.filter((i) => i.flags.includes("no-done-when")).map((i) => i.id);
  if (vague.length) findings.push({ kind: "no-done-when", detail: `${count(vague.length, "issue says", "issues say")} nothing about when ${vague.length === 1 ? "it is" : "they are"} done: ${input.canPlan === false ? `write a done when into ${vague.length === 1 ? "it" : "each"} before queuing ${vague.length === 1 ? "it" : "them"}` : `plan ${vague.length === 1 ? "it" : "them"} first`}`, issues: vague });
  const large = buildable.filter((i) => i.flags.includes("large")).map((i) => i.id);
  if (large.length) findings.push({ kind: "large", detail: `${count(large.length, "issue looks", "issues look")} larger than one pull request: ${input.canPlan === false ? `split ${large.length === 1 ? "it" : "them"} into sub-issues first` : `plan ${large.length === 1 ? "it to split it" : "them to split them"}`}`, issues: large });

  const of = (s: AuditIssue["state"]) => issues.filter((i) => i.state === s).length;
  return {
    counts: { open: issues.length, ready: of("ready"), plan: of("plan"), working: of("working"), review: of("review"), skipped: of("skipped"), waiting: issues.filter((i) => i.waits).length },
    findings,
    issues,
    skipLabels: t.skipLabels,
    canPlan: input.canPlan ?? true,
    newIssue: input.newIssue,
  };
}

/** The tracker's new-issue page: GitHub's for the repository, or Linear's for the team. */
export function newIssue(tracker: Pick<Config["tracker"], "kind" | "team">, repo: string): IssueAudit["newIssue"] {
  return tracker.kind === "linear" && tracker.team ? { url: `https://linear.new?team=${encodeURIComponent(tracker.team)}`, where: "linear" } : { url: `https://github.com/${repo}/issues/new`, where: "github" };
}
