// Finding something by its words: the owner remembers "the login bug", not its number, and a spoken
// number is often misheard. `find` asks the board's own lists in parallel (the inbox, the pull
// requests waiting and merged, the finished runs, the events, and the open issues when asked or when
// nothing else matched) and says at most three hits a kind, each with what to call next.
import type { Card, MergedPr, Run, FinishedRun } from "../core/types.ts";
import type { MergeItem } from "../core/runs.ts";
import type { ActivityRow } from "../activity.ts";
import type { IssueAudit } from "../audit.ts";
import { scrub } from "../jarvis-memory.ts";
import { spoken } from "./see.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

export const KINDS = ["cards", "prs", "runs", "events", "issues"] as const;
export type FindKind = (typeof KINDS)[number];

/** Hits said per kind. */
export const PER_KIND = 3;
/** The answer is cut here. */
export const FIND_MAX = 1500;

const short = (project: string) => project.slice(project.indexOf("/") + 1);
const base = (project: string) => `/api/p/${encodeURIComponent(project)}`;
const said = (id: string) => (/^\d+$/.test(id) ? `issue ${id}` : id);
const line = (s: string, max = 120) => scrub(s.replace(/https?:\/\/\S+/g, "").replace(/[`*_#>]/g, ""), max);
/** A line as a sentence ending once: `keep?` stays, `Fix the bug` takes a full stop. */
const end = (s: string) => {
  const l = line(s);
  return /[.?!…]$/.test(l) ? l : `${l}.`;
};

/** The words a search is made of: lower case, two letters or more, the filler left out. */
const FILLER = new Set(["the", "a", "an", "of", "on", "in", "for", "to", "and", "about", "with", "issue", "pr", "card", "run", "pull", "request"]);
export function tokens(words: string): string[] {
  return words
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w.length >= 2 && !FILLER.has(w));
}

/** Whether every token is in the text. */
export function matches(hay: string, toks: string[]): boolean {
  const h = hay.toLowerCase();
  return toks.length > 0 && toks.every((t) => h.includes(t));
}

function kindsOf(args: ToolArgs): Set<FindKind> | null {
  const raw = text(args, "kinds", 100).toLowerCase();
  if (!raw) return null;
  const set = new Set(KINDS.filter((k) => raw.includes(k) || raw.includes(k.replace(/s$/, ""))));
  return set.size ? set : null;
}

type InboxCard = Card & { run: Run | null };

async function cards(ctx: ToolCtx, projects: string[], toks: string[]): Promise<string[]> {
  const r = await ctx.call<{ cards?: InboxCard[]; snoozed?: InboxCard[] }>("GET", "/api/inbox");
  const all = [...(r.cards ?? []).map((c) => ({ c, snoozed: false })), ...(r.snoozed ?? []).map((c) => ({ c, snoozed: true }))];
  return all
    // A permission's question carries its command: it is never searched nor said.
    .filter(({ c }) => projects.includes(c.project) && c.kind !== "permission" && matches(`${c.question} ${c.run?.title ?? ""} ${c.run?.issue ?? c.issue ?? ""}`, toks))
    .map(({ c, snoozed }) => {
      const issue = c.run?.issue ?? c.issue;
      return `Card ${c.id}${snoozed ? ", snoozed" : ""}, ${short(c.project)}${issue ? `, ${said(issue)}` : ""}: ${end(c.question.split("\n")[0] ?? "")} Read it with read_card.`;
    });
}

async function prs(ctx: ToolCtx, projects: string[], toks: string[]): Promise<string[]> {
  const per = await Promise.all(
    projects.map(async (p) => {
      const [open, done] = await Promise.all([
        ctx.call<{ pullRequests?: MergeItem[] }>("GET", `${base(p)}/merge`).catch(() => null),
        ctx.call<{ pullRequests?: MergedPr[] }>("GET", `${base(p)}/done`).catch(() => null),
      ]);
      const waiting = (open?.pullRequests ?? []).filter((x) => matches(`${x.title} ${x.issue}`, toks)).map((x) => `Pull request ${x.pr} on ${short(p)}, waiting to merge: ${end(x.title)} Read it with read_pr.`);
      const merged = (done?.pullRequests ?? []).filter((x) => matches(`${x.title} ${x.issue}`, toks)).map((x) => `Pull request ${x.pr} on ${short(p)}, merged: ${end(x.title)} Read it with read_pr.`);
      return [...waiting, ...merged];
    }),
  );
  return per.flat();
}

async function runs(ctx: ToolCtx, projects: string[], toks: string[], q: string, now: number): Promise<string[]> {
  const per = await Promise.all(
    projects.map(async (p) => {
      const r = await ctx.call<{ runs?: FinishedRun[]; live?: Run[] }>("GET", `${base(p)}/history?q=${encodeURIComponent(q)}&limit=20`).catch(() => null);
      const seen = new Set<string>();
      const out: string[] = [];
      for (const run of [...(r?.live ?? []), ...[...(r?.runs ?? [])].reverse()]) {
        if (seen.has(run.issue) || !matches(`${run.title} ${run.issue}`, toks)) continue;
        seen.add(run.issue);
        const live = run.ended_at == null;
        out.push(`${said(run.issue)} on ${short(p)}: ${line(run.title)}; ${run.role} ${live ? "at work now" : `ended ${spoken(now - (run.ended_at ?? now))} ago`}. ${live ? "Watch it with read_run" : "Its story with issue_story"}.`);
      }
      return out;
    }),
  );
  return per.flat();
}

async function events(ctx: ToolCtx, projects: string[], all: number, toks: string[], q: string, now: number): Promise<string[]> {
  const path = projects.length === 1 && all > 1 ? `${base(projects[0]!)}/activity` : "/api/activity";
  const r = await ctx.call<{ events?: ActivityRow[] }>("GET", `${path}?q=${encodeURIComponent(q)}`);
  return (r.events ?? [])
    .filter((e) => projects.includes(e.project) && matches(`${e.summary} ${e.type} ${e.title ?? ""} ${e.issue ?? ""}`, toks))
    .map((e) => `On ${short(e.project)}, ${now - e.ts < 60_000 ? "just now" : `${spoken(now - e.ts)} ago`}: ${line(e.summary)}${e.issue ? ` (${said(e.issue)})` : ""}.`);
}

async function issues(ctx: ToolCtx, projects: string[], toks: string[]): Promise<string[]> {
  const per = await Promise.all(
    projects.map(async (p) => {
      const a = await ctx.call<IssueAudit>("GET", `${base(p)}/issues/audit`).catch(() => null);
      return (a?.issues ?? []).filter((i) => matches(`${i.title} ${i.id}`, toks)).map((i) => `${said(i.id)} on ${short(p)}, ${i.state}: ${end(i.title)} Read it with read_issue.`);
    }),
  );
  return per.flat();
}

const LABEL: Record<FindKind, string> = { cards: "Cards", prs: "Pull requests", runs: "Issues with runs", events: "Events", issues: "Open issues" };

export const find: JarvisTool = {
  name: "find",
  description:
    "Finds things on the board by the owner's words, across every project or one: open and snoozed cards, pull requests waiting or merged, issues with runs, events, and open issues (slower: asked for, or when nothing else matched). Each hit says what to call next. Use it when the owner names something by words rather than a number.",
  parameters: {
    properties: {
      words: { type: "string", description: "What the owner said to look for: login bug, flaky test" },
      project: { type: "string", description: "Optional: only this project, owner/name or its short name" },
      kinds: { type: "string", description: "Optional: which of cards, prs, runs, events, issues; all but issues when left out" },
    },
    required: ["words"],
  },
  mark: (args) => `looking for "${text(args, "words", 60)}"`,
  async run(args, ctx) {
    const toks = tokens(text(args, "words", 200));
    if (!toks.length) return "Say what to look for, in a few words.";
    const arg = text(args, "project");
    const project = arg ? projectOf(arg, ctx.projects()) : null;
    if (arg && !project) return noProject(arg, ctx.projects());
    const projects = project ? [project] : ctx.projects();
    const all = ctx.projects().length;
    const asked = kindsOf(args);
    const want = (k: FindKind) => (asked ? asked.has(k) : k !== "issues");
    // The longest word goes to the board's searches; every word must match the hits.
    const q = [...toks].sort((a, b) => b.length - a.length)[0]!;
    const now = ctx.now();
    const found: Partial<Record<FindKind, string[] | null>> = {};
    const jobs: Array<[FindKind, () => Promise<string[]>]> = [
      ["cards", () => cards(ctx, projects, toks)],
      ["prs", () => prs(ctx, projects, toks)],
      ["runs", () => runs(ctx, projects, toks, q, now)],
      ["events", () => events(ctx, projects, all, toks, q, now)],
    ];
    await Promise.all(jobs.filter(([k]) => want(k)).map(async ([k, job]) => (found[k] = await job().catch(() => null))));
    const none = KINDS.every((k) => !found[k]?.length);
    if (want("issues") || (!asked && none)) found.issues = await issues(ctx, projects, toks).catch(() => null);
    const out: string[] = [];
    for (const k of KINDS) {
      const hits = found[k];
      if (!hits?.length) continue;
      out.push(`${LABEL[k]}:`, ...hits.slice(0, PER_KIND), ...(hits.length > PER_KIND ? [`and ${hits.length - PER_KIND} more.`] : []));
    }
    const where = project ? ` on ${short(project)}` : "";
    if (!out.length) {
      const failed = KINDS.filter((k) => k in found && found[k] === null);
      return `Nothing matches "${toks.join(" ")}"${where}.${failed.length ? ` The board did not answer for ${failed.join(", ")}.` : ""}`;
    }
    const said = out.join("\n");
    return said.length > FIND_MAX ? `${said.slice(0, FIND_MAX)}… (more on the board)` : said;
  },
};

export const findTools: JarvisTool[] = [find];
