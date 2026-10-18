import { type KeyboardEvent as KeyEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ProjectRow, projectIndex } from "./api.ts";
import { hasTeams, teamAt, teamName, teamsOf } from "../teams.ts";
import { DRAG_PX, dropIndex, filterProjects, LONG_PRESS_MS, moveBy, movedText, moveTeam, moveTo, railNames, railOrder, selectorLine, stepInRail, stepProject, switchTarget, teamFirst } from "./rail.ts";
import type { View } from "./route.ts";
import { HUES, Orb, typing } from "./ui.tsx";

const square = (project: string) => <span aria-hidden="true" className="inline-block size-2 flex-none" style={{ background: HUES[projectIndex(project) % HUES.length] }} />;

/**
 * The rail's project selector: the project whose pages sit below it (its square, short name and a line on
 * how it is), opening a list of every project in the owner's order with type-to-filter. Picking one keeps
 * the page. `[` and `]` go to the previous and next project, `g j` opens it. In the list a project moves
 * by drag (a long press for a finger) or Alt+arrows; the daemon keeps the order. Given `pages`, it is the rail's list
 * instead: every project at once, grouped by team, the current one with its pages under it, and `g j` focuses it.
 */
export function ProjectSelector({ projects: saved, rows, current, view, id, picking = 0, onReorder, onTeam, pages }: { projects: string[]; rows: ProjectRow[]; current: string; view: View; id: string | null; /** Moves each time `g j` asks it to open. */ picking?: number; onReorder(order: string[]): void; /** A project dropped inside another team joins it. */ onTeam?(project: string, team: string | null): void; /** The current project's pages: the list is laid out in the rail, every project shown. */ pages?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const names = railNames(saved);
  const rowOf = (p: string) => rows.find((r) => r.project === p) ?? null;
  const target = (p: string) => switchTarget(p, view, id, rowOf(p)?.started ?? true);
  const row = rowOf(current);
  const line = selectorLine(row);
  const teamOf = (p: string) => rowOf(p)?.team ?? null;
  // In the rail the current project's team comes first; a move there saves the order as shown.
  const projects = pages !== undefined ? teamFirst(saved, current, teamOf) : saved;
  // Another project open: the rail shows its team from the top.
  useLayoutEffect(() => {
    if (pages !== undefined) box.current?.scrollTo({ top: 0 });
  }, [current]);

  // ---- opening and closing ----
  const close = (focusButton = false) => {
    setOpen(false);
    setQuery("");
    if (focusButton) box.current?.querySelector<HTMLButtonElement>(".selector")?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || drag) return;
      e.preventDefault();
      close(true);
    };
    const gone = () => close();
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    window.addEventListener("hashchange", gone);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
      window.removeEventListener("hashchange", gone);
    };
  });
  useLayoutEffect(() => {
    if (open) filter.current?.focus();
  }, [open]);
  const asked = useRef(picking);
  useEffect(() => {
    if (picking === asked.current) return;
    asked.current = picking;
    if (pages !== undefined) list.current?.querySelector<HTMLElement>('a[aria-current="true"]')?.focus();
    else setOpen(true);
  }, [picking]);

  // `[` and `]` step through the projects.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || (e.key !== "[" && e.key !== "]")) return;
      const next = stepProject(saved, current, e.key === "[" ? -1 : 1);
      if (!next || next === current) return;
      e.preventDefault();
      location.hash = target(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- moving a project in the list ----
  const [drag, setDrag] = useState<{ project: string; order: string[] } | null>(null);
  const press = useRef<{ project: string; el: HTMLElement; id: number; mouse: boolean; y: number; timer: number; on: boolean; order: string[] } | null>(null);
  /** A drag just ended on an option: the click that follows does not pick it. */
  const dragged = useRef(false);
  const [said, setSaid] = useState("");
  const refocus = useRef<string | null>(null);
  const filtering = query.trim() !== "";
  // In the rail the list is grouped by team, so a drag works on the order as the teams show it.
  const base = pages !== undefined ? railOrder(projects, teamOf) : projects;
  const shown = filtering ? filterProjects(projects, query) : (drag?.order ?? base);

  const lift = () => {
    const p = press.current;
    if (!p || p.on) return;
    clearTimeout(p.timer);
    p.on = true;
    try {
      p.el.setPointerCapture(p.id);
    } catch {}
    p.order = base;
    setDrag({ project: p.project, order: base });
  };
  const drop = (keep: boolean) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (!p.on) return;
    dragged.current = true;
    setDrag(null);
    const team = teamAt(p.order, p.project, teamOf);
    if (keep && (p.order.join("\n") !== base.join("\n") || team !== teamOf(p.project))) {
      onReorder(p.order);
      setSaid(movedText(names.get(p.project) ?? p.project, p.order, p.project));
      // Dropped inside another team, it joins it.
      if (team !== teamOf(p.project)) onTeam?.(p.project, team);
    }
  };
  // While a project is lifted, a finger moves it rather than scrolling the list, and Escape puts it back.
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
  const options = () => [...(list.current?.querySelectorAll<HTMLAnchorElement>("a[data-project]") ?? [])];
  const handlers = (project: string) => ({
    onPointerDown: (e: PointerEvent<HTMLAnchorElement>) => {
      dragged.current = false;
      if (filtering || e.button !== 0 || press.current) return;
      const mouse = e.pointerType === "mouse";
      press.current = { project, el: e.currentTarget, id: e.pointerId, mouse, y: e.clientY, on: false, order: base, timer: window.setTimeout(lift, LONG_PRESS_MS) };
      // A mouse keeps the moves however fast it leaves the row; a finger only once the long press lifts it.
      if (mouse) captured(e.currentTarget, e.pointerId);
    },
    onPointerMove: (e: PointerEvent<HTMLAnchorElement>) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      if (!p.on) {
        const far = Math.abs(e.clientY - p.y);
        // A finger that moves before the long press is scrolling the list.
        if (!p.mouse && far > 8) return drop(false);
        if (!p.mouse || far <= DRAG_PX) return;
        // The move that lifts it moves it too.
        lift();
      }
      const others = options().filter((o) => o.dataset.project !== p.project);
      const order = moveTo(p.order, p.project, dropIndex(e.clientY, others.map((o) => o.getBoundingClientRect())));
      if (order.join("\n") === p.order.join("\n")) return;
      p.order = order;
      setDrag({ project: p.project, order });
    },
    onPointerUp: () => drop(true),
    onPointerCancel: () => drop(false),
    onContextMenu: (e: { preventDefault(): void }) => {
      if (press.current) e.preventDefault();
    },
    onClick: (e: { preventDefault(): void }) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.preventDefault();
    },
    onKeyDown: (e: KeyEvent<HTMLAnchorElement>) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (e.altKey) {
          if (filtering) return;
          if (pages !== undefined) {
            // In the rail: within the team, or across its edge into the next one.
            const step = stepInRail(projects, project, e.key === "ArrowUp" ? -1 : 1, teamOf);
            if (!step) return setSaid(`${names.get(project) ?? project} is ${e.key === "ArrowUp" ? "first" : "last"} already`);
            refocus.current = project;
            if (step.order.join("\n") !== base.join("\n")) onReorder(step.order);
            if (step.team !== teamName(teamOf(project))) {
              onTeam?.(project, step.team);
              return setSaid(`moved ${names.get(project) ?? project} to ${step.team ?? "no team"}`);
            }
            return setSaid(movedText(names.get(project) ?? project, step.order, project));
          }
          const order = moveBy(projects, project, e.key === "ArrowUp" ? -1 : 1);
          if (!order) return setSaid(`${names.get(project) ?? project} is ${e.key === "ArrowUp" ? "first" : "last"} already`);
          refocus.current = project;
          onReorder(order);
          setSaid(movedText(names.get(project) ?? project, order, project));
          return;
        }
        const all = options();
        const at = all.indexOf(e.currentTarget);
        if (e.key === "ArrowUp" && at === 0 && pages === undefined) filter.current?.focus();
        else all[Math.max(0, Math.min(all.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      }
    },
  });
  // A project moved by the keyboard keeps the focus.
  useLayoutEffect(() => {
    const p = refocus.current;
    if (!p) return;
    refocus.current = null;
    const el = list.current?.querySelector<HTMLElement>(`a[data-project="${CSS.escape(p)}"]`);
    if (el && document.activeElement !== el) el.focus();
  }, [projects, rows]);

  // ---- moving a team in the rail, all its projects at once ----
  const [teamDrag, setTeamDrag] = useState<{ team: string; order: string[] } | null>(null);
  const teamPress = useRef<{ team: string; el: HTMLElement; id: number; mouse: boolean; y: number; timer: number; on: boolean; order: string[] } | null>(null);
  const named = () => teamsOf(projects, teamOf).flatMap((g) => (g.name ? [g.name] : []));
  const liftTeam = () => {
    const p = teamPress.current;
    if (!p || p.on) return;
    clearTimeout(p.timer);
    p.on = true;
    try {
      p.el.setPointerCapture(p.id);
    } catch {}
    p.order = named();
    setTeamDrag({ team: p.team, order: p.order });
    document.documentElement.setAttribute("data-rail-moving", "");
  };
  const dropTeam = (keep: boolean) => {
    const p = teamPress.current;
    teamPress.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (!p.on) return;
    setTeamDrag(null);
    document.documentElement.removeAttribute("data-rail-moving");
    if (keep && p.order.join("\n") !== named().join("\n")) {
      onReorder(moveTeam(projects, p.team, p.order.indexOf(p.team), teamOf));
      setSaid(`moved the team ${p.team} to ${p.order.indexOf(p.team) + 1} of ${p.order.length}`);
    }
  };
  const teamHandlers = (team: string) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 || teamPress.current || press.current) return;
      const mouse = e.pointerType === "mouse";
      teamPress.current = { team, el: e.currentTarget, id: e.pointerId, mouse, y: e.clientY, on: false, order: named(), timer: window.setTimeout(liftTeam, LONG_PRESS_MS) };
      if (mouse) captured(e.currentTarget, e.pointerId);
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const p = teamPress.current;
      if (!p || p.id !== e.pointerId) return;
      if (!p.on) {
        const far = Math.abs(e.clientY - p.y);
        if (!p.mouse && far > 8) return dropTeam(false);
        if (!p.mouse || far <= DRAG_PX) return;
        liftTeam();
      }
      const others = [...(list.current?.querySelectorAll<HTMLElement>("li[data-team]") ?? [])].filter((g) => g.dataset.team && g.dataset.team !== p.team);
      const order = moveTo(p.order, p.team, dropIndex(e.clientY, others.map((g) => g.getBoundingClientRect())));
      if (order.join("\n") === p.order.join("\n")) return;
      p.order = order;
      setTeamDrag({ team: p.team, order });
    },
    onPointerUp: () => dropTeam(true),
    onPointerCancel: () => dropTeam(false),
    onKeyDown: (e: KeyEvent<HTMLButtonElement>) => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const order = named();
      const to = order.indexOf(team) + (e.key === "ArrowUp" ? -1 : 1);
      if (to < 0 || to >= order.length) return setSaid(`the team ${team} is ${e.key === "ArrowUp" ? "first" : "last"} already`);
      refocusTeam.current = team;
      onReorder(moveTeam(projects, team, to, teamOf));
      setSaid(`moved the team ${team} to ${to + 1} of ${order.length}`);
    },
  });
  const refocusTeam = useRef<string | null>(null);
  useLayoutEffect(() => {
    const t = refocusTeam.current;
    if (!t) return;
    refocusTeam.current = null;
    list.current?.querySelector<HTMLElement>(`button[data-team-head="${CSS.escape(t)}"]`)?.focus();
  }, [projects]);

  if (pages !== undefined) {
    const grouping = (p: string) => (drag && p === drag.project ? teamAt(drag.order, p, teamOf) : teamOf(p));
    let groups = teamsOf(shown, grouping);
    if (teamDrag) groups = [...teamDrag.order.flatMap((n) => groups.filter((g) => g.name === n)), ...groups.filter((g) => g.name === null)];
    const option = (p: string) => (
      <li key={p}>
        <ProjectOption project={p} name={names.get(p) ?? p} row={rowOf(p)} href={target(p)} current={p === current} moving={drag?.project === p} move={handlers(p)} rail />
        {p === current && !drag && pages}
      </li>
    );
    return (
      <div ref={box} className="rail-projects min-h-0 flex-1 overflow-y-auto" aria-label="projects" role="group">
        <ul ref={list}>
          {hasTeams(groups)
            ? groups.map((g) => (
                <li key={g.name ?? ""} data-team={g.name ?? ""} data-moving={teamDrag?.team === g.name || undefined}>
                  {g.name ? (
                    <button type="button" className="rail-team label-caps folded:hidden" data-team-head={g.name} aria-label={`team ${g.name}: drag or Alt+arrows to move it`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" {...teamHandlers(g.name)}>
                      {g.name}
                    </button>
                  ) : (
                    <div className="rail-team label-caps folded:hidden" aria-hidden="true">other projects</div>
                  )}
                  <ul>{g.projects.map(option)}</ul>
                </li>
              ))
            : shown.map(option)}
        </ul>
        <p className="sr-only" aria-live="polite">
          {said}
        </p>
      </div>
    );
  }

  return (
    <div ref={box} className="selector-box">
      <button
        type="button"
        className="selector"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-keyshortcuts="g j"
        aria-label={`project: ${current}${line ? `, ${line}` : ""}. Pick another`}
        title={`${current}${line ? `: ${line}` : ""}. [ and ] for the previous and next, g j to pick`}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="selector-square" aria-hidden="true" style={{ background: HUES[projectIndex(current) % HUES.length] }} />
        <span className="flex min-w-0 flex-1 flex-col folded:hidden">
          <span className="verbatim truncate text-13 font-medium text-text">{names.get(current) ?? current}</span>
          {line && <span className={`truncate text-11 ${!row?.started ? "text-warning" : row.mode === "live" ? "text-accent" : "text-warning"}`}>{line}</span>}
        </span>
        <svg viewBox="0 0 10 10" className="size-2.5 flex-none text-muted folded:hidden" aria-hidden="true">
          <path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <div className="menu selector-menu" role="dialog" aria-label="projects">
          <input
            ref={filter}
            className="selector-filter"
            type="text"
            placeholder="filter projects"
            aria-label="filter projects"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                options()[0]?.focus();
              } else if (e.key === "Enter" && shown[0]) {
                e.preventDefault();
                location.hash = target(shown[0]);
              }
            }}
          />
          <ul ref={list} className="min-h-0 overflow-y-auto">
            {(() => {
              const groups = filtering ? [] : teamsOf(shown, teamOf);
              const grouped = !filtering && hasTeams(groups);
              const option = (p: string) => (
                <li key={p}>
                  <ProjectOption project={p} name={names.get(p) ?? p} row={rowOf(p)} href={target(p)} current={p === current} moving={drag?.project === p} move={handlers(p)} />
                </li>
              );
              if (!grouped) return shown.map(option);
              return groups.map((g) => (
                <li key={g.name ?? ""} className="selector-group" data-team={g.name ?? ""}>
                  <div className="selector-group-head label-caps" aria-hidden="true">{g.name ?? "other projects"}</div>
                  <ul>{g.projects.map(option)}</ul>
                </li>
              ));
            })()}
            {!shown.length && <li className="px-3 py-2 text-12 text-muted">no project matches</li>}
          </ul>
          <a href="#/add" className="border-t border-border text-muted">
            <svg viewBox="0 0 20 20" className="size-4 flex-none" aria-hidden="true">
              <path d="M10 4v12M4 10h12" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <span className="flex-1">add a repository</span>
          </a>
          <p className="px-3 pt-1 pb-1.5 text-11 text-muted max-md:hidden">{hasTeams(teamsOf(projects, teamOf)) ? "drag or Alt+arrows to reorder; drop inside a team to join it" : "drag or Alt+arrows to reorder"}</p>
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </div>
  );
}

