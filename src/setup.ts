// The setup page a project shows until it is started: each section reads what is already true
// (the checks, the config, the secrets, the phone), and Start goes live once nothing blocks it.
// Pure, but for `isStarted`: the API gathers the inputs. It names the trackers and the agents, so
// it lives outside the core.
import { agentDifferences } from "./adapters/agents.ts";
import type { Check } from "./checks.ts";
import type { Config } from "./config.ts";
import type { Db } from "./core/db.ts";
import { waitNowKind } from "./core/dispatcher.ts";
import { issueRef } from "./core/outcome.ts";
import type { Issue } from "./core/types.ts";

/** One section, as the board's `SetupSection`. */
export interface SetupSection {
  key: "checks" | "tracker" | "agent" | "issues" | "phone";
  /** `failing`: something is wrong that blocks agents (a check that fails, a tracker that cannot be read). */
  state: "done" | "todo" | "failing";
  /** Nothing waits on it: the issues, the phone. */
  optional: boolean;
  /** One line: what is true now, or exactly what to do. Never a secret's value. */
  detail: string;
  /** What to know before going on: the agent's differences from Claude Code. Left out, none. */
  notes?: string[];
  /** What the owner should know that blocks nothing: the base branch is not protected. Left out, none. */
  warnings?: string[];
  /** Plain lines to know: the sandbox probe's verdict. Left out, none. */
  lines?: string[];
}

/** `GET /api/p/:project/setup`, as the board's `SetupView`. */
export interface SetupView {
  started: boolean;
  /** In this order: checks, tracker, agent, issues, phone. */
  sections: SetupSection[];
  /** What must be done before Start: every section that is not optional and not done. */
  blockers: Array<{ section: SetupSection["key"]; detail: string }>;
  /** The committed config turns auto-merge on and this machine has not: the setup page asks whether to turn it on here too. */
  sharedAutoMerge: boolean;
  /** The committed config opens the local stack and this machine has not: the setup page asks whether to open it here too. */
  sharedLocalStack: boolean;
  /**
   * The base branch has no protection (or the plan offers none): auto-merge needs the owner's
   * say-so on this machine first (`acknowledged`). Null when it is protected, or could not be read.
   */
  unprotected: { acknowledged: boolean } | null;
  /**
   * The phone is the machine's: `machine`, set up (a topic is set), `on` for every project; `project`,
   * this project's cards reach it. The setup asks for the phone only when the machine has none.
   */
  phone: { machine: boolean; on: boolean; project: boolean };
  /**
   * The sandbox probe's verdict, said before Start: `proven` (everything closed), `failed` (open,
   * unsandboxed or could not run: Start asks first, `SANDBOX_ASK`), or neither (not run yet, running).
   * `running`: one runs now. Null when no Claude Code session runs here.
   */
  probe: { proven: boolean; failed: boolean; running: boolean; detail: string } | null;
  /** What starting now would do, from the latest dry run. */
  preview: { builds: string[]; plans: string[]; waiting: number; error: string | null };
}

export interface SetupInput {
  config: Config;
  /** The latest dispatch plan, null before the first one. `error`: why the tracker could not be read. */
  plan: { start: Issue[]; waiting: Array<{ issue: Issue; reason: string }>; planning: string[]; error: string | null } | null;
  /** Issues with a live run. Left out, none. */
  working?: number;
  /** What shogun-flow needs, without the phone. */
  checks: Check[];
  phone: Check;
  /** The machine's phone: set up (a topic is set), on for every project, and its server. */
  machinePhone: { set: boolean; on: boolean; server: string };
  /** Whether Linear's key can be read; `error` when the secret store refused. Unused for GitHub. */
  linearKey: { set: boolean; error: string | null };
  started: boolean;
  /** How agents may act, as chosen on this machine (`permissionsHere`); null until it is. */
  permissions: Permissions | null;
  /** Whether auto-merge is on on this machine (`autoMergeHere`). */
  autoMerge: boolean;
  /** Whether the local stack is open on this machine (`localStackHere`). Left out, no. */
  localStack?: boolean;
  /** Whether auto-merge with no branch protection was acknowledged on this machine (`unprotectedAcknowledged`). Left out, no. */
  unprotectedAcknowledged?: boolean;
  /** The machine's last sandbox probe (`probeCheck`), when a Claude Code session runs here. Left out, none. */
  probe?: Check;
  /** A probe runs now. Left out, none. */
  probeRunning?: boolean;
  /** The files git ignores in the repository that look like secrets (`ignoredSecrets`), when a Claude Code session runs here. Left out, none. */
  secretFiles?: string[];
}

