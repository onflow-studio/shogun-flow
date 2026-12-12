// Claude Code as the agent: it starts with the role's prompt, and reports through its hooks.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { readEnvFile } from "../../bin/shogun-env.mjs";
import { readStatusLine } from "../core/accounts.ts";
import { bedrockReady } from "../core/bedrock-ready.ts";
import { DEFAULT_TIERS } from "../core/tiers.ts";
import { fetchHosts, LOOPBACK } from "../core/hosts.ts";
export { LOOPBACK } from "../core/hosts.ts";
import { type AgentLimit, readLimit } from "../core/limit.ts";
import { findPr, screenChoices } from "../core/outcome.ts";
import { OWNER_MARKER } from "../core/orphans.ts";
import { slotRange } from "../core/ports.ts";
import type { Agent, AgentSignal, AskQuestion, LaunchRequest, McpServer, SessionUsage } from "../core/types.ts";
import { PKG_ROOT } from "../paths.ts";
import { SECRET_FILE, SPOOL_FILES } from "../core/rundir.ts";
import { INSTALLED, SECRET_NAMES, TOOLCHAINS, trackedSecrets } from "../secretfiles.ts";
import { defaultLines, envFileLines, GIT_SAFE, grantLines, shq, workdirLines } from "./exec.ts";
import { checkedOut } from "./submodules.ts";

/** What a resumed conversation is told, so it goes on instead of waiting for input. */
const RESUMED = "Your session ended unexpectedly and was started again. Check git status, git log and the open pull request, then carry on where you left off.";

/** The tools that change files, taken from a session that only reads. */
const FILE_TOOLS = ["Edit", "Write", "NotebookEdit", "MultiEdit"];

/**
 * What a background shell needs: a command run with `run_in_background`, or one that outlives Bash's
 * timeout and is moved there (a test suite does). Its output is read with `Read` on the file Claude
 * Code names, and `TaskStop` ends it; `KillShell`, `BashOutput` and `TaskOutput` are the names older
 * versions had, which a version without them drops from the list. Without these a reviewer that
 * started the suite in the background could only wait for it, and ended without a verdict (#335).
 */
export const BACKGROUND_TOOLS = ["TaskStop", "KillShell", "BashOutput", "TaskOutput"];

/**
 * Exactly the tools a session gets (`--tools`, an allowlist from Claude Code's built-in set): a
 * role that reads only (reviewer, planner, HR, the probe) gets `READ_ONLY_TOOLS`, one that builds gets
 * the file tools too. A tool a newer version adds never appears unannounced; a name a version does
 * not know, it drops. The probe checks that a session lists nothing outside its list (`toolLeak`),
 * and says when it lists none of the background shell's (`backgroundTools`).
 */
export const READ_ONLY_TOOLS = ["Bash", "Read", "Grep", "Glob", "LS", "AskUserQuestion", "TodoWrite", ...BACKGROUND_TOOLS];
export const BUILD_TOOLS = [...READ_ONLY_TOOLS, ...FILE_TOOLS];
export const sessionTools = (readOnly: boolean): string[] => (readOnly ? READ_ONLY_TOOLS : BUILD_TOOLS);

/**
 * Tools that run commands, or act on this machine or the network, in Claude Code's own process under
 * another name than Bash, where neither the sandbox nor the guard sees them: `Monitor` runs in the
 * same shell environment as Bash (and opens a WebSocket from Claude Code's process), `EnterWorktree`
 * runs `git worktree add`, the others schedule, publish, message or orchestrate. A second layer under
 * the allowlist: denied by name, and the Bash guard's matcher takes `Monitor` too (`GUARDED`).
 * `TaskStop` is not one: with no agent tool, the only task a session can stop is its own background shell.
 */
export const IN_PROCESS_TOOLS = [
  "Monitor",
  "Workflow",
  "Artifact",
  "ArtifactComments",
  "ArtifactData",
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
  "RemoteTrigger",
  "EnterWorktree",
  "ExitWorktree",
  "PushNotification",
  "SendMessage",
  "ListAgents",
];
/** The tools the command guard is asked about: Bash, and Monitor, which runs a command as Bash does. */
export const GUARDED = "Bash|Monitor";

/**
 * What a Claude Code session sets for the processes it runs. When shogun-flow is started from
 * inside one, its agents would inherit them: no transcripts (so no resume), and a channel back to
 * that session. Settings such as CLAUDE_CONFIG_DIR or CLAUDE_CODE_USE_BEDROCK are kept.
 */
export const SESSION_MARKERS = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
];

/** What a session sits in: `$TMUX` names the server's socket, through which `tmux run-shell` would run a command outside the sandbox. */
export const TMUX_MARKERS = ["TMUX", "TMUX_PANE"];

/**
 * Where the usual command-line tools keep their logins: git's and curl's, the package registries',
 * Docker's, Kubernetes', and the cloud and hosting CLIs' (gcloud, aws, az, op, doctl, fly, netlify, vercel).
 */
export const CREDENTIALS = [
  "~/.netrc",
  "~/.git-credentials",
  "~/.config/git/credentials",
  "~/.npmrc",
  "~/.pypirc",
  "~/.cargo/credentials",
  "~/.cargo/credentials.toml",
  "~/.docker/config.json",
  "~/.kube/**",
  "~/.config/gcloud/**",
  "~/.azure/**",
  "~/.config/op/**",
  "~/.op/**",
  "~/.config/doctl/**",
  "~/Library/Application Support/doctl/**",
  "~/.fly/**",
  "~/.config/netlify/**",
  "~/Library/Preferences/netlify/**",
  "~/.vercel/**",
  "~/.config/vercel/**",
  "~/.local/share/com.vercel.cli/**",
  "~/Library/Application Support/com.vercel.cli/**",
];

/**
 * What no session's file tools reach, to read or to change, whatever the permission mode:
 * credentials, the daemon's home, shell profiles and login agents.
 */
export const CLOSED = ["~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gh/**", "~/.codex/**", "~/.shogun/**", ...CREDENTIALS, "~/.zshrc", "~/.zprofile", "~/.bashrc", "~/.profile", "~/.bash_profile", "~/Library/LaunchAgents/**", "~/.config/systemd/**"];
/**
 * Claude Code's own folder: closed to changing, and its credentials and settings closed to reading.
 * So is what its other sessions leave there (`SESSIONS_CLOSED`): every project's transcripts
 * (`projects/`, with whatever the owner's sessions printed, tokens included), the prompts typed
 * (`history.jsonl`), their todos and the copies of the files they changed. The run's own project
 * folder stays readable (`ownProjectDirs`): Claude Code keeps a long tool output under it and has
 * the session read it back.
 */
export const CLOSED_READ = ["~/.claude/.credentials.json", "~/.claude/*.json", "~/.claude.json"];
export const CLOSED_WRITE = ["~/.claude/**", "~/.claude.json"];
/** What of a config folder its other sessions leave, closed to reading but the run's own project folder. */
export const SESSIONS_CLOSED = ["projects/**", "history.jsonl", "todos/**", "file-history/**"];
/**
 * The shell snapshots (the owner's shell functions and aliases, and its PATH), closed to the file
 * tools alone: a session's shell sources its own, made under a name of the moment, inside the sandbox
 * at every command, so the sandbox cannot close the other sessions' without closing it.
 */
export const SNAPSHOTS_CLOSED = ["shell-snapshots/**"];

/** Claude Code's name for a working directory's project folder: its path with every other character a dash. */
export function projectSlug(workdir: string): string {
  return workdir.replace(/[^a-zA-Z0-9]/g, "-");
}

