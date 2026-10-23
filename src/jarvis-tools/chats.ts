// HR's chat and the product manager's by voice: asking, reading what came back, picking a choice of
// an open question, ending the session. Asynchronous: a question goes to the session and the answer
// comes later, which the alerts say (`chat` in jarvis-alerts.ts). HR's proposals are inbox cards only
// the owner applies (answer_card), never answered through the chat.
import type { HrView } from "../core/hr.ts";
import type { ChatKind, HrMessage } from "../core/types.ts";
import { spoken } from "./merge.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const path = (project: string, kind: ChatKind, rest = "") => `/api/p/${encodeURIComponent(project)}/${kind}${rest}`;
const short = (project: string) => project.slice(project.indexOf("/") + 1);
const WHO: Record<ChatKind, string> = { hr: "HR", pm: "the product manager" };
const Who = (kind: ChatKind) => (kind === "hr" ? "HR" : "The product manager");

function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return project;
}

function kindArg(args: ToolArgs): ChatKind {
  const k = text(args, "kind", 20).toLowerCase();
  if (k === "hr") return "hr";
  if (k === "pm" || k === "product manager" || k === "product-manager") return "pm";
  throw new Error('Say which chat: "hr" or "pm".');
}

/** Words that look like a secret: a key's prefix, a long token, a NAME=value of a key. Never sent to a session. */
export function looksSecret(words: string): boolean {
  return /\b(sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9]{8,}|\bxox[abpr]-|\bAKIA[0-9A-Z]{12,}|[A-Za-z0-9_\-+/=]{32,}|\b[A-Z][A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)\s*[=:]\s*\S+|\b(password|passwd|api key|token) (is|=|:)\s*\S+/i.test(words);
}

function wordsArg(args: ToolArgs): string {
  const words = text(args, "text", 4000);
  if (!words) throw new Error("Say what to ask.");
  if (looksSecret(words)) throw new Error("That looks like it holds a secret: secrets are never sent to a session by voice. Set them on the Machine page.");
  return words;
}

const ask = (kind: ChatKind): JarvisTool => ({
  name: `ask_${kind}`,
  description:
    kind === "hr"
      ? "Says something to a project's HR, the agent that changes the team (roles, settings) on the Team page's chat: a new session starts if none runs. HR answers later; read_chat reads its answer. Never use it to answer HR's proposal cards: those are inbox cards only the owner applies, with answer_card. Never pass a secret."
      : "Says something to a project's product manager, the agent that proposes what to build next, whose chat is on the Plan page: a new session starts if none runs. It answers later; read_chat reads its answer. Never pass a secret.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      text: { type: "string", description: "What to say, in the owner's words" },
    },
    required: ["project", "text"],
  },
  acts: true,
  mark: (args) => `asking ${WHO[kind]} on ${short(text(args, "project", 80))}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    return `Ask ${WHO[kind]} on ${short(project)}: "${wordsArg(args)}"?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    await ctx.call("POST", path(project, kind), { text: wordsArg(args) });
    return `Sent. ${Who(kind)} is working; I will tell you when it answers, or ask me.`;
  },
});

export const askHr = ask("hr");
export const askPm = ask("pm");

const kindParam = { type: "string" as const, description: "Which chat: hr (HR, the team) or pm (the product manager, on Plan)", enum: ["hr", "pm"] };

/** The open question of a chat, if any: its message. */
const openAsk = (view: HrView): HrMessage | null => [...view.messages].reverse().find((m) => m.who === "ask" && m.status === "open") ?? null;

const STATUS: Record<HrView["status"], string> = {
  none: "has not been asked anything yet",
  starting: "is starting",
  working: "is still thinking",
  waiting: "waits for you",
  idle: "is idle",
  ended: "has ended its session; what you say next starts a new one",
};

const LINE_MAX = 400;
const clip = (s: string) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > LINE_MAX ? `${one.slice(0, LINE_MAX - 1).trimEnd()}…` : one;
};

function lineOf(kind: ChatKind, m: HrMessage): string {
  if (m.who === "ask") return `${Who(kind)} asks: ${clip(m.text)}`;
  if (m.who === "change") return `Change: ${clip(m.text)}`;
  if (m.who === "note") return `Note: ${clip(m.text)}`;
  return `${Who(kind)}: ${clip(m.text)}`;
}

