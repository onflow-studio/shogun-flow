// The setup page a project shows until it is started: each section reads what is already true
// (the checks, the config, the secrets, the phone), and Start goes live once nothing blocks it.
// Pure, but for `isStarted`: the API gathers the inputs. It names the trackers and the agents, so
// it lives outside the core.
import type { Check } from "./checks.ts";
import type { Config } from "./config.ts";
import type { Db } from "./core/db.ts";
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
}

/** `GET /api/p/:project/setup`, as the board's `SetupView`. */
export interface SetupView {
  started: boolean;
  /** In this order: checks, tracker, agent, issues, phone. */
  sections: SetupSection[];
  /** What must be done before Start: every section that is not optional and not done. */
  blockers: Array<{ section: SetupSection["key"]; detail: string }>;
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
  /** Whether Linear's key can be read; `error` when the secret store refused. Unused for GitHub. */
  linearKey: { set: boolean; error: string | null };
  started: boolean;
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

const and = (items: string[]) => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** The tools a passing list names: git, gh, tmux and the agents, not their logins. */
function tools(checks: Check[]): string[] {
  const out: string[] = [];
  for (const c of checks) {
    if (c.name === "git repository") out.push("git");
    else if (c.name === "node" || c.name === "github repository" || c.name.endsWith(" login") || c.name.startsWith("linear")) continue;
    else out.push(c.name);
  }
  return out;
}

const AGENT_NAMES: Record<string, string> = { claude: "claude code", codex: "codex" };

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

  const ready = tracker.kind === "linear" && tracker.readyState ? `moved to ${tracker.readyState}` : `labelled ${tracker.readyLabel}`;
  if (plan?.error) section("tracker", "failing", `could not read the issues: ${plan.error}`);
  else if (tracker.kind === "github") section("tracker", "done", `issues come from github: an issue ${ready} joins the queue`);
  else if (i.linearKey.error) section("tracker", "failing", i.linearKey.error);
  else {
    const missing = [...(i.linearKey.set ? [] : ["set linear's key"]), ...(tracker.team ? [] : ["name the team"])];
    if (missing.length) section("tracker", "todo", `${missing.join(" and ")}: issues come from linear`);
    else section("tracker", "done", `issues come from linear: an issue in ${tracker.team} ${ready} joins the queue`);
  }

  const permissions = config.agent.permissions;
  if (permissions) {
    const name = AGENT_NAMES[config.agent.kind] ?? config.agent.kind;
    const model = config.agent.model ? ` on ${config.agent.model}` : "";
    section("agent", "done", `${name}${model}, prompts ${permissions === "auto" ? "off" : "on"}`);
  } else section("agent", "todo", "choose how agents may act");

  // From the latest dispatch plan, never the tracker: the audit itself is read only when the board opens it.
  // An issue kept out by a skip label, or one that already has a run, is not queued.
  const queued = [...(plan?.start ?? []), ...(plan?.waiting ?? []).filter((w) => w.reason !== "already has a run" && !w.reason.startsWith("labelled ")).map((w) => w.issue)];
  const toPlan = new Set(plan?.planning ?? []);
  const builds = queued.filter((x) => !toPlan.has(x.id)).length;
  const plans = queued.filter((x) => toPlan.has(x.id)).length;
  const working = i.working ?? 0;
  const queue = [builds ? `${builds} queued to build` : "", plans ? `${plans} ${builds ? "" : "queued "}to plan` : "", working ? `${working} at work` : ""].filter(Boolean);
  if (queue.length) section("issues", "done", queue.join(", "), true);
  else section("issues", "todo", "nothing queued yet: pick a first batch", true);

  // The phone's check is ok when it is off, too: only "on" means a card would reach the phone.
  const on = i.phone.ok && config.notify.ntfy.enabled && !i.phone.detail.startsWith("off");
  if (!i.phone.ok) section("phone", "failing", i.phone.detail, true);
  else if (on) section("phone", "done", `on, through ${config.notify.ntfy.server}`, true);
  else section("phone", "todo", "a push to your phone when a card blocks a run", true);

  const blockers = sections.filter((s) => !s.optional && s.state !== "done").map((s) => ({ section: s.key, detail: s.detail }));

  const planning = new Set(plan?.planning ?? []);
  const preview = {
    builds: (plan?.start ?? []).filter((x) => !planning.has(x.id)).map((x) => x.id),
    plans: (plan?.start ?? []).filter((x) => planning.has(x.id)).map((x) => x.id),
    // An issue that already has a run, or carries a skip label, is not waiting to start; one blocked or over the cap is.
    waiting: plan?.waiting.filter((w) => w.reason !== "already has a run" && !w.reason.startsWith("labelled ")).length ?? 0,
    error: plan?.error ?? null,
  };

  return { started: i.started, sections, blockers, preview };
}
