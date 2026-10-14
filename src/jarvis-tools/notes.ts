// The owner's note to every agent of a project, by voice: set (typed into every live session now)
// or cleared, through `POST /api/p/:project/notes` as Settings does it.
import { scrub } from "../jarvis-memory.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const short = (project: string) => project.slice(project.indexOf("/") + 1);

function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return project;
}

function noteArg(args: ToolArgs): string {
  const note = text(args, "text", 4000);
  if (!note) throw new Error("The note is empty: say what to tell the agents.");
  return note;
}

const reached = (r: { sent?: number; skipped?: number }) => {
  const sent = r.sent ?? 0;
  const skipped = r.skipped ? `; ${r.skipped} waiting on a prompt did not get it now` : "";
  return `${sent} live ${sent === 1 ? "session" : "sessions"} got it${skipped}`;
};

export const noteToAgents: JarvisTool = {
  name: "note_to_agents",
  description: "Sets the owner's note to every agent of a project: typed into every live session now and told to every new one, until cleared. It replaces the note there was.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      text: { type: "string", description: "The note, in the owner's words" },
    },
    required: ["project", "text"],
  },
  mark: (args) => `note to ${short(text(args, "project", 80))}'s agents`,
  acts: true,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    return `Tell every agent on ${short(project)}: "${noteArg(args)}"?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const r = await ctx.call<{ sent?: number; skipped?: number }>("POST", `/api/p/${encodeURIComponent(project)}/notes`, { text: noteArg(args) });
    return `The note is set on ${short(project)}: ${reached(r)}.`;
  },
};

export const clearNote: JarvisTool = {
  name: "clear_note",
  description: "Clears the owner's note to every agent of a project: new sessions get none.",
  parameters: {
    properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" } },
    required: ["project"],
  },
  mark: (args) => `clear ${short(text(args, "project", 80))}'s note`,
  acts: true,
  async readback(args, ctx) {
    return `Clear the note to every agent on ${short(projectArg(args, ctx))}?`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    await ctx.call("POST", `/api/p/${encodeURIComponent(project)}/notes`, { clear: true });
    return `The note to every agent on ${short(project)} is cleared.`;
  },
};

export const readNotes: JarvisTool = {
  name: "read_notes",
  description: "Reads the owner's note to every agent of a project, the one every session is told, or says there is none.",
  parameters: {
    properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" } },
    required: ["project"],
  },
  mark: (args) => `reading ${short(text(args, "project", 80))}'s note`,
  async run(args, ctx) {
    const arg = text(args, "project");
    const project = projectOf(arg, ctx.projects());
    if (!project) return noProject(arg, ctx.projects());
    const { notes } = await ctx.call<{ notes?: string }>("GET", `/api/p/${encodeURIComponent(project)}/notes`);
    const note = (notes ?? "").trim();
    return note ? `The note to every agent on ${short(project)}: "${scrub(note, 1200)}"` : `There is no note to the agents on ${short(project)}.`;
  },
};
