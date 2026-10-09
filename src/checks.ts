// What shogun-flow needs before it can run, each with the exact thing to do when it is missing.
import { makeAgents } from "./adapters/agents.ts";
import { exec, type ExecResult } from "./adapters/exec.ts";
import type { LinearTracker } from "./adapters/linear.ts";
import { makeTracker } from "./adapters/trackers.ts";
import type { Config } from "./config.ts";
import { envFileView } from "./envfile.ts";
import type { Agent } from "./core/types.ts";
import { secretStore, type Secrets } from "./secrets.ts";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** What to do when it is not ok. */
  fix?: string;
}

const first = (s: string) => s.trim().split("\n")[0] ?? "";

/** Runs a command for the checks; tests pass a fake, so they never reach the machine's tools or the network. */
export type Run = (cmd: string, args: string[], cwd?: string) => Promise<ExecResult>;

export async function repoRoot(cwd: string, run: Run = exec): Promise<string | null> {
  const r = await run("git", ["rev-parse", "--show-toplevel"], cwd);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** Native Windows has no tmux, so sessions cannot live there: WSL runs shogun-flow as on Linux. */
export function platformCheck(platform: NodeJS.Platform): Check | null {
  return platform === "win32" ? { name: "platform", ok: false, detail: "Windows is not supported, use WSL", fix: "install WSL (wsl --install) and run shogun-flow inside it" } : null;
}

/** `agents`: the agents the setup runs on, by kind. `config`: the repository's, once it has one. */
export async function runChecks(cwd: string, agents: string[], config?: Config, secrets: Secrets = secretStore(), platform: NodeJS.Platform = process.platform, run: Run = exec): Promise<Check[]> {
  const linear = config?.tracker.kind === "linear";
  const checks: Check[] = [];
  const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
  const nodeOk = major > 22 || (major === 22 && minor >= 13);
  checks.push({ name: "node", ok: nodeOk, detail: `v${process.versions.node}`, ...(nodeOk ? {} : { fix: "install Node 22.13 or newer" }) });
  const unsupported = platformCheck(platform);
  if (unsupported) return [...checks, unsupported];

  const root = await repoRoot(cwd, run);
  checks.push(root ? { name: "git repository", ok: true, detail: root } : { name: "git repository", ok: false, detail: "this folder is not inside a git repository", fix: "run shogun-flow inside the repository it should work on" });

  const gh = await run("gh", ["--version"]);
  checks.push(gh.code === 0 ? { name: "gh", ok: true, detail: first(gh.stdout) } : { name: "gh", ok: false, detail: "the GitHub CLI is not installed", fix: "install it: https://cli.github.com (macOS: brew install gh)" });
  if (gh.code === 0) {
    const auth = await run("gh", ["auth", "status"]);
    checks.push(auth.code === 0 ? { name: "gh login", ok: true, detail: "logged in" } : { name: "gh login", ok: false, detail: "gh is not logged in", fix: "run: gh auth login" });
    if (auth.code === 0 && root) {
      const repo = await run("gh", ["repo", "view", "--json", "nameWithOwner,hasIssuesEnabled"], root);
      const info = repo.code === 0 ? (JSON.parse(repo.stdout) as { nameWithOwner: string; hasIssuesEnabled: boolean }) : null;
      if (!info) checks.push({ name: "github repository", ok: false, detail: "this repository has no GitHub remote gh can see", fix: "push it to GitHub first: gh repo create --source . --push" });
      // With issues in Linear, GitHub's own may stay off: only the pull requests are there.
      else if (!info.hasIssuesEnabled && !linear) checks.push({ name: "github repository", ok: false, detail: `${info.nameWithOwner} has issues turned off`, fix: "turn issues on in the repository's settings" });
      else checks.push({ name: "github repository", ok: true, detail: info.nameWithOwner });
    }
  }

  if (linear) checks.push(...(await (makeTracker(root ?? cwd, config, secrets) as LinearTracker).checks().catch((e: Error) => [{ name: "linear key", ok: false, detail: e.message }])));

  const env = config && envFileView(config.agent.envFile, root ?? cwd);
  if (env) {
    const ignored = env.ignored.length ? ` · ignored: ${env.ignored.join(", ")}` : "";
    checks.push(env.error ? { name: "environment file", ok: false, detail: env.error, fix: "fix the file, or clear agent.envFile in shogun.config.json" } : { name: "environment file", ok: true, detail: `${env.file} · ${env.names.length ? env.names.join(", ") : "no variables"}${ignored}` });
  }

  const tmux = await run("tmux", ["-V"]);
  checks.push(tmux.code === 0 ? { name: "tmux", ok: true, detail: first(tmux.stdout) } : { name: "tmux", ok: false, detail: "tmux is not installed", fix: "install it (macOS: brew install tmux, Debian: apt install tmux)" });

  const known: Record<string, Agent> = makeAgents();
  for (const kind of agents) {
    const agent = known[kind];
    if (!agent) {
      checks.push({ name: kind, ok: false, detail: `no agent is called ${kind}`, fix: `name one of ${Object.keys(known).join(", ")} in shogun.config.json and the roles` });
      continue;
    }
    const version = await run(agent.bin, ["--version"]);
    if (version.code !== 0) {
      checks.push({ name: agent.bin, ok: false, detail: `${agent.bin} is not installed`, fix: `${agent.setup.install}, then log in` });
      continue;
    }
    checks.push({ name: agent.bin, ok: true, detail: first(version.stdout) });
    // Sessions run their shell commands in the agent's sandbox, and do not start without it.
    const needs = agent.sandboxNeeds?.[platform];
    if (needs) {
      const missing: string[] = [];
      for (const bin of needs.bins) if ((await run("sh", ["-c", `command -v ${bin}`])).code !== 0) missing.push(bin);
      checks.push(missing.length ? { name: `${agent.bin} sandbox`, ok: false, detail: `${missing.join(" and ")} not installed: ${agent.bin}'s sandbox cannot run`, fix: needs.install } : { name: `${agent.bin} sandbox`, ok: true, detail: needs.bins.join(", ") });
    }
    const login = await run(agent.bin, agent.setup.status);
    checks.push(login.code === 0 ? { name: `${agent.bin} login`, ok: true, detail: "logged in" } : { name: `${agent.bin} login`, ok: false, detail: `${agent.bin} is not logged in`, fix: agent.setup.login });
  }
  return checks;
}

export function printChecks(checks: Check[]): void {
  for (const c of checks) {
    console.log(`  ${c.ok ? "ok  " : "fail"}  ${c.name.padEnd(18)} ${c.detail}`);
    if (!c.ok && c.fix) console.log(`        ${"".padEnd(18)} ${c.fix}`);
  }
}