/** The pointer's moves kept on `el` until it is let go; a canvas without capture (a test's) does without. */
function captured(el: HTMLElement, id: number) {
  try {
    el.setPointerCapture(id);
  } catch {}
}

/** What moves a project in the list: its option's pointer and keyboard handlers. */
type OptionMove = Partial<{ [K in "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onContextMenu" | "onClick" | "onKeyDown"]: (e: never) => void }>;

/** One project in the selector's list: its square and name, live or off, the agents at work, the current one marked. */
export function ProjectOption({ project, name, row, href, current, moving = false, move = {}, rail = false }: { project: string; name: string; row: ProjectRow | null; href: string; current: boolean; moving?: boolean; move?: OptionMove; /** A row of the rail's list, not the menu's. */ rail?: boolean }) {
  const started = row?.started ?? true;
  const live = row?.mode === "live" && started;
  const state = !row ? null : !started ? "setting up" : live ? "live" : "off";
  const working = row?.runs ?? 0;
  return (
    <a href={href} draggable={false} className={rail ? "rail-project" : "selector-option"} data-project={project} data-moving={moving || undefined} aria-current={current ? "true" : undefined} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title={`${project}${state ? `: ${state}` : ""}${working ? `, ${working} working` : ""}`} {...(move as object)}>
      {square(project)}
      <span className="verbatim min-w-0 flex-1 truncate folded:hidden">{name}</span>
      {working > 0 && (
        <span className="flex flex-none items-center gap-1 text-12 text-muted folded:hidden">
          <span className="rail-orb" aria-hidden="true">
            <Orb state="working" />
          </span>
          {working}
          <span className="sr-only"> working</span>
        </span>
      )}
      {state && <span className={`rail-dot ${rail ? "folded:hidden" : ""} ${live ? "bg-accent" : "bg-warning"}`} role="img" aria-label={state} />}
      {!rail && (
        <svg viewBox="0 0 10 10" className={`size-2.5 flex-none ${current ? "text-accent" : "invisible"}`} aria-hidden="true">
          <path d="M1.5 5.5l2.5 2.5 4.5-6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
    </a>
  );
}
