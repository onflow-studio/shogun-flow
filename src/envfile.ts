// A project's environment file (`agent.envFile`): variables every session of the project starts
// with, such as a cloud credentials profile or another Claude Code config dir. Treated like the
// secret store: private to its owner, outside the repository, and never shown but by its names.
// The values reach a session through `bin/shogun-env.mjs`, read when it starts; the daemon keeps none.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { modeRefusal, readEnvFile } from "../bin/shogun-env.mjs";
import { SESSION_MARKERS as CLAUDE_MARKERS, TMUX_MARKERS } from "./adapters/claude.ts";
import { SESSION_MARKERS as CODEX_MARKERS } from "./adapters/codex.ts";
import { shq } from "./adapters/exec.ts";
import { ENV_BIN } from "./paths.ts";

/** Names the file may not set besides `SHOGUN_*`: what marks a session as running inside another, or inside tmux. */
export const RESERVED = [...CLAUDE_MARKERS, ...CODEX_MARKERS, ...TMUX_MARKERS];

/** What the board shows of the file: its path and the names it sets, never a value. */
export interface EnvFileView {
  /** As configured. */
  path: string;
  /** Where it resolves to. */
  file: string;
  names: string[];
  /** Names the file sets that sessions never take from it. */
  ignored: string[];
  /** Names the file sets that would give gh or git a login inside the sandbox (`LOGINS`): never passed to a session either. */
  logins: string[];
  error: string | null;
}

/** The configured path, absolute: `~` is the home directory, a relative path is the repository's. */
export function envFilePath(path: string, repo: string, home = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(repo, path);
}

/** Reads the file as a session would; throws, with what to do, when it cannot be used. */
export function checkEnvFile(path: string, repo: string): { file: string; names: string[]; ignored: string[]; logins: string[] } {
  const file = envFilePath(path, repo);
  checkOutside(file, repo);
  const { vars, ignored, logins } = readEnvFile(file, RESERVED);
  return { file, names: Object.keys(vars), ignored, logins };
}

/** The warning for login variables in the file, or null: setup's checks, doctor, Settings and the run's events say it. */
export function loginWarning(logins: string[]): string | null {
  if (!logins.length) return null;
  return `${logins.join(", ")} in the environment file would give agents your GitHub login inside the sandbox; ${logins.length === 1 ? "it's" : "they're"} not passed to sessions`;
}

/** Refuses a file inside the repository, where a commit could take it along. */
function checkOutside(file: string, repo: string): void {
  const rel = relative(resolve(repo), file);
  if (!rel.startsWith("..") && !isAbsolute(rel)) throw new Error(`${file} is inside the repository: move it out (to ~/.config, say), then point agent.envFile at it`);
}

/**
 * What a launch needs of the file: where it is, the command that prints it for the session, and the
 * login variables that command drops (`LOGINS`). Throws when it cannot be used.
 */
export function envFileLaunch(path: string | null, repo: string, node = shq(process.execPath)): { path: string; command: string; logins: string[] } | null {
  if (!path) return null;
  const { file, logins } = checkEnvFile(path, repo);
  return { path: file, command: `${node} ${[ENV_BIN, file, ...RESERVED].map(shq).join(" ")}`, logins };
}

export function envFileView(path: string | null, repo: string): EnvFileView | null {
  if (!path) return null;
  try {
    return { path, ...checkEnvFile(path, repo), error: null };
  } catch (e) {
    return { path, file: envFilePath(path, repo), names: [], ignored: [], logins: [], error: (e as Error).message };
  }
}

// ---- editing from the board: values go into the file, never out ----

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A value written as it is; anything else is double-quoted. */
const BARE = /^[A-Za-z0-9_./:@%+,~-]*$/;
const LINE = /^(?:export\s+)?([^=\s]+)\s*=/;
export const ENV_VALUE_MAX = 4096;

/** Why a name cannot be set or removed from the board, or null. Never holds a value. */
export function envNameProblem(key: string): string | null {
  if (!NAME.test(key)) return `${JSON.stringify(key.slice(0, 40))} is not a variable name`;
  if (key.startsWith("SHOGUN_")) return `${key} is shogun-flow's own: sessions never take it from the file`;
  if (RESERVED.includes(key)) return `${key} marks a session as running inside another: sessions never take it from the file`;
  return null;
}

/** Why a value cannot be written, or null. Names the problem, never the value. */
export function envValueProblem(value: string): string | null {
  if (/[\n\r]/.test(value)) return "a value is one line: it has a line break";
  if (value.includes("\0")) return "a value cannot hold a NUL character";
  if (value.length > ENV_VALUE_MAX) return `a value is ${ENV_VALUE_MAX} characters at most`;
  return null;
}

/** A value as `parseEnv` reads it back: bare when it is plain, else double-quoted with `\\` and `"` escaped. */
export function quoteEnvValue(value: string): string {
  if (BARE.test(value)) return value;
  return `"${value.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`;
}

/** The file's text with `set` replacing its lines (or appended), `remove`'s lines dropped, and every other line, comment and blank kept in order. */
export function editEnvText(text: string, set: Record<string, string>, remove: string[]): string {
  const lines = text ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const written = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const key = LINE.exec(line.trim())?.[1];
    if (key && remove.includes(key)) continue;
    if (key && Object.hasOwn(set, key)) {
      out.push(`${key}=${quoteEnvValue(set[key]!)}`);
      written.add(key);
    } else out.push(line);
  }
  for (const [key, value] of Object.entries(set)) if (!written.has(key)) out.push(`${key}=${quoteEnvValue(value)}`);
  return out.length ? `${out.join("\n")}\n` : "";
}

/**
 * Changes the file by key, making it (and its directory, mode 700) when it is missing. Throws when
 * it is inside the repository or others can read it. Written with mode 600, then renamed into place.
 */
export function editEnvFile(file: string, repo: string, set: Record<string, string>, remove: string[]): void {
  checkOutside(file, repo);
  let text = "";
  if (existsSync(file)) {
    const refusal = modeRefusal(file);
    if (refusal) throw new Error(refusal);
    text = readFileSync(file, "utf8");
  } else if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, editEnvText(text, set, remove), { mode: 0o600 });
  // The umask can take bits away from the mode, never add them, but a reused tmp keeps its own.
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

/** Where the board makes a project's file when it has none: `env/<owner>__<name>.env` in the daemon's home. */
export function defaultEnvFile(shogunHome: string, project: string): string {
  return join(shogunHome, "env", `${project.replace(/\//g, "__").replace(/[^A-Za-z0-9._-]/g, "_")}.env`);
}

/** A path as the config holds it: with `~/` when it is under the home directory, else absolute. */
export function tildePath(file: string, home = homedir()): string {
  const rel = relative(resolve(home), resolve(file));
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? `~/${rel}` : resolve(file);
}
