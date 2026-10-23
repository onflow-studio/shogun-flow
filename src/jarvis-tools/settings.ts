// A project's settings by voice: read as this machine has them, and a short list of harmless ones
// changed through Settings' own endpoint (`POST /api/p/:project/config`, one key a patch). What only
// the owner decides (`OWNERS_SETTINGS`), what serves the project again, and the labels stay on the board.
import { deploySource, type Config } from "../config.ts";
import { OWNERS_SETTINGS } from "../core/hr.ts";
import type { EnvFileView } from "../envfile.ts";
import type { Uncommitted } from "../uncommitted.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const api = (project: string, rest: string) => `/api/p/${encodeURIComponent(project)}${rest}`;
const short = (project: string) => project.slice(project.indexOf("/") + 1);

function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return project;
}

interface ConfigAnswer {
  config: Config;
  shared: { permissions: string | null; autoMerge: boolean };
  unprotectedAcknowledged: boolean;
  home: { maxAgents: number };
  envFile: EnvFileView | null;
}

interface StateAnswer {
  mode: "dry" | "live";
  started: boolean;
  settings: { pull: boolean; pullTarget: number };
}

/** A setting voice may change: what it is called aloud, and how a said value is read. */
interface Changeable {
  words: string;
  /** The value to send, or throws with what is wrong. */
  parse(raw: unknown): number | boolean | string | null;
  /** The value as it is said. */
  say(v: unknown): string;
}

const int = (min: number, max: number, nullable = false) => (raw: unknown) => {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : raw;
  if (nullable && (s === null || s === "default" || s === "none" || s === "unset" || s === "")) return null;
  const n = typeof s === "number" ? s : typeof s === "string" && /^\d+$/.test(s) ? Number(s) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`That needs a whole number from ${min} to ${max}${nullable ? ", or default" : ""}.`);
  return n;
};

const bool = (raw: unknown) => {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : raw;
  if (s === true || s === "true" || s === "on" || s === "yes") return true;
  if (s === false || s === "false" || s === "off" || s === "no") return false;
  throw new Error("That needs on or off.");
};

const name = (pattern: RegExp, what: string) => (raw: unknown) => {
  const s = typeof raw === "string" ? raw.trim() : raw == null ? "" : String(raw);
  if (!s || /^(none|default|unset|off)$/i.test(s)) return null;
  if (s.length > 200 || !pattern.test(s)) throw new Error(`"${s.slice(0, 40)}" is not ${what}.`);
  return s;
};

const sayNum = (unit: string, none: string) => (v: unknown) => (v == null ? none : `${v} ${unit}${v === 1 ? "" : "s"}`);
const sayOn = (v: unknown) => (v ? "on" : "off");

/** What voice may change: nothing else, whatever the agent asks. */
export const CHANGEABLE: Record<string, Changeable> = {
  "dispatch.maxAgents": { words: "the project's own cap", parse: int(1, 20), say: sayNum("agent", "the default") },
  "dispatch.intervalSec": { words: "how often the dispatcher looks", parse: int(15, 600), say: (v) => `every ${v} seconds` },
  "dispatch.pull": { words: "how many issues the pull keeps queued", parse: int(1, 50, true), say: sayNum("issue", "twice the cap") },
  "dispatch.keepRunsDays": { words: "how long a finished run's folder is kept", parse: int(1, 3650), say: sayNum("day", "the default") },
  "tracker.comment": { words: "comments on the issues", parse: bool, say: sayOn },
  "notify.ntfy.enabled": { words: "the phone for this project's cards", parse: bool, say: sayOn },
  "codeHost.deployWorkflow": { words: "the deploy workflow followed", parse: name(/^[\w .()/-]+$/, "a workflow's file or name"), say: (v) => (v == null ? "none" : String(v)) },
  "codeHost.deployStatus": { words: "the deploy status followed", parse: name(/^[\w .:()/-]+$/, "a commit status's context"), say: (v) => (v == null ? "none" : String(v)) },
  "agent.model": { words: "the agent's model", parse: name(/^[\w.:[\]-]+$/, "a model's name"), say: (v) => (v == null ? "the agent's default" : String(v)) },
};

/** Where a setting voice may not change is changed, in words. */
const PLACES: Array<[RegExp, string]> = [
  [/^merge\./, "Settings, under merge"],
  [/^agent\.(permissions|mcpServers|hosts)/, "Settings, under agent"],
  [/^agent\.envFile|^env/, "Settings, under agent, the environment file"],
  [/^roles\./, "Settings, under roles, or the Team page"],
  [/^tracker\./, "Settings, under tracker"],
  [/^workspace\./, "Settings, under dispatch"],
  [/^dispatch\./, "Settings, under dispatch"],
];
const where = (key: string) => PLACES.find(([re]) => re.test(key))?.[1] ?? "Settings on the board";

