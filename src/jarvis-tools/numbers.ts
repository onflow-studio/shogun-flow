// The numbers by voice: tokens used today or over the merged work, what shipped, an issue's tokens and
// touches, the agents' accounts and the machine's trends. Lookups only, through the board's own
// endpoints (Home's overview, Done, the runs on an issue, History, the accounts, Status's metrics),
// rounded for the ear. The board counts tokens, never money.
import type { AccountView } from "../core/accounts.ts";
import type { MergedPr, TokenStats, TouchStats, Usage, FinishedRun, Run } from "../core/types.ts";
import type { Slice } from "../core/metrics.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** Merged pull requests named by `shipped`, the latest. */
export const SHIPPED_NAMED = 3;

const DAY_MS = 86_400_000;
const short = (project: string) => project.slice(project.indexOf("/") + 1);
const base = (project: string) => `/api/p/${encodeURIComponent(project)}`;
const cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** An issue as it is said: `issue 42`; a key like ENG-123 stays. */
export const issueSaid = (id: string) => (/^\d+$/.test(id) ? `issue ${id}` : id);
const issueArg = (args: ToolArgs) => text(args, "issue", 40).replace(/^issue\s+/i, "").replace(/^#/, "").trim();

/** A count rounded for the ear: `950`, `about 12 thousand`, `about 4.2 million`, `about 1.3 billion`. */
export function roundSaid(n: number): string {
  const v = Math.max(0, Math.round(n));
  const one = (x: number) => (x >= 10 ? String(Math.round(x)) : String(Math.round(x * 10) / 10));
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `about ${one(v / 1000)} thousand`;
  if (v < 1_000_000_000) return `about ${one(v / 1_000_000)} million`;
  return `about ${one(v / 1_000_000_000)} billion`;
}
export const tokensSaid = (n: number) => `${roundSaid(n)} token${Math.round(n) === 1 ? "" : "s"}`;
const sum = (u: Usage) => u.input + u.output + u.cacheRead + u.cacheWrite;
const pct = (part: number, whole: number) => Math.round((100 * part) / Math.max(1, whole));

/** The split of a usage in one short sentence: what most of it was. */
export function splitSaid(u: Usage): string {
  const total = sum(u);
  if (!total) return "";
  const cache = u.cacheRead + u.cacheWrite;
  return `About ${pct(cache, total)} percent of it cache, ${pct(u.input, total)} percent input and ${pct(u.output, total)} percent output.`;
}

/** A span said aloud: `under a minute`, `12 minutes`, `2 hours`, `3 days`. */
export function spanSaid(ms: number): string {
  const min = Math.round(Math.max(0, ms) / 60_000);
  if (min < 1) return "under a minute";
  if (min < 90) return plural(min, "minute", "minutes");
  if (min < 48 * 60) return plural(Math.round(min / 60), "hour", "hours");
  return plural(Math.round(min / 1440), "day", "days");
}

/** A deploy's row words as said: `live 12 min after merge` → `live 12 minutes after merge`. */
export function earWords(s: string): string {
  return s
    .replace(/(\d+) h (\d+) min\b/g, (_, h, m) => `${plural(Number(h), "hour", "hours")} ${plural(Number(m), "minute", "minutes")}`)
    .replace(/(\d+) min\b/g, (_, m) => plural(Number(m), "minute", "minutes"))
    .replace(/(\d+) h\b/g, (_, h) => plural(Number(h), "hour", "hours"))
    .replace(/(\d+) s\b/g, (_, x) => plural(Number(x), "second", "seconds"))
    .replace(/(\d+) d\b/g, (_, x) => plural(Number(x), "day", "days"));
}

/** A moment said aloud, from now: `at 17:10`, `yesterday at 17:10`, `on Tuesday at 9:05`, `on 3 October`. */
export function whenSaid(at: number, now: number): string {
  const d = new Date(at);
  const clock = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (at >= midnight) return `today at ${clock}`;
  if (at >= midnight - DAY_MS) return `yesterday at ${clock}`;
  if (at >= midnight - 6 * DAY_MS) return `on ${d.toLocaleDateString("en-GB", { weekday: "long" })} at ${clock}`;
  return `on ${d.getDate()} ${d.toLocaleDateString("en-GB", { month: "long" })}`;
}

/** The project an argument names (optional: empty is every project), or the words saying there is none. */
function projectsOf(args: ToolArgs, ctx: ToolCtx): { projects: string[] } | { missing: string } {
  const arg = text(args, "project");
  if (!arg) return { projects: ctx.projects() };
  const p = projectOf(arg, ctx.projects());
  return p ? { projects: [p] } : { missing: noProject(arg, ctx.projects()) };
}

// ---- spend ----

/** What `GET /api/overview` gives that the tokens are read from. */
export interface OverviewTokens {
  tokensToday: Usage;
  projects: Array<{ project: string; tokensToday?: Usage }>;
}
/** What `GET /api/p/:project/done` gives. */
export interface DoneView {
  merged: { day: number; week: number };
  auto: { day: number; week: number };
  touches: TouchStats[];
  tokens: TokenStats[];
  since: number | null;
  now: number;
  pullRequests: MergedPr[];
  liveMedian: number | null;
}

const add = (a: Usage, b: Usage): Usage => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });
const ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Tokens by project in words: the total, the top project, the split. */
export function spendText(rows: Array<{ project: string; usage: Usage }>, what: string, all: boolean): string {
  const total = rows.reduce((t, r) => add(t, r.usage), ZERO);
  const n = sum(total);
  if (!n) return `No tokens ${what}${all ? "" : ` on ${short(rows[0]!.project)}`}.`;
  const out = [`${all ? "" : `${short(rows[0]!.project)}: `}${tokensSaid(n)} ${what}.`.replace(/^./, (c) => c.toUpperCase())];
  if (all && rows.length > 1) {
    const top = [...rows].sort((a, b) => sum(b.usage) - sum(a.usage))[0]!;
    out.push(`Most on ${short(top.project)}, ${tokensSaid(sum(top.usage))}, about ${pct(sum(top.usage), n)} percent.`);
  }
  out.push(splitSaid(total));
  return out.join(" ");
}

