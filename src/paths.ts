import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The package's root: this file sits one level below it, in `src/` and in `dist/` alike. */
export const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const BUILT_IN_ROLES = join(PKG_ROOT, "roles");
/** The example roles the owner copies into a repository and adapts (`shogun-flow roles add`). */
export const EXAMPLE_ROLES = join(PKG_ROOT, "examples", "roles");
export const WEB_DIR = join(PKG_ROOT, "dist", "web");
export const HOOK_BIN = join(PKG_ROOT, "bin", "shogun-hook.mjs");
/** Claude Code's status line: reports the account's windows after each turn and prints one line. */
export const STATUS_BIN = join(PKG_ROOT, "bin", "shogun-status.mjs");
export const GUARD_BIN = join(PKG_ROOT, "bin", "shogun-guard.mjs");
export const SECRET_BIN = join(PKG_ROOT, "bin", "shogun-secret.mjs");
export const ENV_BIN = join(PKG_ROOT, "bin", "shogun-env.mjs");
/** Prints the secrets the owner granted a run, from the project's own entries in the store (`src/grants.ts`). */
export const GRANT_BIN = join(PKG_ROOT, "bin", "shogun-grant.mjs");
export const HR_BIN = join(PKG_ROOT, "bin", "shogun-hr.mjs");
/** A run session's command to the tracker (`shogun-issue`): list, view, file and comment, through the daemon. */
export const ISSUE_BIN = join(PKG_ROOT, "bin", "shogun-issue.mjs");
/** HR's prompt: it is not a role, so it is kept apart from them. */
export const HR_PROMPT = join(PKG_ROOT, "prompts", "hr.md");
/** The product manager's prompt for its chat on the Plan page; its scheduled role is `roles/product-manager.md`. */
export const PM_PROMPT = join(PKG_ROOT, "prompts", "pm.md");

/** What shogun-flow keeps inside a repository. */
export function repoPaths(repo: string) {
  const data = join(repo, ".shogun");
  return {
    config: join(repo, "shogun.config.json"),
    data,
    db: join(data, "shogun.db"),
    daemon: join(data, "daemon.json"),
    roles: join(data, "roles"),
    worktrees: join(data, "worktrees"),
    gitignore: join(data, ".gitignore"),
  };
}

/** The version in the package's own package.json. */
export const packageVersion = (): string => (JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")) as { version: string }).version;
