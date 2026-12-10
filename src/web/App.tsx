import { useCallback, useEffect, useRef, useState } from "react";
import { isKind, KIND_NAMES } from "../activity.ts";
import { NOT_LET_IN } from "../remote.ts";
import { Activity } from "./Activity.tsx";
import { AddRepo } from "./AddRepo.tsx";
import { Development } from "./Development.tsx";
import { HeaderDispatch } from "./Dispatch.tsx";
import { DoneView } from "./DoneView.tsx";
import { History } from "./History.tsx";
import { Merge } from "./Merge.tsx";
import { get, issueRef, link, post, type Role, scoped, useBoard } from "./api.ts";
import { Help } from "./Help.tsx";
import { type HelpSection, OPEN_HELP } from "./help.ts";
import { InboxView } from "./InboxView.tsx";
import { HoverCardHost, learnIssues, setHoverRuns } from "./IssueHover.tsx";
import { Jarvis } from "./Jarvis.tsx";
import { Machine } from "./Machine.tsx";
import { NextView } from "./NextView.tsx";
import { NowView } from "./NowView.tsx";
import { PlanView } from "./PlanView.tsx";
import { Overview, Status } from "./Overview.tsx";
import { PageBoundary } from "./PageBoundary.tsx";
import { Planning } from "./Planning.tsx";
import { pickTarget, readFolded, stepProject, writeFolded } from "./rail.ts";
import { boardHref, isBoardView, missingProject, parseRoute, type Route, type View, unknownNotice } from "./route.ts";
import { SECTION_NAMES, Settings, settingsTab } from "./Settings.tsx";
import { type BoardViewProps, Nav, PageHeader } from "./Shell.tsx";
import { Setup, setupStepName } from "./Setup.tsx";
import { Team } from "./Team.tsx";
import { Timeline } from "./Timeline.tsx";
import { Button, Empty, ProjectName, Ticks, typing } from "./ui.tsx";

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


/** `g` then a letter: the four views first, then the pages Setup reaches. */
const KEYS: Array<{ key: string; view: View }> = [
  { key: "i", view: "inbox" },
  { key: "b", view: "tasks" },
  { key: "c", view: "plan" },
  { key: "w", view: "next" },
  { key: "h", view: "now" },
  { key: "a", view: "now" },
  { key: "n", view: "done" },
  { key: "k", view: "jarvis" },
  { key: "u", view: "status" },
  { key: "l", view: "timeline" },
  { key: "t", view: "team" },
  { key: "s", view: "settings" },
  { key: "p", view: "planning" },
  { key: "d", view: "development" },
  { key: "r", view: "development" },
  { key: "m", view: "merge" },
  { key: "y", view: "history" },
  { key: "v", view: "activity" },
];

