// The machine by voice: how the daemon is (its loops, the service, the projects it serves), a
// project's checks, the cap over every project, the phone and the digest switched, the log read, which
// secrets are set (names only) and a worktree left behind removed. Through the Machine page's own
// endpoints; the phone's server and topic, remote access, accounts and secret values never by voice.
import type { Check } from "../checks.ts";
import { STUCK_AFTER, type LoopState } from "../core/loops.ts";
import { digestSlots } from "../digest.ts";
import type { SetupView } from "../setup.ts";
import { spoken as span } from "./see.ts";
import { noProject, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

const api = (project: string, rest: string) => `/api/p/${encodeURIComponent(project)}${rest}`;
const short = (project: string) => project.slice(project.indexOf("/") + 1);
const ago = (at: number, now: number) => (now - at < 60_000 ? "just now" : `${span(now - at)} ago`);
/** A folder as it is said: its last part. */
const base = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;

function projectArg(args: ToolArgs, ctx: ToolCtx): string {
  const arg = text(args, "project");
  const project = projectOf(arg, ctx.projects());
  if (!project) throw new Error(noProject(arg, ctx.projects()));
  return project;
}

/** What `GET /api/machine` answers that voice reads: never the remote settings nor the accounts. */
interface MachineAnswer {
  home: { maxAgents: number };
  phone: { set: boolean; on: boolean };
  digest: { on: boolean; at: string };
  jarvis: { on: boolean; interrupt: boolean };
  loops: LoopState[];
  worktrees: Array<{ project: string; name: string; run: string | null; issue: string | null; endedAt: number | null }>;
}

interface ProjectsAnswer {
  build: string | null;
  maxAgents: number;
  live: number;
  waiting?: number;
  projects: Array<{ project: string; mode: "dry" | "live"; runs: number; cards: number }>;
  problems: Array<{ repo: string; error: string }>;
}

/** Whether a loop's work has run `STUCK_AFTER` intervals without finishing, as the watchdog reads it. */
export const loopStuck = (l: LoopState, now: number) => l.running && l.lastTick !== null && now - (l.lastDone ?? l.lastTick) >= STUCK_AFTER * l.everyMs;

export const machineStatus: JarvisTool = {
  name: "machine_status",
  description:
    "Reads how the machine and the daemon are: how long it has been up, whether its loops are healthy or stuck and how often they were restarted, when it last looked, the projects it serves and any that failed to load, the machine's cap, worktrees left behind, whether it is kept running as a service, the phone, the digest, and whether Jarvis speaks up.",
  parameters: { properties: {} },
  mark: () => "reading the machine",
  async run(_args, ctx) {
    const now = ctx.now();
    const [m, p, s, o] = await Promise.all([
      ctx.call<MachineAnswer>("GET", "/api/machine"),
      ctx.call<ProjectsAnswer>("GET", "/api/projects").catch(() => null),
      ctx.call<{ service: { kept: boolean; line: string } }>("GET", "/api/service").catch(() => null),
      ctx.call<{ startedAt?: number }>("GET", "/api/overview").catch(() => null),
    ]);
    const out: string[] = [];
    if (o?.startedAt) out.push(`The daemon has been up ${span(now - o.startedAt)}.`);
    const stuck = m.loops.filter((l) => loopStuck(l, now));
    const restarts = m.loops.reduce((n, l) => n + l.restarts, 0);
    if (!m.loops.length) out.push("Its loops are not reported.");
    else if (stuck.length) out.push(`Stuck: ${stuck.map((l) => `the ${l.name} loop, working ${span(now - (l.lastDone ?? l.lastTick!))} without finishing`).join("; ")}. The watchdog starts a stuck loop again.`);
    else out.push(`Its ${m.loops.length} loops are healthy.`);
    if (restarts) out.push(`Restarted: ${m.loops.filter((l) => l.restarts).map((l) => `${l.name} ${l.restarts} ${l.restarts === 1 ? "time" : "times"}`).join(", ")}.`);
    const dispatch = m.loops.find((l) => /dispatch/.test(l.name));
    if (dispatch?.lastTick) out.push(`It last looked at the trackers ${ago(dispatch.lastTick, now)}.`);
    if (p) {
      out.push(`It serves ${p.projects.length} ${p.projects.length === 1 ? "project" : "projects"}, ${p.projects.filter((x) => x.mode === "live").length} live; ${p.live - (p.waiting ?? 0)} ${p.live - (p.waiting ?? 0) === 1 ? "agent" : "agents"} at work under the machine's cap of ${m.home.maxAgents}${p.waiting ? `, ${p.waiting} waiting for you` : ""}.`);
      if (p.problems.length) out.push(`Failed to load: ${p.problems.map((x) => `${base(x.repo)}, ${x.error}`).join("; ")}.`);
    } else out.push(`The machine's cap is ${m.home.maxAgents} agents at once.`);
    if (m.worktrees.length) out.push(`${m.worktrees.length} ${m.worktrees.length === 1 ? "worktree" : "worktrees"} left behind.`);
    if (s) out.push(s.service.kept ? "It is kept running as a service." : "It is not kept running as a service: shogun-flow install does that.");
    out.push(`The phone is ${!m.phone.set ? "not set up" : m.phone.on ? "on" : "off"}; the digest ${m.digest.on ? `on, at ${m.digest.at}` : "off"}; Jarvis ${m.jarvis.interrupt ? "speaks up" : "stays quiet"} in a talk when something needs the owner.`);
    if (p?.build) out.push(`Build ${p.build}.`);
    return out.join(" ");
  },
};

export const checkProject: JarvisTool = {
  name: "check_project",
  description: "Runs a project's checks (what shogun-flow needs: git, gh, tmux, the agent, the tracker, branch protection, the phone) and reads only what fails or warns, the sandbox probe's verdict, and what blocks starting.",
  parameters: { properties: { project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" } }, required: ["project"] },
  mark: (args) => `checking ${short(text(args, "project", 80))}`,
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const [{ checks }, setup] = await Promise.all([ctx.call<{ checks: Check[] }>("GET", api(project, "/checks")), ctx.call<SetupView>("GET", api(project, "/setup")).catch(() => null)]);
    const failing = checks.filter((c) => !c.ok);
    const warning = checks.filter((c) => c.ok && c.warn);
    const out: string[] = [];
    if (failing.length) out.push(`Failing: ${failing.map((c) => `${c.name}, ${c.detail}${c.fix ? `; to fix: ${c.fix}` : ""}`).join(". ")}.`);
    if (warning.length) out.push(`Warning: ${warning.map((c) => `${c.name}, ${c.detail}`).join(". ")}.`);
    if (!failing.length && !warning.length) out.push(`Every check passes on ${short(project)}.`);
    const probe = setup?.probe;
    if (probe) out.push(probe.running ? "The sandbox probe is running now." : probe.proven ? "The sandbox probe proved the sandbox holds." : probe.failed ? `The sandbox probe failed: ${probe.detail}` : `The sandbox probe has no verdict yet: ${probe.detail}`);
    if (setup && !setup.started && setup.blockers.length) out.push(`Before it can start: ${setup.blockers.map((b) => b.detail).join("; ")}.`);
    return out.join(" ");
  },
};

/** A number argument, whole, in a range; throws with what it needs. */
function wholeArg(args: ToolArgs, key: string, min: number, max: number): number {
  const v = args[key];
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${key} is a whole number from ${min} to ${max}.`);
  return n;
}

function onArg(args: ToolArgs): boolean {
  const v = typeof args.on === "string" ? args.on.trim().toLowerCase() : args.on;
  if (v === true || v === "true" || v === "on" || v === "yes") return true;
  if (v === false || v === "false" || v === "off" || v === "no") return false;
  throw new Error(`"on" is true or false.`);
}

export const setMachineCap: JarvisTool = {
  name: "set_machine_cap",
  description: "Changes the machine's cap: how many agents run at once over every project together. Not a project's own cap: that is change_setting with dispatch.maxAgents.",
  parameters: { properties: { max: { type: "number", description: "Agents at once over every project, 1 to 50" } }, required: ["max"] },
  acts: true,
  mark: (args) => `the machine's cap to ${text(args, "max", 10)}`,
  async readback(args, ctx) {
    const max = wholeArg(args, "max", 1, 50);
    const m = await ctx.call<MachineAnswer>("GET", "/api/machine");
    if (m.home.maxAgents === max) throw new Error(`The machine's cap is ${max} already.`);
    return `Change the machine's cap, over every project together, from ${m.home.maxAgents} to ${max} agents at once? Each project's own cap stays as it is.`;
  },
  async run(args, ctx) {
    const max = wholeArg(args, "max", 1, 50);
    const m = await ctx.call<MachineAnswer>("POST", "/api/machine", { maxAgents: max });
    return `Done: the machine runs at most ${m.home.maxAgents} agents at once over every project.`;
  },
};

export const setPhone: JarvisTool = {
  name: "set_phone",
  description: "Turns the phone's notifications on or off for every project. Its server and topic are set on the Machine page only.",
  parameters: { properties: { on: { type: "boolean", description: "true to turn the phone on, false to turn it off" } }, required: ["on"] },
  acts: true,
  mark: (args) => `the phone ${args.on === true || args.on === "true" || args.on === "on" ? "on" : "off"}`,
  async readback(args, ctx) {
    const on = onArg(args);
    const m = await ctx.call<MachineAnswer>("GET", "/api/machine");
    if (on && !m.phone.set) throw new Error("The phone is not set up: its topic is set on the Machine page, never by voice.");
    if (m.phone.on === on) throw new Error(`The phone is ${on ? "on" : "off"} already.`);
    return on ? "Turn the phone on, so cards that need you reach it, for every project?" : "Turn the phone off for every project? Nothing reaches it until it is on again.";
  },
  async run(args, ctx) {
    const on = onArg(args);
    await ctx.call("POST", "/api/machine", { phone: { on } });
    return `Done: the phone is ${on ? "on" : "off"} for every project.`;
  },
};

export const testPhone: JarvisTool = {
  name: "test_phone",
  description: "Sends a test notification to the owner's phone, with the machine's settings.",
  parameters: { properties: {} },
  acts: true,
  mark: () => "a test to the phone",
  async readback(_args, ctx) {
    const m = await ctx.call<MachineAnswer>("GET", "/api/machine");
    if (!m.phone.set) throw new Error("The phone is not set up: its topic is set on the Machine page.");
    return "Send a test notification to your phone?";
  },
  async run(_args, ctx) {
    await ctx.call("POST", "/api/machine/phone/test");
    return "Sent: a test is on its way to the phone.";
  },
};

export const setDigest: JarvisTool = {
  name: "set_digest",
  description: "Turns the digest on or off: a short message to the phone at set times of day with what shipped, what is stuck and what waits. Optionally sets its times.",
  parameters: {
    properties: {
      on: { type: "boolean", description: "true to turn the digest on, false to turn it off" },
      at: { type: "string", description: "Times of day, 24-hour, comma separated: 08:30, 18:30. Leave out to keep them" },
    },
    required: ["on"],
  },
  acts: true,
  mark: (args) => `the digest ${args.on === true || args.on === "true" || args.on === "on" ? "on" : "off"}${text(args, "at", 60) ? ` at ${text(args, "at", 60)}` : ""}`,
  async readback(args, ctx) {
    const on = onArg(args);
    const at = text(args, "at", 100);
    if (at && !digestSlots(at)) throw new Error(`"${at}" is not times of day: say them as 08:30, 18:30.`);
    const m = await ctx.call<MachineAnswer>("GET", "/api/machine");
    const times = at || m.digest.at;
    if (m.digest.on === on && (!at || at === m.digest.at)) throw new Error(`The digest is ${on ? `on, at ${m.digest.at},` : "off"} already.`);
    return on ? `Turn the digest on, at ${times}, for every project?${m.phone.set && m.phone.on ? "" : " The phone is not on, so it is kept on the board only."}` : "Turn the digest off?";
  },
  async run(args, ctx) {
    const on = onArg(args);
    const at = text(args, "at", 100);
    const m = await ctx.call<MachineAnswer>("POST", "/api/machine", { digest: { on, ...(at ? { at } : {}) } });
    return `Done: the digest is ${m.digest.on ? `on, at ${m.digest.at}` : "off"}.`;
  },
};

/** A log line as it is said: its local time, without the stack's frames. */
export function logWords(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (/^\s+at\s/.test(l)) continue;
    if (/^\s/.test(l)) {
      if (out.length) out[out.length - 1] += `; ${l.trim()}`;
      continue;
    }
    const m = l.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(.*)$/);
    if (!m) {
      out.push(l.trim());
      continue;
    }
    const d = new Date(m[1]!);
    const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    const said = m[2]!.replace(/#(\w)/g, "$1");
    out.push(/^error:/.test(said) ? `At ${hhmm}, an error: ${said.replace(/^error:\s*/, "")}` : `At ${hhmm}: ${said}`);
  }
  return out;
}

export const readLog: JarvisTool = {
  name: "read_log",
  description: "Reads the daemon's log, the latest entries: what each dispatch pass decided, runs started and ended, merges, and errors, without stack traces. Use it when the owner asks why nothing started or what went wrong.",
  parameters: { properties: { lines: { type: "number", description: "How many entries, 20 at most; 8 when left out" } } },
  mark: () => "reading the log",
  async run(args, ctx) {
    const n = args.lines == null || args.lines === "" ? 8 : wholeArg(args, "lines", 1, 20);
    const { lines } = await ctx.call<{ lines: string[] }>("GET", `/api/machine/log?n=${n}`);
    const said = logWords(lines);
    if (!said.length) return "The log is empty: the daemon has written nothing yet.";
    return `The last ${said.length} ${said.length === 1 ? "entry" : "entries"}, oldest first. ${said.map((l) => l.replace(/[.\s]+$/, "")).join(". ")}.`;
  },
};

export const listSecrets: JarvisTool = {
  name: "list_secrets",
  description: "Lists the secrets shogun-flow knows, each with what it is for and whether it is set. Never a value: secrets are set on the Machine page only.",
  parameters: { properties: {} },
  mark: () => "listing the secrets",
  async run(_args, ctx) {
    const { secrets } = await ctx.call<{ secrets: Array<{ name: string; what: string; source: string | null; error: string | null }> }>("GET", "/api/secrets");
    const out = secrets.map((s) => `${s.name}, ${s.what}: ${s.source ? "set" : "not set"}.`);
    if (secrets.some((s) => s.error)) out.push("The secrets file could not be read: open the Machine page.");
    return `${out.join(" ")} They are set on the Machine page, never by voice.`;
  },
};

export const removeWorktree: JarvisTool = {
  name: "remove_worktree",
  description: "Removes a worktree a run left behind, one no live run uses, as the Machine page's remove does. machine_status says how many are left; name one by its folder name.",
  parameters: {
    properties: {
      project: { type: "string", description: "The project as the brief names it: owner/name, or its short name" },
      name: { type: "string", description: "The worktree's folder name" },
    },
    required: ["project", "name"],
  },
  acts: true,
  mark: (args) => `remove worktree ${text(args, "name", 80)}`,
  async readback(args, ctx) {
    const project = projectArg(args, ctx);
    const name = text(args, "name", 200);
    const m = await ctx.call<MachineAnswer>("GET", "/api/machine");
    const left = m.worktrees.filter((w) => w.project === project);
    const w = left.find((x) => x.name === name);
    if (!w) throw new Error(`No worktree ${name || "by that name"} is left behind in ${short(project)}.${left.length ? ` Left behind: ${left.map((x) => x.name).join(", ")}.` : ""}`);
    const why = w.issue ? `, left by the run on issue ${w.issue}${w.endedAt ? ` that ended ${ago(w.endedAt, ctx.now())}` : ""}` : ", which no run names";
    return `Remove the worktree ${name} of ${short(project)}${why}? Anything not committed in it is lost.`;
  },
  async run(args, ctx) {
    const project = projectArg(args, ctx);
    const name = text(args, "name", 200);
    const r = await ctx.call<{ note?: string }>("DELETE", api(project, `/worktrees/${encodeURIComponent(name)}`));
    return `Removed the worktree ${name}${r.note ? `: ${r.note}` : ""}.`;
  },
};

export const machineTools: JarvisTool[] = [machineStatus, checkProject, setMachineCap, setPhone, testPhone, setDigest, readLog, listSecrets, removeWorktree];