export const readChat: JarvisTool = {
  name: "read_chat",
  description: "Reads HR's or the product manager's chat on a project: whether it is working, waiting or ended, what it said since the owner's last message, and an open question with its numbered choices.",
  parameters: {
    properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" }, kind: kindParam },
    required: ["project", "kind"],
  },
  mark: (args) => `reading ${text(args, "kind", 10)}'s chat`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const kind = kindArg(args);
    const view = await ctx.call<HrView>("GET", path(project, kind));
    const out = [`${Who(kind)} on ${short(project)} ${STATUS[view.status] ?? view.status}.`];
    const lastOwner = view.messages.map((m) => m.who).lastIndexOf("owner");
    const since = view.messages.slice(lastOwner + 1).filter((m) => m.who !== "owner").slice(-6);
    if (lastOwner >= 0) out.push(`You said: ${clip(view.messages[lastOwner]!.text)}`);
    if (since.length) out.push(...since.map((m) => lineOf(kind, m)));
    else if (lastOwner >= 0 && view.status === "working") out.push("No answer yet: still thinking.");
    const open = openAsk(view);
    if (open?.choices.length) out.push(`Its choices: ${open.choices.map((c, i) => `${i + 1}, ${c.label}`).join("; ")}.`);
    return spoken(out.join(" "));
  },
};

/** The choice the owner picked: by number from 1, or by its label's words. */
function choiceOf(open: HrMessage, said: string): number {
  const n = /^\d{1,2}$/.test(said) ? Number(said) - 1 : -1;
  if (n >= 0 && n < open.choices.length) return n;
  const want = said.toLowerCase().trim();
  const i = open.choices.findIndex((c) => c.label.toLowerCase().trim() === want);
  if (i >= 0) return i;
  const starts = open.choices.map((c, j) => [c, j] as const).filter(([c]) => c.label.toLowerCase().startsWith(want));
  if (want && starts.length === 1) return starts[0]![1];
  throw new Error(`"${said.slice(0, 80)}" is not one of its choices: ${open.choices.map((c, j) => `${j + 1}, ${c.label}`).join("; ")}.`);
}

async function openOf(ctx: ToolCtx, project: string, kind: ChatKind): Promise<HrMessage> {
  const view = await ctx.call<HrView>("GET", path(project, kind));
  const open = openAsk(view);
  if (!open) throw new Error(`${Who(kind)} on ${short(project)} has no open question.`);
  if (!open.choices.length) throw new Error(`${Who(kind)}'s question has no choices: answer it in words with ask_${kind}.`);
  return open;
}

export const answerChat: JarvisTool = {
  name: "answer_chat",
  description: "Picks one of the choices of HR's or the product manager's open question on a project, by its number from read_chat or its words. For an answer in the owner's own words, use ask_hr or ask_pm.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      kind: kindParam,
      choice: { type: "string", description: "The choice's number from 1, or its words" },
    },
    required: ["project", "kind", "choice"],
  },
  acts: true,
  mark: (args) => `answering ${text(args, "kind", 10)}: ${text(args, "choice", 40)}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const kind = kindArg(args);
    const open = await openOf(ctx, project, kind);
    const i = choiceOf(open, text(args, "choice", 200));
    return spoken(`${Who(kind)} on ${short(project)} asks: ${clip(open.text).replace(/[.?!]*$/, "?")} Answer "${open.choices[i]!.label}"?`);
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const kind = kindArg(args);
    const open = await openOf(ctx, project, kind);
    const i = choiceOf(open, text(args, "choice", 200));
    await ctx.call("POST", path(project, kind, "/answer"), { message: open.id, option: i });
    return spoken(`Answered "${open.choices[i]!.label}". ${Who(kind)} is working; I will tell you when it answers.`);
  },
};

export const endChat: JarvisTool = {
  name: "end_chat",
  description: "Ends HR's or the product manager's session on a project. The chat stays, and what the owner says next starts a new session.",
  parameters: {
    properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" }, kind: kindParam },
    required: ["project", "kind"],
  },
  acts: true,
  mark: (args) => `ending ${text(args, "kind", 10)}'s session`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const kind = kindArg(args);
    const view = await ctx.call<HrView>("GET", path(project, kind));
    if (view.status === "none" || view.status === "ended") throw new Error(`${Who(kind)} on ${short(project)} has no session running.`);
    return `End ${WHO[kind]}'s session on ${short(project)}? The chat stays${kind === "hr" ? ", and the changes HR made stay" : ""}.`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const kind = kindArg(args);
    await ctx.call("POST", path(project, kind, "/end"));
    return `${Who(kind)}'s session on ${short(project)} has ended.`;
  },
};

export const chatTools: JarvisTool[] = [askHr, askPm, readChat, answerChat, endChat];
