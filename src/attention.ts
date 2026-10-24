// Home's question, "is anything stuck or waiting on me?", from what the pipeline already knows: what
// needs the owner (open cards, pull requests handed over) and what has quietly stopped moving, each
// with the reason in plain words. Pure: the API gathers the inputs.
import { type ParkView } from "./core/park.ts";
import { forAPlace, type Mode } from "./core/dispatcher.ts";
import { type Card, NO_CHECKS_MS, ON_BACKGROUND, ON_LIMIT, type Run } from "./core/types.ts";
import { issueRef } from "./core/outcome.ts";
import { holdOf, mergedLine, type PipelineItem, type PipelineStage, type PipelineView, type StageKey } from "./pipeline.ts";

/** Something that needs the owner: an open card, or a pull request waiting for them. */
export interface NeedItem {
  kind: "card" | "pr";
  /** The card's kind (`ask`, `permission`, …), or `pr`. */
  label: string;
  issue: string;
  title: string;
  /** One line: the card's question, or what the pull request waits for. */
  detail: string;
  run: string | null;
  pr: number | null;
  /** The board's page that answers it, as a path (`/inbox`, `/merge`). */
  page: string;
  at: number;
}

/** Something that stopped moving, with why. */
export interface StoppedItem {
  /** `limit`: the agent's usage limit, said once for every session and place it holds. */
  kind: "issue" | "place" | "pr" | "run" | "limit";
  issue: string | null;
  title: string;
  /** Why it does not move, in plain words. */
  reason: string;
  /** True when nothing needs doing: it only waits for a place. */
  quiet: boolean;
  run: string | null;
  pr: number | null;
  page: string;
  /** Since when it has not moved, when that is known. */
  since: number | null;
  /** A stuck issue's fix in place: the issues it waits for, to queue to build or, when `plan`, to plan. */
  fix?: { ids: string[]; plan: boolean };
}

/** A pull request that just merged or was handed over, for Home's recent list. */
export interface RecentItem {
  kind: "merged" | "handed";
  issue: string;
  title: string;
  pr: number | null;
  run: string | null;
  /** When it merged, or was handed over. */
  at: number;
  /** Done for a merge, the run for a hand-over. */
  page: string;
  /** On the overview, the project it is in. */
  project?: string;
}

/** What the next pass would start, or why nothing would. */
export interface NextView {
  /** One line: how many would start, or why none. */
  line: string;
  items: Array<{ issue: string; title: string; plan: boolean }>;
}

/** `GET /api/p/:project/home`: the headline, the two boxes, what the owner holds, recent and next, and the stage strip. */
export interface AttentionView {
  headline: string;
  needs: NeedItem[];
  stopped: StoppedItem[];
  /** Issues held by the owner's own choice (the project still in setup, a skip label): not stopped, only said quietly. */
  held: StoppedItem[];
  recent: RecentItem[];
  next: NextView;
}

export interface AttentionInput {
  mode: Mode;
  pipeline: PipelineView;
  /** The parked issues (`RunManager.parks`): by the owner, or by shogun-flow on the project's own work; held, each with its line. */
  parks?: ParkView[];
  /** The project's open cards, each with its run. */
  cards: Array<Card & { run: Run | null }>;
  live: Run[];
  /** Free places at the latest dispatch; 0 before the first one. */
  free: number;
  /** The latest time a place was taken or let go (a run started or ended); null when no run ever did. */
  lastChange: number | null;
  /** For a handed-over pull request, when its checks turned red; absent when they are not red. */
  redSince: Map<number, number>;
  /** For a pull request whose failing checks fail on the base branch too, when the hold began; absent when it is not held. */
  baseRed?: Map<number, number>;
  /** First failed code-host read for each run still waiting on that host. */
  codeHostWait?: Map<string, number>;
  /** The base branch's name, for what a held pull request waits for. */
  baseBranch?: string;
  /** Whether the tracker lets an issue be queued to plan; with the planner on, a stuck issue offers it. */
  canPlan?: boolean;
  /** How the owner queues an issue, for next when nothing is ready: "label an issue `ready`". */
  howToQueue?: string;
  /** The agent's usage limit its sessions are stopped on: the one line (`Claude's usage limit, resumes ~11:00`), since when, how many sessions. Null when none. */
  limit?: { line: string; since: number; runs: number } | null;
  /** Merged pull requests whose deploy failed, with the issue each came from and since when; absent while deploys are not followed or none failed. */
  deployFailed?: Array<{ pr: number; issue: string; title: string; run: string | null; since: number }>;
  /** False while the project is still on its setup page (`isStarted`): nothing of it has stopped, it is not live yet. */
  started?: boolean;
  now: number;
}

