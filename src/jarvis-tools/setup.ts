// Projects and their setup by voice: the list, what blocks a project's start, Start itself (with the
// sandbox probe's question asked as a second yes of its own), the probe run again, and a repository
// added from GitHub as a dry run on its setup page. How agents may act stays the owner's, on the page.
import { CONFIRM_MS } from "./confirm.ts";
import { SANDBOX_ASK, type SetupView } from "../setup.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const api = (project: string, rest: string) => `/api/p/${encodeURIComponent(project)}${rest}`;
const short = (project: string) => project.slice(project.indexOf("/") + 1);
const base = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;
/** A folder as it is said: under the home directory, from `~`. */
const homePath = (path: string) => path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~");

function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return project;
}

const PROJECT = { type: "string" as const, description: "The project as the brief names it: owner/name, or its short name" };

interface ProjectsAnswer {
  maxAgents: number;
  projects: Array<{ project: string; mode: "dry" | "live"; runs: number; cards: number; team?: string | null }>;
  problems: Array<{ repo: string; error: string }>;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const listProjects: JarvisTool = {
  name: "list_projects",
  description: "Lists the projects on this machine in the owner's order: each live or a dry run, its agents at work and its open cards, and any that failed to load.",
  parameters: { properties: {} },
  mark: () => "listing the projects",
  async run(_args, ctx) {
    const p = await ctx.call<ProjectsAnswer>("GET", "/api/projects");
    const out = [p.projects.length ? `${count(p.projects.length, "project")}: ${p.projects.map((x) => `${short(x.project)}, ${x.mode === "live" ? "live" : "a dry run"}, ${count(x.runs, "agent")} at work, ${count(x.cards, "card")}`).join("; ")}.` : "No project is served."];
    if (p.problems.length) out.push(`Failed to load: ${p.problems.map((x) => `${base(x.repo)}, ${x.error}`).join("; ")}.`);
    return out.join(" ");
  },
};

/** The owner's own step, said as such: how agents may act is chosen on the Setup page, never by voice. */
const blockerWords = (b: SetupView["blockers"][number]) => (b.section === "agent" ? `${b.detail} (how agents may act is only the owner's to choose, on the Setup page, never by voice)` : b.detail);

export const setupStatus: JarvisTool = {
  name: "setup_status",
  description: "Reads a project's setup: whether it is started, what blocks starting it, the sandbox probe's verdict, and what starting would do.",
  parameters: { properties: { project: PROJECT }, required: ["project"] },
  mark: (args) => `reading ${short(text(args, "project", 80))}'s setup`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const v = await ctx.call<SetupView>("GET", api(project, "/setup"));
    const out: string[] = [];
    if (v.started) out.push(`${short(project)} is started.`);
    else if (v.blockers.length) out.push(`${short(project)} is not started. Before it can start: ${v.blockers.map(blockerWords).join("; ")}.`);
    else out.push(`${short(project)} is not started, and nothing blocks it: it can start.`);
    if (v.probe?.failed) out.push(`The sandbox probe failed: ${v.probe.detail}`);
    else if (v.probe?.running) out.push("The sandbox probe is running.");
    if (!v.started) {
      const pv = v.preview;
      if (pv.error) out.push(`The tracker could not be read: ${pv.error}`);
      else out.push(`Starting would build ${count(pv.builds.length, "issue")} and plan ${pv.plans.length}${pv.waiting ? `, with ${pv.waiting} waiting` : ""}.`);
    }
    return out.join(" ");
  },
};

/** The projects whose start was refused on the sandbox probe, and when: `start_project_anyway` asks only after one. */
const sandboxAsked = new Map<string, number>();

/** Whether a board's refusal is the sandbox probe's question. */
const isSandboxAsk = (message: string) => message.startsWith(SANDBOX_ASK) || message.includes("sandbox probe failed");

async function startable(project: string, ctx: ToolCtx): Promise<SetupView> {
  const v = await ctx.call<SetupView>("GET", api(project, "/setup"));
  if (v.started) throw new Error(`${short(project)} is started already.`);
  if (v.blockers.length) throw new Error(`${short(project)} cannot start yet: ${v.blockers.map(blockerWords).join("; ")}.`);
  return v;
}

