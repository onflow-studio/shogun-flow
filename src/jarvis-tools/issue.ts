// Reading an issue from its project's tracker: what it is, where it stands, what it waits for.
import { noProject, projectOf, text, type JarvisTool } from "./types.ts";

export const readIssue: JarvisTool = {
  name: "read_issue",
  description: "Reads one issue from a project's tracker: its title, state, labels, what it waits for and the start of its description. Use it whenever the owner asks what an issue is about.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name" },
      issue: { type: "string", description: "The issue id as the brief writes it, without #: 42, or SKL-1185" },
    },
    required: ["project", "issue"],
  },
  mark: (args) => `reading ${text(args, "issue", 40) || "an issue"}`,
  async run(args, ctx) {
    const project = projectOf(text(args, "project"), ctx.projects());
    if (!project) return noProject(text(args, "project"), ctx.projects());
    const r = await ctx.call<{ text: string }>("GET", `/api/jarvis/issue?project=${encodeURIComponent(project)}&issue=${encodeURIComponent(text(args, "issue", 40))}`);
    return r.text;
  },
};
