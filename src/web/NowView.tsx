// Now (SPEC "Now"): what's going on, as a board of issues in five columns, Planning · Ready · Building · Review ·
// To merge, from each project's pipeline and the overview's live runs and open cards. The rules are in `now.ts`;
// a click opens the read-only issue panel (`IssuePanel.tsx`).

import "./now.css";
import { type CSSProperties, Fragment, useEffect, useMemo, useState } from "react";
import { get, type PipelineView } from "./api.ts";
import { IssueCard, RoleChip, splitArea, StateLine } from "./cards.tsx";
import { IssuePanel } from "./IssuePanel.tsx";
import { IssueRef, learnIssues, RefText } from "./IssueHover.tsx";
import { capNote, groups, type NowCard, type NowColumn, nowBoard, pulseOf, SHOW } from "./now.ts";
import { boardHref } from "./route.ts";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";

/** Each project's pipeline, read once per tick for the projects in view and kept between ticks. */
function usePipelines(scope: string[], tick: number, onError: (m: string) => void): { pipelines: Map<string, PipelineView>; loaded: boolean } {
  const [pipelines, setPipelines] = useState<Map<string, PipelineView>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const key = scope.join("\n");
  useEffect(() => {
    const c = new AbortController();
    let warned = false;
    void Promise.all(
      scope.map((p) =>
        get<PipelineView>(`/api/p/${encodeURIComponent(p)}/pipeline`, c.signal)
          .then((view) => [p, view] as const)
          .catch((e: unknown) => {
            if (!c.signal.aborted && !warned && !pipelines.has(p)) {
              warned = true;
              onError(`could not read the pipeline of ${p}: ${e instanceof Error ? e.message : String(e)}`);
            }
            return null;
          }),
      ),
    ).then((rows) => {
      if (c.signal.aborted) return;
      setPipelines((old) => {
        const next = new Map(old);
        for (const r of rows) if (r) next.set(r[0], r[1]);
        return next;
      });
      setLoaded(true);
    });
    return () => c.abort();
    // `pipelines` is read only to know whether one was ever read; a new read is for a new scope or tick.
  }, [key, tick]);
  return { pipelines, loaded };
}

function CardState({ c }: { c: NowCard }) {
  const s = c.state;
  if (s.card)
    return (
      <>
        {s.role && <RoleChip role={s.role} doing="paused" />}
        <StateLine tone="needs" icon="●">
          needs you · {s.verb}
        </StateLine>
      </>
    );
  if (s.live) return <RoleChip role={s.live.role} doing={s.doing ?? undefined} />;
  if (s.after)
    return (
      <StateLine icon="⏸">
        after{" "}
        {s.after.map((id, i) => (
          <Fragment key={id}>
            {i > 0 && ", "}
            <IssueRef project={c.project} issue={id} />
          </Fragment>
        ))}
      </StateLine>
    );
  if (s.hold)
    return (
      <StateLine>
        <RefText text={s.hold} project={c.project} />
      </StateLine>
    );
  return null;
}

function Column({ column, all, open, onFold, selected, onOpen, note }: { column: NowColumn; all: boolean; open: boolean; onFold(): void; selected: string | null; onOpen(c: NowCard): void; note: string | null }) {
  const n = column.cards.length;
  return (
    <section className="now-col" data-col={column.key} data-empty={n === 0 || undefined} aria-label={column.name}>
      <div className="now-col-head">
        <span className="sq" aria-hidden="true" style={{ background: `var(--color-stage-${column.key})` }} />
        <span className="t">{column.name}</span>
        {n > 0 && <span className="c">{n}</span>}
        {note && n > 0 && <span className="note">{note}</span>}
      </div>
      <div className="now-cards">
        {n === 0 && (
          <div className="now-empty" aria-label="nothing here">
            —
          </div>
        )}
        {groups(column, open).map((g) => (
          <Fragment key={`${g.cards[0]!.project}|${g.cards[0]!.issue}`}>
            {g.parent && (
              <div className="now-parent" title={g.parent.title}>
                <span className="ic" aria-hidden="true">
                  ◫
                </span>
                <span className="pt">{splitArea(g.parent.title).title}</span>
                <span className="pn">
                  {g.inColumn} of {g.parent.total}
                </span>
              </div>
            )}
            {g.cards.map((c) => (
              <IssueCard
                key={`${c.project}|${c.issue}`}
                project={c.project}
                issue={c.issue}
                title={c.title}
                showProject={all}
                summary={c.state.summary ? <RefText text={c.state.summary} project={c.project} /> : undefined}
                live={!!c.state.live}
                needs={!!c.state.card}
                selected={selected === `${c.project}|${c.issue}`}
                onOpen={() => onOpen(c)}
              >
                <CardState c={c} />
              </IssueCard>
            ))}
          </Fragment>
        ))}
        {n > SHOW && (
          <button type="button" className="now-fold" onClick={onFold} aria-expanded={open}>
            {open ? "Show fewer" : `${n - SHOW} more`}
          </button>
        )}
      </div>
    </section>
  );
}

