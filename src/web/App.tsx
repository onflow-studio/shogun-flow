import { useCallback, useEffect, useState } from "react";
import { get, post, type Role, scoped, useBoard } from "./api.ts";
import { Home } from "./Home.tsx";
import { Inbox } from "./Inbox.tsx";
import { Roles } from "./Roles.tsx";
import { Runs } from "./Runs.tsx";
import { Settings } from "./Settings.tsx";
import { Button, Empty, Ninja, typing } from "./ui.tsx";

type View = "home" | "inbox" | "runs" | "roles" | "settings";
const ICONS: Record<View, string> = {
  home: "M3 16V9l3 3 4-6 3 4 4-5v11z",
  inbox: "M3 12.5h4l1.5 2.5h3l1.5-2.5h4M3 12.5 5.5 5h9L17 12.5V16H3z",
  runs: "M3 4h14v12H3zM6 8l2.5 2L6 12M10.5 12.5h3.5",
  roles: "M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z",
  settings: "M3 6h8M14 6h3M3 14h3M9 14h8M11 4v4M6 12v4",
};
const Icon = ({ view }: { view: View }) => (
  <svg viewBox="0 0 20 20" aria-hidden="true">
    <path d={ICONS[view]} />
  </svg>
);
const VIEWS: Array<{ view: View; label: string; key: string }> = [
  { view: "home", label: "Home", key: "h" },
  { view: "inbox", label: "Inbox", key: "i" },
  { view: "runs", label: "Runs", key: "r" },
  { view: "roles", label: "Roles", key: "o" },
];

function useRoute(): { view: View; id: string | null } {
  const read = () => {
    const [, view, id] = location.hash.split("/");
    return { view: (["home", "inbox", "runs", "roles", "settings"].includes(view ?? "") ? view : "home") as View, id: id ?? null };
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
  const { state, offline, empty, tick } = useBoard();
  const { view, id } = useRoute();
  const [roles, setRoles] = useState<{ roles: Role[]; dir: string }>({ roles: [], dir: "" });
  const [error, setError] = useState<string | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const onError = useCallback((e: string) => setError(e), []);
  const roleIndex = useCallback((role: string) => Math.max(0, roles.roles.findIndex((r) => r.name === role)), [roles]);

  const project = state?.project;
  useEffect(() => {
    if (!project) return;
    get<{ roles: Role[]; dir: string }>(scoped("/roles"))
      .then(setRoles)
      .catch(() => {});
  }, [view, project]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.key !== "g") return;
      const next = (n: KeyboardEvent) => {
        const hit = [...VIEWS, { view: "settings" as View, key: "s" }].find((v) => v.key === n.key);
        if (hit && !typing(n)) {
          location.hash = `#/${hit.view}`;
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

  useEffect(() => {
    const n = state?.cards.length ?? 0;
    document.title = n ? `(${n}) shogun-flow` : "shogun-flow";
  }, [state?.cards.length]);

  if (!state)
    return (
      <div className="grid h-full place-items-center">
        {offline ? <Empty title="the daemon is not answering" hint="start it again: shogun-flow start" /> : empty ? <Empty title="no repository is served yet" hint="run shogun-flow inside one" /> : <span className="text-dim">loading</span>}
      </div>
    );

  const live = state.mode === "live";
  const needs = state.cards.length;
  const setMode = (mode: "dry" | "live") => {
    setConfirmLive(false);
    post(scoped("/mode"), { mode }).catch((e: Error) => onError(e.message));
  };
  const wouldStart = state.plan?.start.length ?? 0;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 flex-none items-center gap-3 border-b border-header-border bg-header px-3">
        <a href="#/home" className="flex items-center gap-2 font-medium no-underline">
          <Ninja />
          shogun-flow
        </a>
        <span className="text-dim">/</span>
        <span className="verbatim truncate text-muted">{state.project}</span>
        <span className="flex-1" />
        {confirmLive ? (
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
        ) : live ? (
          <Button onClick={() => setMode("dry")} title="stop starting new runs; live ones go on">
            pause starts
          </Button>
        ) : (
          <Button variant="primary" onClick={() => (state.settings.permissions ? setConfirmLive(true) : (location.hash = "#/settings"))}>
            go live
          </Button>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="rail flex w-[200px] flex-none flex-col max-[1100px]:w-12">
          {VIEWS.map((v) => (
            <a key={v.view} href={`#/${v.view}`} className="rail-row no-underline" aria-current={view === v.view ? "page" : undefined} title={v.label}>
              <Icon view={v.view} />
              <span className="flex-1 max-[1100px]:hidden">{v.label}</span>
              {v.view === "inbox" && needs > 0 && <span className="text-12 font-medium text-signal max-[1100px]:hidden">{needs}</span>}
              {v.view === "runs" && state.runs.length > 0 && <span className="text-12 text-muted max-[1100px]:hidden">{state.runs.length}</span>}
            </a>
          ))}
          <span className="flex-1" />
          <a href="#/settings" className="rail-row text-muted no-underline" aria-current={view === "settings" ? "page" : undefined} title="Settings">
            <Icon view="settings" />
            <span className="flex-1 max-[1100px]:hidden">Settings</span>
          </a>
        </nav>

        <main className="min-w-0 flex-1 overflow-auto">
          {view === "home" && <Home state={state} />}
          {view === "inbox" && <Inbox state={state} roleIndex={roleIndex} onError={onError} />}
          {view === "runs" && <Runs state={state} openId={id} tick={tick} roleIndex={roleIndex} onError={onError} />}
          {view === "roles" && <Roles roles={roles.roles} dir={roles.dir} />}
          {view === "settings" && <Settings state={state} onError={onError} />}
        </main>
      </div>

      <footer className="flex h-8 flex-none items-center gap-3 border-t border-border bg-status px-3 text-12">
        {offline ? <span className="text-danger">daemon not answering. start it again: shogun-flow</span> : <span className={live ? "text-accent" : "text-warning"}>{live ? "live" : "dry run"}</span>}
        <span className="text-muted">
          {state.runs.length} of {state.settings.maxAgents} working
        </span>
        {needs > 0 && (
          <a href="#/inbox" className="text-signal no-underline">
            {needs} {needs === 1 ? "needs" : "need"} you
          </a>
        )}
        {error && <span className="verbatim truncate text-danger">{error}</span>}
        <span className="flex-1" />
        <span className="text-dim max-md:hidden">{view === "inbox" && needs ? "j k move · a b c answer · enter open run · " : ""}g h home · g i inbox · g r runs · g o roles · g s settings</span>
      </footer>
    </div>
  );
}