/** Why voice does not change a key, or null when it may. */
export function refusal(key: string): string | null {
  if (Object.hasOwn(CHANGEABLE, key)) return null;
  const place = where(key);
  if (OWNERS_SETTINGS.some((k) => key === k || key.startsWith(`${k}.`) || k.startsWith(`${key}.`))) return `${key} is only the owner's to change, by hand: in ${place}, never by voice.`;
  if (/^(tracker\.(kind|team)|agent\.kind|workspace\.baseBranch)$/.test(key)) return `${key} serves the project again: change it in ${place}, not by voice.`;
  if (/^tracker\..*(Label|State)s?$/.test(key)) return `Labels and states change in ${place}, not by voice.`;
  return `${key || "That"} is not changed by voice: do it in ${place}. By voice: ${Object.keys(CHANGEABLE).join(", ")}.`;
}

/** The setting's value in a config, by its dotted key. */
const at = (config: unknown, key: string): unknown => key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), config);

/** A one-key patch: `{ dispatch: { maxAgents: 5 } }`. */
export function patchOf(key: string, value: unknown): Record<string, unknown> {
  return key
    .split(".")
    .reverse()
    .reduce<unknown>((inner, k) => ({ [k]: inner }), value) as Record<string, unknown>;
}

const TOPICS = ["tracker", "agent", "roles", "dispatch", "labels", "merge", "phone", "env"] as const;
type Topic = (typeof TOPICS)[number];

const list = (xs: string[], none = "none") => (xs.length ? xs.join(", ") : none);

/** Which deploys the project follows, whichever source: the workflow or the commit status. */
function deployWords(cfg: Config): string {
  const source = deploySource(cfg);
  return source ? `; deploys followed through ${source.kind === "workflow" ? "the workflow" : "the commit status"} ${source.name}` : "";
}

function topicWords(topic: Topic, c: ConfigAnswer, s: StateAnswer | null): string {
  const cfg = c.config;
  switch (topic) {
    case "tracker":
      return `Tracker: ${cfg.tracker.kind === "linear" ? `Linear${cfg.tracker.team ? `, team ${cfg.tracker.team}` : ""}` : "GitHub Issues"}; comments on the issues ${sayOn(cfg.tracker.comment)}.`;
    case "agent": {
      const perm = cfg.agent.permissions === "auto" ? "prompts off, agents act on their own behind the guard" : cfg.agent.permissions === "ask" ? "prompts on, every permission is a card" : "not chosen yet on this machine";
      const mcp = Object.keys(cfg.agent.mcpServers ?? {}).length;
      return `Agent: ${cfg.agent.kind === "codex" ? "Codex" : cfg.agent.kind === "auto" ? "Claude Code, or Codex for a builder when its accounts have more room" : "Claude Code"}, model ${cfg.agent.model ?? "the default"}; how agents may act on this machine: ${perm}; ${cfg.agent.hosts.length} extra ${cfg.agent.hosts.length === 1 ? "host" : "hosts"} allowed; ${mcp} MCP ${mcp === 1 ? "server" : "servers"}.`;
    }
    case "roles":
      return `Roles: reviewer ${sayOn(cfg.roles.review)}, ci-fixer ${sayOn(cfg.roles.ciFixer)}, planner ${sayOn(cfg.roles.plan)}; turned off: ${list(cfg.roles.off)}; turned on: ${list(cfg.roles.on)}.`;
    case "dispatch":
      return `Dispatch: ${s ? `${s.started ? (s.mode === "live" ? "live" : "a dry run") : "not started, on its setup page"}; ` : ""}${cfg.dispatch.maxAgents} agents at once in this project (the machine's cap is ${c.home.maxAgents}); looks every ${cfg.dispatch.intervalSec} seconds; the pull ${s ? `${s.settings.pull ? "on" : "off"}, keeping ${s.settings.pullTarget} queued` : `keeps ${cfg.dispatch.pull ?? "twice the cap"} queued`}; run folders kept ${cfg.dispatch.keepRunsDays} days${cfg.dispatch.lanes.length ? `; lanes: ${cfg.dispatch.lanes.map((l) => l.name).join(", ")}` : ""}${deployWords(cfg)}.`;
    case "labels": {
      const t = cfg.tracker;
      return `Labels: ready ${t.readyLabel}, plan ${t.planLabel}, working ${t.workingLabel}, review ${t.reviewLabel}, hold ${t.holdLabel}, waiting ${t.waitingLabel}, next ${t.nextLabel}, later ${t.laterLabel}, won't do ${t.wontDoLabel}; skip labels: ${list(t.skipLabels)}.`;
    }
    case "merge": {
      const shared = c.shared.autoMerge && !cfg.merge.auto ? " (the shared config turns it on; this machine has not)" : "";
      return `Merge: auto-merge ${sayOn(cfg.merge.auto)} on this machine${shared}; method ${cfg.merge.method}${cfg.merge.allowSetup.length ? `; setup that may merge on its own: ${cfg.merge.allowSetup.join(", ")}` : ""}.`;
    }
    case "phone":
      return `Phone: this project's cards ${cfg.notify.ntfy.enabled ? "reach" : "do not reach"} the phone; whether the phone itself is on is the machine's.`;
    case "env": {
      const e = c.envFile;
      if (!e) return "Environment file: none; sessions start with the usual environment.";
      if (e.error) return `Environment file: it has a problem: ${e.error}`;
      const skipped = [...e.ignored, ...e.logins];
      return `Environment file: sets ${list(e.names, "nothing")}${skipped.length ? `; never passed to a session: ${skipped.join(", ")}` : ""}.`;
    }
  }
}

