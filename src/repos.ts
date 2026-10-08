// Adding a repository from the board: who `gh` is logged in as and the repositories it can see,
// the clones already on this machine (found by reading `.git/config`, never through a shell), and
// where a repository may be added from (inside the user's home directory only).
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExecResult } from "./adapters/exec.ts";

/** `gh` with its arguments, run in `cwd`; never through a shell. */
export type GhRun = (args: string[], cwd?: string, timeoutMs?: number) => Promise<ExecResult>;

export interface GithubOwner {
  login: string;
  kind: "user" | "org";
}

export interface RepoChoice {
  slug: string;
  description: string | null;
  private: boolean;
  archived: boolean;
  hasIssues: boolean;
  pushedAt: string | null;
  local: string | null;
  served: boolean;
}

/** A GitHub login, and `owner/name`; neither may start with a dash, so gh never reads one as a flag. */
export const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[A-Za-z0-9._-]+$/;

/** The folders under the home directory where clones usually live. */
export const CLONE_ROOTS = ["code", "src", "projects", "dev", "Developer", "repos", "github", "git", "work", "Documents/GitHub", "Sites"];
const SCAN_DEPTH = 3;
const SCAN_MAX_DIRS = 2000;

/** `owner/name` from a GitHub remote URL (ssh, scp-like or https, with or without `.git`); null for any other host. */
export function githubSlug(url: string): string | null {
  const m = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/|git:\/\/github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The origin URL in a git config file's text. */
export function originUrl(gitConfig: string): string | null {
  let inOrigin = false;
  for (const raw of gitConfig.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) inOrigin = /^\[remote\s+"origin"\]$/.test(line);
    else if (inOrigin) {
      const m = /^url\s*=\s*(.+)$/.exec(line);
      if (m) return m[1]!.trim();
    }
  }
  return null;
}

/** What a folder is: a clone (its `.git` is a folder), a worktree (its `.git` is a file), or neither. */
export function gitKind(dir: string): "clone" | "worktree" | null {
  try {
    const s = statSync(join(dir, ".git"));
    return s.isDirectory() ? "clone" : s.isFile() ? "worktree" : null;
  } catch {
    return null;
  }
}

/** A clone's GitHub slug, read from its `.git/config`; null when its origin is not on GitHub or cannot be read. */
export function cloneSlug(dir: string): string | null {
  try {
    const url = originUrl(readFileSync(join(dir, ".git", "config"), "utf8"));
    return url ? githubSlug(url) : null;
  } catch {
    return null;
  }
}

/** The folders to look for clones in: the usual ones under the home directory and the parents of the repositories on the list, inside the home directory only. */
export function scanRoots(home: string, listed: string[] = []): string[] {
  const roots = [...CLONE_ROOTS.map((r) => join(home, r)), ...listed.map((p) => dirname(resolve(p)))];
  return [...new Set(roots)].filter((r) => insideHome(r, home));
}

/**
 * The clones under `roots`, by lowercased slug (the first found wins), up to `depth` levels below
 * each root. Skips `node_modules`, dot-folders, symlinks, worktrees and anything inside a clone, and
 * stops after `maxDirs` folders.
 */
export function scanClones(roots: string[], depth = SCAN_DEPTH, maxDirs = SCAN_MAX_DIRS): Map<string, string> {
  const found = new Map<string, string>();
  const seen = new Set<string>();
  let visited = 0;
  const walk = (dir: string, level: number) => {
    if (visited >= maxDirs || seen.has(dir)) return;
    seen.add(dir);
    visited++;
    const kind = gitKind(dir);
    if (kind === "clone") {
      const slug = cloneSlug(dir);
      if (slug && !found.has(slug.toLowerCase())) found.set(slug.toLowerCase(), dir);
      return;
    }
    if (kind === "worktree" || level >= depth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
      walk(join(dir, e.name), level + 1);
    }
  };
  for (const root of roots) if (existsSync(root)) walk(root, 0);
  return found;
}

/**
 * The folder a new clone goes into by default: the most common parent of the owner's clones found,
 * else of every clone found, else `<home>/code`.
 */
