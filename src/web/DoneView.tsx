// Done (SPEC "Done"): what happened. The merged issues by day, newest first, across every project or the one picked,
// for today, the week or the month; behind a quiet filter, the issues that ended without a merge (failed or stopped).
// Each row: ✓, the project (across projects), the ref, the title, one plain line on what changed (the issue's
// description start, read lazily for the rows on screen), the deploy state, and the pull request. A click opens the
// read-only issue panel.

import { type KeyboardEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import "./done.css";
import { type DoneView as DoneData, type FinishedRun, get, type Run } from "./api.ts";
import { ProjectTag } from "./cards.tsx";
import { DONE_WINDOWS, type DoneRow, type DoneWindow, dayGroups, deployOf, doneRows, endedRows, firstSentence, mergedRows, prUrl, summaryParts } from "./doneView.ts";
import { fetchCard, type IssueCardData, IssueRef } from "./IssueHover.tsx";
import { IssuePanel } from "./IssuePanel.tsx";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";

/** How many rows show before "show more"; each click shows as many again. */
const PAGE = 100;
/** History is read again at most this often while the filter is on: it changes only when a run ends. */
const HISTORY_EVERY_MS = 60_000;

const path = (project: string, rest: string) => `/api/p/${encodeURIComponent(project)}${rest}`;

// ---- what changed: the issue's description start, read for the rows on screen, two at a time ----

const said = new Map<string, string>();
const waiting: Array<() => void> = [];
let reading = 0;

function pump(): void {
  while (reading < 2 && waiting.length) {
    reading++;
    waiting.shift()!();
  }
}

/** The first sentence of an issue's description, from the hover card's cache (one read per issue for the page's life). */
function readChange(project: string, issue: string): Promise<string> {
  const k = `${project}|${issue}`;
  if (said.has(k)) return Promise.resolve(said.get(k)!);
  return new Promise((done) => {
    waiting.push(() => {
      fetchCard(project, issue)
        .then((c) => {
          const s = c && "summary" in c && typeof (c as IssueCardData).summary === "string" ? firstSentence((c as IssueCardData).summary) : "";
          said.set(k, s);
          done(s);
        })
        .finally(() => {
          reading--;
          pump();
        });
    });
    pump();
  });
}

/** What changed, read once the row comes on screen. */
function useChange(row: DoneRow, el: RefObject<HTMLElement | null>): string {
  const k = `${row.project}|${row.issue}`;
  const [text, setText] = useState(() => said.get(k) ?? "");
  useEffect(() => {
    if (row.kind !== "merged" || said.has(k) || !el.current || typeof IntersectionObserver === "undefined") return;
    let alive = true;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      readChange(row.project, row.issue).then((s) => alive && setText(s));
    });
    seen.observe(el.current);
    return () => {
      alive = false;
      seen.disconnect();
    };
  }, [k, row.kind, row.project, row.issue, el]);
  return text;
}

// ---- the page ----

interface ProjectData {
  merged: DoneRow[];
  ended: DoneRow[] | null;
  endedAt: number;
}

