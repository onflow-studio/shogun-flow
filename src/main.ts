// The commands: `shogun-flow` (set up on first use, add the repository to the list, then serve the
// board), `init`, `add`, `remove`, `list`, `start`, `open`, `stop`, `status`, `install`, `uninstall`, `doctor`. One daemon serves every repository on the list.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { agentDifferences, agentsInUse } from "./adapters/agents.ts";
import { ntfySetup, phoneConfig } from "./adapters/ntfy.ts";
import { makeCodeHost, makeTracker } from "./adapters/trackers.ts";
import { ctoCheck, printChecks, repoRoot, runChecks, withBedrockNote } from "./checks.ts";
import { ensureDataDir, loadConfig, rolesOff, saveConfig, type Config } from "./config.ts";
import { makeAgents } from "./adapters/agents.ts";
import { baseAgent } from "./core/auto.ts";
import { Db } from "./core/db.ts";
import { loadRoles, type Role, triggerText } from "./core/roles.ts";
import { addExample, listExamples } from "./examples.ts";
import { addProject, ctoOf, type HomeConfig, HomeConfigSchema, homePaths, loadHome, removeProject, saveHome } from "./home.ts";
import { BUILT_IN_ROLES, EXAMPLE_ROLES, packageVersion, PKG_ROOT, repoPaths } from "./paths.ts";
import { tailLog } from "./log.ts";
import { logCheck } from "./log-rotate.ts";
import { type ModelSets, roleModelsCheck } from "./core/role-models.ts";
import { lastProbe, probeCheck } from "./probe.ts";
import { secretStore } from "./secrets.ts";
import { installService, SERVICE_ENV, serviceLine, serviceStatus, uninstallService } from "./service.ts";
import { linkFromDaemon, moveHint, noteToDaemon, oldDaemon, reloadDaemon, runningDaemon, startDaemon } from "./server/daemon.ts";
import { REMOTE_KINDS, REMOTE_LAST, type RemoteLast, remoteInstructions, remoteLine } from "./remote.ts";
import { BOARD_KEY_MS, TOKEN_HEADER } from "./token.ts";
import { loopLine } from "./core/loops.ts";
import { PassCancelled } from "./core/pass.ts";
import { accountTable, accountViews, type AccountView, NO_USAGE } from "./core/accounts.ts";
import { bedrockReady } from "./core/bedrock-ready.ts";
import { bedrockLaunchModel } from "./core/tiers.ts";
import { bedrockSpend } from "./core/bedrock.ts";
import { permissionsPrompt } from "./trust.ts";

const HELP = `shogun-flow: command an army of coding agents from one inbox

usage
  shogun-flow                inside a repository: set it up on first use, add it to the list, open the board
                             anywhere else: open the board, where you add a repository
  shogun-flow init           set up only (and add it to the list)
  shogun-flow add <path>     add a repository that is set up to the list
  shogun-flow remove <path>  take a repository off the list (its runs go on in tmux)
  shogun-flow note <path> "…"  a note to every agent of that repository: typed into its live sessions, told to its new ones
  shogun-flow note <path> --clear  clear it
  shogun-flow roles          the built-in roles and the examples the package ships
  shogun-flow roles add <example>  copy an example role into this repository's .shogun/roles/ to adapt
  shogun-flow list           the repositories on the list
  shogun-flow remote on|off  serve the board through a proxy you run (a mesh VPN's serve, an SSH tunnel); the daemon stays on 127.0.0.1
  shogun-flow remote status [--check <url>]  whether it is on, who may, and whether the board answers at that address
  shogun-flow start          start the board for every repository on the list
  shogun-flow open           open the board in your browser, let in with a link good once (a new browser, or after an upgrade)
  shogun-flow open --print   print that link and open nothing, for a browser elsewhere (over ssh: open it through your tunnel)
  shogun-flow stop           stop the daemon; agent sessions go on in tmux
  shogun-flow status         whether the daemon runs, where, what it serves, and whether it is kept running
  shogun-flow install        keep the daemon running: start it at login and again after a crash
  shogun-flow uninstall      stop keeping it running (and stop it; agent sessions go on in tmux)
  shogun-flow doctor         check what shogun-flow needs

one daemon serves every repository on the list, from ~/.shogun (or $SHOGUN_HOME).

options
  --permissions auto|ask   how agents may act, instead of being asked during setup
  --port <n>               the board's port (default 4700, or "port" in ~/.shogun/config.json)
  --no-open                do not open the browser
  -v, --version            print the version
`;

