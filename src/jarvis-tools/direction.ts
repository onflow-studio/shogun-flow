// Where a project is going: its goal, what is being worked on now, what is lined up, the product
// manager's suggestions and the backlog's trouble, read out; and the owner's say on it by voice: the
// goal, a suggestion, the next list's rank. All through What's next's own endpoints, so a word does
// what the click does.
import type { IssueAudit } from "../audit.ts";
import type { LinedUpIssue, NowItem, Suggestion, WhatsNextView } from "../whatsnext.ts";
import { spanSaid } from "./numbers.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** Items read out per list; the rest are counted. */
const SAY_AT_MOST = 5;
/** The goal the voice may set, at most: a sentence or two. */
const GOAL_MAX = 600;
const ISSUE = /^([A-Za-z]+-\d+|\d+)$/;

const short = (project: string) => project.slice(project.indexOf("/") + 1);
const base = (project: string) => `/api/p/${encodeURIComponent(project)}`;
/** `#12` as it is said: `issue 12`; a key like ENG-123 stays. */
const spoken = (s: string) => s.replace(/#(\d+)/g, "issue $1");
const said = (id: string) => (/^\d+$/.test(id) ? `issue ${id}` : id);
const title = (t: string) => `"${t.length > 80 ? `${t.slice(0, 79)}…` : t}"`;
const sentence = (s: string) => {
  const t = s.trim();
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}${/[.?!]$/.test(t) ? "" : "."}` : "";
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
function some<T>(list: T[], say: (x: T, i: number) => string): string {
  const shown = list.slice(0, SAY_AT_MOST).map(say).join(", ");
  return list.length > SAY_AT_MOST ? `${shown}, and ${list.length - SAY_AT_MOST} more` : shown;
}

/** An issue id as the voice gives it: `12`, `#12`, `issue 12`, `ENG-123`; null when it is none. */
export function issueArg(raw: string): string | null {
  const id = raw
    .trim()
    .replace(/^issue\s+/i, "")
    .replace(/^#/, "")
    .trim();
  return ISSUE.test(id) ? id : null;
}

/** The project an argument names, or the words saying there is none. */
function resolve(args: ToolArgs, ctx: ToolCtx): { project: string } | { error: string } {
  const project = projectOf(text(args, "project"), ctx.projects());
  return project ? { project } : { error: noProject(text(args, "project"), ctx.projects()) };
}
function must(args: ToolArgs, ctx: ToolCtx): string {
  const r = resolve(args, ctx);
  if ("error" in r) throw new Error(r.error);
  return r.project;
}

/** The audit's findings in one sentence: nothing queued, vague issues, large ones. */
export function findingsText(audit: Pick<IssueAudit, "findings">): string {
  const out: string[] = [];
  for (const f of audit.findings) {
    if (f.kind === "nothing-ready") out.push("nothing is queued");
    if (f.kind === "no-done-when") out.push(`${plural(f.issues.length, "issue says", "issues say")} nothing about when it is done`);
    if (f.kind === "large") out.push(`${plural(f.issues.length, "issue looks", "issues look")} larger than one pull request`);
  }
  return out.length ? `In the backlog: ${out.join("; ")}.` : "Nothing in the backlog looks like it would stall.";
}

/** One live run as said: `issue 20 "Cache the cart", building for 25 minutes`, the role when it is not the builder, and when it waits on the owner. */
const nowLine = (x: NowItem, now: number) => `${said(x.issue)} ${title(x.title)}, ${x.word}${x.role !== "builder" && x.stage !== "line" ? ` by the ${x.role}` : ""} for ${spanSaid(now - x.since)}${x.held ? ", waiting on you" : ""}`;

/** Where a project is going, in spoken sentences. `audit` is null when the issues could not be read. */
export function directionText(project: string, view: WhatsNextView, audit: IssueAudit | null, now = Date.now()): string {
  const out: string[] = [];
  const name = short(project);
  out.push(view.goal ? `The goal of ${name}: ${sentence(view.goal.replace(/\s+/g, " "))}` : `${name} has no goal yet.`);
  out.push(view.now.length ? `Being worked on now: ${some(view.now, (x) => nowLine(x, now))}.` : "Nothing is being worked on now.");
  const lined = view.linedUp;
  const line = (i: LinedUpIssue) => `${said(i.id)} ${title(i.title)}${i.waits ? `, ${spoken(i.waits)}` : ""}`;
  if (lined) {
    if (lined.build.length) out.push(`Queued to build, in the order they start: ${some(lined.build, line)}.`);
    if (lined.plan.length) out.push(`Queued to plan: ${some(lined.plan, line)}.`);
    if (lined.next.length) out.push(`On the next list, in rank order: ${some(lined.next, (i, n) => `${n + 1}, ${line(i)}`)}.`);
    if (!lined.build.length && !lined.plan.length && !lined.next.length) out.push(view.now.length ? "Nothing is lined up after these." : "Nothing is lined up.");
  } else out.push(`I could not read its issues${view.error ? `: ${view.error.replace(/^could not read the issues: /, "")}` : ""}.`);
  const pull = audit?.pull;
  if (pull) out.push(pull.on ? `Pull is on, keeping ${plural(pull.target, "issue", "issues")} queued: ${spoken(pull.line)}.` : "Pull is off: the next list does not feed the queue.");
  if (view.suggestions.length) {
    out.push(`The product manager suggests: ${some(view.suggestions, (s: Suggestion) => `${spoken(s.what)} ${title(s.title)}, because ${s.why.replace(/[.\s]+$/, "")}`)}.`);
  } else out.push(view.role.exists ? `No open suggestions from the product manager${view.role.on ? "" : ", which is off"}.` : "No product manager on this project.");
  if (audit) out.push(findingsText(audit));
  return out.join(" ");
}

export const projectDirection: JarvisTool = {
  name: "project_direction",
  description: "Where a project is going: its goal, what is being worked on now (each live run's issue, stage and how long), what is queued to build and to plan with what each waits for, the next list in rank order, whether pull is on, the product manager's open suggestions with why, and what in the backlog would stall. Use it when the owner asks about direction, priorities, the goal, what is being worked on, what comes next or what the product manager thinks.",
  parameters: {
    properties: { project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" } },
    required: ["project"],
  },
  mark: (args) => `direction of ${short(text(args, "project", 80)) || "a project"}`,
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("error" in r) return r.error;
    const view = await ctx.call<WhatsNextView>("GET", `${base(r.project)}/whats-next`);
    const audit = view.linedUp ? await ctx.call<IssueAudit>("GET", `${base(r.project)}/issues/audit`).catch(() => null) : null;
    return directionText(r.project, view, audit, ctx.now());
  },
};

const goalArg = (args: ToolArgs) => text(args, "goal", GOAL_MAX).replace(/\s+/g, " ");

export const setGoal: JarvisTool = {
  name: "set_goal",
  description: "Sets a project's goal, what the product manager reads the backlog against. Shape the owner's words into one or two plain sentences saying what the project is for now, in the owner's own terms, with no list and no hype; the question it returns reads them back. An empty goal clears it.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      goal: { type: "string", description: "The goal in one or two plain sentences; empty to clear it" },
    },
    required: ["project", "goal"],
  },
  mark: (args) => `goal of ${short(text(args, "project", 80)) || "a project"}`,
  acts: true,
  async readback(args, ctx) {
    const name = short(must(args, ctx));
    const goal = goalArg(args);
    return goal ? `Set the goal of ${name} to: ${sentence(goal)} Right?` : `Clear the goal of ${name}?`;
  },
  async run(args, ctx) {
    const project = must(args, ctx);
    const goal = goalArg(args);
    await ctx.call("POST", `${base(project)}/goal`, { goal });
    return goal ? `The goal of ${short(project)} is set.` : `The goal of ${short(project)} is cleared.`;
  },
};

