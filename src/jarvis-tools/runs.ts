// Runs by voice: the owner's words typed into one live session, a run stopped or started, its screen
// read out, a dispatch pass now and the project's dispatch turned live or dry. Each through the board's
// own endpoints (the run panel's reply and stop, the owner's start, look now, the mode switch), so
// every refusal and event is the click's. Never the run's keys: typing on a prompt answers it.
import type { DispatchPlan } from "../core/dispatcher.ts";
import { LIVE, type Card, type Run, type RunStatus } from "../core/types.ts";
import { spoken } from "./merge.ts";
import type { RunBrief } from "./see.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** How many of a screen's last non-empty lines are read out. */
export const SCREEN_LINES = 12;
/** The frame the owner's words get in a session, as the note to every agent has it. */
export const OWNER_PREFIX = "NOTE FROM THE OWNER: ";

interface RunPage {
  run: Run;
  cards: Card[];
  screen?: string | null;
}

const base = (project: string) => `/api/p/${encodeURIComponent(project)}`;
const issueArg = (args: ToolArgs) => text(args, "issue", 40).replace(/^#/, "");
/** A project as it is said: its name, or the whole slug when another project shares the name. */
const said = (project: string, projects: string[]) => {
  const name = project.slice(project.indexOf("/") + 1);
  return projects.filter((p) => p.slice(p.indexOf("/") + 1) === name).length > 1 ? project : name;
};
/** Live by the run's own fields: not ended, and in a live status. Never by a missing outcome. */
export const isLive = (r: { ended_at?: number | null; status: RunStatus | string }) => r.ended_at == null && (LIVE as string[]).includes(r.status);
const openCards = (cards: Card[]) => cards.filter((c) => c.status === "open" || c.status === "pending");

function projectFrom(args: ToolArgs, ctx: ToolCtx): { project: string; name: string } {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return { project, name: said(project, ctx.projects()) };
}

/** The run a call names: by id, or the live run on its issue; with `live`, an ended one is refused. */
async function findRun(args: ToolArgs, ctx: ToolCtx, opts: { live: boolean; bare?: boolean }): Promise<{ project: string; name: string; page: RunPage }> {
  const { project, name } = projectFrom(args, ctx);
  let id = text(args, "run", 80);
  if (!id) {
    const issue = issueArg(args);
    if (!issue) throw new Error("Name the issue, or the run.");
    const { runs } = await ctx.call<{ runs: RunBrief[] }>("GET", `${base(project)}/issues/${encodeURIComponent(issue)}/runs`);
    const live = runs.filter(isLive).at(-1);
    const pick = live ?? (opts.live ? undefined : runs.at(-1));
    if (!pick) throw new Error(runs.length ? `No run is at work on issue ${issue} in ${name}: its last run ended.` : `No run on issue ${issue} in ${name} yet.`);
    id = pick.id;
  }
  const page = await ctx.call<RunPage>("GET", `${base(project)}/runs/${encodeURIComponent(id)}${opts.bare ? "?bare=1" : ""}`);
  if (opts.live && !isLive(page.run)) throw new Error(`The ${page.run.role} run on issue ${page.run.issue} in ${name} has ended, so there is no session to reach.`);
  return { project, name, page };
}

const who = (run: Run, name: string) => `the ${run.role} on ${name} issue ${run.issue}${run.title ? `, "${run.title}"` : ""}`;

const runParams = {
  project: { type: "string" as const, description: "The project as the brief names it in parentheses: owner/name" },
  issue: { type: "string" as const, description: "The issue id as the brief writes it, without #: 42, or SKL-1185" },
  run: { type: "string" as const, description: "A run's id, when the owner names one instead of an issue" },
};

/** Why typing into this run would be wrong now, or null. */
function heldOnPrompt(page: RunPage): string | null {
  const card = openCards(page.cards).find((c) => c.kind === "permission" || c.kind === "screen");
  if (card) return `it waits on a ${card.kind === "permission" ? "permission" : "question on its screen"}: typing would answer it. Answer its card with answer_card instead.`;
  if (page.run.status === "waiting") return "it waits on a card for you: typing would answer the prompt. Answer its card with answer_card instead.";
  return null;
}

export const tellAgent: JarvisTool = {
  name: "tell_agent",
  description:
    "Types the owner's words into one live agent session, as a note from the owner: to steer the agent on one issue. Refused when the session waits on a prompt or a permission (use answer_card then) or the run has ended. For every agent at once use note_to_agents.",
  parameters: { properties: { ...runParams, text: { type: "string", description: "The owner's words for the agent, as they said them" } }, required: ["project", "text"] },
  acts: true,
  mark: (args) => `tell the agent on ${issueArg(args) || text(args, "run", 20) || "a run"}`,
  async readback(args, ctx) {
    const words = text(args, "text", 2000);
    if (!words) throw new Error("Say what to tell the agent.");
    const { name, page } = await findRun(args, ctx, { live: true });
    const held = heldOnPrompt(page);
    if (held) throw new Error(`Not typed: ${who(page.run, name)} ${held}`);
    return spoken(`Tell ${who(page.run, name)}: "${words.slice(0, 300)}"? It is typed into that session now.`);
  },
  async run(args, ctx) {
    const words = text(args, "text", 2000);
    if (!words) throw new Error("Say what to tell the agent.");
    const { project, name, page } = await findRun(args, ctx, { live: true });
    // Checked again: the session may have reached a prompt since the readback.
    const held = heldOnPrompt(page);
    if (held) throw new Error(`Not typed: ${who(page.run, name)} ${held}`);
    const framed = words.toUpperCase().startsWith(OWNER_PREFIX.trim()) ? words : `${OWNER_PREFIX}${words}`;
    await ctx.call("POST", `${base(project)}/runs/${encodeURIComponent(page.run.id)}/reply`, { text: framed });
    return spoken(`Told ${who(page.run, name)}.`);
  },
};

export const stopRun: JarvisTool = {
  name: "stop_run",
  description: "Stops the live run on an issue, as the run panel's stop does: the session ends, its branch is kept, the issue is taken off the queue and the run's open cards close.",
  parameters: { properties: runParams, required: ["project"] },
  acts: true,
  mark: (args) => `stop the run on ${issueArg(args) || text(args, "run", 20) || "an issue"}`,
  async readback(args, ctx) {
    const { name, page } = await findRun(args, ctx, { live: true });
    const cards = openCards(page.cards).length;
    return spoken(
      `Stop ${who(page.run, name)}? Its session ends and its branch is kept${page.run.pr != null ? `, pull request ${page.run.pr} stays open` : ""}; issue ${page.run.issue} is taken off the queue${cards === 1 ? " and its open card closes" : cards ? ` and its ${cards} open cards close` : ""}.`,
    );
  },
  async run(args, ctx) {
    const { project, name, page } = await findRun(args, ctx, { live: true });
    await ctx.call("POST", `${base(project)}/runs/${encodeURIComponent(page.run.id)}/stop`);
    return spoken(`Stopped ${who(page.run, name)}. Its branch is kept.`);
  },
};

/** The issue's runs, and the open blocked or failed card on its last run, if any. */
async function issueState(ctx: ToolCtx, project: string, issue: string): Promise<{ live: RunBrief | null; card: Card | null; title: string | null }> {
  const { runs } = await ctx.call<{ runs: RunBrief[] }>("GET", `${base(project)}/issues/${encodeURIComponent(issue)}/runs`);
  const live = runs.filter(isLive).at(-1) ?? null;
  const last = runs.at(-1);
  let card: Card | null = null;
  if (!live && last) {
    const page = await ctx.call<RunPage>("GET", `${base(project)}/runs/${encodeURIComponent(last.id)}`).catch(() => null);
    card = page ? (openCards(page.cards).find((c) => c.kind === "blocked" || c.kind === "failed") ?? null) : null;
  }
  return { live, card, title: runs.find((r) => r.title)?.title ?? null };
}

export const startRun: JarvisTool = {
  name: "start_run",
  description:
    "Starts a run on an issue now, as the owner's start on the board: the build role (or a before-build role first) on a fresh worktree. Refused while a run is live on it. When the last run is blocked or failed with its card open, answer that card's try again or retry instead, which keeps the run's context; only when the owner insists on a fresh start, call with fresh true.",
  parameters: {
    properties: {
      project: runParams.project,
      issue: runParams.issue,
      fresh: { type: "boolean", description: "True only when the owner insists on a fresh run though a blocked or failed card is open" },
    },
    required: ["project", "issue"],
  },
  acts: true,
  mark: (args) => `start a run on ${issueArg(args) || "an issue"}`,
  async readback(args, ctx) {
    const { project, name } = projectFrom(args, ctx);
    const issue = issueArg(args);
    if (!/^[\w-]{1,64}$/.test(issue)) throw new Error("Name the issue to start.");
    const { live, card, title } = await issueState(ctx, project, issue);
    if (live) throw new Error(`Issue ${issue} in ${name} already has a run: the ${live.role} is ${live.status}.`);
    if (card && args.fresh !== true) {
      const choice = card.kind === "failed" ? "retry" : "try again";
      throw new Error(`Issue ${issue} in ${name} has an open ${card.kind} card. Answering it with "${choice}" through answer_card keeps the run's context; offer that. Only if the owner insists on a fresh run, call start_run again with fresh true.`);
    }
    return spoken(`Start a run on ${name} issue ${issue}${title ? `, "${title}"` : ""}? An agent starts on it now${card ? `, fresh, and the ${card.kind} run's context is not kept` : ""}.`);
  },
  async run(args, ctx) {
    const { project, name } = projectFrom(args, ctx);
    const issue = issueArg(args);
    if (!/^[\w-]{1,64}$/.test(issue)) throw new Error("Name the issue to start.");
    const { run } = await ctx.call<{ run: Run }>("POST", `${base(project)}/runs`, { issue: /^\d+$/.test(issue) ? Number(issue) : issue });
    return spoken(`Started the ${run.role} on ${name} issue ${issue}.`);
  },
};

/** A screen's last non-empty lines, without terminal codes. */
export function screenLines(screen: string, n = SCREEN_LINES): string[] {
  return screen
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-_]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .split("\n")
    .map((l) => l.replace(/[─━│┃╭╮╰╯┌┐└┘]+/g, " ").replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0)
    .slice(-n);
}

/** Words as a terminal shows them: markdown marks gone, spaces collapsed. */
const flat = (s: string) => s.replace(/[*`_#>|]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * A screen without the lines that echo the session's prompt: the role's instructions, its examples
 * among them, scrolled up the screen read as if the agent had said them. A line of the agent's own
 * (`⏺`, `✻`) or the owner's (`❯`) is always kept, and a short one only goes when it is a whole line of the prompt.
 */
export function withoutPrompt(screen: string, prompt: string | null): string {
  if (!prompt) return screen;
  const said = flat(prompt);
  const lines = new Set(prompt.split("\n").map(flat));
  return screen
    .split("\n")
    .filter((line) => {
      const words = flat(line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ""));
      if (!words || /^\s*[⏺✻❯●]/.test(line)) return true;
      return words.length < 12 ? !lines.has(words) : !said.includes(words);
    })
    .join("\n");
}

export const readScreen: JarvisTool = {
  name: "read_screen",
  description: "Reads the last lines of a run's terminal screen: the live run on an issue, or a run by id. Use it when the owner asks what an agent's screen shows right now.",
  parameters: { properties: runParams, required: ["project"] },
  mark: (args) => `reading the screen on ${issueArg(args) || text(args, "run", 20) || "a run"}`,
  async run(args, ctx) {
    try {
      const { name, page } = await findRun(args, ctx, { live: false, bare: true });
      const lines = screenLines(page.screen ?? "");
      if (!lines.length) return spoken(`The screen of ${who(page.run, name)} is empty${isLive(page.run) ? "" : ": the run has ended"}.`);
      return `Its screen shows:\n${lines.map((l) => (l.length > 200 ? `${l.slice(0, 200)}…` : l)).join("\n")}`;
    } catch (e) {
      return (e as Error).message;
    }
  },
};

type PlanAnswer = { plan: (DispatchPlan & { at: number; error: string | null }) | null };

/** What a dispatch pass decided, in words. */
export function planWords(name: string, plan: PlanAnswer["plan"]): string {
  if (!plan) return `${name} has not been read yet.`;
  if (plan.error) return `${name}: its issues could not be read: ${plan.error}`;
  const dry = plan.mode !== "live";
  const out: string[] = [];
  if (plan.start.length) {
    const what = plan.start.map((i) => `issue ${i.id}, "${i.title}"${plan.planning.includes(i.id) ? " to plan" : ""}`).join("; ");
    out.push(dry ? `${name} is a dry run, so nothing starts; live it would start ${what}.` : `${name} starts ${what}.`);
  } else {
    out.push(`${name} starts nothing${dry ? ": it is a dry run" : ""}.`);
    if (plan.held) out.push(`${plan.held}.`);
    const waits = plan.waiting.slice(0, 4).map((w) => `issue ${w.issue.id} ${w.reason}`);
    if (waits.length) out.push(`Waiting: ${waits.join("; ")}${plan.waiting.length > waits.length ? `, and ${plan.waiting.length - waits.length} more` : ""}.`);
    else if (!plan.held) out.push(plan.free > 0 ? "No issue is ready." : "Every place is taken.");
  }
  return spoken(out.join(" "));
}

export const lookNow: JarvisTool = {
  name: "look_now",
  description: "Reads the trackers again now and runs a dispatch pass, as the board's look now: then says what it starts, or why nothing.",
  parameters: { properties: { project: runParams.project }, required: ["project"] },
  acts: true,
  mark: (args) => `look now on ${text(args, "project", 80) || "a project"}`,
  async readback(args, ctx) {
    const { name } = projectFrom(args, ctx);
    return `Look at ${name}'s tracker now? A live project may start new work at once.`;
  },
  async run(args, ctx) {
    const { project, name } = projectFrom(args, ctx);
    const r = await ctx.call<PlanAnswer>("POST", `${base(project)}/dispatch`);
    return planWords(name, r.plan);
  },
};

export const setDispatch: JarvisTool = {
  name: "set_dispatch",
  description: "Turns a project's dispatch live (new work starts from its queue) or to a dry run (nothing new starts; runs at work go on), as the board's mode switch.",
  parameters: {
    properties: {
      project: runParams.project,
      live: { type: "boolean", description: "True to go live, false for a dry run" },
    },
    required: ["project", "live"],
  },
  acts: true,
  mark: (args) => `turn ${text(args, "project", 80) || "a project"} ${args.live === true ? "live" : "to a dry run"}`,
  async readback(args, ctx) {
    const { name } = projectFrom(args, ctx);
    if (typeof args.live !== "boolean") throw new Error("Say live or dry run.");
    return args.live ? `Turn ${name} live, so new work starts?` : `Turn ${name} to a dry run? Nothing new starts; runs at work go on.`;
  },
  async run(args, ctx) {
    const { project, name } = projectFrom(args, ctx);
    if (typeof args.live !== "boolean") throw new Error("Say live or dry run.");
    try {
      const { mode } = await ctx.call<{ mode: "live" | "dry" }>("POST", `${base(project)}/mode`, { mode: args.live ? "live" : "dry" });
      return mode === "live" ? `${name} is live: new work starts.` : `${name} is a dry run: nothing new starts.`;
    } catch (e) {
      throw new Error(spoken(`${name} was not turned ${args.live ? "live" : "to a dry run"}: ${(e as Error).message}`));
    }
  },
};

export const runTools: JarvisTool[] = [tellAgent, stopRun, startRun, readScreen, lookNow, setDispatch];
