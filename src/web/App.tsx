import { type CSSProperties, type DOMAttributes, type KeyboardEvent as KeyEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isKind, KIND_NAMES } from "../activity.ts";
import { Activity, activityLink } from "./Activity.tsx";
import { AddRepo } from "./AddRepo.tsx";
import { Development } from "./Development.tsx";
import { Done } from "./Done.tsx";
import { History } from "./History.tsx";
import { Merge } from "./Merge.tsx";
import { type Heartbeat, heartbeatText } from "./heartbeat.ts";
import { get, issueRef, link, type Overview as OverviewData, post, projectIndex, type ProjectRow, type Role, scoped, useBoard, useNow } from "./api.ts";
import { Help } from "./Help.tsx";
import { type HelpSection, OPEN_HELP } from "./help.ts";
import { Home } from "./Home.tsx";
import { pageStage, stageHue } from "./hues.ts";
import { Inbox, inboxStopped, lastMerged } from "./Inbox.tsx";
import { Machine } from "./Machine.tsx";
import { Overview } from "./Overview.tsx";
import { PageBoundary } from "./PageBoundary.tsx";
import { Planning } from "./Planning.tsx";
import { applyWidth, DRAG_PX, dragWidth, dropIndex, LONG_PRESS_MS, moveBy, movedText, moveTo, openCurrent, RAIL_DEFAULT, RAIL_MAX, RAIL_MIN, type RailWidth, railNames, railPx, readOpen, readWidth, restoreOpen, stepWidth, toggleOpen, writeOpen, writeWidth } from "./rail.ts";
import { missingProject, parseRoute, type Route, type View, unknownNotice } from "./route.ts";
import { SECTION_NAMES, Settings, settingsTab } from "./Settings.tsx";
import { Setup, setupStepName } from "./Setup.tsx";
import { Team } from "./Team.tsx";
import { Button, Empty, HUES, Ninja, Orb, ProjectName, Ticks, typing } from "./ui.tsx";

const ICONS: Record<View, string> = {
  overview: "M3 4h14v3H3zM3 8.5h14v3H3zM3 13h14v3H3z",
  home: "M3 16V9l3 3 4-6 3 4 4-5v11z",
  inbox: "M3 12.5h4l1.5 2.5h3l1.5-2.5h4M3 12.5 5.5 5h9L17 12.5V16H3z",
  planning: "M5 3h10v14H5zM8 7h4M8 10h4M8 13h2",
  development: "M3 4h14v12H3zM6 8l2.5 2L6 12M10.5 12.5h3.5",
  merge: "M6 3v14M14 11v6M6 6c0 4 8 1 8 5",
  done: "M4 10.5l4 4 8-9",
  history: "M4 10a6 6 0 1 0 12 0a6 6 0 1 0-12 0M10 7v3l2 2",
  // A pulse: things happening.
  activity: "M2 10h4l2-5 4 10 2-5h4",
  // The owner on top, the roles below.
  team: "M8 3h4v4H8zM10 7v3M4 10h12M4 10v3M10 10v3M16 10v3M2.5 13h3v3h-3zM8.5 13h3v3h-3zM14.5 13h3v3h-3z",
  settings: "M3 6h8M14 6h3M3 14h3M9 14h8M11 4v4M6 12v4",
  // A list with its first item checked.
  setup: "M3 5.5l1.5 1.5L7 4.5M9.5 6H17M4 10h3M9.5 10H17M4 14h3M9.5 14H17",
  add: "M10 4v12M4 10h12",
  // A screen on its stand.
  machine: "M3 4h14v9H3zM7 16h6M10 13v3",
};
const Icon = ({ view }: { view: View }) => (
  <svg viewBox="0 0 20 20" aria-hidden="true">
    <path d={ICONS[view]} />
  </svg>
);
const VIEWS: Array<{ view: View; label: string; key: string }> = [
  { view: "home", label: "Home", key: "h" },
  { view: "inbox", label: "Inbox", key: "i" },
  { view: "planning", label: "Planning", key: "p" },
  { view: "development", label: "Development", key: "d" },
  { view: "merge", label: "Merge", key: "m" },
  { view: "done", label: "Done", key: "n" },
  { view: "history", label: "History", key: "y" },
  { view: "activity", label: "Activity", key: "v" },
  { view: "team", label: "Team", key: "t" },
];

/**
 * `#/<view>/<id>`, or `#/p/<owner>/<name>/<view>/<id>` for a project's own pages. A view left out
 * is the board's first page: the overview with more than one project, else home.
 */