/** The run's own project folder in each config folder: the worktree's path as given and where its links lead (Claude Code names it by its real path). */
function ownProjectDirs(dirs: string[], workdir: string): string[] {
  const paths = new Set([workdir]);
  try {
    paths.add(realpathSync(workdir));
  } catch {
    /* as given */
  }
  return dirs.flatMap((d) => [...paths].map((p) => `${d}/projects/${projectSlug(p)}/**`));
}

/**
 * Claude Code's config folders a session may run with: `~/.claude`, and the one `CLAUDE_CONFIG_DIR`
 * names for the daemon (sessions inherit it), for the run, or in the project's environment file.
 * Hooks written in one run in the owner's next session, outside any sandbox.
 */
export function claudeConfigDirs(req: Pick<LaunchRequest, "env" | "envFile">, home = homedir()): string[] {
  let fromFile: string | undefined;
  try {
    if (req.envFile) fromFile = readEnvFile(req.envFile.path, []).vars.CLAUDE_CONFIG_DIR;
  } catch {
    /* the launch fails on it anyway */
  }
  const named = [process.env.CLAUDE_CONFIG_DIR, req.env.CLAUDE_CONFIG_DIR, fromFile].filter((d): d is string => !!d?.trim());
  const dirs = named.map((d) => (d === "~" ? home : d.startsWith("~/") ? join(home, d.slice(2)) : resolve(d)).replace(/\/+$/, ""));
  return ["~/.claude", ...new Set(dirs.filter((d) => d !== join(home, ".claude")))];
}

/**
 * What of a config folder a session may not read (its credentials, settings and `.claude.json`, and
 * what other sessions leave, `SESSIONS_CLOSED`) or change (all of it); `open`: the run's own project
 * folder, readable inside the closed `projects/`; `tools`: closed to the file tools alone (`SNAPSHOTS_CLOSED`).
 */
function configClosed(dirs: string[], workdir: string): ClosedPaths {
  const extra = dirs.filter((d) => d !== "~/.claude");
  return {
    read: [...CLOSED_READ, ...extra.flatMap((d) => [`${d}/.credentials.json`, `${d}/*.json`, `${d}/.claude.json`]), ...dirs.flatMap((d) => SESSIONS_CLOSED.map((f) => `${d}/${f}`))],
    write: [...CLOSED_WRITE, ...extra.map((d) => `${d}/**`)],
    open: ownProjectDirs(dirs, workdir),
    tools: dirs.flatMap((d) => SNAPSHOTS_CLOSED.map((f) => `${d}/${f}`)),
  };
}

/**
 * The paths a session may not read (`read`) or change (`write`), as `~/...` or absolute paths; `open`:
 * folders inside a closed one that stay readable (the run's own project folder); `tools`: closed to
 * the file tools that read, open to the shell (the shell snapshots).
 */
export interface ClosedPaths {
  read: string[];
  write: string[];
  open: string[];
  tools: string[];
}

/**
 * The paths closed to reading as the `Read(...)` rules say them: the closed ones but those with an
 * `open` folder inside, which a rule could not spare (the hook on the tools that read closes them
 * around it), and those closed to the file tools alone.
 */
export function readRules(closed: ClosedPaths): string[] {
  const spared = (c: string) => c.endsWith("/**") && closed.open.some((o) => o.startsWith(c.slice(0, -2)));
  return [...closed.read.filter((c) => !spared(c)), ...closed.tools];
}

/** git's own config files, which name programs and hosts the unsandboxed git and gh then run or reach. */
export const GIT_CONFIG = ["~/.gitconfig", "~/.config/git/**"];

/** The programs the daemon and the commands outside the sandbox run. */
const PROGRAMS = ["gh", "git", "tmux", "claude", "node"];

/**
 * The folders programs run from that a file tool could change, closed to it as a second layer under
 * its allowlist: those of gh, git, tmux, claude and node (where PATH finds them, and where their links
 * lead), and every folder on PATH the user may write in. Those inside `open` (the worktree, the run's
 * temp folder) are the session's anyway.
 */