/** How many recent pull requests Home lists. */
export const RECENT = 5;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A place left idle this long while issues wait has stopped. */
export const PLACE_IDLE_MS = 30 * MINUTE;
/** A pull request red this long, with nobody on it, has stopped. */
export const RED_MS = HOUR;
/** A live run with no sign of work this long, and no card open, has stopped. */
export const RUN_QUIET_MS = 30 * MINUTE;

const OFF = "off until the project is live";

/** Held by the owner's own choice: the project not live yet, or a label that keeps the issue from starting. */
export const heldByOwner = (reason: string) => reason === OFF || reason.startsWith("labelled ");

export function duration(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))} min`;
  const h = Math.floor(ms / HOUR);
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function headline(needs: number, stopped: number): string {
  if (!needs && !stopped) return "Nothing needs you, nothing has stopped.";
  const first = needs ? `${count(needs, "thing needs", "things need")} you` : "Nothing needs you";
  if (!stopped) return `${first}.`;
  return `${first}, ${needs ? `${stopped} ${stopped === 1 ? "has" : "have"}` : `${count(stopped, "thing has", "things have")}`} stopped.`;
}

export function attentionView(i: AttentionInput): AttentionView {
  const stage = (key: string) => i.pipeline.stages.find((s) => s.key === key)?.items ?? [];
  const red = (pr: number | null) => (pr != null ? i.redSince.get(pr) : undefined);
  const redLong = (pr: number | null) => {
    const since = red(pr);
    return since != null && i.now - since >= RED_MS;
  };
  // Held by the base branch: its failing checks fail there too, so nobody is on it until the base is green.
  const byBase = (pr: number | null) => (pr != null ? i.baseRed?.get(pr) : undefined);
  const base = i.baseBranch ?? "the base branch";
  const waitsForBase = `waits for ${base}'s checks: the failing ones fail on ${base} too`;

  // Needs you: every open card but a report on a pull request listed below, then the pull requests handed over.
  // What is in the merge line waits for shogun-flow, not for the owner.
  const ready = stage("ready").filter((x) => !x.line);
  const readyPrs = new Set(ready.map((x) => x.pr));
  const needs: NeedItem[] = i.cards
    .filter((c) => !(c.kind === "report" && c.run?.pr != null && readyPrs.has(c.run.pr)))
    .map((c) => ({ kind: "card", label: c.kind, issue: c.run?.issue ?? c.issue ?? "", title: c.run?.title ?? "", detail: c.question.split("\n")[0]!.slice(0, 160), run: c.run_id, pr: c.run?.pr ?? null, page: "/inbox", at: c.ts }));
  for (const x of ready.filter((x) => !redLong(x.pr) && byBase(x.pr) == null)) {
    const since = red(x.pr);
    needs.push({ kind: "pr", label: "pr", issue: x.issue, title: x.title, detail: since != null ? `pull request #${x.pr} has failing checks` : `pull request #${x.pr} waits for you to merge`, run: x.run, pr: x.pr, page: "/merge", at: x.at ?? i.now });
  }

  const stopped: StoppedItem[] = [];
  const held: StoppedItem[] = [];
  // Parked issues wait by the owner's choice, or on the project's own work: held, never stalled, each saying what it waits for and since
  // when. One whose work is on no stage is stuck, said once below with its fix.
  const stuckParks = new Set([...stage("waiting"), ...stage("planning")].filter((x) => x.parked && x.stuck).map((x) => x.issue));
  for (const park of (i.parks ?? []).filter((p) => !stuckParks.has(p.issue))) held.push({ kind: "issue", issue: park.issue, title: "", reason: park.line, quiet: true, run: null, pr: null, page: "/planning", since: park.since });
  // The agent's usage limit, once: the sessions stopped on it and the places it holds are not stopped on their own.
  if (i.limit) {
    const waits = i.limit.runs ? `${count(i.limit.runs, "session waits", "sessions wait")} on it and no new one starts` : "no new session starts";
    stopped.push({ kind: "limit", issue: null, title: `stalled: ${i.limit.line}`, reason: `${waits}; everything resumes on its own`, quiet: false, run: null, pr: null, page: "/development", since: i.limit.since });
  }
  const idleFor = i.lastChange == null ? null : i.now - i.lastChange;
  const idle = idleFor != null && idleFor >= PLACE_IDLE_MS && !i.limit;
  // Ready issues that cannot start and that nothing will move, and why. Waiting for an issue on its
  // way, or for a place while places change hands, is the plan working; a stuck one offers its fix.
  const plan = !!i.canPlan && i.pipeline.stages.some((s) => s.key === "planning");
  for (const x of [...stage("waiting"), ...stage("planning")].filter((x) => !x.run && x.held)) {
    if ((x.waitsOn || x.parked) && !x.stuck) continue;
    const hold = holdOf(x, x.held!);
    // Held by the usage limit: the one line above says it, also when an issue to plan adds what will hold its build (`<line> (then waits for …)`).
    if (i.limit && (hold.reason === i.limit.line || hold.reason.startsWith(`${i.limit.line} (then `))) continue;
    if (heldByOwner(hold.reason)) {
      held.push({ kind: "issue", issue: x.issue, title: x.title, reason: hold.reason, quiet: true, run: null, pr: null, page: "/planning", since: null });
      continue;
    }
    const quiet = forAPlace(hold.reason);
    if (quiet && !idle) continue;
    const reason = quiet ? `only waits for a place: ${hold.reason}` : hold.reason;
    stopped.push({ kind: "issue", issue: x.issue, title: x.title, reason, quiet, run: null, pr: null, page: "/planning", since: null, ...(hold.stuck ? { fix: { ids: hold.stuck, plan } } : {}) });
  }

  // A place idle while issues wait that the owner does not hold, nor a park. A project not live yet is the owner's choice: its issues are held, not stopped.
  const waiting = stage("waiting").filter((x) => !x.run && !x.parked && !(x.held && heldByOwner(x.held))).length;
  if (waiting && i.mode === "live" && i.free > 0 && idle) {
    stopped.push({ kind: "place", issue: null, title: `${count(i.free, "place", "places")} idle for ${duration(idleFor!)}`, reason: `${count(waiting, "issue waits", "issues wait")}, but none of the waiting issues can start`, quiet: false, run: null, pr: null, page: "/planning", since: i.lastChange });
  }

  // Pull requests waiting for the base branch to be green again: handed over, or fresh from a builder and held in checking.
  for (const x of ready.filter((x) => byBase(x.pr) != null)) {
    stopped.push({ kind: "pr", issue: x.issue, title: x.title, reason: `pull request #${x.pr} ${waitsForBase}`, quiet: false, run: x.run, pr: x.pr, page: "/merge", since: byBase(x.pr)! });
  }
  for (const r of i.live.filter((r) => r.status === "checking" && byBase(r.pr) != null)) {
    stopped.push({ kind: "pr", issue: r.issue, title: r.title, reason: `pull request #${r.pr} ${waitsForBase}`, quiet: false, run: r.id, pr: r.pr, page: `/development/${r.id}`, since: byBase(r.pr)! });
  }
  for (const r of i.live.filter((r) => r.status === "checking")) {
    const since = i.codeHostWait?.get(r.id);
    if (since != null && i.now - since >= NO_CHECKS_MS) stopped.push({ kind: "run", issue: r.issue, title: r.title, reason: `the code host has not answered about pull request #${r.pr} for ${duration(i.now - since)}`, quiet: false, run: r.id, pr: r.pr, page: `/development/${r.id}`, since });
  }

  // Merged pull requests whose deploy failed: the merge is in, the change is not live; the card on its issue asks what to do.
  for (const d of i.deployFailed ?? []) {
    stopped.push({ kind: "pr", issue: d.issue, title: d.title, reason: `the deploy of #${d.pr} failed`, quiet: false, run: d.run, pr: d.pr, page: "/done", since: d.since });
  }

  // Pull requests red for hours that nobody is on.
  for (const x of ready.filter((x) => redLong(x.pr) && byBase(x.pr) == null)) {
    const since = red(x.pr)!;
    stopped.push({ kind: "pr", issue: x.issue, title: x.title, reason: `pull request #${x.pr} has been red for ${duration(i.now - since)}`, quiet: false, run: x.run, pr: x.pr, page: "/merge", since });
  }

  // Runs with no sign of work and no card open: the card would be in needs you. A run waiting on its own
  // background work isn't stopped: its own ceiling raises a card when it waits too long. One stopped on
  // the usage limit is said once above; its clock starts again when the limit lifts.
  const carded = new Set(i.cards.map((c) => c.run_id));
  for (const r of i.live.filter((r) => !carded.has(r.id) && r.status !== "checking" && !r.stage?.startsWith(ON_BACKGROUND) && !r.stage?.startsWith(ON_LIMIT) && i.now - r.last_event_at >= RUN_QUIET_MS)) {
    stopped.push({ kind: "run", issue: r.issue, title: r.title, reason: `the ${r.role} has shown no sign of work for ${duration(i.now - r.last_event_at)}, without an outcome`, quiet: false, run: r.id, pr: r.pr, page: `/development/${r.id}`, since: r.last_event_at });
  }

  // A project still on its setup page has not started: nothing of it stopped, its issues are held by the owner.
  if (i.started === false) stopped.length = 0;
  return { headline: headline(needs.length, stopped.length), needs, stopped, held, recent: recentOf(i.pipeline), next: nextOf(i) };
}