/** The open suggestion on an issue, from What's next. */
async function suggestionOf(args: ToolArgs, ctx: ToolCtx): Promise<{ project: string; s: Suggestion }> {
  const project = must(args, ctx);
  const raw = text(args, "suggestion", 80);
  const id = issueArg(raw);
  const words = raw.trim().toLowerCase();
  if (!id && !words) throw new Error("say which issue the suggestion is about, or the title of the new issue it proposes");
  const view = await ctx.call<WhatsNextView>("GET", `${base(project)}/whats-next`);
  // A proposed new issue has no id yet: it is named by its title, or words of it.
  const s = (id ? view.suggestions.find((x) => x.issue.toLowerCase() === id.toLowerCase()) : undefined) ?? view.suggestions.find((x) => !x.issue && (x.title.toLowerCase() === words || x.title.toLowerCase().includes(words)));
  if (!s) {
    const names = view.suggestions.map((x) => (x.issue ? said(x.issue) : `the new issue ${x.title}`));
    throw new Error(`there is no open suggestion on ${id ? said(id) : raw.trim()} in ${short(project)}${names.length ? `; there are on ${names.join(", ")}` : ""}`);
  }
  return { project, s };
}
const accepts = (args: ToolArgs) => args.accept === true || args.accept === "true";

export const answerSuggestion: JarvisTool = {
  name: "answer_suggestion",
  description: "Accepts or rejects one of the product manager's open suggestions on a project, named by the issue it is about, or for a proposed new issue by its title. Accepting makes the move (queue to build or plan, line it up next, later, won't do, close as a duplicate, split, or file a new issue, and build it when it says so); rejecting leaves the issue as it is and files nothing.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      suggestion: { type: "string", description: "The issue the suggestion is about, without #: 42, or ENG-123; for a proposed new issue, its title or words of it" },
      accept: { type: "boolean", description: "True to accept the suggestion, false to reject it" },
    },
    required: ["project", "suggestion", "accept"],
  },
  mark: (args) => `${accepts(args) ? "accept" : "reject"} the suggestion on ${text(args, "suggestion", 40) || "an issue"}`,
  acts: true,
  async readback(args, ctx) {
    const { project, s } = await suggestionOf(args, ctx);
    const move = spoken(s.what);
    return accepts(args) ? `Accept the product manager's suggestion in ${short(project)}: ${move}?` : `Reject the product manager's suggestion to ${move}, in ${short(project)}?`;
  },
  async run(args, ctx) {
    const { project, s } = await suggestionOf(args, ctx);
    const accept = accepts(args);
    await ctx.call("POST", `${base(project)}/suggestions/${s.card}/${accept ? "accept" : "reject"}`);
    return accept ? `Done: ${spoken(s.what)}.` : s.issue ? `Rejected: ${said(s.issue)} stays as it is.` : `Rejected: nothing is filed.`;
  },
};

