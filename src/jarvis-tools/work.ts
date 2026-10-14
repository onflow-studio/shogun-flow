// How the work goes, by voice: why nothing (or what) starts, a project's week, what the agents are doing
// now, the activity log, past runs, parked issues and the most stuck project. Lookups only, through the
// board's own endpoints (a project's state, timeline, history and parks, the feed, the activity log, Home).
import { ACTIVITY_KINDS, who, type ActivityRow } from "../activity.ts";
import type { AttentionView } from "../attention.ts";
import type { DispatchPlan } from "../core/dispatcher.ts";
import type { ParkView } from "../core/park.ts";
import type { FinishedRun, Run } from "../core/types.ts";
import type { FeedRun } from "../team.ts";
import type { TimelineView } from "../timeline.ts";
import { issueSaid, limitSaid, spanSaid, whenSaid } from "./numbers.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** Lines read per list; the rest are counted. */
export const SAY_AT_MOST = 5;
/** Events `search_activity` reads out. */
export const ACTIVITY_MAX = 6;

const short = (project: string) => project.slice(project.indexOf("/") + 1);
const base = (project: string) => `/api/p/${encodeURIComponent(project)}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());
const oneLine = (s: string, max = 160) => {
  const l = (s.split("\n").find((x) => x.trim()) ?? "").trim();
  return l.length > max ? `${l.slice(0, max)}…` : l;
};
/** Refs as said: `PR #41` is `pull request 41`, `#42` is `issue 42`. */
export const refsSaid = (s: string) => s.replace(/\b(?:PR|pull request)\s*#(\d+)/gi, "pull request $1").replace(/#(\d+)/g, "issue $1");
function some<T>(list: T[], say: (x: T) => string, max = SAY_AT_MOST): string {
  const shown = list.slice(0, max).map(say).join("; ");
  return list.length > max ? `${shown}; and ${list.length - max} more` : shown;
}

function resolve(args: ToolArgs, ctx: ToolCtx): { project: string } | { missing: string } {
  const project = projectOf(text(args, "project"), ctx.projects());
  return project ? { project } : { missing: noProject(text(args, "project"), ctx.projects()) };
}
/** One project when named, else every one. */
function projectsOf(args: ToolArgs, ctx: ToolCtx): { projects: string[] } | { missing: string } {
  const arg = text(args, "project");
  if (!arg) return { projects: ctx.projects() };
  const p = projectOf(arg, ctx.projects());
  return p ? { projects: [p] } : { missing: noProject(arg, ctx.projects()) };
}

// ---- why waiting ----

/** What `GET /api/p/:project/state` gives that the answer is read from. */
export interface StateView {
  project: string;
  mode: "dry" | "live";
  started?: boolean;
  settings: { maxAgents: number };
  plan: (DispatchPlan & { at: number; error: string | null }) | null;
  runs: Run[];
  heartbeat: { lookedAt: number | null; nextAt: number | null; limit: string | null };
}

const issueName = (i: { id: string; title: string }) => `${issueSaid(i.id)}, ${i.title}`;

/** Why nothing (or what) starts on a project, in a few sentences. */
export function waitingText(s: StateView, now: number): string {
  const name = short(s.project);
  const out: string[] = [];
  if (s.started === false) out.push(`${name} is still on its setup page: nothing starts until you press Start.`);
  else if (s.mode === "dry") out.push(`${name} is in a dry run: it plans but starts nothing.`);
  out.push(`${plural(s.runs.length, "agent", "agents")} at work out of ${s.settings.maxAgents}.`);
  if (s.heartbeat.limit) out.push(`${limitSaid(s.heartbeat.limit)}: nothing starts until then.`);
  const plan = s.plan;
  if (!plan) {
    out.push("It has not looked at the issues yet since the daemon started.");
    return out.join(" ");
  }
  if (plan.error) out.push(`The last look failed: ${oneLine(plan.error)}.`);
  if (plan.held) out.push(`New starts are ${oneLine(plan.held)}.`);
  if (plan.start.length) out.push(`${s.mode === "live" ? "Starting" : "Would start"}: ${some(plan.start, issueName)}.`);
  if (plan.waiting.length) out.push(`Waiting: ${some(plan.waiting, (w) => `${issueName(w.issue)}, ${refsSaid(w.reason)}`)}.`);
  if (!plan.start.length && !plan.waiting.length) out.push("Nothing is queued to build or to plan.");
  else if (!plan.start.length && plan.free === 0 && !plan.held) out.push("No place is free.");
  else if (plan.free > 0) out.push(`${plural(plan.free, "place is", "places are")} free.`);
  const looked = s.heartbeat.lookedAt ?? plan.at;
  const next = s.heartbeat.nextAt;
  out.push(`Last looked ${spanSaid(now - looked)} ago${next != null && next > now ? `, next look in ${spanSaid(next - now)}` : ""}.`);
  return out.join(" ");
}

export const whyWaiting: JarvisTool = {
  name: "why_waiting",
  description: "Says why nothing starts on a project, or what starts: the mode, agents at work against the cap, the usage limit, what the next pass starts, each waiting issue with why it waits, a hold on the machine, free places and when the daemon looks next. Use it when the owner asks why nothing is moving or what is next to start.",
  parameters: { properties: { project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" } }, required: ["project"] },
  mark: () => "reading why work waits",
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("missing" in r) return r.missing;
    return waitingText(await ctx.call<StateView>("GET", `${base(r.project)}/state`), ctx.now());
  },
};

// ---- a project's week ----

/** The issues in motion by day, briefly. */
export function weekText(project: string, view: TimelineView): string {
  if (!view.count) return `Nothing moved on ${short(project)} this week.`;
  const out = [`${short(project)}: ${plural(view.count, "issue", "issues")} this week, ${view.moving} still moving.`];
  for (const day of view.days.slice(0, 4)) {
    const merged = day.items.filter((i) => i.merged);
    const rest = day.items.filter((i) => !i.merged);
    const parts: string[] = [];
    if (rest.length) parts.push(some(rest, (i) => `${issueSaid(i.issue)}, ${i.title}: ${refsSaid(i.now)}`, 3));
    if (merged.length) parts.push(`merged: ${some(merged, (i) => issueSaid(i.issue), 4)}`);
    out.push(`${cap(day.day)}: ${parts.join("; ")}.`);
  }
  if (view.days.length > 4) out.push(`And ${plural(view.days.length - 4, "earlier day", "earlier days")}.`);
  return out.join(" ");
}

export const projectWeek: JarvisTool = {
  name: "project_week",
  description: "Tells a project's week: the issues in motion, by day, newest first, each with where it stands now, and which merged. Use it when the owner asks how a project's week went or what it has been working on.",
  parameters: { properties: { project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" } }, required: ["project"] },
  mark: () => "reading the week",
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("missing" in r) return r.missing;
    return weekText(r.project, await ctx.call<TimelineView>("GET", `${base(r.project)}/timeline`));
  },
};

// ---- agents now ----

export type FeedEntry = FeedRun & { project: string };

/** What each live or recent run is doing, its newest line, the top few. */
export function agentsText(feed: FeedEntry[], all: boolean, now: number): string {
  if (!feed.length) return "No agent has worked in the last day.";
  const live = feed.filter((f) => f.run.ended_at == null);
  const out = [live.length ? `${plural(live.length, "agent", "agents")} at work.` : "No agent at work now; the latest runs:"];
  for (const f of feed.slice(0, SAY_AT_MOST)) {
    const where = all ? ` on ${short(f.project)}` : "";
    const head = `The ${f.run.role} on ${issueSaid(f.run.issue)}${where}`;
    const state = f.run.ended_at == null ? "" : `, ended ${spanSaid(now - f.run.ended_at)} ago${f.ending ? `: ${f.ending}` : ""}`;
    const line = f.items[0] ? `: ${refsSaid(oneLine(f.items[0].text, 120))}` : "";
    out.push(`${head}${state}${line}.`);
  }
  if (feed.length > SAY_AT_MOST) out.push(`And ${plural(feed.length - SAY_AT_MOST, "more run", "more runs")}.`);
  return out.join(" ");
}

export const agentsNow: JarvisTool = {
  name: "agents_now",
  description: "Says what the agents are doing right now: each live run (or the latest ones) with its role, issue and its newest line, the top five. Use it when the owner asks what the agents are up to.",
  parameters: { properties: { project: { type: "string", description: "A project as the brief names it, or leave it out for every project" } } },
  mark: () => "looking at the agents",
  async run(args, ctx) {
    const r = projectsOf(args, ctx);
    if ("missing" in r) return r.missing;
    const { feed } = await ctx.call<{ feed: FeedEntry[] }>("GET", "/api/feed");
    const mine = feed.filter((f) => r.projects.includes(f.project));
    const live = mine.filter((f) => f.run.ended_at == null);
    return agentsText(live.length ? [...live, ...mine.filter((f) => f.run.ended_at != null)] : mine, r.projects.length > 1, ctx.now());
  },
};

// ---- the activity log ----

/** Who did it, as said. */
const whoSaid = (e: ActivityRow) => {
  const w = who(e);
  return w === "owner" ? "you" : w === "shogun" ? "shogun-flow" : w;
};

export function activityText(events: ActivityRow[], all: boolean, now: number): string {
  if (!events.length) return "Nothing in the activity log matches.";
  return events
    .slice(0, ACTIVITY_MAX)
    .map((e) => `${cap(whoSaid(e))}${e.issue && !/#\d/.test(e.summary) ? ` on ${issueSaid(e.issue)}` : ""}: ${refsSaid(oneLine(e.summary, 140))}, ${whenSaid(e.ts, now)}${all ? `, on ${short(e.project)}` : ""}.`)
    .join(" ");
}

export const searchActivity: JarvisTool = {
  name: "search_activity",
  description: `Searches the activity log, newest first: who did what and when, the latest ${ACTIVITY_MAX}. Words narrow it (an issue number, a word in the summary); a kind keeps one kind: ${ACTIVITY_KINDS.join(", ")} or merges. Use it when the owner asks who changed something, when something happened, or what happened lately.`,
  parameters: {
    properties: {
      project: { type: "string", description: "A project as the brief names it, or leave it out for every project" },
      words: { type: "string", description: "What to look for: #42, auto-merge, a word" },
      kind: { type: "string", description: "One kind of event", enum: [...ACTIVITY_KINDS, "merges"] },
    },
  },
  mark: (args) => `searching the activity${text(args, "words") ? ` for ${text(args, "words", 40)}` : ""}`,
  async run(args, ctx) {
    const r = projectsOf(args, ctx);
    if ("missing" in r) return r.missing;
    const q = new URLSearchParams();
    const words = text(args, "words", 200);
    const kind = text(args, "kind", 20).toLowerCase();
    if (words) q.set("q", words);
    if (kind && ([...ACTIVITY_KINDS, "merges"] as string[]).includes(kind)) q.set("kind", kind);
    const qs = q.toString() ? `?${q}` : "";
    const one = text(args, "project") && r.projects.length === 1;
    const path = one ? `${base(r.projects[0]!)}/activity${qs}` : `/api/activity${qs}`;
    const { events } = await ctx.call<{ events: ActivityRow[] }>("GET", path);
    return activityText(events, !one && ctx.projects().length > 1, ctx.now());
  },
};

// ---- past runs ----

export function pastText(project: string, runs: FinishedRun[], now: number): string {
  if (!runs.length) return `No finished run on ${short(project)} matches.`;
  const latest = [...runs].sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0)).slice(0, SAY_AT_MOST);
  const out = [`The last finished runs on ${short(project)}:`];
  for (const r of latest) {
    const ending = r.merged_at ? "merged" : r.outcome ? oneLine(r.outcome, 80) : r.status;
    out.push(`the ${r.role} on ${issueSaid(r.issue)}, ${r.title}, ${refsSaid(ending)}, ${r.ended_at ? whenSaid(r.ended_at, now) : ""}${r.touches ? `, ${plural(r.touches, "touch", "touches")} from you` : ""};`);
  }
  return out.join(" ").replace(/;$/, ".");
}

export const pastRuns: JarvisTool = {
  name: "past_runs",
  description: "Says the last finished runs on a project, with each one's role, issue, how it ended and when; words narrow them to an issue number or a word in the title. Use it when the owner asks how recent runs went, or what happened to the runs on an issue.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      words: { type: "string", description: "An issue (#42) or words of its title" },
    },
    required: ["project"],
  },
  mark: () => "reading past runs",
  async run(args, ctx) {
    const r = resolve(args, ctx);
    if ("missing" in r) return r.missing;
    const words = text(args, "words", 200).replace(/^issue\s+(\S+)$/i, "#$1");
    const page = await ctx.call<{ runs: FinishedRun[] }>("GET", `${base(r.project)}/history?limit=20${words ? `&q=${encodeURIComponent(words)}` : ""}`);
    return pastText(r.project, page.runs, ctx.now());
  },
};

