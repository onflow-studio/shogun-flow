import type { AccountView } from "../core/accounts.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AttentionView, CombinedPipeline, HomeSentence, NeedItem, NextView, ProjectPipeline, ProjectPulse, RecentItem, StageSummary, StoppedItem } from "../attention.ts";
import type { Config } from "../config.ts";
import type { FloorAgent, FloorView } from "../floor.ts";
import type { DigestLine } from "../digest.ts";
import type { PipelineStage } from "../pipeline.ts";
import type { DispatchPlan, Machine, MachineLimits, Mode } from "../core/dispatcher.ts";
import type { Role as CoreRole } from "../core/roles.ts";
import type { LineItem, MergeItem } from "../core/runs.ts";
import type { Heartbeat } from "./heartbeat.ts";
import { slugHash } from "../hues.ts";
import { NOT_ALLOWED } from "../remote.ts";
import { useAnswered } from "./answering.ts";
import { reads } from "./reads.ts";
import type { Card, Deploy, EventRow, FinishedRun, HrMessage, MergedPr, Run, TokenStats, TouchStats, Usage } from "../core/types.ts";

export type { Card, Deploy, EventRow, FinishedRun, HrMessage, LineItem, MergedPr, MergeItem, Mode, Run, TokenStats, TouchStats, Usage };
export type { HrView } from "../core/hr.ts";
export type { PlanCard, PlanMove, PlanView } from "../plan.ts";
export type { LinedUp, LinedUpIssue, NowItem, NowStage, Suggestion, WhatsNextView } from "../whatsnext.ts";
export type { AccountSeries, Sample, Slice } from "../core/metrics.ts";
import type { LoginFolder } from "../home.ts";
export type { LoginFolder };
export type { FloorAgent, FloorView, DigestLine };
import type { ChartRole } from "../chart.ts";
import type { FeedRun } from "../team.ts";
export type { ChartRole };

/** `GET /api/feed`: a run in the feed across every project, with its project. */
export type FeedEntry = FeedRun & { project: string };
export type { AccountView } from "../core/accounts.ts";

/** A role as `GET /api/p/:project/roles` gives it: with when it runs, in words, and whether the project turned it off. */
export type Role = CoreRole & { when: string; off: boolean };
export type { PipelineItem, PipelineView } from "../pipeline.ts";
export type { FeedRun, RoleCard, TeamView } from "../team.ts";
export type { ParkView } from "../core/park.ts";
import type { ParkView } from "../core/park.ts";
export { issueRef } from "../core/outcome.ts";

export type BoardCard = Card & { run: Run | null };

/** `GET /api/p/:project/home`: the headline, what needs you, what has stopped, and the stage strip. */
export type HomeView = AttentionView & { stages: PipelineStage[] };
export type { CombinedPipeline, HomeSentence, NeedItem, NextView, PipelineStage, ProjectPipeline, ProjectPulse, RecentItem, StageSummary, StoppedItem };
/** `GET /api/p/:project/timeline`: the project's issues in motion, one line each, by day. */
import type { AuditPull } from "../audit.ts";
export type { AuditPull };
export type { TimelineCard, TimelineDay, TimelineItem, TimelineRun, TimelineStage, TimelineStep, TimelineView } from "../timeline.ts";

/** `GET /api/p/:project/done`: the merged counts, the numbers per merged pull request, and the merged pull requests. */
export interface DoneView {
  /** Merged in the last 24 hours and the last 7 days. */
  merged: { day: number; week: number };
  /** Of those, the ones shogun-flow merged on its own (auto-merge). */
  auto: { day: number; week: number };
  touches: TouchStats[];
  tokens: TokenStats[];
  /** When the project started (its first event or run), and the daemon's clock: a window longer than the project's life says so. */
  since: number | null;
  now: number;
  pullRequests: MergedPr[];
  /** The median from merge to live, in ms, over the shipped merges; null without a deploy workflow or a merge that went live. */
  liveMedian: number | null;
}