function useRoute(): Route {
  const read = () => {
    const route = parseRoute(location.hash);
    if (route.moved) history.replaceState(null, "", route.moved);
    return route;
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function App() {
  const route = useRoute();
  const { state, overview, projects, offline, empty, outdated, tick, reload, reorder } = useBoard(route.project);
  // "later" hides the reload banner until the page loads again.
  const [later, setLater] = useState(false);
  const many = projects.length > 1;
  // One project has no overview; a project's page names it, the overview and the whole inbox do not.
  const view: View = route.view === "overview" && !many ? "home" : (route.view ?? (many ? "overview" : "home"));
  const id = route.id;
  const across = many && !route.project && (view === "overview" || view === "inbox" || view === "activity" || view === "machine");
  // An address naming a project the board does not serve shows that, never another project's pages.
  const missing = missingProject(route, projects);
  const lost = unknownNotice(route);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  /** The help open (at a section, from a page's "how this works"), or closed. */
  const [help, setHelp] = useState<boolean | HelpSection>(false);
  const onError = useCallback((e: string) => setError(e), []);
  const roleIndex = useCallback((role: string) => Math.max(0, roles.findIndex((r) => r.name === role)), [roles]);

  const project = state?.project;
  useEffect(() => {
    if (!project) return;
    get<{ roles: Role[] }>(scoped("/roles"))
      .then((r) => setRoles(r.roles))
      .catch(() => {});
  }, [view, project]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  /** A repository just put on the list opens on its first setup step, at its own address. */
  const onAdded = useCallback(
    (added: string, warning: string | null) => {
      // The list is read again first: an empty board would otherwise send the new address back to adding one.
      void reload().then(() => {
        location.hash = `#/p/${added}/setup/step-1`;
        setNotice(warning);
      });
    },
    [reload],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.key !== "g") return;
      const next = (n: KeyboardEvent) => {
        const hit = [...VIEWS, { view: "settings" as View, key: "s" }, { view: "overview" as View, key: "a" }, { view: "development" as View, key: "r" }].find((v) => v.key === n.key);
        if (hit && !typing(n)) {
          location.hash = hit.view === "overview" ? "#/" : (hit.view === "inbox" || hit.view === "activity") && !parseRoute(location.hash).project ? `#/${hit.view}` : link(`/${hit.view}`);
          n.preventDefault();
          n.stopPropagation();
        }
        window.removeEventListener("keydown", next, true);
      };
      window.addEventListener("keydown", next, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // `?` opens the help on every page and Esc closes it; while it is open, no other shortcut acts behind it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (help && e.key === "Escape") setHelp(false);
      else if (e.key === "?" && !typing(e)) setHelp(!help);
      else if (!help || typing(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [help]);
  useEffect(() => {
    const on = (e: Event) => setHelp((e as CustomEvent<HelpSection>).detail);
    window.addEventListener(OPEN_HELP, on);
    return () => window.removeEventListener(OPEN_HELP, on);
  }, []);
  const helpOverlay = help && <Help many={many} ready={state?.settings.readyLabel ?? "ready"} hold={state?.settings.holdLabel ?? "shogun:hold"} {...(typeof help === "string" ? { at: help } : {})} onClose={() => setHelp(false)} />;
  const helpButton = (
    <button type="button" className="help-key flex-none text-muted hover:text-text" aria-label="help" title="help: shortcuts, labels, cards and the guard" onClick={() => setHelp(true)}>
      ?
    </button>
  );

  const needs = many ? (overview?.cards.length ?? 0) : (state?.cards.length ?? 0);
  useEffect(() => {
    document.title = needs ? `(${needs}) shogun-flow` : "shogun-flow";
  }, [needs]);

  // A project being set up lives at its setup's address; a started one has no setup to show.
  useEffect(() => {
    if (!state || across || (route.project && state.project !== route.project)) return;
    if (!state.started && view !== "settings" && view !== "setup" && view !== "overview" && view !== "add" && view !== "machine") location.replace(link("/setup"));
    else if (state.started && view === "setup") location.replace(link("/home"));
  }, [state?.started, state?.project, view, across, route.project]);

  // With no repository on the list, adding one is the only place to be: the address says so too.
  useEffect(() => {
    if (empty && !offline && view !== "add") location.replace("#/add");
  }, [empty, offline, view]);

  // After a switch, the old project's state stays until the new one arrives: show loading instead.
  const stale = !!state && !!route.project && projects.includes(route.project) && state.project !== route.project;
  // No repository served at all: the board opens on adding one, as a project being set up.
  if (empty && !offline && !state)
    return (
      <div className="flex h-full flex-col">
        <header className="flex h-11 flex-none items-center gap-3 border-b border-header-border bg-header px-3">
          <span className="flex flex-none items-center gap-2 font-medium">
            <Ninja />
            <span className="max-md:hidden">shogun-flow</span>
          </span>
          <span className="text-dim" aria-hidden="true">/</span>
          <Crumbs trail={ADD_CRUMBS} />
        </header>
        <div className="flex min-h-0 flex-1">
          <nav className="rail flex flex-none flex-col">
            <a href="#/add" className="rail-row no-underline" aria-current="page" title="Setup">
              <Icon view="setup" />
              <span className="flex-1 folded:hidden">Setup</span>
            </a>
            <RailEdge />
          </nav>
          <main className="min-w-0 flex-1 overflow-auto">
            <AddRepo canBack={false} onAdded={onAdded} />
          </main>
        </div>
        <footer className="flex h-8 flex-none items-center gap-3 border-t border-border bg-status px-3 text-12">
          <span className="text-warning">setting up</span>
          <span className="text-muted">no repository yet</span>
          <span className="flex-1" />
          {helpButton}
        </footer>
        {helpOverlay}
      </div>
    );
  if (!state || stale)
    return (
      <div className="grid h-full place-items-center">
        {offline ? <Empty title="the daemon is not answering" hint="start it again: shogun-flow start" /> : <span className="text-muted">loading</span>}
      </div>
    );

  const live = state.mode === "live";
  // A project never started shows its setup (`#/setup/step-N`) in place of every page of its own but
  // the settings; the effect above moves the address there, and a started project's setup to its home.
  const adding = view === "add";
  const settingUp = !state.started && !across && !adding && !missing;
  const setup = settingUp && view !== "settings" && view !== "overview" && view !== "machine";
  const setMode = (mode: "dry" | "live") => {
    setConfirmLive(false);
    post(scoped("/mode"), { mode }).catch((e: Error) => onError(e.message));
  };
  const wouldStart = state.plan?.start.length ?? 0;
  const run = (view === "development" || view === "history") && id ? [...state.runs, ...state.recent].find((r) => r.id === id) : undefined;
  const crumbs: Array<{ label: string; href?: string }> = missing ? [{ label: "No project" }] : adding ? ADD_CRUMBS : setup ? [{ label: "Setup", href: link("/setup") }, { label: setupStepName(view === "setup" ? id : null, state.project) }] : [
    { label: VIEW_NAMES[view], ...(id ? { href: view === "overview" ? "#/" : (view === "inbox" || view === "activity") && across ? `#/${view}` : link(`/${view}`) } : {}) },
    ...(view === "settings" ? [{ label: SECTION_NAMES[settingsTab(id)] }] : view === "activity" ? (isKind(id) ? [{ label: KIND_NAMES[id] }] : []) : id ? [{ label: run ? `${issueRef(run.issue)} ${run.title}` : view === "planning" && id === "not-queued" ? "Not queued yet" : id }] : []),
  ];
  if (view === "settings" && crumbs[0]) crumbs[0].href = link("/settings");
  // A stage page (Planning, Development, Merge, Done) wears its stage's hue: on its name and as a moving edge under the header.
  const stage = setup || adding || across ? null : pageStage(view);
  const hue = stage ? stageHue(stage) : undefined;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 flex-none items-center gap-3 border-b border-header-border bg-header px-3">
        <a href="#/" className="flex flex-none items-center gap-2 font-medium no-underline">
          <Ninja />
          <span className="max-md:hidden">shogun-flow</span>
        </a>
        <span className="text-dim" aria-hidden="true">/</span>
        {many && (
          <>
            <Switcher projects={projects} current={across || adding || missing ? null : state.project} needs={(p) => overview?.cards.filter((c) => c.project === p).length ?? 0} />
            <span className="text-dim" aria-hidden="true">/</span>
          </>
        )}
        <Crumbs trail={crumbs} hue={hue} />
        <span className="flex-1" />
        {across || settingUp || adding || missing ? null : (
          <>
            {confirmLive && (
              <>
                <span className="text-12 text-muted max-md:hidden">
                  {wouldStart ? `${wouldStart} ${wouldStart === 1 ? "agent starts" : "agents start"} now` : "agents start as issues become ready"}, {state.settings.permissions === "auto" ? "prompts off" : "prompts on"}
                </span>
                <Button variant="primary" onClick={() => setMode("live")}>
                  go live
                </Button>
                <Button variant="ghost" onClick={() => setConfirmLive(false)}>
                  not yet
                </Button>
              </>
            )}
            {state.settings.autoMerge && (
              <a href={link("/settings/roles")} className="flex-none rounded-[2px] border border-warning/40 px-1.5 text-11 text-warning no-underline hover:bg-raised" title="auto-merge is on: a pull request the reviewer passed, green and without conflicts, is merged with no one in the loop. Settings, Roles turns it off" data-auto-merge>
                auto-merge
              </a>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={live}
              aria-label="live"
              className="mode-switch flex-none"
              title={live ? "turn off: nothing new starts; live runs finish" : "go live: ready issues start"}
              onClick={() => (live ? setMode("dry") : state.settings.permissions ? setConfirmLive(!confirmLive) : (location.hash = "#/settings"))}
            >
              <span data-on={!live}>off</span>
              <span data-on={live} className={live ? "flow-bar" : undefined}>
                live
              </span>
            </button>
          </>
        )}
      </header>
      {hue && <div className="flow-edge flow-edge-top h-0.5 flex-none" style={{ "--hue": hue } as CSSProperties} data-stage-edge={stage} aria-hidden="true" />}

      <div className="flex min-h-0 flex-1">
        {many ? (
          <ProjectsRail projects={projects} overview={overview} current={across || adding || missing ? null : state.project} view={view} setup={setup} adding={adding} onReorder={(order) => reorder(order).catch((e: Error) => onError(`the order was not kept: ${e.message}`))} />
        ) : (
          <nav className="rail flex flex-none flex-col">
            {(settingUp || (adding && !state.started)) && (
              <a href={link("/setup")} className="rail-row no-underline" aria-current={setup ? "page" : undefined} title="Setup">
                <Icon view="setup" />
                <span className="flex-1 folded:hidden">Setup</span>
              </a>
            )}
            {!settingUp && !(adding && !state.started) && VIEWS.map((v) => (
              <a key={v.view} href={link(`/${v.view}`)} className="rail-row no-underline" aria-current={view === v.view ? "page" : undefined} title={v.label}>
                <Icon view={v.view} />
                <span className="flex-1 folded:hidden">{v.label}</span>
                {v.view === "inbox" && needs > 0 && <span className="text-12 font-medium text-signal folded:hidden">{needs}</span>}
                {v.view === "development" && state.runs.length > 0 && <span className="text-12 text-muted folded:hidden">{state.runs.length}</span>}
              </a>
            ))}
            <a href={link("/settings")} className="rail-row no-underline" aria-current={view === "settings" ? "page" : undefined} title="Settings">
              <Icon view="settings" />
              <span className="flex-1 folded:hidden">Settings</span>
            </a>
            <span className="flex-1" />
            <AddLink adding={adding} />
            <RailEdge />
          </nav>
        )}

        <main className="min-w-0 flex-1 overflow-auto">
          <PageBoundary page={`${route.project ?? ""}/${view}/${id ?? ""}`} outdated={outdated}>
            {missing ? (
              <NoProject project={missing} projects={projects} many={many} />
            ) : (
              <>
            {lost && (
              <p className="border-b border-border px-6 py-2 text-13 text-warning" role="status">
                {lost}
              </p>
            )}
            {view === "overview" && overview && <Overview data={overview} />}
            {setup && <Setup state={state} step={view === "setup" ? id : null} onError={onError} onStarted={reload} />}
            {!setup && view === "home" && <Home state={state} tick={tick} />}
            {!setup && view === "inbox" && <Inbox cards={many ? (overview?.cards ?? []) : state.cards} projects={projects} filter={many ? route.project : null} runs={many ? (overview?.runs ?? []).filter((r) => !route.project || r.project === route.project) : state.runs} merged={lastMerged(many ? overview : null, many ? route.project : state.project, state)} dry={!across && !live} stopped={many ? inboxStopped(overview, route.project) : undefined} roleIndex={roleIndex} onError={onError} />}
            {!setup && view === "planning" && <Planning state={state} focus={id} onError={onError} />}
            {!setup && view === "development" && <Development state={state} openId={id} tick={tick} roleIndex={roleIndex} onError={onError} />}
            {!setup && view === "activity" && <Activity project={across ? null : state.project} filter={id} tick={tick} roleIndex={roleIndex} />}
            {!setup && view === "history" && <History project={state.project} openId={id} tick={tick} role={route.role ?? null} roleIndex={roleIndex} onError={onError} />}
            {!setup && view === "merge" && <Merge project={state.project} tick={tick} roleIndex={roleIndex} onError={onError} />}
            {!setup && view === "done" && <Done project={state.project} tick={tick} onError={onError} />}
            {!setup && view === "team" && <Team project={state.project} openRole={id} tick={tick} />}
            {adding && <AddRepo canBack={history.length > 1} onAdded={onAdded} />}
            {view === "settings" && <Settings state={state} tab={id} onError={onError} onAgain={reload} />}
            {view === "machine" && <Machine onError={onError} />}
              </>
            )}
          </PageBoundary>
        </main>
      </div>

      <footer className="flex h-8 flex-none items-center gap-3 border-t border-border bg-status px-3 text-12">
        {offline ? <span className="flex-none whitespace-nowrap text-warning" role="status">daemon not answering · retrying · start it again: shogun-flow</span> : across || missing ? <span className="flex-none whitespace-nowrap text-muted">all projects</span> : settingUp ? <span className="flex-none whitespace-nowrap text-warning">setting up</span> : <span className={`flex-none ${live ? "text-accent" : "text-warning"}`}>{live ? "live" : "off"}</span>}
        {!offline && ((across || missing) && overview ? overview.live : state.runs.length) > 0 && <Orb state="working" label="agents at work" />}
        {!offline && <span className="flex-none whitespace-nowrap text-muted">{(across || missing) && overview ? `${overview.live} of ${overview.maxAgents} working` : `${state.runs.length} of ${state.settings.maxAgents} working`}</span>}
        {!offline && <Beat beat={(across || missing) && overview ? { startedAt: overview.startedAt } : state.heartbeat} />}
        {needs > 0 && (
          <a href="#/inbox" className="text-signal no-underline">
            {needs} {needs === 1 ? "needs" : "need"} you
          </a>
        )}
        {error && <span className="verbatim truncate text-danger">{error}</span>}
        {notice && !error && <span className="verbatim truncate text-warning"><Ticks text={notice} /></span>}
        <span className="flex-1" />
        {helpButton}
      </footer>
      {outdated && !later && <ReloadBanner onLater={() => setLater(true)} />}
      {helpOverlay}
    </div>
  );
}

/** The heartbeat on the status line, ticking every second. */
function Beat({ beat }: { beat: (Partial<Heartbeat> & { startedAt: number }) | undefined }) {
  const now = useNow();
  if (!beat?.startedAt) return null;
  return <span className="flex-none whitespace-nowrap tabular-nums text-muted max-sm:hidden" title="when the daemon last looked at the tracker for ready issues, when it looks next, and how long it has run">{heartbeatText(beat, now)}</span>;
}

/** An address naming a project this board does not serve: say so, and where to go instead. */
function NoProject({ project, projects, many }: { project: string; projects: string[]; many: boolean }) {
  return (
    <div className="mx-auto max-w-[640px] px-6 py-10">
      <h1 className="text-15 font-medium">
        no project <span className="verbatim">{project}</span> on this board
      </h1>
      <p className="mt-2 text-muted">The address names a repository that is not on the list. Nothing of another project is shown in its place.</p>
      <ul className="mt-6 flex flex-col gap-2">
        <li>
          <a href="#/">{many ? "the overview" : "the board"}</a>
        </li>
        {projects.map((p) => (
          <li key={p}>
            <a href={link("/home", p)}>
              <ProjectName project={p} />
            </a>
          </li>
        ))}
        <li>
          <a href="#/add">add a repository</a>
        </li>
      </ul>
    </div>
  );
}

/**
 * The rail's edge: dragged to resize the rail, past the narrowest to fold it to its icons; arrow keys move
 * it a step, a double click sets it back. The width goes straight onto the page while dragging (no render
 * of the rail on the way) and is kept in this browser when let go. Hidden where the rail is icons anyway.
 */
function RailEdge() {
  const [width, setWidth] = useState<RailWidth>(readWidth);
  const drag = useRef<{ x: number; from: number; to: RailWidth; frame: number } | null>(null);
  const set = (w: RailWidth) => {
    setWidth(w);
    applyWidth(w);
    writeWidth(w);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    cancelAnimationFrame(d.frame);
    e.currentTarget.removeAttribute("data-dragging");
    document.documentElement.removeAttribute("data-rail-dragging");
    set(d.to);
  };
  return (
    <div
      className="rail-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="resize the menu"
      aria-valuemin={RAIL_MIN}
      aria-valuemax={RAIL_MAX}
      aria-valuenow={width === "icons" ? RAIL_MIN : width}
      aria-valuetext={width === "icons" ? "icons only" : `${width} pixels`}
      tabIndex={0}
      title="drag to resize, double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.setAttribute("data-dragging", "");
        document.documentElement.setAttribute("data-rail-dragging", "");
        drag.current = { x: e.clientX, from: railPx(width), to: width, frame: 0 };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const next = dragWidth(d.from + e.clientX - d.x);
        if (next === d.to) return;
        d.to = next;
        cancelAnimationFrame(d.frame);
        d.frame = requestAnimationFrame(() => applyWidth(next));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => set(RAIL_DEFAULT)}
      onKeyDown={(e) => {
        const next = e.key === "ArrowLeft" ? stepWidth(width, -1) : e.key === "ArrowRight" ? stepWidth(width, 1) : e.key === "Home" ? "icons" : e.key === "End" ? RAIL_MAX : null;
        if (next === null) return;
        e.preventDefault();
        set(next);
      }}
    />
  );
}

/** Adding a repository: the rail's last row, quiet until it is the page. */
function AddLink({ adding }: { adding: boolean }) {
  return (
    <a href="#/add" className={`rail-row text-13 no-underline ${adding ? "text-text" : "text-muted hover:text-text"}`} aria-current={adding ? "page" : undefined} title="add a repository">
      <Icon view="add" />
      <span className="flex-1 folded:hidden">add a repository</span>
    </a>
  );
}

/**
 * The rail with more than one project: Overview and every project's Inbox on top, then one group per
 * project (its name, off or live, what needs you, the agents at work) with its pages below it, and
 * adding a repository at the foot. Groups open and close from their row and stay as the owner left
 * them in this browser; the project being looked at opens when it is navigated to. A group's row drags
 * the group up or down (a mouse once it moves, a finger or the icon-only rail after a long press), or
 * Alt+arrows move it; the daemon keeps the order for every page and browser.
 */
function ProjectsRail({ projects, overview, current, view, setup, adding, onReorder }: { projects: string[]; overview: OverviewData | null; current: string | null; view: View; setup: boolean; adding: boolean; onReorder(order: string[]): void }) {
  const [open, setOpen] = useState<string[]>(() => restoreOpen(readOpen(), current));
  const seen = useRef(current);
  useEffect(() => {
    if (current === seen.current) return;
    seen.current = current;
    setOpen((o) => openCurrent(o, current));
  }, [current]);
  useEffect(() => {
    writeOpen(open);
  }, [open]);
  const cards = overview?.cards ?? [];
  const all = cards.length;
  const names = railNames(projects);

  // ---- moving a group ----
  const list = useRef<HTMLDivElement>(null);
  /** The order while a group is dragged: the groups move to it as the pointer goes. */
  const [drag, setDrag] = useState<{ project: string; order: string[] } | null>(null);
  const press = useRef<{ project: string; el: HTMLElement; id: number; mouse: boolean; y: number; timer: number; on: boolean; order: string[] } | null>(null);
  /** A drag just ended on a row: the click that follows is not a toggle. */
  const dragged = useRef(false);
  const [said, setSaid] = useState("");
  const refocus = useRef<string | null>(null);
  const shown = drag?.order ?? projects;

  const lift = () => {
    const p = press.current;
    if (!p || p.on) return;
    clearTimeout(p.timer);
    p.on = true;
    try {
      p.el.setPointerCapture(p.id);
    } catch {}
    p.order = projects;
    setDrag({ project: p.project, order: projects });
  };
  const drop = (keep: boolean) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (!p.on) return;
    dragged.current = true;
    setDrag(null);
    if (keep && p.order.join("\n") !== projects.join("\n")) {
      onReorder(p.order);
      setSaid(movedText(names.get(p.project) ?? p.project, p.order, p.project));
    }
  };
  // While a group is lifted, a finger moves it rather than scrolling the rail, and Escape puts it back.
  useEffect(() => {
    if (!drag) return;
    const still = (e: TouchEvent) => e.preventDefault();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && drop(false);
    document.addEventListener("touchmove", still, { passive: false });
    window.addEventListener("keydown", esc);
    document.documentElement.setAttribute("data-rail-moving", "");
    return () => {
      document.removeEventListener("touchmove", still);
      window.removeEventListener("keydown", esc);
      document.documentElement.removeAttribute("data-rail-moving");
    };
  }, [!!drag]);
  const handlers = (project: string) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      dragged.current = false;
      if (e.button !== 0 || press.current) return;
      const mouse = e.pointerType === "mouse";
      press.current = { project, el: e.currentTarget, id: e.pointerId, mouse, y: e.clientY, on: false, order: projects, timer: window.setTimeout(lift, LONG_PRESS_MS) };
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      if (!p.on) {
        const far = Math.abs(e.clientY - p.y);
        if (p.mouse && far > DRAG_PX) lift();
        // A finger that moves before the long press is scrolling the rail.
        else if (!p.mouse && far > 8) drop(false);
        return;
      }
      const groups = [...(list.current?.querySelectorAll<HTMLElement>("[data-group]") ?? [])].filter((g) => g.dataset.group !== p.project);
      const order = moveTo(p.order, p.project, dropIndex(e.clientY, groups.map((g) => g.getBoundingClientRect())));
      if (order.join("\n") === p.order.join("\n")) return;
      p.order = order;
      setDrag({ project: p.project, order });
    },
    onPointerUp: () => drop(true),
    onPointerCancel: () => drop(false),
    onContextMenu: (e: { preventDefault(): void }) => {
      if (press.current) e.preventDefault();
    },
    onKeyDown: (e: KeyEvent<HTMLButtonElement>) => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const order = moveBy(projects, project, e.key === "ArrowUp" ? -1 : 1);
      if (!order) return setSaid(`${names.get(project) ?? project} is ${e.key === "ArrowUp" ? "first" : "last"} already`);
      refocus.current = project;
      onReorder(order);
      setSaid(movedText(names.get(project) ?? project, order, project));
    },
  });
  // A group moved by the keyboard keeps the focus on its row.
  useLayoutEffect(() => {
    const p = refocus.current;
    if (!p) return;
    refocus.current = null;
    const row = list.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(p)}"] .rail-head`);
    if (row && document.activeElement !== row) row.focus();
  }, [projects]);

  return (
    <nav className="rail flex flex-none flex-col" aria-label="projects">
      <div className="rail-top">
        <a href="#/" className="rail-row no-underline" aria-current={view === "overview" ? "page" : undefined} title="Overview">
          <Icon view="overview" />
          <span className="flex-1 folded:hidden">Overview</span>
        </a>
        <a href="#/inbox" className="rail-row no-underline" aria-current={view === "inbox" && !current && !adding ? "page" : undefined} title="Inbox: every project">
          <Icon view="inbox" />
          <span className="flex-1 folded:hidden">Inbox</span>
          {all > 0 && <span className="rail-count text-12 font-medium text-signal">{all}</span>}
        </a>
        <a href={activityLink(null)} className="rail-row no-underline" aria-current={view === "activity" && !current && !adding ? "page" : undefined} title="Activity: every project">
          <Icon view="activity" />
          <span className="flex-1 folded:hidden">Activity</span>
        </a>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto">
        {shown.map((p) => (
          <ProjectGroup
            key={p}
            project={p}
            name={names.get(p) ?? p}
            row={overview?.projects.find((r) => r.project === p) ?? null}
            needs={cards.filter((c) => c.project === p).length}
            open={open.includes(p)}
            onToggle={() => {
              if (dragged.current) dragged.current = false;
              else setOpen((o) => toggleOpen(o, p));
            }}
            page={current === p ? (setup ? "setup" : view) : null}
            moving={drag?.project === p}
            move={handlers(p)}
          />
        ))}
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <AddLink adding={adding} />
      <RailEdge />
    </nav>
  );
}

