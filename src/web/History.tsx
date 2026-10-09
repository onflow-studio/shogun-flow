import { useEffect, useState } from "react";
import { ago, type FinishedRun, get, issueRef, link, scoped, tokens, useNow } from "./api.ts";
import { historyRoles, historyRuns, type HistoryFilter, type Outcome, outcomeChip, OUTCOMES } from "./history.ts";
import { RunPanel } from "./RunPanel.tsx";
import { Empty, Pill, RoleSquare, RunMark, Section } from "./ui.tsx";

export function EndedRow({ run, open, compact, roleIndex, now }: { run: FinishedRun; open: boolean; compact: boolean; roleIndex: number; now: number }) {
  const used = run.tokens_in + run.tokens_out;
  const chip = outcomeChip(run);
  return (
    <a href={link(`/history/${run.id}`)} className={`row focusable no-underline ${open ? "focused" : ""}`}>
      <span className="flex w-5 flex-none justify-center">
        <RunMark run={run} />
      </span>
      <span className="min-w-12 flex-none text-muted">{issueRef(run.issue)}</span>
      <span className="verbatim min-w-0 flex-1 truncate text-muted">{run.title}</span>
      <span className={`verbatim hidden min-w-0 max-w-[32ch] truncate text-12 text-dim ${compact ? "" : "lg:block"}`}>{run.outcome && run.outcome !== chip.label ? run.outcome : ""}</span>
      <span className="flex w-20 flex-none justify-end" data-outcome={chip.label}>
        <Pill hue={chip.color}>{chip.label}</Pill>
      </span>
      <span className={`flex w-24 flex-none items-center gap-2 text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`}>
        <RoleSquare index={roleIndex} />
        {run.role}
      </span>
      <span className={`w-16 flex-none text-right text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`} title="times you stepped in">
        {run.touches ? `${run.touches} ${run.touches === 1 ? "touch" : "touches"}` : ""}
      </span>
      <span className={`w-14 flex-none text-right text-12 text-dim max-md:hidden ${compact ? "hidden" : ""}`} title="tokens in and out">
        {used ? tokens(used) : ""}
      </span>
      <span className="w-12 flex-none text-right text-12 text-muted">{run.pr ? `pr ${run.pr}` : ""}</span>
      <span className="w-16 flex-none text-right text-11 text-dim">{`${ago(run.ended_at!, now)} ago`}</span>
    </a>
  );
}

/** Every finished, failed and stopped run, newest first, by role and by outcome. A live run lives on Development. */
export function History({ project, openId, tick, roleIndex, onError }: { project: string; openId: string | null; tick: number; roleIndex(role: string): number; onError(e: string): void }) {
  const now = useNow();
  const [runs, setRuns] = useState<FinishedRun[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>({ role: null, outcome: null });

  useEffect(() => {
    let alive = true;
    get<{ runs: FinishedRun[] }>(scoped("/history", project))
      .then((d) => alive && (setRuns(d.runs), setFailed(null)))
      .catch((e: Error) => alive && setFailed(e.message));
    return () => {
      alive = false;
    };
  }, [project, tick]);

  const shown = runs ? historyRuns(runs, filter) : [];
  const roles = runs ? historyRoles(runs) : [];

  return (
    <div className="flex h-full min-h-0">
      <div className={`min-w-0 flex-1 overflow-auto ${openId ? "max-lg:hidden" : ""}`}>
        <Section
          title={runs ? `history · ${shown.length} ${shown.length === 1 ? "run" : "runs"}` : "history"}
          right={
            <div className="flex items-center gap-2">
              <select className="field h-7 text-12" aria-label="role" value={filter.role ?? ""} onChange={(e) => setFilter({ ...filter, role: e.target.value || null })}>
                <option value="">every role</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <select className="field h-7 text-12" aria-label="outcome" value={filter.outcome ?? ""} onChange={(e) => setFilter({ ...filter, outcome: (e.target.value || null) as Outcome | null })}>
                <option value="">every outcome</option>
                {OUTCOMES.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </div>
          }
        >
          {failed && !runs ? (
            <div className="verbatim px-3 py-3 text-danger">could not read the history: {failed}</div>
          ) : !runs ? (
            <Empty title="loading" />
          ) : shown.length ? (
            shown.map((r) => <EndedRow key={r.id} run={r} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} now={now} />)
          ) : runs.length ? (
            <Empty title="no run matches" hint="pick another role or outcome" />
          ) : (
            <Empty title="no finished run yet" hint="a run shows up here once it is done, failed or stopped" />
          )}
        </Section>
      </div>
      {openId && (
        <div className="min-w-0 flex-1 border-l border-border bg-surface lg:max-w-[60%] lg:flex-[1.4]">
          <RunPanel key={`${project}/${openId}`} project={project} base="history" id={openId} tick={tick} roleIndex={roleIndex} onError={onError} />
        </div>
      )}
    </div>
  );
}