/** When a merged item merged: a live one's `at` is when its deploy went live. */
const mergedAt = (x: PipelineItem): number | null => x.mergedAt ?? x.at;

/** The latest merged or handed-over pull requests, newest first. */
function recentOf(pipeline: PipelineView): RecentItem[] {
  const items = (key: StageKey, kind: RecentItem["kind"]) =>
    (pipeline.stages.find((s) => s.key === key)?.items ?? [])
      .filter((x) => x.at != null && !x.line)
      .map((x): RecentItem => ({ kind, issue: x.issue, title: x.title, pr: x.pr, run: x.run, at: mergedAt(x)!, page: kind === "merged" || !x.run ? "/done" : `/development/${x.run}` }));
  // A live pull request is merged too: it moved on to live once its deploy went live, and is listed by when it merged.
  return [...items("merged", "merged"), ...items("live", "merged"), ...items("ready", "handed")].sort((a, b) => b.at - a.at).slice(0, RECENT);
}

/** What the next dispatch pass would start: the issues not started that nothing holds but, in a dry run, the project being off. */
function nextOf(i: AttentionInput): NextView {
  const items: NextView["items"] = [];
  const queued: PipelineStage["items"] = [];
  for (const s of i.pipeline.stages.filter((s) => s.key === "waiting" || s.key === "planning")) {
    for (const x of s.items.filter((x) => !x.run)) {
      queued.push(x);
      if (x.held == null || x.held === OFF) items.push({ issue: x.issue, title: x.title, plan: s.key === "planning" });
    }
  }
  if (items.length) {
    const what = count(items.length, "issue", "issues");
    return { line: i.mode === "live" ? `the next pass starts ${what}` : `${what} would start once the project is live`, items };
  }
  if (queued.length) return { line: `nothing can start: ${count(queued.length, "issue waits", "issues wait")} · ${queued[0]!.held}`, items };
  return { line: `nothing ready: ${i.howToQueue ?? "label an issue `ready`"}`, items };
}


