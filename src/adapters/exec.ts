import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { PassCancelled, passWait } from "../core/pass.ts";

const pexec = promisify(execFile);

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** A command in a few words, for what a loop's pass says it waits for: the program, its first plain arguments (no flag, no `key=value`), its folder. */
export function commandWords(cmd: string, args: string[], cwd?: string): string {
  const plain = args.filter((a) => !a.startsWith("-") && !a.includes("=")).slice(0, 3);
  return `${[cmd, ...plain].join(" ").slice(0, 60)}${cwd ? ` in ${basename(cwd)}` : ""}`;
}

/**
 * Runs a command and never throws: a failure is a non-zero code with its stderr. But in a loop's
 * pass the watchdog gave up on (`src/core/pass.ts`): the command is killed, or not started, and
 * `PassCancelled` ends the pass there, so a killed command is never read as one that failed.
 */
export async function exec(cmd: string, args: string[], cwd?: string, timeoutMs = 60_000): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await passWait(commandWords(cmd, args, cwd), (signal) => pexec(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, signal }));
    return { code: 0, stdout, stderr };
  } catch (e) {
    if (e instanceof PassCancelled) throw e;
    const err = e as { code?: number | string; stdout?: string; stderr?: string; message: string };
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr || err.message };
  }
}

/**
 * What git is set to in a worktree a session could change, wherever git runs there: no program
 * that a folder in it could name (a file system monitor, a submodule's git folder of the session's
 * making, whose config git would read checking it for changes, an `ext::` remote that runs a command).
 */
export const GIT_SAFE: Record<string, string> = { "core.fsmonitor": "false", "diff.ignoreSubmodules": "all", "fetch.recurseSubmodules": "false", "protocol.ext.allow": "never" };

/** Whether `program` is an executable file in one of PATH's folders. */
export function onPath(program: string, path = process.env.PATH ?? ""): boolean {
  return path
    .split(delimiter)
    .filter((d) => isAbsolute(d))
    .some((d) => {
      try {
        accessSync(join(d, program), constants.X_OK);
        return statSync(join(d, program)).isFile();
      } catch {
        return false;
      }
    });
}

/** Single-quotes a string for a shell script. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * The lines a launch script starts with for the project's environment file: its variables are
 * exported before the run's own, and the script stops when the file cannot be read.
 */
export function envFileLines(req: { envFile?: { command: string } }): string[] {
  if (!req.envFile) return [];
  return [`__shogun_env="$(${req.envFile.command})" || exit 1`, 'eval "$__shogun_env"', "unset __shogun_env"];
}

/**
 * The lines that export the secrets the owner granted the run, read at launch after the environment
 * file's (so a granted value wins): the script holds the command, never a value, and stops when the
 * store cannot be read.
 */
export function grantLines(req: { grants?: { command: string } }): string[] {
  if (!req.grants) return [];
  return [`__shogun_grant="$(${req.grants.command})" || exit 1`, 'eval "$__shogun_grant"', "unset __shogun_grant"];
}

/**
 * The lines that take a launch script into its worktree: from here on any failure ends the script,
 * and a worktree that is gone ends it before the agent starts, never in the directory it was left in.
 */
export function workdirLines(workdir: string): string[] {
  return ["set -e", `cd ${shq(workdir)} || { echo "shogun-flow: its worktree is missing: "${shq(workdir)} >&2; exit 1; }`];
}