export const version = packageVersion;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function askPermissions(): Promise<"auto" | "ask"> {
  if (!process.stdin.isTTY) throw new Error("setup needs an answer: pass --permissions auto or --permissions ask");
  console.log(permissionsPrompt());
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

/** The repository's config, when there is one that reads. */
async function configOf(cwd: string): Promise<{ repo: string; config: Config } | null> {
  const repo = await repoRoot(cwd);
  if (!repo) return null;
  try {
    return { repo, config: loadConfig(repo).config };
  } catch {
    return null;
  }
}

/** The agents the repository's setup runs on; Claude Code before there is one, or while its config does not read. */
async function agentKinds(cwd: string): Promise<string[]> {
  const found = await configOf(cwd);
  return found ? agentsInUse(found.config.agent.kind, loadRoles(BUILT_IN_ROLES, repoPaths(found.repo).roles, modelSets(found.config))) : ["claude"];
}

/** The repository's roles, for the checks of the models they name; none while its config does not read. */
async function rolesAt(cwd: string): Promise<Role[]> {
  const found = await configOf(cwd);
  return found ? loadRoles(BUILT_IN_ROLES, repoPaths(found.repo).roles, modelSets(found.config)) : [];
}

/** What the project's and the machine's configs set per role; the machine's left out while its file does not read. */
function modelSets(config: Config | undefined): ModelSets {
  let machine: ModelSets["machine"];
  try {
    machine = loadHome().roles;
  } catch {
    machine = undefined;
  }
  return { project: config?.roles.overrides, machine };
}

/** Runs the checks and stops when one fails; returns the repository's root. */
async function check(cwd: string): Promise<string> {
  console.log("\nchecking what shogun-flow needs\n");
  const checks = await runChecks(cwd, await agentKinds(cwd), (await configOf(cwd))?.config, undefined, undefined, undefined, { roles: await rolesAt(cwd) });
  printChecks(checks);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) throw new Error(`${failed.length} ${failed.length === 1 ? "thing is" : "things are"} missing. fix ${failed.length === 1 ? "it" : "them"} and run shogun-flow again.`);
  return (await repoRoot(cwd))!;
}

async function setup(repo: string, args: string[]): Promise<Config> {
  const { config, exists } = loadConfig(repo);
  const wanted = flag(args, "--permissions");
  if (wanted !== undefined && wanted !== "auto" && wanted !== "ask") throw new Error("--permissions takes auto or ask");
  const before = JSON.stringify(config);
  if (wanted) config.agent.permissions = wanted;
  // Asked here only when the file has no answer; with one, the board's setup page asks this machine.
  const chosen = wanted ?? (config.agent.permissions ? undefined : (config.agent.permissions = await askPermissions()));

  ensureDataDir(repo);
  if (!exists || JSON.stringify(config) !== before) {
    saveConfig(repo, config);
    console.log(`\n${exists ? "updated" : "wrote"} shogun.config.json (commit it to share this setup)`);
  }
  const codeHost = makeCodeHost(repo, config);
  const made = [...(await makeTracker(repo, config).setup()), ...(await codeHost.setup())];
  if (made.length) console.log(`created ${made.length === 1 ? "the label" : "the labels"} ${made.join(", ")}`);
  // The answer given here is this machine's choice, as on the setup page.
  if (chosen) {
    const db = new Db(homePaths().db);
    try {
      db.setSetting(`${(await codeHost.repoInfo()).slug}:permissions`, chosen);
    } finally {
      db.close();
    }
  }
  return config;
}