export interface Settings {
  maxAgents: number;
  readyLabel: string;
  model: string | null;
  permissions: "auto" | "ask" | null;
  comment: boolean;
  holdLabel: string;
  autoMerge: boolean;
  mergeMethod: "squash" | "merge" | "rebase";
  /** The backlog pull's switch on this machine, how many issues it keeps queued, and the label of the next list. */
  pull: boolean;
  pullTarget: number;
  nextLabel: string;
  /** The project's goal, what the product manager reads the backlog against; empty without one. */
  goal: string;
  /** Whether a role on the project reads the goal (`{{goal}}`): Planning shows the goal only then, or once one is written. */
  goalRead?: boolean;
  /** The goal the product manager suggests while the project has none; null (or absent) otherwise. */
  goalSuggestion?: { text: string; ts: number } | null;
}

export interface State {
  project: string;
  baseBranch: string;
  mode: Mode;
  settings: Settings;
  machine: Machine & { limits: MachineLimits };
  plan: (DispatchPlan & { at: number; error: string | null }) | null;
  runs: Run[];
  /** How many of `runs` wait for the owner: they hold no place under the cap. */
  waiting?: number;
  recent: FinishedRun[];
  touches: TouchStats[];
  tokens: TokenStats[];
  cards: BoardCard[];
  /** The cards the owner snoozed, soonest back first: the inbox's folded section, out of every count. */
  /** The issues the owner parked on something outside the repository, each with what it waits for. */
  parks: ParkView[];
  snoozed: BoardCard[];
  /** False until the project is started from its setup page: the board shows setup instead of home. */
  started: boolean;
  /** When the daemon last looked at the tracker, when it looks next, and when it started. */
  heartbeat: Heartbeat;
}

/** One project's row on the overview. */
export interface ProjectRow {
  project: string;
  /** Its hue, kept with it on the daemon's list. */
  hue: number;
  /** Its team, the owner's grouping kept on the daemon's list; null in no team. */
  team: string | null;
  mode: Mode;
  permissions: "auto" | "ask" | null;
  maxAgents: number;
  runs: number;
  queue: number;
  held: string | null;
  touches: TouchStats;
  tokensToday: Usage;
  /** False while the project is being set up. */
  started: boolean;
  /** What needs the owner there, what has stopped, and its own strip. */
  pipeline: ProjectPipeline;
  /** Its row on Home: what it is doing in five words or fewer, when it last worked, and its own sentence. */
  pulse: ProjectPulse;
  /** Its panel on Home's floor: the agents at work, the issues on the stages, the pulse line. */
  floor: FloorView;
  /** Its roles on Home's chart, each with its live runs and numbers. */
  roles: ChartRole[];
}

export interface Overview {
  /** When the daemon started. */
  startedAt: number;
  /** Jarvis is on: its page sits above Home in the rail. */
  jarvis?: boolean;
  /** The usage limit sessions are stopped on (`Claude's usage limit, resumes ~11:00`), for the status line; null when none. */
  limit?: string | null;
  maxAgents: number;
  /** Every open run, over every project. */
  live: number;
  /** How many of them wait for the owner: they hold no place under the cap. */
  waiting?: number;
  /** The runs at work in the projects the board serves. */
  runs: Run[];
  machine: (Machine & { limits: MachineLimits }) | null;
  tokensToday: Usage;
  /** Home's one sentence over every project. */
  sentence: HomeSentence;
  /** Whether the work is moving, the owner's questions left out: Home's second line. */
  working: HomeSentence;
  projects: ProjectRow[];
  /** Every project's needs, stopped and stages added up. */
  pipeline: CombinedPipeline;
  problems: Array<{ repo: string; error: string }>;
  cards: BoardCard[];
  /** Every project's snoozed cards, soonest back first. */
  snoozed: BoardCard[];
  /** The latest digest (`src/digest.ts`), folded under Home's sentence; null before the first. */
  digest: { at: number; lines: DigestLine[] } | null;
}

