// A run's folder is its own session's: 700, its launch script 700, every other file in it 600, and
// the run's hook secret in a file of its own, which the hook forwarder reads, never in the launch
// script or the session's environment.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** A launch script from before the secret had its own file: it carries the secret inline. */
const INLINE_SECRET = /SHOGUN_HOOK_SECRET/;

/**
 * Closes the run folders made before they were private (`runs/` and `hr/` under the data folder):
 * folders 700, files 600 (700 for one that runs), and a launch script that still carries its secret
 * deleted, or, for a run still live, rewritten without it. Says what it changed.
 */
export function closeRunDirs(dataDir: string, live: (id: string) => boolean): { closed: number; scripts: number } {
  let closed = 0;
  let scripts = 0;
  const close = (path: string): void => {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return;
    const mode = st.isDirectory() || st.mode & 0o100 ? 0o700 : 0o600;
    if ((st.mode & 0o777) !== mode) {
      chmodSync(path, mode);
      closed++;
    }
    if (st.isDirectory()) for (const name of readdirSync(path)) close(join(path, name));
  };
  for (const kind of ["runs", "hr", "pm"]) {
    const top = join(dataDir, kind);
    if (!existsSync(top)) continue;
    for (const id of readdirSync(top)) {
      const script = join(top, id, "launch.sh");
      try {
        const text = readFileSync(script, "utf8");
        if (INLINE_SECRET.test(text)) {
          if (live(id)) writePrivate(script, text.split("\n").filter((line) => !INLINE_SECRET.test(line)).join("\n"), 0o700);
          else rmSync(script, { force: true });
          scripts++;
        }
      } catch {
        // No launch script, or not a folder.
      }
    }
    close(top);
  }
  return { closed, scripts };
}

/** A run's own temp folder: `<root>/shogun-<run>`, `/tmp` the root without one. */
export function runTmp(id: string, root = "/tmp"): string {
  return join(root, `shogun-${id}`);
}

/**
 * Makes a run's own temp folder, `<root>/shogun-<run>`, 700: the session's `TMPDIR`, and the one
 * temp folder a command outside the sandbox may read a file from. One there already is kept only
 * when it is a folder of this user's, not a link.
 */
export function makeRunTmp(id: string, root?: string): string {
  const dir = runTmp(id, root);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const st = lstatSync(dir);
    if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid())) throw new Error(`${dir} is not the run's own temp folder`);
  }
  chmodSync(dir, 0o700);
  return dir;
}

/** The hook forwarder's spool in a run's folder, and the name the daemon moves it to while reading it. */
export const SPOOL_FILES = ["spool.jsonl", "spool.taken.jsonl"] as const;