export const spend: JarvisTool = {
  name: "spend",
  description: "Says how many tokens the agents used: today (every run started today), or over the last week or month (the runs behind the pull requests merged in that window). The total, the project that used the most, and the split between input, output and cache. The board counts tokens only, never money. Use it when the owner asks how much was used or spent.",
  parameters: {
    properties: {
      project: { type: "string", description: "A project as the brief names it, or leave it out for every project" },
      window: { type: "string", description: "today, week or month; today when left out", enum: ["today", "week", "month"] },
    },
  },
  mark: (args) => `counting tokens${text(args, "window") ? `, ${text(args, "window")}` : ""}`,
  async run(args, ctx) {
    const r = projectsOf(args, ctx);
    if ("missing" in r) return r.missing;
    const all = !text(args, "project") && r.projects.length > 1;
    const window = text(args, "window").toLowerCase();
    if (window === "week" || window === "month") {
      const rows = await Promise.all(r.projects.map(async (project) => {
        const done = await ctx.call<DoneView>("GET", `${base(project)}/done`);
        const days = window === "week" ? 7 : 30;
        const stats = done.tokens.find((t) => t.days === days) ?? done.tokens[window === "week" ? 0 : 1];
        return { project, usage: stats ?? ZERO, merged: stats?.merged ?? 0 };
      }));
      const merged = rows.reduce((t, x) => t + x.merged, 0);
      const what = `over the ${plural(merged, "pull request", "pull requests")} merged in the last ${window}`;
      return spendText(rows, what, all);
    }
    const o = await ctx.call<OverviewTokens>("GET", "/api/overview");
    const rows = r.projects.map((project) => ({ project, usage: o.projects.find((p) => p.project === project)?.tokensToday ?? ZERO }));
    return spendText(rows, "today", all);
  },
};