export interface RunDetail {
  run: Run;
  /** The open revert pull request of the run's merged one, if the owner reverted it. */
  revertedBy?: number | null;
  events: EventRow[];
  cards: Card[];
  screen: string;
  attach: string;
}

/** Whether the daemon is kept running, and the command that changes it. */
export interface ServiceView {
  kept: boolean;
  line: string;
}

/** The phone as the machine has it, for every project: set up (a topic is set), on, its server, and what its check says. */
export interface MachinePhone {
  set: boolean;
  on: boolean;
  server: string;
  check: Check;
}

/** `GET /api/machine`: the machine's own settings. `POST /api/machine` `{ maxAgents?, phone?: { on?, server? } }` answers it too; `POST /api/machine/phone/test` sends a test. */
export interface MachineView {
  home: { maxAgents: number; port: number };
  defaults: { maxAgents: number; server: string; digestAt: string };
  phone: MachinePhone;
  /** The digest's switch and times of day (`src/digest.ts`). */
  digest: { on: boolean; at: string };
  /** The CTO (`src/core/cto.ts`): its switch for every project on the machine, and whether its day's decisions go to the phone. */
  cto: { on: boolean; digest: boolean };
  /** Jarvis (`src/jarvis.ts`): its switch, whether it speaks up in a talk (`src/jarvis-alerts.ts`), the ElevenLabs agent it talks through, and whether the key is set. */
  jarvis: { on: boolean; interrupt: boolean; music: boolean; agentId: string | null; name: string | null; key: boolean };
  transcribe?: { available: boolean; model: string };
  /** The agents' accounts with their headroom (`src/core/accounts.ts`). */
  accounts: AccountView[];
  /** Where an added account's login lives when the owner gives no folder. */
  accountsDir: string;
  /** The folders found on this machine a login may live in, for the add form (`loginFolders` in `src/home.ts`). */
  folders: LoginFolder[];
  /** The daemon's loops with their last tick (`src/core/loops.ts`). */
  loops: Array<{ name: string; everyMs: number; lastTick: number | null; lastDone: number | null; running: boolean; restarts: number }>;
  /** The worktrees no live run uses, over every project, each with the run that left it. */
  worktrees: Array<{ project: string; name: string; run: string | null; issue: string | null; endedAt: number | null }>;
  /** Remote access over a private network (`src/remote.ts`): the settings, the last use, one line, and the instructions per way of serving. */
  remote: RemoteView;
}

export interface RemoteView {
  on: boolean;
  hosts: string[];
  header: string;
  allow: string[];
  last: { identity: string; at: number } | null;
  line: string;
  instructions: Array<{ kind: "mesh" | "ssh"; title: string; command: string; lines: string[] }>;
}

/** A one-time key that lets one more browser in (`POST /api/board/key`): the links it goes in, and when it stops being good. */
export interface BoardKeyView {
  key: string;
  expires: number;
  links: Array<{ where: string; url: string }>;
}


export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
  /** Ok, nothing waits on it, but the owner should know. */
  warn?: boolean;
}

export type { Config };

/** A project's `shogun.config.json` with its defaults, and the machine's settings. */
export type { Uncommitted } from "../uncommitted.ts";

export interface ConfigView {
  /** How agents may act, the local stack and auto-merge as this machine chose them; the rest as the file has it. */
  config: Config;
  /** How agents may act, the local stack and auto-merge as the committed file has them: a suggestion until chosen on this machine. */
  shared: { permissions: "auto" | "ask" | null; autoMerge: boolean; localStack: boolean };
  /** The owner said yes on this machine to auto-merge with no branch protection. */
  unprotectedAcknowledged: boolean;
  defaults: Config;
  home: { maxAgents: number };
  homeDefaults: { maxAgents: number };
  envFile: EnvFileView | null;
}

