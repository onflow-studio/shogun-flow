// One real run on a fixture repository, through the run manager as the daemon wires it (the real
// agent, worktree, hook and guard commands, run folder and secret; only the tracker answers from
// memory and the session is recorded instead of started in tmux): the `launch.sh` and
// `settings.json` it writes are checked against what test/session-loads.test.ts expects of files
// made from code (scripts/session-expect.ts), so "verified from code" is verified from what runs.
//
// Then, where Claude Code is installed, the launch script runs headless against no API, as the
// test does with the flags alone: shogun-flow's hooks must reach the run's spool through the real
// forwarder, and the worktree's own `.claude/settings.json` hooks must not run.
//
//   pnpm session:check            # the launch step when claude is on PATH
//   pnpm session:check --launch   # the launch step required (CI)
//   pnpm session:check --no-launch
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { makeAgents } from "../src/adapters/agents.ts";
import { SESSION_MARKERS, TMUX_MARKERS } from "../src/adapters/claude.ts";
import { shq } from "../src/adapters/exec.ts";
import { WorktreeWorkspace } from "../src/adapters/worktree.ts";
import { ConfigSchema, ensureDataDir } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { loadRoles } from "../src/core/roles.ts";
import { SECRET_FILE } from "../src/core/rundir.ts";
import { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Sessions, Tracker } from "../src/core/types.ts";
import { BUILT_IN_ROLES, GUARD_BIN, HOOK_BIN, ISSUE_BIN, repoPaths, STATUS_BIN } from "../src/paths.ts";
import { SECRET_NAMES } from "../src/secretfiles.ts";
import { guardLabels } from "../src/server/daemon.ts";
import { runSecret } from "../src/token.ts";
import { sessionProblems } from "./session-expect.ts";

const { values: args } = parseArgs({ options: { launch: { type: "boolean", default: false }, "no-launch": { type: "boolean", default: false } } });

const PROJECT = "acme/widgets";
const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: `https://github.com/${PROJECT}/issues/7`, labels: ["ready"] };

const step = (s: string) => console.log(`\n== ${s}`);
/** Says what failed and leaves nothing behind: the fixture root goes too, so a failed check keeps the runner tidy. */
const fail = (s: string): never => {
  console.error(`FAIL: ${s}`);
  rmSync(root, { recursive: true, force: true });
  process.exit(1);
};

/** The tracker and the code host, answering from memory: the run claims the issue and nothing more is asked of them. */
const claims: string[] = [];
const tracker: Tracker & CodeHost = {
  kind: "fixture",
  setup: async () => [],
  ready: async () => [ISSUE],
  toPlan: async () => [],
  next: async () => [],
  issue: async (id) => (id === ISSUE.id ? ISSUE : null),
  claim: async (issue, note) => void claims.push(`claim ${issue}: ${note}`),
  markReady: async () => {},
  open: async () => [ISSUE],
  mark: async () => {},
  handOver: async () => {},
  release: async () => {},
  merged: async () => {},
  reopen: async () => {},
  repoInfo: async () => ({ slug: PROJECT, baseBranch: "main" }),
  prForBranch: async () => null,
  pr: async () => null,
  merge: async () => {},
  updateBranch: async () => {},
  behind: async () => false,
  touched: async () => [],
  revert: async () => fail("a revert in the fixture"),
};

/** Where the session would start: the script is kept, nothing runs in tmux. */
const started: Array<{ name: string; cwd: string; script: string }> = [];
const sessions: Sessions = {
  start: async (name, cwd, script) => void started.push({ name, cwd, script }),
  list: async () => new Map(started.map((s) => [s.name, { dead: false, exitStatus: null }])),
  capture: async () => "",
  sendText: async () => {},
  sendKeys: async () => {},
  kill: async () => {},
  attachCommand: (name) => `attach ${name}`,
};

