// Next (SPEC "Next"): what's coming. Three lists, filtered to every project or one, and a link to the Backlog page:
// Queued (waiting for an agent, to build or to be written up), Up next (the ranked next list, numbered) and Waiting
// (parked, or held by a label). Each row's ⋮ moves it: build now, write up first, up next, back to the backlog,
// park, drop. Data: each project's issues audit, pipeline and parked issues, read again on the board's tick; what an
// agent has in hand is Now's, and the open issues nobody decided on are the Backlog page's.

import { type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { get, type IssueAudit, type ParkView, type PipelineView, post, scoped } from "./api.ts";
import { projectHue, shortProject, splitArea } from "./cards.tsx";
import { IssueRef } from "./IssueHover.tsx";
import { groupRows, type NextRow, nextLists, unusualFlags, waitWords } from "./next.ts";
import { capNote } from "./now.ts";
import { boardHref } from "./route.ts";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";
import { TalkOnPlan } from "./WhatsNext.tsx";
import "./next.css";

/** How many rows a project shows on a list with every project picked, before `N more`. */
const PER_PROJECT = 5;

type Move = "build" | "plan" | "next" | "off" | "drop";
const MARK: Record<Move, string> = { build: "ready", plan: "plan", next: "next", off: "off", drop: "drop" };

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
          {row.to !== "build" && (
            <button type="button" role="menuitem" onClick={() => onMove("build")}>
              Build now
            </button>
          )}
          {row.to !== "plan" && (
            <button type="button" role="menuitem" onClick={() => onMove("plan")}>
              Write up first
            </button>
          )}
          {!lined && (
            <button type="button" role="menuitem" onClick={() => onMove("next")}>
              Up next
            </button>
          )}
          {(lined || row.to) && (
            <button type="button" role="menuitem" onClick={() => onMove("off")}>
              Back to the backlog
            </button>
          )}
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
        {row.to && <span className="flag">{row.to === "plan" ? "to write up" : "to build"}</span>}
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

export function NextView({ project, projects, overview, search, tick, onError }: BoardViewProps) {
  const shown = useMemo(() => (project ? [project] : projects), [project, projects]);
  const { audits, parks, pipelines, failed, setAudit, setPark } = useNextData(shown, tick);
  const [menu, setMenu] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<{ from: string; over: string | null } | null>(null);

  const lists = nextLists(shown, audits, parks, search.query, pipelines);
  // A row's place on its project's next list, kept while the search hides the rows above it.
  const ranks = new Map<string, number>();
  for (const r of nextLists(shown, audits, parks, "", pipelines).upNext) ranks.set(keyOf(r), [...ranks.keys()].filter((k) => k.startsWith(`${r.project}|`)).length + 1);
  const all = !project;
  const cap = capNote(project ? overview?.projects.find((r) => r.project === project)?.maxAgents : overview?.maxAgents);
  const loading = shown.some((p) => !audits[p] && !failed[p]);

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

  return (
    <div className="next-main">
      <PageHeader title="Next" search={search} right={<TalkOnPlan project={project} />} />
      <div className="board-body">
        <div className="next-lists">
          {errors.map((p) => (
            <p key={p} className="next-error" role="status">
              Could not read {shortProject(p)}'s issues: {failed[p]}
            </p>
          ))}
          <section aria-label="Queued">
            <SectionHead title="Queued" count={lists.queued.length} hint={cap ? `an agent starts each as a place frees up · ${cap}` : "an agent starts each as a place frees up"} />
            {lists.queued.length ? (
              grouped(lists.queued, false)
            ) : (
              <div className="next-empty">
                {loading ? (
                  "Reading the issues…"
                ) : search.query ? (
                  "No queued issue matches."
                ) : (
                  <>
                    <b>Nothing queued.</b> Agents have nothing to start. Sort the <a href={boardHref("plan", project)}>backlog</a> to queue some.
                  </>
                )}
              </div>
            )}
          </section>
          <section aria-label="Up next">
            <SectionHead title="Up next" count={lists.upNext.length} hint={lists.upNext.length > 1 && !search.query ? "queued on their own, top first, when the queue runs low · drag to order" : "queued on their own, top first, when the queue runs low"} />
            {lists.upNext.length ? grouped(lists.upNext, true) : <div className="next-empty">{search.query ? "No lined-up issue matches." : "Nothing lined up behind the queue."}</div>}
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
  );
}