// ---- shipped ----

/** What shipped on one project in a window, in words. */
export function shippedText(project: string, done: DoneView, window: "today" | "week", now: number): string {
  const merged = window === "today" ? done.merged.day : done.merged.week;
  const auto = window === "today" ? done.auto.day : done.auto.week;
  const span = window === "today" ? "in the last day" : "this week";
  if (!merged) return `${short(project)}: nothing merged ${span}.`;
  const out = [`${short(project)}: ${plural(merged, "pull request", "pull requests")} merged ${span}${auto ? `, ${auto} by auto-merge` : ""}.`];
  const since = now - (window === "today" ? DAY_MS : 7 * DAY_MS);
  const latest = done.pullRequests.filter((p) => p.merged_at >= since).slice(0, SHIPPED_NAMED);
  if (latest.length) out.push(`Latest: ${latest.map((p) => `${issueSaid(p.issue)}, ${p.title}, pull request ${p.pr}${p.deploy ? `, ${earWords(p.deploy.words)}` : ""}`).join("; ")}.`);
  if (done.liveMedian != null) out.push(`Merge to live takes ${spanSaid(done.liveMedian)} at the median.`);
  return out.join(" ");
}

export const shipped: JarvisTool = {
  name: "shipped",
  description: "Says what got merged today or this week: how many pull requests, how many auto-merge took on its own, the latest few with their issue and whether their deploy went live, and the median from merge to live. Use it when the owner asks what shipped or got done.",
  parameters: {
    properties: {
      project: { type: "string", description: "A project as the brief names it, or leave it out for every project" },
      window: { type: "string", description: "today or week; week when left out", enum: ["today", "week"] },
    },
  },
  mark: () => "reading what shipped",
  async run(args, ctx) {
    const r = projectsOf(args, ctx);
    if ("missing" in r) return r.missing;
    const window = text(args, "window").toLowerCase() === "today" ? "today" : "week";
    const done = await Promise.all(r.projects.map(async (project) => ({ project, done: await ctx.call<DoneView>("GET", `${base(project)}/done`) })));
    const lines = done.map((d) => shippedText(d.project, d.done, window, ctx.now()));
    if (done.length < 2) return lines.join(" ");
    const total = done.reduce((t, d) => t + (window === "today" ? d.done.merged.day : d.done.merged.week), 0);
    return [`${plural(total, "pull request", "pull requests")} merged ${window === "today" ? "in the last day" : "this week"} over every project.`, ...lines].join(" ");
  },
};

// ---- an issue's tokens ----

/** A run as the issue's runs endpoint gives it, with its tokens. */
export type RunTokens = Pick<Run, "id" | "issue" | "title" | "role" | "status" | "started_at" | "ended_at" | "tokens_in" | "tokens_out" | "tokens_cache_read" | "tokens_cache_write" | "model"> & { ending: string | null };
const usageOf = (r: Pick<Run, "tokens_in" | "tokens_out" | "tokens_cache_read" | "tokens_cache_write">): Usage => ({ input: r.tokens_in ?? 0, output: r.tokens_out ?? 0, cacheRead: r.tokens_cache_read ?? 0, cacheWrite: r.tokens_cache_write ?? 0 });

/** An issue's runs and touches in words. */
export function issueTokensText(issue: string, runs: RunTokens[], touches: number): string {
  if (!runs.length) return `No run on ${issueSaid(issue)} yet, so no tokens.`;
  const total = runs.reduce((t, r) => add(t, usageOf(r)), ZERO);
  const out = [`${cap(issueSaid(issue))}${runs[0]!.title ? `, ${runs[0]!.title},` : ""} used ${tokensSaid(sum(total))} over ${plural(runs.length, "run", "runs")}.`];
  const each = runs.slice(-5).map((r) => `the ${r.role}${r.model ? ` on ${r.model}` : ""}, ${tokensSaid(sum(usageOf(r)))}${r.ended_at == null ? ", still running" : ""}`);
  out.push(`${runs.length > 5 ? "The last five: " : ""}${each.join("; ")}.`.replace(/^./, (c) => c.toUpperCase()));
  out.push(splitSaid(total));
  out.push(touches ? `You stepped in ${plural(touches, "time", "times")}.` : "You did not have to step in.");
  return out.join(" ");
}