/** What moves a group: its row's pointer and keyboard handlers. */
type GroupMove = Partial<Pick<DOMAttributes<HTMLButtonElement>, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onContextMenu" | "onKeyDown">>;

export function ProjectGroup({ project, name, row, needs, open, onToggle, page, moving = false, move = {} }: { project: string; name: string; row: ProjectRow | null; needs: number; open: boolean; onToggle(): void; page: View | null; moving?: boolean; move?: GroupMove }) {
  const id = `rail-${project.replace(/[^a-z0-9]/gi, "-")}`;
  const started = row?.started ?? true;
  const live = row?.mode === "live" && started;
  const state = !row ? null : !started ? "setting up" : live ? "live" : "off";
  const working = row?.runs ?? 0;
  const pages: Array<{ view: View; label: string }> = started ? [...VIEWS, { view: "settings", label: "Settings" }] : [{ view: "setup", label: "Setup" }, { view: "settings", label: "Settings" }];
  return (
    <div className="rail-group" data-group={project} data-moving={moving || undefined}>
      <button
        type="button"
        className={`rail-row rail-head ${page ? "text-text" : "text-muted"}`}
        aria-expanded={open}
        aria-controls={id}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        title={`${project}${state ? `: ${state}` : ""}${needs ? `, ${needs} ${needs === 1 ? "needs" : "need"} you` : ""}${working ? `, ${working} working` : ""}. Drag, or Alt+arrows, to move it`}
        onClick={onToggle}
        {...move}
      >
        <svg viewBox="0 0 10 10" className="rail-chevron folded:hidden" aria-hidden="true">
          <path d="M3 2l3 3-3 3" />
        </svg>
        <span className="rail-initial hidden folded:inline-block" style={{ color: HUES[projectIndex(project) % HUES.length] }} aria-hidden="true">
          {name.charAt(0)}
        </span>
        <ProjectName project={project} name={name} className="flex-1 folded:hidden" />
        {state && <span className={`rail-dot folded:hidden ${live ? "bg-accent" : "bg-warning"}`} role="img" aria-label={state} />}
        {needs > 0 && (
          <span className="rail-count text-12 font-medium text-signal">
            {needs}
            <span className="sr-only"> {needs === 1 ? "needs" : "need"} you</span>
          </span>
        )}
        {working > 0 && (
          <span className="flex flex-none items-center gap-1 text-12 text-muted folded:hidden">
            <span className="rail-orb" aria-hidden="true">
              <Orb state="working" />
            </span>
            {working}
            <span className="sr-only"> working</span>
          </span>
        )}
      </button>
      <div id={id} hidden={!open}>
        {pages.map((v) => (
          <a key={v.view} href={v.view === "setup" ? link("/setup", project) : link(`/${v.view}`, project)} className="rail-row rail-sub no-underline" aria-current={page === v.view ? "page" : undefined} title={`${project}: ${v.label}`}>
            <Icon view={v.view} />
            <span className="flex-1 folded:hidden">{v.label}</span>
            {v.view === "inbox" && needs > 0 && <span className="text-12 font-medium text-signal folded:hidden">{needs}</span>}
            {v.view === "development" && working > 0 && <span className="text-12 text-muted folded:hidden">{working}</span>}
          </a>
        ))}
      </div>
    </div>
  );
}