export function DoneView({ project, projects, search, tick }: BoardViewProps) {
  const [span, setSpan] = useState<DoneWindow>("today");
  const [showEnded, setShowEnded] = useState(false);
  const [data, setData] = useState<Map<string, ProjectData>>(new Map());
  const [failed, setFailed] = useState<string | null>(null);
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState<{ project: string; issue: string } | null>(null);
  const cache = useRef(new Map<string, ProjectData>());
  const shown = useMemo(() => (project ? [project] : projects), [project, projects]);

  useEffect(() => {
    let alive = true;
    const now = Date.now();
    const errors: string[] = [];
    Promise.all(
      shown.map(async (p) => {
        try {
          const before = cache.current.get(p);
          const done = await get<DoneData>(path(p, "/done"));
          let ended = before?.ended ?? null;
          let endedAt = before?.endedAt ?? 0;
          if (showEnded && (!ended || now - endedAt > HISTORY_EVERY_MS)) {
            const h = await get<{ runs: FinishedRun[]; live: Run[] }>(path(p, "/history?limit=200")).catch(() => null);
            if (h) (ended = endedRows(p, h.runs, h.live)), (endedAt = now);
          }
          cache.current.set(p, { merged: mergedRows(done.pullRequests), ended, endedAt });
        } catch (e) {
          errors.push(`${p}: ${(e as Error).message}`);
        }
      }),
    ).then(() => {
      if (!alive) return;
      setData(new Map(cache.current));
      setFailed(errors.length ? errors.join("; ") : null);
    });
    return () => {
      alive = false;
    };
  }, [shown, tick, showEnded]);

  useEffect(() => setPages(1), [project, span, showEnded, search.query]);
  useEffect(() => setOpen(null), [project]);

  const now = Date.now();
  const all = shown.flatMap((p) => {
    const d = data.get(p);
    return d ? [...d.merged, ...(d.ended ?? [])] : [];
  });
  const rows = doneRows(all, { window: span, now, query: search.query, ended: showEnded });
  const merged = rows.filter((r) => r.kind === "merged");
  const loaded = shown.every((p) => data.has(p)) || (failed !== null && shown.some((p) => data.has(p)));
  const groups = dayGroups(rows.slice(0, pages * PAGE), now);
  const across = !project;

  return (
    <>
      <PageHeader title="Done" search={search} />
      <div className="board-body done">
        <div className="done-bar">
          <div className="done-seg" role="tablist" aria-label="window">
            {DONE_WINDOWS.map((w) => (
              <button key={w.key} type="button" role="tab" aria-selected={span === w.key} onClick={() => setSpan(w.key)}>
                {w.label}
              </button>
            ))}
          </div>
          <label className="done-toggle">
            <input type="checkbox" checked={showEnded} onChange={(e) => setShowEnded(e.target.checked)} />
            <span className="track" aria-hidden="true" />
            Show dropped and failed
          </label>
        </div>

        {loaded && merged.length > 0 && (
          <p className="done-summary" data-summary>
            {summaryParts(merged, span).map((p, i) => (
              <span key={p.words}>
                {i > 0 && <span className="sep"> · </span>}
                {p.words === "from merge to live" ? (
                  <>
                    median <b>{p.n}</b> {p.words}
                  </>
                ) : p.n ? (
                  <>
                    <b>{p.n}</b> {p.words}
                  </>
                ) : (
                  p.words
                )}
              </span>
            ))}
          </p>
        )}

        {failed && <p className="done-error">Done could not be read: {failed}</p>}
        {!loaded && !failed && <p className="done-empty">Loading</p>}
        {loaded && !rows.length && (
          <div className="done-emptybox">
            {search.query.trim() ? (
              <>
                Nothing done matches <b>{search.query.trim()}</b> {span === "today" ? "today" : span === "week" ? "this week" : "this month"}.
              </>
            ) : span === "month" ? (
              "Nothing merged in the last 30 days."
            ) : (
              <>
                Nothing merged {span === "today" ? "today" : "this week"} yet.{" "}
                <button type="button" className="done-link" onClick={() => setSpan(span === "today" ? "week" : "month")}>
                  See the {span === "today" ? "week" : "month"}
                </button>
              </>
            )}
          </div>
        )}

        {groups.map((g) => (
          <section key={g.key} className="done-day" aria-label={g.label}>
            <h2 className="done-day-h">
              {g.label}
              <span className="c">{g.rows.length}</span>
            </h2>
            <div className="done-list">
              {g.rows.map((r) => (
                <Row key={`${r.kind}|${r.project}|${r.issue}|${r.pr ?? ""}`} row={r} across={across} onOpen={() => setOpen({ project: r.project, issue: r.issue })} />
              ))}
            </div>
          </section>
        ))}

        {rows.length > pages * PAGE && (
          <div className="done-more">
            <button type="button" className="done-link" onClick={() => setPages((n) => n + 1)}>
              Show {Math.min(PAGE, rows.length - pages * PAGE)} more
            </button>
          </div>
        )}
      </div>
      {open && <IssuePanel project={open.project} issue={open.issue} tick={tick} onClose={() => setOpen(null)} />}
    </>
  );
}

function Row({ row, across, onOpen }: { row: DoneRow; across: boolean; onOpen(): void }) {
  const el = useRef<HTMLDivElement>(null);
  const change = useChange(row, el);
  const deploy = deployOf(row.deploy);
  const key = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
      e.preventDefault();
      onOpen();
    }
  };
  const state = row.kind === "merged" ? (
    row.revertedBy ? (
      <span className="done-state" data-tone="warning">
        reverted in #{row.revertedBy}
      </span>
    ) : deploy ? (
      row.deploy?.url ? (
        <a className="done-state" data-tone={deploy.tone} href={row.deploy.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={row.deploy.words}>
          {deploy.words}
        </a>
      ) : (
        <span className="done-state" data-tone={deploy.tone} title={row.deploy?.words}>
          {deploy.words}
        </span>
      )
    ) : null
  ) : (
    <span className="done-state" data-tone={row.kind === "failed" ? "danger" : "muted"}>
      {row.kind === "failed" ? "failed" : "stopped"}
    </span>
  );
  return (
    <div ref={el} className="done-row" data-kind={row.kind} data-across={across || undefined} role="button" tabIndex={0} aria-label={row.title} onClick={onOpen} onKeyDown={key}>
      <span className="done-mark" aria-hidden="true">
        {row.kind === "merged" ? "✓" : "✕"}
      </span>
      <span className="done-meta">
        {across && <ProjectTag project={row.project} className="done-project" />}
        <span className="done-ref">
          <IssueRef project={row.project} issue={row.issue} />
        </span>
      </span>
      <div className="done-what">
        <div className="done-title">{row.title}</div>
        {change && <div className="done-change">{change}</div>}
      </div>
      <div className="done-end">
        {state}
        {row.pr !== null && (
          <a className="done-pr" href={prUrl(row.project, row.url, row.pr)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            PR #{row.pr} ↗
          </a>
        )}
      </div>
    </div>
  );
}
