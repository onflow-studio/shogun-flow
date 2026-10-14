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
  if (!a) return null;
  const exact = projects.find((p) => p.toLowerCase() === a);
  if (exact) return exact;
  const byName = projects.filter((p) => p.slice(p.indexOf("/") + 1).toLowerCase() === a);
  return byName.length === 1 ? byName[0]! : null;
}

/** The words a tool answers with when the project is unknown. */
export function noProject(arg: string, projects: string[]): string {
  return `No project "${arg.slice(0, 80)}" on this board. The projects: ${projects.join(", ")}.`;
}
