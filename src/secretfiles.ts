// Files that hold secrets by their name, wherever they sit: a sibling repository's `.env`, a key in
// the main checkout. A Claude Code session reads none of them outside its own worktree, and inside it
// only those the repository tracks (`sandboxSettings` in claude.ts, the guard's `--secrets`).
import { execFileSync } from "node:child_process";
import { exec } from "./adapters/exec.ts";

/** The names, as globs on one file name: environment files, keys and certificates, ssh keys. */
export const SECRET_NAMES = [".env*", "*.pem", "*.key", "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*"];

/**
 * Where those names stay readable, inside the worktree and in the home folder: what installs put
 * there, such as the certificates Python's certifi reads, never a secret of the owner's.
 */
export const INSTALLED = ["node_modules", ".venv", "venv"];
export const TOOLCHAINS = ["~/.pyenv", "~/.rbenv", "~/.nvm", "~/.volta", "~/.asdf", "~/.rustup", "~/.local/share/mise", "~/.local/share/uv", "~/.local/lib", "~/Library/Python"];

const nameRe = (glob: string) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
const NAMES = SECRET_NAMES.map(nameRe);

/** Whether a file's name (the last part of a path) is one of `SECRET_NAMES`. */
export function looksSecret(path: string): boolean {
  const name = path.replace(/\/+$/, "").split("/").at(-1) ?? "";
  return NAMES.some((re) => re.test(name));
}

/** Whether a path, relative to the repository, sits in what an install put there. */
const installed = (rel: string) => INSTALLED.some((d) => rel === d || rel.startsWith(`${d}/`) || rel.includes(`/${d}/`));

/** The files the repository tracks among `SECRET_NAMES`, relative to it: the ones a session may read. */
export function trackedSecrets(repo: string): string[] {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    return out.split("\0").filter((f) => f && looksSecret(f));
  } catch {
    return [];
  }
}

/**
 * The files git ignores in the repository that look like secrets, relative to it: what setup says
 * sessions cannot read. An ignored folder is not opened (`--directory`), nor what an install put there.
 */
export async function ignoredSecrets(repo: string): Promise<string[]> {
  const r = await exec("git", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], repo, 10_000);
  if (r.code !== 0) return [];
  return r.stdout
    .split("\0")
    .filter((f) => f && !f.endsWith("/") && !f.startsWith(".shogun/") && !installed(f) && looksSecret(f))
    .sort();
}
