import { useEffect, useState } from "react";
import { get, issueRef, link, type PipelineView, post, type Run, scoped, type State } from "./api.ts";
import { StuckFix } from "./Home.tsx";
import { FirstIssue } from "./Issues.tsx";
import { queueRows } from "./queue.ts";
import { MACHINE_LIMITS } from "../core/dispatcher.ts";
import { RunPanel } from "./RunPanel.tsx";
import { Explain } from "./Explain.tsx";
import { Ago, Button, Empty, Live, PanelEdge, RoleSquare, roleHue, runOrb, Section, StatusDot, statusLabel, Ticks, usePanelWidth } from "./ui.tsx";
import { RUN_PANEL_BOUNDS, RUN_PANEL_DEFAULT } from "./RunPanel.tsx";

/** A live run: its issue, role, what it is doing now and since when, its terminal and a stop. At work, it is lit in its role's hue; waiting for you, it glows in the signal. */
export function LiveRow({ run, open, compact, roleIndex, now, onError }: { run: Run; open: boolean; compact: boolean; roleIndex: number; now?: number; onError(e: string): void }) {
  const [confirmStop, setConfirmStop] = useState(false);
  const href = link(`/development/${run.id}`);
  const stop = () => {
    setConfirmStop(false);
    post(scoped(`/runs/${run.id}/stop`)).catch((e: Error) => onError(e.message));
  };
  const orb = runOrb(run);
  const waiting = run.status === "waiting";
  return (
    <Live hue={waiting ? "var(--color-signal)" : roleHue(roleIndex)} orb={orb} label={statusLabel(run)} className={`row cursor-default ${open ? "focused" : ""} ${waiting ? "glow-signal" : ""}`}>
      {!orb && (
        <span className="flex w-5 flex-none justify-center">
          <StatusDot status={run.status} />
        </span>
      )}
      <span className="min-w-12 flex-none text-muted">{issueRef(run.issue)}</span>
      <a href={href} className="verbatim min-w-0 flex-1 truncate font-medium no-underline" title={run.title}>
        {run.title}
      </a>
      <Explain kind={`status:${run.status}`} facts={run.stage ? [run.stage] : []} className={`verbatim hidden min-w-0 max-w-[32ch] truncate text-12 text-muted ${compact ? "" : "lg:block"}`}>{run.stage ?? statusLabel(run)}</Explain>
      <span className={`flex w-24 flex-none items-center gap-2 text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`}>
        <RoleSquare index={roleIndex} />
        {run.role}
      </span>
      <span className="w-16 flex-none text-right text-11 text-muted" title="running for">
        <Ago ts={run.started_at} now={now} />
      </span>
      {confirmStop ? (
        <>
          <Button variant="danger" onClick={stop}>
            stop it
          </Button>
          <Button variant="ghost" onClick={() => setConfirmStop(false)}>
            keep it
          </Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={() => (location.hash = href)} title="open its terminal">
            terminal
          </Button>
          <Button variant="ghost" onClick={() => setConfirmStop(true)} title="stop this run; its branch is kept">
            stop
          </Button>
        </>
      )}
    </Live>
  );
}

/** An empty state's way to a first ready issue: the label, or one click on Planning (or the new-issue page when there is no open issue). */
function QueueHint({ readyLabel }: { readyLabel: string }) {
  return (
    <>
      <Ticks text={`label an issue \`${readyLabel}\` to queue it,`} /> <FirstIssue />
    </>
  );
}