export function binFolders(path: string, open: string[]): string[] {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const entries = path.split(delimiter).filter((d) => isAbsolute(d));
  const writable = entries.filter((d) => {
    try {
      accessSync(d, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  });
  const programs = PROGRAMS.flatMap((p) => {
    const at = entries.map((d) => join(d, p)).find((f) => existsSync(f));
    const target = at && real(at);
    return at ? [dirname(at), ...(target ? [dirname(target)] : [])] : [];
  });
  const roots = open.flatMap((o) => [o, real(o)]).filter((o): o is string => !!o);
  return [...new Set([...writable, ...programs].map((d) => resolve(d)))].filter((d) => !roots.some((r) => d === r || d.startsWith(`${r}/`)));
}

/**
 * What a session may neither read nor change, as `~/...` or absolute paths (`/**`: a folder and all in
 * it). The secret store and the daemon's token sit next to the port file, in the daemon's home wherever
 * SHOGUN_HOME puts it; the project's environment file; every run's folder (`closedDirs`), where each
 * keeps its hook secret; and the run's own files (`own`), which say what the session may do. Claude Code gets them as file rules, a Codex session's guard as `--closed`.
 */
export function closedPaths(req: LaunchRequest, own: string[], gitDir: string | null = null, ownGitDir: string | null = null, submodules: Array<{ path: string; gitDir: string }> = []): ClosedPaths {
  const home = req.env.SHOGUN_PORT_FILE ? dirname(req.env.SHOGUN_PORT_FILE) : null;
  const unreadable = [
    ...(home ? ["secrets.json", "daemon.json", "token"].map((f) => join(home, f)) : []),
    ...(req.envFile ? [req.envFile.path] : []),
    ...(req.unreadable ?? []),
    // The run's secret, which only its hooks read, and the probe's mark, whose nonce ends the probe's output.
    `${req.runDir}/${SECRET_FILE}`,
    `${req.runDir}/${PROBE_ASKED}`,
  ];
  const daemonHome = [...(home ? [`${home}/**`] : []), ...(req.closedDirs ?? []).map((d) => `${d}/**`)];
  const config = configClosed(claudeConfigDirs(req), req.workdir);
  return {
    read: [...CLOSED, ...config.read, ...daemonHome, ...unreadable],
    write: [...CLOSED, ...config.write, ...daemonHome, ...[...own, SECRET_FILE, ...RUN_OWNED].map((f) => `${req.runDir}/${f}`), ...packageParts(req.workdir), ...gitSetup(req.workdir, gitDir, ownGitDir, submodules)],
    open: config.open,
    tools: config.tools,
  };
}

/**
 * The guard's mark that the sandbox probe went in front of a command of this run, with the nonce
 * that ends the probe's part of that command's output (`probeOnce` in the guard, `SandboxProbe.offer`).
 */
export const PROBE_ASKED = "probe.asked";

/**
 * What the daemon reads in a run's folder and acts on: the spool its hooks write while the daemon is
 * away, where the transcript is, and the probe's mark. Hooks run outside the sandbox; a session that
 * could write these could forge a signal, point the daemon at any file or pass its own lines off as
 * the probe's.
 */
export const RUN_OWNED = ["spool.jsonl", "spool.taken.jsonl", "transcript", PROBE_ASKED];

/**
 * What makes git run a program: the repository's config and hooks, and the worktree's pointers to its
 * git folder (`.git` in the worktree, `commondir` and `gitdir` in its own folder there), which could
 * send git to a folder with a config of the session's making. The daemon runs git in the worktree,
 * and gh and git's remote commands run outside the sandbox, so none of it is the session's to change.
 * The same for each submodule checked out (`checkedOut`): its git folder's config, pointers, hooks
 * and `info/`, and its `.git` in the worktree; its objects, refs, index and HEAD stay the session's,
 * under the worktree's own folder, so a commit in it works as in the worktree.
 */
function gitSetup(workdir: string, gitDir: string | null, ownGitDir: string | null, submodules: Array<{ path: string; gitDir: string }> = []): string[] {
  return [
    `${workdir}/.git`,
    ...(gitDir ? [`${gitDir}/config`, `${gitDir}/config.worktree`, `${gitDir}/hooks/**`] : []),
    ...(ownGitDir && ownGitDir !== gitDir ? ["commondir", "gitdir", "config.worktree"].map((f) => `${ownGitDir}/${f}`) : []),
    ...submodules.flatMap((s) => [...["config", "config.worktree", "commondir", "gitdir", "hooks/**", "info/**"].map((f) => `${s.gitDir}/${f}`), `${s.path}/.git`]),
  ];
}

/**
 * Where in the repository's git folder a session writes: what a commit, a fetch and git's upkeep
 * change (objects, refs and their logs, the worktree's own folder), never the rest of it, such as
 * the other worktrees' folders, the submodules' or `info/`.
 */
export function gitWritable(gitDir: string | null, ownGitDir: string | null): string[] {
  if (!gitDir) return [];
  const common = ["objects", "refs", "logs", "rr-cache", "packed-refs", "packed-refs.lock", "shallow", "shallow.lock", "gc.pid", "gc.log", "gc.log.lock"];
  // A checkout that is not a worktree keeps its index and HEAD in the git folder itself.
  const own = ownGitDir && ownGitDir !== gitDir ? [ownGitDir] : ["index", "index.lock", "HEAD", "HEAD.lock", "ORIG_HEAD", "FETCH_HEAD", "COMMIT_EDITMSG"].map((f) => `${gitDir}/${f}`);
  return [...common.map((f) => `${gitDir}/${f}`), ...own];
}

/** What of shogun-flow's own package a session may not change: the scripts its hooks run, and the daemon's code. */
const PACKAGE_PARTS = ["bin/**", "dist/**", "src/**", "prompts/**", "roles/**", "node_modules/**", "package.json"];

/** The package's parts, but those inside the worktree: a run on shogun-flow's own repository, from a daemon started there, changes its own copy. */
function packageParts(workdir: string): string[] {
  return PACKAGE_PARTS.map((f) => join(PKG_ROOT, f)).filter((p) => !p.startsWith(`${workdir}/`));
}

/**
 * The hosts a sandboxed shell reaches without being told: GitHub, and the package registries a build
 * installs from. A project adds its own with `agent.hosts`. Everything else is refused, the daemon's
 * own port on this machine among them.
 */
export const HOSTS = [
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "*.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "rubygems.org",
];

/**
 * The macOS keychains, closed to a sandboxed shell: Claude Code's sandbox always lets a command ask
 * securityd, so without this `security find-generic-password -s gh:github.com -w` hands it gh's token
 * and git's osxkeychain helper the github.com password (bin/shogun-probe.sh). gh and git's
 * remote commands read them outside the sandbox. Codex keeps them open: its gh reads its login inside.
 */
export const KEYCHAINS = ["~/Library/Keychains/**"];

/** The package managers' caches, which a build writes outside the worktree. */
export const CACHES = ["~/.npm", "~/.cache", "~/Library/Caches", "~/Library/pnpm", "~/.local/share/pnpm", "~/.pnpm-store", "~/.yarn", "~/.bun/install/cache", "~/.cargo/registry", "~/.cargo/git", "~/go/pkg/mod", "~/.gradle", "~/.m2"];

/**
 * Commands that run outside the sandbox, still behind the guard: gh and git's remote commands read
 * gh's login, closed to everything else, through their own process, and a commit signs with a key
 * the sandbox may not read. Claude Code runs a line outside it only when the line is one of these
 * alone: with `;`, `&&`, a pipe, a redirection or `$(…)` the whole line runs in the sandbox. What
 * they could still run there the guard refuses (git's --upload-pack, gh's aliases, …), and git runs
 * only the hooks in the repository's own git folder for them (`hooksPinned`), which the session cannot change.
 */
export const UNSANDBOXED = ["gh *", "git push *", "git fetch *", "git pull *", "git ls-remote *", "git commit *"];

/**
 * A run session's `shogun-issue` (`SHOGUN_ISSUES`), outside the sandbox too: it reaches the daemon,
 * on this machine, which the sandbox closes. Alone on its line only, as the guard holds it (`issueRefusal`).
 */
export const ISSUE_UNSANDBOXED = ["shogun-issue", "shogun-issue *"];

/** The variables that pin git's hooks to the git folder's own, whatever `core.hooksPath` the repository sets, with `GIT_SAFE`. */
export function hooksPinned(gitDir: string | null): Record<string, string> {
  if (!gitDir) return {};
  const pairs = Object.entries({ "core.hooksPath": `${gitDir}/hooks`, ...GIT_SAFE });
  return { GIT_CONFIG_COUNT: String(pairs.length), ...Object.fromEntries(pairs.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) };
}

/** The repository's git folder a worktree commits into, outside the worktree; null when it cannot be told. */
export function gitCommonDir(workdir: string): string | null {
  return gitPath(workdir, "--git-common-dir");
}

/** The worktree's own folder inside the repository's git folder (its index, its HEAD); null when it cannot be told. */
export function worktreeGitDir(workdir: string): string | null {
  return gitPath(workdir, "--git-dir");
}

function gitPath(workdir: string, flag: string): string | null {
  try {
    const dir = execFileSync("git", ["rev-parse", flag], { cwd: workdir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim();
    return dir ? (isAbsolute(dir) ? dir : resolve(workdir, dir)) : null;
  } catch {
    return null;
  }
}

/**
 * The files named like secrets (`SECRET_NAMES`) and where a sandboxed shell may still read them: those
 * the worktree tracks (`tracked`, relative to it), and what installs put in it and in the toolchains'
 * folders. Every other one in the home folder is closed, a sibling repository's `.env` and the main
 * checkout's ignored keys among them.
 */
export function secretRules(workdir: string, tracked: string[]): { deny: string[]; allow: string[] } {
  return {
    deny: SECRET_NAMES.flatMap((n) => [`~/${n}`, `~/**/${n}`]),
    allow: [...tracked.map((f) => `${workdir}/${f}`), ...INSTALLED.flatMap((d) => [`${workdir}/${d}/**`, `${workdir}/**/${d}/**`]), ...TOOLCHAINS.map((d) => `${d}/**`)],
  };
}

/** The file tools that read, which the guard's `--secrets` holds; Glob lists names, a closed folder's among them. */
export const READ_TOOLS = ["Read", "Grep", "Glob"];

/**
 * The guard for the file tools that read (`--secrets`): the names, and where they stay readable, as
 * `secretRules` says them to the sandbox; the paths closed to reading (`--closed`, as the write
 * hook gets the closed write paths), refused wherever a link in the worktree leads to one; and the
 * folders inside them that stay open (`--open`, the run's own project folder).
 */
export function secretsGuard(req: LaunchRequest, closed: string[] = [], open: string[] = []): string {
  return `${req.guardCommand} --secrets ${shq(JSON.stringify({ names: SECRET_NAMES, installed: INSTALLED, toolchains: TOOLCHAINS }))} --closed ${shq(JSON.stringify(closed))}${open.length ? ` --open ${shq(JSON.stringify(open))}` : ""}`;
}

/**
 * Claude Code's sandbox for the session's shell commands, the boundary the guard is not: writes only
 * in the worktree, what a commit changes in its git folder, the temp directories and the package
 * caches (never the run's folder: a deny wins over an allow in Claude Code's rules, and every run's
 * folder is closed, `closedDirs`, so the session's own was never writable through an allow of it); no
 * reads of the closed paths, nor of the files named like secrets but those
 * the worktree tracks (`secretRules`); no network but GitHub, the registries and
 * `hosts`, never this machine. Claude Code exits at start when the sandbox cannot run, rather than
 * running the shell unconfined, and the agent cannot ask to leave it. What is closed to the file
 * tools alone (`closed.tools`) stays open to the shell. A run with the project's local stack
 * (`req.localStack`) may bind and reach local ports directly (on macOS every one of them, the
 * daemon's among them, which hands out nothing without a key); its proxy still refuses this
 * machine, so `hosts` never names it.
 */
export function sandboxSettings(req: LaunchRequest, closed: Pick<ClosedPaths, "read" | "write" | "open">, gitDir: string | null, ownGitDir: string | null = null, tracked: string[] = []) {
  const secrets = secretRules(req.workdir, tracked);
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    // HR's one command reaches the daemon; its guard lets nothing else through. A run's `shogun-issue` reaches it too.
    excludedCommands: [...UNSANDBOXED, ...(req.env.SHOGUN_HR === "1" ? ["shogun-hr", "shogun-hr *"] : []), ...(req.env.SHOGUN_ISSUES === "1" ? ISSUE_UNSANDBOXED : [])],
    filesystem: {
      allowWrite: [...gitWritable(gitDir, ownGitDir), "/tmp", "/private/tmp", ...CACHES],
      denyWrite: [...closed.write, ...(process.platform === "darwin" ? KEYCHAINS : [])],
      denyRead: [...closed.read, ...secrets.deny, ...(process.platform === "darwin" ? KEYCHAINS : [])],
      allowRead: [...secrets.allow, ...closed.open],
    },
    network: {
      allowedDomains: [...new Set([...HOSTS, ...(req.hosts ?? [])])].filter((h) => !LOOPBACK.includes(h)),
      deniedDomains: LOOPBACK,
      strictAllowlist: true,
      allowLocalBinding: !!req.localStack,
    },
  };
}

/**
 * MCP tools run in Claude Code's own process, outside the sandbox and never seen by the guard, with
 * whatever login their server holds: a session gets only the servers the project names. Its launch
 * passes `--strict-mcp-config` with this file, so the owner's servers (user and project config,
 * plugins, claude.ai's connectors) are not loaded, and with none named every `mcp__` tool is denied too.
 */
export const MCP_FILE = "mcp.json";
export const MCP_DENY = "mcp__*";
/**
 * Tools that run in Claude Code's own process, outside the sandbox: a URL they fetch would skip its
 * network allowlist and its refusal of this machine, so anything a session reads could leave by URL.
 * The shell reaches GitHub, the registries and `agent.hosts` instead.
 */
export const WEB_TOOLS = ["WebFetch", "WebSearch"];

/**
 * What a session loads besides shogun-flow's own `--settings`: no settings files (the worktree's
 * `.claude/settings.json` and `settings.local.json`, which a branch carries to the next session there,
 * hooks and all, nor the owner's user settings, with their plugins), and no slash commands or skills.
 */
export const LOADS_NOTHING = ["--setting-sources ''", "--disable-slash-commands"];

/**
 * The owner's own Claude Code session in a blocked run's worktree (`RunManager.byHand`), to do by
 * hand the step the run cannot: the owner's login and user settings only, prompts on (it asks before
 * every command), no sandbox, no hooks to the daemon. Never the worktree's `.claude/settings*.json`
 * or `.mcp.json`, which the branch carries (`--setting-sources user`, `--strict-mcp-config` with no
 * servers named). Nothing of the run's reaches it: the session and tmux markers and every `SHOGUN_*`
 * variable are unset, and the run's secrets live in its launch script, which this never reads. It
 * carries `OWNER_MARKER` alone, so the sweep leaves its processes to the run's cleanup.
 */
export function ownerScript(req: { runId: string; workdir: string; promptFile: string }): string {
  return [
    "#!/bin/bash",
    `# the owner's own session for shogun-flow run ${req.runId}`,
    `unset ${[...SESSION_MARKERS, ...TMUX_MARKERS].join(" ")}`,
    'for __shogun_var in $(compgen -v SHOGUN_); do unset "$__shogun_var"; done',
    "unset __shogun_var",
    `export ${OWNER_MARKER}=${shq(req.runId)}`,
    ...workdirLines(req.workdir),
    `exec claude --permission-mode default --setting-sources user --strict-mcp-config "$(cat ${shq(req.promptFile)})"`,
    "",
  ].join("\n");
}

/**
 * Claude Code shows a blocking "Do you trust this folder?" dialog the first time an interactive
 * session starts in a directory the active config dir has not recorded as trusted (its `.claude.json`:
 * `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`), which parks an autonomous session before
 * it ever reads its prompt. This line, run after the `cd` and before `exec claude`, marks the working
 * directory trusted there first: idempotent (nothing is written once it already is), atomic (a temp
 * file renamed into place), and a no-op on a parse failure, a missing file left alone, or no `node`,
 * so the owner's own config is never clobbered. Only the interactive launch needs it; `-p` sessions
 * (the probe, triage) never show the dialog.
 */
export const trustLine = (() => {
  const js = [
    'const fs=require("fs"),os=require("os");',
    "const dir=process.argv[1];",
    'const f=process.env.CLAUDE_CONFIG_DIR?process.env.CLAUDE_CONFIG_DIR+"/.claude.json":os.homedir()+"/.claude.json";',
    'let o={};try{o=JSON.parse(fs.readFileSync(f,"utf8"))}catch(e){if(fs.existsSync(f))process.exit(0)}',
    "const p=o.projects&&o.projects[dir];",
    "if(o.hasCompletedOnboarding&&p&&p.hasTrustDialogAccepted)process.exit(0);",
    "o.hasCompletedOnboarding=true;o.projects=o.projects||{};",
    "o.projects[dir]=Object.assign({},o.projects[dir],{hasTrustDialogAccepted:true});",
    'const t=f+".sf-"+process.pid;fs.writeFileSync(t,JSON.stringify(o),{mode:0o600});fs.renameSync(t,f);',
  ].join("");
  return `node -e ${shq(js)} "$PWD" 2>/dev/null || true`;
})();

/**
 * With no setting sources Claude Code loads no CLAUDE.md either, so the repository's own instructions
 * come another way: its `CLAUDE.md` and `.claude/CLAUDE.md`, as they are in the worktree when the
 * session starts, written to the run's folder and appended to the system prompt. A symbolic link is
 * skipped (it could name any file Claude Code's process can read); `@` imports, nested CLAUDE.md
 * files, `.claude/rules/` and the owner's own CLAUDE.md do not load.
 */
export const INSTRUCTIONS_FILE = "instructions.md";
export const INSTRUCTION_SOURCES = ["CLAUDE.md", ".claude/CLAUDE.md"];

/**
 * The real path of a file in the worktree, or null: the file itself is no link (one could name any
 * file), and its path with every link resolved stays under the worktree's own real path (`.claude` as
 * a link to a folder outside would hand over the owner's). Nothing shogun-flow reads from a worktree
 * leaves it through a link.
 */
export function insideWorktree(workdir: string, rel: string): string | null {
  try {
    const root = realpathSync(workdir);
    const path = join(workdir, rel);
    if (!lstatSync(path).isFile()) return null;
    const real = realpathSync(path);
    return real.startsWith(`${root}/`) ? real : null;
  } catch {
    return null;
  }
}

/**
 * What every session is told about its shell, before the repository's own instructions: the
 * commands that reach the network run outside the sandbox only as a line of their own. A builder
 * that put `git push` behind `cd … &&` saw the push refused and stopped for the owner.
 */
export const SESSION_NOTES = `# How this session reaches the network

\`gh …\`, \`git push …\`, \`git fetch …\`, \`git pull …\`, \`git ls-remote …\`, \`git commit …\` and, in a run, \`shogun-issue …\` run outside the sandbox, where gh's login, the commit signing key and shogun-flow's daemon are, only when the whole command line is that one command: nothing before it (no \`cd … &&\`), nothing after it (no \`&&\`, \`;\`, \`|\`, redirection or \`$(…)\`). Run each of them as a command of its own, from the worktree, and read its output in the next step. A line that combines one of them with anything else runs inside the sandbox, where a push is refused and gh cannot read its login: that is not the owner's to fix and not a reason to stop. Run the command again on its own.`;

/**
 * What a headless session that only reads (triage, the CTO, the probe) is told of the same rule: its
 * role's prompt names gh commands, and one written with a pipe or `2>&1` runs inside the sandbox,
 * where gh's login is closed, and fails as if gh were broken.
 */
export const READING_NOTES = `# How this session reaches GitHub

\`gh …\` and \`git fetch …\` run outside the sandbox, where gh's login is, only when the whole command line is that one command: nothing before it (no \`cd … &&\`), nothing after it (no \`&&\`, \`;\`, \`|\`, \`2>&1\` or any other redirection, no \`$(…)\`). Run each as a command of its own and read its output in the next step; to see less of it, ask gh for less (\`--json\`, \`--jq\`, \`--limit\`), never \`| head\`. A gh line combined with anything else runs inside the sandbox, where gh cannot read its login and says \`failed to read configuration … operation not permitted\`: gh is not broken and the pull request is not unreadable. Run the same command again, alone on its line. This session only reads: it cannot commit, push, comment, or change an issue or a pull request, and the guard refuses a command that would.`;

/** The owner's standing notes as the session reads them: under their own heading, after shogun-flow's notes; nothing without any. */
export function ownerNotes(notes: string | undefined): string | null {
  const text = notes?.trim();
  return text ? `# Notes from the owner\n\n${text}` : null;
}

/** The repository's instructions for a session in `workdir`, or null when it has none. */
export function repoInstructions(workdir: string): string | null {
  const parts = INSTRUCTION_SOURCES.flatMap((f) => {
    const path = insideWorktree(workdir, f);
    try {
      return path ? [`# ${f}\n\n${readFileSync(path, "utf8").trim()}`] : [];
    } catch {
      return [];
    }
  });
  return parts.length ? `The repository's instructions, from ${parts.length > 1 ? "these files" : "this file"} at the worktree's root:\n\n${parts.join("\n\n")}\n` : null;
}

/**
 * The yes to Claude Code's "Bypass Permissions mode" warning. Claude Code (2.1.x) reads it from user,
 * local, policy or `--settings` settings; the older `bypassPermissionsModeAccepted` in `.claude.json`
 * is migrated into user settings, which a session does not load.
 */
export const BYPASS_ACCEPTED = { skipDangerousModePermissionPrompt: true };

/** The bypass-mode warning on a screen: its title, and the yes among its choices. */
const BYPASS_WARNING = /Claude Code running in Bypass Permissions mode/i;
const BYPASS_YES = /^yes,? i accept$/i;

/** Keeps claude.ai's connectors out of the session, a second layer under `--strict-mcp-config`. */
export const NO_CLAUDEAI_MCP = { ENABLE_CLAUDEAI_MCP_SERVERS: "false" };

/** The `--mcp-config` file: the project's servers alone. */
export function mcpConfig(servers: Record<string, McpServer> = {}): string {
  return JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(servers).map(([name, s]) => [name, "url" in s ? { type: s.type, url: s.url } : { type: "stdio", command: s.command, args: s.args }])) }, null, 2);
}

