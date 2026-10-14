// Reading an issue from its project's tracker: what it is, where it stands, what it waits for.
import { noProject, projectOf, text, type JarvisTool } from "./types.ts";

/** The description is said up to here. */
export const DESCRIPTION_MAX = 600;

/** A markdown description as plain sentences for the ear: code, links, images, tables and marks gone. */
export function plainText(md: string, max = DESCRIPTION_MAX): string {
  const plain = md
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?(```|$)/g, "\n(a code block)\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s*\|?\s*:?-{3,}.*$/, "")
        .replace(/^\s*\|\s*|\s*\|\s*$/g, "")
        .replace(/\s*\|\s*/g, ", ")
        .replace(/^\s{0,3}#{1,6}\s+(.*)$/, "$1")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
        .replace(/^\s*>\s?/, "")
        .trim(),
    )
    .filter(Boolean)
    .map((l) => (/[.:;!?,]$/.test(l) ? l : `${l}.`))
    .join(" ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
    .replace(/[*`~]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : plain;
}

/** `issueText`'s answer for the voice: its head as it is, the description after the first blank line made plain and cut. */
export function spokenIssue(raw: string): string {
  const at = raw.indexOf("\n\n");
  if (at < 0) return raw;
  const body = raw.slice(at + 2).trim();
  return `${raw.slice(0, at)}\n\n${body === "(no description)" ? body : plainText(body) || "(no description)"}`;
}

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
    return spokenIssue(r.text);
  },
};
