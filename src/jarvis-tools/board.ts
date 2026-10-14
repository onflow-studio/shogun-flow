// The board by voice, as a whole: what Jarvis can do (`board_help`, grouped from the tool list itself,
// so it never drifts), and a safe fallback that reads any page of the board from an allow-list
// (`board_paths`, `board_get`). The agent names a page, never a path: what is not on the list, a
// session's screen, the config, setup, the machine, secrets, accounts and the like, stays out of reach.
import { scrub } from "../jarvis-memory.ts";
import { spoken } from "./see.ts";
import { noProject, notByVoice, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** What can be done by voice, by group, in the order help says them. */
export const GROUPS: Array<{ id: string; say: string }> = [
  { id: "inbox", say: "The inbox: what waits for you, one card in full, an answer, a snooze or a dismiss" },
  { id: "moving", say: "Moving work: queue an issue to build or to plan, park it, skip a wait, pull from the next list, file a new issue" },
  { id: "merging", say: "Merging: the merge line, merge a pull request, revert a merged one" },
  { id: "direction", say: "Direction: a project's goal, the product manager's suggestions, the next list's order" },
  { id: "seeing", say: "Seeing: an issue, its story, a run as it works, a pull request, a search across the board, any page of the board" },
  { id: "numbers", say: "Numbers: what merged, how long things take, what it costs" },
  { id: "team", say: "Team and chats: the roles, turning one on or off, the HR and product manager chats" },
  { id: "settings", say: "Settings and machine: a project's mode and settings, the machine's state" },
  { id: "notes", say: "Notes: read, set or clear the note to every agent of a project" },
  { id: "memory", say: "Memory: forget what earlier talks said" },
  { id: "other", say: "Other" },
];

/** The board's own pages and switches that stay off the voice, said once by help. */
export const BOARD_ONLY = "On the board only, never by voice: secrets and the environment file, the permissions mode, turning auto-merge on, MCP servers, remote access and accounts.";

/** Each known tool's group; a tool not listed falls to `groupOf`'s guess, then to "other", so a new tool never vanishes from help. */
const GROUP_OF: Record<string, string> = {
  list_cards: "inbox", read_card: "inbox", answer_card: "inbox", snooze_card: "inbox", dismiss_card: "inbox",
  queue_issue: "moving", park_issue: "moving", unpark_issue: "moving", skip_wait: "moving", queue_blockers: "moving", pull_next: "moving", file_issue: "moving",
  merge_line: "merging", merge_pr: "merging", revert_pr: "merging",
  project_direction: "direction", set_goal: "direction", answer_suggestion: "direction", rank_next: "direction",
  read_issue: "seeing", issue_story: "seeing", read_run: "seeing", read_pr: "seeing", find: "seeing", board_get: "seeing", board_paths: "seeing", board_help: "seeing",
  note_to_agents: "notes", clear_note: "notes", read_notes: "notes",
  forget_memory: "memory",
};

const GUESS: Array<[RegExp, string]> = [
  [/card|inbox/, "inbox"],
  [/merge|revert/, "merging"],
  [/number|stat|count|cost|token|done|metric/, "numbers"],
  [/team|role|hr|pm|chat/, "team"],
  [/setting|mode|machine|setup|config|dispatch/, "settings"],
  [/note/, "notes"],
  [/memory|forget/, "memory"],
  [/goal|suggest|direction|rank/, "direction"],
  [/queue|park|pull|skip|block|start|stop|file/, "moving"],
  [/read|run|pr|story|find|see|watch/, "seeing"],
];

export function groupOf(name: string): string {
  return GROUP_OF[name] ?? GUESS.find(([re]) => re.test(name))?.[1] ?? "other";
}

/** Help's lines from a tool list: one per group that has a tool, then what stays on the board. */
export function helpText(tools: JarvisTool[]): string {
  const by = new Map<string, string[]>();
  for (const t of tools) {
    const g = groupOf(t.name);
    by.set(g, [...(by.get(g) ?? []), t.name]);
  }
  const lines = GROUPS.filter((g) => by.has(g.id)).map((g) => `${g.say} (tools: ${by.get(g.id)!.join(", ")}).`);
  return ["What you can ask me by voice:", ...lines, BOARD_ONLY].join("\n");
}

export const boardHelp: JarvisTool = {
  name: "board_help",
  description: "Says what the owner can do by voice, one line per group (inbox, moving work, merging, direction, seeing, numbers, team, settings, notes, memory), and what stays on the board. Use it when the owner asks what you can do.",
  parameters: { properties: {} },
  mark: () => "what I can do",
  async run() {
    // Read lazily: the tool list imports this file.
    const { TOOLS } = await import("./index.ts");
    return helpText(TOOLS);
  },
};

/** A page of the board Jarvis may read: its name, its address (`{project}`, `{pr}`, `{issue}` filled; `q` from `words`), what it holds. */
export interface BoardPath {
  name: string;
  template: string;
  about: string;
  /** Whether `words` go along as the page's search. */
  q?: boolean;
}

export const PATHS: BoardPath[] = [
  { name: "projects", template: "/api/projects", about: "the projects on the board and how each stands" },
  { name: "inbox", template: "/api/inbox", about: "every open and snoozed card" },
  { name: "overview", template: "/api/overview", about: "Home: each project's line, what needs you, the latest digest" },
  { name: "feed", template: "/api/feed", about: "what the agents did in the last day" },
  { name: "activity", template: "/api/activity", about: "every project's events, newest first; words search them", q: true },
  { name: "home", template: "/api/p/{project}/home", about: "a project's headline, what needs you, what stopped and why" },
  { name: "pipeline", template: "/api/p/{project}/pipeline", about: "how many pieces of work sit in each stage" },
  { name: "timeline", template: "/api/p/{project}/timeline", about: "the issues in motion, by day" },
  { name: "parks", template: "/api/p/{project}/parks", about: "the parked issues and what each waits for" },
  { name: "done", template: "/api/p/{project}/done", about: "what merged, touches and tokens" },
  { name: "history", template: "/api/p/{project}/history", about: "finished issues and their runs; words search them", q: true },
  { name: "merge", template: "/api/p/{project}/merge", about: "the pull requests waiting to merge and the merge line" },
  { name: "pr", template: "/api/p/{project}/pr/{pr}", about: "one pull request, needs pr" },
  { name: "issue_runs", template: "/api/p/{project}/issues/{issue}/runs", about: "every run on one issue, needs issue" },
  { name: "goal", template: "/api/p/{project}/goal", about: "the project's goal" },
  { name: "notes", template: "/api/p/{project}/notes", about: "the owner's note to every agent" },
  { name: "whats_next", template: "/api/p/{project}/whats-next", about: "the goal, suggestions and what is lined up" },
  { name: "team", template: "/api/p/{project}/team", about: "the roles and their numbers" },
  { name: "roles", template: "/api/p/{project}/roles", about: "the project's roles" },
  { name: "project_activity", template: "/api/p/{project}/activity", about: "one project's events; words search them", q: true },
];

/** What no page on the list may ever become, whatever is filled in: a session's screen, settings, secrets and the machine's own. */
const NEVER = /\/runs\/[^/]+$|\/(config|setup|machine|secrets?|service|accounts?|hr|pm|events|checks|uncommitted|github|state|env|keys|hooks)(\/|$|\?)/;

const WORDS = /^[\w .#-]{0,200}$/;
const ISSUE = /^[\w-]{1,64}$/;

/** A page's address from the agent's arguments, checked; throws with the reason in words. */
export function pathFor(args: ToolArgs, projects: string[]): string {
  let what = text(args, "what", 60).toLowerCase().replace(/[\s-]+/g, "_");
  const projectArg = text(args, "project");
  if (what === "activity" && projectArg) what = "project_activity";
  const page = PATHS.find((p) => p.name === what);
  if (!page) throw new Error(`There is no page "${text(args, "what", 60)}" for voice. Call board_paths for the list.`);
  let path = page.template;
  if (path.includes("{project}")) {
    const project = projectOf(projectArg, projects);
    if (!project) throw new Error(noProject(projectArg, projects));
    path = path.replace("{project}", encodeURIComponent(project));
  }
  if (path.includes("{pr}")) {
    const pr = Number(text(args, "pr", 20).replace(/^#/, ""));
    if (!Number.isInteger(pr) || pr <= 0) throw new Error("Name the pull request by its number.");
    path = path.replace("{pr}", String(pr));
  }
  if (path.includes("{issue}")) {
    const issue = text(args, "issue", 80).replace(/^issue\s+/i, "").replace(/^#/, "");
    if (!ISSUE.test(issue)) throw new Error("Name the issue: 42, or ENG-123.");
    path = path.replace("{issue}", encodeURIComponent(issue));
  }
  const words = text(args, "words", 400);
  if (words) {
    if (!WORDS.test(words)) throw new Error("Search with plain words only: letters, numbers, spaces, # and dashes.");
    if (page.q) path += `?q=${encodeURIComponent(words)}`;
  }
  if (NEVER.test(path.split("?")[0]!) || notByVoice("GET", path)) throw new Error("That page is not for voice.");
  return path;
}

/** Keys whose values never reach the voice: addresses, secrets, sessions, folders and the like. */
const DROP = /url|href|token|secret|key|env|session|workdir|attach|screen|path|dir|repo|hue/i;
const TIME = /(^ts$|_at$|At$|^at$|^since$|^now$|^last|time|until)/;
const DEPTH = 3;
const ITEMS = 6;

const human = (key: string) => key.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

function when(ms: number, now: number): string {
  if (Math.abs(now - ms) < 60_000) return "just now";
  return ms <= now ? `${spoken(now - ms)} ago` : `in ${spoken(ms - now)}`;
}

function say(v: unknown, key: string, depth: number, now: number): string {
  if (v == null) return "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return TIME.test(key) && v > 1e12 ? when(v, now) : String(v);
  if (typeof v === "string") return scrub(v.replace(/https?:\/\/\S+/g, ""), 200) || "empty";
  if (Array.isArray(v)) {
    if (!v.length) return "none";
    if (depth >= DEPTH) return `${v.length} ${v.length === 1 ? "item" : "items"}`;
    const shown = v.slice(0, ITEMS).map((x) => say(x, key, depth + 1, now));
    return `${shown.join("; ")}${v.length > ITEMS ? `; and ${v.length - ITEMS} more` : ""}`;
  }
  if (typeof v === "object") {
    if (depth >= DEPTH) return "(more on the board)";
    const parts = Object.entries(v as Record<string, unknown>)
      .filter(([k]) => !DROP.test(k))
      .map(([k, x]) => `${human(k)} ${say(x, k, depth + 1, now)}`);
    return depth === 0 ? parts.join("\n") : `(${parts.join(", ")})`;
  }
  return "";
}

/** A page's JSON for the ear: three levels deep, sensitive keys dropped, six items a list, times as spans, cut at `cap`. */
export function summarize(json: unknown, now: number, cap = 1800): string {
  const out = say(json, "", 0, now).trim();
  return out.length > cap ? `${out.slice(0, cap)}… (more on the board)` : out || "Nothing there.";
}

export const boardPaths: JarvisTool = {
  name: "board_paths",
  description: "Lists the pages of the board board_get can read, each with what it holds. Use it before board_get when no other tool answers the owner's question.",
  parameters: { properties: {} },
  mark: () => "the board's pages",
  async run() {
    return ["Pages board_get reads; those with a project need one:", ...PATHS.map((p) => `${p.name}${p.template.includes("{project}") ? " (project)" : ""}: ${p.about}.`)].join("\n");
  },
};

export const boardGet: JarvisTool = {
  name: "board_get",
  description: "Reads one page of the board by its name from board_paths and summarises it. A fallback when no other tool answers: prefer the tools made for a question.",
  parameters: {
    properties: {
      what: { type: "string", description: "The page's name from board_paths: home, timeline, done, merge, pr, issue_runs, activity…" },
      project: { type: "string", description: "The project, for a project's page: owner/name, or its short name" },
      issue: { type: "string", description: "For issue_runs: the issue id, 42 or ENG-123" },
      pr: { type: "string", description: "For pr: the pull request's number" },
      words: { type: "string", description: "Optional search words for activity, history or project_activity" },
    },
    required: ["what"],
  },
  mark: (args) => `reading the board's ${text(args, "what", 40) || "page"}`,
  async run(args: ToolArgs, ctx: ToolCtx) {
    let path: string;
    try {
      path = pathFor(args, ctx.projects());
    } catch (e) {
      return (e as Error).message;
    }
    return summarize(await ctx.call("GET", path), ctx.now());
  },
};

export const boardTools: JarvisTool[] = [boardHelp, boardPaths, boardGet];
