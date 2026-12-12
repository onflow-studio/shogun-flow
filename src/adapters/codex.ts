// OpenAI's Codex CLI as the agent: an interactive session in tmux that starts with the role's
// prompt and reports through Codex's hooks, which carry the same events and payloads as Claude
// Code's (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PermissionRequest, Stop,
// SessionEnd). The hooks are passed on the command line with `-c`, so nothing is written to
// `~/.codex` or to the repository, each with the hash Codex keeps for a hook its owner trusted
// (`hooks.state`), so they run without the review Codex asks for hooks it has not seen. No other
// hook is trusted: a hook on the branch's own `.codex/` (which a reviewer or ci-fixer checks out
// from another agent) holds the session on Codex's review, a card for the owner, and does not run.
//
// What Codex does not report:
// - questions with choices: Codex has no tool that asks the owner one outside plan mode, so its
//   roles' `{{ask}}` tells it to end the turn on the question and lettered options, which the run
//   manager reads (`textQuestion`) into a card, and the owner's answer is typed back;
// - progress: there is no hook for its plan, so a run shows no stage;
// - an API error: a turn that fails on one (no connection, a usage limit) fires no Stop hook, so
//   it is read off the screen once the session has stayed quiet, as with Claude Code.
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { codexReport, type UsageReport } from "../core/accounts.ts";
import { type AgentLimit, readLimit } from "../core/limit.ts";
import { findPr } from "../core/outcome.ts";
import type { Agent, AgentSignal, LaunchRequest, McpServer, SessionUsage, Typing } from "../core/types.ts";
import { SECRET_NAMES } from "../secretfiles.ts";
import { CODEX_BOUNDARY } from "../trust.ts";
import { listedServers, mcpValue } from "../../bin/shogun-codex-mcp.mjs";
import { runCommit } from "../../bin/shogun-guard.mjs";
import { PKG_ROOT } from "../paths.ts";
import { CACHES, ClaudeAgent, type ClosedPaths, closedPaths, gitCommonDir, gitWritable, HOSTS, hooksPinned, LOOPBACK, TMUX_MARKERS, worktreeGitDir, ownerNotes } from "./claude.ts";
import { defaultLines, envFileLines, GIT_SAFE, grantLines, shq, workdirLines } from "./exec.ts";
import { checkedOut } from "./submodules.ts";

/** What a resumed conversation is told, so it goes on instead of waiting for input. */
const RESUMED = "Your session ended unexpectedly and was started again. Check git status, git log and the open pull request, then carry on where you left off.";

/** The tools through which Codex changes files, refused in a session that only reads. */
const FILE_TOOLS = "apply_patch|Edit|Write";

/** The permission profile a session's shell commands run under. */
const PROFILE = "shogun";

/**
 * gh's login: Codex has no way to run gh outside its sandbox, so gh reads it from inside (the guard
 * still refuses naming it, but a script can get around the guard), and the keychain stays open too.
 * `CODEX_BOUNDARY` says so wherever Codex is chosen.
 */
const GH_LOGIN = "~/.config/gh";

/** A path as a filesystem rule of Codex's names it: a folder without Claude Code's trailing `/**`. */
const pathOf = (p: string) => p.replace(/\/\*\*$/, "");

/**
 * The permission profile for a session's shell commands, the boundary the guard is not, as one `-c`
 * value: everything readable, writes only in the worktree, what a commit changes in its git folder, the
 * temp directories and the package caches (never the run's folder: it is closed with every run's);
 * the closed paths denied (gh's login aside), the ones closed to changing read only, the worktree's
 * `.codex/` among them; network through Codex's proxy
 * to GitHub, the registries and `hosts` only, which refuses this machine. A run with the project's
 * local stack (`req.localStack`) may bind local ports too (`allow_local_binding`); the domains are
 * the same. It does not extend Codex's
 * `:workspace`, which keeps a worktree's git folder read only, so a commit would fail.
 */
export function permissionsConfig(req: LaunchRequest, closed: Pick<ClosedPaths, "read" | "write" | "tools">, gitDir: string | null, ownGitDir: string | null = null): string {
  const rules = new Map<string, "read" | "write" | "deny">([[":root", "read"]]);
  if (!req.readOnly) for (const p of [":tmpdir", ":slash_tmp", req.workdir, ...gitWritable(gitDir, ownGitDir), ...CACHES]) rules.set(p, "write");
  for (const p of [...closed.write.map(pathOf), `${req.workdir}/.codex`]) rules.set(p, "read");
  // What Claude Code's file tools alone may not read is closed here too: a Codex session's shell sources no snapshot of Claude Code's.
  for (const p of [...closed.read, ...closed.tools].map(pathOf)) if (pathOf(p) !== GH_LOGIN) rules.set(p, "deny");
  const hosts = [...new Set([...HOSTS, ...(req.hosts ?? [])])].filter((h) => !LOOPBACK.includes(h));
  const filesystem = [...rules].map(([p, access]) => `${toml(p)}=${toml(access)}`).join(",");
  const domains = [...hosts.map((h) => `${toml(h)}="allow"`), ...LOOPBACK.map((h) => `${toml(h)}="deny"`)].join(",");
  return `permissions.${PROFILE}={filesystem={${filesystem}},network={enabled=true,${req.localStack ? "allow_local_binding=true," : ""}domains={${domains}}}}`;
}

