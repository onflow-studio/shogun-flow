// Next (SPEC "Next"): what's coming. Three lists beside the product manager, filtered to every project or one:
// Up next (the ranked next list, numbered), Backlog (open issues nobody queued) and Waiting (parked, or held by a
// label). Each row's ⋮ moves it: build now, plan first, up next, park, drop. Data: each project's issues audit and
// its parked issues, read again on the board's tick; the issues already in motion are Now's and left out.

import { type CSSProperties, type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { get, type IssueAudit, type ParkView, type PipelineView, post, scoped } from "./api.ts";
import { projectHue, shortProject, splitArea } from "./cards.tsx";
import { IssueRef } from "./IssueHover.tsx";
import { groupRows, type NextRow, nextLists, onNow, pmCounts, pmProject, projectLists, unusualFlags, waitWords } from "./next.ts";
import { PmPanel } from "./PmPanel.tsx";
import { boardHref } from "./route.ts";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";
import { clampWidth } from "./panels.ts";
import { PanelEdge, usePanelWidth } from "./ui.tsx";
import "./next.css";

/** The product manager panel's width: at least this, at most half the window (the bound follows the window), and this to begin with. */
const PM_MIN = 320;
const PM_DEFAULT = 400;
/** Half the window, never below the default, so the max never crosses the min. */
const pmMax = (winW: number) => Math.max(PM_DEFAULT, Math.floor(winW / 2));

/** How many rows a project shows on a list with every project picked, before `N more`. */
const PER_PROJECT = 5;
/** Where the panel's hidden state is kept in this browser. */
const PM_HIDDEN = "shogun.next.pm.hidden";

type Move = "build" | "plan" | "next" | "off" | "drop";
const MARK: Record<Move, string> = { build: "ready", plan: "plan", next: "next", off: "off", drop: "drop" };

function readHidden(): boolean {
  try {
    return localStorage.getItem(PM_HIDDEN) === "1";
  } catch {
    return false;
  }
}

/** One project's audit and parks, read on each tick; one read of each per tick. */
function useNextData(projects: string[], tick: number) {
  const [audits, setAudits] = useState<Record<string, IssueAudit | undefined>>({});
  const [parks, setParks] = useState<Record<string, ParkView[] | undefined>>({});
  const [failed, setFailed] = useState<Record<string, string | undefined>>({});
  const [pipelines, setPipelines] = useState<Record<string, PipelineView | undefined>>({});
  const key = projects.join("\n");
  useEffect(() => {
    const c = new AbortController();
    for (const p of projects) {
      get<IssueAudit>(scoped("/issues/audit", p), c.signal)
        .then((a) => (setAudits((m) => ({ ...m, [p]: a })), setFailed((m) => ({ ...m, [p]: undefined }))))
        .catch((e: Error) => !c.signal.aborted && setFailed((m) => ({ ...m, [p]: e.message })));
      get<{ parks: ParkView[] }>(scoped("/parks", p), c.signal)
        .then((r) => setParks((m) => ({ ...m, [p]: r.parks })))
        .catch(() => {});
      get<PipelineView>(scoped("/pipeline", p), c.signal)
        .then((v) => setPipelines((m) => ({ ...m, [p]: v })))
        .catch(() => {});
    }
    return () => c.abort();
  }, [key, tick]);
  return { audits, parks, pipelines, failed, setAudit: (p: string, a: IssueAudit) => setAudits((m) => ({ ...m, [p]: a })), setPark: (p: string, list: ParkView[]) => setParks((m) => ({ ...m, [p]: list })) };
}

const keyOf = (r: NextRow) => `${r.project}|${r.issue.id}`;

/** The ⋮ menu on a row: the moves, then Park… (a field for the wait words) and Drop (asked once). */
function RowMenu({ row, lined, onMove, onPark, onClose }: { row: NextRow; lined: boolean; onMove(m: Move): void; onPark(words: string): void; onClose(): void }) {
  const [step, setStep] = useState<"menu" | "park" | "drop">("menu");
  const [words, setWords] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    box.current?.querySelector<HTMLElement>("button, input")?.focus();
    return () => (document.removeEventListener("mousedown", away), document.removeEventListener("keydown", esc));
  }, [step]);
  const park = () => words.trim() && onPark(waitWords(words));
  const key = (e: KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && (e.preventDefault(), park());
  return (
    <div ref={box} className="next-menu" role="menu" aria-label={`move ${row.issue.title}`}>
      {step === "menu" && (
        <>
          <button type="button" role="menuitem" onClick={() => onMove("build")}>
            Build now
          </button>
          <button type="button" role="menuitem" onClick={() => onMove("plan")}>
            Plan first
          </button>
          <button type="button" role="menuitem" onClick={() => onMove(lined ? "off" : "next")}>
            {lined ? "Take off Up next" : "Up next"}
          </button>
          <button type="button" role="menuitem" onClick={() => setStep("park")}>
            Park…
          </button>
          <div className="sep" />
          <button type="button" role="menuitem" className="drop" onClick={() => setStep("drop")}>
            Drop
          </button>
        </>
      )}
      {step === "park" && (
        <div className="next-park">
          <label htmlFor={`park-${keyOf(row)}`}>Park until, or for</label>
          <input id={`park-${keyOf(row)}`} value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={key} placeholder="3 days · 2026-11-02 · pkg@1.2.3" />
          <div className="acts">
            <button type="button" className="go" disabled={!words.trim()} onClick={park}>
              Park
            </button>
            <button type="button" onClick={() => setStep("menu")}>
              Back
            </button>
          </div>
        </div>
      )}
      {step === "drop" && (
        <div className="next-park">
          <span>Close it in the tracker as not planned?</span>
          <div className="acts">
            <button type="button" className="go danger" onClick={() => onMove("drop")}>
              Drop it
            </button>
            <button type="button" onClick={() => setStep("menu")}>
              Back
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface RowProps {
  row: NextRow;
  rank?: number;
  lined?: boolean;
  open: boolean;
  busy: boolean;
  onMenu(open: boolean): void;
  onMove(m: Move): void;
  onPark(words: string): void;
  drag?: { onDragStart(e: DragEvent): void; onDragOver(e: DragEvent): void; onDrop(e: DragEvent): void; onDragEnd(): void; over: boolean };
}

/** One issue: its rank or nothing, the ref, the area and the title, the unusual flags, ⋮. */
function Row({ row, rank, lined = false, open, busy, onMenu, onMove, onPark, drag }: RowProps) {
  const { area, title } = splitArea(row.issue.title);
  const flags = unusualFlags(row.issue.flags);
  return (
    <div className="next-row" data-k={keyOf(row)} data-busy={busy || undefined} data-over={drag?.over || undefined} draggable={drag ? true : undefined} onDragStart={drag?.onDragStart} onDragOver={drag?.onDragOver} onDrop={drag?.onDrop} onDragEnd={drag?.onDragEnd}>
      <span className={rank != null ? "rank" : "grip"}>{rank ?? ""}</span>
      <IssueRef project={row.project} issue={row.issue.id} className="ref" />
      <span className="t" title={row.issue.title}>
        {area && <span className="area">{area}</span>}
        {title}
      </span>
      <span className="flags">
        {row.why && <span className="flag wait">{row.why}</span>}
        {row.issue.waits && !row.why && (
          <span className="flag" title={row.issue.waits}>
            waits
          </span>
        )}
        {flags.map((f) => (
          <span key={f} className="flag">
            {f}
          </span>
        ))}
      </span>
      <button type="button" className="kebab" aria-label={`move ${row.issue.title}`} aria-haspopup="menu" aria-expanded={open} onClick={() => onMenu(!open)} disabled={busy}>
        ⋮
      </button>
      {open && <RowMenu row={row} lined={lined} onMove={onMove} onPark={onPark} onClose={() => onMenu(false)} />}
    </div>
  );
}

function SectionHead({ title, count, hint }: { title: string; count?: number; hint: string }) {
  return (
    <div className="next-sec-h">
      <h2>{title}</h2>
      {count ? <span className="c">{count}</span> : null}
      <span className="hint">{hint}</span>
    </div>
  );
}

function ProjectHead({ project, n }: { project: string; n: number }) {
  return (
    <div className="next-proj-h">
      <span className="sq" style={{ background: projectHue(project) }} aria-hidden="true" />
      {shortProject(project)} · {n}
    </div>
  );
}

export function NextView({ project, projects, search, tick, onError }: BoardViewProps) {
  const shown = useMemo(() => (project ? [project] : projects), [project, projects]);
  const { audits, parks, pipelines, failed, setAudit, setPark } = useNextData(shown, tick);
  const [menu, setMenu] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState(readHidden);
  const [full, setFull] = useState(false);
  const [drag, setDrag] = useState<{ from: string; over: string | null } | null>(null);
  const [pmPicked, setPmPicked] = useState<string | null>(null);

  // Full screen is a phone's: back to a wide window, the panel goes back beside the lists.
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 1100px)");
    const wide = () => !narrow.matches && setFull(false);
    narrow.addEventListener("change", wide);
    return () => narrow.removeEventListener("change", wide);
  }, []);

  const lists = nextLists(shown, audits, parks, search.query, pipelines);
  // A row's place on its project's next list, kept while the search hides the rows above it.
  const ranks = new Map<string, number>();
  for (const r of nextLists(shown, audits, parks, "", pipelines).upNext) ranks.set(keyOf(r), [...ranks.keys()].filter((k) => k.startsWith(`${r.project}|`)).length + 1);
  const all = !project;
  const loading = shown.some((p) => !audits[p] && !failed[p]);

  // The product manager's project: the one picked, else the owner's choice in the panel, else the one with the most open issues.
  const pm = project ?? (pmPicked && projects.includes(pmPicked) ? pmPicked : pmProject(null, projects, audits, parks));
  const pmLists = pm && audits[pm] ? projectLists(pm, audits[pm]!, parks[pm], onNow(pipelines[pm])) : { upNext: [], backlog: [], waiting: [] };
  const counts = pmCounts(pmLists);

  // The product manager panel resizes from its left edge, kept per browser, bounded by half the window — which follows the window as it changes.
  const [winW, setWinW] = useState(() => (typeof window === "undefined" ? 1280 : window.innerWidth));
  useEffect(() => {
    const on = () => setWinW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const pmBounds = { min: PM_MIN, max: pmMax(winW) };
  const pmWidth = usePanelWidth("pm-next", pmBounds);
  const pmW = clampWidth(pmWidth.width ?? PM_DEFAULT, pmBounds);

  const setHide = (h: boolean) => {
    setHidden(h);
    try {
      localStorage.setItem(PM_HIDDEN, h ? "1" : "0");
    } catch {}
  };

  const work = (r: NextRow, job: () => Promise<void>) => {
    const k = keyOf(r);
    setMenu(null);
    setBusy((s) => new Set(s).add(k));
    job()
      .catch((e: Error) => onError(`${r.issue.title}: ${e.message}`))
      .finally(() =>
        setBusy((s) => {
          const n = new Set(s);
          n.delete(k);
          return n;
        }),
      );
  };
  const move = (r: NextRow, m: Move) => work(r, async () => setAudit(r.project, await post<IssueAudit>(scoped("/issues/mark", r.project), { [MARK[m]]: [r.issue.id] })));
  const park = (r: NextRow, words: string) =>
    work(r, async () => {
      setPark(r.project, (await post<{ parks: ParkView[] }>(scoped(`/park/${encodeURIComponent(r.issue.id)}`, r.project), { wait: words })).parks);
      setAudit(r.project, await get<IssueAudit>(scoped("/issues/audit", r.project)));
    });

  // Up next is ranked by dragging a row within its project's group: the new order goes to the next list's rank.
  const rank = (project: string, from: string, to: string) => {
    const ids = lists.upNext.filter((r) => r.project === project).map((r) => r.issue.id);
    const a = ids.indexOf(from);
    const b = ids.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    ids.splice(b, 0, ...ids.splice(a, 1));
    const r = lists.upNext.find((x) => x.project === project && x.issue.id === from)!;
    work(r, async () => setAudit(project, await post<IssueAudit>(scoped("/next/rank", project), { order: ids })));
  };
  const dragFor = (r: NextRow) =>
    search.query
      ? undefined
      : {
          over: drag?.over === keyOf(r) && drag.from !== keyOf(r),
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", keyOf(r));
            setDrag({ from: keyOf(r), over: null });
          },
          onDragOver: (e: DragEvent) => {
            if (!drag || !drag.from.startsWith(`${r.project}|`)) return;
            e.preventDefault();
            if (drag.over !== keyOf(r)) setDrag({ ...drag, over: keyOf(r) });
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            if (drag) rank(r.project, drag.from.slice(r.project.length + 1), r.issue.id);
            setDrag(null);
          },
          onDragEnd: () => setDrag(null),
        };

  const row = (r: NextRow, n?: number, lined = false) => (
    <Row key={keyOf(r)} row={r} rank={n} lined={lined} open={menu === keyOf(r)} busy={busy.has(keyOf(r))} onMenu={(o) => setMenu(o ? keyOf(r) : null)} onMove={(m) => move(r, m)} onPark={(w) => park(r, w)} drag={lined ? dragFor(r) : undefined} />
  );
  const grouped = (rows: NextRow[], ranked: boolean) =>
    all
      ? groupRows(rows, shown, PER_PROJECT).map((g) => (
          <div key={g.project} className="next-group">
            <ProjectHead project={g.project} n={g.total} />
            {g.rows.map((r) => row(r, ranked ? ranks.get(keyOf(r)) : undefined, ranked))}
            {g.more > 0 && (
              <a className="next-more" href={boardHref("next", g.project)}>
                {g.more} more
              </a>
            )}
          </div>
        ))
      : rows.map((r) => row(r, ranked ? ranks.get(keyOf(r)) : undefined, ranked));

  const errors = shown.filter((p) => failed[p]);
  const pmButton = (
    <button type="button" className="next-pm-open" onClick={() => (window.matchMedia("(max-width: 1100px)").matches ? setFull(true) : setHide(false))}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      </svg>
      Product manager
    </button>
  );

  return (
    <div className="next-split" data-pm-hidden={hidden || undefined} style={{ "--pm-w": `${pmW}px` } as CSSProperties}>
      <div className="next-main">
        <PageHeader title="Next" search={search} right={<span className={hidden ? "" : "next-pm-phone"}>{pmButton}</span>} />
        <div className="board-body">
          <div className="next-lists">
            {errors.map((p) => (
              <p key={p} className="next-error" role="status">
                Could not read {shortProject(p)}'s issues: {failed[p]}
              </p>
            ))}
            <section aria-label="Up next">
              <SectionHead title="Up next" count={lists.upNext.length} hint={lists.upNext.length > 1 && !search.query ? "pulled into Ready as places free up · drag to order" : "pulled into Ready as places free up"} />
              {lists.upNext.length ? (
                grouped(lists.upNext, true)
              ) : (
                <div className="next-empty">
                  <b>Nothing lined up.</b> Agents take what is here, top first, whenever a place frees up. Use ⋮ on a backlog issue, or ask the product manager what should come next.
                </div>
              )}
            </section>
            <section aria-label="Backlog">
              <SectionHead title="Backlog" count={lists.backlog.length} hint="open, nobody committed" />
              {lists.backlog.length ? grouped(lists.backlog, false) : <div className="next-empty">{loading ? "Reading the issues…" : search.query ? "No backlog issue matches." : "No open issues."}</div>}
            </section>
            {lists.waiting.length > 0 && (
              <section aria-label="Waiting">
                <SectionHead title="Waiting" count={lists.waiting.length} hint="parked, or held by a label" />
                {grouped(lists.waiting, false)}
              </section>
            )}
          </div>
        </div>
      </div>
      {pm && (
        <PmPanel
          project={pm}
          projects={all ? projects : null}
          onProject={setPmPicked}
          counts={counts}
          tick={tick}
          onError={onError}
          full={full}
          onHide={() => (full ? setFull(false) : setHide(true))}
          edge={<PanelEdge side="left" label="resize the product manager" width={pmWidth.width} fallback={PM_DEFAULT} bounds={pmBounds} onWidth={pmWidth.set} onReset={pmWidth.reset} />}
        />
      )}
    </div>
  );
}