/** Each view's name in the breadcrumb: a place, in sentence case, as in the rail. */
const VIEW_NAMES: Record<View, string> = { overview: "Overview", home: "Home", inbox: "Inbox", planning: "Planning", development: "Development", merge: "Merge", done: "Done", history: "History", activity: "Activity", team: "Team", settings: "Settings", setup: "Setup", add: "Repository", machine: "Machine" };
/** Adding a repository comes before its setup. */
const ADD_CRUMBS = [{ label: "Setup" }, { label: "Repository" }];

/** Where you are, after the project: the view, then what is open in it. The last one is not a link. */
function Crumbs({ trail, hue }: { trail: Array<{ label: string; href?: string }>; hue?: string }) {
  return (
    <nav className="flex min-w-0 items-center gap-3 normal-case" aria-label="breadcrumb">
      {trail.map((c, i) => {
        const last = i === trail.length - 1;
        return (
          <span key={i} className={`flex items-center gap-3 ${last ? "min-w-0" : "flex-none max-md:hidden"}`}>
            {i > 0 && <span className="text-dim max-md:hidden" aria-hidden="true">/</span>}
            {last || !c.href ? (
              <span className={`truncate ${last ? "text-text" : "text-muted"}`} style={i === 0 && hue ? { color: hue } : undefined} aria-current={last ? "page" : undefined}>
                {c.label}
              </span>
            ) : (
              <a href={c.href} className="text-muted no-underline hover:text-text" style={i === 0 && hue ? { color: hue } : undefined}>
                {c.label}
              </a>
            )}
          </span>
        );
      })}
    </nav>
  );
}

