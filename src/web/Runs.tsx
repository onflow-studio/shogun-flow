import { useEffect, useRef, useState } from "react";
import { ago, get, issueRef, link, post, type Run, type RunDetail, scoped, type State, tokens, useNow } from "./api.ts";
import { Button, Empty, RoleSquare, RunMark, Section, statusLabel } from "./ui.tsx";

function RunRow({ run, base, open, compact, roleIndex, now }: { run: Run; base: string; open: boolean; compact: boolean; roleIndex: number; now: number }) {
  const live = run.ended_at === null;
  return (
    <a href={link(`/${base}/${run.id}`)} className={`row focusable no-underline ${open ? "focused" : ""}`}>
      <span className="flex w-5 flex-none justify-center">
        <RunMark run={run} />
      </span>
      <span className="min-w-12 flex-none text-muted">{issueRef(run.issue)}</span>
      <span className={`verbatim min-w-0 flex-1 truncate ${live ? "font-medium" : "text-muted"}`}>{run.title}</span>
      <span className={`verbatim hidden min-w-0 max-w-[32ch] truncate text-12 text-dim ${compact ? "" : "lg:block"}`}>{live ? (run.stage ?? statusLabel(run)) : (run.outcome ?? run.status)}</span>
      <span className={`flex w-24 flex-none items-center gap-2 text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`}>
        <RoleSquare index={roleIndex} />
        {run.role}
      </span>
      <span className="w-16 flex-none text-right text-11 text-dim">{live ? ago(run.started_at, now) : `${ago(run.ended_at!, now)} ago`}</span>
      <span className="w-12 flex-none text-right text-12 text-muted">{run.pr ? `pr ${run.pr}` : ""}</span>
    </a>
  );
}

const KEYS: Array<[string, string]> = [
  ["enter", "Enter"],
  ["esc", "Escape"],
  ["↑", "Up"],
  ["↓", "Down"],
  ["1", "1"],
  ["2", "2"],
  ["3", "3"],
];

