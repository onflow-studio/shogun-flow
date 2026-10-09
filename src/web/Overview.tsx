import { issueRef, link, projectIndex, type Overview as Data, type ProjectRow, type StageSummary } from "./api.ts";
import type { CSSProperties } from "react";
import { activityLink } from "./Activity.tsx";
import { useExplain } from "./Explain.tsx";
import { countColor, Headline, HeldLine, MergedWindow, NextRow, RecentRow, StagePane, stageFacts, StoppedRow } from "./Home.tsx";
import { TOUCH } from "./define.ts";
import { loadBar, STAGE_ORB } from "./hues.ts";
import { STAGES } from "./route.ts";
import { Ago, Empty, HUES, Orb, ProjectName, Section } from "./ui.tsx";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const status = (row: ProjectRow) => (!row.started ? "setting up" : row.mode === "live" ? "live" : "off");
/** The page a project's stage opens: merged its merges on Activity, the others the stage's own page. */
const stageLink = (key: StageSummary["key"], project: string | null) => (key === "merged" ? activityLink(project, "merges") : project ? link(STAGES[key].page, project) : undefined);

function perPr(row: ProjectRow): string {
  const { merged, touches } = row.touches;
  if (!merged) return "–";
  const r = touches / merged;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** A part of the machine bar: its number on one line, the bar under it (cyan turning to warning as it nears the limit), the limit on hover. */
function Gauge({ label, value, hint, means, warn, ratio }: { label: string; value: string; hint: string; means: string; warn?: boolean; ratio?: number }) {
  const bar = ratio === undefined ? null : loadBar(ratio);
  return (
    <div className="min-w-0 flex-1 px-page py-1.5 max-md:px-2" title={`${means}; ${hint}`} data-gauge={label}>
      <div className="flex min-w-0 items-baseline gap-2 text-12 max-md:text-11">
        <span className="flex-none text-muted max-md:hidden">{label}</span>
        <span className={`truncate font-medium ${warn ? "text-warning" : "text-text"}`}>{value}</span>
        <span className="ml-auto flex-none truncate text-11 text-muted max-lg:hidden">{hint}</span>
      </div>
      <div className="mt-1 h-0.5 bg-border" role={bar ? "meter" : undefined} aria-label={bar ? label : undefined} aria-valuemin={bar ? 0 : undefined} aria-valuemax={bar ? 100 : undefined} aria-valuenow={bar ? parseInt(bar.width) : undefined} data-bar={bar ? label : undefined}>
        {bar && <div className="h-full" style={{ width: bar.width, background: bar.color }} />}
      </div>
    </div>
  );
}

/** The machine, pinned to the bottom of the overview's view across its width: agents out of the cap, load per core, free memory. */
export function MachineBar({ data }: { data: Pick<Data, "live" | "maxAgents" | "machine"> }) {
  const { machine } = data;
  const capFull = data.live >= data.maxAgents;
  return (
    <div className="sticky bottom-0 z-20 mt-auto flex items-stretch divide-x divide-border border-t border-border bg-surface" aria-label="machine" role="region" data-machine>
      <Gauge label="agents" means="runs at work now, over every project, out of the machine's cap" value={`${data.live} of ${data.maxAgents} working`} hint={capFull ? "the cap is reached" : "the cap over every project"} warn={capFull} ratio={data.maxAgents ? data.live / data.maxAgents : 0} />
      {machine && (
        <>
          <Gauge label="load" means="the 1-minute load average per core" value={`${Number(machine.loadPerCore.toFixed(2))} per core`} hint={`starts hold above ${machine.limits.maxLoadPerCore}`} warn={machine.loadPerCore > machine.limits.maxLoadPerCore} ratio={machine.loadPerCore / machine.limits.maxLoadPerCore} />
          <Gauge label="memory" means="free memory, as a share of the total" value={`${percent(machine.freeMemory)} free`} hint={`starts hold below ${percent(machine.limits.minFreeMemory)}`} warn={machine.freeMemory < machine.limits.minFreeMemory} ratio={(1 - machine.freeMemory) / (1 - machine.limits.minFreeMemory)} />
        </>
      )}
      <a href="#/machine" className="flex flex-none items-center px-page text-12 text-muted no-underline hover:text-text max-md:px-2" title="machine settings">
        <span className="max-md:hidden">settings →</span>
        <span className="md:hidden" aria-hidden="true">→</span>
      </a>
    </div>
  );
}

/**
 * The projects × stages grid: the all-projects strip on top, as on Home, and under each of its columns every project's
 * count, in the owner's order; a cell opens that project's page for the stage. On a phone it scrolls sideways with
 * the names pinned.
 */
export function StageGrid({ stages, projects, inInbox }: { stages: StageSummary[]; projects: ProjectRow[]; inInbox(project: string): number }) {
  const columns = `minmax(9rem, 12rem) repeat(${stages.length}, minmax(7.5rem, 1fr)) 7rem`;
  const pinned = "sticky left-0 z-10 bg-surface";
  return (
    <div className="overflow-x-auto border-b border-border" data-grid>
      <div className="grid min-w-min gap-px bg-border" style={{ gridTemplateColumns: columns }}>
        <div className={`${pinned} flex items-end px-page py-3 text-12 text-muted`}>all projects</div>
        {stages.map((s) => (
          <StagePane key={s.key} s={s} href={stageLink(s.key, null)} />
        ))}
        <div className="bg-surface" />
        {projects.map((row) => {
          const cards = inInbox(row.project);
          return (
            <div key={row.project} className="contents" data-grid-row={row.project}>
              <a href={link("/home", row.project)} className={`${pinned} flex min-w-0 items-center px-page py-1.5 no-underline hover:bg-raised`}>
                <ProjectName project={row.project} className="text-12 text-text" />
              </a>
              {stages.map(({ key }) => (
                <GridCell key={key} s={row.pipeline.stages.find((x) => x.key === key)} stage={key} href={stageLink(key, row.project)!} />
              ))}
              <span className="flex items-center justify-end gap-2 bg-surface px-page py-1.5 text-12" title={cards ? `${plural(cards, "card", "cards")} in the inbox` : undefined}>
                {cards > 0 && <span className="dot glow-signal" aria-label={`${plural(cards, "card", "cards")} in the inbox`} style={{ background: "var(--color-signal)" }} data-inbox />}
                <span className={status(row) === "live" ? "text-accent" : "text-warning"}>{status(row)}</span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A project's count in one stage: in the stage's hue with its role's orb while it moves, `--warning` when held, a dim dot at zero. */
function GridCell({ s, stage, href }: { s: StageSummary | undefined; stage: StageSummary["key"]; href: string }) {
  const orb = s?.state === "moving" ? STAGE_ORB[stage] : undefined;
  const explain = useExplain(`stage:${stage}`, stageFacts(s));
  return (
    <a href={href} {...explain.props} className="flex items-center gap-2 bg-surface px-page py-1.5 text-12 no-underline hover:bg-raised" data-cell={stage} data-state={s?.state ?? "empty"}>
      {s?.count ? (
        <span className="font-medium" style={{ color: countColor(s) }}>{s.count}</span>
      ) : (
        <>
          <span className="text-dim" aria-hidden="true">·</span>
          <span className="sr-only">0</span>
        </>
      )}
      {orb && <Orb state={orb} label={`${STAGES[stage].name}: at work`} />}
      {explain.nodes}
    </a>
  );
}

/** A project: its figures and what needs the owner there; its stages are its row in the grid above. The row opens its home. */
function Row({ row }: { row: ProjectRow }) {
  const live = row.mode === "live";
  const home = link("/home", row.project);
  const { needs, stopped, first } = row.pipeline;
  // A project with runs at work carries a thin moving edge in its own hue.
  const working = row.runs > 0;
  return (
    <div
      className={`cursor-pointer border-b border-border ${working ? "flow-edge" : ""} hover:bg-[color-mix(in_srgb,var(--color-raised)_50%,transparent)]`}
      style={working ? ({ "--hue": HUES[projectIndex(row.project) % HUES.length] } as CSSProperties) : undefined}
      data-working={working || undefined}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("a")) location.hash = home;
      }}
    >
      <div className="flex items-center gap-4 px-page py-2 max-md:flex-wrap max-md:gap-y-0">
        <a href={home} className="min-w-0 flex-1 no-underline max-md:basis-full">
          <ProjectName project={row.project} className="text-text" />
        </a>
        <span className={`w-20 flex-none text-right text-12 max-md:w-auto max-md:text-left ${needs ? "font-medium text-signal" : "text-muted"}`} title="open cards and pull requests handed over to you">{needs} need you</span>
        <span className={`w-20 flex-none text-right text-12 max-md:w-auto ${stopped ? "text-warning" : "text-muted"}`} title="what quietly stopped moving: listed on its home with why">{stopped} stopped</span>
        <span className={`w-24 flex-none text-right text-12 max-md:w-auto ${row.runs ? "text-accent" : "text-muted"}`} title="runs at work now">{row.runs} working</span>
        <span className={`w-24 flex-none text-right text-12 max-md:w-auto ${row.held ? "text-warning" : "text-muted"}`} title={row.held ?? "issues queued to build or to plan, not started yet"}>
          {row.queue} queued
        </span>
        <span className={`w-28 flex-none text-right text-12 max-md:w-auto text-muted`} title={`your touches per merged pull request, last ${row.touches.days} days: ${plural(row.touches.merged, "merged pull request", "merged pull requests")}, ${plural(row.touches.touches, "touch", "touches")}. ${TOUCH}`}>
          {perPr(row)} per pr
        </span>
        <span className={`w-20 flex-none text-right text-12 max-md:ml-auto ${live && row.started ? "text-accent" : "text-warning"}`}>{status(row)}</span>
      </div>
      {first && (
        <a href={link(first.page, row.project)} className="flex items-center gap-3 px-page pb-2 text-12 no-underline">
          <span className="dot glow-signal" aria-hidden="true" style={{ background: "var(--color-signal)" }} />
          <span className="w-16 flex-none text-signal">{first.label}</span>
          {first.issue && <span className="flex-none text-muted">{issueRef(first.issue)}</span>}
          <span className="verbatim min-w-0 flex-1 truncate text-text" title={first.detail}>{first.detail}</span>
          <span className="flex-none text-11 text-muted">{needs > 1 ? `and ${needs - 1} more · ` : ""}<Ago ts={first.at} /> ago</span>
        </a>
      )}
    </div>
  );
}

export function Overview({ data }: { data: Data }) {
  const { cards, pipeline } = data;
  // The held line opens the one project holding issues; held in several, each row says how many.
  const holding = data.projects.filter((row) => row.pipeline.held);
  const heldIn = holding.length === 1 ? holding[0]!.project : null;
  const stopped = data.projects.flatMap((row) => row.pipeline.stoppedItems.map((item) => ({ project: row.project, item })));

  return (
    <div className="flex min-h-full flex-col">
      <Headline text={pipeline.headline} needs={pipeline.needs} stopped={pipeline.stopped} href={activityLink(null)} />
      <HeldLine count={pipeline.held} href={heldIn ? link("/planning", heldIn) : null} />

      <Section title="all projects" right={<MergedWindow stages={pipeline.stages} />}>
        <div className="flex gap-px border-b border-border bg-border max-md:flex-wrap">
          <a href="#/inbox" className="min-w-0 flex-1 bg-surface px-page py-3 no-underline hover:bg-raised" title="open cards and pull requests handed over to you, in every project">
            <div className="text-12 text-muted">needs you</div>
            <div className={`mt-1 text-20 font-semibold ${pipeline.needs ? "pulse-signal text-signal" : "text-muted"}`}>{pipeline.needs}</div>
            <div className="mt-1 truncate text-12 text-muted">{cards.length ? `${plural(cards.length, "card", "cards")} in the inbox` : "no card open"}</div>
          </a>
          <div className="min-w-0 flex-1 bg-surface px-page py-3" title="what quietly stopped moving, in every project">
            <div className="text-12 text-muted">stopped</div>
            <div className={`mt-1 text-20 font-semibold ${pipeline.stopped ? "text-warning" : "text-muted"}`}>{pipeline.stopped}</div>
            <div className="mt-1 truncate text-12 text-muted">{pipeline.stopped ? "each listed below, with why" : "everything started is moving"}</div>
          </div>
        </div>
        <StageGrid stages={pipeline.stages} projects={data.projects} inInbox={(p) => cards.filter((c) => c.project === p).length} />
      </Section>

      {stopped.length > 0 && (
        <Section title="stopped" right={<span className="text-12 font-medium text-warning" title="what quietly stopped moving, each with why">{stopped.length}</span>}>
          {stopped.map(({ project, item }, i) => (
            <StoppedRow key={i} item={item} project={project} />
          ))}
        </Section>
      )}

      <Section title="recent">
        {pipeline.recent.length ? pipeline.recent.map((x, i) => <RecentRow key={i} item={x} project={x.project} />) : <div className="px-page py-3 text-12 text-muted">nothing merged or handed over this week</div>}
      </Section>

      {data.projects.length > 0 && (
        <Section title="next">
          {data.projects.map((row) => (
            <NextRow key={row.project} next={row.pipeline.next} project={row.project} />
          ))}
        </Section>
      )}

      <Section title="projects" right={<span className="text-11 text-muted max-md:hidden" title={TOUCH}>touches per merged pull request, last 30 days</span>}>
        {data.projects.length ? data.projects.map((row) => <Row key={row.project} row={row} />) : <Empty title="no project is served" docs="several-repositories" />}
        {data.problems.map((p) => (
          <div key={p.repo} className="row cursor-default text-12">
            <span className="verbatim min-w-0 flex-1 truncate text-muted" title={p.repo}>{p.repo}</span>
            <span className="verbatim truncate text-danger" title={p.error}>{p.error}</span>
          </div>
        ))}
        <a href="#/add" className="row text-12 text-muted no-underline hover:text-muted">
          + add a repository
        </a>
      </Section>

      <MachineBar data={data} />
    </div>
  );
}
