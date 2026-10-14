// The team by voice: who is on a project's team and when each runs, one role up close, a role
// turned on or off, what triage learnt, the example roles and adding one, and the projects' teams.
// Everything through the Team page's and the project list's own endpoints.
import { OWNERS_PLACES } from "../core/hr.ts";
import type { RuleView } from "../core/rules.ts";
import type { RoleCard, TeamView } from "../team.ts";
import { spoken } from "./merge.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const path = (project: string, rest: string) => `/api/p/${encodeURIComponent(project)}${rest}`;
const short = (project: string) => project.slice(project.indexOf("/") + 1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return project;
}

const team = (ctx: ToolCtx, project: string) => ctx.call<TeamView>("GET", path(project, "/team"));
const rolesOf = (view: TeamView) => view.groups.flatMap((g) => g.roles);

/** The role a name says, as a voice writes it: `ci fixer`, `CI-Fixer`, or its title. */
function findRole(view: TeamView, said: string): RoleCard | null {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_.-]+/g, "");
  const want = norm(said);
  if (!want) return null;
  const roles = rolesOf(view);
  return roles.find((r) => norm(r.name) === want) ?? roles.find((r) => norm(r.title) === want) ?? (roles.filter((r) => norm(r.name).startsWith(want)).length === 1 ? roles.find((r) => norm(r.name).startsWith(want))! : null);
}

function roleArg(view: TeamView, args: ToolArgs, project: string): RoleCard {
  const said = text(args, "role", 80);
  const role = findRole(view, said);
  if (!role) throw new Error(`There is no role "${said}" on ${short(project)}. The roles: ${rolesOf(view).map((r) => r.name).join(", ")}.`);
  return role;
}

/** A role's numbers in a few words: live, runs, success. */
function stats(r: RoleCard): string {
  if (!r.runs) return "no runs yet";
  const parts = [plural(r.runs, "run")];
  if (r.live) parts.unshift(`${r.live} live`);
  if (r.success != null) parts.push(`${Math.round(r.success * 100)} percent done`);
  return parts.join(", ");
}

const state = (r: RoleCard) => (r.error ? "broken" : r.off ? "off" : "on");

export const teamRoster: JarvisTool = {
  name: "team_roster",
  description: "Reads a project's team, as the Team page shows it: what only the owner decides, then the roles grouped by where they run, each with when it runs, on or off, its agent and model, and its runs. Use it when the owner asks who is on the team or which roles run.",
  parameters: { properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" } }, required: ["project"] },
  mark: (args) => `reading ${text(args, "project", 80)}'s team`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const view = await team(ctx, project);
    const lines = [`On ${short(project)}, you decide ${view.owner.join(", ")}.`];
    for (const g of view.groups) {
      const roles = g.roles.map((r) => `${r.name}, ${r.when}, ${state(r)}, ${r.agent} ${r.model}, ${stats(r)}`);
      lines.push(`${g.name[0]!.toUpperCase()}${g.name.slice(1)}: ${roles.join("; ")}.`);
    }
    return spoken(lines.join(" "));
  },
};

/** The first lines of a prompt, never the whole of it. */
function promptStart(prompt: string): string {
  const lines = prompt
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");
  return lines.length > 300 ? `${lines.slice(0, 299).trimEnd()}…` : lines;
}

export const readRole: JarvisTool = {
  name: "read_role",
  description: "Reads one role of a project's team: what it does, when it runs, on or off, agent, model, version, its runs, anything wrong with it, and how its prompt begins. Use team_roster first when you do not know the role's name.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      role: { type: "string", description: "The role's name: builder, reviewer, ci-fixer, triage" },
    },
    required: ["project", "role"],
  },
  mark: (args) => `reading the ${text(args, "role", 40)} role`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const r = roleArg(await team(ctx, project), args, project);
    const out = [`${r.name} on ${short(project)}, "${r.title}": ${r.description || "no description"}.`, `It runs ${r.when}, and is ${state(r)}.`, `Agent ${r.agent}, model ${r.model}, version ${r.version.slice(0, 7)}, ${r.source === "repository" ? "the repository's own file" : "built in"}.`];
    out.push(r.runs ? `${stats(r)}${r.touchesPerRun != null ? `, ${r.touchesPerRun.toFixed(1)} touches of yours per run` : ""}.` : "No runs yet.");
    if (r.error) out.push(`It is broken: ${r.error}.`);
    if (r.placeholderWarnings.length) out.push(`Its prompt has a problem: ${r.placeholderWarnings.join("; ")}.`);
    const start = promptStart(r.prompt);
    if (start) out.push(`Its prompt begins: ${start}`);
    return spoken(out.join(" "));
  },
};

