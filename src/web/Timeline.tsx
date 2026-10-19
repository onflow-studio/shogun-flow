import { type CSSProperties, useEffect, useState } from "react";
import { get, issueRef, link, scoped, type State, type TimelineItem, type TimelineStage, type TimelineView } from "./api.ts";
import { Explain } from "./Explain.tsx";
import { ProjectDetails } from "./Home.tsx";
import { stageHue } from "./hues.ts";
import { runPage } from "./history.ts";
import { FirstIssue } from "./Issues.tsx";
import { STAGES } from "./route.ts";
import { Ago, Empty, Fold, RoleSquare, RunMark, statusLabel } from "./ui.tsx";
import { onWords } from "../core/accounts.ts";

/** A timeline stage's hue: the pipeline's, and `--text-muted` for one that stopped. */
export const timelineHue = (stage: TimelineStage): string => (stage === "stopped" ? "var(--color-muted)" : stageHue(stage));

/** What the stage word on a line says of itself: the pipeline stage's chip, or the last run's ending for one that stopped. */
function StageWord({ item, focusable }: { item: TimelineItem; focusable: boolean }) {
  const last = [...item.runs].reverse().find((r) => r.ending);
  // A merge whose deploy went live reads `live`: merged is only the half of it.
  const kind = item.live ? ("live" as const) : item.stage === "stopped" ? (`ending:${last?.ending ?? "stopped"}` as const) : (`stage:${item.stage}` as const);
  const word = item.live ? "live" : item.stage === "stopped" ? (last?.ending ?? "stopped") : STAGES[item.stage].name.toLowerCase();
  return (
    <Explain kind={kind} facts={[item.now]} focusable={focusable} className="flex-none text-11" style={{ color: timelineHue(item.stage) }} data-stage={item.stage}>
      {word}
    </Explain>
  );
}

