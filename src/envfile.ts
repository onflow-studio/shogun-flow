// A project's environment file (`agent.envFile`): variables every session of the project starts
// with, such as a cloud credentials profile or another Claude Code config dir. Treated like the
// secret store: private to its owner, outside the repository, and never shown but by its names.
// The values reach a session through `bin/shogun-env.mjs`, read when it starts; the daemon keeps none.
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { readEnvFile } from "../bin/shogun-env.mjs";
import { SESSION_MARKERS as CLAUDE_MARKERS } from "./adapters/claude.ts";
import { SESSION_MARKERS as CODEX_MARKERS } from "./adapters/codex.ts";
import { shq } from "./adapters/exec.ts";
import { ENV_BIN } from "./paths.ts";

/** Names the file may not set besides `SHOGUN_*`: what marks a session as running inside another. */
export const RESERVED = [...CLAUDE_MARKERS, ...CODEX_MARKERS];

/** What the board shows of the file: its path and the names it sets, never a value. */
export interface EnvFileView {
  /** As configured. */
  path: string;
  /** Where it resolves to. */
  file: string;
  names: string[];
  /** Names the file sets that sessions never take from it. */
  ignored: string[];
  error: string | null;
}

/** The configured path, absolute: `~` is the home directory, a relative path is the repository's. */
export function envFilePath(path: string, repo: string, home = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(repo, path);
}

/** Reads the file as a session would; throws, with what to do, when it cannot be used. */
export function checkEnvFile(path: string, repo: string): { file: string; names: string[]; ignored: string[] } {
  const file = envFilePath(path, repo);
  const rel = relative(resolve(repo), file);
  if (!rel.startsWith("..") && !isAbsolute(rel)) throw new Error(`${file} is inside the repository: move it out (to ~/.config, say), then point agent.envFile at it`);
  const { vars, ignored } = readEnvFile(file, RESERVED);
  return { file, names: Object.keys(vars), ignored };
}

/** What a launch needs of the file: where it is, and the command that prints it for the session. Throws when it cannot be used. */
export function envFileLaunch(path: string | null, repo: string, node = shq(process.execPath)): { path: string; command: string } | null {
  if (!path) return null;
  const { file } = checkEnvFile(path, repo);
  return { path: file, command: `${node} ${[ENV_BIN, file, ...RESERVED].map(shq).join(" ")}` };
}

export function envFileView(path: string | null, repo: string): EnvFileView | null {
  if (!path) return null;
  try {
    return { path, ...checkEnvFile(path, repo), error: null };
  } catch (e) {
    return { path, file: envFilePath(path, repo), names: [], ignored: [], error: (e as Error).message };
  }
}