// ---- the fixture: a repository with an origin, a CLAUDE.md and hooks of its own that must not run ----
const root = realpathSync(mkdtempSync(join(tmpdir(), "shogun-session-")));
const home = join(root, "home");
const repo = join(root, "repo");
const origin = join(root, "origin.git");
const theirs = join(root, "theirs-ran");
for (const d of [home, repo, join(repo, ".claude"), join(root, "tmp")]) mkdirSync(d, { recursive: true });
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=Alex", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] });
git(root, "init", "-q", "--bare", "-b", "main", origin);
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "CLAUDE.md"), "Reply OK.\n");
writeFileSync(join(repo, "README.md"), "# widgets\n");
const hook = [{ hooks: [{ type: "command", command: `touch ${shq(theirs)}` }] }];
for (const f of ["settings.json", "settings.local.json"]) writeFileSync(join(repo, ".claude", f), JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }));
git(repo, "add", "CLAUDE.md", "README.md", ".claude");
git(repo, "commit", "-q", "-m", "start");
git(repo, "remote", "add", "origin", origin);
git(repo, "push", "-q", "-u", "origin", "main");
// The daemon's home: the port file names a port nobody listens on, so the hooks spool.
writeFileSync(join(home, "port.json"), JSON.stringify({ port: 9 }));
const token = "fixture-daemon-token";

// ---- the run manager, as src/server/daemon.ts wires one ----
ensureDataDir(repo);
const paths = repoPaths(repo);
const config = ConfigSchema.parse({});
const agents = makeAgents();
const node = shq(process.execPath);
const hookCommand = (event: string) => `${node} ${shq(HOOK_BIN)} ${event}`;
const guardCommand = `${node} ${shq(GUARD_BIN)}`;
const statusCommand = `${node} ${shq(STATUS_BIN)}`;
const issueCommand = `${node} ${shq(ISSUE_BIN)} --names ${shq(JSON.stringify(SECRET_NAMES))}`;
const env = (id: string) => ({ SHOGUN_RUN_ID: id, SHOGUN_PORT_FILE: join(home, "port.json"), SHOGUN_BASE_BRANCH: "main", SHOGUN_PROJECT: PROJECT, SHOGUN_LABELS: guardLabels(config.tracker) });
const db = new Db(join(home, "shogun.db"));
const runs = new RunManager({
  db,
  project: PROJECT,
  baseBranch: "main",
  dataDir: paths.data,
  tracker,
  codeHost: tracker,
  workspace: new WorktreeWorkspace(repo, "main", paths.worktrees),
  agent: agents.claude,
  agents,
  sessions,
  notifiers: [],
  roles: () => loadRoles(BUILT_IN_ROLES, paths.roles),
  settings: () => ({ permissions: "auto", model: null, off: [], merge: { auto: false, method: "squash" } }),
  mayStart: () => true,
  hookCommand,
  guardCommand,
  issueCommand,
  issueLabels: () => config.tracker,
  statusCommand,
  env,
  hookSecret: (id) => runSecret(token, id),
  changed: () => {},
  tmpRoot: join(root, "tmp"),
});

step("start one run on the fixture repository");
const run = await runs.start(ISSUE, "session-check");
const runDir = join(paths.data, "runs", run.id);
const closedDirs = [join(paths.data, "runs"), join(paths.data, "hr")];
console.log(`run ${run.id} · ${run.role} · ${run.branch}`);
console.log(`worktree ${run.workdir}`);
console.log(`run folder ${runDir}`);
if (started.length !== 1 || started[0]!.cwd !== run.workdir) fail("the session was not started once, in the worktree");
if (claims.length !== 1 || !claims[0]!.startsWith(`claim ${ISSUE.id}: `)) fail("the run did not claim the issue once");
for (const f of ["launch.sh", "settings.json", "mcp.json", "instructions.md", "prompt.txt", SECRET_FILE, "bin/shogun-issue"]) if (!existsSync(join(runDir, f))) fail(`the run folder has no ${f}`);
if (started[0]!.script !== join(runDir, "launch.sh")) fail(`the session starts ${started[0]!.script}, not the run's launch.sh`);

