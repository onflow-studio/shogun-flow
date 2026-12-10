// Moving work by voice: queue an issue to build or to plan, or take it off; park it until something
// clears and unpark it; skip a stuck issue's wait or queue its blockers too; turn the backlog pull on
// or off. Each goes through the endpoint the owner's click does, so the same checks and events.
import { groupsIn, refsText } from "../core/blockers.ts";
import { parseWait, probeText } from "../core/park.ts";
import { issueRef } from "../core/outcome.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const PROJECT = { type: "string", description: "The project as the brief names it in parentheses: owner/name" } as const;
const ISSUE = { type: "string", description: "The issue id as the brief writes it, without #: 42, or SKL-1185" } as const;

/** The forms a park's words may take, said when they do not parse. */
export const WAIT_FORMS = "until 2026-10-20, 3 days, 2 weeks, for #41 or PR #41 (the project's own work), for a URL, for pkg@1.2.3, for owner/repo#12, or for owner/repo PR 34";

const short = (project: string) => project.slice(project.indexOf("/") + 1);
const api = (project: string, path: string) => `/api/p/${encodeURIComponent(project)}${path}`;

/** The project the arguments name; throws with the board's projects when none matches. */
function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const project = projectOf(text(args, "project"), ctx.projects());
  if (!project) throw new Error(noProject(text(args, "project"), ctx.projects()));
  return project;
}

/** The issue the arguments name, as the tracker writes it (`42`, `ENG-123`); throws when it is no id. */
function issueArg(args: ToolArgs): string {
  const id = text(args, "issue", 80).replace(/^(issue\s+)?#?/i, "").trim();
  if (!/^[\w-]{1,64}$/.test(id)) throw new Error(`"${id.slice(0, 40)}" is not an issue id: say a number like 42, or a key like ENG-123.`);
  return id;
}

/** `widgets #42 "Fix the widget"`: the title from the tracker when it answers, else the issue alone. */
async function named(project: string, id: string, ctx: ToolCtx): Promise<string> {
  const ref = issueRef(id);
  const r = await ctx.call<{ text: string }>("GET", `/api/jarvis/issue?project=${encodeURIComponent(project)}&issue=${encodeURIComponent(id)}`).catch(() => null);
  const first = r?.text.split("\n")[0] ?? "";
  const title = first.startsWith(`${ref}: `) ? first.slice(ref.length + 2).trim() : "";
  return `${short(project)} ${ref}${title ? ` "${title}"` : ""}`;
}

const AS = { build: "ready", plan: "plan", off: "off" } as const;
type As = keyof typeof AS;
const asArg = (args: ToolArgs, allowed: As[]): As => {
  const as = text(args, "as", 10).toLowerCase() as As;
  if (!allowed.includes(as)) throw new Error(`"as" is one of ${allowed.join(", ")}.`);
  return as;
};

export const queueIssue: JarvisTool = {
  name: "queue_issue",
  description: "Queues one issue: to build, to plan first (a planner writes it up), or off both queues. Use it when the owner says to queue, build, plan or drop an issue.",
  parameters: {
    properties: { project: PROJECT, issue: ISSUE, as: { type: "string", description: "build, plan, or off", enum: ["build", "plan", "off"] } },
    required: ["project", "issue", "as"],
  },
  mark: (a) => `queue ${text(a, "issue", 40)} ${text(a, "as", 10) === "off" ? "off" : `to ${text(a, "as", 10)}`}`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const as = asArg(args, ["build", "plan", "off"]);
    const what = await named(project, issueArg(args), ctx);
    return as === "off" ? `Take ${what} off the queue?` : `Queue ${what} to ${as}?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const as = asArg(args, ["build", "plan", "off"]);
    await ctx.call("POST", api(project, "/issues/mark"), { [AS[as]]: [id] });
    return as === "off" ? `Done: ${issueRef(id)} is off the queue.` : `Done: ${issueRef(id)} is queued to ${as}.`;
  },
};

/** The owner's words as the inbox's `wait …` answer: `3 days` and `wait 3 days` alike. */
const waitWords = (args: ToolArgs) => {
  const w = text(args, "until", 400);
  return /^wait\b/i.test(w) ? w : `wait ${w}`;
};
const probeArg = (args: ToolArgs, now: number) => {
  const probe = parseWait(waitWords(args), now);
  if (!probe) throw new Error(`I cannot read "${text(args, "until", 80)}" as a wait. Say ${WAIT_FORMS}.`);
  return probe;
};

export const parkIssue: JarvisTool = {
  name: "park_issue",
  description: `Parks one issue: off both queues until a date or until something clears, checked hourly, then queued to build again. A live run on it stops. The wait is the owner's words: ${WAIT_FORMS}.`,
  parameters: {
    properties: { project: PROJECT, issue: ISSUE, until: { type: "string", description: `What it waits for, in the owner's words: ${WAIT_FORMS}` } },
    required: ["project", "issue", "until"],
  },
  mark: (a) => `park ${text(a, "issue", 40)}`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const probe = probeArg(args, ctx.now());
    const what = await named(project, id, ctx);
    return probe.kind === "date" ? `Park ${what} until ${probeText(probe)}?` : `Park ${what} until ${probeText(probe)}, checked hourly?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const probe = probeArg(args, ctx.now());
    await ctx.call("POST", api(project, `/park/${encodeURIComponent(id)}`), { wait: waitWords(args) });
    return `Done: ${issueRef(id)} is parked until ${probeText(probe)}.`;
  },
};

export const unparkIssue: JarvisTool = {
  name: "unpark_issue",
  description: "Unparks one parked issue: it is queued to build again now, without waiting for what it was parked on.",
  parameters: { properties: { project: PROJECT, issue: ISSUE }, required: ["project", "issue"] },
  mark: (a) => `unpark ${text(a, "issue", 40)}`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const { parks } = await ctx.call<{ parks: { issue: string }[] }>("GET", api(project, "/parks"));
    if (!parks.some((p) => p.issue === id)) throw new Error(`${issueRef(id)} is not parked in ${short(project)}.`);
    return `Unpark ${await named(project, id, ctx)} and queue it to build now?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    await ctx.call("POST", api(project, `/park/${encodeURIComponent(id)}/unpark`), {});
    return `Done: ${issueRef(id)} is queued to build again.`;
  },
};

