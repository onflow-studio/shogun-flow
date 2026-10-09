// What the board changed in a repository that is not committed yet: the settings in
// `shogun.config.json` that differ from the committed file, and the role files in `.shogun/roles/`
// (HR writes them) that git does not have. Committing them shares them with the team.
import { basename } from "node:path";
import { exec } from "./adapters/exec.ts";
import { ConfigSchema, type Config } from "./config.ts";

export interface Uncommitted {
  /** The settings, by their dotted path, whose value differs from the committed file's. */
  keys: string[];
  /** The role files, by name, that are new or changed since the last commit. */
  roles: string[];
}

/** Every leaf of a config, by its dotted path. */
export function leaves(value: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) for (const [p, s] of leaves(v, prefix ? `${prefix}.${k}` : k)) out.set(p, s);
  } else out.set(prefix, JSON.stringify(value ?? null));
  return out;
}

/** The settings that differ between the committed file (null: none committed) and the config now. A committed file that does not parse counts as the defaults. */
export function configDrift(committed: string | null, now: Config): string[] {
  let raw: unknown = {};
  try {
    raw = committed === null ? {} : JSON.parse(committed);
  } catch {}
  const parsed = ConfigSchema.safeParse(raw);
  const before = leaves(parsed.success ? parsed.data : ConfigSchema.parse({}));
  const after = leaves(now);
  return [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).sort();
}

/** What is not committed in the repository, or null when it is not a git repository. */
export async function uncommitted(repo: string, now: Config): Promise<Uncommitted | null> {
  const inside = await exec("git", ["rev-parse", "--is-inside-work-tree"], repo, 10_000);
  if (inside.code !== 0) return null;
  const shown = await exec("git", ["show", "HEAD:./shogun.config.json"], repo, 10_000);
  const status = await exec("git", ["status", "--porcelain", "--untracked-files=all", "--", ".shogun/roles"], repo, 10_000);
  const roles = status.code === 0 ? status.stdout.split("\n").filter(Boolean).map((l) => basename(l.slice(3).replace(/^.* -> /, "").replace(/^"|"$/g, ""))) : [];
  return { keys: configDrift(shown.code === 0 ? shown.stdout : null, now), roles: [...new Set(roles)].sort() };
}

/** Whether a branch exists in the repository, locally or on origin. */
export async function branchExists(repo: string, branch: string): Promise<boolean> {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) if ((await exec("git", ["rev-parse", "--verify", "--quiet", ref], repo, 10_000)).code === 0) return true;
  return false;
}
