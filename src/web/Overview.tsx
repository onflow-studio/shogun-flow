import { ago, issueRef, link, tokens, useNow, type Overview as Data, type ProjectRow, type Usage } from "./api.ts";
import { StoppedRow, Strip } from "./Home.tsx";
import { STAGES } from "./route.ts";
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

/** A project: its figures, its own small strip (a stage opens the project's page for it), and what needs the owner there. The row opens its home. */
function Row({ row, now }: { row: ProjectRow; now: number }) {
  const live = row.mode === "live";
  const home = link("/home", row.project);
  const { needs, stopped, first } = row.pipeline;
  return (
    <div
      className="cursor-pointer border-b border-border hover:bg-[color-mix(in_srgb,var(--color-raised)_50%,transparent)]"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("a")) location.hash = home;
      }}
    >
      <div className="flex items-center gap-4 px-3 py-2 max-md:flex-wrap max-md:gap-y-0">
        <a href={home} className="min-w-0 flex-1 no-underline max-md:basis-full">
          <ProjectName project={row.project} className="text-text" />
        </a>
        <span className={`w-20 flex-none text-right text-12 max-md:w-auto max-md:text-left ${needs ? "font-medium text-signal" : "text-dim"}`}>{needs} need you</span>
        <span className={`w-20 flex-none text-right text-12 max-md:w-auto ${stopped ? "text-warning" : "text-dim"}`}>{stopped} stopped</span>
        <span className={`w-24 flex-none text-right text-12 max-md:w-auto ${row.runs ? "text-accent" : "text-dim"}`}>{row.runs} working</span>
        <span className={`w-24 flex-none text-right text-12 max-md:w-auto ${row.held ? "text-warning" : row.queue ? "text-muted" : "text-dim"}`} title={row.held ?? undefined}>
          {row.queue} queued
        </span>
        <span className={`w-28 flex-none text-right text-12 max-md:w-auto ${row.touches.merged ? "text-muted" : "text-dim"}`} title={`last ${row.touches.days} days: ${plural(row.touches.merged, "merged pull request", "merged pull requests")}, ${plural(row.touches.touches, "touch", "touches")}`}>
          {perPr(row)} per pr
        </span>
        <span className={`w-20 flex-none text-right text-12 max-md:ml-auto ${live && row.started ? "text-accent" : "text-warning"}`}>{!row.started ? "setting up" : live ? "live" : "off"}</span>
      </div>
      <div className="px-3 pb-2">
        <Strip small stages={row.pipeline.stages} href={(key) => link(STAGES[key].page, row.project)} />
      </div>
      {first && (
        <a href={link(first.page, row.project)} className="flex items-center gap-3 px-3 pb-2 text-12 no-underline">
          <span className="dot" style={{ background: "var(--color-signal)" }} />
          <span className="w-16 flex-none text-signal">{first.label}</span>
          {first.issue && <span className="flex-none text-muted">{issueRef(first.issue)}</span>}
          <span className="verbatim min-w-0 flex-1 truncate text-text">{first.detail}</span>
          <span className="flex-none text-11 text-dim">{needs > 1 ? `and ${needs - 1} more · ` : ""}{ago(first.at, now)} ago</span>
        </a>
      )}
    </div>
  );
}

export function Overview({ data }: { data: Data }) {
  const now = useNow(10_000);
  const { cards, machine, pipeline } = data;
  const capFull = data.live >= data.maxAgents;
  const stopped = data.projects.flatMap((row) => row.pipeline.stoppedItems.map((item) => ({ project: row.project, item })));

  return (
    <div className="mx-auto max-w-[960px]">
      <h1 className={`px-3 pt-6 pb-5 text-20 font-semibold ${pipeline.needs || pipeline.stopped ? "text-text" : "text-muted"}`}>{pipeline.headline}</h1>

      <Section title="all projects">
        <div className="flex gap-px border-b border-border bg-border max-md:flex-wrap">
          <a href="#/inbox" className="min-w-0 flex-1 bg-surface px-4 py-3 no-underline hover:bg-raised">
            <div className="text-12 text-muted">needs you</div>
            <div className={`mt-1 text-20 font-semibold ${pipeline.needs ? "text-signal" : "text-dim"}`}>{pipeline.needs}</div>
            <div className="mt-1 truncate text-12 text-dim">{cards.length ? `${plural(cards.length, "card", "cards")} in the inbox` : "no card open"}</div>
          </a>
          <div className="min-w-0 flex-1 bg-surface px-4 py-3">
            <div className="text-12 text-muted">stopped</div>
            <div className={`mt-1 text-20 font-semibold ${pipeline.stopped ? "text-warning" : "text-dim"}`}>{pipeline.stopped}</div>
            <div className="mt-1 truncate text-12 text-dim">{pipeline.stopped ? "each listed below, with why" : "everything started is moving"}</div>
          </div>
        </div>
        <Strip stages={pipeline.stages} />
      </Section>

      {stopped.length > 0 && (
        <Section title="stopped" right={<span className="text-12 font-medium text-warning">{stopped.length}</span>}>
          {stopped.map(({ project, item }, i) => (
            <StoppedRow key={i} item={item} project={project} now={now} />
          ))}
        </Section>
      )}

      <Section title="projects" right={<span className="text-11 text-dim max-md:hidden">touches per merged pull request, last 30 days</span>}>
        {data.projects.length ? data.projects.map((row) => <Row key={row.project} row={row} now={now} />) : <Empty title="no project is served" />}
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
