// The rail's project selector: one project's pages at a time, the others a pick away.

import { hasTeams, type TeamGroup, teamName, teamsOf } from "../teams.ts";
import { boardHref, isBoardView, type View } from "./route.ts";

/** Each project's short name: the repository without its owner, unless another project shares that name. */
export function railNames(projects: string[]): Map<string, string> {
  const repo = (p: string) => p.slice(p.indexOf("/") + 1);
  const seen = new Map<string, number>();
  for (const p of projects) seen.set(repo(p).toLowerCase(), (seen.get(repo(p).toLowerCase()) ?? 0) + 1);
  return new Map(projects.map((p) => [p, seen.get(repo(p).toLowerCase())! > 1 ? p : repo(p)]));
}

/** A project's pages under the selector, in the rail's order: the timeline, What's next, Team and Settings, then the rest behind `more`. Its inbox is the main one's, filtered. */
export const PROJECT_PAGES: View[] = ["timeline", "next", "team", "settings", ...(["planning", "development", "merge", "done", "history", "activity"] as View[])];
/** The project's pages the rail keeps behind `more`, folded until one of them is open. */
export const MORE_PAGES: View[] = ["planning", "development", "merge", "done", "history", "activity"];

/**
 * Where picking `project` goes from the page being looked at: the same page in it (Merge to its Merge,
 * a settings section or an activity filter kept), its timeline when that page is not a project's, its Setup
 * while it is being set up (but Settings, which it has).
 */
export function switchTarget(project: string, view: View, id: string | null, started: boolean): string {
  const keep = view === "settings" || (started && PROJECT_PAGES.includes(view));
  const page: View = keep ? view : started ? "timeline" : "setup";
  const sub = keep && id && (view === "settings" || view === "activity") ? `/${encodeURIComponent(id)}` : "";
  return `#/p/${project}/${page}${sub}`;
}

/** The project before (-1) or after (1) `current` in the owner's order, going round at the ends. */
export function stepProject(projects: string[], current: string | null, dir: -1 | 1): string | null {
  if (!projects.length) return null;
  const i = current ? projects.indexOf(current) : -1;
  if (i < 0) return projects[dir > 0 ? 0 : projects.length - 1]!;
  return projects[(i + dir + projects.length) % projects.length]!;
}

/** The small line under the selected project: `live · 2 working`, `off`, `setting up`. */
export function selectorLine(row: { mode: string; started: boolean; runs: number } | null): string {
  if (!row) return "";
  if (!row.started) return "setting up";
  const mode = row.mode === "live" ? "live" : "off";
  return row.runs ? `${mode} · ${row.runs} working` : mode;
}

/** The projects whose slug holds every word typed, in the owner's order. */
export function filterProjects(projects: string[], query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return projects.filter((p) => words.every((w) => p.toLowerCase().includes(w)));
}

// The rail's width: dragged from its edge, kept in this browser for the whole board, not per project.

const WIDTH_KEY = "shogun.rail.width";
export const RAIL_DEFAULT = 200;
export const RAIL_MIN = 160;
export const RAIL_MAX = 360;
/** Dragged narrower than this, the rail folds to its icons. */
export const RAIL_SNAP = 120;
/** The icon-only rail's width, as on a narrow screen. */
export const RAIL_ICONS = 48;
/** What an arrow key moves the edge by. */
export const RAIL_STEP = 16;

/** The rail's width, or `icons` when folded to its icons. */
export type RailWidth = number | "icons";

/** Where the edge, dragged to `px`, leaves the rail: folded below the snap, otherwise held between the bounds. */
export function dragWidth(px: number): RailWidth {
  if (!Number.isFinite(px)) return RAIL_DEFAULT;
  return px < RAIL_SNAP ? "icons" : Math.round(Math.min(RAIL_MAX, Math.max(RAIL_MIN, px)));
}

/** The rail's width on screen, folded or not. */
export function railPx(w: RailWidth): number {
  return w === "icons" ? RAIL_ICONS : w;
}

/** An arrow key: the width by a step, folding past the narrowest and coming back out of the icons. */
export function stepWidth(w: RailWidth, dir: -1 | 1): RailWidth {
  if (w === "icons") return dir > 0 ? RAIL_MIN : "icons";
  if (dir < 0 && w <= RAIL_MIN) return "icons";
  return dragWidth(w + dir * RAIL_STEP);
}