/**
 * The script that turns off every MCP server Codex's config layers name but the project's own
 * (`bin/shogun-codex-mcp.mjs`): `-c mcp_servers={…}` is merged into the lower layers' table, not put
 * in its place, so the owner's servers would start otherwise. MCP tools run outside the sandbox and the guard.
 */
export const MCP_BIN = join(PKG_ROOT, "bin", "shogun-codex-mcp.mjs");

/**
 * The folder Codex trusts, as one `-c` value. Codex splits a `-c` key at every dot, quoted or not, so
 * `projects."/a/.shogun/w".trust_level` never names the folder: the path goes in the value, an
 * inline table, which TOML reads whole.
 */
export function trustConfig(dir: string): string {
  return `projects={${toml(dir)}={trust_level="trusted"}}`;
}

/** The flags every Codex command of shogun-flow's starts with, beside the run's own: no plugin (their skills, apps and MCP servers), and the worktree trusted. */
export function baseFlags(workdir: string): string[] {
  return ["--disable", "plugins", "-c", trustConfig(workdir), "-c", "check_for_update_on_startup=false"];
}

/**
 * Takes the branch's own `.codex/` out of a worktree before Codex starts there, so the project
 * layer Codex would load from it (config, MCP servers, rules, hooks) does not exist: a trusted folder
 * loads it, an untrusted one opens on a question. Its tracked files are marked `--skip-worktree` in
 * the worktree's own index, so git sees nothing changed and a commit never deletes them, and the
 * folder is removed. The sandbox keeps the session from making it again (`.codex` is read only there).
 */
export function hideProjectCodex(workdir: string): void {
  const dir = join(workdir, ".codex");
  if (!existsSync(dir)) return;
  const safe = Object.entries(GIT_SAFE).flatMap(([k, v]) => ["-c", `${k}=${v}`]);
  try {
    const files = execFileSync("git", [...safe, "ls-files", "-z", "--", ".codex"], { cwd: workdir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\0")
      .filter(Boolean);
    if (files.length) execFileSync("git", [...safe, "update-index", "--skip-worktree", "--", ...files], { cwd: workdir, stdio: "ignore" });
  } catch {
    /* not a checkout git can read: the folder goes all the same */
  }
  rmSync(dir, { recursive: true, force: true });
}

/** What a Codex session sets for the processes it runs; a session started from inside one must not inherit them. */
export const SESSION_MARKERS = ["CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED"];

/** A string as TOML reads it: a basic string's escapes are JSON's. */
const toml = (s: string) => JSON.stringify(s);

type Hook = { matcher?: string; command: string; timeout?: number };

/** JSON with every object's keys in order, as Codex hashes a hook. */
const sortedJson = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

/** A hook's timeout as Codex keeps and hashes it: it cuts SessionEnd's to 3 s. */
const timeoutOf = (event: string, h: Hook) => (event === "SessionEnd" ? Math.min(h.timeout ?? 5, 3) : (h.timeout ?? 5));

/** What Codex keeps for a hook its owner trusted: its key and hash, for a hook passed with `-c`. */
export function hookTrust(event: string, index: number, h: Hook): { key: string; hash: string } {
  const name = event.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
  const group = { event_name: name, ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: "command", command: h.command, timeout: timeoutOf(event, h), async: false }] };
  return { key: `/<session-flags>/config.toml:${name}:${index}:0`, hash: `sha256:${createHash("sha256").update(sortedJson(group)).digest("hex")}` };
}

/** The `hooks` table, as one `-c` value: the hooks, and each one trusted (`state`), so they need no review. */
export function hooksConfig(hooks: Record<string, Hook[]>): string {
  const entry = (event: string, h: Hook) => `{${h.matcher ? `matcher=${toml(h.matcher)},` : ""}hooks=[{type="command",command=${toml(h.command)},timeout=${timeoutOf(event, h)}}]}`;
  const state = Object.entries(hooks).flatMap(([event, list]) =>
    list.map((h, i) => {
      const t = hookTrust(event, i, h);
      return `${toml(t.key)}={trusted_hash=${toml(t.hash)}}`;
    }),
  );
  return `hooks={${[...Object.entries(hooks).map(([event, list]) => `${event}=[${list.map((h) => entry(event, h)).join(",")}]`), `state={${state.join(",")}}`].join(",")}}`;
}

