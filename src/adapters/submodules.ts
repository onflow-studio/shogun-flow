// The submodules a run's worktree checks out: what the base branch declares, read at its tip as the
// remote reports it, never from the branch's `.gitmodules` nor a ref a session could write. git here
// is the daemon's, outside any sandbox: `GIT_SAFE`, no replace ref (`NO_REPLACE`), no hook
// (`core.hooksPath` at a folder with none), and never `--recursive`.
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { exec, type ExecResult, GIT_SAFE } from "./exec.ts";

/** A submodule the base branch's `.gitmodules` declares: its name, its path in the checkout and its url as written there. */
export interface Declared {
  name: string;
  path: string;
  url: string;
}

/** A submodule checked out in a worktree: its git folder under the worktree's own (`modules/<name>`), its path and the url the repository's config names for it. */
export interface CheckedOut {
  name: string;
  path: string;
  gitDir: string;
  url: string;
}

type Git = (args: string[], cwd: string, timeoutMs?: number) => Promise<ExecResult>;
type RawGit = (args: string[], cwd: string) => Promise<Buffer>;
const pexec = promisify(execFile);

/**
 * Replace refs off: a `refs/replace/<sha>` is a session's to write (in the repository's shared refs,
 * and in a submodule's git folder), and git would read the object it names wherever `<sha>` is read.
 */
export const NO_REPLACE: Record<string, string> = { "core.useReplaceRefs": "false" };

/** Runs `fn` with git set as the daemon runs it here: `GIT_SAFE`, `NO_REPLACE`, and the hooks looked for in an empty folder made for it, removed after. */
export async function withoutHooks<T>(fn: (git: Git, rawGit: RawGit) => Promise<T>): Promise<T> {
  const noHooks = realpathSync(mkdtempSync(join(tmpdir(), "shogun-no-hooks-")));
  const pins = Object.entries({ ...GIT_SAFE, ...NO_REPLACE, "core.hooksPath": noHooks }).flatMap(([k, v]) => ["-c", `${k}=${v}`]);
  try {
    return await fn(
      (args, cwd, timeoutMs) => exec("git", [...pins, ...args], cwd, timeoutMs),
      async (args, cwd) => {
        const { stdout } = await pexec("git", [...pins, ...args], { cwd, encoding: "buffer", timeout: 60_000, maxBuffer: 10 * 1024 * 1024 });
        return stdout;
      },
    );
  } finally {
    rmSync(noHooks, { recursive: true, force: true });
  }
}

/** A name git accepts for a submodule: not empty, no `..` part, so `modules/<name>` stays under `modules/`. */
const plainName = (name: string) => !!name && !name.split(/[\\/]/).includes("..");

/** The `submodule.<name>.<key>` entries of `git config --null --get-regexp` (`key\nvalue\0`), as `[name, key, value]`. */
function entries(out: string): Array<[string, string, string]> {
  return out
    .split("\0")
    .filter(Boolean)
    .flatMap((e) => {
      const nl = e.indexOf("\n");
      const key = nl < 0 ? e : e.slice(0, nl);
      const dot = key.lastIndexOf(".");
      const name = key.slice("submodule.".length, dot);
      return key.startsWith("submodule.") && dot > "submodule.".length ? [[name, key.slice(dot + 1), nl < 0 ? "" : e.slice(nl + 1)] as [string, string, string]] : [];
    });
}

/** git's first line that names an error (else its first), with the home folder as `~`, cut short. */
export function firstError(out: string, home = homedir()): string {
  const lines = out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? "git said nothing";
  return (home ? line.split(home).join("~") : line).replace(/^(fatal|error):\s*/i, "").slice(0, 200);
}

/** Read an object once and reject bytes that do not hash to the id Git was asked for. */
async function verifiedObject(rawGit: RawGit, repo: string, type: "commit" | "tree" | "blob", id: string): Promise<Buffer> {
  const bytes = await rawGit(["cat-file", type, id], repo);
  const algorithm = id.length === 40 ? "sha1" : "sha256";
  const actual = createHash(algorithm).update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
  if (actual !== id) throw new Error(`the base's ${type} object ${id} failed its hash check`);
  return bytes;
}

