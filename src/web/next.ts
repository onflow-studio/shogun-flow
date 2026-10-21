// Next's lists (SPEC "Next"), pure: from each project's issues audit and its parked issues, what is lined up
// (the ranked next list), the backlog nobody queued, and what waits; the issues already in motion (queued to
// build or plan, at work, under review) are Now's and left out.

import type { AuditIssue, IssueAudit, ParkView, PipelineView } from "./api.ts";
import { issueRef } from "./api.ts";

/** An issue on one of Next's lists, with its project and, on Waiting, what holds it. */
export interface NextRow {
  project: string;
  issue: AuditIssue;
  /** On Waiting: `until Oct 28`, `held by “blocked”`. */
  why?: string;
}

export interface NextLists {
  upNext: NextRow[];
  backlog: NextRow[];
  waiting: NextRow[];
}

/** The states Now shows: queued to build or to plan, at work, or with a pull request. */
export const IN_MOTION: ReadonlySet<AuditIssue["state"]> = new Set(["ready", "plan", "working", "review"]);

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

/** The issues a project's pipeline holds (Now's cards), but the merged: the audit can still call one open while its pull request waits. */
export function onNow(pipeline: PipelineView | undefined): Set<string> {
  return new Set((pipeline?.stages ?? []).filter((s) => s.key !== "merged").flatMap((s) => s.items.map((i) => i.issue)));
}

/** A project's three lists from its audit and its parks, leaving out what is on Now. */
export function projectLists(project: string, audit: IssueAudit, parks: ParkView[] = [], now: ReadonlySet<string> = new Set()): NextLists {
  const parked = new Map(parks.map((p) => [p.issue, p]));
  const byId = new Map(audit.issues.map((i) => [i.id, i]));
  const human = (i: AuditIssue) => i.labels.some((l) => l.toLowerCase() === "human task");
  const skip = new Set(audit.skipLabels.map((l) => l.toLowerCase()));

  // The ranked list: the pull's order when the tracker has a next list, else the audit's own next issues in its order.
  const ranked = audit.pull ? audit.pull.next.map((id) => byId.get(id)).filter((i): i is AuditIssue => !!i) : audit.issues.filter((i) => i.state === "next");
  const upNext = ranked.filter((i) => i.state === "next" && !parked.has(i.id) && !now.has(i.id)).map((issue) => ({ project, issue }));
  const lined = new Set(upNext.map((r) => r.issue.id));

  const waiting: NextRow[] = [];
  const backlog: NextRow[] = [];
  for (const issue of audit.issues) {
    if (IN_MOTION.has(issue.state) || lined.has(issue.id) || now.has(issue.id)) continue;
    const park = parked.get(issue.id);
    if (park) waiting.push({ project, issue, why: park.line });
    else if (issue.state === "skipped") {
      if (human(issue)) continue;
      const label = issue.labels.find((l) => skip.has(l.toLowerCase()));
      waiting.push({ project, issue, why: label ? `held by “${label}”` : "held by a label" });
    } else if (issue.state === "open" || issue.state === "next") backlog.push({ project, issue });
  }
  return { upNext, backlog, waiting };
}

/** Every project's lists, filtered by the search box's words, in the projects' order. */
export function nextLists(projects: string[], audits: Record<string, IssueAudit | undefined>, parks: Record<string, ParkView[] | undefined>, query = "", pipelines: Record<string, PipelineView | undefined> = {}): NextLists {
  const out: NextLists = { upNext: [], backlog: [], waiting: [] };
  for (const project of projects) {
    const audit = audits[project];
    if (!audit) continue;
    const lists = projectLists(project, audit, parks[project], onNow(pipelines[project]));
    for (const k of ["upNext", "backlog", "waiting"] as const) out[k].push(...lists[k].filter((r) => matches(r.issue, query)));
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

/** What the product manager's opening counts: the open issues nobody queued (backlog and up next), the vague ones and the big ones among them. */
export function pmCounts(lists: Pick<NextLists, "upNext" | "backlog">): { open: number; lined: number; vague: number; large: number } {
  const open = [...lists.upNext, ...lists.backlog];
  return {
    open: open.length,
    lined: lists.upNext.length,
    vague: open.filter((r) => r.issue.flags.includes("no-done-when")).length,
    large: open.filter((r) => r.issue.flags.includes("large")).length,
  };
}

/** The project the product manager talks about: the one picked, else the one with the most open issues nobody queued (the first in the list on a tie). */
export function pmProject(picked: string | null, projects: string[], audits: Record<string, IssueAudit | undefined>, parks: Record<string, ParkView[] | undefined> = {}): string | null {
  if (picked) return picked;
  let best: string | null = null;
  let most = -1;
  for (const p of projects) {
    const audit = audits[p];
    if (!audit) continue;
    const n = pmCounts(projectLists(p, audit, parks[p])).open;
    if (n > most) (best = p), (most = n);
  }
  return best ?? projects[0] ?? null;
}

/** The product manager's opening line: the open count (in bold on the page), then the project and whether anything is lined up. */
export function pmOpening(open: number, lined: number, project: string): { count: string; rest: string } {
  return { count: `${open} open ${open === 1 ? "issue" : "issues"}`, rest: ` in ${project} and ${lined ? `${lined} lined up` : "nothing lined up"}. I only suggest: nothing changes until you accept.` };
}

/** The park words typed in the row's field, made into what the park endpoint reads: `3 days` → `wait 3 days`. */
export function waitWords(text: string): string {
  const t = text.trim();
  return /^wait\b/i.test(t) ? t : `wait ${t}`;
}