interface StuckCard {
  id: number;
  project: string;
  kind: string;
  issue: string | null;
  run_id: string | null;
  choices: { label: string }[];
  question: string;
  detail?: string | null;
}

/** The open (or snoozed) card asking about the project's unqueued blockers, when it covers the issue; throws when none does. */
async function stuckCard(project: string, id: string, ctx: ToolCtx): Promise<StuckCard> {
  const { cards = [], snoozed = [] } = await ctx.call<{ cards?: StuckCard[]; snoozed?: StuckCard[] }>("GET", "/api/inbox");
  const card = [...cards, ...snoozed].find((c) => c.project === project && c.kind === "stuck" && !c.run_id && c.choices.some((ch) => ch.label === "skip the wait") && groupsIn(c.detail ?? null).some((g) => g.issues.includes(id)));
  if (!card) throw new Error(`${issueRef(id)} in ${short(project)} is not waiting on blockers nobody queued, so there is nothing to skip or queue.`);
  return card;
}

/** The choice's index on the stuck card; throws when the card does not offer it (no planner). */
function choiceOf(card: StuckCard, pick: "queue" | "plan" | "skip"): number {
  const i = card.choices.findIndex((ch) => (pick === "skip" ? ch.label === "skip the wait" : ch.label.startsWith(pick)));
  if (i < 0) throw new Error(pick === "plan" ? "Its blockers cannot be planned here: the project has no planner on. Queue them to build instead." : "The card does not offer that.");
  return i;
}

/** The blockers the card says hold the issue up, as its detail lists them. */
const blockersOf = (card: StuckCard, id: string) => refsText(groupsIn(card.detail ?? null).filter((g) => g.issues.includes(id)).map((g) => g.blocker)) || "its blockers";

export const skipWait: JarvisTool = {
  name: "skip_wait",
  description: "A ready issue stuck on blockers nobody queued stops waiting for them and starts on the next pass; the blockers stay as they are.",
  parameters: { properties: { project: PROJECT, issue: ISSUE }, required: ["project", "issue"] },
  mark: (a) => `skip the wait on ${text(a, "issue", 40)}`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const card = await stuckCard(project, id, ctx);
    choiceOf(card, "skip");
    return `Let ${await named(project, id, ctx)} start without waiting for ${blockersOf(card, id)}?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const card = await stuckCard(project, id, ctx);
    await ctx.call("POST", api(project, `/cards/${card.id}/answer`), { option: choiceOf(card, "skip"), issue: id });
    return `Done: ${issueRef(id)} no longer waits and starts on the next pass.`;
  },
};

export const queueBlockers: JarvisTool = {
  name: "queue_blockers",
  description: "For a ready issue stuck on blockers nobody queued: queues those blockers too, to build or to plan first, so the issue starts once they are done.",
  parameters: {
    properties: { project: PROJECT, issue: ISSUE, as: { type: "string", description: "build, or plan", enum: ["build", "plan"] } },
    required: ["project", "issue", "as"],
  },
  mark: (a) => `queue the blockers of ${text(a, "issue", 40)} to ${text(a, "as", 10)}`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const as = asArg(args, ["build", "plan"]);
    const card = await stuckCard(project, id, ctx);
    choiceOf(card, as === "build" ? "queue" : "plan");
    return `Queue ${blockersOf(card, id)} to ${as}, so ${await named(project, id, ctx)} starts after them?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const id = issueArg(args);
    const as = asArg(args, ["build", "plan"]);
    const card = await stuckCard(project, id, ctx);
    await ctx.call("POST", api(project, `/cards/${card.id}/answer`), { option: choiceOf(card, as === "build" ? "queue" : "plan"), issue: id });
    return `Done: ${blockersOf(card, id)} queued to ${as}; ${issueRef(id)} starts after them.`;
  },
};

const onArg = (args: ToolArgs): boolean => {
  const v = args.on;
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "on") return true;
  if (v === "false" || v === "off") return false;
  throw new Error(`"on" is true or false.`);
};

export const pullNext: JarvisTool = {
  name: "pull_next",
  description: "Turns a project's backlog pull on or off: while on, the top of the next list is queued whenever the queue runs short.",
  parameters: { properties: { project: PROJECT, on: { type: "boolean", description: "true to turn the pull on, false to turn it off" } }, required: ["project", "on"] },
  mark: (a) => `pull ${a.on === true || a.on === "true" || a.on === "on" ? "on" : "off"}`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    return onArg(args) ? `Turn the backlog pull on for ${short(project)}, so its next list feeds the queue?` : `Turn the backlog pull off for ${short(project)}?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const on = onArg(args);
    await ctx.call("POST", api(project, "/pull"), { on });
    return `Done: the pull is ${on ? "on" : "off"} for ${short(project)}.`;
  },
};

/** The tools that move work, in the order the agent reads them. */
export const moveTools: JarvisTool[] = [queueIssue, parkIssue, unparkIssue, skipWait, queueBlockers, pullNext];