export const issueTokens: JarvisTool = {
  name: "issue_tokens",
  description: "Says the tokens every run on one issue used, by role and model, and how many times the owner had to step in (answers, permissions, retries). Use it when the owner asks what an issue cost in tokens or how much hand-holding it needed.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      issue: { type: "string", description: "The issue id as the brief writes it, without #: 42, or SKL-1185" },
    },
    required: ["project", "issue"],
  },
  mark: (args) => `counting the tokens of ${issueArg(args) || "an issue"}`,
  async run(args, ctx) {
    const project = projectOf(text(args, "project"), ctx.projects());
    if (!project) return noProject(text(args, "project"), ctx.projects());
    const issue = issueArg(args);
    if (!issue) return "Name the issue.";
    const { runs } = await ctx.call<{ runs: RunTokens[] }>("GET", `${base(project)}/issues/${encodeURIComponent(issue)}/runs`);
    const history = await ctx.call<{ runs: FinishedRun[] }>("GET", `${base(project)}/history?q=${encodeURIComponent(`#${issue}`)}`).catch(() => ({ runs: [] as FinishedRun[] }));
    const touches = history.runs.filter((r) => r.issue.toLowerCase() === issue.toLowerCase()).reduce((t, r) => t + (r.touches ?? 0), 0);
    return issueTokensText(issue, runs, touches);
  },
};

// ---- accounts ----

/** The usage limit's line as said: `~11:00` is `about 11:00`. */
export const limitSaid = (line: string) => line.replace(/~/g, "about ").replace(/^./, (c) => c.toUpperCase());

/** A verdict as said: `ok`, `pacing`, `full`, `busy`, `held until 14:10` as the page says it, `held, back today at 14:10` for the ear. */
function verdictSaid(a: AccountView, now: number): string {
  if (a.verdict === "held") return `held${a.resetsAt != null && a.resetsAt > now ? `, back ${whenSaid(a.resetsAt, now)}` : ""}`;
  return a.verdict;
}

/** A window as said: `38 percent used, resets at 14:00`; `not read yet`. */
function windowSaid(used: number | null, resetsAt: number | null, now: number): string {
  if (used == null) return "not read yet";
  return `${Math.round(used)} percent used${resetsAt != null && resetsAt > now ? `, resets ${whenSaid(resetsAt, now)}` : ""}`;
}

/** The pace as said: `12 points ahead of the week`, `3 points behind`, `on pace`; nothing when the week is unknown. */
function paceSaid(pace7: number | null): string | null {
  if (pace7 == null) return null;
  const n = Math.round(pace7);
  if (Math.abs(n) < 1) return "on pace for the week";
  return n > 0 ? `${plural(n, "point", "points")} ahead of the week` : `${plural(-n, "point", "points")} behind the week`;
}

/**
 * The accounts in words, the Machine page's verdicts said aloud: each one's kind, verdict (held until when),
 * its five-hour and weekly windows, its pace, the runs on it; and the usage limit when one holds.
 */
