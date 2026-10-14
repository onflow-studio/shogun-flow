// Merging and reverting by voice: what waits to merge, the owner's merge and the owner's revert,
// each through the Merge page's own endpoints, so only the daemon merges and only what the button
// would: green and without conflicts at once, else queued until up to date and green.
import type { LineItem, MergeItem } from "../core/runs.ts";
import type { MergedPr } from "../core/types.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

interface MergeView {
  line: LineItem[];
  pullRequests: MergeItem[];
}

const path = (project: string, rest: string) => `/api/p/${encodeURIComponent(project)}${rest}`;

/** A project as it is said: its name, or the whole slug when another project shares the name. */
const said = (project: string, projects: string[]) => {
  const name = project.slice(project.indexOf("/") + 1);
  return projects.filter((p) => p.slice(p.indexOf("/") + 1) === name).length > 1 ? project : name;
};

/** Words fit to say: no addresses, no `#` before a number. */
export function spoken(words: string): string {
  return words
    .replace(/:?\s*https?:\/\/\S+/g, "")
    .replace(/#(\w)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const issueWords = (issue: string) => `issue ${issue}`;

/** The project and the pull request number an acting tool was given; throws with what is wrong. */
function target(args: ToolArgs, ctx: ToolCtx): { project: string; name: string; pr: number } {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  const raw = text(args, "pr", 20).replace(/^#/, "");
  if (!/^\d{1,9}$/.test(raw) || Number(raw) <= 0) throw new Error(`"${raw.slice(0, 20)}" is not a pull request number.`);
  return { project, name: said(project, ctx.projects()), pr: Number(raw) };
}

/** A pull request's state in a few words: its checks, its conflicts, what holds it. */
function stateWords(item: MergeItem, line: LineItem | undefined): string[] {
  const out: string[] = [];
  out.push(item.checks === "green" ? "green" : item.checks === "pending" ? "checks running" : item.checks === "red" ? "red" : item.checks === "none" ? "no checks" : "checks unknown");
  out.push(item.mergeable === false ? "conflicts" : item.mergeable === true ? "no conflicts" : "conflicts not known yet");
  if (item.doing && /updating to /.test(item.doing)) out.push(`behind ${item.doing.match(/updating to (\S+)/)![1]}, being updated`);
  if (item.held) out.push("held by the hold label");
  if (item.review.verdict === "changes") out.push("the reviewer asked for changes");
  else if (item.review.verdict === "none") out.push("not reviewed");
  if (item.queued) out.push("queued to merge once up to date and green");
  if (line?.place != null) out.push(`place ${line.place} in the merge line, ${line.text}`);
  else if (line) out.push(line.text);
  if (item.refused) out.push(`the merge button refuses it: ${item.refused}`);
  return out;
}

export const mergeLine: JarvisTool = {
  name: "merge_line",
  description:
    "Reads what waits to merge, in one project or every project: each pull request with its issue, title, whether it is green, conflicting, behind or held and why, and its place in the merge line. Use it when the owner asks what is ready to merge, or before merging.",
  parameters: {
    properties: { project: { type: "string", description: "The project as the brief names it in parentheses: owner/name; leave it out for every project" } },
  },
  mark: (args) => `reading the merge line${text(args, "project", 80) ? ` of ${text(args, "project", 80)}` : ""}`,
  async run(args, ctx) {
    const all = ctx.projects();
    const arg = text(args, "project");
    let projects = all;
    if (arg) {
      const one = projectOf(arg, all);
      if (!one) return noProject(arg, all);
      projects = [one];
    }
    const parts: string[] = [];
    for (const project of projects) {
      const name = said(project, all);
      const view = await ctx.call<MergeView>("GET", path(project, "/merge")).catch(() => null);
      if (!view) {
        parts.push(`${name} did not answer.`);
        continue;
      }
      const lineOf = new Map(view.line.map((x) => [x.pr, x]));
      const handed = new Set(view.pullRequests.map((x) => x.pr));
      const lines = [
        ...view.pullRequests.map((x) => `pull request ${x.pr}, ${issueWords(x.issue)}, "${x.title}": ${stateWords(x, lineOf.get(x.pr)).join(", ")}.`),
        ...view.line.filter((x) => !handed.has(x.pr)).map((x) => `pull request ${x.pr}, ${issueWords(x.issue)}, "${x.title}": ${x.place != null ? `place ${x.place} in the merge line, ${x.text}` : x.text}.`),
      ];
      if (!lines.length) {
        if (arg) parts.push(`Nothing waits to merge in ${name}.`);
        continue;
      }
      const shown = lines.slice(0, 8);
      parts.push(`${name}: ${lines.length} waiting to merge. ${shown.join(" ")}${lines.length > shown.length ? ` And ${lines.length - shown.length} more.` : ""}`);
    }
    return spoken(parts.length ? parts.join(" ") : "Nothing waits to merge on any project.");
  },
};

/** The pull request as the Merge page has it now; throws when it is not waiting for the owner. */
async function waiting(ctx: ToolCtx, project: string, name: string, pr: number): Promise<{ item: MergeItem; line: LineItem | undefined }> {
  const view = await ctx.call<MergeView>("GET", path(project, "/merge"));
  const item = view.pullRequests.find((x) => x.pr === pr);
  if (!item) {
    const inLine = view.line.find((x) => x.pr === pr);
    throw new Error(inLine ? `${name} pull request ${pr} is in the merge line already: ${inLine.text}. Auto-merge takes it.` : `${name} pull request ${pr} is not waiting for you to merge.`);
  }
  return { item, line: view.line.find((x) => x.pr === pr) };
}

/** Why a merge would wait rather than happen now, in words; null when it merges at once. */
function waitsWhy(item: MergeItem): string | null {
  if (item.mergeable === false) return "it conflicts with the base, so a ci-fixer resolves it first";
  if (item.checks === "pending") return "it is still running checks";
  if (item.doing) return `shogun-flow is at it: ${item.doing}`;
  return null;
}

export const mergePr: JarvisTool = {
  name: "merge_pr",
  description:
    "Merges a pull request waiting for the owner, as the Merge page's button does: at once when it is green and has no conflicts, else queued to merge once up to date and green. Red or unchecked pull requests are refused. Use merge_line first when you do not know the number.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      pr: { type: "string", description: "The pull request number, without #: 41" },
    },
    required: ["project", "pr"],
  },
  acts: true,
  mark: (args) => `merge ${text(args, "project", 80)} pull request ${text(args, "pr", 20)}`,
  async readback(args, ctx) {
    const { project, name, pr } = target(args, ctx);
    try {
      const { item } = await waiting(ctx, project, name, pr);
      if (item.refused) throw new Error(`${name} pull request ${pr}, "${item.title}", cannot be merged: ${item.refused}.`);
      if (item.queued) throw new Error(`${name} pull request ${pr}, "${item.title}", is already queued: it merges once up to date and green.`);
      const notes = [item.held ? "it carries the hold label" : "", item.review.verdict === "changes" ? "the reviewer asked for changes" : item.review.verdict === "none" ? "no reviewer read it" : ""].filter(Boolean);
      const extra = notes.length ? `; ${notes.join(", ")}` : "";
      const why = waitsWhy(item);
      if (why) return spoken(`${name} pull request ${pr}, "${item.title}": ${why}${extra}. Queue it to merge when green?`);
      return spoken(`Merge ${name} pull request ${pr}, "${item.title}", green, no conflicts${extra}?`);
    } catch (e) {
      throw new Error(spoken((e as Error).message));
    }
  },
  async run(args, ctx) {
    const { project, name, pr } = target(args, ctx);
    try {
      const before = await waiting(ctx, project, name, pr).catch(() => null);
      const title = before ? `, "${before.item.title}"` : "";
      const { done } = await ctx.call<{ done: "merged" | "updating" | "queued" }>("POST", path(project, `/merge/${pr}`));
      if (done === "merged") return spoken(`Merged ${name} pull request ${pr}${title}.`);
      if (done === "updating") return spoken(`${name} pull request ${pr}${title} was behind its base: it is being updated, and merges once green on the update.`);
      const why = before ? waitsWhy(before.item) : null;
      return spoken(`Queued ${name} pull request ${pr}${title}: it merges once up to date and green${why ? `; ${why}` : ""}.`);
    } catch (e) {
      throw new Error(spoken((e as Error).message));
    }
  },
};

export const revertPr: JarvisTool = {
  name: "revert_pr",
  description:
    "Reverts a merged pull request, as the board's revert does: it opens a revert pull request that waits on the Merge page for the owner's own merge, and reopens its issue. Nothing is undone on the base until that revert is merged.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      pr: { type: "string", description: "The merged pull request's number, without #: 41" },
    },
    required: ["project", "pr"],
  },
  acts: true,
  mark: (args) => `revert ${text(args, "project", 80)} pull request ${text(args, "pr", 20)}`,
  async readback(args, ctx) {
    const { project, name, pr } = target(args, ctx);
    try {
      const { pullRequests } = await ctx.call<{ pullRequests: MergedPr[] }>("GET", path(project, "/done"));
      const merged = pullRequests.find((x) => x.pr === pr);
      if (!merged) throw new Error(`${name} pull request ${pr} was not merged from a run, so it cannot be reverted from here.`);
      if (merged.reverted_by != null) throw new Error(`${name} pull request ${pr} is already reverted in pull request ${merged.reverted_by}.`);
      if (merged.reverts != null) throw new Error(`${name} pull request ${pr} is itself a revert: open the original again instead.`);
      return spoken(
        `Revert ${name} pull request ${pr}, "${merged.title}"? It opens a revert pull request that waits for you to merge it, and reopens ${issueWords(merged.issue)}. Nothing changes on the base until you merge the revert.`,
      );
    } catch (e) {
      throw new Error(spoken((e as Error).message));
    }
  },
  async run(args, ctx) {
    const { project, name, pr } = target(args, ctx);
    try {
      const r = await ctx.call<{ pr: number | null }>("POST", path(project, `/revert/${pr}`));
      return spoken(`Opened ${r.pr != null ? `revert pull request ${r.pr}` : "a revert pull request"} for ${name} pull request ${pr}; its issue is open again. The revert waits for you to merge it.`);
    } catch (e) {
      throw new Error(spoken((e as Error).message));
    }
  },
};
