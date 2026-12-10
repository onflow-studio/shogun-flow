// What shogun-flow needs before it can run, each with the exact thing to do when it is missing.
import { AGENT_KINDS, makeAgents } from "./adapters/agents.ts";
import { exec, type ExecResult } from "./adapters/exec.ts";
import type { LinearTracker } from "./adapters/linear.ts";
import { makeTracker } from "./adapters/trackers.ts";
import type { Config } from "./config.ts";
import { envFileView, loginWarning } from "./envfile.ts";
import { agentKinds } from "./core/auto.ts";
import { placeOf, roleOnEscalations, type Role } from "./core/roles.ts";
import { claudeLaunchModel, namedModels, TIERS, unknownModels } from "./core/tiers.ts";
import type { Agent } from "./core/types.ts";
import { secretStore, type Secrets } from "./secrets.ts";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** What to do when it is not ok, or when it warns. */
  fix?: string;
  /** Ok, so nothing waits on it, but the owner should know: the base branch is not protected. */
  warn?: boolean;
}

const first = (s: string) => s.trim().split("\n")[0] ?? "";

const parse = <T>(s: string): T | null => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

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

/**
 * `agents`: the agents the setup runs on, by kind. `config`: the repository's, once it has one.
 * `o.roles`: the project's roles, whose models are checked with the tier table's; `o.models`: what an
 * agent offers (tests), else the agent's own `models`.
 */
export async function runChecks(cwd: string, agents: string[], config?: Config, secrets: Secrets = secretStore(), platform: NodeJS.Platform = process.platform, run: Run = exec, o: { roles?: Role[]; models?: (agent: Agent) => string[] | null } = {}): Promise<Check[]> {
  const linear = config?.tracker.kind === "linear";
  const checks: Check[] = [];
  const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
  const nodeOk = major > 22 || (major === 22 && minor >= 13);
  checks.push({ name: "node", ok: nodeOk, detail: `v${process.versions.node}`, ...(nodeOk ? {} : { fix: "install Node 22.13 or newer" }) });
  const unsupported = platformCheck(platform);
  if (unsupported) return [...checks, unsupported];

  const root = await repoRoot(cwd, run);
  checks.push(root ? { name: "git repository", ok: true, detail: root } : { name: "git repository", ok: false, detail: "this folder is not inside a git repository", fix: "run shogun-flow inside the repository it should work on" });
  if (root) {
    const signing = await signingCheck(root, run);
    if (signing) checks.push(signing);
  }

  const gh = await run("gh", ["--version"]);
  checks.push(gh.code === 0 ? { name: "gh", ok: true, detail: first(gh.stdout) } : { name: "gh", ok: false, detail: "the GitHub CLI is not installed", fix: "install it: https://cli.github.com (macOS: brew install gh)" });
  if (gh.code === 0) {
    const auth = await run("gh", ["auth", "status"]);
    checks.push(auth.code === 0 ? { name: "gh login", ok: true, detail: "logged in" } : { name: "gh login", ok: false, detail: "gh is not logged in", fix: "run: gh auth login" });
    if (auth.code === 0 && root) {
      const repo = await run("gh", ["repo", "view", "--json", "nameWithOwner,hasIssuesEnabled,defaultBranchRef"], root);
      const info = repo.code === 0 ? (JSON.parse(repo.stdout) as { nameWithOwner: string; hasIssuesEnabled: boolean; defaultBranchRef?: { name?: string } | null }) : null;
      if (!info) checks.push({ name: "github repository", ok: false, detail: "this repository has no GitHub remote gh can see", fix: "push it to GitHub first: gh repo create --source . --push" });
      // With issues in Linear, GitHub's own may stay off: only the pull requests are there.
      else if (!info.hasIssuesEnabled && !linear) checks.push({ name: "github repository", ok: false, detail: `${info.nameWithOwner} has issues turned off`, fix: "turn issues on in the repository's settings" });
      else checks.push({ name: "github repository", ok: true, detail: info.nameWithOwner });
      if (info) checks.push(await protectionCheck(info.nameWithOwner, config?.workspace.baseBranch || info.defaultBranchRef?.name || "main", run));
    }
  }

  if (linear) checks.push(...(await (makeTracker(root ?? cwd, config, secrets) as LinearTracker).checks().catch((e: Error) => [{ name: "linear key", ok: false, detail: e.message }])));

  const env = config && envFileView(config.agent.envFile, root ?? cwd);
  if (env) {
    const ignored = env.ignored.length ? ` · ignored: ${env.ignored.join(", ")}` : "";
    const logins = loginWarning(env.logins);
    checks.push(
      env.error
        ? { name: "environment file", ok: false, detail: env.error, fix: "fix the file, or clear agent.envFile in shogun.config.json" }
        : logins
          ? { name: "environment file", ok: true, warn: true, detail: logins, fix: `take ${env.logins.join(", ")} out of ${env.file}: sessions run gh and git without a login on purpose` }
          : { name: "environment file", ok: true, detail: `${env.file} · ${env.names.length ? env.names.join(", ") : "no variables"}${ignored}` },
    );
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
    const models = config ? modelsCheck(agent, config, o.roles ?? [], agents, o.models ?? ((a) => a.models?.(null) ?? null)) : null;
    if (models) checks.push(models);
  }
  return checks;
}