/**
 * Whether the project was started from its setup page: the setting `<project>:started` says so,
 * and without it a project that ever went live before the setup page existed counts as started.
 */
export function isStarted(db: Db, project: string): boolean {
  const set = db.setting(`${project}:started`);
  if (set === "yes") return true;
  if (set === "no") return false;
  return db.everLive(project);
}

type Permissions = NonNullable<Config["agent"]["permissions"]>;

/**
 * How agents may act on this machine. The committed config is shared with whoever clones the
 * repository, so its answer is only a suggestion until it is chosen here (`<project>:permissions`).
 * A project that went live here before this was asked per machine keeps what its config says.
 */
export function permissionsHere(db: Db, project: string, config: Config): Permissions | null {
  const set = db.setting(`${project}:permissions`);
  if (set === "auto" || set === "ask") return set;
  return db.everLive(project) ? (config.agent.permissions ?? null) : null;
}

/**
 * Whether the daemon merges on its own on this machine: the config says so, and it was turned on,
 * or confirmed, here (`<project>:merge.auto`). As with permissions, a project that went live here
 * before this was asked per machine keeps what its config says.
 */
export function autoMergeHere(db: Db, project: string, config: Config): boolean {
  if (!config.merge.auto) return false;
  const set = db.setting(`${project}:merge.auto`);
  return set ? set === "on" : db.everLive(project);
}

/**
 * Whether the project's local stack is open to its runs on this machine: the config says so, and it
 * was turned on here (`<project>:localStack`). Unlike auto-merge, a project that went live before
 * keeps nothing: cloning a repository never loosens a sandbox.
 */
export function localStackHere(db: Db, project: string, config: Config): boolean {
  return config.agent.localStack && db.setting(`${project}:localStack`) === "on";
}

/** What auto-merge with no branch protection asks before it is turned on, on the setup page and in settings. */
export const UNPROTECTED_ASK = "auto-merge with no branch protection: the guard is all that keeps an agent off main. Turn it on anyway?";
/** What going live with a failed sandbox probe asks first. */
export const SANDBOX_ASK = "the sandbox probe failed on this machine: a session may reach what the sandbox should keep closed. Start anyway?";

/** The base branch has no protection, or the plan offers none: the branch protection check warns. */
export const unprotected = (checks: Check[]): boolean => checks.some((c) => c.name === "branch protection" && c.ok && c.warn);

/** Whether the owner said yes on this machine to auto-merge with no branch protection (`<project>:merge.unprotected`). */
export const unprotectedAcknowledged = (db: Db, project: string): boolean => db.setting(`${project}:merge.unprotected`) === "yes";

/** The config as this machine acts on it: how agents may act, the local stack and auto-merge, as chosen here. */
export function configHere(db: Db, project: string, config: Config): Config {
  const permissions = permissionsHere(db, project, config);
  return { ...config, agent: { ...config.agent, permissions: permissions ?? undefined, localStack: localStackHere(db, project, config) }, merge: { ...config.merge, auto: autoMergeHere(db, project, config) } };
}

/**
 * Another daemon working the project, in words, or null: an issue the tracker marks as worked on
 * (`working`, the ids) that no run of this machine ever took. One machine should run a repository.
 */