/** The board's address with a one-time key from the running daemon; its plain address when it mints none (a daemon older than the keys hands its cookie out as before). */
async function boardLinkOf(running: { port: number; token?: string }): Promise<string> {
  return linkFromDaemon(running).catch(() => `http://127.0.0.1:${running.port}`);
}

/** Serves every repository on the list: asks a running daemon to read the list again, or starts one. The board opens let in. */
async function serve(port: number | undefined, open: boolean): Promise<void> {
  const running = runningDaemon();
  if (running) {
    const url = `http://127.0.0.1:${running.port}`;
    await reloadDaemon(running);
    console.log(`\nshogun-flow is already running: ${url}`);
    if (open) openBrowser(await boardLinkOf(running));
    return;
  }
  const daemon = await startDaemon({ port });
  const lines = daemon.projects.map((p) =>
    !p.started ? `  ${p.project}: being set up, finish on the board and press start` : p.mode === "live" ? `  ${p.project}: live, ready issues start as places free up` : `  ${p.project}: off, it shows which issues it would start and starts nothing`,
  );
  const problems = daemon.problems.map((p) => `  ${p.repo}: ${p.error}`);
  // Under the service this output lands in the daemon's log, which has its own start line: the banner is for a terminal.
  if (!process.env[SERVICE_ENV]) {
    console.log(`
the board is at ${daemon.url}
a browser that is not let in yet (another one, or after an upgrade): shogun-flow open

${lines.length ? lines.join("\n") : "  no repository on the list yet: add one on the board"}
${problems.length ? `\nnot served:\n${problems.join("\n")}\n` : ""}
a new repository opens on its setup page: finish it, then press start. at most ${loadHome().maxAgents} agents
work at once over every repository ("maxAgents" in ${homePaths().config}).
agent sessions live in tmux, so stopping this (ctrl-c, or shogun-flow stop) never stops a run.
what each pass decides is in ${homePaths().log} (shogun-flow status shows its last lines).
`);
  }
  if (open) openBrowser(daemon.link());
  // Agent sessions live in tmux, outside this process: exiting never stops them. A stop that hangs still exits.
  const stop = () => {
    setTimeout(() => process.exit(0), 3_000).unref();
    void daemon.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // What a pass the watchdog cancelled left unawaited ends with `PassCancelled`: never the daemon's end. Any other rejection ends it, as before.
  process.on("unhandledRejection", (e) => {
    if (e instanceof PassCancelled) return;
    throw e;
  });
}

/** Stops the running daemon through its file and waits for it to go; its runs go on in tmux. */
export async function stopDaemon(home?: string, waitMs = 10_000): Promise<{ port: number; pid: number } | null> {
  const running = runningDaemon(home);
  if (!running) return null;
  process.kill(running.pid, "SIGTERM");
  for (const end = Date.now() + waitMs; Date.now() < end; ) {
    if (!runningDaemon(home)) return running;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the daemon (pid ${running.pid}) did not stop within ${Math.round(waitMs / 1000)}s: kill ${running.pid}`);
}

/** Waits for a daemon to come up, as the service starts one. */
async function waitForDaemon(waitMs = 15_000): Promise<{ port: number; pid: number } | null> {
  for (const end = Date.now() + waitMs; Date.now() < end; ) {
    const up = runningDaemon();
    if (up) return up;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

/** Adds a repository to the list and tells a running daemon. */
async function enlist(repo: string): Promise<void> {
  const old = oldDaemon(repo);
  if (old) throw new Error(moveHint(repo, old));
  if (addProject(repo)) {
    console.log(`added ${repo} to the list`);
    const running = runningDaemon();
    if (running && !(await reloadDaemon(running))) console.log("the running daemon did not answer: restart it with shogun-flow start");
  }
}

/** A repository that is set up: its config exists and says how agents may act. */
function setUp(repo: string): boolean {
  try {
    const { config, exists } = loadConfig(repo);
    return exists && !!config.agent.permissions;
  } catch {
    return false;
  }
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

/** The machine's phone settings; the defaults when the home's config cannot be read. */
function machinePhone(): HomeConfig["phone"] {
  try {
    return loadHome().phone;
  } catch {
    return HomeConfigSchema.parse({}).phone;
  }
}

/** The last use through the proxy, from the database (`REMOTE_LAST`); null without one or without a database. */
function remoteLastOf(): RemoteLast | null {
  const file = homePaths().db;
  if (!existsSync(file)) return null;
  try {
    const db = new Db(file);
    const raw = db.setting(REMOTE_LAST);
    db.close();
    return raw ? (JSON.parse(raw) as RemoteLast) : null;
  } catch {
    return null;
  }
}

export async function main(args: string[]): Promise<void> {
  const command = args[0] && !args[0].startsWith("-") ? args[0] : "";
  const open = !args.includes("--no-open");
  if (args.includes("--version") || args.includes("-v")) return void console.log(version());
  if (args.includes("--help") || args.includes("-h") || command === "help") return void console.log(HELP);

  if (command === "doctor") {
    const kinds = await agentKinds(process.cwd());
    const config = (await configOf(process.cwd()))?.config;
    const machineAccounts = loadHome().accounts;
    const checks = withBedrockNote(await runChecks(process.cwd(), kinds, config, undefined, undefined, undefined, { roles: await rolesAt(process.cwd()) }), machineAccounts);
    // The model a builder's session at the medium tier launches with, as the run manager picks it.
    const model = bedrockLaunchModel({ table: config?.tiers, tier: "medium", base: config && ["claude", "auto"].includes(config.agent.kind) ? config.agent.model : null });
    for (const account of machineAccounts) {
      if (account.provider !== "bedrock" || !account.aws) continue;
      const reason = await bedrockReady(account.aws, model);
      checks.push({ name: `bedrock ${account.name}`, ok: reason == null, detail: reason ?? `${account.aws.profile} in ${account.aws.region}: profile and model answer` });
    }
    {
      const roles = await rolesAt(process.cwd());
      const agents = makeAgents();
      const base = config ? baseAgent(config.agent.kind) : "claude";
      checks.push(ctoCheck(ctoOf(loadHome()).on, roles, config ? rolesOff(config, roles) : [], (agent) => !!(agents as Record<string, { oneShotLaunch?: unknown }>)[agent ?? base]?.oneShotLaunch));
    }
    if (config) checks.push(roleModelsCheck(await rolesAt(process.cwd()), modelSets(config)));
    checks.push(logCheck(homePaths().log));
    const repo = await repoRoot(process.cwd());
    if (repo) {
      try {
        const enabled = loadConfig(repo).config.notify.ntfy.enabled;
        checks.push(ntfySetup(phoneConfig(machinePhone(), enabled), secretStore()).check);
      } catch (e) {
        checks.push({ name: "config", ok: false, detail: (e as Error).message, fix: "fix shogun.config.json, or delete it and run shogun-flow init" });
      }
    }
    // What the last run's sandbox probe found on this machine, kept in the daemon's database.
    if (kinds.includes("claude") && existsSync(homePaths().db)) {
      try {
        const db = new Db(homePaths().db);
        try {
          checks.push(probeCheck(lastProbe(db)));
        } finally {
          db.close();
        }
      } catch {
        /* the database cannot be opened here: doctor says the rest */
      }
    }
    console.log("");
    printChecks(checks);
    console.log("");
    for (const kind of kinds) {
      const differences = agentDifferences(kind);
      if (!differences.length) continue;
      console.log(`  ${kind} works differently from claude code:`);
      for (const d of differences) console.log(`    - ${d}`);
      console.log("");
    }
    process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
    return;
  }
  if (command === "init") {
    const repo = await check(process.cwd());
    const config = await setup(repo, args);
    await enlist(repo);
    console.log(`\nset up. label an issue \`${config.tracker.readyLabel}\`, then run shogun-flow to open the board.\n`);
    return;
  }
  if (command === "add") {
    const path = args[1];
    if (!path || path.startsWith("-")) throw new Error("usage: shogun-flow add <path>");
    const repo = await repoRoot(resolve(path));
    if (!repo) throw new Error(`${path} is not inside a git repository`);
    if (!setUp(repo)) throw new Error(`${repo} is not set up: run shogun-flow init in it`);
    if (loadHome().projects.includes(repo)) return void console.log(`${repo} is on the list already`);
    return enlist(repo);
  }
  if (command === "remove") {
    const path = args[1];
    if (!path || path.startsWith("-")) throw new Error("usage: shogun-flow remove <path>");
    // The folder may be gone: then the path is taken as it is.
    const repo = (await repoRoot(resolve(path)).catch(() => null)) ?? resolve(path);
    if (!removeProject(repo)) throw new Error(`${repo} is not on the list`);
    console.log(`took ${repo} off the list. runs already going on it keep going in tmux, unwatched; add it again to watch them.`);
    const running = runningDaemon();
    if (running) await reloadDaemon(running);
    return;
  }
  if (command === "note") {
    const path = args[1];
    const text = args.slice(2).join(" ").trim();
    if (!path || path.startsWith("-") || (!text && args[2] !== "--clear")) throw new Error('usage: shogun-flow note <path> "…" | --clear');
    const repo = (await repoRoot(resolve(path)).catch(() => null)) ?? resolve(path);
    const running = runningDaemon();
    if (!running) throw new Error("the daemon is not running: start it with shogun-flow start");
    const r = await noteToDaemon(running, repo, args[2] === "--clear" ? null : text);
    console.log(r);
    return;
  }
  if (command === "remote") {
    const what = args[1];
    if (!what || !["on", "off", "status"].includes(what)) throw new Error("usage: shogun-flow remote on | off | status [--check <url>]");
    const home = loadHome();
    if (what === "on" || what === "off") {
      const next = { ...home, remote: { ...home.remote, on: what === "on" } };
      saveHome(next);
      const running = runningDaemon();
      if (running) await reloadDaemon(running).catch(() => false);
      console.log(what === "on" ? `remote access is on. the daemon still listens on 127.0.0.1:${home.port} only: a proxy you run brings the board to your other devices.` : "remote access is off: the board answers this machine only.");
      if (what === "on") {
        for (const kind of REMOTE_KINDS) {
          const i = remoteInstructions(home.port, kind);
          console.log(`\n${i.title}:\n  ${i.command}\n${i.lines.map((l) => `  ${l}`).join("\n")}`);
        }
        console.log(`\nhosts: ${next.remote.hosts.length ? next.remote.hosts.join(", ") : "none yet"} · allowed: ${next.remote.allow.length ? next.remote.allow.join(", ") : "nobody yet"} · header: ${next.remote.header}\nset them on the board's Machine page.`);
      }
      return;
    }
    console.log(remoteLine(home.remote, remoteLastOf()));
    const at = args.indexOf("--check");
    const url = at >= 0 ? args[at + 1] : undefined;
    if (url) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "manual" });
        console.log(`${url} answers (${r.status}): the proxy is up${r.status === 403 ? "; the guard refused it, so the host or the identity is not on the list" : ""}`);
      } catch (e) {
        console.log(`${url} does not answer: ${(e as Error).message}. is the proxy running?`);
        process.exitCode = 1;
      }
    }
    return;
  }
  if (command === "roles") {
    if (args[1] === "add") {
      const name = args[2];
      if (!name || name.startsWith("-")) throw new Error("usage: shogun-flow roles add <example>");
      const repo = await repoRoot(process.cwd());
      if (!repo) throw new Error("run it inside a git repository: the role is copied into its .shogun/roles/");
      const file = addExample(EXAMPLE_ROLES, name, repoPaths(repo).roles);
      console.log(`copied the ${name} example to ${file}. open it, fill in its setup section, then commit it; the daemon picks it up on its next pass.`);
      return;
    }
    if (args[1]) throw new Error("usage: shogun-flow roles [add <example>]");
    const built = loadRoles(BUILT_IN_ROLES, join(process.cwd(), "no-such-roles"));
    console.log("built in:");
    for (const r of built) console.log(`  ${r.name.padEnd(18)} ${triggerText(r.trigger).padEnd(14)} ${r.defaultOff ? "off until turned on · " : ""}${r.description}`);
    const examples = listExamples(EXAMPLE_ROLES);
    console.log("\nexamples (shogun-flow roles add <name> copies one into .shogun/roles/):");
    for (const e of examples) console.log(`  ${e.name.padEnd(18)} ${e.when.padEnd(14)} ${e.description}`);
    return;
  }
  if (command === "list") {
    const home = loadHome();
    console.log(home.projects.length ? home.projects.join("\n") : "no repository on the list: run shogun-flow inside one");
    return;
  }
  if (command === "open") {
    const running = runningDaemon();
    if (!running) throw new Error("the daemon is not running: start it with shogun-flow start");
    const link = await linkFromDaemon(running).catch((e: Error) => {
      throw new Error(`the daemon made no link (${e.message}). one running an older shogun-flow makes none: restart it with shogun-flow stop, then shogun-flow start`);
    });
    if (args.includes("--print")) {
      // The link alone on stdout, for a script or a device of your own; what it is on stderr.
      console.log(link);
      console.error(`it lets one browser in, once, within ${BOARD_KEY_MS / 60_000} minutes`);
      return;
    }
    openBrowser(link);
    console.log(`opened the board in your browser, let in: http://127.0.0.1:${running.port}`);
    return;
  }
  if (command === "stop") {
    const stopped = await stopDaemon();
    const kept = (await serviceStatus()).loaded ? " it starts again at login (shogun-flow uninstall stops that)." : "";
    console.log(stopped ? `stopped shogun-flow (pid ${stopped.pid}, port ${stopped.port}). agent sessions go on in tmux; shogun-flow start watches them again.${kept}` : "shogun-flow is not running");
    return;
  }
  if (command === "accounts") {
    const home = loadHome();
    if (!home.accounts.length) {
      console.log("no account added: every agent runs on your own login. add one on the board's Machine page.");
      return;
    }
    const running = runningDaemon();
    const now = Date.now();
    // Without the daemon, the list from the file with nothing read: every window `no reading`, as the page would show it.
    let views: AccountView[] = accountViews(home.accounts, () => NO_USAGE, () => 0, now);
    if (existsSync(homePaths().db)) {
      try {
        const db = new Db(homePaths().db);
        try { views = accountViews(home.accounts, () => NO_USAGE, () => 0, now, undefined, undefined, undefined, (name) => bedrockSpend(db.bedrockTokens(name), now)); }
        finally { db.close(); }
      } catch { /* The live daemon may still answer below. */ }
    }
    if (running?.token) {
      try {
        const r = await fetch(`http://127.0.0.1:${running.port}/api/accounts`, { headers: { [TOKEN_HEADER]: running.token } });
        if (r.ok) views = ((await r.json()) as { accounts: AccountView[] }).accounts;
      } catch {
        /* the list from the file, without readings */
      }
    }
    // The same table the Machine page shows (`accountRow`), with each account's folder and why under it.
    console.log(accountTable(views, now));
    for (const a of views) console.log(`  ${a.name}: ${a.configDir ?? a.home ?? "the owner's own login"} · ${a.reason}`);
    if (!running) console.log("(the daemon is not running: no reading of the windows)");
    return;
  }
  if (command === "status") {
    const running = runningDaemon();
    const projects = loadHome().projects;
    const list = projects.length ? projects.map((p) => `  ${p}`).join("\n") : "  no repository on the list";
    const kept = serviceLine(await serviceStatus());
    const log = statusLog(homePaths().log);
    if (!running) {
      console.log(`shogun-flow is not running: shogun-flow start serves\n${list}\n${kept}\n${log}`);
      process.exitCode = 1;
      return;
    }
    const loops = await loopLines(running);
    console.log(`shogun-flow is running: http://127.0.0.1:${running.port} (pid ${running.pid}), from ${homePaths().home}\n${list}\n${kept}${loops}\nshogun-flow stop stops it; agent sessions go on in tmux.\n${log}`);
    return;
  }
  if (command === "install") {
    let stoppedPid = 0;
    const status = await installService(undefined, undefined, async () => {
      // A daemon from a terminal would keep the port: it hands over to the one the service starts.
      stoppedPid = (await stopDaemon())?.pid ?? 0;
    });
    const up = await waitForDaemon();
    console.log(
      [
        `installed ${status.file}`,
        stoppedPid ? `stopped the daemon that ran from a terminal (pid ${stoppedPid}); agent sessions went on in tmux.` : "",
        up ? `shogun-flow is running: http://127.0.0.1:${up.port} (pid ${up.pid})` : `it did not answer yet: see ${status.log}`,
        serviceLine(status),
      ]
        .filter(Boolean)
        .join("\n"),
    );
    return;
  }
  if (command === "uninstall") {
    const removed = await uninstallService();
    console.log(removed ? "removed: shogun-flow no longer starts at login. the daemon stopped with it; agent sessions go on in tmux, and shogun-flow start watches them again." : "nothing to remove: shogun-flow install was not run");
    return;
  }
  if (command === "start") {
    // Inside a repository that is set up, start also puts it on the list.
    const repo = await repoRoot(process.cwd());
    if (repo && setUp(repo)) await enlist(repo);
    // With nothing on the list the board opens on adding a repository.
    return serve(portFlag(args), open);
  }
  if (command) throw new Error(`unknown command: ${command}\n\n${HELP}`);

  // Outside a repository there is nothing to set up here: the board adds one.
  if (!(await repoRoot(process.cwd()))) return serve(portFlag(args), open);
  const repo = await check(process.cwd());
  await setup(repo, args);
  await enlist(repo);
  await serve(portFlag(args), open);
}

