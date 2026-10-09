// A run's folder is its own session's: 700, its launch script 700, every other file in it 600, and
// the run's hook secret in a file of its own, which the hook forwarder reads, never in the launch
// script or the session's environment.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The file in a run's folder that holds its hook secret. */
export const SECRET_FILE = "secret";

/** Makes a run's folder, or closes one made before, to everyone but its owner. */
export function makeRunDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/** Writes a file only its owner reads: 600, or 700 for one that runs. */
export function writePrivate(file: string, content: string, mode: 0o600 | 0o700 = 0o600): void {
  writeFileSync(file, content, { mode });
  chmodSync(file, mode);
}

/** Writes an agent's launch into the run's folder, with the run's secret; returns the launch script. */
export function writeLaunch(runDir: string, launch: { files: Record<string, string>; script: string }, secret?: string): string {
  makeRunDir(runDir);
  for (const [name, content] of Object.entries(launch.files)) writePrivate(join(runDir, name), content);
  if (secret) writePrivate(join(runDir, SECRET_FILE), `${secret}\n`);
  const script = join(runDir, "launch.sh");
  writePrivate(script, launch.script, 0o700);
  return script;
}
