// Jarvis's tools: what the voice may look up or do while the owner talks. The agent calls a tool by
// name, the page hands the call to the daemon (`POST /api/jarvis/tool/:name`), and the daemon runs it
// here. A tool reaches the board through `ctx.call`, the board's own API with the daemon's token, so
// every lookup and every change goes through the same checks and writes the same events as a click.

/** What a tool may use: the board's API, and the projects it serves. */
export interface ToolCtx {
  /** A request to the board's own API, as the board makes it; the parsed JSON answer, or throws with the API's error. */
  call<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T>;
  /** The served projects' slugs (`owner/name`), in the owner's order. */
  projects(): string[];
  now(): number;
}

/** A tool's arguments as the agent sends them: strings, numbers and booleans, unchecked. */
export type ToolArgs = Record<string, unknown>;

export interface JarvisTool {
  name: string;
  /** What the agent reads to decide when to call it: what it does, when to use it. */
  description: string;
  /** JSON schema properties of its arguments, and which are required. */
  parameters: { properties: Record<string, { type: "string" | "number" | "boolean"; description: string; enum?: string[] }>; required?: string[] };
  /** The short mark the transcript shows while it runs (`reading SKL-1185`). */
  mark(args: ToolArgs): string;
  /**
   * A tool that changes the world: the first call only reads the action back (`readback`), and it
   * runs once the agent calls again with the token the readback gave, after the owner said yes.
   */
  acts?: boolean;
  /** What the owner is asked before an acting tool runs: `Merge pull request 41 of widgets?`. Throws when the action cannot be done. */
  readback?(args: ToolArgs, ctx: ToolCtx): Promise<string>;
  /** Runs the tool; the text the agent reads to answer. */
  run(args: ToolArgs, ctx: ToolCtx): Promise<string>;
}

/** An argument as text, trimmed; empty when missing. */
export function text(args: ToolArgs, key: string, max = 2000): string {
  const v = args[key];
  return typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "";
}

/**
 * The project an argument names: `owner/name`, or just `name` when only one project has it, case
 * apart. Null with no match.
 */
export function projectOf(arg: string, projects: string[]): string | null {
  const a = arg.trim().toLowerCase();
  // Nothing named and one project served: that one.
  if (!a) return projects.length === 1 ? projects[0]! : null;
  const exact = projects.find((p) => p.toLowerCase() === a);
  if (exact) return exact;
  // As a voice writes it: "shogun flow", "Shogun-Flow", "widget": spaces, dashes and case apart, a full name or a unique start of one.
  const norm = (s: string) => s.toLowerCase().replace(/[\s_.-]+/g, "");
  const said = norm(a);
  const name = (p: string) => norm(p.slice(p.indexOf("/") + 1));
  const whole = projects.filter((p) => norm(p) === said || name(p) === said);
  if (whole.length === 1) return whole[0]!;
  if (whole.length > 1 || said.length < 3) return null;
  const start = projects.filter((p) => name(p).startsWith(said) || norm(p).startsWith(said));
  return start.length === 1 ? start[0]! : null;
}

/**
 * What a tool's answer may carry to the voice (and so to the voice's vendor): no web addresses, no markdown
 * marks, and no long run of token-like characters, which could be a key. `runTool` passes every answer
 * through it, whatever the tool did itself.
 */
export function safeSpeech(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*>]|(^|\s)#{1,6}\s/g, (m) => (m.trim().startsWith("#") ? " " : ""))
    .replace(/[A-Za-z0-9_\-+/=]{32,}/g, "(hidden)")
    .replace(/[ \t]{2,}/g, " ");
}

/**
 * A permission card's question as Jarvis may say it: only the tool's name, as on the phone. The question
 * carries the command it asks about, which can hold a secret written inline.
 */
export function permissionWords(question: string): string {
  const tool = question.replace(/^allow:\s*/i, "").split(":")[0]!.trim().slice(0, 60);
  return tool ? `a permission for ${tool}` : "a permission";
}

/** The words a tool answers with when the project is unknown. */
export function noProject(arg: string, projects: string[]): string {
  return `No project "${arg.slice(0, 80)}" on this board. The projects: ${projects.join(", ")}.`;
}

/**
 * What no Jarvis tool may reach, whatever it asks: a tool's call carries the daemon's token and a local Host,
 * so it would pass the guards that keep these to the owner's own hands at this machine. Secrets and the
 * environment file's values, remote access, accounts, keys typed into a session, the owner's own
 * session on a run, the sessions' own endpoints and the event stream. Reading which secrets are set
 * (names only) stays possible.
 */
export function notByVoice(method: string, path: string): string | null {
  const p = decodeURIComponent(path.split("?")[0] ?? "");
  const write = method !== "GET";
  if (/^\/api\/secrets\b/.test(p) && write) return "Secrets are set on the Machine page only, never by voice.";
  if (/\/env$/.test(p) && write) return "The environment file is edited on the board only, never by voice.";
  if (/^\/api\/machine\/(remote|accounts)\b/.test(p) && write) return "Remote access and accounts change on the Machine page only.";
  if (/\/runs\/[^/]+\/keys$/.test(p)) return "Keys are never typed into a session by voice: answer its card instead.";
  if (/\/cards\/[^/]+\/by-hand$/.test(p)) return "The owner's own session is started from the inbox on this machine, never by voice.";
  if (/^\/api\/(hooks|hr)\//.test(p) || /^\/api\/events\b/.test(p)) return "That is not for voice.";
  return null;
}