export function App() {
  const route = useRoute();
  const picked = route.project ?? route.filter ?? null;
  const { state, overview, projects, offline, locked, empty, outdated, tick, reload, setTeam } = useBoard(picked);
  // "later" hides the reload banner until the page loads again.
  const [later, setLater] = useState(false);
  const many = projects.length > 1;
  // The board opens on Now.
  const view: View = route.view ?? "now";
  const id = route.id;
  const board = isBoardView(view);
  const across = board || (many && !route.project && (view === "jarvis" || view === "overview" || view === "status" || view === "activity" || view === "machine"));
  // An address naming a project the board does not serve shows that, never another project's pages.
  const missing = missingProject(route, projects) ?? (route.filter && projects.length && !projects.includes(route.filter) ? route.filter : null);
  const lost = unknownNotice(route);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const [folded, setFolded] = useState(readFolded);
  const [query, setQuery] = useState("");
  /** The help open (at a section, from a page's "how this works"), or closed. */
  const [help, setHelp] = useState<boolean | HelpSection>(false);
  const onError = useCallback((e: string) => setError(e), []);
  const roleIndex = useCallback((role: string) => Math.max(0, roles.findIndex((r) => r.name === role)), [roles]);
  const fold = useCallback((f: boolean) => {
    setFolded(f);
    writeFolded(f);
  }, []);

  // The search is the view's: another view or another project starts it empty.
  useEffect(() => setQuery(""), [view, picked]);

  const project = state?.project;
  useEffect(() => {
    if (!project) return;
    get<{ roles: Role[] }>(scoped("/roles"))
      .then((r) => setRoles(r.roles))
      .catch(() => {});
  }, [view, project]);

  // The hover card names the agent on an issue, and finds a Linear key's project by its prefix.
  useEffect(() => {
    if (!overview) return;
    setHoverRuns(overview.runs);
    for (const r of overview.runs) learnIssues(r.project, [r.issue]);
    for (const c of overview.cards) learnIssues(c.project, [c.issue ?? c.run?.issue ?? ""]);
  }, [overview]);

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

  // ⌘K (Ctrl+K) focuses the page header's search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      const box = document.querySelector<HTMLInputElement>("[data-board-search]");
      if (!box) return;
      e.preventDefault();
      box.focus();
      box.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // `g` then a letter: the `g` arms it (after the page had its say), the next key is taken before any page sees it.
  useEffect(() => {
    let armed = false;
    const onKey = (e: KeyboardEvent) => {
      if (!typing(e) && e.key === "g") armed = true;
    };
    const next = (n: KeyboardEvent) => {
      if (!armed) return;
      armed = false;
      if (typing(n)) return;
      const to = KEYS.find((k) => k.key === n.key)?.view;
      if (!to) return;
      const r = parseRoute(location.hash);
      const filter = r.project ?? r.filter ?? null;
      location.hash = isBoardView(to) ? boardHref(to, filter) : to === "jarvis" || to === "status" ? `#/${to}` : to === "activity" && !r.project ? "#/activity" : link(`/${to}`);
      n.preventDefault();
      n.stopPropagation();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", next, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", next, true);
    };
  }, []);

  // `[` and `]`: the previous and next project, on the same view.
  const stepRef = useRef({ projects, view, id, overview });
  stepRef.current = { projects, view, id, overview };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "[" && e.key !== "]") || typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const { projects: list, view: v, id: i, overview: o } = stepRef.current;
      const r = parseRoute(location.hash);
      const to = stepProject(list, r.project ?? r.filter ?? null, e.key === "[" ? -1 : 1);
      if (!to) return;
      e.preventDefault();
      location.hash = pickTarget(to, v, i, o?.projects.find((x) => x.project === to)?.started ?? true);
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
  const helpButton = (
    <button type="button" className="help-key shell-help" aria-label="help" title="help: shortcuts, labels, cards and the guard" onClick={() => setHelp(true)}>
      ?
    </button>
  );
  const helpOverlay = help && <Help many={many} ready={state?.settings.readyLabel ?? "ready"} hold={state?.settings.holdLabel ?? "shogun:hold"} {...(typeof help === "string" ? { at: help } : {})} onClose={() => setHelp(false)} />;

  // The tab's count is what needs an answer; the owner's own `human task` cards live in the Human Inbox and don't count here.
  const needs = (overview?.cards ?? state?.cards ?? []).filter((c) => c.kind !== "task").length;
  useEffect(() => {
    document.title = needs ? `(${needs}) shogun-flow` : "shogun-flow";
  }, [needs]);

  // A project being set up lives at its setup's address; a started one has no setup to show.
  useEffect(() => {
    if (!state || across || (route.project && state.project !== route.project)) return;
    if (!state.started && view !== "settings" && view !== "setup" && view !== "overview" && view !== "jarvis" && view !== "status" && view !== "add" && view !== "machine") location.replace(link("/setup"));
    else if (state.started && view === "setup") location.replace(link("/timeline"));
  }, [state?.started, state?.project, view, across, route.project]);

  // With no repository on the list, adding one is the only place to be: the address says so too.
  useEffect(() => {
    if (empty && !offline && view !== "add") location.replace("#/add");
  }, [empty, offline, view]);

  const toasts = (
    <div className="shell-toasts" role="status">
      {offline && <span className="text-warning">The daemon is not answering. Retrying; start it again with shogun-flow start.</span>}
      {error && <span className="verbatim text-danger">{error}</span>}
      {notice && !error && <span className="verbatim text-warning"><Ticks text={notice} /></span>}
    </div>
  );
  const nav = <Nav view={view} id={id} project={across ? (route.filter ?? null) : picked} projects={projects} overview={overview} folded={folded} onFold={fold} foot={helpButton} />;

  // A browser the guard refuses was never let in: one line says how, in place of the board and its errors.
  if (locked)
    return (
      <div className="grid h-full place-items-center" data-locked>
        <Empty title={NOT_LET_IN.replace("shogun-flow open", "`shogun-flow open`")} />
      </div>
    );
  // After a switch, the old project's state stays until the new one arrives: show loading instead.
  const stale = !!state && !!route.project && projects.includes(route.project) && state.project !== route.project;
  // No repository served at all: the board opens on adding one, as a project being set up.
  if (empty && !offline && !state)
    return (
      <div className="shell" data-folded={folded || undefined}>
        {nav}
        <main className="shell-main">
          <PageHeader title="Add a repository" />
          <AddRepo canBack={false} onAdded={onAdded} />
        </main>
        {toasts}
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
  const setup = settingUp && view !== "settings" && view !== "overview" && view !== "jarvis" && view !== "status" && view !== "machine";
  const setMode = (mode: "dry" | "live") => {
    setConfirmLive(false);
    post(scoped("/mode"), { mode }).catch((e: Error) => onError(e.message));
  };
  const wouldStart = state.plan?.start.length ?? 0;
  const run = (view === "development" || view === "history") && id ? [...state.runs, ...state.recent].find((r) => r.id === id) : undefined;
  const crumbs: Array<{ label: string; href?: string }> = missing ? [{ label: "No project" }] : adding ? ADD_CRUMBS : setup ? [{ label: "Setup", href: link("/setup") }, { label: setupStepName(view === "setup" ? id : null, state.project) }] : [
    { label: VIEW_NAMES[view], ...(id ? { href: view === "overview" ? "#/overview" : view === "activity" && across ? `#/${view}` : link(`/${view}`) } : {}) },
    ...(view === "settings" ? [{ label: SECTION_NAMES[settingsTab(id)] }] : view === "activity" ? (isKind(id) ? [{ label: KIND_NAMES[id] }] : []) : id ? [{ label: run ? `${issueRef(run.issue)} ${run.title}` : view === "planning" && id === "not-queued" ? "Not queued yet" : id }] : []),
  ];
  if (view === "settings" && crumbs[0]) crumbs[0].href = link("/settings");
  // A project's own page names its project before the page.
  if (!across && !missing && !adding && many) crumbs.unshift({ label: state.project.slice(state.project.indexOf("/") + 1), href: boardHref("now", state.project) });
  // Setup carries the open project's dispatch: the auto-merge label when on, the places at work, and the off / live switch.
  const dispatch = view === "settings" && state.started && !missing ? <HeaderDispatch live={live} working={state.runs.length - (state.waiting ?? 0)} cap={state.settings.maxAgents} autoMerge={state.settings.autoMerge} confirm={confirmLive} wouldStart={wouldStart} prompts={state.settings.permissions} onLive={() => setMode("live")} onOff={() => setMode("dry")} onAsk={() => (state.settings.permissions ? setConfirmLive(!confirmLive) : (location.hash = link("/settings")))} onNotYet={() => setConfirmLive(false)} /> : null;
  // Setup's corner: the project's Settings and Team, and the machine, a click apart.
  const setupLinks = view === "settings" || view === "team" || view === "machine" ? (
    <nav className="setup-links" aria-label="setup">
      {(["settings", "team"] as View[]).map((v) => (
        <a key={v} href={link(`/${v}`, state.project)} aria-current={view === v ? "page" : undefined}>
          {VIEW_NAMES[v]}
        </a>
      ))}
      <a href="#/machine" aria-current={view === "machine" ? "page" : undefined}>
        Machine
      </a>
    </nav>
  ) : null;
  const props: BoardViewProps = { project: route.filter ?? null, projects, overview, state, id, search: { query, onQuery: setQuery, project: route.filter ?? null }, tick, roleIndex, onError };

  return (
    <div className="shell" data-folded={folded || undefined}>
      {nav}
      <main className="shell-main">
        <PageBoundary page={`${route.project ?? ""}/${view}/${id ?? ""}/${route.filter ?? ""}`} outdated={outdated}>
          {missing ? (
            <>
              <PageHeader title="No project" />
              <NoProject project={missing} projects={projects} many={many} />
            </>
          ) : board ? (
            <div className="board-view normal-case">
              {lost && (
                <p className="board-notice" role="status">
                  {lost}
                </p>
              )}
              {view === "now" && <NowView {...props} />}
              {view === "inbox" && <InboxView {...props} only="needs" />}
              {view === "tasks" && <InboxView {...props} only="tasks" />}
              {view === "plan" && <PlanView {...props} />}
              {view === "next" && <NextView {...props} />}
              {view === "done" && <DoneView {...props} />}
            </div>
          ) : (
            <div className="old-page">
              <PageHeader title={<Crumbs trail={crumbs} />} right={setupLinks || dispatch ? <>{setupLinks}{dispatch}</> : null} />
              <div className="old-page-body">
              {view === "jarvis" && <Jarvis onError={onError} />}
              {view === "overview" && overview && <Overview data={overview} tick={tick} />}
              {view === "status" && overview && <Status data={overview} tick={tick} />}
              {setup && <Setup state={state} step={view === "setup" ? id : null} onError={onError} onStarted={reload} />}
              {!setup && view === "timeline" && <Timeline state={state} openIssue={id} tick={tick} />}
              {!setup && view === "planning" && <Planning state={state} focus={id} onError={onError} />}
              {!setup && view === "development" && <Development state={state} openId={id} tick={tick} roleIndex={roleIndex} onError={onError} />}
              {!setup && view === "activity" && <Activity project={across ? null : state.project} filter={id} tick={tick} roleIndex={roleIndex} />}
              {!setup && view === "history" && <History project={state.project} openId={id} tick={tick} role={route.role ?? null} roleIndex={roleIndex} onError={onError} />}
              {!setup && view === "merge" && <Merge project={state.project} tick={tick} roleIndex={roleIndex} onError={onError} />}
              {!setup && view === "team" && <Team project={state.project} openRole={id} tick={tick} />}
              {adding && <AddRepo canBack={history.length > 1} onAdded={onAdded} />}
              {view === "settings" && <Settings state={state} tab={id} onError={onError} onAgain={reload} />}
              {view === "machine" && <Machine onError={onError} overview={overview} onTeam={(project, team) => setTeam(project, team).catch((e: Error) => onError(`the team was not kept: ${e.message}`))} />}
              </div>
            </div>
          )}
        </PageBoundary>
      </main>
      {toasts}
      {outdated && !later && <ReloadBanner onLater={() => setLater(true)} />}
      <HoverCardHost />
      {helpOverlay}
    </div>
  );
}