export function otherDaemon(project: string, working: string[], db: Db, label: string): string | null {
  const theirs = working.filter((id) => !db.issueRuns(project, id).length);
  if (!theirs.length) return null;
  const refs = theirs.slice(0, 3).map(issueRef).join(", ") + (theirs.length > 3 ? ` and ${theirs.length - 3} more` : "");
  return `another shogun-flow is working ${project}: ${refs} ${theirs.length === 1 ? "carries" : "carry"} ${label} and no run on this machine took ${theirs.length === 1 ? "it" : "them"}. one machine should run a repository: stop the other daemon, or take ${label} off when it is left over`;
}

const and = (items: string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** The tools a passing list names: git, gh, tmux and the agents, not their logins. */
function tools(checks: Check[]): string[] {
  const out: string[] = [];
  for (const c of checks) {
    if (c.name === "git repository") out.push("git");
    else if (c.name === "node" || c.name === "github repository" || c.name.endsWith(" login") || c.name.startsWith("linear") || c.name === "branch protection" || c.name === "commit signing") continue;
    else out.push(c.name);
  }
  return out;
}

const AGENT_NAMES: Record<string, string> = { claude: "claude code", codex: "codex", auto: "claude code, or codex for a builder when its accounts have more room" };

/** The probe's line before Start: `sandbox proven 2 min ago: …`, what failed, or that it has not run. */
function probeVerdict(probe: Check | undefined, running = false): SetupView["probe"] {
  if (!probe) return null;
  if (probe.warn) return { proven: false, failed: true, running, detail: `${probe.name}, ${probe.detail}` };
  // A probe that ran says when: `2 min ago: …`; one not run yet, or running, says so.
  const ran = /^\S+ \S+ ago: /.test(probe.detail);
  return { proven: ran, failed: false, running, detail: ran ? `sandbox proven ${probe.detail}` : `${probe.name}, ${probe.detail}` };
}

/** The setup page's line for the ignored files that look like secrets: no session reads them. */
export function secretFilesLine(files: string[]): string {
  const shown = files.length > 5 ? [...files.slice(0, 4), `${files.length - 4} more`] : files;
  const what = files.length === 1 ? "the ignored file here that looks" : `the ${files.length} ignored files here that look`;
  return `sessions can't read ${what} like secrets: ${and(shown)}`;
}

export function setupView(i: SetupInput): SetupView {
  const { config, plan } = i;
  const tracker = config.tracker;
  const sections: SetupSection[] = [];
  const section = (key: SetupSection["key"], state: SetupSection["state"], detail: string, optional = false) => sections.push({ key, state, optional, detail });

  const failing = i.checks.find((c) => !c.ok);
  if (failing) section("checks", "failing", `${failing.name}: ${failing.fix ?? failing.detail}`);
  else {
    const names = tools(i.checks);
    section("checks", "done", names.length ? `${and(names)} ${names.length > 1 ? "are" : "is"} ready` : "everything shogun-flow needs is here");
  }
  const warnings = i.checks.filter((c) => c.ok && c.warn).map((c) => (c.fix ? `${c.detail}. ${c.fix}` : c.detail));
  // The sandbox probe is said as it is when it found everything closed, and as a warning naming what leaked when not.
  if (i.probe?.warn) warnings.push(`${i.probe.name}, ${i.probe.detail}. ${i.probe.fix ?? ""}`.trim());
  else if (i.probe) sections.at(-1)!.lines = [`${i.probe.name}, ${i.probe.detail}`];
  if (warnings.length) sections.at(-1)!.warnings = warnings;
  if (i.secretFiles?.length) {
    const checks = sections.at(-1)!;
    checks.lines = [...(checks.lines ?? []), secretFilesLine(i.secretFiles)];
  }

  const ready = tracker.kind === "linear" && tracker.readyState ? `moved to ${tracker.readyState}` : `labelled ${tracker.readyLabel}`;
  if (plan?.error) section("tracker", "failing", `could not read the issues: ${plan.error}`);
  else if (tracker.kind === "github") section("tracker", "done", `issues come from github: an issue ${ready} joins the queue`);
  else if (i.linearKey.error) section("tracker", "failing", i.linearKey.error);
  else {
    const missing = [...(i.linearKey.set ? [] : ["set linear's key"]), ...(tracker.team ? [] : ["name the team"])];
    if (missing.length) section("tracker", "todo", `${missing.join(" and ")}: issues come from linear`);
    else section("tracker", "done", `issues come from linear: an issue in ${tracker.team} ${ready} joins the queue`);
  }

  // Asked on every machine: the committed config's answer is a suggestion, never this machine's choice.
  const prompts = (p: Permissions) => `prompts ${p === "auto" ? "off" : "on"}`;
  if (i.permissions) {
    const name = AGENT_NAMES[config.agent.kind] ?? config.agent.kind;
    const model = config.agent.model ? ` on ${config.agent.model}` : "";
    section("agent", "done", `${name}${model}, ${prompts(i.permissions)}${i.localStack ? ", local stack open" : ""}`);
  } else if (config.agent.permissions) section("agent", "todo", `the shared config says ${prompts(config.agent.permissions)}: choose how agents may act on this machine`);
  else section("agent", "todo", "choose how agents may act");
  const differences = agentDifferences(config.agent.kind);
  if (differences.length) sections.at(-1)!.notes = differences;

  // From the latest dispatch plan, never the tracker: the audit itself is read only when the board opens it.
  // An issue kept out by a skip label, or one that already has a run, is not queued.
  const queued = [...(plan?.start ?? []), ...(plan?.waiting ?? []).filter((w) => waitNowKind(w) !== "run" && waitNowKind(w) !== "label").map((w) => w.issue)];
  const toPlan = new Set(plan?.planning ?? []);
  const builds = queued.filter((x) => !toPlan.has(x.id)).length;
  const plans = queued.filter((x) => toPlan.has(x.id)).length;
  const working = i.working ?? 0;
  const queue = [builds ? `${builds} queued to build` : "", plans ? `${plans} ${builds ? "" : "queued "}to plan` : "", working ? `${working} at work` : ""].filter(Boolean);
  if (queue.length) section("issues", "done", queue.join(", "), true);
  else section("issues", "todo", "nothing queued yet: pick a first batch", true);

  // The phone is set up once per machine; a project only turns its cards on or off.
  const machine = i.machinePhone;
  const project = config.notify.ntfy.enabled;
  if (!i.phone.ok) section("phone", "failing", i.phone.detail, true);
  else if (!machine.set) section("phone", "todo", "a push to your phone when a card blocks a run: set it up once, for every project", true);
  else if (!machine.on) section("phone", "todo", "your phone is turned off for every project, on the machine's settings", true);
  else if (!project) section("phone", "todo", "your phone is set up, and this project's cards are turned off", true);
  else section("phone", "done", `on, through ${machine.server}`, true);

  const blockers = sections.filter((s) => !s.optional && s.state !== "done").map((s) => ({ section: s.key, detail: s.detail }));

  const planning = new Set(plan?.planning ?? []);
  const preview = {
    builds: (plan?.start ?? []).filter((x) => !planning.has(x.id)).map((x) => x.id),
    plans: (plan?.start ?? []).filter((x) => planning.has(x.id)).map((x) => x.id),
    // An issue that already has a run, or carries a skip label, is not waiting to start; one blocked or over the cap is.
    waiting: plan?.waiting.filter((w) => waitNowKind(w) !== "run" && waitNowKind(w) !== "label").length ?? 0,
    error: plan?.error ?? null,
  };

  return { started: i.started, sections, blockers, sharedAutoMerge: config.merge.auto && !i.autoMerge, sharedLocalStack: config.agent.localStack && !i.localStack, unprotected: unprotected(i.checks) ? { acknowledged: !!i.unprotectedAcknowledged } : null, probe: probeVerdict(i.probe, i.probeRunning), phone: { machine: machine.set, on: machine.on, project }, preview };
}