/** The live runs (building, reviewing, fixing CI) and the queue that feeds them. A finished run lives on History. */
export function Development({ state, openId, tick, roleIndex, onError }: { state: State; openId: string | null; tick: number; roleIndex(role: string): number; onError(e: string): void }) {
  const panel = usePanelWidth("run", RUN_PANEL_BOUNDS);
  const plan = state.plan;
  const dry = state.mode === "dry";
  const { machine } = state;
  const maxCpuBusy = machine.limits.maxCpuBusy ?? MACHINE_LIMITS.maxCpuBusy;
  const cpu = machine.cpuBusy ?? null;
  const busyLoad = cpu === null ? machine.loadPerCore > machine.limits.maxLoadPerCore : cpu > maxCpuBusy;
  const busyMemory = machine.freeMemory < machine.limits.minFreeMemory;
  const [pipeline, setPipeline] = useState<PipelineView | null>(null);
  const [fixed, setFixed] = useState(0);
  useEffect(() => {
    get<PipelineView>(scoped("/pipeline"))
      .then(setPipeline)
      .catch(() => {});
  }, [state, fixed]);
  const queued = queueRows(plan, state.runs, dry, pipeline);
  const [looking, setLooking] = useState(false);

  return (
    <div className="flex h-full min-h-0">
      <div className={`min-w-0 flex-1 overflow-auto ${openId ? "max-lg:hidden" : ""}`}>
        <Section title={`working · ${state.runs.length - (state.waiting ?? 0)} of ${state.settings.maxAgents}${state.waiting ? `, ${state.waiting} waiting for you` : ""}`}>
          {state.runs.length ? state.runs.map((r) => <LiveRow key={r.id} run={r} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} onError={onError} />) : <Empty title="nothing running" hint={dry ? "the project is off: switch it to live to start the queue" : queued.length ? `label an issue \`${state.settings.readyLabel}\` to start one` : <QueueHint readyLabel={state.settings.readyLabel} />} docs="what-it-does" />}
        </Section>

        <Section
          title={`queue · label ${state.settings.readyLabel}`}
          right={
            <div className="flex items-center gap-3">
              <span className="flex-none text-11 text-muted" title={`new starts are held above ${cpu === null ? `${machine.limits.maxLoadPerCore} load per core` : `${Math.round(maxCpuBusy * 100)}% of the CPU in use`} or below ${Math.round(machine.limits.minFreeMemory * 100)}% memory free`}>
                <span className={busyLoad ? "text-warning" : ""}>{cpu === null ? `load ${machine.loadPerCore.toFixed(1)} per core` : `CPU ${Math.round(cpu * 100)}% busy`}</span>
                {" · "}
                <span className={busyMemory ? "text-warning" : ""}>{Math.round(machine.freeMemory * 100)}% memory free</span>
              </span>
              <Button
                variant="ghost"
                disabled={looking}
                title="look at the tracker for ready issues now, without waiting for the next look"
                onClick={() => {
                  setLooking(true);
                  post(scoped("/dispatch"))
                    .catch((e: Error) => onError(e.message))
                    .finally(() => setLooking(false));
                }}
              >
                {looking ? "looking…" : "look now"}
              </Button>
            </div>
          }
        >
          {plan?.error ? (
            <div className="verbatim px-page py-3 text-danger">could not read the issues: {plan.error}</div>
          ) : queued.length ? (
            queued.map(({ issue, reason, stuck }) => (
              <div key={issue.id} className="row cursor-default">
                <span className="dot" aria-hidden="true" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span className="min-w-12 flex-none text-muted">{issueRef(issue.id)}</span>
                <a className="verbatim min-w-0 flex-1 truncate no-underline" href={issue.url} target="_blank" rel="noreferrer" title={issue.title}>
                  {issue.title}
                </a>
                <span className={`flex-none text-12 ${reason === "would start now" || reason === plan?.held || stuck ? "text-warning" : "text-muted"}`}><Ticks text={reason} /></span>
                {stuck && <StuckFix ids={stuck} plan={false} onDone={() => setFixed((n) => n + 1)} />}
                {dry && state.settings.permissions && (
                  <Button variant="ghost" onClick={() => post(scoped("/runs"), { issue: issue.id }).catch((e: Error) => onError(e.message))}>
                    start this one
                  </Button>
                )}
              </div>
            ))
          ) : (
            <Empty title="the queue is empty" hint={<QueueHint readyLabel={state.settings.readyLabel} />} docs="what-it-does" />
          )}
        </Section>
      </div>
      {openId && (
        <div className={`relative min-w-0 border-l border-border bg-surface ${panel.width === null ? "flex-1 lg:max-w-[60%] lg:flex-[1.4]" : "max-lg:flex-1 lg:flex-none"}`} style={panel.width === null ? undefined : { width: panel.width }} data-run-panel-width={panel.width ?? "default"}>
          <PanelEdge side="left" label="resize the run panel" width={panel.width} fallback={RUN_PANEL_DEFAULT} bounds={RUN_PANEL_BOUNDS} onWidth={panel.set} onReset={panel.reset} />
          <RunPanel key={`${state.project}/${openId}`} project={state.project} base="development" id={openId} tick={tick} roleIndex={roleIndex} onError={onError} />
        </div>
      )}
    </div>
  );
}