/** A shell command as one line: Codex may hand it over as a string or as an argv list. */
export function commandOf(input: Record<string, unknown>): string {
  const c = input.command ?? input.cmd;
  return Array.isArray(c) ? c.map(String).join(" ") : typeof c === "string" ? c : "";
}

/** How long the app-server gets to answer a rate-limits read before it is given up on and ended. */
export const RATE_LIMITS_TIMEOUT_MS = 15_000;

/**
 * The account's windows as `codex app-server` answers `account/rateLimits/read` over stdio: the
 * handshake (`initialize`, `initialized`), the one request, the answer's `rateLimits` read by
 * `codexReport`, and the process ended. `CODEX_HOME` names the account's folder, which Codex reads,
 * not the daemon: nothing of the login is read here. Null when Codex is not there, is not logged in
 * on that folder, or does not answer in time. `bin` and `env` are for tests.
 */
export function codexRateLimits(home: string | undefined, o: { bin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; version?: string } = {}): Promise<UsageReport | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(o.bin ?? "codex", ["app-server"], { env: { ...(o.env ?? process.env), ...(home ? { CODEX_HOME: home } : {}) }, stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      resolve(null);
      return;
    }
    let done = false;
    const finish = (r: UsageReport | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* gone already */
      }
      resolve(r);
    };
    const timer = setTimeout(() => finish(null), o.timeoutMs ?? RATE_LIMITS_TIMEOUT_MS);
    const send = (m: Record<string, unknown>) => child.stdin?.write(`${JSON.stringify(m)}\n`);
    child.on("error", () => finish(null));
    child.on("exit", () => finish(null));
    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        let m: Record<string, unknown>;
        try {
          m = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (m.id === 1 && "result" in m) {
          send({ method: "initialized" });
          send({ id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } });
        } else if (m.id === 2) finish("result" in m ? codexReport(m.result) : null);
      }
    });
    // No `jsonrpc` field: the app-server's protocol is JSON-RPC's shape without it.
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "shogun-flow", title: "Shogun Flow", version: o.version ?? "0" }, capabilities: null } });
  });
}

/** The file in Codex's home where it keeps the models the account was last offered. */
export const MODELS_CACHE = "models_cache.json";

/**
 * The models a Codex models cache lists (`models[].slug`), hidden ones among them: a session may
 * still name one. Null when the text is not such a cache, or lists none: nothing can be said then.
 */
export function cachedModels(text: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const models = (parsed as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  const names = models.flatMap((m: unknown) => {
    if (typeof m === "string") return [m];
    const o = (m ?? {}) as Record<string, unknown>;
    const name = o.slug ?? o.id ?? o.model;
    return typeof name === "string" && name ? [name] : [];
  });
  return names.length ? [...new Set(names)] : null;
}

/**
 * The models Codex offers on an account, from the cache it keeps in its home (`CODEX_HOME`, the
 * account's folder; else the environment's, else `~/.codex`): null when there is none to read.
 */
export function codexModels(home: string | undefined, env: NodeJS.ProcessEnv = process.env): string[] | null {
  const dir = home || env.CODEX_HOME || join(homedir(), ".codex");
  try {
    return cachedModels(readFileSync(join(dir, MODELS_CACHE), "utf8"));
  } catch {
    return null;
  }
}

/** How long `codex mcp list --json` gets to answer before Codex is taken to be not ready there. */
export const READY_TIMEOUT_MS = 15_000;

/**
 * Whether Codex loads its config in a checkout: `codex mcp list --json` run there with the account's
 * `CODEX_HOME`, the lightest command that reads the whole config (the home's, then the repository's
 * own). Null when it exits 0 with JSON on stdout; else why, from its last line of stderr (`failed to
 * load bootstrap configuration …`), or that it did not answer in time or is not installed. The daemon
 * reads nothing of the config itself. `bin` and `env` are for tests.
 */
export function codexReady(workdir: string, home: string | undefined, o: { bin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; flags?: string[] } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(o.bin ?? "codex", [...(o.flags ?? []), "mcp", "list", "--json"], { cwd: workdir, env: { ...(o.env ?? process.env), ...(home ? { CODEX_HOME: home } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve(`codex did not start: ${(e as Error).message}`.slice(0, 200));
      return;
    }
    let done = false;
    let out = "";
    let err = "";
    const finish = (r: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* gone already */
      }
      resolve(r);
    };
    const timer = setTimeout(() => finish("codex did not answer in time"), o.timeoutMs ?? READY_TIMEOUT_MS);
    child.on("error", (e) => finish(`codex did not start: ${e.message}`.slice(0, 200)));
    child.stdout?.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr?.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.on("exit", (code) => {
      // Codex warns on stderr about its PATH aliases even when all is well: only the exit code and the JSON count.
      const why = err
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !/^WARNING:/i.test(l))
        .at(-1);
      if (code !== 0) return finish((why ?? `codex exited ${code}`).replace(/^Caused by:\s*/i, "").slice(0, 200));
      try {
        JSON.parse(out);
        finish(null);
      } catch {
        finish("codex printed no JSON");
      }
    });
  });
}

