// The dependencies a builder installed, lent to a read-only checkout of the same issue: each
// `node_modules` of the builder's worktree whose lockfile is the same byte for byte in both, as a
// folder of links to what it holds. A folder, not one link, so the repository's `node_modules/`
// ignore pattern (which a link does not match) keeps `git status` clean, and so what a tool writes
// there (`.vite`, `.cache`) stays in the checkout instead of reaching into the builder's.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The lockfiles a package's installed `node_modules` follows. */
export const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"];

/** What a tool writes under `node_modules` as it runs: never lent, so it is made in the checkout. */
export const CACHE_DIRS = [".cache", ".vite", ".vitest"];

/** How deep a package folder sits under the worktree (`frontend`, `packages/app`), and how many folders are read at most to find them. */
const DEPTH = 3;
const MAX_DIRS = 2000;

const isDir = (p: string) => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * The folders under `root` (relative, `.` for itself) holding a `node_modules` folder, a link to one
 * not counted: never inside a `node_modules`, a dot folder or a link, `DEPTH` deep at most.
 */
export function packageDirs(root: string): string[] {
  const found: string[] = [];
  let read = 0;
  const walk = (rel: string, depth: number) => {
    if (read++ > MAX_DIRS) return;
    const dir = rel === "." ? root : join(root, rel);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    if (names.includes("node_modules") && isDir(join(dir, "node_modules"))) found.push(rel);
    if (depth >= DEPTH) return;
    for (const name of names.sort()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      if (isDir(join(dir, name))) walk(rel === "." ? name : join(rel, name), depth + 1);
    }
  };
  walk(".", 0);
  return found;
}

/**
 * Whether the lockfile `rel`'s dependencies follow is the same in both worktrees: the nearest folder
 * from `rel` up holding one in the builder's, with the same lockfiles there in the other, each the
 * same byte for byte. No lockfile at all is no match.
 */
export function sameLock(from: string, to: string, rel: string): boolean {
  let at = rel;
  for (;;) {
    const names = LOCKFILES.filter((f) => existsSync(join(from, at, f)));
    if (names.length) {
      if (LOCKFILES.some((f) => !names.includes(f) && existsSync(join(to, at, f)))) return false;
      return names.every((f) => {
        try {
          return readFileSync(join(from, at, f)).equals(readFileSync(join(to, at, f)));
        } catch {
          return false;
        }
      });
    }
    if (at === ".") return false;
    at = dirname(at);
  }
}

/** One link in the lent folder: a link of the builder's leading back into its worktree but out of `node_modules` (a workspace package) leads to the same place in this one. */
function lend(source: string, target: string, fromRoot: string, fromModules: string, toRoot: string): void {
  if (isLink(source)) {
    const text = readlinkSync(source);
    const leads = resolve(dirname(source), text);
    const inTree = leads.startsWith(`${fromRoot}${sep}`) && leads !== fromModules && !leads.startsWith(`${fromModules}${sep}`);
    if (inTree) return symlinkSync(isAbsolute(text) ? join(toRoot, relative(fromRoot, leads)) : text, target);
  }
  symlinkSync(source, target);
}

/**
 * Lends `from`'s installed dependencies to `to`: each package folder of `from` (`packageDirs`) whose
 * folder in `to` has a `package.json` and no `node_modules` of any kind yet, and whose lockfile is the
 * same in both (`sameLock`), gets a `node_modules` folder of links to the entries of `from`'s (a scope
 * folder, `@types`, as a folder of links too), but `CACHE_DIRS`. Returns the package folders lent to.
 */
export function lendDeps(from: string, to: string): string[] {
  const fromRoot = resolve(from);
  const toRoot = resolve(to);
  const lent: string[] = [];
  for (const rel of packageDirs(fromRoot)) {
    const target = join(toRoot, rel, "node_modules");
    if (!existsSync(join(toRoot, rel, "package.json")) || existsSync(target) || isLink(target)) continue;
    if (!sameLock(fromRoot, toRoot, rel)) continue;
    const source = join(fromRoot, rel, "node_modules");
    try {
      mkdirSync(target);
      for (const name of readdirSync(source)) {
        if (CACHE_DIRS.includes(name)) continue;
        const entry = join(source, name);
        if (name.startsWith("@") && isDir(entry)) {
          mkdirSync(join(target, name));
          for (const pkg of readdirSync(entry)) lend(join(entry, pkg), join(target, name, pkg), fromRoot, source, toRoot);
        } else lend(entry, join(target, name), fromRoot, source, toRoot);
      }
      lent.push(rel);
    } catch {
      // Half lent is worse than none: the agent can still install.
      rmSync(target, { recursive: true, force: true });
    }
  }
  return lent;
}

/** Whether `dir`'s `node_modules` folders hold links into `from`, as `lendDeps` makes them. */
export function lendsFrom(dir: string, from: string): boolean {
  const root = resolve(from);
  for (const rel of packageDirs(dir)) {
    const modules = join(dir, rel, "node_modules");
    let names: string[];
    try {
      names = readdirSync(modules);
    } catch {
      continue;
    }
    const entries = names.flatMap((name) => {
      const entry = join(modules, name);
      if (!name.startsWith("@") || !isDir(entry)) return [entry];
      try {
        return readdirSync(entry).map((pkg) => join(entry, pkg));
      } catch {
        return [];
      }
    });
    for (const entry of entries) {
      if (!isLink(entry)) continue;
      const leads = resolve(dirname(entry), readlinkSync(entry));
      if (leads.startsWith(`${root}${sep}`)) return true;
    }
  }
  return false;
}