/** The width as stored: a number, or `icons`. Anything else reads as the default. */
export function parseWidth(raw: string | null): RailWidth {
  if (raw === "icons") return "icons";
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= RAIL_MIN && n <= RAIL_MAX ? Math.round(n) : RAIL_DEFAULT;
}

export function readWidth(): RailWidth {
  try {
    return parseWidth(localStorage.getItem(WIDTH_KEY));
  } catch {
    return RAIL_DEFAULT;
  }
}

export function writeWidth(w: RailWidth): void {
  try {
    if (w === RAIL_DEFAULT) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(w));
  } catch {}
}

/**
 * Puts the width on the page: a variable every rail reads (`--rail-w`) and, when folded, `data-rail-icons`
 * on the root, which the `folded` variant answers to. Set straight on the root while dragging, so React
 * renders nothing on the way.
 */
export function applyWidth(w: RailWidth, root: HTMLElement = document.documentElement): void {
  root.style.setProperty("--rail-w", `${railPx(w)}px`);
  if (w === "icons") root.setAttribute("data-rail-icons", "");
  else root.removeAttribute("data-rail-icons");
}

// The order of the projects: dragged in the selector's list, or moved with Alt+arrows; the daemon keeps it.

/** How long a press holds before a project lifts to be dragged by a finger. */
export const LONG_PRESS_MS = 400;
/** How far a mouse moves a pressed project before it is a drag rather than a click. */
export const DRAG_PX = 4;