/**
 * `POST /api/p/:project/env`: changes the project's environment file by key. Values go in, never
 * out. With no `agent.envFile` yet, the file is made at `~/.shogun/env/<owner>__<name>.env` (mode
 * 600) and the config points at it. Answers `{ envFile: EnvFileView }`, or 400 with `fields` keyed
 * `env.<KEY>` (`env.new` for a key that is not a variable name).
 */
export interface EnvChange {
  set?: Record<string, string>;
  remove?: string[];
}

/** The project's environment file as the board sees it: its path and the names it sets, never a value. */
export interface EnvFileView {
  path: string;
  file: string;
  names: string[];
  ignored: string[];
  /** Names that would give gh or git a login inside the sandbox: never passed to a session. */
  logins: string[];
  error: string | null;
}

/**
 * One repository from `GET /api/github/repos?q=<text>&page=<n>`, which answers
 * `{ repos: RepoChoice[], exact: string | null, more: boolean }`: across every owner gh can see, the
 * clones on this machine that match first; `exact` the repository a pasted URL or a full
 * `owner/name` names, when GitHub has it; `more` whether the next page has something.
 */
export interface RepoChoice {
  /** `owner/name`. */
  slug: string;
  description: string | null;
  private: boolean;
  archived: boolean;
  /** GitHub's issues are on: needed unless issues come from Linear. */
  hasIssues: boolean;
  /** ISO time of the last push, or null. */
  pushedAt: string | null;
  /** A clone of it on this machine (its origin is this repository), or null. */
  local: string | null;
  /** Already on the list of projects. */
  served: boolean;
  /** Where it would be set up: its clone, else the folder a new clone goes into (where this machine's other clones are, else `~/code`). */
  cloneTo: string;
}

/**
 * `POST /api/projects/add`: puts a repository on the list, set up as `shogun-flow init` does (the
 * labels, `shogun.config.json`, `.shogun/`), not started. `path` is the clone to use, or with `clone`
 * the folder to clone into (it must not exist yet). Answers `{ project }` (the slug now served), or
 * 400 `{ error, fields? }` with `fields.path` for a path problem.
 */
export interface AddRepo {
  slug: string;
  path: string;
  clone?: boolean;
}

/** One open issue as the audit sees it. */
export interface AuditIssue {
  id: string;
  title: string;
  url: string;
  labels: string[];
  /** Where it stands for shogun-flow: queued to build, to plan, at work, handed over, kept out by a skip label, or just open. */
  state: "ready" | "plan" | "working" | "review" | "skipped" | "next" | "open";
  /** Why it would not start yet (`waits for #3`, `waits for its sub-issues (#4, #5)`), or null. */
  waits: string | null;
  /** What could stall a builder on it: no "done when" in its description, too large for one pull request, a parent of other issues. */
  flags: Array<"no-done-when" | "large" | "parent">;
}

/** Something in the backlog that would stall shogun-flow, with what fixes it. */
export interface AuditFinding {
  kind: "nothing-ready" | "skip-label" | "no-done-when" | "large";
  /** One line, lowercase, in the board's voice. */
  detail: string;
  /** The issues it is about, by id. */
  issues: string[];
  /** For `skip-label`: the label to add to `tracker.skipLabels` so issues carrying it never start. */
  label?: string;
}

/**
 * `GET /api/p/:project/issues/audit`: the open issues and what in them would stall a run. Answers
 * `IssueAudit`, or 400 `{ error }` when the tracker cannot be read. `POST /api/p/:project/issues/mark`
 * with `{ ready?: string[], plan?: string[], off?: string[] }` queues issues to build or to plan (a
 * label, or Linear's ready state), or takes them off both queues, and answers the new audit.
 */
