// Claude Code as the agent: it starts with the role's prompt, and reports through its hooks.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findPr } from "../core/outcome.ts";
import type { Agent, AgentSignal, AskQuestion, LaunchRequest, SessionUsage } from "../core/types.ts";
import { envFileLines, shq, workdirLines } from "./exec.ts";

/** What a resumed conversation is told, so it goes on instead of waiting for input. */
const RESUMED = "Your session ended unexpectedly and was started again. Check git status, git log and the open pull request, then carry on where you left off.";

/** The tools that change files, taken from a session that only reads. */
const FILE_TOOLS = ["Edit", "Write", "NotebookEdit"];

/**
 * What a Claude Code session sets for the processes it runs. When shogun-flow is started from
 * inside one, its agents would inherit them: no transcripts (so no resume), and a channel back to
 * that session. Settings such as CLAUDE_CONFIG_DIR or CLAUDE_CODE_USE_BEDROCK are kept.
 */
export const SESSION_MARKERS = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
];

/**
 * What no session's file tools reach, to read or to change, whatever the permission mode:
 * credentials, the daemon's home, shell profiles and login agents.
 */
export const CLOSED = ["~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gh/**", "~/.codex/**", "~/.shogun/**", "~/.zshrc", "~/.zprofile", "~/.bashrc", "~/.profile", "~/.bash_profile", "~/Library/LaunchAgents/**", "~/.config/systemd/**"];
/**
 * Claude Code's own folder: closed to changing, and its credentials and settings closed to reading.
 * The rest of it stays readable: Claude Code keeps a long tool output under `projects/` and has the
 * session read it back.
 */
export const CLOSED_READ = ["~/.claude/.credentials.json", "~/.claude/*.json", "~/.claude.json"];
export const CLOSED_WRITE = ["~/.claude/**", "~/.claude.json"];

/**
 * What a session may neither read nor change, as `~/...` or absolute paths (`/**`: a folder and all in
 * it). The secret store and the daemon's token sit next to the port file, in the daemon's home wherever
 * SHOGUN_HOME puts it; the project's environment file; every run's folder (`closedDirs`), where each
 * keeps its hook secret; and the run's own files (`own`), which say what the session may do. Claude Code gets them as file rules, a Codex session's guard as `--closed`.
 */
export function closedPaths(req: LaunchRequest, own: string[]): { read: string[]; write: string[] } {
  const home = req.env.SHOGUN_PORT_FILE ? dirname(req.env.SHOGUN_PORT_FILE) : null;
  const unreadable = [...(home ? ["secrets.json", "daemon.json", "token"].map((f) => join(home, f)) : []), ...(req.envFile ? [req.envFile.path] : []), ...(req.unreadable ?? [])];
  const daemonHome = [...(home ? [`${home}/**`] : []), ...(req.closedDirs ?? []).map((d) => `${d}/**`)];
  return {
    read: [...CLOSED, ...CLOSED_READ, ...daemonHome, ...unreadable],
    write: [...CLOSED, ...CLOSED_WRITE, ...daemonHome, ...own.map((f) => `${req.runDir}/${f}`)],
  };
}

const EVENTS = ["SessionStart", "UserPromptSubmit", "Notification", "Stop", "SessionEnd"];

/** One line saying what a tool call is about to do. */
export function toolSummary(tool: string, input: Record<string, unknown>): string {
  const first = (...keys: string[]) => keys.map((k) => input[k]).find((v) => typeof v === "string") as string | undefined;
  const detail = tool === "Bash" ? first("command") : first("file_path", "path", "url", "pattern", "description");
  return detail ? `${tool}: ${detail.replace(/\s+/g, " ").slice(0, 300)}` : tool;
}

/** The last thing the assistant said, read from the session's transcript when the hook does not carry it. */
export function lastAssistantText(path: unknown): string {
  if (typeof path !== "string" || !existsSync(path)) return "";
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i--) {
    try {
      const e = JSON.parse(lines[i]!) as { type?: string; message?: { content?: unknown } };
      if (e.type !== "assistant") continue;
      const c = e.message?.content;
      const text = Array.isArray(c) ? c.filter((x: { type?: string }) => x.type === "text").map((x: { text?: string }) => x.text ?? "").join("\n") : typeof c === "string" ? c : "";
      if (text.trim()) return text;
    } catch {
      /* a partial line */
    }
  }
  return "";
}