/** What turning a role off means, said before the yes. */
function offMeans(r: RoleCard): string {
  if (r.on === "build") return "No issue gets built on this project until it is on again.";
  if (r.on === "after-build") return "Pull requests go to you without this review.";
  if (r.on === "red") return "Red pull requests wait for you instead of being fixed.";
  if (r.on === "card") return "Every card comes to you as the agent wrote it, with no triage first.";
  return "It stops running until it is on again.";
}

export const switchRole: JarvisTool = {
  name: "switch_role",
  description: "Turns a role of a project on or off, as the Team page's switch does: written to the project's config. Turning off the builder, a reviewer or the ci-fixer changes how work reaches the owner, and the readback says how.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      role: { type: "string", description: "The role's name" },
      on: { type: "boolean", description: "true to turn it on, false to turn it off" },
    },
    required: ["project", "role", "on"],
  },
  acts: true,
  mark: (args) => `turn ${text(args, "role", 40)} ${args.on === false || args.on === "false" ? "off" : "on"}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const r = roleArg(await team(ctx, project), args, project);
    const on = onArg(args);
    if (r.error) throw new Error(`${r.name} on ${short(project)} is broken: ${r.error}.`);
    if (on === !r.off) throw new Error(`${r.name} is already ${on ? "on" : "off"} on ${short(project)}.`);
    if (on) return spoken(`Turn ${r.name} on, on ${short(project)}? It runs ${r.when}.`);
    const owners = OWNERS_PLACES.includes(r.on as (typeof OWNERS_PLACES)[number]) ? " Only you decide this one." : "";
    return spoken(`Turn ${r.name} off on ${short(project)}? ${offMeans(r)}${owners}`);
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const r = roleArg(await team(ctx, project), args, project);
    const on = onArg(args);
    try {
      await ctx.call("POST", path(project, `/roles/${encodeURIComponent(r.name)}/switch`), { on });
    } catch (e) {
      throw new Error(spoken(`${(e as Error).message}. Turning ${r.name} ${on ? "on" : "off"} is yours to do on the Team page.`));
    }
    return spoken(`${r.name} is ${on ? "on" : "off"} on ${short(project)}, written to its config and left uncommitted.`);
  },
};

function onArg(args: ToolArgs): boolean {
  const v = args.on;
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  throw new Error("Say whether to turn it on or off.");
}

const ruleWords = (r: RuleView) => `on a ${r.kind} card when ${r.pattern}, answer "${r.answer}"`;

export const triageLearnt: JarvisTool = {
  name: "triage_learnt",
  description: "Reads what the role on cards (triage) learnt from the owner's answers on a project: the rules the owner confirmed with how often each was applied, the ones counting towards a proposal (of three), and the situations the owner wants asked every time.",
  parameters: { properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" } }, required: ["project"] },
  mark: (args) => `reading what triage learnt on ${text(args, "project", 80)}`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const view = await team(ctx, project);
    const role = rolesOf(view).find((r) => r.on === "card" && !r.off && !r.error);
    if (!role) return `No role reads the cards on ${short(project)}, so nothing is learnt there.`;
    const rules = role.rules;
    if (!rules || (!rules.confirmed.length && !rules.pending.length && !rules.asked.length)) return `${role.name} on ${short(project)} has learnt nothing yet.`;
    const out: string[] = [];
    if (rules.confirmed.length) out.push(`Confirmed: ${rules.confirmed.map((r) => `${ruleWords(r)}, applied ${plural(r.applied, "time")}`).join("; ")}.`);
    if (rules.pending.length) out.push(`Counting: ${rules.pending.map((r) => `${ruleWords(r)}, ${r.status === "proposed" ? "proposed to you" : `${Math.min(r.applied, 3)} of 3`}`).join("; ")}.`);
    if (rules.asked.length) out.push(`Asked every time: ${rules.asked.map((r) => `${r.kind} cards when ${r.pattern}`).join("; ")}.`);
    return spoken(`${role.name} on ${short(project)}. ${out.join(" ")}`);
  },
};

interface Example {
  name: string;
  title: string;
  description: string;
  when: string;
}

export const exampleRoles: JarvisTool = {
  name: "example_roles",
  description: "Lists the example roles shogun-flow ships, which a project can add: each with its name, what it does and when it runs.",
  parameters: { properties: {} },
  mark: () => "reading the example roles",
  async run(_args, ctx) {
    const { examples } = await ctx.call<{ examples: Example[] }>("GET", "/api/roles/examples");
    if (!examples.length) return "There are no example roles.";
    return spoken(`${plural(examples.length, "example role")}: ${examples.map((e) => `${e.name}, ${e.description || e.title}, runs on ${e.when}`).join("; ")}.`);
  },
};

export const addExampleRole: JarvisTool = {
  name: "add_example_role",
  description: "Adds one of the example roles to a project: copied into its roles folder, left uncommitted, with a setup section the owner fills in on the Team page before it is of use.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      name: { type: "string", description: "The example's name, as example_roles lists it" },
    },
    required: ["project", "name"],
  },
  acts: true,
  mark: (args) => `add the ${text(args, "name", 40)} role`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const name = await exampleArg(args, ctx);
    return `Add the ${name} example role to ${short(project)}? Its file is left uncommitted, and its setup section is yours to fill in.`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const name = await exampleArg(args, ctx);
    await ctx.call("POST", path(project, "/roles/add"), { name });
    return `Added the ${name} role to ${short(project)}. The file is left uncommitted; fill in its setup section on the Team page.`;
  },
};

async function exampleArg(args: ToolArgs, ctx: ToolCtx): Promise<string> {
  const said = text(args, "name", 64).toLowerCase().replace(/[\s_]+/g, "-");
  const { examples } = await ctx.call<{ examples: Example[] }>("GET", "/api/roles/examples");
  const found = examples.find((e) => e.name === said);
  if (!found) throw new Error(`There is no example role "${said}". The examples: ${examples.map((e) => e.name).join(", ") || "none"}.`);
  return found.name;
}

interface ProjectRow {
  project: string;
  team: string | null;
}

export const projectTeams: JarvisTool = {
  name: "project_teams",
  description: "Reads how the projects are grouped into teams on this board: each team with its projects, then those in no team.",
  parameters: { properties: {} },
  mark: () => "reading the teams",
  async run(_args, ctx) {
    const { projects } = await ctx.call<{ projects: ProjectRow[] }>("GET", "/api/projects");
    const teams = new Map<string, string[]>();
    const loose: string[] = [];
    for (const p of projects) {
      if (p.team) teams.set(p.team, [...(teams.get(p.team) ?? []), short(p.project)]);
      else loose.push(short(p.project));
    }
    if (!teams.size) return "No project is in a team.";
    const out = [...teams].map(([t, ps]) => `${t}: ${ps.join(", ")}.`);
    if (loose.length) out.push(`In no team: ${loose.join(", ")}.`);
    return out.join(" ");
  },
};

export const setProjectTeam: JarvisTool = {
  name: "set_project_team",
  description: "Puts a project in a team (a name the owner gives; a new one makes the team), or out of any team with an empty team.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      team: { type: "string", description: "The team's name; empty for no team" },
    },
    required: ["project"],
  },
  acts: true,
  mark: (args) => `${text(args, "project", 80)} to ${text(args, "team", 40) || "no team"}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const team = text(args, "team", 40);
    return team ? `Put ${short(project)} in the team ${team}?` : `Take ${short(project)} out of its team?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const r = await ctx.call<{ team: string | null }>("POST", "/api/projects/team", { project, team: text(args, "team", 40) || null });
    return r.team ? `${short(project)} is in the team ${r.team}.` : `${short(project)} is in no team.`;
  },
};

export const teamTools: JarvisTool[] = [teamRoster, readRole, switchRole, triageLearnt, exampleRoles, addExampleRole, projectTeams, setProjectTeam];
