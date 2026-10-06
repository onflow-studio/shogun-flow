// The commands: `shogun-flow` (set up on first use, then serve the board), `init`, `start`, `doctor`.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { agentsInUse } from "./adapters/agents.ts";
import { GithubTracker } from "./adapters/github.ts";
import { ntfySetup } from "./adapters/ntfy.ts";
import { printChecks, repoRoot, runChecks } from "./checks.ts";
import { ensureDataDir, loadConfig, saveConfig, type Config } from "./config.ts";
import { loadRoles } from "./core/roles.ts";
import { BUILT_IN_ROLES, PKG_ROOT, repoPaths } from "./paths.ts";
import { runningDaemon, startDaemon } from "./server/daemon.ts";

const HELP = `shogun-flow: command an army of coding agents from one inbox

usage
  shogun-flow            set up this repository on first use, then open the board
  shogun-flow init       set up only
  shogun-flow start      start the board (it must be set up)
  shogun-flow doctor     check what shogun-flow needs

options
  --permissions auto|ask   how agents may act, instead of being asked during setup
  --port <n>               the board's port (default 4700)
  --no-open                do not open the browser
  -v, --version            print the version
`;

const PERMISSIONS_HELP = `
how may agents act? there is no default: this is yours to choose.

  a  prompts off
     agents act on their own inside their worktree. a guard refuses known
     dangerous commands (merging, force-pushing, sudo, reading credentials),
     but it is not a sandbox: an agent can run anything else your user can.
     this is the mode shogun-flow is built for.

  b  prompts on
     agents edit files freely, and every command they want to run becomes a
     card in your inbox. safer, and much slower: expect many cards.

you can change this later in the board's settings.
`;

/** The version in the package's own package.json. */
export function version(): string {
  return (JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")) as { version: string }).version;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function askPermissions(): Promise<"auto" | "ask"> {
  if (!process.stdin.isTTY) throw new Error("setup needs an answer: pass --permissions auto or --permissions ask");
  console.log(PERMISSIONS_HELP);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const answer = (await rl.question("a or b > ")).trim().toLowerCase();
      if (answer === "a") return "auto";
      if (answer === "b") return "ask";
    }
  } finally {
    rl.close();
  }
}

/** The agents the repository's setup runs on; Claude Code before there is one, or while its config does not read. */
async function agentKinds(cwd: string): Promise<string[]> {
  const repo = await repoRoot(cwd);
  if (!repo) return ["claude"];
  try {
    return agentsInUse(loadConfig(repo).config.agent.kind, loadRoles(BUILT_IN_ROLES, repoPaths(repo).roles));
  } catch {
    return ["claude"];
  }
}

/** Runs the checks and stops when one fails; returns the repository's root. */
async function check(cwd: string): Promise<string> {
  console.log("\nchecking what shogun-flow needs\n");
  const checks = await runChecks(cwd, await agentKinds(cwd));
  printChecks(checks);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) throw new Error(`${failed.length} ${failed.length === 1 ? "thing is" : "things are"} missing. fix ${failed.length === 1 ? "it" : "them"} and run shogun-flow again.`);
  return (await repoRoot(cwd))!;
}

async function setup(repo: string, args: string[]): Promise<Config> {
  const { config, exists } = loadConfig(repo);
  const wanted = flag(args, "--permissions");
  if (wanted !== undefined && wanted !== "auto" && wanted !== "ask") throw new Error("--permissions takes auto or ask");
  const port = flag(args, "--port");
  if (port) config.port = Number(port);
  const before = JSON.stringify(config);
  if (wanted) config.agent.permissions = wanted;
  if (!config.agent.permissions) config.agent.permissions = await askPermissions();

  ensureDataDir(repo);
  if (!exists || JSON.stringify(config) !== before) {
    saveConfig(repo, config);
    console.log(`\n${exists ? "updated" : "wrote"} shogun.config.json (commit it to share this setup)`);
  }
  const tracker = new GithubTracker(
    repo,
    () => ({ ready: config.tracker.readyLabel, plan: config.tracker.planLabel, working: config.tracker.workingLabel, review: config.tracker.reviewLabel, hold: config.tracker.holdLabel }),
    () => config.tracker.comment,
  );
  const made = await tracker.setup();
  if (made.length) console.log(`created ${made.length === 1 ? "the label" : "the labels"} ${made.join(", ")}`);
  return config;
}

async function serve(repo: string, config: Config, open: boolean): Promise<void> {
  const running = runningDaemon(repo);
  if (running) {
    const url = `http://127.0.0.1:${running.port}`;
    console.log(`\nshogun-flow is already running for this repository: ${url}`);
    if (open) openBrowser(url);
    return;
  }
  const daemon = await startDaemon(repo, config);
  const mode =
    daemon.mode === "live"
      ? `it is live: issues labelled \`${config.tracker.readyLabel}\` start as places free up.`
      : `it starts as a dry run: it shows which issues it would start and starts nothing.
label an issue \`${config.tracker.readyLabel}\`, look at the plan, then go live from the board.`;
  console.log(`
the board is at ${daemon.url}

${mode}
agent sessions live in tmux, so stopping this (ctrl-c) never stops a run.
`);
  if (open) openBrowser(daemon.url);
  const stop = () => void daemon.stop().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

export async function main(args: string[]): Promise<void> {
  const command = args[0] && !args[0].startsWith("-") ? args[0] : "";
  const open = !args.includes("--no-open");
  if (args.includes("--version") || args.includes("-v")) return void console.log(version());
  if (args.includes("--help") || args.includes("-h") || command === "help") return void console.log(HELP);

  if (command === "doctor") {
    const checks = await runChecks(process.cwd(), await agentKinds(process.cwd()));
    const repo = await repoRoot(process.cwd());
    if (repo) {
      try {
        checks.push(ntfySetup(loadConfig(repo).config.notify.ntfy, process.env).check);
      } catch (e) {
        checks.push({ name: "config", ok: false, detail: (e as Error).message, fix: "fix shogun.config.json, or delete it and run shogun-flow init" });
      }
    }
    console.log("");
    printChecks(checks);
    console.log("");
    process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
    return;
  }
  if (command === "init") {
    const repo = await check(process.cwd());
    const config = await setup(repo, args);
    console.log(`\nset up. label an issue \`${config.tracker.readyLabel}\`, then run shogun-flow to open the board.\n`);
    return;
  }
  if (command === "start") {
    const repo = await repoRoot(process.cwd());
    if (!repo) throw new Error("this folder is not inside a git repository");
    const { config, exists } = loadConfig(repo);
    if (!exists || !config.agent.permissions) throw new Error("this repository is not set up: run shogun-flow init");
    const port = flag(args, "--port");
    if (port) config.port = Number(port);
    return serve(repo, config, open);
  }
  if (command) throw new Error(`unknown command: ${command}\n\n${HELP}`);

  const repo = await check(process.cwd());
  const config = await setup(repo, args);
  await serve(repo, config, open);
}