export interface IssueAudit {
  /** The backlog pull as the board shows it: its switch, its target, the next list ranked, and what the next pass does. */
  pull?: AuditPull;
  counts: { open: number; ready: number; plan: number; working: number; review: number; skipped: number; waiting: number };
  findings: AuditFinding[];
  /** Every open issue, oldest first. */
  issues: AuditIssue[];
  /** The labels that keep an issue from starting (`tracker.skipLabels`). */
  skipLabels: string[];
  /** Whether issues can be queued to plan. */
  canPlan: boolean;
  /** The tracker's new-issue page, for a repository with no open issue yet. */
  newIssue: { url: string; where: "github" | "linear" };
  /** The product manager's open proposals by issue: the card to open, the move, and what it is in words. */
  proposals?: Record<string, Array<{ card: number; move: string; what: string }>>;
}

/**
 * `GET /api/p/:project/merge`: the pull requests handed to the owner, as the code host has them now.
 * `POST /api/p/:project/merge/:pr` merges one that is green and has no conflicts, or answers 400
 * `{ error }` saying why it did not.
 */
export interface MergeQueue {
  autoMerge: boolean;
  method: "squash" | "merge" | "rebase";
  holdLabel: string;
  /** The merge line: the reviewed pull requests auto-merge merges one at a time, first first, then the ones out of line for now. */
  line: LineItem[];
  pullRequests: MergeItem[];
}

/** A section of the setup page, as it stands now. */
export interface SetupSection {
  key: "checks" | "tracker" | "agent" | "issues" | "phone";
  /** `failing`: something is wrong that blocks agents (a check that fails, a tracker that cannot be read). */
  state: "done" | "todo" | "failing";
  /** Nothing waits on it: the phone. */
  optional: boolean;
  /** One line: what is true now, or exactly what to do. Never a secret's value. */
  detail: string;
  /** What to know before going on: the agent's differences from Claude Code. */
  notes?: string[];
  /** What the owner should know that blocks nothing: the base branch is not protected. */
  warnings?: string[];
  /** Plain lines to know about the choice made: what prompts off leaves outside the sandbox. */
  lines?: string[];
}

/**
 * `GET /api/p/:project/setup`. A project that was never started shows the setup page instead of
 * its home. `POST /api/p/:project/setup/start` starts it (it goes live) and answers this view, or
 * 400 with the blockers' details; `POST /api/p/:project/setup/again` puts it back into setup (a
 * dry run, the setup page) and answers this view.
 */
export interface SetupView {
  /** Started once: going live from setup. A project that ever went live before this existed counts as started. */
  started: boolean;
  /** In this order: checks, tracker, agent, issues (optional), phone (optional). */
  sections: SetupSection[];
  /** What must be done before Start, each with the section that does it. Empty when it may start. */
  blockers: Array<{ section: SetupSection["key"]; detail: string }>;
  /** Auto-merge is on in the shared config and not on this machine: `POST /api/p/:project/setup/auto-merge` `{ on }` turns it on here. */
  sharedAutoMerge: boolean;
  /** The local stack is on in the shared config and not on this machine: `POST /api/p/:project/setup/local-stack` `{ on }` turns it on here. */
  sharedLocalStack: boolean;
  /** The base branch has no protection: auto-merge needs the owner's say-so on this machine first. Null when protected. */
  unprotected: { acknowledged: boolean } | null;
  /** The phone is the machine's: `machine`, set up (a topic is set); `on`, for every project; `project`, this project's cards reach it. */
  phone: { machine: boolean; on: boolean; project: boolean };
  /** The sandbox probe's verdict before Start; `failed`: `setup/start` asks first (`ask: "sandbox"`, then `{ sandbox: true }`). Null when no Claude Code session runs here. */
  probe: { proven: boolean; failed: boolean; running: boolean; detail: string } | null;
  /** What starting now would do, from the latest dry run: issue ids to build and to plan, how many more wait, and why the issues could not be read. */
  preview: { builds: string[]; plans: string[]; waiting: number; error: string | null };
}

