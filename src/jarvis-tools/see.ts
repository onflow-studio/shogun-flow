// Seeing everything: a pull request as the daemon knows it, what a run is doing now, and an issue's
// story so far. Lookups only, each through the board's own endpoints, put in words to be spoken.
import { endingOf, issueRef, type Ending } from "../core/outcome.ts";
import { LIVE, type Card, type Checks, type PrState, type Run } from "../core/types.ts";
import type { LineItem, MergeItem } from "../core/runs.ts";
import { FEED_TYPES, feedItems } from "../team.ts";
import type { TimelineItem, TimelineView } from "../timeline.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** How many feed lines a run is read out with, the latest. */
export const FEED_LINES = 6;
/** How many of a pull request's files are named. */
export const TOP_FILES = 5;

/** A run as `GET /api/p/:project/issues/:issue/runs` and `/pr/:pr` give it. */
export type RunBrief = Pick<Run, "id" | "issue" | "title" | "role" | "status" | "stage"> & Partial<Pick<Run, "pr" | "started_at" | "ended_at">> & { ending: Ending | null };

/** A span as it is said: `just now`, `4 minutes`, `2 hours`, `3 days`. */
export function spoken(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (min < 1) return "under a minute";
  if (min < 60) return say(min, "minute");
  if (min < 48 * 60) return say(Math.floor(min / 60), "hour");
  return say(Math.floor(min / 1440), "day");
}

const ago = (at: number, now: number) => (now - at < 60_000 ? "just now" : `${spoken(now - at)} ago`);
const oneLine = (s: string, max = 200) => {
  const l = (s.split("\n").find((x) => x.trim()) ?? "").trim();
  return l.length > max ? `${l.slice(0, max)}…` : l;
};
/** An issue argument as the board names it: `42`, `SKL-12`; `#` dropped. */
const issueArg = (args: ToolArgs, key = "issue") => text(args, key, 40).replace(/^#/, "");
const projectPath = (project: string) => `/api/p/${encodeURIComponent(project)}`;

/** The project an argument names, or the words saying there is none. */
function resolve(args: ToolArgs, ctx: ToolCtx): { project: string } | { missing: string } {
  const project = projectOf(text(args, "project"), ctx.projects());
  return project ? { project } : { missing: noProject(text(args, "project"), ctx.projects()) };
}

const CHECKS: Record<Checks, string> = { green: "Checks green.", red: "Checks red", pending: "Checks running.", none: "No checks." };

const STATUS: Record<string, string> = {
  starting: "starting",
  working: "working",
  waiting: "waiting on a card for you",
  idle: "idle: its turn ended without an outcome",
  checking: "waiting on its pull request's checks",
};

/** A run in a few words: `builder working`, `reviewer ended: review ok`. */
const runWords = (r: RunBrief) => `${r.role} ${r.ending ? `ended: ${r.ending}` : (STATUS[r.status] ?? r.status)}`;

export interface PrInfo {
  pr: PrState | null;
  runs: RunBrief[];
  review: MergeItem["review"] | null;
  line: LineItem | null;
}

/** A pull request as Jarvis reads it out. */
export function prText(n: number, info: PrInfo, now: number): string {
  const { pr, runs, review, line } = info;
  const issue = runs.find((r) => r.issue)?.issue;
  const title = runs.find((r) => r.title)?.title;
  const out = [`Pull request #${n}${issue ? ` for ${issueRef(issue)}` : ""}${title ? `: ${title}` : ""}.`];
  if (!pr) out.push(runs.length ? "The code host did not answer, so its state is not known now." : "The code host did not answer, and no run on this board worked on it.");
  else {
    out.push(pr.state === "merged" ? `Merged${pr.mergedAt ? ` ${ago(pr.mergedAt, now)}` : ""}.` : pr.state === "closed" ? "Closed without merging." : "Open.");
    if (pr.state === "open") {
      out.push(pr.checks === "red" ? `${CHECKS.red}${pr.failed?.length ? `: ${pr.failed.slice(0, 6).join(", ")} failed.` : "."}` : CHECKS[pr.checks]);
      out.push(pr.mergeable === true ? "No conflicts." : pr.mergeable === false ? "It conflicts with its base." : "The code host has not said yet whether it conflicts.");
      if (pr.held) out.push("Held: the owner keeps it unmerged.");
    }
    if (pr.files) {
      const top = pr.files.slice(0, TOP_FILES);
      const more = pr.files.length - top.length;
      out.push(`It changes ${pr.files.length} file${pr.files.length === 1 ? "" : "s"}${top.length ? `: ${top.join(", ")}${more ? ` and ${more} more` : ""}` : ""}.`);
    }
  }
  if (review?.verdict === "ok") out.push(review.reread ? "The reviewer passed it, and reads it again after an update." : "The reviewer passed it.");
  else if (review?.verdict === "changes") out.push(`The reviewer asked for changes${review.reason ? `: ${oneLine(review.reason)}` : "."}`);
  else if (runs.length) out.push("No reviewer has passed it or asked for changes.");
  if (line) out.push(line.place != null ? `Merge line, place ${line.place}: ${line.text}.` : `Merge line: ${line.text}.`);
  if (runs.length) out.push(`Runs on it, oldest first: ${runs.map(runWords).join("; ")}.`);
  return out.join(" ");
}

export const readPr: JarvisTool = {
  name: "read_pr",
  description: "Reads one pull request: its title and issue, whether it is open or merged, its checks and which failed, conflicts, the reviewer's verdict, its place in the merge line, the runs on it and the files it changes. Use it when the owner asks about a pull request, or why one is red or not merged.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      pr: { type: "string", description: "The pull request's number, without #: 41" },
    },
    required: ["project", "pr"],
  },
  mark: (args) => `reading PR ${text(args, "pr", 20).replace(/^#/, "") || "?"}`,
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("missing" in r) return r.missing;
    const n = Number(text(args, "pr", 20).replace(/^#/, ""));
    if (!Number.isInteger(n) || n <= 0) return "That is not a pull request number.";
    return prText(n, await ctx.call<PrInfo>("GET", `${projectPath(r.project)}/pr/${n}`), ctx.now());
  },
};

