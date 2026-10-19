import { memo, useEffect, useRef, useState } from "react";
import { get, issueRef, link, post, type RunDetail, scoped, tokens } from "./api.ts";
import { Explain } from "./Explain.tsx";
import { outcomeChip, outcomeWhy, runPage } from "./history.ts";
import { usePoll } from "./poll.ts";
import { Markdown } from "./Markdown.tsx";
import { RevertButton } from "./Revert.tsx";
import { Ago, Button, Elapsed, Empty, RoleSquare, RunMark, statusLabel } from "./ui.tsx";
import { onWords, rehomeMove } from "../core/accounts.ts";

/** The run panel's width when dragged from its edge (Development and History share it); untouched, it takes 1.4 parts of the row up to 60%. */
export const RUN_PANEL_BOUNDS = { min: 360, max: 1200 };
export const RUN_PANEL_DEFAULT = 640;

const KEYS: Array<[string, string]> = [
  ["enter", "Enter"],
  ["esc", "Escape"],
  ["↑", "Up"],
  ["↓", "Down"],
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
];

/** The screen's font, 12px down to 10px, so its widest line fits `width` pixels; what still does not fit wraps. A monospace glyph is 0.6em wide. */
export function screenFont(width: number, text: string): number {
  const cols = Math.max(1, ...text.split("\n").map((l) => l.trimEnd().length));
  return Math.max(10, Math.min(12, Math.floor((width / (cols * 0.6)) * 2) / 2));
}

/** Whether an answer is a run's detail as this board reads it. */
export function isRunDetail(d: unknown): d is RunDetail {
  const x = d as Partial<RunDetail> | null;
  return !!x && typeof x === "object" && typeof x.run?.id === "string" && Array.isArray(x.events) && typeof x.screen === "string";
}

