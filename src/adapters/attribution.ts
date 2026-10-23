import { type Attribution, ATTRIBUTION_FILE, readAttribution } from "../core/attribution.ts";
import { exec, GIT_SAFE } from "./exec.ts";

/**
 * The attribution keys of the base branch's committed `.claude/settings.json` at the base's head
 * (origin's, else the local branch), never the worktree's copy, which a branch could change.
 */
export async function baseAttribution(repo: string, baseBranch: string): Promise<Attribution> {
  const config = Object.entries(GIT_SAFE).flatMap(([k, v]) => ["-c", `${k}=${v}`]);
  for (const ref of [`refs/remotes/origin/${baseBranch}`, `refs/heads/${baseBranch}`]) {
    const r = await exec("git", [...config, "show", `${ref}:${ATTRIBUTION_FILE}`], repo, 15_000);
    if (r.code === 0) return readAttribution(r.stdout);
  }
  return {};
}