/** The issues the voice ranks, first to last, without repeats; throws on one that is not an id. */
export function rankArg(args: ToolArgs): string[] {
  const raw = text(args, "issues", 2000)
    .split(/[,;]|\band\b|\bthen\b/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const ids: string[] = [];
  for (const r of raw) {
    const id = issueArg(r);
    if (!id) throw new Error(`"${r.slice(0, 40)}" is not an issue id`);
    if (!ids.includes(id)) ids.push(id);
  }
  if (!ids.length) throw new Error("say which issues, first to last");
  return ids;
}

async function rankCheck(args: ToolArgs, ctx: ToolCtx): Promise<{ project: string; ids: string[] }> {
  const project = must(args, ctx);
  const ids = rankArg(args);
  const audit = await ctx.call<IssueAudit>("GET", `${base(project)}/issues/audit`);
  if (!audit.pull) throw new Error(`${short(project)}'s tracker has no next list`);
  const off = ids.filter((id) => !audit.pull!.next.includes(id));
  if (off.length) throw new Error(`${off.map(said).join(", ")} ${off.length === 1 ? "is" : "are"} not on the next list of ${short(project)}`);
  return { project, ids };
}

export const rankNext: JarvisTool = {
  name: "rank_next",
  description: "Ranks a project's next list, the issues pull feeds the queue from: the issues named go first, in the order given; the others follow in the tracker's order. Only issues already on the next list.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      issues: { type: "string", description: "The issue ids first to last, comma separated, without #: 12, 9, 4" },
    },
    required: ["project", "issues"],
  },
  mark: (args) => `rank the next list of ${short(text(args, "project", 80)) || "a project"}`,
  acts: true,
  async readback(args, ctx) {
    const { project, ids } = await rankCheck(args, ctx);
    return `Rank the next list of ${short(project)}: ${ids.map(said).join(", then ")}, and the rest after?`;
  },
  async run(args, ctx) {
    const { project, ids } = await rankCheck(args, ctx);
    await ctx.call("POST", `${base(project)}/next/rank`, { order: ids });
    return `The next list of ${short(project)} now starts with ${ids.map(said).join(", ")}.`;
  },
};

export const directionTools: JarvisTool[] = [projectDirection, setGoal, answerSuggestion, rankNext];
