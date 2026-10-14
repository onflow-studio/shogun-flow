// Every tool Jarvis has, and how one is run. A power adds its tools in a file of its own and lists
// them here, nowhere else: the agent's tool list, the page's dispatch and the confirmations follow.
import { createHash } from "node:crypto";
import { Confirmations } from "./confirm.ts";
import { chatTools } from "./chats.ts";
import { answerCard, dismissCard, listCards, readCard, snoozeCard } from "./inbox.ts";
import { boardTools } from "./board.ts";
import { fileIssue } from "./dictate.ts";
import { directionTools } from "./direction.ts";
import { readIssue } from "./issue.ts";
import { forgetMemory } from "./memory.ts";
import { clearNote, noteToAgents, readNotes } from "./notes.ts";
import { findTools } from "./find.ts";
import { mergeLine, mergePr, revertPr } from "./merge.ts";
import { moveTools } from "./move.ts";
import { runTools } from "./runs.ts";
import { issueStory, readPr, readRun } from "./see.ts";
import { numberTools } from "./numbers.ts";
import { workTools } from "./work.ts";
import { teamTools } from "./team.ts";
import { settingsTools } from "./settings.ts";
import { machineTools } from "./machine.ts";
import { setupTools } from "./setup.ts";
import { safeSpeech, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

export const TOOLS: JarvisTool[] = [readIssue, listCards, readCard, answerCard, snoozeCard, noteToAgents, clearNote, mergeLine, mergePr, revertPr, ...moveTools, fileIssue, ...directionTools, readPr, readRun, issueStory, forgetMemory, ...runTools, ...numberTools, ...workTools, ...teamTools, ...chatTools, dismissCard, readNotes, ...boardTools, ...findTools, ...settingsTools, ...machineTools, ...setupTools];

/** The tools as ElevenLabs takes them on the agent: client tools the page answers. An acting tool takes the `confirm` token too. */
export function toolDefs(tools: JarvisTool[] = TOOLS) {
  return tools.map((t) => ({
    type: "client",
    name: t.name,
    description: t.acts ? `${t.description} It changes things: call it first without confirm, read the question it returns to the owner word for word, and only after the owner clearly says yes call it again with the same arguments and confirm set to the token it gave. Never confirm on your own.` : t.description,
    expects_response: true,
    response_timeout_secs: 30,
    parameters: {
      type: "object",
      required: t.parameters.required ?? [],
      properties: { ...t.parameters.properties, ...(t.acts ? { confirm: { type: "string", description: "The token the first call gave, only after the owner said yes" } } : {}) },
    },
  }));
}

/** A fingerprint of the tool list: the agent is updated when it changes. */
export function toolsHash(tools: JarvisTool[] = TOOLS): string {
  return createHash("sha256").update(JSON.stringify(toolDefs(tools))).digest("hex").slice(0, 16);
}

export interface ToolResult {
  text: string;
  /** The transcript's mark for the call (`reading 42`, `asked: merge 41?`, `done: merged 41`). */
  mark: string;
  /** True when the tool changed something. */
  acted: boolean;
}

/** Runs a tool by name: a lookup at once, an acting tool after its readback and the owner's yes. */
export async function runTool(name: string, args: ToolArgs, ctx: ToolCtx, confirmations: Confirmations, tools: JarvisTool[] = TOOLS): Promise<ToolResult> {
  const r = await runOne(name, args, ctx, confirmations, tools);
  // Whatever a tool said, what leaves for the voice has no address, no markdown and nothing that looks like a key.
  return { ...r, text: safeSpeech(r.text), mark: safeSpeech(r.mark) };
}

async function runOne(name: string, args: ToolArgs, ctx: ToolCtx, confirmations: Confirmations, tools: JarvisTool[]): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { text: `There is no tool ${name.slice(0, 40)}.`, mark: `no tool ${name.slice(0, 40)}`, acted: false };
  const mark = tool.mark(args);
  try {
    if (!tool.acts) return { text: await tool.run(args, ctx), mark, acted: false };
    const token = typeof args.confirm === "string" ? args.confirm.trim() : "";
    if (!token) {
      const question = await tool.readback!(args, ctx);
      const t = confirmations.ask(name, args, ctx.now());
      return { text: `Ask the owner exactly this and wait: "${question}" If they say yes, call ${name} again with the same arguments and confirm "${t}". If not, drop it.`, mark: `asked: ${question}`, acted: false };
    }
    if (!confirmations.take(token, name, args, ctx.now())) return { text: "That yes is too old or was for something else: read the action back to the owner again first.", mark: `not done: ${mark}`, acted: false };
    return { text: await tool.run(args, ctx), mark: `done: ${mark}`, acted: true };
  } catch (e) {
    return { text: `It did not work: ${(e as Error).message}`, mark: `failed: ${mark}`, acted: false };
  }
}

export { Confirmations };
export type { JarvisTool, ToolArgs, ToolCtx };