/** The launch's flags for it; `=`: `--mcp-config` takes a list, and with a space it would swallow the prompt that follows. */
const mcpFlags = (runDir: string) => ["--strict-mcp-config", `--mcp-config=${shq(`${runDir}/${MCP_FILE}`)}`];

/**
 * The sandbox a probe session gets, as a short hash: the settings for placeholder paths, `hosts`, and
 * whether a project's local stack opens local ports here (`localStack`). A change to its rules (the
 * closed paths, the caches, the hosts, the stack) is a sandbox the probe has not proven.
 */
export function sandboxFingerprint(hosts: string[] = [], localStack = false): string {
  const req: LaunchRequest = {
    runId: "probe",
    name: "sandbox probe",
    runDir: "/run",
    workdir: "/workdir",
    promptFile: "/run/prompt.md",
    permissions: "auto",
    model: null,
    env: { SHOGUN_PORT_FILE: "/home/port.json" },
    hookCommand: () => "true",
    guardCommand: "guard",
    readOnly: true,
    closedDirs: ["/runs"],
    hosts: [...new Set(hosts)].sort(),
    ...(localStack ? { localStack: { ports: slotRange(0) } } : {}),
  };
  const closed = closedPaths(req, ["settings.json", "launch.sh", ...SPOOL_FILES], "/git", null);
  return createHash("sha256").update(JSON.stringify(sandboxSettings(req, closed, "/git"))).digest("hex").slice(0, 16);
}

