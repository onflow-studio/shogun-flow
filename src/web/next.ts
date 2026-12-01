// Next's lists (SPEC "Next"), pure: from each project's issues audit, its pipeline and its parked issues, what is
// queued and waits for an agent (to build, or to be written up), what is lined up behind it (the ranked next list),
// and what waits on something else. The issues an agent has in hand are Now's and left out; the open issues nobody
// decided on are the Backlog page's.

import type { AuditIssue, IssueAudit, ParkView, PipelineView } from "./api.ts";
import { issueRef } from "./api.ts";
import { humanTask, placeOnly, queuedOnly } from "./now.ts";

/** An issue on one of Next's lists, with its project and what holds it. */
export interface NextRow {
  project: string;
  issue: AuditIssue;
  /** On Waiting: `until Oct 28`, `held by “blocked”`. On Queued: what holds it beyond a free place (`waits for #41`). */
  why?: string;
  /** On Queued: what the agent that takes it will do. */
  to?: "build" | "plan";
}

export interface NextLists {
  queued: NextRow[];
  upNext: NextRow[];
  waiting: NextRow[];
}

/** The states an agent has in hand: at work, or with a pull request. */
export const IN_HAND: ReadonlySet<AuditIssue["state"]> = new Set(["working", "review"]);
/** The queued states, and what each is queued for. */
const QUEUED_FOR: Partial<Record<AuditIssue["state"], "build" | "plan">> = { ready: "build", plan: "plan" };

/** The flags worth showing on a row: only the unusual ones. "No done when" is on most issues and says nothing there. */
export function unusualFlags(flags: AuditIssue["flags"]): Array<"large" | "parent"> {
  return flags.filter((f): f is "large" | "parent" => f === "large" || f === "parent");
}

/** Whether a row matches the search box's words: by its ref (`#12`, `12`, `SKL-4`) or its title. */
export function matches(issue: Pick<AuditIssue, "id" | "title">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return issue.id.toLowerCase().includes(q.replace(/^#/, "")) || issueRef(issue.id).toLowerCase().includes(q) || issue.title.toLowerCase().includes(q);
}

/** The issues on Now's board: the pipeline's but what only waits for an agent, the merged and the live. The audit can still call one open while its pull request waits. */
export function onNow(pipeline: PipelineView | undefined): Set<string> {
  return new Set((pipeline?.stages ?? []).filter((s) => s.key !== "merged" && s.key !== "live").flatMap((s) => s.items.filter((i) => !queuedOnly(s.key, i)).map((i) => i.issue)));
}

/** A project's three lists from its audit, its parks and its pipeline, leaving out what is on Now and the backlog. */
export function projectLists(project: string, audit: IssueAudit, parks: ParkView[] = [], pipeline?: PipelineView): NextLists {
  const now = onNow(pipeline);
  const parked = new Map(parks.map((p) => [p.issue, p]));
  const byId = new Map(audit.issues.map((i) => [i.id, i]));
  const human = (i: AuditIssue) => i.labels.some((l) => l.toLowerCase() === "human task");
  const skip = new Set(audit.skipLabels.map((l) => l.toLowerCase()));

  // Queued, in the pipeline's order (to build first, then to be written up); an issue the pipeline does not know yet
  // follows from the audit. A parked one is Waiting's.
  const queued: NextRow[] = [];
  const inQueue = new Set<string>();
  for (const s of pipeline?.stages ?? []) {
    if (s.key !== "waiting" && s.key !== "planning") continue;
    for (const item of s.items) {
      if (!queuedOnly(s.key, item) || humanTask(item) || parked.has(item.issue) || inQueue.has(item.issue)) continue;
      const issue = byId.get(item.issue) ?? { id: item.issue, title: item.title, url: item.url, labels: [], state: s.key === "planning" ? "plan" : "ready", waits: null, flags: [] };
      if (human(issue)) continue;
      inQueue.add(item.issue);
      queued.push({ project, issue, to: s.key === "planning" ? "plan" : "build", ...(item.held && !placeOnly(item.held) ? { why: item.held } : {}) });
    }
  }
  for (const issue of audit.issues) {
    const to = QUEUED_FOR[issue.state];
    if (!to || inQueue.has(issue.id) || now.has(issue.id) || parked.has(issue.id) || human(issue)) continue;
    inQueue.add(issue.id);
    queued.push({ project, issue, to, ...(issue.waits ? { why: issue.waits } : {}) });
  }

  // The ranked list: the pull's order when the tracker has a next list, else the audit's own next issues in its order.
  const ranked = audit.pull ? audit.pull.next.map((id) => byId.get(id)).filter((i): i is AuditIssue => !!i) : audit.issues.filter((i) => i.state === "next");
  const upNext: NextRow[] = ranked.filter((i) => i.state === "next" && !parked.has(i.id) && !now.has(i.id) && !inQueue.has(i.id)).map((issue) => ({ project, issue }));
  const lined = new Set(upNext.map((r) => r.issue.id));

  const waiting: NextRow[] = [];
  for (const issue of audit.issues) {
    if (IN_HAND.has(issue.state) || lined.has(issue.id) || now.has(issue.id) || inQueue.has(issue.id)) continue;
    const park = parked.get(issue.id);
    if (park) waiting.push({ project, issue, why: park.line });
    else if (issue.state === "skipped") {
      if (human(issue)) continue;
      const label = issue.labels.find((l) => skip.has(l.toLowerCase()));
      waiting.push({ project, issue, why: label ? `held by “${label}”` : "held by a label" });
    } else if (issue.state === "next") upNext.push({ project, issue }); // on the next list, though the pull's rank does not name it yet
  }
  return { queued, upNext, waiting };
}

/** Every project's lists, filtered by the search box's words, in the projects' order. */
export function nextLists(projects: string[], audits: Record<string, IssueAudit | undefined>, parks: Record<string, ParkView[] | undefined>, query = "", pipelines: Record<string, PipelineView | undefined> = {}): NextLists {
  const out: NextLists = { queued: [], upNext: [], waiting: [] };
  for (const project of projects) {
    const audit = audits[project];
    if (!audit) continue;
    const lists = projectLists(project, audit, parks[project], pipelines[project]);
    for (const k of ["queued", "upNext", "waiting"] as const) out[k].push(...lists[k].filter((r) => matches(r.issue, query)));
  }
  return out;
}

/** Rows grouped by project in the projects' order, each group cut to `cap` with how many more it holds. */
export function groupRows(rows: NextRow[], projects: string[], cap: number): Array<{ project: string; rows: NextRow[]; total: number; more: number }> {
  return projects
    .map((project) => {
      const mine = rows.filter((r) => r.project === project);
      return { project, rows: mine.slice(0, cap), total: mine.length, more: Math.max(0, mine.length - cap) };
    })
    .filter((g) => g.total > 0);
}

/** The park words typed in the row's field, made into what the park endpoint reads: `3 days` → `wait 3 days`. */
export function waitWords(text: string): string {
  const t = text.trim();
  return /^wait\b/i.test(t) ? t : `wait ${t}`;
}