function RunPanel({ project, base, id, tick, roleIndex, onError }: { project: string; base: string; id: string; tick: number; roleIndex(role: string): number; onError(e: string): void }) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [text, setText] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const screen = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  const now = useNow();
  const live = detail ? detail.run.ended_at === null : false;

  useEffect(() => {
    let alive = true;
    const load = () =>
      get<RunDetail>(scoped(`/runs/${id}`, project))
        .then((d) => alive && (setDetail(d), setMissing(false)))
        .catch(() => alive && setMissing(true));
    void load();
    // Hooks say what happened; the screen itself moves between them, so it is read on a timer while the run is live.
    const t = setInterval(() => live && void load(), 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [project, id, tick, live]);

  useEffect(() => {
    const el = screen.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [detail?.screen]);

  if (missing) return <Empty title="run not found" />;
  if (!detail) return <Empty title="loading" />;
  const { run } = detail;
  const act = (p: Promise<unknown>) => p.catch((e: Error) => onError(e.message));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border px-4 py-3">
        <div className="flex items-center gap-2 text-12 text-muted">
          <RunMark run={run} />
          <span>{statusLabel(run)}</span>
          <span className="text-dim">·</span>
          <RoleSquare index={roleIndex(run.role)} />
          <span>{run.role}</span>
          <span className="text-dim">·</span>
          <span>{live ? ago(run.started_at, now) : `ended ${ago(run.ended_at!, now)} ago`}</span>
          <a className="ml-auto" href={link(`/${base}`, project)}>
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
          <span className="verbatim text-dim">{run.branch}</span>
          {run.stage && live && <span className="verbatim text-dim">{run.stage}</span>}
        </div>
        {run.tokens_in + run.tokens_out + run.tokens_cache_read + run.tokens_cache_write > 0 && (
          <div className="mt-1 flex flex-wrap gap-x-4 text-12 text-muted">
            <span>
              {tokens(run.tokens_in)} in · {tokens(run.tokens_out)} out
            </span>
            <span className="text-dim">
              cache {tokens(run.tokens_cache_read)} read · {tokens(run.tokens_cache_write)} written
            </span>
            {run.model && <span className="verbatim text-dim">{run.model}</span>}
          </div>
        )}
      </div>

      {live ? (
        <>
          <pre
            ref={screen}
            className="screen verbatim m-3 mb-0 min-h-40 flex-1 p-2 text-text"
            onScroll={(e) => {
              const el = e.currentTarget;
              pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}
          >
            {detail.screen.replace(/\n+$/, "") || "the session has not drawn anything yet"}
          </pre>
          <div className="px-3 pt-1 text-11 text-dim">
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
            <span className="text-11 text-dim">keys</span>
            {KEYS.map(([label, key]) => (
              <Button key={key} variant="ghost" onClick={() => act(post(scoped(`/runs/${run.id}/keys`, project), { keys: [key] }))}>
                {label}
              </Button>
            ))}
            <span className="flex-1" />
            {confirmStop ? (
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
            )}
          </div>
        </>
      ) : (
        run.last_message && <pre className="screen verbatim m-3 max-h-64 whitespace-pre-wrap p-2 text-muted">{run.last_message}</pre>
      )}

      <div className={`${live ? "max-h-40" : "flex-1"} min-h-0 overflow-auto border-t border-border`}>
        {detail.events.map((e) => (
          <div key={e.id} className="flex gap-3 px-3 py-1 text-12">
            <span className="w-10 flex-none text-right text-11 text-dim">{ago(e.ts, now)}</span>
            <span className="w-20 flex-none truncate text-dim">{e.actor}</span>
            <span className="w-24 flex-none truncate text-muted">{e.type}</span>
            <span className="verbatim min-w-0 flex-1 truncate text-muted" title={e.summary}>
              {e.summary}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** `base`: the page the runs are listed on, where a run opens. */
export function Runs({ state, base, openId, tick, roleIndex, onError }: { state: State; base: string; openId: string | null; tick: number; roleIndex(role: string): number; onError(e: string): void }) {
  const now = useNow();
  const plan = state.plan;
  const dry = state.mode === "dry";
  const { machine } = state;
  const busyLoad = machine.loadPerCore > machine.limits.maxLoadPerCore;
  const busyMemory = machine.freeMemory < machine.limits.minFreeMemory;
  const queued = plan ? [...plan.start.map((issue) => ({ issue, reason: plan.planning.includes(issue.id) ? (dry ? "would plan now" : "planning") : dry ? "would start now" : "starting" })), ...plan.waiting.filter((w) => w.reason !== "already has a run")] : [];

  return (
    <div className="flex h-full min-h-0">
      <div className={`min-w-0 flex-1 overflow-auto ${openId ? "max-lg:hidden" : ""}`}>
        <Section title={`working · ${state.runs.length} of ${state.settings.maxAgents}`}>
          {state.runs.length ? state.runs.map((r) => <RunRow key={r.id} run={r} base={base} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} now={now} />) : <Empty title="nothing running" hint={dry ? "this is a dry run: go live to start the queue" : `label an issue \`${state.settings.readyLabel}\` to start one`} />}
        </Section>

        <Section
          title={`queue · label ${state.settings.readyLabel}`}
          right={
            <div className="flex items-center gap-3">
              <span className="flex-none text-11 text-dim" title={`new starts are held above ${machine.limits.maxLoadPerCore} load per core or below ${Math.round(machine.limits.minFreeMemory * 100)}% memory free`}>
                <span className={busyLoad ? "text-warning" : ""}>load {machine.loadPerCore.toFixed(1)} per core</span>
                {" · "}
                <span className={busyMemory ? "text-warning" : ""}>{Math.round(machine.freeMemory * 100)}% memory free</span>
              </span>
              <Button variant="ghost" onClick={() => post(scoped("/dispatch")).catch((e: Error) => onError(e.message))}>
                refresh
              </Button>
            </div>
          }
        >
          {plan?.error ? (
            <div className="verbatim px-3 py-3 text-danger">could not read the issues: {plan.error}</div>
          ) : queued.length ? (
            queued.map(({ issue, reason }) => (
              <div key={issue.id} className="row cursor-default">
                <span className="dot" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span className="min-w-12 flex-none text-muted">{issueRef(issue.id)}</span>
                <a className="verbatim min-w-0 flex-1 truncate no-underline" href={issue.url} target="_blank" rel="noreferrer">
                  {issue.title}
                </a>
                <span className={`flex-none text-12 ${reason === "would start now" || reason === plan?.held ? "text-warning" : "text-dim"}`}>{reason}</span>
                {dry && state.settings.permissions && (
                  <Button variant="ghost" onClick={() => post(scoped("/runs"), { issue: issue.id }).catch((e: Error) => onError(e.message))}>
                    start this one
                  </Button>
                )}
              </div>
            ))
          ) : (
            <Empty title="the queue is empty" hint={`label an issue \`${state.settings.readyLabel}\` on github and it shows up here`} />
          )}
        </Section>

        {state.recent.length > 0 && <Section title="finished">{state.recent.map((r) => <RunRow key={r.id} run={r} base={base} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} now={now} />)}</Section>}
      </div>
      {openId && (
        <div className="min-w-0 flex-1 border-l border-border bg-surface lg:max-w-[60%] lg:flex-[1.4]">
          <RunPanel key={`${state.project}/${openId}`} project={state.project} base={base} id={openId} tick={tick} roleIndex={roleIndex} onError={onError} />
        </div>
      )}
    </div>
  );
}