// ---- parks ----

export function parksText(rows: Array<{ project: string; parks: ParkView[] }>, all: boolean): string {
  const total = rows.reduce((t, r) => t + r.parks.length, 0);
  if (!total) return all ? "No issue is parked on any project." : `No issue is parked on ${short(rows[0]!.project)}.`;
  const out = [`${plural(total, "issue is", "issues are")} parked.`];
  for (const r of rows.filter((x) => x.parks.length)) out.push(`${all ? `On ${short(r.project)}: ` : ""}${some(r.parks, (p) => `${issueSaid(p.issue)}, ${refsSaid(p.line)}`)}.`);
  return out.join(" ");
}

export const listParks: JarvisTool = {
  name: "list_parks",
  description: "Says the parked issues, each with what it waits for and since when, on one project or every project. Use it when the owner asks what is parked or waiting on something outside.",
  parameters: { properties: { project: { type: "string", description: "A project as the brief names it, or leave it out for every project" } } },
  mark: () => "reading parked issues",
  async run(args, ctx) {
    const r = projectsOf(args, ctx);
    if ("missing" in r) return r.missing;
    const rows = await Promise.all(r.projects.map(async (project) => ({ project, parks: (await ctx.call<{ parks: ParkView[] }>("GET", `${base(project)}/parks`)).parks })));
    return parksText(rows, r.projects.length > 1);
  },
};