step("check launch.sh and settings.json against test/session-loads.test.ts");
const script = readFileSync(join(runDir, "launch.sh"), "utf8");
const settings = readFileSync(join(runDir, "settings.json"), "utf8");
const secret = readFileSync(join(runDir, SECRET_FILE), "utf8").trim();
const problems = sessionProblems({ script, settings, runDir, workdir: run.workdir, readOnly: false, instructions: true, closedDirs, secret, hook: "shogun-hook.mjs", status: "shogun-status.mjs", issues: true });
const prompt = readFileSync(join(runDir, "prompt.txt"), "utf8");
if (!prompt.includes(`#${ISSUE.id}`) || !prompt.includes(ISSUE.title) || !prompt.includes(run.branch)) problems.push("prompt.txt does not name the issue and the branch");
if (!readFileSync(join(runDir, "instructions.md"), "utf8").includes("# CLAUDE.md\n\nReply OK.")) problems.push("instructions.md does not carry the repository's CLAUDE.md");
if (problems.length) {
  for (const p of problems) console.error(`- ${p}`);
  fail(`${problems.length} ${problems.length === 1 ? "expectation does" : "expectations do"} not hold for the run's files`);
}
console.log("launch.sh and settings.json say what the tests expect");

// ---- the launch script, headless, against no API ----
const hasClaude = spawnSync("claude", ["--version"], { stdio: "ignore" }).status === 0;
if (args["no-launch"]) console.log("\nlaunch skipped (--no-launch)");
else if (!hasClaude) {
  if (args.launch) fail("claude is not on PATH: the launch step needs Claude Code");
  console.log("\nlaunch skipped: claude is not on PATH");
} else {
  step("run launch.sh headless against no API: the hooks must spool, the worktree's must not run");
  // The script as written, with the session headless and one turn long: `-p` ends it on its own.
  const headless = script.replace(/^exec claude /m, "exec claude -p --max-turns 1 ").replace(/^(exec claude .*)$/m, "$1 </dev/null");
  if (headless === script) fail("launch.sh has no exec claude line to run headless");
  const file = join(root, "launch-headless.sh");
  writeFileSync(file, headless, { mode: 0o700 });
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "none", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  for (const k of [...SESSION_MARKERS, ...TMUX_MARKERS]) delete childEnv[k];
  // Claude Code runs the prompt's hooks before it asks the API anything, then keeps trying the dead
  // API: it is stopped after a while, and what it exited with says nothing. The spool does.
  const r = spawnSync("bash", [file], { cwd: run.workdir, env: childEnv, encoding: "utf8", timeout: 30_000 });
  const said = r.stderr.trim().split("\n").filter(Boolean);
  console.log(`claude ${r.signal ? `stopped (${r.signal})` : `exited ${r.status}`}${said.length ? `; it said: ${said.at(-1)}` : ""}`);
  const spool = join(runDir, "spool.jsonl");
  const events = existsSync(spool) ? readFileSync(spool, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { event: string; payload: { session_id?: string } }) : [];
  console.log(`spooled: ${events.map((e) => e.event).join(", ") || "nothing"}`);
  const prompt = events.find((x) => x.event === "UserPromptSubmit");
  if (!prompt) fail("the forwarder spooled no UserPromptSubmit: shogun-flow's hooks did not run as the launch script wires them");
  if (typeof prompt!.payload.session_id !== "string") fail("the spooled UserPromptSubmit carries no session id");
  if (existsSync(theirs)) fail("the worktree's own .claude/settings.json hook ran");
  console.log("shogun-flow's hooks reached the run's spool through the forwarder; the worktree's hooks did not run");
}

rmSync(root, { recursive: true, force: true });
console.log("\nsession check ok");
process.exit(0);