/** The list with `item` at `index`, the others in their order. */
export function moveTo(list: string[], item: string, index: number): string[] {
  const rest = list.filter((x) => x !== item);
  const at = Math.max(0, Math.min(rest.length, index));
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** The list with `item` one place up (-1) or down (1); null when it is at that end already. */
export function moveBy(list: string[], item: string, dir: -1 | 1): string[] | null {
  const i = list.indexOf(item);
  const to = i + dir;
  return i < 0 || to < 0 || to >= list.length ? null : moveTo(list, item, to);
}

/** Where a dragged project lands: after every other one whose middle is above the pointer. */
export function dropIndex(y: number, others: Array<{ top: number; height: number }>): number {
  return others.filter((r) => r.top + r.height / 2 < y).length;
}

/** What a screen reader hears once a project moved. */
export function movedText(name: string, order: string[], project: string): string {
  return `moved ${name} to ${order.indexOf(project) + 1} of ${order.length}`;
}

/**
 * The rail's list with the current project's team first, its projects in their order, so the project open and its pages
 * sit at the top; the other teams follow in the owner's order. A current project in no team changes nothing: those stay last.
 */
export function teamFirst(projects: string[], current: string, teamOf: (project: string) => string | null): string[] {
  const team = teamName(teamOf(current));
  if (!team || !projects.includes(current)) return projects;
  const mine = projects.filter((p) => teamName(teamOf(p)) === team);
  return [...mine, ...projects.filter((p) => !mine.includes(p))];
}

/** The rail's order: the projects as its teams group them, the projects in no team last. */
export function railOrder(projects: string[], teamOf: (project: string) => string | null): string[] {
  return teamsOf(projects, teamOf).flatMap((g) => g.projects);
}

/**
 * A project one step up (-1) or down (1) the rail: within its team, or, at its team's edge, into the next team, at
 * that team's near end (the place stays, the team changes). Null at either end of the rail.
 */
export function stepInRail(projects: string[], project: string, dir: -1 | 1, teamOf: (project: string) => string | null): { order: string[]; team: string | null } | null {
  const order = railOrder(projects, teamOf);
  const i = order.indexOf(project);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return null;
  const own = teamName(teamOf(project));
  const next = teamName(teamOf(order[j]!));
  return own === next ? { order: moveTo(order, project, j), team: own } : { order, team: next };
}

/** The rail's order with a team's projects moved as one to place `to` among the teams; the projects in no team stay last. */
export function moveTeam(projects: string[], team: string, to: number, teamOf: (project: string) => string | null): string[] {
  const groups = teamsOf(projects, teamOf);
  const named = groups.filter((g) => g.name !== null);
  const names = moveTo(
    named.map((g) => g.name!),
    team,
    to,
  );
  return [...names.flatMap((n) => named.find((g) => g.name === n)!.projects), ...groups.filter((g) => g.name === null).flatMap((g) => g.projects)];
}

// ---- the navigation: places, then projects (the redesign's two columns) ----

const FOLD_KEY = "shogun.nav.folded";

/** Whether the places column is folded to its icons, kept in this browser. */
export function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLD_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeFolded(folded: boolean): void {
  try {
    if (folded) localStorage.setItem(FOLD_KEY, "1");
    else localStorage.removeItem(FOLD_KEY);
  } catch {}
}

/** What the projects column knows of one project: open cards waiting for the owner, live runs. */
export interface ProjectSignal {
  project: string;
  needs: number;
  live: number;
}

/**
 * The projects column's three groups, each in the owner's order: questions (a card waits for the owner), active (agents
 * work, or it is the one picked) and quiet (every other).
 */
export function splitProjects(projects: string[], signals: ProjectSignal[], picked: string | null): { questions: string[]; active: string[]; quiet: string[] } {
  const of = (p: string) => signals.find((x) => x.project === p);
  const asks = (p: string) => (of(p)?.needs ?? 0) > 0;
  const works = (p: string) => !asks(p) && (p === picked || (of(p)?.live ?? 0) > 0);
  return { questions: projects.filter(asks), active: projects.filter(works), quiet: projects.filter((p) => !asks(p) && !works(p)) };
}

/**
 * The projects column by team: the owner's teams in their order, each with its projects, the ones in no team last
 * (named "Other" by the column). Null while no project is in a team: the column then groups by what each is doing.
 */
export function railTeams(projects: string[], teamOf: (project: string) => string | null): TeamGroup[] | null {
  const groups = teamsOf(projects, teamOf);
  return hasTeams(groups) ? groups : null;
}

/** What the column counts per project on the page open, where the page has such a count. */
export type RailCount = "tasks" | "needs" | "live" | "backlog";

/** The count the projects column carries on a view: your tasks on the Human Inbox, the cards waiting on the Inbox, the issues to sort on Backlog, the agents at work on Now; none elsewhere. */
export function railCountOf(view: View): RailCount | null {
  return view === "tasks" ? "tasks" : view === "inbox" ? "needs" : view === "now" ? "live" : view === "plan" ? "backlog" : null;
}

/** How a count reads to a screen reader, after its number. */
export const RAIL_COUNT_WORDS: Record<RailCount, string> = { tasks: "your tasks", needs: "need you", live: "agents at work", backlog: "to sort" };

/**
 * The projects column on a page that lists the owner's own work (the Human Inbox): the projects holding some of it,
 * most first and otherwise in the owner's order, then the ones holding none. Agents at work say nothing of that list,
 * so they do not group it.
 */
export function splitByCount(projects: string[], count: (project: string) => number): { holds: string[]; none: string[] } {
  const holds = projects.filter((p) => count(p) > 0);
  return { holds: holds.map((p, i) => ({ p, i })).sort((a, b) => count(b.p) - count(a.p) || a.i - b.i).map((x) => x.p), none: projects.filter((p) => count(p) <= 0) };
}

/** The project's dot in the column: magenta while a card waits, cyan while agents work, none otherwise. */
export function projectDot(signal: ProjectSignal | undefined): "needs" | "live" | null {
  if (!signal) return null;
  return signal.needs > 0 ? "needs" : signal.live > 0 ? "live" : null;
}

/**
 * Where picking a project (or All projects, null) goes from the page open: a board-wide view stays and is filtered;
 * a project's own page (Timeline, Team, Settings, …) stays in the new project (All projects goes to Now); the pages
 * across projects (Status, Machine, Jarvis, the old Home, adding a repository) go to Now, filtered.
 */
export function pickTarget(project: string | null, view: View, id: string | null, started: boolean): string {
  if (isBoardView(view)) return boardHref(view, project);
  if (project && PROJECT_PAGES.includes(view)) return switchTarget(project, view, id, started);
  if (project && (view === "setup" || view === "settings")) return switchTarget(project, view, id, started);
  return boardHref("now", project);
}

/** Setup in the navigation: the picked project's Settings, or the Machine page for all projects. */
export function setupHref(project: string | null): string {
  return project ? `#/p/${project}/settings` : "#/machine";
}
