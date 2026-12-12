// The files a run's worktree changed so far, read with git in the worktree and nothing else (no code
// host): what its branch committed since it left the base, what is changed and not committed, and
// the new files git does not ignore. For the dispatcher's areas (`src/core/areas.ts`).
import { exec, GIT_SAFE } from "./exec.ts";

/** A slow or broken worktree holds nothing up: the read gives up, and the run counts by its issue's areas alone. */
const TIMEOUT_MS = 10_000;
/** A worktree that changed more files than this is in every area: read no further. */
export const TOUCHED_MAX = 2000;

type Run = (args: string[], cwd: string) => Promise<{ ok: boolean; stdout: string }>;

const git: Run = async (args, cwd) => {
  const r = await exec("git", [...Object.entries(GIT_SAFE).flatMap(([k, v]) => ["-c", `${k}=${v}`]), ...args], cwd, TIMEOUT_MS);
  return { ok: r.code === 0, stdout: r.stdout };
};

/** The changed files, relative to the repository's root; null when the worktree could not be read at all. */
export async function touchedFiles(workdir: string, baseBranch: string, run: Run = git): Promise<string[] | null> {
  const reads = await Promise.all([
    run(["diff", "--name-only", `origin/${baseBranch}...HEAD`], workdir),
    run(["diff", "--name-only", "HEAD"], workdir),
    run(["ls-files", "--others", "--exclude-standard"], workdir),
  ]).catch(() => null);
  if (!reads || reads.every((r) => !r.ok)) return null;
  const files = new Set<string>();
  for (const r of reads) if (r.ok) for (const line of r.stdout.split("\n")) if (line.trim() && files.size < TOUCHED_MAX) files.add(line.trim());
  return [...files];
}