/** Where a secret comes from; the board never sees its value. */
export interface SecretView {
  name: "LINEAR_API_KEY" | "SHOGUN_NTFY_TOPIC" | "OPENAI_API_KEY" | "ELEVENLABS_API_KEY";
  what: string;
  source: "env" | "board" | null;
  last4: string | null;
  error: string | null;
}

/** A secret the project keeps for its runs, by name: `always` when every run starts with it, `kept` while a value is kept. */
export interface GrantView {
  name: string;
  always: boolean;
  kept: boolean;
}

/** An error the API answered with, and the fields of the config it names. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly fields: Record<string, string> = {},
    /** What the daemon asks before it does it: `unprotected`, auto-merge with no branch protection. */
    readonly ask?: string,
  ) {
    super(message);
  }
}

/** The project the board shows, and every project the daemon serves, in the order of the list. */
let current: string | null = null;
let names: string[] = [];

/** A path of the API scoped to a project, the board's own by default. */
export function scoped(path: string, project = current): string {
  return `/api/p/${encodeURIComponent(project ?? "")}${path}`;
}

/** A page of the board: under `#/p/<project>` once there is more than one project; Inbox, Next, Now and Done are every project's, filtered to one. */
export function link(path: string, project = current): string {
  // The four board-wide views have no project page of their own: one project's is the view filtered to it.
  const board = /^\/(inbox|plan|next|now|done)$/.exec(path);
  if (board) return names.length > 1 && project ? `${path === "/now" ? "#/now" : `#${path}`}?project=${project}` : path === "/now" ? "#/" : `#${path}`;
  return names.length > 1 && project ? `#/p/${project}${path}` : `#${path}`;
}

/** The board's Home: one sentence and a row per project, at `#/`. */
export const HOME = "#/";

/** Each project's hue as the daemon keeps it. */
let hues = new Map<string, number>();

/** A project's hue: picked once and kept with it on the daemon (`hues.ts`), so neither moving it nor taking another off the list recolours it. */
export function projectIndex(project: string): number {
  return hues.get(project) ?? slugHash(project);
}

/** The list in the given order: the projects named first, as named, then any it left out. */
export function inOrder<T>(items: T[], order: string[], name: (item: T) => string): T[] {
  const at = (x: T) => {
    const i = order.indexOf(name(x));
    return i < 0 ? order.length : i;
  };
  return [...items].sort((a, b) => at(a) - at(b));
}

/** A read of the API. One the daemon leaves hanging (it is going away) gives up after `ms`, so it never holds the page; `signal` cancels it. */
export async function get<T>(path: string, signal?: AbortSignal, ms = 15_000): Promise<T> {
  const c = new AbortController();
  const late = setTimeout(() => c.abort(new Error("the daemon did not answer in time")), ms);
  const cancel = () => (clearTimeout(late), c.abort(signal?.reason));
  signal?.addEventListener("abort", cancel);
  try {
    // The daemon's token rides in the cookie its page set; the page never sees it.
    const r = await fetch(path, { signal: c.signal });
    const body = (await r.json()) as T & { error?: string };
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return body;
  } finally {
    clearTimeout(late);
    signal?.removeEventListener("abort", cancel);
  }
}

export async function del<T = unknown>(path: string): Promise<T> {
  const r = await fetch(path, { method: "DELETE", headers: { "content-type": "application/json" } });
  const out = (await r.json().catch(() => ({}))) as T & { error?: string; fields?: Record<string, string> };
  if (!r.ok) throw new ApiError(out.error ?? r.statusText, out.fields);
  return out;
}

export async function post<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await r.json().catch(() => ({}))) as T & { error?: string; fields?: Record<string, string>; ask?: string };
  if (!r.ok) throw new ApiError(out.error ?? r.statusText, out.fields, out.ask);
  return out;
}