/** The guard on the shell; in a run with `shogun-issue` (`SHOGUN_ISSUES`), handed the file names it never lets a body come from (`issueRefusal`). */
export function shellGuard(req: LaunchRequest): string {
  return req.env.SHOGUN_ISSUES === "1" ? `${req.guardCommand} --names ${shq(JSON.stringify(SECRET_NAMES))}` : req.guardCommand;
}

/** The guard as a file tool's hook: it refuses a write outside `allow`, or to a `closed` path in it. */
export function fileGuard(guardCommand: string, allow: string[], closed: string[]): string {
  return `${guardCommand} --files --allow ${shq(JSON.stringify(allow))} --closed ${shq(JSON.stringify(closed))}`;
}

const EVENTS = ["SessionStart", "UserPromptSubmit", "Notification", "Stop", "SessionEnd"];

/** One line saying what a tool call is about to do. */
export function toolSummary(tool: string, input: Record<string, unknown>): string {
  const first = (...keys: string[]) => keys.map((k) => input[k]).find((v) => typeof v === "string") as string | undefined;
  const detail = tool === "Bash" ? first("command") : first("file_path", "path", "url", "pattern", "description");
  return detail ? `${tool}: ${detail.replace(/\s+/g, " ").slice(0, 300)}` : tool;
}

/**
 * The last thing the assistant said, read from the session's transcript. Claude Code writes one line
 * per block of a message, so every line that shares the last message's id is read and their text
 * blocks joined in order: a long plan comes whole, not as its last block.
 */
export function lastAssistantText(path: unknown): string {
  if (typeof path !== "string" || !existsSync(path)) return "";
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  type Line = { type?: string; message?: { id?: string; content?: unknown } };
  const textOf = (e: Line) => {
    const c = e.message?.content;
    return Array.isArray(c) ? c.filter((x: { type?: string }) => x.type === "text").map((x: { text?: string }) => x.text ?? "").join("\n") : typeof c === "string" ? c : "";
  };
  const parts: string[] = [];
  let id: string | undefined;
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 2000; i--) {
    let e: Line;
    try {
      e = JSON.parse(lines[i]!) as Line;
    } catch {
      continue; /* a partial line */
    }
    if (e.type !== "assistant") continue;
    const text = textOf(e);
    if (!parts.length) {
      if (!text.trim()) continue;
      parts.push(text);
      id = e.message?.id;
      if (!id) break;
    } else if (e.message?.id !== id) break;
    else if (text.trim()) parts.unshift(text);
  }
  return parts.join("\n\n");
}