/** A stage on the overview: its count and line, without the items. */
export type StageSummary = Omit<PipelineStage, "items">;

/** One project's row on the overview: how much needs the owner, how much has stopped, its own strip. */
export interface ProjectPipeline {
  needs: number;
  stopped: number;
  /** How many issues the owner holds there (setup, a skip label). */
  held: number;
  /** The oldest thing that needs the owner, to name on the row; null when nothing does. */
  first: NeedItem | null;
  /** What has stopped there, each with its reason, for the overview to list. */
  stoppedItems: StoppedItem[];
  stages: StageSummary[];
  /** What the next pass would start there. */
  next: NextView;
  recent: RecentItem[];
}

/** The overview's summary: every project's needs, stopped and stages added up. */
export interface CombinedPipeline {
  headline: string;
  needs: number;
  stopped: number;
  held: number;
  stages: StageSummary[];
  /** The latest merged or handed-over pull requests in every project, newest first, each with its project. */
  recent: RecentItem[];
}

const STAGE_ORDER: StageKey[] = ["waiting", "planning", "building", "reviewing", "ready", "merged", "live"];

/** The stages of what has merged: merged, and live while deploys are followed. */
const SHIPPED: StageKey[] = ["merged", "live"];

export function projectPipeline(home: AttentionView & { stages: PipelineStage[] }): ProjectPipeline {
  const first = [...home.needs].sort((a, b) => a.at - b.at)[0] ?? null;
  return { needs: home.needs.length, stopped: home.stopped.length, held: home.held.length, first, stoppedItems: home.stopped, stages: home.stages.map(({ items: _, ...s }) => s), next: home.next, recent: home.recent };
}