/** One run: its terminal while it is live, its last message once it ended, and its events. `base`: the page it opened on. */
export function RunPanel({ project, base, id, tick, roleIndex, onError }: { project: string; base: string; id: string; tick: number; roleIndex(role: string): number; onError(e: string): void }) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [text, setText] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const [eventsShown, setEventsShown] = useState<boolean | null>(null);
  const screen = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  const [width, setWidth] = useState(0);
  const live = detail ? detail.run.ended_at === null : false;

  // Hooks say what happened; the screen itself moves between them, so it is read every 2 s while the run is live, one read at a time.
  // A failed read, or an answer in another shape (the daemon swapped builds), backs off instead of asking again at once.
  const found = useRef(false);
  const polling = useRef(false);
  usePoll<RunDetail>(
    `${project}/${id}`,
    (signal) => get<RunDetail>(scoped(`/runs/${id}`, project), signal),
    {
      every: () => (polling.current ? 2000 : null),
      ok: isRunDetail,
      onValue: (d) => {
        found.current = true;
        polling.current = d.run.ended_at === null;
        setDetail(d);
        setMissing(false);
      },
      onError: () => !found.current && setMissing(true),
    },
    [tick],
  );

  // A run opens on its own page: Development while it is live, History once it ended, whatever the link said.
  const page = detail ? runPage(detail.run) : null;
  useEffect(() => {
    if (page && page !== base) location.replace(link(`/${page}/${encodeURIComponent(id)}`, project));
  }, [page, base, id, project]);

  useEffect(() => {
    const el = screen.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [detail?.screen]);

  // The pane's width, so the screen's font can follow it.
  const hasScreen = live;
  useEffect(() => {
    const el = screen.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth - 16);
    measure();
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, [hasScreen]);

  if (missing) return <Empty title="run not found" />;
  if (!detail) return <Empty title="loading" />;
  const { run } = detail;
  const act = (p: Promise<unknown>) => p.catch((e: Error) => onError(e.message));
  const ended = outcomeChip(run);
  const used = run.tokens_in + run.tokens_out + run.tokens_cache_read + run.tokens_cache_write;
  // A finished run's summary takes the panel and its events fold under a header; with no summary, they show.
  const eventsOpen = eventsShown ?? !run.last_message;
  const shown = detail.screen.replace(/\n+$/, "") || "the session has not drawn anything yet";
  // The moves to another account on a usage limit, from the run's own `run.rehome` events.
  const moves = detail.events.filter((e) => e.type === "run.rehome").flatMap((e) => {
    const m = rehomeMove(e.summary);
    return m ? [{ id: e.id, at: e.ts, ...m }] : [];
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-12 text-muted">
          <RunMark run={run} />
          {live ? (
            <Explain kind={`status:${run.status}`}>{statusLabel(run)}</Explain>
          ) : (
            <Explain kind={`ending:${ended.label}`} facts={[outcomeWhy(run)].filter(Boolean)} data-outcome={ended.label} style={{ color: ended.color }}>
              {ended.label}
            </Explain>
          )}
          <span className="text-dim" aria-hidden="true">·</span>
          <RoleSquare index={roleIndex(run.role)} />
          <span>{run.role}</span>
          <span className="text-dim" aria-hidden="true">·</span>
          {live ? (
            <span className="tabular-nums" title="running for">
              <Elapsed since={run.started_at} />
            </span>
          ) : (
            <span>
              ended <Ago ts={run.ended_at!} /> ago
            </span>
          )}
          {live && (
            <>
              <span className="text-dim" aria-hidden="true">·</span>
              <span className="tabular-nums">{tokens(used)} tokens</span>
            </>
          )}
          <span className="flex-1" />
          {live &&
            (confirmStop ? (
              <>
                <span className="text-12 text-muted">stop this run? its branch is kept</span>
                <Button variant="danger" onClick={() => (setConfirmStop(false), act(post(scoped(`/runs/${run.id}/stop`, project))))}>
                  stop it
                </Button>
                <Button variant="ghost" onClick={() => setConfirmStop(false)}>
                  keep it
                </Button>
              </>
            ) : (
              <Button variant="danger" onClick={() => setConfirmStop(true)}>
                stop
              </Button>
            ))}
          {!live && run.pr != null && run.merged_at != null && !run.reverts &&
            (detail.revertedBy ? <span className="text-12 text-warning">{`reverted in #${detail.revertedBy}`}</span> : <RevertButton project={project} pr={run.pr} onError={onError} />)}
          <a className="ml-2" href={link(`/${base}`, project)}>
            close
          </a>
        </div>
        <div className="verbatim mt-2 line-clamp-2 text-20 font-semibold">
          {issueRef(run.issue)} {run.title}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-4 text-12 text-muted">
          <a className="verbatim" href={run.url} target="_blank" rel="noreferrer">
            issue
          </a>
          {run.pr && (
            <a href={run.url.replace(/\/issues\/\d+$/, `/pull/${run.pr}`)} target="_blank" rel="noreferrer">
              pull request #{run.pr}
            </a>
          )}
          <span className="verbatim text-muted">{run.branch}</span>
          <span className="verbatim text-muted" data-agent={run.agent} data-account={run.account ?? undefined} data-tier={run.tier ?? undefined}>
            {onWords(run)}
          </span>
          {run.stage && live && <span className="verbatim text-muted">{run.stage}</span>}
        </div>
        {moves.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-x-4 text-12 text-muted" data-rehomed>
            {moves.map((m) => (
              <span key={m.id}>
                moved from <span className="verbatim">{m.from ?? `its own ${m.fromAgent} login`}</span> to <span className="verbatim">{m.toAgent === m.fromAgent ? m.to : `${m.to} (${m.toAgent})`}</span> on its usage limit, <Ago ts={m.at} /> ago
              </span>
            ))}
          </div>
        )}
        {(live || used > 0) && (
          <div className="mt-1 flex flex-wrap gap-x-4 text-12 text-muted">
            <span>
              {tokens(run.tokens_in)} in · {tokens(run.tokens_out)} out
            </span>
            <span className="text-muted">
              cache {tokens(run.tokens_cache_read)} read · {tokens(run.tokens_cache_write)} written
            </span>
            {run.model && <span className="verbatim text-muted">{run.model}</span>}
          </div>
        )}
      </div>

      {live ? (
        <>
          <pre
            ref={screen}
            className="screen screen-fit verbatim m-3 mb-0 min-h-40 flex-1 p-2 text-text"
            style={width > 0 ? { fontSize: screenFont(width, shown) } : undefined}
            onScroll={(e) => {
              const el = e.currentTarget;
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}
          >
            {shown}
          </pre>
          <div className="px-3 pt-1 text-11 text-muted">
            read-only view. full terminal: <span className="verbatim select-all text-muted">{detail.attach}</span>
          </div>
          <form
            className="flex gap-2 p-3 pb-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!text.trim()) return;
              act(post(scoped(`/runs/${run.id}/reply`, project), { text: text.trim() }));
              setText("");
            }}
          >
            <input className="field flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="say something to this agent" />
            <Button type="submit" variant="primary" disabled={!text.trim()}>
              send
            </Button>
          </form>
          <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
            <span className="text-11 text-muted">keys</span>
            {KEYS.map(([label, key]) => (
              <Button key={key} variant="ghost" onClick={() => act(post(scoped(`/runs/${run.id}/keys`, project), { keys: [key] }))}>
                {label}
              </Button>
            ))}
          </div>
          <Events events={detail.events} className="max-h-40 min-h-0 overflow-auto border-t border-border" />
        </>
      ) : (
        <>
          {run.last_message && (
            <div className="min-h-0 flex-1 overflow-auto">
              <Markdown text={run.last_message} className="screen measure m-3 p-2 text-12 text-muted" />
            </div>
          )}
          <div className={`${run.last_message ? "" : "flex-1"} flex min-h-0 flex-col border-t border-border`}>
            <button type="button" className="flex-none cursor-pointer px-3 py-2 text-left text-12 text-muted hover:text-text" aria-expanded={eventsOpen} aria-controls={`events-${run.id}`} onClick={() => setEventsShown(!eventsOpen)}>
              {eventsOpen ? "▾" : "▸"} {detail.events.length} {detail.events.length === 1 ? "event" : "events"}
            </button>
            {eventsOpen && <Events id={`events-${run.id}`} events={detail.events} className={`${run.last_message ? "max-h-[40vh]" : "flex-1"} min-h-0 overflow-auto`} />}
          </div>
        </>
      )}
    </div>
  );
}

/** The run's events: drawn again only when one is added, not on every read of a run that has not moved. */
const Events = memo(
  function Events({ id, events, className }: { id?: string; events: RunDetail["events"]; className: string }) {
    return (
      <div id={id} className={className}>
        {events.map((e) => (
          <div key={e.id} className="flex gap-3 px-3 py-1 text-12">
            <span className="w-10 flex-none text-right text-11 text-muted">
              <Ago ts={e.ts} />
            </span>
            <span className="w-20 flex-none truncate text-muted">{e.actor}</span>
            <span className="w-24 flex-none truncate text-muted">{e.type}</span>
            <span className="verbatim min-w-0 flex-1 truncate text-muted" title={e.summary}>
              {e.summary}
            </span>
          </div>
        ))}
      </div>
    );
  },
  // A run's events are only ever appended, never edited, so the count and the last id say whether the list changed.
  (a, b) => a.id === b.id && a.className === b.className && a.events.length === b.events.length && a.events.at(-1)?.id === b.events.at(-1)?.id,
);