/** The log's last lines for `status`: what the daemon decided lately, or that it has not written yet. */
/** The daemon's loops with their last tick, from the API, as lines under the status; nothing when it cannot be asked. */
async function loopLines(running: { port: number; token?: string }): Promise<string> {
  if (!running.token) return "";
  try {
    const r = await fetch(`http://127.0.0.1:${running.port}/api/machine`, { headers: { [TOKEN_HEADER]: running.token } });
    if (!r.ok) return "";
    const { loops } = (await r.json()) as { loops: Parameters<typeof loopLine>[0][] };
    const now = Date.now();
    return loops.length ? `\n${loops.map((l) => `  ${loopLine(l, now)}`).join("\n")}` : "";
  } catch {
    return "";
  }
}

export function statusLog(path: string, n = 20): string {
  const lines = tailLog(path, n);
  if (!lines.length) return `no log yet at ${path}: the daemon writes what each pass decides there`;
  return `the last ${lines.length === 1 ? "line" : `${Math.min(n, lines.filter((l) => !l.startsWith("    ")).length)} lines`} of ${path}:\n${lines.map((l) => `  ${l}`).join("\n")}`;
}

function portFlag(args: string[]): number | undefined {
  const port = flag(args, "--port");
  return port ? Number(port) : undefined;
}