export const readSettings: JarvisTool = {
  name: "read_settings",
  description:
    "Reads a project's settings as this machine has them: live or dry run, how agents may act, auto-merge and its method, the project's cap, how often it looks, the pull, the phone, the labels, the model, the environment file's variable names (never values), and what is not committed. Give a topic to hear only that part.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      topic: { type: "string", description: "Only this part", enum: [...TOPICS] },
    },
    required: ["project"],
  },
  mark: (args) => `reading ${short(text(args, "project", 80))}'s settings${text(args, "topic", 20) ? `: ${text(args, "topic", 20)}` : ""}`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const topicArg = text(args, "topic", 20).toLowerCase();
    if (topicArg && !(TOPICS as readonly string[]).includes(topicArg)) return `No topic "${topicArg}": ${TOPICS.join(", ")}.`;
    const [c, s, u] = await Promise.all([
      ctx.call<ConfigAnswer>("GET", api(project, "/config")),
      ctx.call<StateAnswer>("GET", api(project, "/state")).catch(() => null),
      topicArg ? Promise.resolve(null) : ctx.call<{ uncommitted: Uncommitted | null }>("GET", api(project, "/uncommitted")).catch(() => null),
    ]);
    const topics = topicArg ? [topicArg as Topic] : TOPICS.filter((t) => t !== "labels");
    const out = [`${short(project)}:`, ...topics.map((t) => topicWords(t, c, s))];
    const un = u?.uncommitted;
    if (un && (un.keys.length || un.roles.length)) out.push(`Not committed: ${[un.keys.length ? `settings ${un.keys.join(", ")}` : "", un.roles.length ? `roles ${un.roles.join(", ")}` : ""].filter(Boolean).join("; ")}.`);
    return out.join(" ");
  },
};

/** The key and the checked value a change was given; throws with a refusal before anything is asked. */
function change(args: ToolArgs): { key: string; value: number | boolean | string | null; setting: Changeable } {
  const key = text(args, "key", 100).replace(/\s+/g, "");
  const refused = refusal(key);
  if (refused) throw new Error(refused);
  const setting = CHANGEABLE[key]!;
  return { key, value: setting.parse(args.value), setting };
}

export const changeSetting: JarvisTool = {
  name: "change_setting",
  description: `Changes one of a project's settings, only these: ${Object.entries(CHANGEABLE)
    .map(([k, s]) => `${k} (${s.words})`)
    .join(", ")}. Anything else (auto-merge, the merge method, how agents may act, hosts, MCP servers, labels, the tracker, the agent, the base branch) is refused: the owner changes it on the board.`,
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      key: { type: "string", description: `The setting's dotted key, one of: ${Object.keys(CHANGEABLE).join(", ")}` },
      value: { type: "string", description: "The new value: a whole number, on or off, a name, or default" },
    },
    required: ["project", "key", "value"],
  },
  acts: true,
  mark: (args) => `${short(text(args, "project", 80))}: ${text(args, "key", 100)} to ${text(args, "value", 60)}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const { key, value, setting } = change(args);
    const c = await ctx.call<ConfigAnswer>("GET", api(project, "/config"));
    const before = at(c.config, key) ?? null;
    if (before === value) throw new Error(`In ${short(project)}, ${setting.words} is ${setting.say(value)} already.`);
    const over = key === "dispatch.maxAgents" && typeof value === "number" && value > c.home.maxAgents ? ` The machine's cap is ${c.home.maxAgents}, so no more than that run at once.` : "";
    return `In ${short(project)}, change ${setting.words} from ${setting.say(before)} to ${setting.say(value)}?${over}`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const { key, value, setting } = change(args);
    const r = await ctx.call<{ changed: string[]; warning: string | null }>("POST", api(project, "/config"), { patch: patchOf(key, value) });
    if (!r.changed?.length) return `Nothing changed: in ${short(project)}, ${setting.words} was ${setting.say(value)} already.`;
    return `Done: in ${short(project)}, ${setting.words} is now ${setting.say(value)}, written to its config file and not committed.${r.warning ? ` But: ${r.warning}` : ""}`;
  },
};

export const settingsTools: JarvisTool[] = [readSettings, changeSetting];