/** How long each git step of the commit check gets: a commit hook may run the repository's checks. */
export const COMMIT_CHECK_TIMEOUT_MS = 90_000;
/** How long Codex gives the guard's hook on a shell command, a commit the guard makes among them (`runCommit`'s own limit is under it). */
export const COMMIT_HOOK_TIMEOUT_S = 330;
/** How long it gives the guard's hook of a session that only reads, which runs a `shogun-issue` line itself (`runIssue`'s own limit is under it). */
export const ISSUE_HOOK_TIMEOUT_S = 90;

/** Runs a program and never throws: its exit code (1 when it could not start or timed out) and its output, stdout then stderr. */
function run(cmd: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; timeout: number }): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { ...o, maxBuffer: 4 * 1024 * 1024 }, (e, stdout, stderr) => {
      const code = !e ? 0 : typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1;
      resolve({ code, out: `${stdout ?? ""}\n${stderr ?? ""}` });
    });
  });
}

/** The daemon's own git for the check: safe in a folder a session could change, and no hook of the repository's run by it. */
const setupGit = (args: string[], cwd: string, noHooks: string) => run("git", [...Object.entries({ ...GIT_SAFE, "core.hooksPath": noHooks }).flatMap(([k, v]) => ["-c", `${k}=${v}`]), ...args], { cwd, timeout: COMMIT_CHECK_TIMEOUT_MS });

/** A failed commit's line that says why: the first that names an error, else its last, with the home folder as `~`, cut short. */
export function refusedLine(out: string, home = homedir()): string {
  const lines = out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => /^(fatal|error):|not permitted|denied|failed/i.test(l)) ?? lines.at(-1) ?? "";
  return (home ? line.split(home).join("~") : line).replace(/^(fatal|error):\s*/i, "").replace(/^\S+: line \d+: /, "").slice(0, 160);
}

/**
 * Why a commit fails in a Codex session of this checkout, or null: a throwaway commit made the way the
 * guard makes a session's lone `git commit` (`runCommit` in bin/shogun-guard.mjs, `--commit`): outside
 * Codex's sandbox, with the hooks pinned to the git folder's own and `GIT_SAFE` (`hooksPinned`), so
 * signing with a key in `~/.ssh` and a commit hook that writes outside the worktree work as they do for
 * Claude Code. It is made in a worktree of its own, detached at the checkout's commit in a temp folder,
 * with its objects in a temp folder too (`GIT_OBJECT_DIRECTORY`, the repository's read as alternates),
 * and that worktree is removed after: nothing is left in the repository. On a failure a second commit
 * with `--no-verify` tells the commit hook (`the commit hook fails (…)`) from signing (`commit signing
 * fails (…)`). Null too when the check cannot be made (no git folder, no worktree), which leaves the
 * config check's word. `env` is for tests.
 */