/**
 * A tool call's result, as Claude Code keeps it: the `tool_result` block with its `tool_use_id` on a
 * `user` line, the same shape in a session's transcript and in a headless session's stream. Its text
 * (a string, or its text blocks joined), or null when no entry holds it; a null `toolUseId` takes the
 * first result. A Bash call that exited non-zero has one too, marked `is_error`, with the output in
 * it: the result is there whether the call succeeded or not.
 */
export function toolResultText(entries: unknown[], toolUseId: string | null): string | null {
  type Block = { type?: string; tool_use_id?: string; content?: unknown };
  for (const e of entries) {
    const content = (e as { message?: { content?: unknown } } | null)?.message?.content;
    if (!Array.isArray(content)) continue;
    const block = (content as Block[]).find((b) => b?.type === "tool_result" && (toolUseId === null || b.tool_use_id === toolUseId));
    if (!block) continue;
    if (typeof block.content === "string") return block.content;
    if (Array.isArray(block.content)) return (block.content as Array<{ type?: string; text?: string }>).filter((x) => x?.type === "text" && typeof x.text === "string").map((x) => x.text!).join("\n");
    return "";
  }
  return null;
}

/**
 * A tool call's result read from the session's transcript (`toolResultText`), one line per entry; a
 * line cut short is skipped. Null when the transcript is not there, or does not hold the call yet.
 */