/**
 * Whether the models the tier table and roles name for an agent are ones it offers: warn about
 * unknown names, which fall back to Claude's built-in medium model or Codex's default. Claude
 * always shows its resolved tiers and fallback; Codex returns null when no model is named.
 */
export function modelsCheck(agent: Agent, config: Config, roles: Role[], kinds: string[], offered: (agent: Agent) => string[] | null): Check | null {
  const roleModels = roles.map((r) => ({ name: r.name, model: r.model, kinds: agentKinds(r.agent ?? config.agent.kind, placeOf(r), AGENT_KINDS) }));
  const named = namedModels(config.tiers, roleModels, kinds).filter((n) => n.agent === agent.kind);
  const list = named.length ? offered(agent) : null;
  const name = `${agent.bin} models`;
  const base = config.agent.kind === "claude" || config.agent.kind === "auto" ? config.agent.model : null;
  const resolved = agent.kind === "claude"
    ? `${TIERS.map((tier) => `${tier}: ${claudeLaunchModel({ table: config.tiers, tier, base })}`).join(", ")}; fallback: ${claudeLaunchModel({ base })}`
    : null;
  if (!list) return resolved ? { name, ok: true, detail: resolved } : null;
  const unknown = unknownModels(named, () => list);
  const models = [...new Set(named.map((n) => n.model))];
  if (!unknown.length) return { name, ok: true, detail: resolved ? `${resolved}; ${models.join(", ")} offered` : `${models.join(", ")} offered` };
  const where = new Map<string, string[]>();
  for (const n of unknown) where.set(n.model, [...(where.get(n.model) ?? []), n.where]);
  const detail = [...where].map(([model, at]) => `${model} (${at.join(", ")})`).join("; ");
  return { name, ok: true, warn: true, detail: `${resolved ? `${resolved}; ` : ""}${agent.bin} does not offer ${detail}: runs on it start on ${agent.kind === "claude" ? claudeLaunchModel({}) : `${agent.bin}'s default model`} instead`, fix: `name a model ${agent.bin} offers (${list.slice(0, 6).join(", ")}${list.length > 6 ? ", …" : ""}), or leave it out to use ${agent.kind === "claude" ? `the default (${claudeLaunchModel({})})` : `${agent.bin}'s default`}` };
}

/**
 * A note when the repository signs its commits (`commit.gpgsign`): runs keep the owner's signing and
 * commit through `git commit`, the one git command that runs outside the sandbox, where the key is.
 */
export async function signingCheck(root: string, run: Run = exec): Promise<Check | null> {
  const on = await run("git", ["config", "--bool", "--get", "commit.gpgsign"], root);
  if (on.code !== 0 || on.stdout.trim() !== "true") return null;
  const format = await run("git", ["config", "--get", "gpg.format"], root);
  const how = format.code === 0 && format.stdout.trim() ? ` with ${format.stdout.trim()}` : "";
  return { name: "commit signing", ok: true, warn: true, detail: `commits are signed${how}: runs keep it and commit through git commit, which runs outside the sandbox where the key is`, fix: "they merge the base in with git merge --no-commit, then git commit; the guard turns a merge, cherry-pick, revert, rebase or am that would commit inside it into that" };
}

/** GitHub's 403 when the plan has no branch protection or rulesets for a private repository. */
const PLAN = /Upgrade to GitHub Pro|make this repository public/i;

/**
 * Whether the base branch requires a pull request and refuses force pushes, from its rulesets or
 * its classic protection. What holds when an agent gets past the guard is outside the machine, so
 * an unprotected base warns and never blocks: the owner decides.
 */