export function cloneDir(clones: Map<string, string>, home: string, owner?: string): string {
  const own = owner ? [...clones].filter(([slug]) => slug.startsWith(`${owner.toLowerCase()}/`)) : [];
  const paths = own.length ? own.map(([, path]) => path) : [...clones.values()];
  const counts = new Map<string, number>();
  for (const path of paths) counts.set(dirname(path), (counts.get(dirname(path)) ?? 0) + 1);
  let best: string | null = null;
  for (const [dir, n] of counts) if (best === null || n > counts.get(best)!) best = dir;
  return best ?? join(home, "code");
}

/** Whether `path` is strictly inside `home`. */
export function insideHome(path: string, home: string): boolean {
  const rel = relative(home, path);
  return !!rel && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/** A path as the board sends it, made absolute: a leading `~/` is the home directory. Null when it is relative. */
export function expandPath(path: string, home: string): string | null {
  const p = path.trim();
  if (p === "~" || p.startsWith("~/")) return resolve(home, p.slice(2));
  return isAbsolute(p) ? resolve(p) : null;
}

/** The real path of a folder, or of the nearest folder above it that exists, with the rest added back. */
export function realish(path: string): string {
  let head = path;
  const rest: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) break;
    rest.unshift(head.slice(up.length).replace(/^[/\\]/, ""));
    head = up;
  }
  return join(realpathSync(head), ...rest);
}

/** gh's own reason in one line; a missing login is said plainly. */
export function ghProblem(r: ExecResult): string {
  const text = `${r.stderr}\n${r.stdout}`;
  if (/ENOENT/.test(text)) return "gh is not installed: install it from https://cli.github.com, then retry";
  if (/auth login|not logged in|authentication|HTTP 401/i.test(text)) return "gh is not logged in. run gh auth login, then retry";
  return (r.stderr.trim() || r.stdout.trim()).split("\n")[0]!.slice(0, 300) || "gh failed";
}

/** The account gh is logged in as, then its organizations. Throws gh's reason when the account cannot be read; organizations that cannot be read are left out. */
export async function githubOwners(gh: GhRun): Promise<GithubOwner[]> {
  const user = await gh(["api", "user", "--jq", ".login"]);
  const login = user.stdout.trim();
  if (user.code !== 0 || !login) throw new Error(ghProblem(user));
  const orgs = await gh(["api", "user/orgs", "--paginate", "--jq", ".[].login"]);
  const names = orgs.code === 0 ? orgs.stdout.split("\n").map((l) => l.trim()).filter((l) => OWNER.test(l)) : [];
  return [{ login, kind: "user" }, ...[...new Set(names)].filter((n) => n !== login).map((n) => ({ login: n, kind: "org" as const }))];
}

interface GhRepo {
  nameWithOwner: string;
  description: string | null;
  isPrivate: boolean;
  isArchived: boolean;
  hasIssuesEnabled: boolean;
  pushedAt: string | null;
}

/** An owner's repositories as gh sees them, most recently pushed first, without `local` and `served`. */
export async function githubRepos(gh: GhRun, owner: string): Promise<Array<Omit<RepoChoice, "local" | "served">>> {
  if (!OWNER.test(owner)) throw new Error("owner: a GitHub login has letters, digits and dashes only, and starts with a letter or a digit");
  const r = await gh(["repo", "list", owner, "--limit", "200", "--json", "nameWithOwner,description,isPrivate,isArchived,hasIssuesEnabled,pushedAt"]);
  if (r.code !== 0) throw new Error(ghProblem(r));
  const repos = JSON.parse(r.stdout) as GhRepo[];
  return repos
    .map((x) => ({ slug: x.nameWithOwner, description: x.description || null, private: x.isPrivate, archived: x.isArchived, hasIssues: x.hasIssuesEnabled, pushedAt: x.pushedAt || null }))
    .sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
}

/** A value kept for `ttlMs`; a failure is not kept. */
export function cached<K, V>(ttlMs: number, now: () => number = Date.now) {
  const hits = new Map<K, { at: number; value: Promise<V> }>();
  return (key: K, make: () => Promise<V>): Promise<V> => {
    const hit = hits.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const value = make();
    hits.set(key, { at: now(), value });
    value.catch(() => hits.delete(key));
    return value;
  };
}