/** What `GET /api/p/:project/runs/:id` gives that a run is read out from. */
export interface RunPage {
  run: Run;
  events: Array<{ id: number; ts: number; type: string; summary: string }>;
  cards: Card[];
}

const FEED = new Set(FEED_TYPES);

/** A run as Jarvis reads it out: who, on what, how it stands, its latest lines, its open cards. */
export function runText(page: RunPage, others: number, now: number): string {
  const { run, events, cards } = page;
  const ending = run.ended_at == null ? null : endingOf(run);
  const out = [`The ${run.role} on ${issueRef(run.issue)}${run.title ? `, ${run.title},` : ""}`];
  if (run.ended_at == null) {
    out[0] += ` is ${STATUS[run.status] ?? run.status}, ${spoken(now - run.started_at)} in.`;
    if (run.stage) out.push(`Now: ${oneLine(run.stage)}.`);
  } else {
    out[0] += ` ended ${ago(run.ended_at, now)}${ending ? `: ${ending}` : run.outcome ? `: ${oneLine(run.outcome, 120)}` : ""}. It ran ${spoken(run.ended_at - run.started_at)}.`;
  }
  if (run.pr != null) out.push(`Its pull request is #${run.pr}.`);
  if (others > 0) out.push(`${others} other run${others === 1 ? "" : "s"} on this issue before it.`);
  const items = feedItems(events.filter((e) => FEED.has(e.type))).slice(0, FEED_LINES);
  if (items.length) out.push("", "Latest, newest first:", ...items.map((i) => `${ago(i.ts, now)}: ${oneLine(i.text)}`));
  const open = cards.filter((c) => c.status === "open" || c.status === "pending");
  if (open.length) out.push("", ...open.map((c) => `Open card, ${c.kind}${c.status === "pending" ? " (triage reads it first)" : ""}: ${oneLine(c.question)}`));
  return out.join("\n");
}