export function accountsText(accounts: AccountView[], limit: string | null, now: number): string {
  const out: string[] = [];
  if (limit) out.push(`${limitSaid(limit)}.`);
  if (!accounts.length) {
    out.push("No pool of accounts: each agent runs on your own login.");
    return out.join(" ");
  }
  out.push(`${plural(accounts.length, "account", "accounts")}.`);
  for (const a of accounts) {
    const parts = [`${a.name}, ${a.agent}${a.pinned ? ", pinned" : ""}: ${verdictSaid(a, now)}`];
    if (!a.exhausted && a.heardAt == null) parts.push("no reading yet");
    else if (!a.exhausted) {
      if (a.has5h) parts.push(`five hours ${windowSaid(a.used5, a.fiveHour.resetsAt, now)}`);
      parts.push(`week ${windowSaid(a.used7, a.sevenDay.resetsAt, now)}`);
      const pace = paceSaid(a.pace7);
      if (pace) parts.push(pace);
    }
    if (a.runs) parts.push(`${plural(a.runs, "run", "runs")} on it now`);
    out.push(`${parts.join("; ")}.`);
  }
  return out.join(" ");
}

export const listAccounts: JarvisTool = {
  name: "list_accounts",
  description: "Says the agents' accounts as the Machine page shows them: each one's verdict in words (ok, pacing, full, busy, held until when), its five-hour and weekly windows with their resets, its pace against the week, how many runs are on it now, and the usage limit line when one holds. Use it when the owner asks about the accounts, the usage limit, why a run went where it went, or how much room the agents have left.",
  parameters: { properties: {} },
  mark: () => "reading the accounts",
  async run(_args, ctx) {
    const { accounts } = await ctx.call<{ accounts: AccountView[] }>("GET", "/api/accounts");
    const o = await ctx.call<{ limit: string | null }>("GET", "/api/overview").catch(() => ({ limit: null }));
    return accountsText(accounts, o.limit ?? null, ctx.now());
  },
};

// ---- the machine's trends ----

/** Status's bars over a day or a week in a sentence or two. */
export function trendsText(slices: Slice[], hours: number): string {
  const span = hours > 24 ? "the last week" : "the last day";
  const merges = slices.reduce((t, s) => t + s.merges, 0);
  const opened = slices.reduce((t, s) => t + s.opened, 0);
  const answered = slices.reduce((t, s) => t + s.answered, 0);
  const agents = slices.flatMap((s) => (s.agents == null ? [] : [s.agents]));
  const loads = slices.flatMap((s) => (s.load == null ? [] : [s.load]));
  const memory = slices.flatMap((s) => (s.memory == null ? [] : [s.memory]));
  const out = [`Over ${span}: ${plural(merges, "merge", "merges")}, ${plural(opened, "card", "cards")} opened and ${answered} answered.`];
  if (agents.length) {
    out.push(`At most ${plural(Math.max(...agents), "agent", "agents")} at once; the machine's load averaged ${(loads.reduce((t, x) => t + x, 0) / Math.max(1, loads.length)).toFixed(1)} per core${memory.length ? `, with at least ${Math.round(Math.min(...memory) * 100)} percent memory free` : ""}.`);
    const busiest = slices.reduce((b, s) => (s.merges > b.merges ? s : b), slices[0]!);
    if (merges) out.push(`The busiest stretch for merges ended ${hours > 24 ? new Date(busiest.to - 1).toLocaleDateString("en-GB", { weekday: "long" }) : `at ${new Date(busiest.to).getHours()}:00`}, with ${busiest.merges}.`);
  } else out.push("No samples of the machine in that window.");
  return out.join(" ");
}

export const statusTrends: JarvisTool = {
  name: "status_trends",
  description: "Says the Status page's trends over the last day or week: merges, cards opened and answered, the most agents at once, and the machine's load and memory. Use it when the owner asks how the day or week went overall, or how busy the machine has been.",
  parameters: {
    properties: {
      hours: { type: "number", description: "24 for the last day, 168 for the last week; 24 when left out" },
    },
  },
  mark: () => "reading the trends",
  async run(args, ctx) {
    const hours = Number(text(args, "hours")) === 168 ? 168 : 24;
    const m = await ctx.call<{ hours: number; slices: Slice[] }>("GET", `/api/metrics?hours=${hours}`);
    return trendsText(m.slices, m.hours ?? hours);
  },
};

export const numberTools: JarvisTool[] = [spend, shipped, issueTokens, listAccounts, statusTrends];