export const startProject: JarvisTool = {
  name: "start_project",
  description: "Starts a project from its setup page: it goes live and agents start on its ready issues. Refused while setup blocks it. When the sandbox probe failed, the board asks once more: then start_project_anyway, with its own yes.",
  parameters: { properties: { project: PROJECT }, required: ["project"] },
  acts: true,
  mark: (args) => `start ${short(text(args, "project", 80))}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const v = await startable(project, ctx);
    const builds = v.preview.builds.length;
    const probe = v.probe?.failed ? " The sandbox probe failed, so you will be asked once more." : "";
    return `Start ${short(project)}? It goes live, and agents start on ${count(builds, "ready issue")} now.${probe}`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    try {
      await ctx.call("POST", api(project, "/setup/start"), {});
    } catch (e) {
      const message = (e as Error).message;
      if (!isSandboxAsk(message)) throw e;
      sandboxAsked.set(project, ctx.now());
      const detail = message.startsWith(SANDBOX_ASK) ? message.slice(SANDBOX_ASK.length).trim() : "";
      throw new Error(`${short(project)} was not started: ${SANDBOX_ASK}${detail ? ` ${detail}` : ""} Only if the owner wants it anyway, call start_project_anyway, which asks once more.`);
    }
    sandboxAsked.delete(project);
    return `Started: ${short(project)} is live.`;
  },
};

export const startProjectAnyway: JarvisTool = {
  name: "start_project_anyway",
  description: "Starts a project though its sandbox probe failed, after start_project was refused on it. A session may reach what the sandbox should keep closed: it needs the owner's own second yes.",
  parameters: { properties: { project: PROJECT }, required: ["project"] },
  acts: true,
  mark: (args) => `start ${short(text(args, "project", 80))} with the sandbox probe failing`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const asked = sandboxAsked.get(project);
    if (asked == null || ctx.now() - asked > CONFIRM_MS) throw new Error(`Call start_project for ${short(project)} first: this is only for the sandbox probe's question after it.`);
    const v = await startable(project, ctx);
    if (!v.probe?.failed) throw new Error(`The sandbox probe does not fail on ${short(project)} now: use start_project.`);
    return `The sandbox probe failed on this machine: ${v.probe.detail} A session may reach what the sandbox should keep closed. Start ${short(project)} anyway?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    if (!sandboxAsked.has(project)) throw new Error(`Call start_project for ${short(project)} first.`);
    await ctx.call("POST", api(project, "/setup/start"), { sandbox: true });
    sandboxAsked.delete(project);
    return `Started: ${short(project)} is live, with the sandbox probe failing. Probe it again once fixed.`;
  },
};

export const probeSandbox: JarvisTool = {
  name: "probe_sandbox",
  description: "Runs the sandbox probe again now for a project, in a throwaway session: whether a session's sandbox keeps the logins, other sessions and the daemon closed. check_project reads its verdict after.",
  parameters: { properties: { project: PROJECT }, required: ["project"] },
  acts: true,
  mark: (args) => `probe ${short(text(args, "project", 80))}'s sandbox`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const v = await ctx.call<SetupView>("GET", api(project, "/setup"));
    if (!v.probe) throw new Error(`No Claude Code session runs for ${short(project)}: there is no sandbox to probe.`);
    if (v.probe.running) throw new Error("A sandbox probe runs already.");
    return `Run the sandbox probe for ${short(project)} again now, in a throwaway session?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    await ctx.call("POST", api(project, "/setup/probe"), {});
    return "The probe started: it takes a minute or so, and check_project reads its verdict.";
  },
};

interface RepoChoice {
  slug: string;
  archived: boolean;
  local: string | null;
  served: boolean;
  cloneTo: string;
}

/** The one repository the words name, through the board's search; throws when none or several. */
async function resolveRepo(args: ToolArgs, ctx: ToolCtx): Promise<RepoChoice> {
  const said = text(args, "repository", 300);
  if (!said) throw new Error("Say the repository: owner and name.");
  const r = await ctx.call<{ repos: RepoChoice[]; exact: string | null }>("GET", `/api/github/repos?q=${encodeURIComponent(said)}`);
  const wanted = (r.exact ?? said.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$|\/$/g, "")).toLowerCase();
  const one = r.repos.find((x) => x.slug.toLowerCase() === wanted) ?? (r.repos.length === 1 ? r.repos[0] : undefined);
  if (one) return one;
  if (!r.repos.length) throw new Error(`No repository found for "${said.slice(0, 80)}" among those gh can see.`);
  throw new Error(`Which one: ${r.repos.slice(0, 5).map((x) => x.slug).join(", ")}${r.repos.length > 5 ? ", or more" : ""}? Say owner and name.`);
}

export const addRepository: JarvisTool = {
  name: "add_repository",
  description: "Adds a GitHub repository to this machine's list, by owner and name or its address: its clone here is used, or gh clones it into a folder in the home directory. It lands on its setup page as a dry run; nothing starts.",
  parameters: { properties: { repository: { type: "string", description: "owner/name, or the repository's address" } }, required: ["repository"] },
  acts: true,
  mark: (args) => `add ${text(args, "repository", 120)}`,
  async readback(args, ctx) {
    const repo = await resolveRepo(args, ctx);
    if (repo.served) throw new Error(`${repo.slug} is on the list already.`);
    const archived = repo.archived ? " It is archived." : "";
    const from = repo.local ? `from its clone at ${homePath(repo.local)}` : `cloning it into ${homePath(repo.cloneTo)}`;
    return `Add ${repo.slug}, ${from}?${archived} It lands on its setup page as a dry run: nothing starts.`;
  },
  async run(args, ctx) {
    const repo = await resolveRepo(args, ctx);
    const r = await ctx.call<{ project: string; warning: string | null }>("POST", "/api/projects/add", { slug: repo.slug, path: repo.local ?? repo.cloneTo, ...(repo.local ? {} : { clone: true }) });
    return `Added ${r.project}: it waits on its setup page, a dry run.${r.warning ? ` But: ${r.warning}` : ""} How agents may act is yours to choose there.`;
  },
};

export const setupTools: JarvisTool[] = [listProjects, setupStatus, startProject, startProjectAnyway, probeSandbox, addRepository];
