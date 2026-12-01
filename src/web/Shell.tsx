// The redesign's shell (SPEC "Navigation"): two labelled columns on the left (the places, then the projects) under a
// 64px header row that runs across the page, and the page header every view renders at the top of its own column.
//
// A view gets `BoardViewProps`: the project picked (null for all projects), the projects served, the data the board
// already polls, the open item's id from the address, and the search box's query. It renders `<PageHeader>` itself,
// passing `search` through, so the box follows the project filter and ⌘K focuses it.

import type { CSSProperties, ReactNode } from "react";
import type { Overview, State } from "./api.ts";
import { useBacklogCounts } from "./backlog-counts.ts";
import { projectHue, shortProject } from "./cards.tsx";
import { pickTarget, type ProjectSignal, projectDot, setupHref, splitProjects, splitByCount, railCountOf, railTeams, RAIL_COUNT_WORDS } from "./rail.ts";
import { PanelEdge, usePanelWidth } from "./ui.tsx";
import { boardHref, type BoardView, type View } from "./route.ts";


/** The search box's state: the query typed, how to change it, and the project it searches (null for all). */
export interface SearchProps {
  query: string;
  onQuery(query: string): void;
  project: string | null;
}

/** What each of the four views (Now, Next, Inbox, Done) is given by the shell. */
export interface BoardViewProps {
  /** The project picked in the projects column; null for all projects. */
  project: string | null;
  /** Every project the daemon serves, in the owner's order. */
  projects: string[];
  /** The overview the board polls: every project's rows, live runs, open and snoozed cards; null until the first read. */
  overview: Overview | null;
  /** The state of the project picked (or, for all projects, of the last one read); null until the first read. */
  state: State | null;
  /** The id after the view in the address (`#/inbox/12`, `#/now/SKL-4`), for the item to open; null for none. */
  id: string | null;
  /** The page header's search box: pass it to `<PageHeader search>`; filter the view by `search.query`. */
  search: SearchProps;
  /** Moves each time the board's data is read again. */
  tick: number;
  /** A role's place in the project's roles, for its hue (`RoleChip index`). */
  roleIndex(role: string): number;
  /** Shows an error in the shell's toast. */
  onError(message: string): void;
}

// ---- icons: line drawings on a 24 grid, stroked in the place's colour ----

const PATHS: Record<BoardView | "setup", ReactNode> = {
  inbox: (
    <>
      <path d="M3 13h5l1.5 2.5h5L16 13h5" />
      <path d="M5 5h14l2 8v6H3v-6z" />
    </>
  ),
  plan: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  next: (
    <>
      <path d="M5 12h13" />
      <path d="M13 6l6 6-6 6" />
    </>
  ),
  now: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  done: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  tasks: (
    <>
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5.5 19c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" />
    </>
  ),
  setup: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
    </>
  ),
};

function PlaceIcon({ place }: { place: BoardView | "setup" }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[place]}
    </svg>
  );
}

const PLACES: Array<{ view: BoardView; label: string }> = [
  { view: "inbox", label: "Inbox" },
  { view: "tasks", label: "Human Inbox" },
  { view: "plan", label: "Backlog" },
  { view: "next", label: "Next" },
  { view: "now", label: "Now" },
  { view: "done", label: "Done" },
];

/** The pages Setup stands for in the navigation: lit while one of them is open. */
const SETUP_PAGES: View[] = ["settings", "team", "machine", "setup", "add", "status", "timeline", "planning", "development", "merge", "history", "activity", "overview"];

/** Each project's open cards and live runs, from the overview. The owner's own tasks count in the inbox, never in the project's dot. */
export function projectSignals(overview: Overview | null): ProjectSignal[] {
  if (!overview) return [];
  return overview.projects.map((r) => ({ project: r.project, needs: overview.cards.filter((c) => c.project === r.project && c.kind !== "task").length, live: overview.runs.filter((x) => x.project === r.project).length }));
}

export interface NavProps {
  view: View;
  id: string | null;
  /** The project picked; null for all projects. */
  project: string | null;
  projects: string[];
  overview: Overview | null;
  folded: boolean;
  onFold(folded: boolean): void;
  /** At the projects column's foot: the help's key. */
  foot?: ReactNode;
}