export async function codexCommitReady(workdir: string, o: { env?: NodeJS.ProcessEnv } = {}): Promise<string | null> {
  const gitDir = gitCommonDir(workdir);
  if (!gitDir) return null;
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "shogun-commit-check-")));
  const dir = join(tmp, "worktree");
  const objects = join(tmp, "objects");
  const noHooks = join(tmp, "no-hooks");
  mkdirSync(objects);
  mkdirSync(noHooks);
  try {
    if ((await setupGit(["worktree", "add", "--detach", "--quiet", dir, "HEAD"], workdir, noHooks)).code !== 0) return null;
    const env: NodeJS.ProcessEnv = { ...(o.env ?? process.env), GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDir, "objects") };
    for (const k of [...SESSION_MARKERS, ...TMUX_MARKERS]) delete env[k];
    const commit = (extra: string[]) => runCommit(["commit", "--allow-empty", "--quiet", "-m", "shogun-flow commit check", ...extra], { cwd: dir, pinned: hooksPinned(gitDir), env, timeoutMs: COMMIT_CHECK_TIMEOUT_MS });
    const first = commit([]);
    if (first.code === 0) return null;
    const line = refusedLine(first.output);
    if (commit(["--no-verify"]).code === 0) return `the commit hook fails (${line})`;
    const signs = (await setupGit(["config", "--bool", "--get", "commit.gpgsign"], dir, noHooks)).out.trim() === "true";
    return signs ? `commit signing fails (${line})` : `a commit fails (${line})`;
  } finally {
    await setupGit(["worktree", "remove", "--force", dir], workdir, noHooks);
    await setupGit(["worktree", "prune"], workdir, noHooks);
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Whether Codex's input still holds `text` after Enter: its input is the screen's last line opening
 * on `›` (above it, the conversation echoes what was sent), and it begins with the text, or with the
 * placeholder Codex shows for a long paste.
 */
export function codexUnsent(screen: string, text: string): boolean {
  const flat = (t: string) => t.replace(/\s+/g, " ").trim();
  const input = screen
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("›"))
    .at(-1);
  if (!input) return false;
  const shown = flat(input.slice(1));
  const start = flat(text).slice(0, 24);
  return (!!start && shown.startsWith(start)) || /^\[Pasted Content\b/i.test(shown);
}

/** How Codex takes typed text: a space after it closes the `@` and `$` completion lists, and an answer still in its input is sent again. */
export const CODEX_TYPING: Typing = { trailingSpace: true, unsent: codexUnsent };

/**
 * The `mcp_servers` value a session in this checkout starts with, as its launch script makes it
 * (`MCP_BIN`): the project's servers, every other server `codex <flags> mcp list --json` names off.
 * Null when Codex cannot list them, which the config check says. `bin` and `env` are for tests.
 */
export function codexMcpValue(workdir: string, home: string | undefined, own: Record<string, McpServer>, flags: string[], o: { bin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(o.bin ?? "codex", [...flags, "mcp", "list", "--json"], { cwd: workdir, env: { ...(o.env ?? process.env), ...(home ? { CODEX_HOME: home } : {}) }, timeout: o.timeoutMs ?? READY_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (e, stdout) => {
      try {
        resolve(e ? null : mcpValue(own, listedServers(stdout)));
      } catch {
        resolve(null);
      }
    });
  });
}

/**
 * Why a session would not start with the project's MCP servers and every other one off, or null: the
 * config check again with that value (`codexMcpValue`). Codex merges a server the project names into
 * one of the same name its own config defines, so a project's `url` server over the owner's `command`
 * one clashes: said as such.
 */
export async function codexServersReady(workdir: string, home: string | undefined, own: Record<string, McpServer>, flags: string[], o: { bin?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string | null> {
  const value = await codexMcpValue(workdir, home, own, flags, o);
  if (!value) return null;
  const why = await codexReady(workdir, home, { ...o, flags: [...flags, "-c", value] });
  if (!why) return null;
  const clash = Object.keys(own).find((n) => why.includes(`mcp_servers.${n}\``) || why.includes(`mcp_servers.${n} `));
  return clash ? `the project's MCP server ${clash} clashes with one of the same name in codex's own config (${why})` : `codex does not start with its MCP servers turned off (${why})`;
}

/** One line saying what a tool call is about to do. */
export function toolSummary(tool: string, input: Record<string, unknown>): string {
  const detail = commandOf(input) || (["description", "path", "file_path"].map((k) => input[k]).find((v) => typeof v === "string") as string | undefined) || "";
  return detail ? `${tool}: ${detail.replace(/\s+/g, " ").slice(0, 300)}` : tool;
}

/** The last thing the agent said, read from the session's rollout when the hook does not carry it. */
export function lastAgentMessage(path: unknown): string {
  if (typeof path !== "string" || !existsSync(path)) return "";
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 400; i--) {
    try {
      const e = JSON.parse(lines[i]!) as { type?: string; payload?: { type?: string; role?: string; last_agent_message?: unknown; content?: unknown } };
      const p = e.payload;
      if (p?.type === "task_complete" && typeof p.last_agent_message === "string" && p.last_agent_message.trim()) return p.last_agent_message;
      if (e.type === "response_item" && p?.type === "message" && p.role === "assistant" && Array.isArray(p.content)) {
        const text = p.content.filter((x: { type?: string }) => x.type === "output_text").map((x: { text?: string }) => x.text ?? "").join("\n");
        if (text.trim()) return text;
      }
    } catch {
      /* a partial line */
    }
  }
  return "";
}

/**
 * The tokens a session has used, from its rollout: the last `token_count` event carries the
 * session's running totals. OpenAI counts cached input inside the input; here it is apart, as
 * cache reads, so the input is what was not cached. Reasoning is part of the output.
 */
export function rolloutUsage(path: unknown): SessionUsage | null {
  if (typeof path !== "string" || !existsSync(path)) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  type Raw = { input_tokens?: number; cached_input_tokens?: number; cache_write_input_tokens?: number; output_tokens?: number };
  let total: Raw | null = null;
  let model: string | null = null;
  for (const line of text.split("\n")) {
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue;
    try {
      const e = JSON.parse(line) as { type?: string; payload?: { type?: string; model?: string; info?: { total_token_usage?: Raw } | null } };
      if (e.type === "turn_context" && typeof e.payload?.model === "string") model = e.payload.model;
      if (e.payload?.type === "token_count" && e.payload.info?.total_token_usage) total = e.payload.info.total_token_usage;
    } catch {
      /* a partial line */
    }
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const cached = n(total?.cached_input_tokens);
  return { source: path, model, input: Math.max(0, n(total?.input_tokens) - cached), output: n(total?.output_tokens), cacheRead: cached, cacheWrite: n(total?.cache_write_input_tokens) };
}

/** The owner's notes, written beside the prompt for the exec line to read. */
export const NOTES_FILE = "notes.md";

export class CodexAgent implements Agent {
  /** `home`: the Codex home read for the owner's own login in place of `CODEX_HOME` or `~/.codex` (tests). */
  constructor(private readonly o: { home?: string } = {}) {}

  readonly kind = "codex";
  readonly bin = "codex";
  readonly allowedHosts = HOSTS;
  readonly setup = { install: "install the Codex CLI: npm install -g @openai/codex (macOS: brew install codex)", status: ["login", "status"], login: "run: codex login" };
  readonly ask = "ask one question at a time by ending your turn with it: the question on a line of its own, then two or three short options, each on its own line lettered `A)`, `B)`, `C)`, your recommendation first and marked `(Recommended)`. Nothing after the options. shogun-flow turns it into a card in the owner's inbox and types the answer back to you.";
  readonly asksInText = true;
  readonly differences = [
    CODEX_BOUNDARY,
    "questions: codex has no question tool, so an agent asks by ending its turn with lettered options, which become a card",
    "no live stage: codex reports no plan, so a run shows no stage while it works",
    "API failures are read off the screen: a turn that fails on one (no connection, a usage limit) fires no hook",
    "a branch's own .codex/ (config, mcp servers, rules, hooks) is never loaded: it is taken out of the worktree before codex starts, and no plugin or mcp server of yours starts either, but the project's own",
    "a git commit alone on its line is made by shogun-flow's guard outside codex's sandbox, as claude code's is, so it signs and its hooks run with your rights (in a submodule of the worktree, git -C <path> commit alone, signed the same way but running none of the submodule's hooks); a commit on a line with others runs inside, where signing with a key in ~/.ssh fails",
  ];

  launch(req: LaunchRequest): { files: Record<string, string>; script: string } {
    const forward = (event: string, matcher?: string) => ({ ...(matcher ? { matcher } : {}), command: req.hookCommand(event) });
    const gitDir = gitCommonDir(req.workdir);
    const ownGitDir = worktreeGitDir(req.workdir);
    // The branch's own `.codex/` is not loaded: taken out of the worktree before the session starts, and closed to its file edits.
    hideProjectCodex(req.workdir);
    const closed = closedPaths(req, ["hooks.toml", "permissions.toml", "mcp.json", NOTES_FILE, "launch.sh", "bin/**"], gitDir, ownGitDir, checkedOut(req.workdir));
    closed.write.push(`${req.workdir}/.codex/**`);
    // A run's `shogun-issue` alone on its line the guard runs itself (`--issues`, with the names it reads no body from): Codex's sandbox closes this machine, where the daemon is.
    const issues = req.env.SHOGUN_ISSUES === "1" ? ` --issues --names ${shq(JSON.stringify(SECRET_NAMES))}` : "";
    const hooks = {
      SessionStart: [forward("SessionStart")],
      UserPromptSubmit: [forward("UserPromptSubmit")],
      PreToolUse: [
        // With prompts on, every tool is noted so a permission card can say what is being asked.
        ...(req.permissions === "ask" ? [forward("PreToolUse")] : []),
        // Codex has no file rules: the guard takes Claude Code's, the ones closed to reading for its
        // shell commands, the ones closed to changing for its file edits.
        // A git commit or push alone on its line the guard runs itself, outside the sandbox (`--commit`, with what git is set to for it), as Claude Code runs one: given the time a commit or pre-push hook takes.
        req.readOnly || !gitDir
          ? { matcher: "^Bash$", command: `${req.guardCommand} --closed ${shq(JSON.stringify([...closed.read, ...closed.tools]))}${issues}`, ...(issues ? { timeout: ISSUE_HOOK_TIMEOUT_S } : {}) }
          : { matcher: "^Bash$", command: `${req.guardCommand} --closed ${shq(JSON.stringify([...closed.read, ...closed.tools]))} --commit ${shq(JSON.stringify(hooksPinned(gitDir)))}${issues}`, timeout: COMMIT_HOOK_TIMEOUT_S },
        req.readOnly
          ? { matcher: `^(${FILE_TOOLS})$`, command: `echo 'shogun-flow refused this: this session only reads, it changes no files.' >&2; exit 2` }
          : { matcher: `^(${FILE_TOOLS})$`, command: `${req.guardCommand} --files --closed ${shq(JSON.stringify(closed.write))}` },
        // A second layer under the replaced `mcp_servers`: with no server named, no MCP tool runs.
        ...(Object.keys(req.mcpServers ?? {}).length ? [] : [{ matcher: "^mcp__", command: `echo 'shogun-flow refused this: this project allows no MCP servers.' >&2; exit 2` }]),
      ],
      PostToolUse: [forward("PostToolUse", "^Bash$")],
      PermissionRequest: [forward("PermissionRequest")],
      Stop: [forward("Stop")],
      SessionEnd: [forward("SessionEnd")],
    };
    // Every shell command runs in Codex's sandbox under the profile, with the guard in front of it.
    // Prompts off: nothing asks, what the sandbox refuses fails. Prompts on: a command that needs
    // more asks, each ask a permission card. `--sandbox` is never passed: it would win over the profile.
    const notes = ownerNotes(req.notes);
    const flags = [
      `--ask-for-approval ${req.permissions === "auto" ? "never" : "on-request"}`,
      `-c ${shq(`default_permissions=${toml(PROFILE)}`)}`,
      // The profile's network rules hold only through Codex's proxy.
      `-c ${shq("features.network_proxy=true")}`,
      `-c "$(cat ${shq(`${req.runDir}/permissions.toml`)})"`,
      ...(req.model ? [`--model ${shq(req.model)}`] : []),
      ...(req.effort ? [`-c ${shq(`model_reasoning_effort=${toml(req.effort)}`)}`] : []),
      `--cd ${shq(req.workdir)}`,
      // No plugin; the worktree trusted, or it would open on a question about trusting it; no question about updating Codex.
      ...baseFlags(req.workdir).map(shq),
      `-c "$(cat ${shq(`${req.runDir}/hooks.toml`)})"`,
      // The project's MCP servers, and every other one Codex's layers name turned off (`MCP_BIN`).
      `-c "$mcp"`,
    ];
    const script = [
      "#!/bin/bash",
      `# shogun-flow run ${req.runId}`,
      ...envFileLines(req),
      ...grantLines(req),
      ...defaultLines(req),
      `export ${Object.entries(req.env)
        .map(([k, v]) => `${k}=${shq(v)}`)
        .join(" ")}`,
      `unset ${[...SESSION_MARKERS, ...TMUX_MARKERS].join(" ")}`,
      // An exported OPENAI_API_KEY wins; otherwise one set on the board, read at launch and never written here.
      ...(req.secretCommand ? [`[ -n "\${OPENAI_API_KEY:-}" ] || { k="$(${req.secretCommand("OPENAI_API_KEY")})"; [ -z "$k" ] || export OPENAI_API_KEY="$k"; unset k; }`] : []),
      ...workdirLines(req.workdir),
      `mcp="$(${shq(process.execPath)} ${shq(MCP_BIN)} ${shq(`${req.runDir}/mcp.json`)} -- ${baseFlags(req.workdir).map(shq).join(" ")})"`,
      // The owner's notes come after the prompt, read at the exec like it, from the run's own file.
      req.resume?.sessionId ? `exec codex resume ${flags.join(" ")} ${shq(req.resume.sessionId)} ${shq(req.resume.note ?? RESUMED)}` : `exec codex ${flags.join(" ")} "$(cat ${shq(req.promptFile)}${notes ? `; printf '\\n\\n'; cat ${shq(`${req.runDir}/${NOTES_FILE}`)}` : ""})"`,
      "",
    ].join("\n");
    return { files: { "hooks.toml": `${hooksConfig(hooks)}\n`, "permissions.toml": `${permissionsConfig(req, closed, gitDir, ownGitDir)}\n`, "mcp.json": `${JSON.stringify(req.mcpServers ?? {})}\n`, ...(notes ? { [NOTES_FILE]: `${notes}\n` } : {}) }, script };
  }

  signals(event: string, p: Record<string, unknown>): AgentSignal[] {
    const input = (p.tool_input ?? {}) as Record<string, unknown>;
    switch (event) {
      case "SessionStart":
        return [{ kind: "started", sessionId: typeof p.session_id === "string" ? p.session_id : null }];
      case "UserPromptSubmit":
        return [{ kind: "prompt", text: String(p.prompt ?? "") }];
      case "PreToolUse":
        return [{ kind: "tool", summary: toolSummary(String(p.tool_name ?? "tool"), input) }];
      // The guard ran a git commit or push outside the sandbox (`--commit`) and says how it went.
      case "GuardCommit":
        return [{ kind: "guard-commit", verb: p.verb === "push" ? "push" : "commit", exit: typeof p.exit === "number" ? p.exit : 1, line: typeof p.line === "string" ? p.line.slice(0, 200) : "", ...(typeof p.dir === "string" && p.dir ? { dir: p.dir.slice(0, 200) } : {}) }];
      case "PostToolUse": {
        if (p.tool_name !== "Bash") return [];
        const command = commandOf(input);
        const output: AgentSignal = { kind: "output", text: ClaudeAgent.responseText(p.tool_response), toolUseId: typeof p.tool_use_id === "string" ? p.tool_use_id : null, command, errors: String((p.tool_response as { stderr?: unknown } | null)?.stderr ?? p.stderr ?? "") };
        if (/gh pr (create|view)|git push/.test(command)) {
          const pr = findPr(JSON.stringify(p.tool_response ?? ""));
          return pr ? [output, { kind: "pr", number: pr }] : [output];
        }
        return [output];
      }
      case "PermissionRequest":
        return [{ kind: "permission", message: toolSummary(String(p.tool_name ?? "tool"), input) }];
      case "Stop":
        return [{ kind: "turn-end", message: (typeof p.last_assistant_message === "string" && p.last_assistant_message) || lastAgentMessage(p.transcript_path) }];
      case "SessionEnd":
        return [{ kind: "ended", reason: String(p.reason ?? "") }];
      default:
        return [];
    }
  }

  /** Read at the end of each turn and of the session. */
  usage(p: Record<string, unknown>): SessionUsage | null {
    return p.hook_event_name === "Stop" || p.hook_event_name === "SessionEnd" ? rolloutUsage(p.transcript_path) : null;
  }

  lastMessage(transcriptPath: string): string {
    return lastAgentMessage(transcriptPath);
  }

  selectKeys(index: number): string[] {
    return [...Array<string>(index).fill("Down"), "Enter"];
  }

  cancelKeys(): string[] {
    return ["Escape"];
  }

  /** Codex shows `• Working (12s • esc to interrupt)` while a turn runs. */
  busy(screen: string): boolean {
    return /esc to interrupt/i.test(screen);
  }

  /** Codex ends a turn it could not finish on a line such as `■ stream disconnected before completion: …` or `ERROR: …`. */
  apiError(text: string): string | null {
    const m = [...text.matchAll(/^\s*(?:■\s+|ERROR:\s+)(.+)$/gm)].at(-1);
    return m ? m[1]!.trim().slice(0, 200) : null;
  }

  /** Codex says a usage limit in its own words (`You've hit your usage limit`); best effort, the same lines as Claude Code's. */
  limit(text: string, now: number): AgentLimit | null {
    return readLimit(text, now, "Codex's usage limit");
  }

  /** The models Codex offers on the account, from its models cache (`codexModels`); null when it has none. `home` stands in for the owner's own (tests). */
  models(account: { home?: string } | null): string[] | null {
    return codexModels(account?.home || this.o.home);
  }

  /** The account's windows from `codex app-server` with its `CODEX_HOME`, without a session. */
  rateLimits(account: { home?: string }): Promise<UsageReport | null> {
    return codexRateLimits(account.home || undefined);
  }

  readonly typing = CODEX_TYPING;

  /** Whether Codex loads its config in the checkout with the account's home (`codexReady`), then whether a session there can commit (`codexCommitReady`); why not, else null. */
  async ready(workdir: string, account: { home?: string } | null, o: { mcpServers?: Record<string, McpServer> } = {}): Promise<string | null> {
    const home = account?.home || undefined;
    // As the session will find it: without the branch's own `.codex/`, with no plugin and every MCP server but the project's off.
    hideProjectCodex(workdir);
    const flags = baseFlags(workdir);
    return (await codexReady(workdir, home, { flags })) ?? (await codexServersReady(workdir, home, o.mcpServers ?? {}, flags)) ?? (await codexCommitReady(workdir));
  }

  /** Any answer from the API's host counts. */
  async reachable(): Promise<boolean> {
    try {
      await fetch(process.env.OPENAI_BASE_URL || "https://api.openai.com", { method: "HEAD", signal: AbortSignal.timeout(5_000) });
      return true;
    } catch {
      return false;
    }
  }
}