/** The id of the root tree's `.gitmodules` entry, without asking Git to resolve a path again. */
function gitmodulesId(tree: Buffer, idBytes: number): string | null {
  for (let at = 0; at < tree.length;) {
    const space = tree.indexOf(0x20, at);
    const nul = tree.indexOf(0, space + 1);
    if (space < 0 || nul < 0 || nul + 1 + idBytes > tree.length) throw new Error("the base's root tree is malformed");
    const name = tree.subarray(space + 1, nul);
    const id = tree.subarray(nul + 1, nul + 1 + idBytes).toString("hex");
    if (name.equals(Buffer.from(".gitmodules"))) return id;
    at = nul + 1 + idBytes;
  }
  return null;
}

/**
 * What the base branch declares, `{ name, path, url }[]`: its tip as origin reports it (`ls-remote`,
 * never `refs/remotes/origin/<base>`, which a session can write), that commit fetched when its object
 * is missing, and `.gitmodules` read at it, never at a replace ref's stand-in for it. `[]` when it has none; throws when the tip cannot be read.
 */
export async function declaredAt(repo: string, base: string): Promise<Declared[]> {
  return withoutHooks(async (git, rawGit) => {
    const listed = await git(["ls-remote", "origin", `refs/heads/${base}`], repo, 60_000);
    if (listed.code !== 0) throw new Error(`origin's ${base} could not be read: ${firstError(listed.stderr)}`);
    const sha = listed.stdout
      .split("\n")
      .map((l) => l.split("\t"))
      .find(([, ref]) => ref === `refs/heads/${base}`)?.[0];
    if (!sha || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) throw new Error(`origin has no branch ${base}`);
    if ((await git(["cat-file", "-e", `${sha}^{commit}`], repo)).code !== 0) {
      const fetched = await git(["fetch", "--quiet", "--no-write-fetch-head", "origin", sha], repo, 120_000);
      if (fetched.code !== 0) throw new Error(`origin's ${base} could not be fetched: ${firstError(fetched.stderr)}`);
    }
    const commit = await verifiedObject(rawGit, repo, "commit", sha);
    const treeId = /^tree ([0-9a-f]+)\n/.exec(commit.toString("utf8"))?.[1];
    if (!treeId || treeId.length !== sha.length) throw new Error("the base's commit has no root tree");
    const tree = await verifiedObject(rawGit, repo, "tree", treeId);
    const blobId = gitmodulesId(tree, sha.length / 2);
    if (!blobId) return [];
    const blob = await verifiedObject(rawGit, repo, "blob", blobId);
    const temp = mkdtempSync(join(tmpdir(), "shogun-gitmodules-"));
    let r: ExecResult;
    try {
      const path = join(temp, ".gitmodules");
      writeFileSync(path, blob);
      r = await git(["config", "--file", path, "--null", "--get-regexp", "^submodule\\."], repo);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    // 1: no such key.
    if (r.code === 1) return [];
    if (r.code !== 0) throw new Error(`the base's .gitmodules could not be read: ${firstError(r.stderr)}`);
    const found = new Map<string, Partial<Declared>>();
    for (const [name, key, value] of entries(r.stdout)) {
      if (key !== "path" && key !== "url") continue;
      found.set(name, { ...found.get(name), name, [key]: value });
    }
    return [...found.values()].filter((d): d is Declared => !!d.path && !!d.url && plainName(d.name!));
  });
}

/** git's `url_is_local_not_ssh`: no colon, or a slash before the first one. */
const localNotSsh = (url: string) => {
  const colon = url.indexOf(":");
  const slash = url.indexOf("/");
  return colon < 0 || (slash >= 0 && slash < colon);
};

/**
 * A submodule's url as `git submodule init` writes it into the repository's config: one starting with
 * `./` or `../` resolved against the repository's `remote.origin.url` (`remote`) as git's
 * `relative_url` does it (https, `ssh://`, scp-like `git@host:owner/name.git`, a path), any other as
 * it is. Throws where git would die (no part left to strip).
 */
export function submoduleUrl(url: string, remote: string): string {
  if (!url.startsWith("./") && !url.startsWith("../")) return url;
  let base = remote.endsWith("/") ? remote.slice(0, -1) : remote;
  const relativeBase = localNotSsh(base) && !isAbsolute(base);
  if (relativeBase && !base.startsWith("./") && !base.startsWith("../")) base = `./${base}`;
  let rest = url;
  let colon = false;
  for (;;) {
    if (rest.startsWith("../")) {
      rest = rest.slice(3);
      const slash = base.lastIndexOf("/");
      const at = base.lastIndexOf(":");
      if (slash >= 0) base = base.slice(0, slash);
      else if (at >= 0) {
        base = base.slice(0, at);
        colon = true;
      } else if (relativeBase || base === ".") throw new Error(`cannot strip one component off url '${base}'`);
      else base = ".";
    } else if (rest.startsWith("./")) rest = rest.slice(2);
    else break;
  }
  let out = `${base}${colon ? ":" : "/"}${rest}`;
  if (rest.endsWith("/")) out = out.slice(0, -1);
  return out.startsWith("./") ? out.slice(2) : out;
}

/** git, read only, in a checkout: `GIT_SAFE`, no output on stderr; null when it fails. */
function read(args: string[], cwd: string): string | null {
  try {
    return execFileSync("git", [...Object.entries(GIT_SAFE).flatMap(([k, v]) => ["-c", `${k}=${v}`]), ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
  } catch {
    return null;
  }
}

/** The repository's git folder and the worktree's own one, as `gitCommonDir` and `worktreeGitDir` tell them; null when git cannot. */
function gitDirs(workdir: string): { common: string; own: string } | null {
  const [common, own] = (read(["rev-parse", "--git-common-dir", "--git-dir"], workdir) ?? "").trim().split("\n");
  if (!common || !own) return null;
  const abs = (d: string) => (isAbsolute(d) ? d : resolve(workdir, d));
  return { common: abs(common), own: abs(own) };
}

/** The submodules' urls the repository's own config names (`submodule.<name>.url`), by name: never the branch's `.gitmodules`. */
export function configuredUrls(workdir: string): Map<string, string> {
  const dirs = gitDirs(workdir);
  if (!dirs) return new Map();
  const out = read(["config", "--file", join(dirs.common, "config"), "--null", "--get-regexp", "^submodule\\..*\\.url$"], workdir) ?? "";
  return new Map(entries(out).flatMap(([name, key, url]) => (key === "url" && plainName(name) ? [[name, url] as [string, string]] : [])));
}

/**
 * Whether a submodule's git folder in a worktree (`<worktree's git dir>/modules/<name>`) is there
 * before the daemon clones it, or a link or a file stands on the way to it: that folder is the
 * session's to write, so git run over it would read what a session put there. True when git cannot
 * say where it is.
 */
export function gitDirThere(workdir: string, name: string): boolean {
  const dirs = gitDirs(workdir);
  if (!dirs) return true;
  const parts = ["modules", ...name.split("/").filter(Boolean)];
  let at = dirs.own;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    let found: ReturnType<typeof lstatSync>;
    try {
      found = lstatSync(at);
    } catch {
      return false;
    }
    if (i === parts.length - 1 || found.isSymbolicLink() || !found.isDirectory()) return true;
  }
  return true;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * The submodules checked out in a worktree: each one the repository's config names a url for whose
 * git folder (`<worktree's git dir>/modules/<name>`) has a config, at the path that config's
 * `core.worktree` names, kept only when that is inside the worktree. The path is spelled from
 * `workdir`, as the sandbox's other rules for the worktree are.
 */
export function checkedOut(workdir: string): CheckedOut[] {
  const dirs = gitDirs(workdir);
  const top = real(workdir);
  if (!dirs || !top) return [];
  return [...configuredUrls(workdir)].flatMap(([name, url]) => {
    const gitDir = join(dirs.own, "modules", name);
    if (!existsSync(join(gitDir, "config"))) return [];
    const worktree = read(["config", "--file", join(gitDir, "config"), "--get", "core.worktree"], workdir)?.trim();
    const at = worktree ? real(resolve(gitDir, worktree)) : null;
    if (!at || !at.startsWith(`${top}${sep}`)) return [];
    return [{ name, path: join(workdir, relative(top, at)), gitDir, url }];
  });
}