const EVERY = (n: number, state: StageSummary["state"]) => `in ${n} projects${state === "held" ? " · all held" : ""}`;

/** The last stage's figures added up (merged's, or live's): today's is said unless today is every project's whole window. */
function merge(each: StageSummary[]): StageSummary["figures"] {
  const all = each.filter((s) => s.figures);
  if (!all.length) return undefined;
  // A project younger than a day merged all of its count today.
  const day = all.some((s) => s.figures!.day != null) ? all.reduce((n, s) => n + (s.figures!.day ?? s.count), 0) : null;
  return { day, auto: all.reduce((n, s) => n + s.figures!.auto, 0) };
}

/** `project` names a row, for recent across projects. */
export function combinePipelines(rows: Array<ProjectPipeline & { project?: string }>): CombinedPipeline {
  const needs = rows.reduce((n, r) => n + r.needs, 0);
  const stopped = rows.reduce((n, r) => n + r.stopped, 0);
  const held = rows.reduce((n, r) => n + r.held, 0);
  const stages: StageSummary[] = [];
  for (const key of STAGE_ORDER) {
    const each = rows.map((r) => r.stages.find((s) => s.key === key)).filter((s) => s != null);
    // A stage no project shows (planning with every planner off) stays off the strip.
    if (!each.length) continue;
    const count = each.reduce((n, s) => n + s.count, 0);
    const busy = each.filter((s) => s.count);
    const state = !count ? "empty" : busy.some((s) => s.state === "moving") ? "moving" : "held";
    // The last stage names its window once: every project's, or the week when they differ. It is live in a project
    // that follows deploys and merged in one that does not, so with both each stage adds up the figures it carries.
    const windows = new Set(each.map((s) => s.window).filter((w) => w != null));
    const window = windows.size ? (windows.size === 1 ? [...windows][0] : "this week") : undefined;
    const figures = merge(each);
    // Merged without figures in a project that follows deploys: its figures then count only some of the stage.
    const whole = figures && window && busy.every((s) => s.figures);
    const detail = !count ? each[0]!.detail : busy.length === 1 ? busy[0]!.detail : whole ? mergedLine(figures.day, figures.auto, window) || EVERY(busy.length, state) : EVERY(busy.length, state);
    stages.push({ key, count, detail, state, ...(window ? { window } : {}), ...(figures ? { figures } : {}) });
  }
  const recent = rows
    .flatMap((r) => r.recent.map((x) => ({ ...x, ...(r.project ? { project: r.project } : {}) })))
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENT);
  return { headline: headline(needs, stopped), needs, stopped, held, stages, recent };
}