/**
 * The tokens a transcript records, summed. Claude Code writes one line per block of an assistant
 * message, each with the message's usage, so a message is counted once by its id, with the usage
 * of its last line. A line cut short is skipped; a missing transcript gives null.
 */
export function transcriptUsage(path: unknown): SessionUsage | null {
  if (typeof path !== "string" || !existsSync(path)) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  type Raw = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  const messages = new Map<string, Raw>();
  let model: string | null = null;
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    try {
      const e = JSON.parse(line) as { type?: string; requestId?: string; message?: { id?: string; model?: string; usage?: Raw } };
      const m = e.message;
      if (e.type !== "assistant" || !m?.usage || m.model === "<synthetic>") continue;
      messages.set(m.id ?? e.requestId ?? `line ${messages.size}`, m.usage);
      if (m.model) model = m.model;
    } catch {
      /* a partial line */
    }
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const usage: SessionUsage = { source: path, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const u of messages.values()) {
    usage.input += n(u.input_tokens);
    usage.output += n(u.output_tokens);
    usage.cacheRead += n(u.cache_read_input_tokens);
    usage.cacheWrite += n(u.cache_creation_input_tokens);
  }
  return usage;
}

export class ClaudeAgent implements Agent {
  readonly kind = "claude";
  readonly bin = "claude";
  readonly setup = { install: "install Claude Code: https://claude.com/claude-code", status: ["auth", "status"], login: "run: claude, then /login" };
  readonly ask = "ask one question at a time with your question tool, with two or three short options, your recommendation first and marked `(Recommended)`.";

