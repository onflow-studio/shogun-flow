import { useEffect, useState } from "react";
import { ago, get, issueRef, link, post, scoped, tokens, useNow, type FinishedRun, type SetupStep, type SetupView, type State, type TokenStats, type TouchStats } from "./api.ts";
import { Button, Empty, Section, StatusDot } from "./ui.tsx";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Touches per merged pull request: one decimal, none when it is a whole number. */
function ratio(s: TouchStats): string {
  if (!s.merged) return "–";
  const r = s.touches / s.merged;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function Stat({ stats }: { stats: TouchStats }) {
  return (
    <div className="flex-1 bg-surface px-4 py-3">
      <div className="text-12 text-muted">last {stats.days} days</div>
      <div className={`mt-1 text-20 font-semibold ${stats.merged ? "text-text" : "text-dim"}`}>{ratio(stats)}</div>
      <div className="mt-1 text-12 text-dim">{stats.merged ? `${plural(stats.merged, "merged pull request", "merged pull requests")} · ${plural(stats.touches, "touch", "touches")}` : "no merged pull request"}</div>
    </div>
  );
}

function TokenStat({ stats }: { stats: TokenStats }) {
  const per = (n: number) => tokens(n / stats.merged);
  return (
    <div className="flex-1 bg-surface px-4 py-3">
      <div className="text-12 text-muted">last {stats.days} days</div>
      <div className={`mt-1 text-20 font-semibold ${stats.merged ? "text-text" : "text-dim"}`}>{stats.merged ? `${per(stats.input)} in · ${per(stats.output)} out` : "–"}</div>
      <div className="mt-1 text-12 text-dim">{stats.merged ? `cache ${per(stats.cacheRead)} read · ${per(stats.cacheWrite)} written · ${plural(stats.merged, "merged pull request", "merged pull requests")}` : "no merged pull request"}</div>
    </div>
  );
}

function prState(run: FinishedRun): string {
  return run.merged_at ? "merged" : run.pr_closed_at ? "closed" : run.outcome === "ready" ? "open" : "";
}

function FinishedRow({ run, now }: { run: FinishedRun; now: number }) {
  return (
    <div className="row cursor-default">
      <StatusDot status={run.status} />
      <span className="min-w-12 flex-none text-muted">{issueRef(run.issue)}</span>
      <a className="verbatim min-w-0 flex-1 truncate text-muted no-underline" href={link(`/runs/${run.id}`)}>
        {run.title}
      </a>
      <span className="w-32 flex-none truncate text-right text-12 text-muted max-md:w-auto">
        {run.pr ? (
          <>
            <a href={run.url.replace(/\/issues\/\d+$/, `/pull/${run.pr}`)} target="_blank" rel="noreferrer">
              pr {run.pr}
            </a>
            <span className={`max-md:hidden ${run.merged_at ? "text-accent" : "text-dim"}`}> {prState(run)}</span>
          </>
        ) : (
          <span className="text-dim">no pr</span>
        )}
      </span>
      <span
        className={`w-28 flex-none text-right text-12 max-md:hidden ${run.tokens_in + run.tokens_out ? "text-muted" : "text-dim"}`}
        title={`cache ${tokens(run.tokens_cache_read)} read · ${tokens(run.tokens_cache_write)} written`}
      >
        {run.tokens_in + run.tokens_out ? `${tokens(run.tokens_in)} in · ${tokens(run.tokens_out)} out` : "no tokens"}
      </span>
      <span className={`w-24 flex-none text-right text-12 ${run.touches ? "text-text" : "text-dim"}`}>{plural(run.touches, "touch", "touches")}</span>
      <span className="w-16 flex-none text-right text-11 text-dim max-md:hidden">{ago(run.ended_at ?? run.started_at, now)} ago</span>
    </div>
  );
}

/** Each step's name on the board: what it is about, not a command. */
const STEP_NAMES: Record<SetupStep["key"], string> = {
  checks: "What it needs",
  permissions: "How agents may act",
  tracker: "Where issues come from",
  issue: "A first issue",
  "dry-run": "Look at the dry run",
  live: "Go live",
  phone: "Phone notifications",
};

function StepMark({ state }: { state: SetupStep["state"] }) {
  if (state === "done")
    return (
      <svg aria-label="done" viewBox="0 0 12 12" className="size-3 flex-none" fill="none" stroke="var(--color-accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 6.5 L5 9.2 L10 3" />
      </svg>
    );
  return <span className="dot mx-0.5" aria-label={state} style={state === "failing" ? { background: "var(--color-danger)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />;
}

function StepRow({ step, next }: { step: SetupStep; next: boolean }) {
  const done = step.state === "done";
  return (
    <a href={link(step.href)} className={`flex items-center gap-4 border-b border-border px-6 py-4 no-underline transition-colors duration-80 last:border-b-0 hover:bg-raised max-md:px-4 ${next ? "bg-raised" : ""}`}>
      <span className="flex w-3 flex-none justify-center">
        <StepMark state={step.state} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-15 font-medium normal-case ${done ? "text-muted" : "text-text"}`}>
          {STEP_NAMES[step.key]}
          {step.optional && <span className="ml-2 inline-block whitespace-nowrap rounded-[2px] border border-border px-1.5 align-middle text-11 font-normal lowercase text-dim">optional</span>}
        </span>
        <span className="verbatim mt-1 block text-13 text-muted">{step.detail}</span>
      </span>
      <span className={`flex-none text-12 ${next ? "text-accent" : "text-muted"}`}>{step.state === "failing" ? "fix →" : done ? "→" : "open →"}</span>
    </a>
  );
}

/** The getting-started list at the top of a project's home, until every step that counts is done or it is hidden. */
function GetStarted({ state }: { state: State }) {
  const [view, setView] = useState<SetupView | null>(null);
  const queue = state.plan ? state.plan.start.length + state.plan.waiting.length : 0;
  useEffect(() => {
    let alive = true;
    get<SetupView>(scoped("/setup"))
      .then((v) => alive && setView(v))
      .catch(() => alive && setView(null));
    return () => {
      alive = false;
    };
  }, [state.project, state.mode, state.settings.permissions, queue, state.runs.length, state.recent.length]);

  if (!view || view.dismissed) return null;
  const counted = view.steps.filter((s) => !s.optional);
  // It stays until every step that counts is done: a project with merged runs that never went live still has one to go.
  if (counted.every((s) => s.state === "done")) return null;
  const done = counted.filter((s) => s.state === "done").length;
  const next = view.steps.find((s) => !s.optional && s.state !== "done");
  const hide = () =>
    post<SetupView>(scoped("/setup"), { dismissed: true })
      .then(setView)
      .catch(() => setView({ ...view, dismissed: true }));

  return (
    <section className="mt-4 mb-6 overflow-hidden rounded-[4px] border border-border bg-surface max-md:mt-0 max-md:rounded-none max-md:border-x-0">
      <header className="flex items-start justify-between gap-4 border-b border-border bg-raised px-6 py-5 max-md:px-4">
        <div className="min-w-0">
          <h2 className="text-20 font-semibold normal-case">Get started</h2>
          <p className="mt-1 text-13 text-muted">
            {done} of {counted.length} done{next && <> · next, {STEP_NAMES[next.key].toLowerCase()}</>}
          </p>
        </div>
        <Button variant="ghost" onClick={hide} className="flex-none">
          hide
        </Button>
      </header>
      {view.steps.map((s) => (
        <StepRow key={s.key} step={s} next={s === next} />
      ))}
    </section>
  );
}

export function Home({ state }: { state: State }) {
  const now = useNow(10_000);
  const needs = state.cards.length;
  const merged = state.touches.some((s) => s.merged > 0);

  return (
    <div className="mx-auto max-w-[960px]">
      <GetStarted state={state} />
      <Section title="your touches per merged pull request">
        <div className="flex gap-px border-b border-border bg-border">
          {state.touches.map((s) => (
            <Stat key={s.days} stats={s} />
          ))}
        </div>
        {!merged && <div className="px-4 py-3 text-12 text-dim">when a pull request from a run is merged, how often you had to step in for it shows up here. fewer is better.</div>}
      </Section>

      <Section title="tokens per merged pull request">
        <div className="flex gap-px border-b border-border bg-border">
          {state.tokens.map((s) => (
            <TokenStat key={s.days} stats={s} />
          ))}
        </div>
      </Section>

      <Section title="needs you">
        {needs ? (
          <a href={link("/inbox")} className="row no-underline">
            <span className="dot" style={{ background: "var(--color-signal)" }} />
            <span className="flex-1 font-medium text-signal">{plural(needs, "card needs you", "cards need you")}</span>
            <span className="text-12 text-muted">open the inbox</span>
          </a>
        ) : (
          <a href={link("/inbox")} className="row no-underline">
            <span className="dot" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
            <span className="flex-1 text-muted">0 need you</span>
            <span className="text-12 text-dim">{state.runs.length ? `${state.runs.length} working` : "nothing running"}</span>
          </a>
        )}
      </Section>

      <Section title="latest finished runs">
        {state.recent.length ? state.recent.slice(0, 10).map((r) => <FinishedRow key={r.id} run={r} now={now} />) : <Empty title="no finished run yet" hint="runs show up here with their pull request and how often you stepped in" />}
      </Section>
    </div>
  );
}