// ---- Home's one sentence and each project's pulse ----

/** Something worked this recently: the project moves. */
export const MOVING_MS = 30 * MINUTE;

/** Home's one sentence: everything moves, something stalled and the one reason, or how many things wait on the owner. */
export interface HomeSentence {
  kind: "moving" | "stalled" | "questions";
  /** `Moving`, `Stalled: no issues ready`, `2 questions for you`. */
  text: string;
}

/** One project as Home's sentence and its row read it. */
export interface PulseInput {
  project: string;
  started: boolean;
  mode: Mode;
  /** The open cards the inbox shows for it (status `open`, not `pending`): what the Inbox badge counts. */
  needs: number;
  stopped: StoppedItem[];
  stages: PipelineStage[];
  next: NextView;
  live: Run[];
  /** The last sign of work: a run's last event, end or merge; null when no run ever was. */
  lastActivity: number | null;
}

/** A project's row on Home: what it is doing in five words or fewer, when it last worked, and the sentence it would say alone. */
export interface ProjectPulse {
  doing: string;
  /** What the project is doing in one plain sentence, by the issues' titles rather than their numbers (Home's row). */
  line: string;
  /** Pull requests merged in the last 24 hours. */
  shippedToday: number;
  /** Home's dot: waits on the owner, agents at work, stopped, quiet, off or not set up. */
  state: ProjectState;
  lastActivity: number | null;
  sentence: HomeSentence;
}

const shortName = (project: string) => project.slice(project.indexOf("/") + 1);
const refs = (ids: string[]) => ids.map(issueRef).join(", ");

/** Whether anything worked in the last 30 minutes: a run at work with a recent event, or a run that ended or merged. */
function worked(p: Pick<PulseInput, "live" | "lastActivity">, now: number): boolean {
  if (p.live.some((r) => r.status !== "waiting" && r.status !== "idle" && now - r.last_event_at < MOVING_MS)) return true;
  return p.lastActivity != null && now - p.lastActivity < MOVING_MS;
}

/** Why a project with nothing stopped and nothing working stands still. */
function quietReason(p: PulseInput, now: number): string {
  if (p.mode === "dry") return "off";
  if (p.live.length) return `nothing has moved for ${duration(now - Math.max(...p.live.map((r) => r.last_event_at)))}`;
  if (p.next.items.length) return `${count(p.next.items.length, "issue waits", "issues wait")} for the next pass`;
  if (p.next.line.startsWith("nothing ready")) return "no issues ready";
  return p.next.line;
}

/** A stopped item as the one reason: the usage limit's line (`Claude's usage limit, resumes ~11:00`), a pull request held by the base (`pull request #41 waits for main's checks`), else its reason. */
function stallReason(x: StoppedItem): string {
  if (x.kind === "limit") return x.title.replace(/^stalled: /, "");
  return x.reason.replace(/: the failing ones fail on .* too$/, "");
}