  launch(req: LaunchRequest): { files: Record<string, string>; script: string } {
    const hook = (event: string, matcher?: string) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: req.hookCommand(event), timeout: 5 }] });
    // An absolute path is written `//path` in Claude Code's rules.
    const rule = (p: string) => (p.startsWith("/") ? `/${p}` : p);
    const closed = closedPaths(req, ["settings.json", "launch.sh"]);
    const read = closed.read.map(rule);
    const write = closed.write.map(rule);
    const deny = [...(req.readOnly ? FILE_TOOLS : []), ...new Set([...read.map((f) => `Read(${f})`), ...write.flatMap((f) => [`Edit(${f})`, `Write(${f})`])])];
    const settings = {
      permissions: { deny },
      hooks: {
        ...Object.fromEntries(EVENTS.map((e) => [e, [hook(e)]])),
        // With prompts on, every tool is noted so a permission card can say what is being asked.
        PreToolUse: [hook("PreToolUse", req.permissions === "ask" ? undefined : "AskUserQuestion"), { matcher: "Bash", hooks: [{ type: "command", command: req.guardCommand, timeout: 5 }] }],
        PostToolUse: [hook("PostToolUse", "Bash|TodoWrite|AskUserQuestion")],
      },
    };
    const flags = [
      `--permission-mode ${req.permissions === "auto" ? "bypassPermissions" : "acceptEdits"}`,
      ...(req.model ? [`--model ${shq(req.model)}`] : []),
      `--name ${shq(req.name)}`,
      `--settings ${shq(`${req.runDir}/settings.json`)}`,
      // `=`: the flag takes a list, and with a space it would swallow the prompt that follows.
      ...(req.readOnly ? [`--disallowedTools=${shq(FILE_TOOLS.join(","))}`] : []),
    ];
    const script = [
      "#!/bin/bash",
      `# shogun-flow run ${req.runId}`,
      ...envFileLines(req),
      `export ${Object.entries(req.env)
        .map(([k, v]) => `${k}=${shq(v)}`)
        .join(" ")}`,
      `unset ${SESSION_MARKERS.join(" ")}`,
      ...workdirLines(req.workdir),
      req.resume?.sessionId ? `exec claude ${flags.join(" ")} --resume ${shq(req.resume.sessionId)} ${shq(RESUMED)}` : `exec claude ${flags.join(" ")} "$(cat ${shq(req.promptFile)})"`,
      "",
    ].join("\n");
    return { files: { "settings.json": JSON.stringify(settings, null, 2) }, script };
  }

  signals(event: string, p: Record<string, unknown>): AgentSignal[] {
    const input = (p.tool_input ?? {}) as Record<string, unknown>;
    switch (event) {
      case "SessionStart":
        return [{ kind: "started", sessionId: typeof p.session_id === "string" ? p.session_id : null }];
      case "UserPromptSubmit":
        return [{ kind: "prompt", text: String(p.prompt ?? "") }];
      case "PreToolUse":
        if (p.tool_name === "AskUserQuestion") return [{ kind: "ask", questions: (input.questions ?? []) as AskQuestion[] }];
        return [{ kind: "tool", summary: toolSummary(String(p.tool_name ?? "tool"), input) }];
      case "PostToolUse": {
        if (p.tool_name === "AskUserQuestion") return [{ kind: "ask-answered" }];
        if (p.tool_name === "TodoWrite") {
          const todos = (input.todos ?? []) as Array<{ content: string; status: string }>;
          const active = todos.find((t) => t.status === "in_progress");
          return [{ kind: "progress", stage: `${todos.filter((t) => t.status === "completed").length}/${todos.length}${active ? ` · ${active.content}` : ""}` }];
        }
        if (p.tool_name === "Bash" && /gh pr (create|view)|git push/.test(String(input.command ?? ""))) {
          const pr = findPr(JSON.stringify(p.tool_response ?? ""));
          return pr ? [{ kind: "pr", number: pr }] : [];
        }
        return [];
      }
      case "Notification":
        return /permission/i.test(String(p.message ?? "")) ? [{ kind: "permission", message: String(p.message) }] : [];
      case "Stop":
        return [{ kind: "turn-end", message: (typeof p.last_assistant_message === "string" && p.last_assistant_message) || lastAssistantText(p.transcript_path) }];
      case "SessionEnd":
        return [{ kind: "ended", reason: String(p.reason ?? "") }];
      default:
        return [];
    }
  }

  /** Read at the end of each turn and of the session, the two hooks after which the transcript has grown. */
  usage(p: Record<string, unknown>): SessionUsage | null {
    return p.hook_event_name === "Stop" || p.hook_event_name === "SessionEnd" ? transcriptUsage(p.transcript_path) : null;
  }

  lastMessage(transcriptPath: string): string {
    return lastAssistantText(transcriptPath);
  }

  selectKeys(index: number): string[] {
    return [...Array<string>(index).fill("Down"), "Enter"];
  }

  /**
   * Claude Code shows a spinner line while it works, a word and a duration in brackets that may
   * say what runs: `✳ Sautéing… (4m 41s · ↓ 4.5k tokens)`, `✢ Hatching… (running Stop hook · 6m 41s)`.
   */
  busy(screen: string): boolean {
    return /esc to interrupt/i.test(screen) || /^\s*\S\s+\S+…\s*\([^)\n]*\b\d+[smh]\b/m.test(screen);
  }

  /**
   * Claude Code's footer counts what runs in the background after a turn: `1 shell, 1 monitor still running`.
   * Only the footer is read, below the input box's `❯`, so the agent's own words never count.
   */
  background(screen: string): string | null {
    const lines = screen.split("\n");
    const input = lines.findLastIndex((l) => /^\s*[│|]?\s*❯/.test(l));
    const footer = (input >= 0 ? lines.slice(input + 1) : lines.filter((l) => l.trim()).slice(-2)).join("\n");
    const m = footer.match(/(?:^|·)\s*(\d+ [a-z][a-z ]*?(?:, \d+ [a-z][a-z ]*?)*) still running\s*$/im);
    return m ? m[1]! : null;
  }

  cancelKeys(): string[] {
    return ["Escape"];
  }

  /** Claude Code ends a turn it could not finish on a line such as `API Error: Can't reach the API server`. */
  apiError(text: string): string | null {
    const m = [...text.matchAll(/^\W*(API Error\b.*)$/gm)].at(-1);
    return m ? m[1]!.trim().slice(0, 200) : null;
  }

  /** Any answer from the API's host counts. Through Bedrock or Vertex there is no one host to ask, so it is taken as back. */
  async reachable(): Promise<boolean> {
    if (process.env.CLAUDE_CODE_USE_BEDROCK || process.env.CLAUDE_CODE_USE_VERTEX) return true;
    try {
      await fetch(process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com", { method: "HEAD", signal: AbortSignal.timeout(5_000) });
      return true;
    } catch {
      return false;
    }
  }
}