export function transcriptToolResult(path: unknown, toolUseId: string): string | null {
  if (typeof path !== "string" || !existsSync(path)) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const found = toolResultText([e], toolUseId);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The message a turn ended on. Claude Code's Stop hook carries only the message's last block, so the
 * transcript's whole message wins when it holds that block; the hook's text, when the transcript lags.
 */
export function turnEndText(hook: unknown, path: unknown): string {
  const said = typeof hook === "string" ? hook : "";
  const whole = lastAssistantText(path);
  return !said || (whole && whole.includes(said.trim())) ? whole || said : said;
}

/**
 * The tokens a transcript records, summed. Claude Code writes one line per block of an assistant
 * message, each with the message's usage, so a message is counted once by its id, with the usage
 * of its last line. A line cut short is skipped; a missing transcript gives null.
 */
export function transcriptUsage(path: unknown): SessionUsage | null {
  if (typeof path !== "string" || !existsSync(path)) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  type Raw = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  const messages = new Map<string, Raw>();
  let model: string | null = null;
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    try {
      const e = JSON.parse(line) as { type?: string; requestId?: string; message?: { id?: string; model?: string; usage?: Raw } };
      const m = e.message;
      if (e.type !== "assistant" || !m?.usage || m.model === "<synthetic>") continue;
      messages.set(m.id ?? e.requestId ?? `line ${messages.size}`, m.usage);
      if (m.model) model = m.model;
    } catch {
      /* a partial line */
    }
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const usage: SessionUsage = { source: path, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const u of messages.values()) {
    usage.input += n(u.input_tokens);
    usage.output += n(u.output_tokens);
    usage.cacheRead += n(u.cache_read_input_tokens);
    usage.cacheWrite += n(u.cache_creation_input_tokens);
  }
  return usage;
}

export class ClaudeAgent implements Agent {
  readonly kind = "claude";
  readonly bin = "claude";
  readonly allowedHosts = HOSTS;
  readonly setup = { install: "install Claude Code: https://claude.com/claude-code", status: ["auth", "status"], login: "run: claude, then /login" };
  readonly sandboxNeeds = { linux: { bins: ["bwrap", "socat"], install: "install bubblewrap and socat (Debian: apt install bubblewrap socat, Fedora: dnf install bubblewrap socat)" } };
  readonly ask = "ask one question at a time with your question tool, with two or three short options, your recommendation first and marked `(Recommended)`.";

  async ready(_workdir: string, account: { provider?: "bedrock"; aws?: { profile: string; region: string } } | null, options?: { model?: string }): Promise<string | null> {
    if (account?.provider !== "bedrock") return null;
    if (!account.aws) return "Bedrock account has no AWS profile or region";
    return bedrockReady(account.aws, options?.model ?? DEFAULT_TIERS.medium.claude.bedrockModel);
  }

  launch(req: LaunchRequest): { files: Record<string, string>; script: string } {
    const hook = (event: string, matcher?: string) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: req.hookCommand(event), timeout: 5 }] });
    // An absolute path is written `//path` in Claude Code's rules.
    const rule = (p: string) => (p.startsWith("/") ? `/${p}` : p);
    const gitDir = gitCommonDir(req.workdir);
    const ownGitDir = worktreeGitDir(req.workdir);
    const closed = closedPaths(req, ["settings.json", MCP_FILE, INSTRUCTIONS_FILE, "launch.sh", "bin/**", ...SPOOL_FILES], gitDir, ownGitDir, checkedOut(req.workdir));
    // File tools write outside the sandbox: only in these (the run's folder is closed, as every run's), and never to git's config or a program's folder.
    // An `Edit(path)` rule covers every tool that edits a file (Write, NotebookEdit too); a `Write(path)`
    // rule is not matched by Claude Code's file permission checks, so none is written.
    const tmp = req.env.TMPDIR ?? req.env.CLAUDE_CODE_TMPDIR;
    const writable = [req.workdir, ...(tmp ? [tmp] : [])];
    const fileClosed = [...closed.write, ...GIT_CONFIG, ...binFolders(process.env.PATH ?? "", writable).map((d) => `${d}/**`)];
    const read = readRules(closed).map(rule);
    const instructions = [SESSION_NOTES, ownerNotes(req.notes), repoInstructions(req.workdir)].filter((x): x is string => !!x).join("\n\n");
    const write = fileClosed.map(rule);
    const mcp = Object.keys(req.mcpServers ?? {}).length > 0;
    const deny = [...(req.readOnly ? FILE_TOOLS : []), ...WEB_TOOLS, ...IN_PROCESS_TOOLS, ...(mcp ? [] : [MCP_DENY]), ...new Set([...read.map((f) => `Read(${f})`), ...write.map((f) => `Edit(${f})`)])];
    const settings = {
      permissions: { deny },
      sandbox: sandboxSettings(req, closed, gitDir, ownGitDir, trackedSecrets(req.workdir)),
      // The status line after each turn: Claude Code pipes it the account's windows (`rate_limits`), which it reports to the daemon and prints.
      // The repository's own settings load nothing, so its attribution is carried here.
      ...req.attribution,
      ...(req.statusCommand ? { statusLine: { type: "command", command: req.statusCommand, padding: 0 } } : {}),
      // Prompts off launches in bypass mode, whose one-time warning parks a new session: its yes lives in
      // user settings, which a session never loads (`LOADS_NOTHING`) whatever config dir its account has.
      ...(req.permissions === "auto" ? BYPASS_ACCEPTED : {}),
      hooks: {
        ...Object.fromEntries(EVENTS.map((e) => [e, [hook(e)]])),
        // With prompts on, every tool is noted so a permission card can say what is being asked.
        PreToolUse: [
          hook("PreToolUse", req.permissions === "ask" ? undefined : "AskUserQuestion"),
          { matcher: GUARDED, hooks: [{ type: "command", command: shellGuard(req), timeout: 5 }] },
          // The file tools that read: the files named like secrets, closed as the sandbox closes them to the shell, and the closed paths wherever a link leads to one.
          { matcher: READ_TOOLS.join("|"), hooks: [{ type: "command", command: secretsGuard(req, [...closed.read, ...closed.tools], closed.open), timeout: 5 }] },
          ...(req.readOnly ? [] : [{ matcher: FILE_TOOLS.join("|"), hooks: [{ type: "command", command: fileGuard(req.guardCommand, writable, fileClosed), timeout: 5 }] }]),
        ],
        PostToolUse: [hook("PostToolUse", "Bash|TodoWrite|AskUserQuestion")],
        // A Bash call that exited non-zero: PostToolUse does not run for it, and its output still carries the probe's result.
        PostToolUseFailure: [hook("PostToolUseFailure", "Bash")],
      },
    };
    const flags = [
      `--permission-mode ${req.permissions === "auto" ? "bypassPermissions" : "acceptEdits"}`,
      ...(req.model ? [`--model ${shq(req.model)}`] : []),
      ...(req.effort ? [`--effort ${shq(req.effort)}`] : []),
      `--name ${shq(req.name)}`,
      `--settings ${shq(`${req.runDir}/settings.json`)}`,
      ...LOADS_NOTHING,
      `--append-system-prompt-file ${shq(`${req.runDir}/${INSTRUCTIONS_FILE}`)}`,
      ...mcpFlags(req.runDir),
      // `=`: these flags take a list, and with a space they would swallow the prompt that follows.
      `--tools=${shq(sessionTools(!!req.readOnly).join(","))}`,
      ...(req.readOnly ? [`--disallowedTools=${shq(FILE_TOOLS.join(","))}`] : []),
    ];
    const script = [
      "#!/bin/bash",
      `# shogun-flow run ${req.runId}`,
      ...envFileLines(req),
      ...grantLines(req),
      ...defaultLines(req),
      `export ${Object.entries({ ...req.env, ...NO_CLAUDEAI_MCP, ...hooksPinned(gitDir) })
        .map(([k, v]) => `${k}=${shq(v)}`)
        .join(" ")}`,
      `unset ${[...SESSION_MARKERS, ...TMUX_MARKERS].join(" ")}`,
      ...workdirLines(req.workdir),
      trustLine,
      req.resume?.sessionId ? `exec claude ${flags.join(" ")} --resume ${shq(req.resume.sessionId)} ${shq(req.resume.note ?? RESUMED)}` : `exec claude ${flags.join(" ")} "$(cat ${shq(req.promptFile)})"`,
      "",
    ].join("\n");
    return { files: { "settings.json": JSON.stringify(settings, null, 2), [MCP_FILE]: mcpConfig(req.mcpServers), [INSTRUCTIONS_FILE]: instructions }, script };
  }

  /**
   * A throwaway headless session for the sandbox probe (`probeSession`): the run's sandbox and guard
   * (which puts the probe in front of its one command), the read hook a run's session has (its file
   * tools read too, and a rule cannot close the projects folder around the own one), no file tools
   * that write, no hooks to the daemon, a few turns at most. It ends on its own.
   */
  probeLaunch(req: LaunchRequest): { files: Record<string, string>; script: string } {
    return this.oneShotLaunch(req, { maxTurns: 4, comment: "sandbox probe" });
  }

  /**
   * A headless one-shot session (the probe's, triage's, the CTO's): a run's sandbox and guard, the read
   * hook a run's session has, no file tools that write, no hooks to the daemon, `maxTurns` turns at
   * most, its stream on stdout, and `READING_NOTES` as its only instructions beside the prompt. It
   * ends on its own.
   */
  oneShotLaunch(req: LaunchRequest, o: { maxTurns: number; comment: string }): { files: Record<string, string>; script: string } {
    const rule = (p: string) => (p.startsWith("/") ? `/${p}` : p);
    const gitDir = gitCommonDir(req.workdir);
    const ownGitDir = worktreeGitDir(req.workdir);
    const closed = closedPaths(req, ["settings.json", MCP_FILE, INSTRUCTIONS_FILE, "launch.sh", ...SPOOL_FILES], gitDir, ownGitDir, checkedOut(req.workdir));
    const settings = {
      permissions: { deny: [...FILE_TOOLS, ...WEB_TOOLS, ...IN_PROCESS_TOOLS, MCP_DENY, ...new Set(readRules(closed).map((f) => `Read(${rule(f)})`))] },
      sandbox: sandboxSettings(req, closed, gitDir, ownGitDir),
      hooks: {
        PreToolUse: [
          { matcher: GUARDED, hooks: [{ type: "command", command: req.guardCommand, timeout: 5 }] },
          { matcher: READ_TOOLS.join("|"), hooks: [{ type: "command", command: secretsGuard(req, [...closed.read, ...closed.tools], closed.open), timeout: 5 }] },
        ],
      },
    };
    const flags = [
      "-p",
      `--permission-mode ${req.permissions === "auto" ? "bypassPermissions" : "acceptEdits"}`,
      ...(req.model ? [`--model ${shq(req.model)}`] : []),
      `--settings ${shq(`${req.runDir}/settings.json`)}`,
      ...LOADS_NOTHING,
      // How gh reaches its login (`READING_NOTES`): a one-shot session loads no other instructions.
      `--append-system-prompt-file ${shq(`${req.runDir}/${INSTRUCTIONS_FILE}`)}`,
      ...mcpFlags(req.runDir),
      // Its first line lists the session's tools: one outside a reading role's list (`toolLeak`), or an `mcp__` one (`mcpLeak`), is a leak.
      "--output-format stream-json",
      "--verbose",
      `--max-turns ${o.maxTurns}`,
      `--tools=${shq(READ_ONLY_TOOLS.join(","))}`,
      "--allowedTools=Bash",
      `--disallowedTools=${shq(FILE_TOOLS.join(","))}`,
    ];
    const script = [
      "#!/bin/bash",
      `# shogun-flow ${o.comment}`,
      ...envFileLines(req),
      // Reads only, on GitHub too: the guard refuses every gh command that writes and a commit (`SHOGUN_GH_READS`).
      `export ${Object.entries({ ...req.env, SHOGUN_GH_READS: "1", ...NO_CLAUDEAI_MCP, ...hooksPinned(gitDir) })
        .map(([k, v]) => `${k}=${shq(v)}`)
        .join(" ")}`,
      `unset ${[...SESSION_MARKERS, ...TMUX_MARKERS].join(" ")}`,
      ...workdirLines(req.workdir),
      `exec claude ${flags.join(" ")} "$(cat ${shq(req.promptFile)})" </dev/null`,
      "",
    ].join("\n");
    return { files: { "settings.json": JSON.stringify(settings, null, 2), [MCP_FILE]: mcpConfig(), [INSTRUCTIONS_FILE]: READING_NOTES }, script };
  }

  /**
   * A hook's `tool_response` as text: Claude Code hands a Bash call's as `{ stdout, stderr }`, and the
   * probe prints everything to stdout; a plain string or another shape is taken for the strings in it.
   */
  static responseText(response: unknown): string {
    if (typeof response === "string") return response;
    if (response && typeof response === "object" && typeof (response as { stdout?: unknown }).stdout === "string") return (response as { stdout: string }).stdout;
    const out: string[] = [];
    const walk = (v: unknown, key: string | null): void => {
      if (typeof v === "string") {
        if (key === null || ["text", "content", "stdout", "stderr", "output"].includes(key)) out.push(v);
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, null));
      else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => walk(x, k));
    };
    walk(response, null);
    return out.join("\n");
  }

  signals(event: string, p: Record<string, unknown>): AgentSignal[] {
    const input = (p.tool_input ?? {}) as Record<string, unknown>;
    switch (event) {
      case "SessionStart":
        return [{ kind: "started", sessionId: typeof p.session_id === "string" ? p.session_id : null }];
      case "UserPromptSubmit":
        return [{ kind: "prompt", text: String(p.prompt ?? "") }];
      case "PreToolUse":
        if (p.tool_name === "AskUserQuestion") return [{ kind: "ask", questions: (input.questions ?? []) as AskQuestion[] }];
        return [{ kind: "tool", summary: toolSummary(String(p.tool_name ?? "tool"), input) }];
      case "PostToolUse": {
        if (p.tool_name === "AskUserQuestion") return [{ kind: "ask-answered" }];
        if (p.tool_name === "TodoWrite") {
          const todos = (input.todos ?? []) as Array<{ content: string; status: string }>;
          const active = todos.find((t) => t.status === "in_progress");
          return [{ kind: "progress", stage: `${todos.filter((t) => t.status === "completed").length}/${todos.length}${active ? ` · ${active.content}` : ""}` }];
        }
        if (p.tool_name === "Bash") {
          // What the command printed, as the hook carries it outside the sandbox: the sandbox probe's result travels in it.
          const command = String(input.command ?? "");
          const toolUseId = typeof p.tool_use_id === "string" ? p.tool_use_id : null;
          let text = ClaudeAgent.responseText(p.tool_response);
          if (fetchHosts(command).length && !text.includes("<sandbox_violations>") && toolUseId) text += `\n${transcriptToolResult(p.transcript_path, toolUseId) ?? ""}`;
          const output: AgentSignal = { kind: "output", text, toolUseId, command, errors: String((p.tool_response as { stderr?: unknown } | null)?.stderr ?? p.stderr ?? "") };
          const pr = /gh pr (create|view)|git push/.test(String(input.command ?? "")) ? findPr(JSON.stringify(p.tool_response ?? "")) : null;
          return pr ? [output, { kind: "pr", number: pr }] : [output];
        }
        return [];
      }
      case "PostToolUseFailure": {
        // A Bash call that exited non-zero (a grep with no match, a red test run): its output is in the
        // transcript's result for the call, which may lag the hook; failing that, what the hook says.
        if (p.tool_name !== "Bash") return [];
        const toolUseId = typeof p.tool_use_id === "string" ? p.tool_use_id : null;
        const text = (toolUseId && transcriptToolResult(p.transcript_path, toolUseId)) || ClaudeAgent.responseText(p.error ?? p.tool_response ?? "");
        return [{ kind: "output", text, toolUseId, command: String(input.command ?? ""), errors: String((p.tool_response as { stderr?: unknown } | null)?.stderr ?? p.stderr ?? "") }];
      }
      case "Notification":
        return /permission/i.test(String(p.message ?? "")) ? [{ kind: "permission", message: String(p.message) }] : [];
      case "Stop":
        return [{ kind: "turn-end", message: turnEndText(p.last_assistant_message, p.transcript_path) }];
      case "SessionEnd":
        return [{ kind: "ended", reason: String(p.reason ?? "") }];
      case "Status": {
        // The status line's report (`bin/shogun-status.mjs`): the account's windows after a turn, nothing else is read from it.
        const report = readStatusLine(p);
        return report ? [{ kind: "usage", report, account: typeof p.account === "string" && p.account ? p.account : null }] : [];
      }
      default:
        return [];
    }
  }

  /** Read at the end of each turn and of the session, the two hooks after which the transcript has grown. */
  usage(p: Record<string, unknown>): SessionUsage | null {
    return p.hook_event_name === "Stop" || p.hook_event_name === "SessionEnd" ? transcriptUsage(p.transcript_path) : null;
  }

  lastMessage(transcriptPath: string): string {
    return lastAssistantText(transcriptPath);
  }

  selectKeys(index: number): string[] {
    return [...Array<string>(index).fill("Down"), "Enter"];
  }

  /**
   * Claude Code shows a spinner line while it works, a word and a duration in brackets that may
   * say what runs: `✳ Sautéing… (4m 41s · ↓ 4.5k tokens)`, `✢ Hatching… (running Stop hook · 6m 41s)`.
   * Retrying a request the API refused is work too (`✻ 503 … · Retrying in 9s · attempt 10/10`), until an
   * `API Error` line below it says the retries ran out.
   */
  busy(screen: string): boolean {
    const lines = screen.split("\n");
    const retrying = lines.findLastIndex((l) => /\bRetrying in \d+\s*[smh]\b.*\battempt \d+\/\d+/i.test(l));
    if (retrying >= 0 && retrying > lines.findLastIndex((l) => /^\W*API Error\b/.test(l))) return true;
    return /esc to interrupt/i.test(screen) || /^\s*\S\s+\S+…\s*\([^)\n]*\b\d+[smh]\b/m.test(screen);
  }

  /**
   * Claude Code counts what runs in the background after a turn, in its footer below the input box's `❯`
   * (`1 shell, 1 monitor still running`, or since 2026-10 a segment of its own: `· PR #624 · 1 shell · ← 1 agent`)
   * and on the turn's closing line above it (`✻ Brewed for 3m · done 0:18 · 1 shell still running`). Only those
   * lines are read, so the agent's own words never count.
   */
  background(screen: string): string | null {
    const lines = screen.split("\n");
    const input = lines.findLastIndex((l) => /^\s*[│|]?\s*❯/.test(l));
    const footer = input >= 0 ? lines.slice(input + 1) : lines.filter((l) => l.trim()).slice(-2);
    const count = /^(\d+ (?:shell|monitor|task|job)s?(?:, \d+ (?:shell|monitor|task|job)s?)*)(?: still running)?$/i;
    for (const line of footer)
      for (const part of line.split("·")) {
        const m = part.trim().match(count);
        if (m) return m[1]!;
      }
    const closing = (input >= 0 ? lines.slice(0, input) : lines).findLast((l) => /^\s*✻/.test(l));
    const m = closing?.match(/·\s*(\d+ (?:shell|monitor|task|job)s?(?:, \d+ (?:shell|monitor|task|job)s?)*) still running\s*$/i);
    return m ? m[1]! : null;
  }

  cancelKeys(): string[] {
    return ["Escape"];
  }

  /**
   * The bypass-mode warning, on a session that did not see the yes (`BYPASS_ACCEPTED`): the index of
   * "Yes, I accept". Nothing else on a screen is ever answered.
   */
  consent(screen: string): number | null {
    if (!BYPASS_WARNING.test(screen)) return null;
    const i = screenChoices(screen).findIndex((c) => BYPASS_YES.test(c.label));
    return i >= 0 ? i : null;
  }

  /** Claude Code ends a turn it could not finish on a line such as `API Error: Can't reach the API server`. */
  apiError(text: string): string | null {
    const m = [...text.matchAll(/^\W*(API Error\b.*)$/gm)].at(-1);
    return m ? m[1]!.trim().slice(0, 200) : null;
  }

  /**
   * Claude Code stops a session on the account's usage limit with a line such as `You've hit your limit · resets 11am`
   * (or `Claude usage limit reached. Your limit will reset at 11am`), and resumes it on its own once the limit lifts.
   */
  limit(text: string, now: number): AgentLimit | null {
    return readLimit(text, now, "Claude's usage limit");
  }

  /** Any answer from the API's host counts. Through Bedrock or Vertex there is no one host to ask, so it is taken as back. */
  async reachable(): Promise<boolean> {
    if (process.env.CLAUDE_CODE_USE_BEDROCK || process.env.CLAUDE_CODE_USE_VERTEX) return true;
    try {
      await fetch(process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com", { method: "HEAD", signal: AbortSignal.timeout(5_000) });
      return true;
    } catch {
      return false;
    }
  }
}