/**
 * The board's state, refetched whenever the daemon says something changed or the page asks for
 * another project. It brings the overview too, Home's sentence and rows. `tick` moves with it;
 * `reload` asks again now, for an action whose answer the page should not wait on the stream for.
 * `outdated` turns on when the daemon serves another build of the board than the one running here.
 */
export function useBoard(wanted: string | null): { state: State | null; overview: Overview | null; projects: string[]; offline: boolean; locked: boolean; empty: boolean; outdated: boolean; tick: number; reload(): Promise<void>; reorder(order: string[]): Promise<void>; setTeam(project: string, team: string | null): Promise<void> } {
  const [state, setState] = useState<State | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [projects, setProjects] = useState<string[]>([]);
  const [offline, setOffline] = useState(false);
  // The guard refused this browser: it was never let in (no cookie), which no retry mends.
  const [locked, setLocked] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [tick, setTick] = useState(0);
  const [outdated, setOutdated] = useState(false);
  const build = useRef<string | null>(null);
  const want = useRef(wanted);
  want.current = wanted;
  const reload = useRef<() => Promise<void>>(async () => {});
  /** The order the owner just dropped, held over reads that left before the daemon took it. */
  const moving = useRef<string[] | null>(null);
  useEffect(() => {
    let alive = true;
    /** One read of the board; true when everything arrived. */
    const once = async (): Promise<boolean> => {
      try {
        const list = await get<{ build: string | null; projects: Array<{ project: string; hue: number }> }>("/api/projects");
        // The first build seen is this page's own; vite's dev server is never the built board.
        if (list.build && !import.meta.env.DEV) {
          build.current ??= list.build;
          if (alive && list.build !== build.current) setOutdated(true);
        }
        hues = new Map(list.projects.map((p) => [p.project, p.hue]));
        const served = moving.current ? inOrder(list.projects.map((p) => p.project), moving.current, (p) => p) : list.projects.map((p) => p.project);
        const asked = want.current;
        current = asked && served.includes(asked) ? asked : served.includes(current ?? "") ? current : (served[0] ?? null);
        names = served;
        if (!alive) return true;
        setLocked(false);
        setEmpty(!current);
        setOffline(false);
        setProjects(served);
        if (!current) {
          setState(null);
          return true;
        }
        // The daemon answered the list a moment ago, so it is there: a read it is slow on keeps what the board shows
        // and is asked again (`reads`), never "the daemon is not answering". What did arrive is shown.
        const [s, o] = await Promise.allSettled([get<State>(scoped("/state")), get<Overview>("/api/overview")]);
        if (!alive) return true;
        const refused = [s, o].some((r) => r.status === "rejected" && (r.reason as Error).message === NOT_ALLOWED);
        if (refused) setLocked(true);
        if (s.status === "fulfilled" && s.value.project !== current) return true;
        if (s.status === "fulfilled") setState(s.value);
        if (o.status === "fulfilled") setOverview(moving.current ? { ...o.value, projects: inOrder(o.value.projects, moving.current, (r) => r.project) } : o.value);
        if (s.status === "fulfilled" || o.status === "fulfilled") setTick((t) => t + 1);
        return refused || (s.status === "fulfilled" && o.status === "fulfilled");
      } catch (e) {
        if (!alive) return true;
        if ((e as Error).message === NOT_ALLOWED) {
          setLocked(true);
          return true;
        }
        setOffline(true);
        return false;
      }
    };
    // A burst of changes reads the board once more after the read in flight, never once per change (`reads`).
    const board = reads(once);
    const load = board.load;
    reload.current = load;
    // The machine's figures and Home's sentence move without an event: the overview is asked again every 30 s,
    // but never beside a read already out, the board's or the last tick's.
    let ticking = false;
    const timer = setInterval(() => {
      if (!names.length || ticking || board.busy()) return;
      ticking = true;
      get<Overview>("/api/overview")
        .then((o) => alive && setOverview(o))
        .catch(() => {})
        .finally(() => (ticking = false));
    }, 30_000);
    // The browser retries a dropped stream on its own, but gives up on one the daemon refused: open it again then.
    let source: EventSource;
    const listen = () => {
      source = new EventSource("/api/events");
      source.addEventListener("changed", () => void load());
      // A stream the browser gave up on was refused, not dropped: one read says why (this browser not let in, or the daemon gone).
      // Let in meanwhile, the stream opens and its first change reads the board.
      source.onerror = () => {
        setOffline(true);
        if (source.readyState === EventSource.CLOSED) void load();
      };
      source.onopen = () => setOffline(false);
    };
    listen();
    const retry = setInterval(() => {
      if (source.readyState === EventSource.CLOSED) listen();
    }, 5_000);
    return () => {
      alive = false;
      board.stop();
      clearInterval(timer);
      clearInterval(retry);
      source.close();
    };
  }, []);
  useEffect(() => {
    if (wanted && wanted !== current) void reload.current();
  }, [wanted]);
  const again = useRef(() => reload.current()).current;
  // The new order shows at once; the daemon keeps it, and a refusal puts the daemon's back.
  const reorder = useRef(async (order: string[]) => {
    moving.current = order;
    names = order;
    setProjects(order);
    setOverview((o) => o && { ...o, projects: inOrder(o.projects, order, (r) => r.project) });
    try {
      await post("/api/projects/order", { projects: order });
    } finally {
      if (moving.current === order) moving.current = null;
      await reload.current();
    }
  }).current;
  // A project's team shows at once; the daemon keeps it.
  const setTeam = useRef(async (project: string, team: string | null) => {
    setOverview((o) => o && { ...o, projects: o.projects.map((r) => (r.project === project ? { ...r, team } : r)) });
    try {
      await post("/api/projects/team", { project, team });
    } finally {
      await reload.current();
    }
  }).current;
  // A card answered at a click is out of every view and count at once, whatever the last read still lists.
  const shown = useAnswered(overview, state);
  return { state: shown.state, overview: shown.overview, projects, offline, locked, empty, outdated, tick, reload: again, reorder, setTeam };
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
}

