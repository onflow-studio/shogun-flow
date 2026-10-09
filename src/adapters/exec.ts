import { execFile } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const pexec = promisify(execFile);

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a command and never throws: a failure is a non-zero code with its stderr. */
export async function exec(cmd: string, args: string[], cwd?: string, timeoutMs = 60_000): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await pexec(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number | string; stdout?: string; stderr?: string; message: string };
    return { code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr || err.message };
  }
}

/**
 * What git is set to in a worktree a session could change, wherever git runs there: no program
 * that a folder in it could name (a file system monitor, a submodule's git folder of the session's
 * making, whose config git would read checking it for changes).
 */
export const GIT_SAFE: Record<string, string> = { "core.fsmonitor": "false", "diff.ignoreSubmodules": "all", "fetch.recurseSubmodules": "false" };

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
 * The lines that take a launch script into its worktree: from here on any failure ends the script,
 * and a worktree that is gone ends it before the agent starts, never in the directory it was left in.
 */
export function workdirLines(workdir: string): string[] {
  return ["set -e", `cd ${shq(workdir)} || { echo "shogun-flow: its worktree is missing: "${shq(workdir)} >&2; exit 1; }`];
}

/** The file in a run's directory that holds its secret for the hooks (mode 600); never in the session's environment. */
export const SECRET_FILE = "secret";

/**
 * Writes what a launch needs into the run's directory: the agent's files, the launch script, and
 * the run's secret for its hooks (mode 600), which the session's tools and shell may not read.
 */
export function writeLaunch(runDir: string, launch: { files: Record<string, string>; script: string }, secret?: string): void {
  for (const [name, content] of Object.entries(launch.files)) writeFileSync(join(runDir, name), content);
  if (secret) {
    const file = join(runDir, SECRET_FILE);
    writeFileSync(file, `${secret}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const script = join(runDir, "launch.sh");
  writeFileSync(script, launch.script);
  chmodSync(script, 0o755);
}