/** The first thing that stalled a project: what stopped there (the usage limit first), else why nothing works; null while it moves, and for a project still being set up, which never stalls. */
function stallOf(p: PulseInput, now: number): string | null {
  if (!p.started) return null;
  const stopped = p.stopped.find((x) => x.kind === "limit") ?? p.stopped.find((x) => !x.quiet);
  if (stopped) return stallReason(stopped);
  return worked(p, now) ? null : quietReason(p, now);
}

/**
 * Home's one sentence over every project: `N questions for you` when anything waits on the owner (it opens the inbox),
 * else `Stalled: <one reason>` when a project stopped or nothing worked in the last 30 minutes (the project named with
 * more than one), else `Moving`. A project still being set up never stalls: its row says `setup` and nothing else.
 */
export function homeSentence(rows: PulseInput[], now: number): HomeSentence {
  const needs = rows.reduce((n, r) => n + r.needs, 0);
  if (needs) return { kind: "questions", text: `${count(needs, "question", "questions")} for you` };
  for (const r of rows) {
    const reason = stallOf(r, now);
    if (reason) return { kind: "stalled", text: `Stalled: ${rows.length > 1 ? `${shortName(r.project)} · ` : ""}${reason}` };
  }
  return { kind: "moving", text: "Moving" };
}

