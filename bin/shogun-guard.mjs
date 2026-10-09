#!/usr/bin/env node
// shogun-guard: vets a shell command before an agent runs it (a PreToolUse hook). Exit 2 refuses
// the command and tells the agent why. It is a guard against known mistakes, not a sandbox.
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RULES = [
  [/\bgh\s+pr\s+merge\b/, "merging a pull request is the owner's decision"],
  [/\bgh\s+(repo\s+(delete|edit|rename|archive)|secret|variable|release\s+(create|delete)|auth\s+token|ssh-key|gpg-key)\b/, "that gh command changes the repository or reads credentials"],
  [/\bgit\s+push\b[^|;&]*\s(--force|-f)(\s|$)/, "force-pushing is refused; use --force-with-lease on your own branch"],
  [/\bsudo\b/, "sudo is refused"],
  [/\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-[a-zA-Z]*\s+)*["']?(\/|~|\$HOME|\.\.)(["'\s/]|$)/, "that rm reaches outside the worktree"],
  [/(~|\$HOME|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.(ssh|aws|gnupg|netrc|npmrc|config\/gh)\b/, "reading credentials is refused"],
  [/\.shogun\/(secrets\.json|daemon\.json|token)\b|\bshogun-(secret|env)\b/, "reading shogun-flow's secrets is refused"],
  [/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z)?sh\b/, "piping a download into a shell is refused"],
  [/\bgit\s+(worktree\s+remove|branch\s+-D|reset\s+--hard\s+origin\/|clean\s+-[a-zA-Z]*x)/, "that git command destroys work outside this run"],
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a command names a file: its path, the same under `~` or `$HOME`, or its name on its own. */
export function names(command, file, home = homedir()) {
  const forms = [file];
  if (home && file.startsWith(`${home}/`)) for (const h of ["~", "$HOME", "${HOME}"]) forms.push(`${h}${file.slice(home.length)}`);
  if (forms.some((f) => command.includes(f))) return true;
  return new RegExp(`(^|[\\s/'"=<>])${esc(basename(file))}($|[\\s'";|&<>)])`).test(command);
}

/**
 * Why a command is refused, or null when it may run. A read-only session may not push at all.
 * `envFile`: the project's environment file, which no command may name.
 */
export function refusal(command, baseBranch = "", readOnly = false, envFile = "") {
  for (const [re, why] of RULES) if (re.test(command)) return why;
  if (envFile && names(command, envFile)) return "reading the project's environment file is refused";
  if (readOnly && /\bgit\s+push\b/.test(command)) return "this session only reads: pushing is refused";
  const base = esc(baseBranch);
  if (base && new RegExp(`\\bgit\\s+push\\b[^|;&]*[\\s:]${base}(\\s|$)`).test(command)) return `pushing to ${baseBranch} is refused; push your branch and open a pull request`;
  return null;
}

/**
 * Why a command is refused for reaching the daemon, or null: its file (`daemon.json`), its token, or
 * its port on this machine. The hook forwarder reaches the port on its own, never through a command.
 */
export function daemonRefusal(command, daemon = {}, home = homedir()) {
  const why = "reaching shogun-flow's daemon is refused";
  if (/\bdaemon\.json\b/.test(command)) return why;
  if (daemon.home && pathIn(command, join(daemon.home, "token"), home)) return why;
  if (daemon.port && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[?::1?\\]?):${daemon.port}(?!\\d)`).test(command)) return why;
  return null;
}

/** Whether text names a path, as it is or under `~`, `$HOME` or `${HOME}`; `*` stands for one name. */
function pathIn(text, path, home) {
  const abs = path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
  const forms = [abs];
  if (home && abs.startsWith(`${home}/`)) for (const h of ["~", "$HOME", "${HOME}"]) forms.push(`${h}${abs.slice(home.length)}`);
  return forms.some((f) => new RegExp(`${esc(f).replace(/\\\*/g, `[^/\\s'"\\\\]*`)}(?=$|[/\\s'";|&<>)\\\\])`).test(text));
}

/**
 * The closed path a command or a file edit names, or null: what Claude Code's file rules close, handed
 * to a Codex session's guard (`--closed`), as `~/.aws/**` (the folder and all in it) or a full path.
 */
export function closedIn(text, closed, home = homedir()) {
  return closed.find((c) => pathIn(text, c.replace(/\/\*\*$/, ""), home)) ?? null;
}

/** One argument of a `shogun-hr` command: a plain word, or single-quoted text on one line, which the shell takes as it is. */
const HR_ARG = String.raw`(?:[A-Za-z0-9@%._/:=,+-]+|'[^'\n]*')`;
const HR_COMMAND = new RegExp(String.raw`^shogun-hr(?:[ \t]+${HR_ARG})*(?:[ \t]+<<[ \t]*'([A-Za-z_]+)'\n([\s\S]*)\n\1)?$`);

/**
 * Why HR's session may not run a command, or null: it runs `shogun-hr` and nothing else, one
 * command at a time, with plain arguments and at most a quoted heredoc, which the shell does not expand.
 */
export function hrRefusal(command) {
  const m = command.trim().match(HR_COMMAND);
  // The heredoc ends at the first line that is its delimiter: a second one would end it early, and run what follows.
  if (m && (!m[1] || !m[2].split("\n").includes(m[1]))) return null;
  return "HR runs shogun-hr and nothing else, one command at a time: read files with your file tools";
}

/** The daemon's port, from the port file sessions are given. */
function port(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")).port;
  } catch {
    return undefined;
  }
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  let why = null;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    // `--closed <json>`: the paths a session may not name (a Codex session's stand-in for Claude
    // Code's file rules); with `--files` the call is a file edit, and only those paths are checked.
    const at = process.argv.indexOf("--closed");
    const closed = at > 0 ? JSON.parse(process.argv[at + 1] ?? "[]") : [];
    const named = (text) => (closedIn(text, closed) ? "that path is closed to agents" : null);
    if (process.argv.includes("--files")) why = named(JSON.stringify(payload?.tool_input ?? ""));
    else {
      // Claude Code hands the command over as a string; Codex may as an argv list.
      const command = payload?.tool_input?.command;
      const text = Array.isArray(command) ? command.join(" ") : String(command ?? "");
      const portFile = process.env.SHOGUN_PORT_FILE;
      const daemon = portFile ? { home: dirname(portFile), port: port(portFile) } : {};
      why = process.env.SHOGUN_HR === "1" ? hrRefusal(text) : (refusal(text, process.env.SHOGUN_BASE_BRANCH, process.env.SHOGUN_READ_ONLY === "1", process.env.SHOGUN_ENV_FILE) ?? daemonRefusal(text, daemon) ?? named(text));
    }
  } catch {
    // An unreadable payload is not a reason to stop the agent, unless it is HR's: it may run nothing it was not let.
    if (process.env.SHOGUN_HR === "1") why = "the command could not be read";
  }
  if (why) {
    console.error(`shogun-flow refused this command: ${why}.`);
    process.exit(2);
  }
  process.exit(0);
}