/** An address naming a project this board does not serve: say so, and where to go instead. */
function NoProject({ project, projects, many }: { project: string; projects: string[]; many: boolean }) {
  return (
    <div className="measure px-6 py-10">
      <h1 className="text-15 font-medium">
        no project <span className="verbatim">{project}</span> on this board
      </h1>
      <p className="mt-2 text-muted">The address names a repository that is not on the list. Nothing of another project is shown in its place.</p>
      <ul className="mt-6 flex flex-col gap-2">
        <li>
          <a href="#/">Now</a>
        </li>
        {projects.map((p) => (
          <li key={p}>
            <a href={link("/timeline", p)}>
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

/** Each view's name in the breadcrumb: a place, in sentence case, as in the rail. */
const VIEW_NAMES: Record<View, string> = { now: "Now", jarvis: "Jarvis", overview: "Home", status: "Status", timeline: "Timeline", plan: "Backlog", next: "Next", inbox: "Inbox", tasks: "Human Inbox", planning: "Planning", development: "Development", merge: "Merge", done: "Done", history: "History", activity: "Activity", team: "Team", settings: "Settings", setup: "Setup", add: "Repository", machine: "Machine" };
/** Adding a repository comes before its setup. */
const ADD_CRUMBS = [{ label: "Setup" }, { label: "Repository" }];

/** Where you are: the view, then what is open in it. The last one is not a link. */
function Crumbs({ trail, hue }: { trail: Array<{ label: string; href?: string }>; hue?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-3 normal-case" aria-label="breadcrumb" role="navigation">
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
    </span>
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
