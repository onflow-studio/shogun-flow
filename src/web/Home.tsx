import { ago, issueRef, link, tokens, useNow, type FinishedRun, type State, type TokenStats, type TouchStats } from "./api.ts";
import { Empty, Section, StatusDot } from "./ui.tsx";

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
      <a className="verbatim min-w-0 flex-1 truncate text-muted no-underline" href={link(`/development/${run.id}`)}>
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

export function Home({ state }: { state: State }) {
  const now = useNow(10_000);
  const needs = state.cards.length;
  const merged = state.touches.some((s) => s.merged > 0);

  return (
    <div className="mx-auto max-w-[960px]">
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
