import { ago, link, tokens, useNow, type Overview as Data, type ProjectRow, type Usage } from "./api.ts";
import { Empty, ProjectName, Section } from "./ui.tsx";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const used = (u: Usage) => u.input + u.output + u.cacheRead + u.cacheWrite > 0;

function perPr(row: ProjectRow): string {
  const { merged, touches } = row.touches;
  if (!merged) return "–";
  const r = touches / merged;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function Pane({ label, value, hint, warn }: { label: string; value: string; hint: string; warn?: boolean }) {
  return (
    <div className="min-w-0 flex-1 bg-surface px-4 py-3 max-md:min-w-[40%]">
      <div className="text-12 text-muted">{label}</div>
      <div className={`mt-1 font-medium ${warn ? "text-warning" : "text-text"}`}>{value}</div>
      <div className="mt-1 truncate text-12 text-dim">{hint}</div>
    </div>
  );
}

function Row({ row }: { row: ProjectRow }) {
  const live = row.mode === "live";
  return (
    <a href={link("/home", row.project)} className="row no-underline max-md:flex-wrap max-md:gap-y-0 max-md:py-2">
      <ProjectName project={row.project} className="min-w-0 flex-1 text-text max-md:basis-full" />
      <span className={`w-24 flex-none text-right text-12 max-md:w-auto max-md:text-left ${row.runs ? "text-accent" : "text-dim"}`}>{row.runs} working</span>
      <span className={`w-24 flex-none text-right text-12 max-md:w-auto ${row.held ? "text-warning" : row.queue ? "text-muted" : "text-dim"}`} title={row.held ?? undefined}>
        {row.queue} queued
      </span>
      <span className={`w-32 flex-none text-right text-12 max-md:w-auto ${row.touches.merged ? "text-muted" : "text-dim"}`} title={`last ${row.touches.days} days: ${plural(row.touches.merged, "merged pull request", "merged pull requests")}, ${plural(row.touches.touches, "touch", "touches")}`}>
        {perPr(row)} per pr
      </span>
      <span className={`w-20 flex-none text-right text-12 max-md:ml-auto ${live && row.started ? "text-accent" : "text-warning"}`}>{!row.started ? "setting up" : live ? "live" : "dry run"}</span>
    </a>
  );
}

export function Overview({ data }: { data: Data }) {
  const now = useNow(10_000);
  const { cards, machine } = data;
  const needs = cards.length;
  const capFull = data.live >= data.maxAgents;

  return (
    <div className="mx-auto max-w-[960px]">
      <Section title="needs you">
        <a href="#/inbox" className="row no-underline">
          <span className="dot" style={needs ? { background: "var(--color-signal)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
          <span className={`flex-1 ${needs ? "font-medium text-signal" : "text-muted"}`}>{needs ? plural(needs, "card needs you", "cards need you") : "0 need you"}</span>
          <span className="text-12 text-muted">{needs ? "open the inbox" : data.live ? `${data.live} working` : "nothing running"}</span>
        </a>
        {cards.slice(0, 5).map((card) => (
          <a key={card.id} href={link("/inbox", card.project)} className="row no-underline max-md:flex-wrap max-md:gap-y-0 max-md:py-2">
            <ProjectName project={card.project} className="w-44 flex-none text-12 text-muted max-md:basis-full" />
            <span className="verbatim min-w-0 flex-1 truncate text-text">{card.question.split("\n")[0]}</span>
            <span className="w-12 flex-none text-right text-11 text-dim">{ago(card.ts, now)}</span>
          </a>
        ))}
        {needs > 5 && (
          <a href="#/inbox" className="row text-12 text-muted no-underline">
            and {needs - 5} more
          </a>
        )}
      </Section>

      <Section title="projects" right={<span className="text-11 text-dim max-md:hidden">touches per merged pull request, last 30 days</span>}>
        {data.projects.length ? data.projects.map((row) => <Row key={row.project} row={row} />) : <Empty title="no project is served" />}
        {data.problems.map((p) => (
          <div key={p.repo} className="row cursor-default text-12">
            <span className="verbatim min-w-0 flex-1 truncate text-muted">{p.repo}</span>
            <span className="verbatim truncate text-danger">{p.error}</span>
          </div>
        ))}
        <a href="#/add" className="row text-12 text-dim no-underline hover:text-muted">
          + add a repository
        </a>
      </Section>

      <Section title="machine">
        <div className="flex gap-px border-b border-border bg-border max-md:flex-wrap">
          <Pane label="agents" value={`${data.live} of ${data.maxAgents} working`} hint={capFull ? "the cap is reached" : "the cap over every project"} warn={capFull} />
          {machine && (
            <>
              <Pane label="load" value={`${Number(machine.loadPerCore.toFixed(2))} per core`} hint={`starts hold above ${machine.limits.maxLoadPerCore}`} warn={machine.loadPerCore > machine.limits.maxLoadPerCore} />
              <Pane label="memory" value={`${percent(machine.freeMemory)} free`} hint={`starts hold below ${percent(machine.limits.minFreeMemory)}`} warn={machine.freeMemory < machine.limits.minFreeMemory} />
            </>
          )}
        </div>
      </Section>

      {used(data.tokensToday) && (
        <Section title="tokens today">
          {data.projects
            .filter((row) => used(row.tokensToday))
            .map((row) => (
              <div key={row.project} className="row cursor-default">
                <ProjectName project={row.project} className="min-w-0 flex-1 text-muted" />
                <span className="text-12 text-text">
                  {tokens(row.tokensToday.input)} in · {tokens(row.tokensToday.output)} out
                </span>
                <span className="w-44 flex-none text-right text-12 text-dim max-md:hidden">cache {tokens(row.tokensToday.cacheRead)} read</span>
              </div>
            ))}
          <div className="row cursor-default">
            <span className="flex-1 text-muted">all projects</span>
            <span className="text-12 font-medium text-text">
              {tokens(data.tokensToday.input)} in · {tokens(data.tokensToday.output)} out
            </span>
            <span className="w-44 flex-none text-right text-12 text-dim max-md:hidden">cache {tokens(data.tokensToday.cacheRead)} read</span>
          </div>
        </Section>
      )}
    </div>
  );
}
