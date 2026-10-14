// Dictating a new issue: the owner says what they want, the voice shapes it into a title and a short
// description with a done-when, reads it back, and on a yes it is filed in the project's tracker
// (`POST /api/p/:project/issues/new`) and, when asked, queued (`issues/mark`).
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const QUEUES = ["none", "build", "plan"] as const;
type Queue = (typeof QUEUES)[number];

const queueOf = (args: ToolArgs): Queue => {
  const q = text(args, "queue", 10).toLowerCase();
  return (QUEUES as readonly string[]).includes(q) ? (q as Queue) : "none";
};

const short = (project: string) => project.slice(project.indexOf("/") + 1);

/** The description's first sentence, for the readback: the what, never a heading or the done-when. */
export function firstSentence(body: string, max = 200): string {
  const prose = body
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/^[\s>*_-]+/, "").trim())
    .filter((l) => l && !/^done when\b/i.test(l))
    .join(" ");
  const sentence = prose.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? prose;
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}

/** The project and the title, or why the issue cannot be filed. */
function check(args: ToolArgs, ctx: ToolCtx): { project: string; title: string; body: string } {
  const project = projectOf(text(args, "project"), ctx.projects());
  if (!project) throw new Error(noProject(text(args, "project"), ctx.projects()));
  const title = text(args, "title", 250).replace(/\s+/g, " ");
  if (!title) throw new Error("the issue needs a title");
  return { project, title, body: text(args, "body", 20_000) };
}

const QUEUE_WORDS: Record<Queue, string> = { none: "", build: ", to build", plan: ", to plan first" };

export const fileIssue: JarvisTool = {
  name: "file_issue",
  description: [
    "Files a new issue in a project's tracker from what the owner dictates, and queues it to build or to plan when the owner asks. Use it when the owner says to note, file or write down something for a project.",
    "Shape it before calling: the title is one short imperative line (Pause the exam timer when the tab is hidden).",
    "The body is a short what and why in the owner's own words, then a last line that starts with Done when: and says how anyone can tell it is finished.",
    "Propose that done-when line to the owner and agree on it before the first call; never invent one silently.",
    "queue is none unless the owner asks: build when the issue is clear and small, plan when it needs writing up first.",
  ].join(" "),
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it in parentheses: owner/name, or its short name when only one project has it" },
      title: { type: "string", description: "One short imperative line" },
      body: { type: "string", description: "What and why in the owner's words, then a last line starting with Done when:" },
      queue: { type: "string", enum: [...QUEUES], description: "none (the default), build, or plan: plan first" },
    },
    required: ["project", "title", "body"],
  },
  mark: (args) => `filing ${text(args, "title", 60) || "an issue"}`,
  acts: true,
  async readback(args, ctx) {
    const { project, title, body } = check(args, ctx);
    const what = firstSentence(body);
    return `File "${title}" in ${short(project)}${QUEUE_WORDS[queueOf(args)]}?${what ? ` In short: ${what}` : ""}`;
  },
  async run(args, ctx) {
    const { project, title, body } = check(args, ctx);
    const path = `/api/p/${encodeURIComponent(project)}`;
    const filed = await ctx.call<{ issue: { id: string }; written: boolean }>("POST", `${path}/issues/new`, { title, body });
    const id = filed.issue.id;
    const said = `Filed issue ${id} in ${short(project)}`;
    const queue = queueOf(args);
    if (queue === "none") return `${said}. It is on no queue yet.${filed.written ? "" : " It says nothing about when it is done."}`;
    try {
      await ctx.call("POST", `${path}/issues/mark`, queue === "build" ? { ready: [id] } : { plan: [id] });
    } catch (e) {
      return `${said}, but it could not be queued: ${(e as Error).message}.`;
    }
    return `${said}, queued ${queue === "build" ? "to build" : "to plan first"}.`;
  },
};