function Pulse({ agents, needs, merged, done, className }: { agents: number; needs: number; merged: number; done: string; className: string }) {
  return (
    <div className={`now-pulse ${className}`}>
      <span>
        <b>{agents}</b> {agents === 1 ? "agent" : "agents"} on it
      </span>
      {needs > 0 && (
        <span className="needs">
          <b>{needs}</b> need you
        </span>
      )}
      <a href={done}>{merged} merged this week →</a>
    </div>
  );
}

/** Now: the board of issues in motion. */
export function NowView({ project, projects, overview, id, search, tick, onError }: BoardViewProps) {
  const scope = useMemo(() => (project ? [project] : projects), [project, projects]);
  const { pipelines, loaded } = usePipelines(scope, tick, onError);
  const [open, setOpen] = useState<Set<string>>(new Set());
  /** The issue open in the panel when no address names it (a click across every project). */
  const [local, setLocal] = useState<{ project: string; issue: string } | null>(null);
  const runs = overview?.runs ?? [];
  const cards = overview?.cards ?? [];
  const rows = useMemo(() => scope.flatMap((p) => (pipelines.has(p) ? [{ project: p, view: pipelines.get(p)! }] : [])), [scope, pipelines]);
  const columns = useMemo(() => nowBoard({ pipelines: rows, runs, cards, query: search.query }), [rows, runs, cards, search.query]);
  const pulse = pulseOf(project, runs, cards, rows);
  const cap = capNote(project ? overview?.projects.find((r) => r.project === project)?.maxAgents : overview?.maxAgents);

  useEffect(() => {
    for (const { project: p, view } of rows) learnIssues(p, view.stages.flatMap((s) => s.items.map((x) => x.issue)));
  }, [rows]);
  useEffect(() => setLocal(null), [project]);

  // The address names the open issue: `#/now/<issue>?project=<p>`; across every project, the first project that has it.
  const fromId = id ? { project: project ?? rows.find((r) => r.view.stages.some((s) => s.items.some((x) => x.issue === id)))?.project ?? null, issue: id } : null;
  const panel = fromId?.project ? (fromId as { project: string; issue: string }) : local;
  const selected = panel ? `${panel.project}|${panel.issue}` : null;
  const openCard = (c: NowCard) => {
    if (project) location.hash = boardHref("now", project, c.issue);
    else setLocal({ project: c.project, issue: c.issue });
  };
  const close = () => {
    if (id) location.hash = boardHref("now", project);
    setLocal(null);
  };

  const done = boardHref("done", project);
  const grid = columns.map((c) => (c.cards.length ? "minmax(0, 1fr)" : "minmax(0, 0.45fr)")).join(" ");
  const nothing = loaded && columns.every((c) => !c.cards.length);
  return (
    <>
      <PageHeader title="Now" search={search} right={<Pulse {...pulse} done={done} className="in-head" />} />
      <div className="board-body now-body">
        <Pulse {...pulse} done={done} className="in-body" />
        {nothing && <p className="now-nothing">{search.query.trim() ? `Nothing on the board matches “${search.query.trim()}”.` : "Nothing in motion. Issues show here once they are queued; Next has what is lined up."}</p>}
        <div className="now-wrap">
          <div className="now-board" style={{ "--now-cols": grid } as CSSProperties}>
            {columns.map((col) => (
              <Column
                key={col.key}
                column={col}
                all={!project}
                open={open.has(col.key)}
                onFold={() =>
                  setOpen((o) => {
                    const n = new Set(o);
                    if (n.has(col.key)) n.delete(col.key);
                    else n.add(col.key);
                    return n;
                  })
                }
                selected={selected}
                onOpen={openCard}
                note={col.key === "waiting" ? cap : null}
              />
            ))}
          </div>
        </div>
      </div>
      {panel && <IssuePanel key={`${panel.project}|${panel.issue}`} project={panel.project} issue={panel.issue} onClose={close} tick={tick} />}
    </>
  );
}
