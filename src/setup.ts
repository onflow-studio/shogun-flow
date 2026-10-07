// The getting-started checklist on a new project's Home: each step reads what is already true
// (the checks, the config, the queue, the runs, the mode), so the list ticks itself off. Pure:
// the API gathers the inputs. It names the trackers, so it lives outside the core.
import type { Check } from "./checks.ts";
import type { Config } from "./config.ts";
import type { Mode } from "./core/dispatcher.ts";
import { issueRef } from "./core/outcome.ts";
import type { Issue } from "./core/types.ts";

/** One step, as the board's `SetupStep`. */
export interface SetupStep {
  key: "checks" | "permissions" | "tracker" | "issue" | "dry-run" | "live" | "phone";
  /** `failing`: something is wrong that blocks agents (a check that fails, a tracker that cannot be read). */
  state: "done" | "todo" | "failing";
  /** Nothing waits on it: phone notifications. */
  optional: boolean;
  /** One line: what is true now, or exactly what to do. Never a secret's value. */
  detail: string;
  /** The board page that does it, without the project prefix. */
  href: string;
}

/** `GET /api/p/:project/setup`, as the board's `SetupView`. */
export interface SetupView {
  dismissed: boolean;
  /** A pull request from one of the project's runs has merged. */
  done: boolean;
  /** In this order: checks, permissions, tracker, issue, dry-run, live, phone. */
  steps: SetupStep[];
}

export interface SetupInput {
  config: Config;
  mode: Mode;
  /** The latest dispatch plan, null before the first one. `error`: why the tracker could not be read. */
  plan: { start: Issue[]; waiting: Array<{ issue: Issue; reason: string }>; planning: string[]; error: string | null } | null;
  /** How many runs the project has had, live or finished. */
  runs: number;
  /** Whether a pull request from one of its runs has merged. */
  merged: boolean;
  dismissed: boolean;
  /** What shogun-flow needs, without the phone. */
  checks: Check[];
  phone: Check;
  /** Whether Linear's key can be read; `error` when the secret store refused. Unused for GitHub. */
  linearKey: { set: boolean; error: string | null };
}

/** `#3`, `#3 and #7`, `#3, #7 and #9`. */
function refs(ids: string[]): string {
  const r = ids.map(issueRef);
  return r.length < 2 ? (r[0] ?? "") : `${r.slice(0, -1).join(", ")} and ${r.at(-1)}`;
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

export function setupView(i: SetupInput): SetupView {
  const { config, plan } = i;
  const tracker = config.tracker;
  const permissions = config.agent.permissions;
  const live = i.mode === "live";
  const started = i.runs > 0;
  // An issue that already has a run is not waiting to start, as on the board's queue; one blocked or over the cap is.
  const waiting = plan?.waiting.filter((w) => w.reason !== "already has a run").length ?? 0;
  const queued = (plan?.start.length ?? 0) + waiting;
  const steps: SetupStep[] = [];
  const step = (key: SetupStep["key"], state: SetupStep["state"], detail: string, href: string, optional = false) => steps.push({ key, state, optional, detail, href });

  const failing = i.checks.find((c) => !c.ok);
  if (failing) step("checks", "failing", `${failing.name}: ${failing.fix ?? failing.detail}`, "/settings/checks");
  else {
    const names = tools(i.checks);
    step("checks", "done", names.length ? `${and(names)} ${names.length > 1 ? "are" : "is"} ready` : "everything shogun-flow needs is here", "/settings/checks");
  }

  if (permissions === "auto") step("permissions", "done", "prompts off: agents act on their own behind the guard", "/settings/agent");
  else if (permissions === "ask") step("permissions", "done", "prompts on: every command they want to run is a card", "/settings/agent");
  else step("permissions", "todo", "choose how agents may act; nothing starts until you do", "/settings/agent");

  const ready = tracker.kind === "linear" && tracker.readyState ? `moved to ${tracker.readyState}` : `labelled ${tracker.readyLabel}`;
  if (plan?.error) step("tracker", "failing", `could not read the issues: ${plan.error}`, "/settings/tracker");
  else if (tracker.kind === "github") step("tracker", "done", `issues come from github: an issue ${ready} joins the queue`, "/settings/tracker");
  else if (i.linearKey.error) step("tracker", "failing", i.linearKey.error, "/settings/tracker");
  else {
    const missing = [...(i.linearKey.set ? [] : ["set linear's key"]), ...(tracker.team ? [] : ["name the team"])];
    if (missing.length) step("tracker", "todo", `${missing.join(" and ")}: issues come from linear`, "/settings/tracker");
    else step("tracker", "done", `issues come from linear: an issue in ${tracker.team} ${ready} joins the queue`, "/settings/tracker");
  }

  if (queued) step("issue", "done", `${queued} in the queue`, "/runs");
  else if (started) step("issue", "done", `${i.runs} ${i.runs === 1 ? "run" : "runs"} so far`, "/runs");
  else {
    const mark = tracker.kind === "linear" && tracker.readyState ? `move an issue to ${tracker.readyState}` : `label an issue ${tracker.readyLabel}`;
    step("issue", "todo", `${mark}, or ${tracker.planLabel} for a rough one`, "/runs");
  }

  const planning = new Set(plan?.planning ?? []);
  const builds = (plan?.start ?? []).filter((x) => !planning.has(x.id)).map((x) => x.id);
  const plans = (plan?.start ?? []).filter((x) => planning.has(x.id)).map((x) => x.id);
  /** What starts now: `#3 and #7 would start now, #9 would be planned`. */
  const now = [...(builds.length ? [`${refs(builds)} would start now`] : []), ...(plans.length ? [`${refs(plans)} would be planned`] : [])].join(", ");
  if (live || started) step("dry-run", "done", live ? "the queue showed what would start" : "the queue shows what would start", "/runs");
  else if (now) step("dry-run", "todo", `the queue shows what would start: ${now}`, "/runs");
  else if (queued) step("dry-run", "todo", `the queue shows what would start: ${waiting} waiting, none would start now`, "/runs");
  else step("dry-run", "todo", "once an issue is ready, the queue shows what would start", "/runs");

  if (live) step("live", "done", "live: ready issues start as places free up", "/runs");
  else if (!permissions) step("live", "todo", "choose how agents may act first", "/runs");
  else {
    const starts = plan?.start.map((x) => x.id) ?? [];
    const more = waiting ? `; ${waiting} more ${waiting === 1 ? "waits" : "wait"} (see the queue)` : "";
    if (starts.length) step("live", "todo", `going live starts ${refs(starts)} at once${more}`, "/runs");
    else if (waiting) step("live", "todo", `going live starts nothing yet: ${waiting} ${waiting === 1 ? "waits" : "wait"} (see the queue)`, "/runs");
    else step("live", "todo", "going live starts nothing yet: the queue is empty", "/runs");
  }

  // The phone's check is ok when it is off, too: only "on" means a card would reach the phone.
  const on = i.phone.ok && config.notify.ntfy.enabled && !i.phone.detail.startsWith("off");
  if (!i.phone.ok) step("phone", "failing", i.phone.detail, "/settings/phone", true);
  else if (on) step("phone", "done", `on: a push to your phone through ${config.notify.ntfy.server} when a card blocks a run`, "/settings/phone", true);
  else step("phone", "todo", "a push to your phone when a card blocks a run: set a topic and send a test", "/settings/phone", true);

  return { dismissed: i.dismissed, done: i.merged, steps };
}