/** The two columns' widths until their edges are dragged, and how far each goes. */
export const PLACES_DEFAULT = 220;
export const PLACES_BOUNDS = { min: 180, max: 300 };
export const PROJECTS_DEFAULT = 236;
export const PROJECTS_BOUNDS = { min: 180, max: 360 };

/** The two columns: the places (Inbox, Next, Now, Done; Jarvis and Setup at the foot) and the projects. */
export function Nav({ view, id, project, projects, overview, folded, onFold, foot }: NavProps) {
  const signals = projectSignals(overview);
  const places = usePanelWidth("places", PLACES_BOUNDS);
  const side = usePanelWidth("projects", PROJECTS_BOUNDS);
  // A kept width is a variable the columns read; nothing kept leaves the styles' own widths.
  const widths = { ...(places.width !== null && { "--panel-places": `${places.width}px` }), ...(side.width !== null && { "--panel-projects": `${side.width}px` }) } as CSSProperties;
  const everyCard = overview?.cards ?? [];
  // The Inbox counts the cards that need an answer; the owner's own `human task` cards count in the Human Inbox instead.
  const needs = everyCard.filter((c) => c.kind !== "task").length;
  const tasks = everyCard.filter((c) => c.kind === "task").length;
  const live = overview?.runs.length ?? 0;
  const { questions, active, quiet } = splitProjects(projects, signals, project);
  // The column answers the page open: each project's share of what the page lists, and on the Human Inbox its groups too.
  const counting = railCountOf(view);
  const backlog = useBacklogCounts(projects, counting === "backlog");
  const countOf = (p: string) => {
    if (counting === "backlog") return backlog[p] ?? 0;
    if (counting === "tasks") return everyCard.filter((c) => c.project === p && c.kind === "task").length;
    const signal = signals.find((s) => s.project === p);
    return counting === "needs" ? (signal?.needs ?? 0) : counting === "live" ? (signal?.live ?? 0) : 0;
  };
  const byTasks = counting === "tasks" ? splitByCount(projects, countOf) : null;
  // With teams the column is grouped by them, in the owner's order; a project with nothing on the page open is muted.
  const byTeam = railTeams(projects, (p) => overview?.projects.find((r) => r.project === p)?.team ?? null);
  const muted = (p: string) => (byTasks ? byTasks.none.includes(p) : counting === "backlog" ? countOf(p) === 0 : quiet.includes(p));
  const started = (p: string) => overview?.projects.find((r) => r.project === p)?.started ?? true;
  const row = (p: string | null) => {
    const n = p && counting ? countOf(p) : 0;
    const said = p ? projectDot(signals.find((s) => s.project === p)) : null;
    // A count that says what the dot would say stands in for it.
    const dot = n > 0 && said === counting ? null : said;
    return (
      <li key={p ?? "all"} className={p && byTeam && muted(p) ? "nav-none" : undefined}>
        <a href={pickTarget(p, view, id, p ? started(p) : true)} className="nav-project" data-project={p ?? ""} aria-current={p === project ? "true" : undefined} title={p ?? "every project"}>
          {p && <span className="sq" aria-hidden="true" style={{ background: projectHue(p) }} />}
          <span className="name">{p ? shortProject(p) : "All projects"}</span>
          {n > 0 && counting && <span className={counting === "needs" ? "n signal" : "n"} aria-label={`${n} ${RAIL_COUNT_WORDS[counting]}`}>{n}</span>}
          {dot && <span className={`nav-dot ${dot}`} role="img" aria-label={dot === "needs" ? "needs you" : "agents at work"} />}
        </a>
      </li>
    );
  };
  return (
    <nav className="nav normal-case" data-folded={folded || undefined} aria-label="menu" style={widths}>
      <div className="nav-brand">
        <button type="button" className="mark" onClick={() => folded && onFold(false)} aria-label={folded ? "show the menu's names" : "shogun-flow"} tabIndex={folded ? 0 : -1}>
          &gt;_
        </button>
        <span className="word">shogun-flow</span>
        <button type="button" className="fold" onClick={() => onFold(true)} aria-label="fold the menu to its icons" title="fold to icons">
          «
        </button>
      </div>
      <div className="nav-side-head">Projects</div>
      <div className="nav-places">
        <div className="section-label nav-label">Work</div>
        {PLACES.map((p) => (
          <a key={p.view} href={boardHref(p.view, project)} className="nav-place" aria-current={view === p.view ? "page" : undefined} title={p.label}>
            <PlaceIcon place={p.view} />
            <span className="label">{p.label}</span>
            {p.view === "inbox" && needs > 0 && <span className="n signal" aria-label={`${needs} need you`}>{needs}</span>}
            {p.view === "tasks" && tasks > 0 && <span className="n" aria-label={`${tasks} your tasks`}>{tasks}</span>}
            {p.view === "now" && live > 0 && <span className="n" aria-label={`${live} agents at work`}>{live}</span>}
          </a>
        ))}
        <span className="spacer" />
        <a href="#/jarvis" className="nav-place" aria-current={view === "jarvis" ? "page" : undefined} title="Talk to Jarvis">
          <span className="nav-orb" aria-hidden="true" />
          <span className="label">Jarvis</span>
        </a>
        <a href={setupHref(project)} className="nav-place" aria-current={SETUP_PAGES.includes(view) ? "page" : undefined} title={project ? `Setup: ${project}` : "Setup: the machine"}>
          <PlaceIcon place="setup" />
          <span className="label">Setup</span>
        </a>
      </div>
      <div className="nav-projects">
        <ul>{row(null)}</ul>
        {byTeam ? (
          byTeam.map((g) => (
            <div key={g.name ?? ""} data-team={g.name ?? ""}>
              <div className="section-label nav-group">{g.name ?? "Other"}</div>
              <ul>{g.projects.map(row)}</ul>
            </div>
          ))
        ) : byTasks ? (
          <>
            {byTasks.holds.length > 0 && (
              <>
                <div className="section-label nav-group">Your tasks</div>
                <ul>{byTasks.holds.map(row)}</ul>
              </>
            )}
            {byTasks.none.length > 0 && (
              <>
                <div className="section-label nav-group">No tasks</div>
                <ul className="nav-none">{byTasks.none.map(row)}</ul>
              </>
            )}
          </>
        ) : (
          <>
          {questions.length > 0 && (
            <>
              <div className="section-label nav-group">Questions</div>
              <ul>{questions.map(row)}</ul>
            </>
          )}
          {active.length > 0 && (
            <>
              <div className="section-label nav-group">Active</div>
              <ul>{active.map(row)}</ul>
            </>
          )}
          {quiet.length > 0 && (
            <>
              <div className="section-label nav-group">Quiet</div>
              <ul>{quiet.map(row)}</ul>
            </>
          )}
          </>
        )}
        {foot && <div className="nav-foot">{foot}</div>}
      </div>
      {!folded && (
        <div className="edge-at" data-edge="places">
          <PanelEdge side="right" label="resize the menu" width={places.width} fallback={PLACES_DEFAULT} bounds={PLACES_BOUNDS} onWidth={places.set} onReset={places.reset} />
        </div>
      )}
      <div className="edge-at" data-edge="projects">
        <PanelEdge side="right" label="resize the projects column" width={side.width} fallback={PROJECTS_DEFAULT} bounds={PROJECTS_BOUNDS} onWidth={side.set} onReset={side.reset} />
      </div>
    </nav>
  );
}

/** The search box's words: what it searches. */
export function searchPlaceholder(project: string | null): string {
  return project ? `Search ${shortProject(project)}` : "Search all projects";
}

/** The page header: the title at 20/600, the search box (when the page has one), and a slot at the right (the pulse). */
export function PageHeader({ title, search, right }: { title: ReactNode; search?: SearchProps | null; right?: ReactNode }) {
  return (
    <header className="page-header normal-case">
      <h1>{title}</h1>
      {search && (
        <label className="search-box">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="M20 20l-4-4" />
          </svg>
          <input type="search" data-board-search value={search.query} onChange={(e) => search.onQuery(e.target.value)} placeholder={searchPlaceholder(search.project)} aria-label={searchPlaceholder(search.project)} aria-keyshortcuts="Meta+K" />
          <kbd aria-hidden="true">⌘K</kbd>
        </label>
      )}
      {right && <div className="page-header-right">{right}</div>}
    </header>
  );
}