export async function protectionCheck(slug: string, base: string, run: Run = exec): Promise<Check> {
  const name = "branch protection";
  let pr = false;
  let noForce = false;
  let unread: string | null = null;
  let plan = false;
  const rules = await run("gh", ["api", `repos/${slug}/rules/branches/${encodeURIComponent(base)}`]);
  const found = rules.code === 0 ? parse<Array<{ type?: string }>>(rules.stdout) : null;
  if (Array.isArray(found)) {
    const types = found.map((r) => r.type);
    pr = types.includes("pull_request");
    noForce = types.includes("non_fast_forward");
  } else unread = rules.stderr;
  if (!pr || !noForce) {
    const classic = await run("gh", ["api", `repos/${slug}/branches/${encodeURIComponent(base)}/protection`]);
    plan = PLAN.test(rules.stderr) || PLAN.test(classic.stderr);
    const p = classic.code === 0 ? parse<{ required_pull_request_reviews?: unknown; allow_force_pushes?: { enabled?: boolean } }>(classic.stdout) : null;
    if (p) {
      pr ||= !!p.required_pull_request_reviews;
      noForce ||= !p.allow_force_pushes?.enabled;
      unread = null;
    } else if (/not protected/i.test(classic.stderr)) unread = null;
    else unread ??= classic.stderr;
  }
  if (pr && noForce) return { name, ok: true, detail: `${base} requires a pull request and refuses force pushes` };
  if (plan) return { name, ok: true, warn: true, detail: "branch protection isn't available for a private repository on this GitHub plan: the sandbox and the guard are the boundary; to add one, make the repository public or upgrade" };
  const missing = [...(pr ? [] : ["require a pull request before merging"]), ...(noForce ? [] : ["block force pushes"])];
  const why = unread ? ` (could not read its rules: ${first(unread).replace(/^gh: /, "").replace(/ \(HTTP \d+\)$/, "")})` : "";
  return { name, ok: true, warn: true, detail: `${base} isn't protected${why}: an agent that got past the guard could push to it`, fix: `on ${base}, ${missing.join(" and ")}: https://github.com/${slug}/settings/branches` };
}

/**
 * The checks with a Bedrock account on the machine: the owner's own Claude login keeps its result, since
 * triage, the chats, the sandbox probe and every run once the credit is spent still use it; a failing one
 * only says that runs go on Bedrock while it has credit.
 */
export function withBedrockNote(checks: Check[], accounts: { provider?: string }[]): Check[] {
  if (!accounts.some((a) => a.provider === "bedrock")) return checks;
  return checks.map((c) => (c.name === "claude login" && !c.ok ? { ...c, detail: `${c.detail}; runs use Bedrock while it has credit` } : c));
}

/**
 * The CTO's line in `doctor` (`src/core/cto.ts`): whether the machine's switch is on, and for this
 * project whether the role on escalations is there, on, and on an agent that can read a card headless.
 */
export function ctoCheck(on: boolean, roles: Role[], off: string[], headless: (agent: string | null) => boolean): Check {
  const name = "cto";
  if (!on) return { name, ok: true, detail: "off: every card triage does not answer reaches you (turn it on on the board's Machine page, or cto.on in ~/.shogun/config.json)" };
  const role = roleOnEscalations(roles);
  if (!role) return { name, ok: true, warn: true, detail: "on for the machine, but this project has no role on escalations", fix: "remove the .shogun/roles file that replaces cto without `on: escalation`" };
  if (off.includes(role.name)) return { name, ok: true, detail: `on for the machine; this project turned the ${role.name} role off, so its cards reach you` };
  if (role.error) return { name, ok: true, warn: true, detail: `on, but the ${role.name} role does not load: ${role.error}`, fix: "fix its file in .shogun/roles/" };
  if (!headless(role.agent ?? null)) return { name, ok: true, warn: true, detail: `on, but the ${role.name} role's agent cannot read a card headless: its cards reach you`, fix: "run the role on claude" };
  return { name, ok: true, detail: `on: the ${role.name} role${role.model ? ` (${role.model})` : ""} decides the routine cards; never a secret, production, money, deleting data, a merge, permissions or scope` };
}

export function printChecks(checks: Check[]): void {
  for (const c of checks) {
    console.log(`  ${c.warn ? "warn" : c.ok ? "ok  " : "fail"}  ${c.name.padEnd(18)} ${c.detail}`);
    if ((!c.ok || c.warn) && c.fix) console.log(`        ${"".padEnd(18)} ${c.fix}`);
  }
}