/** The expanded line: the steps with their times, the runs, the cards and the pull request, each a link to where it lives. */
function Opened({ item, project }: { item: TimelineItem; project: string }) {
  const prUrl = item.pr != null ? `${item.url.replace(/\/issues\/.*$/, "")}/pull/${item.pr}` : null;
  return (
    <div className="border-b border-border bg-surface px-page py-3 pl-[calc(var(--page-x)+32px)]" data-opened={item.issue}>
      <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
        <section>
          <div className="label-caps">steps</div>
          <ol className="mt-1 flex flex-col gap-0.5">
            {item.steps.map((s, i) => (
              <li key={i} className="flex items-baseline gap-3 text-12">
                <span aria-hidden="true" className="inline-block size-2 flex-none self-center" style={{ background: timelineHue(s.stage) }} />
                <span className="verbatim min-w-0 flex-1 truncate" title={s.text}>{s.text}</span>
                <span className="flex-none text-11 text-muted">{s.at != null ? <><Ago ts={s.at} /> ago</> : ""}</span>
              </li>
            ))}
          </ol>
        </section>
        <section>
          <div className="label-caps">runs</div>
          {item.runs.length ? (
            <ul className="mt-1 flex flex-col gap-0.5">
              {item.runs.map((r) => (
                <li key={r.id} className="flex items-center gap-3 text-12">
                  <RunMark run={{ status: r.status, role: r.role }} />
                  <a href={link(`/${runPage(r)}/${r.id}`, project)} className="min-w-0 flex-1 truncate">
                    {r.role} · {r.ending ?? statusLabel(r)}
                    <span className="text-muted" data-on={r.account ?? r.agent}> · {onWords(r)}</span>
                  </a>
                  <span className="flex-none text-11 text-muted"><Ago ts={r.ended_at ?? r.started_at} /> ago</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-1 text-12 text-muted">no run yet</div>
          )}
          {item.cards.length > 0 && (
            <>
              <div className="label-caps mt-3">cards</div>
              <ul className="mt-1 flex flex-col gap-0.5">
                {item.cards.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 text-12">
                    <span className="flex-none text-signal">{c.kind}</span>
                    <a href={link("/inbox", project)} className="verbatim min-w-0 flex-1 truncate" title={c.question}>{c.question}</a>
                    <span className="flex-none text-11 text-muted"><Ago ts={c.ts} /> ago</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-12">
            <a href={item.url} target="_blank" rel="noreferrer">issue {issueRef(item.issue)}</a>
            {prUrl && <a href={prUrl} target="_blank" rel="noreferrer">pull request #{item.pr}</a>}
            <a href={link(item.page, project)} className="text-muted">{PAGE_NAMES[item.page] ?? "more"} →</a>
          </div>
        </section>
      </div>
    </div>
  );
}

const PAGE_NAMES: Record<string, string> = { "/planning": "planning", "/development": "development", "/merge": "merge", "/done": "done", "/history": "history" };

/** One issue in motion: its ref, its stage word, its line (the last steps, `→` between them, the last in the stage's hue), and when it last moved. A click opens it. */
export function Line({ item, open, project, now, onToggle }: { item: TimelineItem; open: boolean; project: string; now?: number; onToggle(): void }) {
  const steps = item.line.split(" → ");
  const hue = timelineHue(item.stage);
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} className={`row focusable w-full text-left ${open ? "focused" : ""} ${item.merged ? "text-muted" : ""}`} data-issue={item.issue} data-stage={item.stage} title={item.title}>
      <span className="w-4 flex-none text-center text-11 text-muted" aria-hidden="true">{open ? "▾" : "▸"}</span>
      <span className="min-w-12 flex-none text-muted">{issueRef(item.issue)}</span>
      <StageWord item={item} focusable={false} />
      <span className="steps verbatim min-w-0 flex-1 truncate text-13" style={{ "--hue": item.merged ? "var(--color-muted)" : hue } as CSSProperties}>
        {steps.map((s, i) => (
          <span key={i}>{s}</span>
        ))}
      </span>
      <span className="flex-none text-11 text-muted"><Ago ts={item.at} now={now} /> ago</span>
    </button>
  );
}

/** A project's first page: its issues in motion, by day, one line each; more (the stages, what needs you, recent, next) behind `more`. */
export function Timeline({ state, openIssue, tick }: { state: State; openIssue: string | null; tick: number }) {
  const [view, setView] = useState<TimelineView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(openIssue);
  useEffect(() => {
    let alive = true;
    const read = () =>
      get<TimelineView>(scoped("/timeline"))
        .then((v) => alive && (setView(v), setError(null)))
        .catch((e: Error) => alive && setError(e.message));
    read();
    const t = setInterval(read, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [state.project, tick]);

  if (!view) return error ? <Empty title="the timeline could not be read" hint={error} /> : <div className="p-6 text-muted">loading</div>;
  const toggle = (issue: string) => setOpen((o) => (o === issue ? null : issue));

  return (
    <div>
      {view.count === 0 ? (
        <div className="px-page py-8">
          <Empty title="nothing in motion" hint="issues show here as agents take them, one line each" orb="breathing" docs="what-it-does" />
          <div className="mt-2 text-center text-12 text-muted">
            <FirstIssue />
          </div>
        </div>
      ) : (
        view.days.map((d) => (
          <section key={d.day} aria-label={d.day}>
            <div className="flex h-8 items-center border-b border-border px-page">
              <span className="label-caps">{d.day}</span>
            </div>
            {d.items.map((x) => (
              <div key={x.issue}>
                <Line item={x} open={open === x.issue} project={state.project} onToggle={() => toggle(x.issue)} />
                {open === x.issue && <Opened item={x} project={state.project} />}
              </div>
            ))}
          </section>
        ))
      )}
      <Fold name="timeline">
        <ProjectDetails state={state} tick={tick} />
      </Fold>
    </div>
  );
}