/** How long something has run, to the second: 45s, 12m 05s, 1h 02m 05s. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m ${pad(s % 60)}s`;
}

/** A token count in a few characters: 950, 12.3k, 4.1M. */
export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const [v, unit] = n < 1e6 ? [n / 1e3, "k"] : n < 1e9 ? [n / 1e6, "M"] : [n / 1e9, "B"];
  return `${v < 100 ? Number(v.toFixed(1)) : Math.round(v)}${unit}`;
}

interface Clock {
  now: number;
  subs: Set<() => void>;
  timer?: ReturnType<typeof setInterval>;
  subscribe(on: () => void): () => void;
}
const clocks = new Map<number, Clock>();

/** One timer per pace, shared by every component on it, and stopped when the last one goes. */
function clockOf(ms: number): Clock {
  let c = clocks.get(ms);
  if (c) return c;
  const clock: Clock = {
    now: Date.now(),
    subs: new Set(),
    subscribe(on) {
      if (!clock.subs.size) {
        clock.now = Date.now();
        clock.timer = setInterval(() => {
          clock.now = Date.now();
          for (const s of clock.subs) s();
        }, ms);
      }
      clock.subs.add(on);
      return () => {
        clock.subs.delete(on);
        if (!clock.subs.size) clearInterval(clock.timer);
      };
    },
  };
  clocks.set(ms, clock);
  return clock;
}

/** A clock that re-renders every `ms`, so elapsed times move. Keep it in the small component that shows the time, never a page's. */
export function useNow(ms = 1000): number {
  const c = clockOf(ms);
  return useSyncExternalStore(c.subscribe, () => c.now, () => c.now);
}