// ---- most stuck ----

/** A project's row of `GET /api/overview`, what ranking needs. */
export interface OverviewRow {
  project: string;
  mode: "dry" | "live";
  started: boolean;
  runs: number;
  pulse: { state: "needs" | "working" | "stopped" | "quiet" | "off" | "setup"; line: string; lastActivity: number | null };
}

const RANK: Record<OverviewRow["pulse"]["state"], number> = { stopped: 0, needs: 1, quiet: 2, working: 3, off: 4, setup: 5 };

/** How stuck a project is: its state first, then the stopped items that are real, then how long nothing moved. */
export function stuckScore(row: OverviewRow, home: Pick<AttentionView, "stopped" | "needs"> | null, now: number): number {
  const real = home?.stopped.filter((s) => !s.quiet).length ?? 0;
  const idle = row.pulse.lastActivity == null ? 0 : Math.min(48, (now - row.pulse.lastActivity) / 3_600_000);
  return (5 - RANK[row.pulse.state]) * 1000 + real * 50 + (home?.needs.length ?? 0) * 10 + idle;
}

export function mostStuckText(rows: Array<{ row: OverviewRow; home: Pick<AttentionView, "stopped" | "needs"> | null }>, now: number): string {
  const live = rows.filter((r) => r.row.started && r.row.mode === "live");
  if (!live.length) return "No project is live, so none is stuck.";
  const ranked = [...live].sort((a, b) => stuckScore(b.row, b.home, now) - stuckScore(a.row, a.home, now));
  const top = ranked[0]!;
  const name = short(top.row.project);
  const state = top.row.pulse.state;
  if (state === "working" || (state === "quiet" && !top.home?.stopped.some((s) => !s.quiet))) return `Nothing is stuck. ${cap(name)} ${state === "working" ? "is at work" : "is quiet"}: ${refsSaid(top.row.pulse.line)}`;
  const out = [`${cap(name)} is the most stuck${state === "needs" ? ": it waits on you" : ""}.`];
  const stops = top.home?.stopped.filter((s) => !s.quiet) ?? [];
  if (stops.length) out.push(cap(some(stops, (s) => `${s.issue ? `${issueSaid(s.issue)}: ` : ""}${refsSaid(oneLine(s.reason, 120))}${s.since ? `, for ${spanSaid(now - s.since)}` : ""}`, 3)) + ".");
  if (top.home?.needs.length) out.push(`${plural(top.home.needs.length, "thing waits", "things wait")} on you there.`);
  if (!stops.length && !top.home?.needs.length) out.push(refsSaid(top.row.pulse.line));
  const next = ranked[1];
  if (next && ["stopped", "needs"].includes(next.row.pulse.state)) out.push(`Next, ${short(next.row.project)}: ${refsSaid(next.row.pulse.line)}`);
  return out.join(" ");
}

export const mostStuck: JarvisTool = {
  name: "most_stuck",
  description: "Finds the most stuck project across the board and says why: what stopped and for how long, what waits on the owner, and the runner-up. Use it when the owner asks where things are stuck or what to look at first.",
  parameters: { properties: {} },
  mark: () => "looking for what is stuck",
  async run(_args, ctx) {
    const o = await ctx.call<{ projects: OverviewRow[] }>("GET", "/api/overview");
    const rows = await Promise.all(
      o.projects.map(async (row) => ({ row, home: row.started && row.mode === "live" ? await ctx.call<AttentionView>("GET", `${base(row.project)}/home`).catch(() => null) : null })),
    );
    return mostStuckText(rows, ctx.now());
  },
};

export const workTools: JarvisTool[] = [whyWaiting, projectWeek, agentsNow, searchActivity, pastRuns, listParks, mostStuck];
