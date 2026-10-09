import { useEffect, useState } from "react";
import { ago, type FinishedRun, get, issueRef, link, scoped, tokens, useNow } from "./api.ts";
import { historyRoles, historyRuns, type HistoryFilter, type Outcome, outcomeChip, OUTCOMES } from "./history.ts";
import { TOKENS, TOUCH } from "./define.ts";
import { RunPanel } from "./RunPanel.tsx";
import { docs } from "./help.ts";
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
      <span className={`w-16 flex-none text-right text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`} title={TOUCH}>
        {run.touches ? `${run.touches} ${run.touches === 1 ? "touch" : "touches"}` : ""}
      </span>
      <span className={`w-14 flex-none text-right text-12 text-dim max-md:hidden ${compact ? "hidden" : ""}`} title={`tokens in and out (${TOKENS}): ${tokens(run.tokens_in)} in · ${tokens(run.tokens_out)} out · cache ${tokens(run.tokens_cache_read)} read · ${tokens(run.tokens_cache_write)} written`}>
        {used ? tokens(used) : ""}
      </span>
      <span className="w-12 flex-none text-right text-12 text-muted">{run.pr ? `pr ${run.pr}` : ""}</span>
      <span className="w-16 flex-none text-right text-11 text-dim">{`${ago(run.ended_at!, now)} ago`}</span>
    </a>
  );
}

/** The columns' names over the rows, each with what it counts on hover; the widths are `EndedRow`'s. */
export function EndedHeader({ compact }: { compact: boolean }) {
  const wide = `max-md:hidden ${compact ? "hidden" : ""}`;
  return (
    <div className="flex h-7 items-center gap-3 border-b border-border pr-3 pl-[14px] text-11 text-dim" data-history-header>
      <span className="w-5 flex-none" />
      <span className="min-w-12 flex-none">issue</span>
      <span className="min-w-0 flex-1">title</span>
      <span className="w-20 flex-none text-right" title="how the run ended: merged, ready (a pull request handed over), changes (a review asked for them), done, failed or stopped">outcome</span>
      <span className={`w-24 flex-none ${wide}`}>role</span>
      <span className={`w-16 flex-none text-right ${wide}`} title={TOUCH}>touches</span>
      <span className={`w-14 flex-none text-right ${wide}`} title={`tokens in and out, without the cache. ${TOKENS}`}>tokens</span>
      <span className="w-12 flex-none text-right" title="the pull request the run opened or worked on">pr</span>
      <span className="w-16 flex-none text-right" title="when the run ended">ended</span>
    </div>
  );
}

/** Every finished, failed and stopped run, newest first, by role and by outcome. A live run lives on Development. */
export function History({ project, openId, tick, role, roleIndex, onError }: { project: string; openId: string | null; tick: number; role: string | null; roleIndex(role: string): number; onError(e: string): void }) {
  const now = useNow();
  const [runs, setRuns] = useState<FinishedRun[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>({ role, outcome: null });
  // An address that names a role (Team's run count links here) filters by it.
  useEffect(() => {
    if (role) setFilter((f) => ({ ...f, role }));
  }, [role]);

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
  if (filter.role && !roles.includes(filter.role)) roles.push(filter.role);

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
            <>
              <EndedHeader compact={!!openId} />
              {shown.map((r) => (
                <EndedRow key={r.id} run={r} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} now={now} />
              ))}
            </>
          ) : runs.length ? (
            <Empty title="no run matches" hint="pick another role or outcome" />
          ) : (
            <Empty title="no finished run yet" hint="a run shows up here once it is done, failed or stopped" docs={docs("the-board")} />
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