/** What a stopped item is, in a few words. */
function stoppedShort(x: StoppedItem): string {
  if (x.kind === "limit") return "usage limit";
  if (x.kind === "issue") return x.fix ? `stuck on ${refs(x.fix.ids)}` : `${issueRef(x.issue!)} cannot start`;
  if (x.kind === "place") return "a place idle";
  if (x.kind === "pr") {
    const base = x.reason.match(/waits for (\S+)'s checks/);
    if (x.reason.startsWith("the deploy of")) return `deploy of #${x.pr} failed`;
    return base ? `waiting on ${base[1]}` : `pr #${x.pr} red`;
  }
  return `${x.issue ? issueRef(x.issue) : "a run"} gone quiet`;
}

/** What merged this week, newest merge first: merged's items, and live's while deploys are followed (a live pull request is merged too). */
const shipped = (p: Pick<PulseInput, "stages">): PipelineItem[] =>
  p.stages
    .filter((s) => SHIPPED.includes(s.key))
    .flatMap((s) => s.items)
    .sort((a, b) => (mergedAt(b) ?? 0) - (mergedAt(a) ?? 0));

/** A stage's issues in a few words: `#585`, `#585, #590`, `3 issues`. */
function few(items: PipelineItem[]): string {
  return items.length > 2 ? count(items.length, "issue", "issues") : refs(items.map((x) => x.issue));
}

/** What the project is doing, in five words or fewer. */
export function projectDoing(p: PulseInput, now = Date.now()): string {
  if (!p.started) return "setting up";
  if (p.needs) return `${count(p.needs, "question", "questions")} for you`;
  const stopped = p.stopped.find((x) => x.kind === "limit") ?? p.stopped.find((x) => !x.quiet);
  if (stopped) return stoppedShort(stopped);
  const items = (key: StageKey) => p.stages.find((s) => s.key === key)?.items ?? [];
  const building = items("building");
  if (building.length) return `building ${few(building)}`;
  const reviewing = items("reviewing");
  if (reviewing.length) return `reviewing ${few(reviewing)}`;
  const planning = items("planning").filter((x) => x.run);
  if (planning.length) return `planning ${few(planning)}`;
  const inLine = items("ready").filter((x) => x.line);
  if (inLine.length) return `merging ${few(inLine)}`;
  const waiting = [...items("waiting"), ...items("planning")].filter((x) => !x.run);
  if (p.mode === "dry") return "off";
  if (waiting.length) return `${few(waiting)} waiting to start`;
  const merged = shipped(p).filter((x) => x.at != null && now - mergedAt(x)! < MOVING_MS);
  if (merged.length) return `merged ${few(merged)}`;
  return "nothing queued";
}

export type ProjectState = "needs" | "working" | "stopped" | "quiet" | "off" | "setup";

/** What actually stops a project: the usage limit, or a stopped item that is not a place merely idle or a quiet wait. */
const realStop = (p: Pick<PulseInput, "stopped">) => p.stopped.find((x) => x.kind === "limit") ?? p.stopped.find((x) => !x.quiet && x.kind !== "place");

/** Whether there is work in the project at all: something live, stopped, or on a stage but merged and live. */
const hasWork = (p: PulseInput) => p.live.length > 0 || realStop(p) != null || p.stages.some((s) => !SHIPPED.includes(s.key) && s.items.length > 0);

/** A project's state on Home, one of six. */
export function projectState(p: PulseInput): ProjectState {
  if (!p.started) return "setup";
  if (p.mode === "dry") return "off";
  if (p.needs) return "needs";
  if (realStop(p)) return "stopped";
  if (p.live.some((r) => r.status !== "waiting" && r.status !== "idle")) return "working";
  return "quiet";
}

/**
 * Whether the work is moving over every project, leaving out the projects waiting on the owner (Home lists what they
 * wait for above it) and the ones with nothing to do: a quiet project is not a stalled one.
 */
export function workingSentence(rows: PulseInput[], now: number): HomeSentence {
  const busy = rows.filter((r) => r.started && r.mode !== "dry" && !r.needs && hasWork(r));
  return busy.length ? homeSentence(busy, now) : { kind: "moving", text: "Moving" };
}

const DAY_MS = 24 * 60 * 60_000;

/** Issues by their titles: `Add a health endpoint`, or `Add a health endpoint and 2 more`. */
function titled(items: Array<{ title: string }>): string {
  const first = items[0]!.title.trim();
  return items.length > 1 ? `${first} and ${count(items.length - 1, "more", "more")}` : first;
}

/** What the project is doing in one plain sentence, by the work's titles: Home's row. */
export function projectLine(p: PulseInput, now = Date.now()): string {
  if (!p.started) return "Setting up.";
  if (p.mode === "dry") return "Off.";
  const limit = p.stopped.find((x) => x.kind === "limit");
  if (limit) return `Paused: ${limit.reason}.`;
  if (p.needs) return `Waiting on you: ${count(p.needs, "decision", "decisions")}.`;
  const items = (key: StageKey) => p.stages.find((s) => s.key === key)?.items ?? [];
  const parts: string[] = [];
  const building = items("building");
  if (building.length) parts.push(`Building: ${titled(building)}`);
  const reviewing = items("reviewing");
  if (reviewing.length) parts.push(`Reviewing: ${titled(reviewing)}`);
  const merging = items("ready").filter((x) => x.line);
  if (merging.length) parts.push(`Merging: ${titled(merging)}`);
  const planning = items("planning").filter((x) => x.run);
  if (planning.length) parts.push(`Planning: ${titled(planning)}`);
  const stopped = realStop(p);
  if (stopped) parts.push(`Stopped: ${stopped.title.trim() || stoppedShort(stopped)}`);
  if (parts.length) return parts.slice(0, 2).join(" · ");
  const merged = shipped(p).filter((x) => x.at != null && now - mergedAt(x)! < DAY_MS);
  if (merged.length) return `Shipped today: ${titled(merged)}`;
  const waiting = [...items("waiting"), ...items("planning")];
  if (waiting.length) return `${count(waiting.length, "issue waits", "issues wait")} for a place.`;
  return "Quiet.";
}

export function projectPulse(p: PulseInput, now: number): ProjectPulse {
  const shippedToday = shipped(p).filter((x) => x.at != null && now - mergedAt(x)! < DAY_MS).length;
  return { doing: projectDoing(p, now), line: projectLine(p, now), shippedToday, state: projectState(p), lastActivity: p.lastActivity, sentence: homeSentence([p], now) };
}