export const readRun: JarvisTool = {
  name: "read_run",
  description: "Watches a run: the live run on an issue, or its latest one when none is live. Says its role, status, what it is doing now, how long it has run, its last few steps and its open card. Use it when the owner asks what an agent is doing on an issue or how a run went.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      issue: { type: "string", description: "The issue id as the brief writes it, without #: 42, or SKL-1185" },
      run: { type: "string", description: "A run's id, when the owner names one instead of an issue" },
    },
    required: ["project"],
  },
  mark: (args) => {
    const issue = issueArg(args);
    return issue ? `watching the run on ${issue}` : "watching a run";
  },
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("missing" in r) return r.missing;
    const base = projectPath(r.project);
    let id = text(args, "run", 80);
    let others = 0;
    if (!id) {
      const issue = issueArg(args);
      if (!issue) return "Name the issue, or the run.";
      const { runs } = await ctx.call<{ runs: RunBrief[] }>("GET", `${base}/issues/${encodeURIComponent(issue)}/runs`);
      if (!runs.length) return `No run on ${issueRef(issue)} in ${r.project} yet.`;
      // The live one: not ended, whatever its outcome says so far; else the latest.
      const pick = runs.filter((x) => x.ended_at == null || LIVE.includes(x.status)).at(-1) ?? runs.at(-1)!;
      id = pick.id;
      others = runs.length - 1;
    }
    // The run's page also captures 200 lines of its screen, which this summary never reads: the endpoint has no way to leave it out yet.
    return runText(await ctx.call<RunPage>("GET", `${base}/runs/${encodeURIComponent(id)}`), others, ctx.now());
  },
};

/** An issue's story as Jarvis reads it out, from its timeline line. */
export function storyText(item: TimelineItem, now: number): string {
  const out = [`${issueRef(item.issue)}: ${item.title}. ${item.merged ? (item.auto ? "Merged by auto-merge" : "Merged") : `Stage: ${item.stage}`}${item.live ? ", and live" : ""}.`];
  out.push(`Now: ${item.now}.`);
  if (item.steps.length) out.push("", "Its steps, oldest first:", ...item.steps.map((s) => (s.at ? `${s.text}, ${ago(s.at, now)}` : s.text)));
  if (item.runs.length) out.push("", `Runs: ${item.runs.map((r) => `${r.role} ${r.ending ?? STATUS[r.status] ?? r.status}`).join("; ")}.`);
  if (item.cards.length) out.push(...item.cards.map((c) => `Open card, ${c.kind}: ${oneLine(c.question)}`));
  return out.join("\n");
}

export const issueStory: JarvisTool = {
  name: "issue_story",
  description: "Tells what happened to an issue so far: each step with when (queued, planned, built, pull request, checks, review, merged, live), its runs and its open cards. Use it when the owner asks what happened to an issue or where it got stuck.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      issue: { type: "string", description: "The issue id as the brief writes it, without #: 42, or SKL-1185" },
    },
    required: ["project", "issue"],
  },
  mark: (args) => `reading the story of ${issueArg(args) || "an issue"}`,
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("missing" in r) return r.missing;
    const issue = issueArg(args);
    if (!issue) return "Name the issue.";
    const base = projectPath(r.project);
    const view = await ctx.call<TimelineView>("GET", `${base}/timeline`);
    const item = view.days.flatMap((d) => d.items).find((i) => i.issue.toLowerCase() === issue.toLowerCase());
    if (item) return storyText(item, ctx.now());
    // Off the timeline: nothing moved on it this week; its runs still say how it went.
    const { runs } = await ctx.call<{ runs: RunBrief[] }>("GET", `${base}/issues/${encodeURIComponent(issue)}/runs`);
    const last = runs.at(-1);
    if (!last) return `Nothing on this board has moved ${issueRef(issue)} in ${r.project}. read_issue says what it is.`;
    const when = last.ended_at != null ? `, ${ago(last.ended_at, ctx.now())}` : "";
    return `${issueRef(issue)}${last.title ? `: ${last.title}` : ""}. Nothing moved on it in the last week. Its runs, oldest first: ${runs.map(runWords).join("; ")}${when}.${last.pr != null ? ` Its pull request is #${last.pr}.` : ""}`;
  },
};