/** The header's project switcher: every project with what needs you in it, and the overview. */
function Switcher({ projects, current, needs }: { projects: string[]; current: string | null; needs(project: string): number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("hashchange", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("hashchange", close);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative min-w-0">
      <button type="button" className="flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[2px] px-2 text-muted hover:bg-raised" aria-label={`switch project: ${current ?? "all projects"}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {current ? (
          <>
            <ProjectName project={current} className="max-md:hidden" />
            <ProjectName project={current} name={current.split("/").pop()} className="md:hidden" />
          </>
        ) : (
          <span className="truncate">all projects</span>
        )}
        <svg viewBox="0 0 10 10" className="size-2.5 flex-none" aria-hidden="true">
          <path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <div className="menu" role="menu">
          <a href="#/" role="menuitem" aria-current={current ? undefined : "page"}>
            <span className="flex-1 text-muted">all projects</span>
          </a>
          {projects.map((p) => (
            <a key={p} href={link("/home", p)} role="menuitem" aria-current={current === p ? "page" : undefined}>
              <ProjectName project={p} className="flex-1" />
              {needs(p) > 0 && <span className="text-12 font-medium text-signal">{needs(p)}</span>}
            </a>
          ))}
          <a href="#/add" role="menuitem" className="mt-1 border-t border-border">
            <span className="flex-1 text-muted">+ add a repository</span>
          </a>
        </div>
      )}
    </div>
  );
}

/** A new build is served: a floating banner at the top, centred, until the owner reloads or puts it off. */
function ReloadBanner({ onLater }: { onLater: () => void }) {
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-14 z-40 flex justify-center px-4">
      <div className="flow-border pointer-events-auto flex items-center gap-4 rounded-[4px] bg-top px-4 py-2.5 text-13 shadow-[0_12px_40px_-12px_rgb(0_225_255/0.45)]">
        <span className="flow-text font-medium">a new version of the board is ready</span>
        <Button variant="primary" onClick={() => location.reload()}>
          reload
        </Button>
        <button type="button" className="text-12 text-muted hover:text-text" onClick={onLater}>
          later
        </button>
      </div>
    </div>
  );
}
