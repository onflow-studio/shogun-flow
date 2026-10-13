import { type CSSProperties } from "react";
import { link, type HomeSentence, type Overview as Data, type ProjectRow, type StageSummary } from "./api.ts";
import { activityLink } from "./Activity.tsx";
import { useExplain } from "./Explain.tsx";
import { countColor, Headline, HeldLine, MergedWindow, NextRow, RecentRow, StagePane, stageFacts, StoppedRow } from "./Home.tsx";
import { TOUCH } from "./define.ts";
import { loadBar, STAGE_ORB } from "./hues.ts";
import { railNames } from "./rail.ts";
import { STAGES } from "./route.ts";
import { Ago, Empty, Fold, Orb, PanelEdge, ProjectName, Section, usePanelWidth } from "./ui.tsx";
import { digestLabel } from "../digest.ts";
import { pulseOf } from "./Floor.tsx";
import { AgentsFeed } from "./AgentsFeed.tsx";
import { HomeChart } from "./Chart.tsx";
import { Graphs } from "./Graphs.tsx";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const status = (row: ProjectRow) => (!row.started ? "setting up" : row.mode === "live" ? "live" : "off");
/** The page a project's stage opens: merged its merges on Activity, the others the stage's own page. */
const stageLink = (key: StageSummary["key"], project: string | null) => (key === "merged" ? activityLink(project, "merges") : project ? link(STAGES[key].page, project) : undefined);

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

/** Touches per merged pull request: one decimal, none when it is a whole number. */
function ratio({ merged, touches }: { merged: number; touches: number }): string {
  if (!merged) return "–";
  const r = touches / merged;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

const touchesText = (t: { days: number; merged: number; touches: number }) =>
  `your touches per merged pull request, last ${t.days} days: ${plural(t.merged, "merged pull request", "merged pull requests")}, ${plural(t.touches, "touch", "touches")}. ${TOUCH}`;

/** A figure in the head row, beside the stages: its name, its number, a line under it. */
function HeadFigure({ name, value, line, className, title, href }: { name: string; value: string | number; line: string; className: string; title: string; href?: string }) {
  const body = (
    <>
      <div className="text-12 text-muted">{name}</div>
      <div className={`mt-1 text-20 font-semibold ${className}`}>{value}</div>
      <div className="mt-1 text-12 text-muted">{line}</div>
    </>
  );
  const cls = "block bg-surface px-page py-3 no-underline";
  return href ? (
    <a href={href} className={`${cls} hover:bg-raised`} title={title} data-figure={name}>
      {body}
    </a>
  ) : (
    <div className={cls} title={title} data-figure={name}>
      {body}
    </div>
  );
}

/**
 * The overview's one table of projects: the all-projects strip on top, as on Home, with the totals of what needs the
 * owner, what has stopped and the touches per merged pull request beside it; under each column every project's own,
 * in the owner's order, named in full by its short name. A stage cell opens that project's page for the stage. On a
 * phone it scrolls sideways with the names pinned.
 */
export function StageGrid({ stages, projects, inInbox, needs, stopped }: { stages: StageSummary[]; projects: ProjectRow[]; inInbox(project: string): number; needs: number; stopped: number }) {
  const columns = `max-content repeat(${stages.length}, minmax(7.5rem, 1fr)) repeat(3, minmax(6.5rem, auto)) max-content`;
  const pinned = "sticky left-0 z-10 bg-surface";
  const head = "sticky top-0 z-20 grid bg-surface";
  const names = railNames(projects.map((r) => r.project));
  const cards = projects.reduce((n, r) => n + inInbox(r.project), 0);
  const days = projects[0]?.touches.days ?? 30;
  const touches = projects.reduce((t, r) => ({ days, merged: t.merged + r.touches.merged, touches: t.touches + r.touches.touches }), { days, merged: 0, touches: 0 });
  const cell = "flex items-center justify-end bg-surface px-page py-1.5 text-12 no-underline";
  return (
    // Scrolls both ways inside its own box, so the head row stays on top (sticky) as the rows go under it.
    <div className="isolate max-h-[70dvh] overflow-auto overscroll-contain border-b border-border" data-grid>
      <div className="grid min-w-min gap-px bg-border" style={{ gridTemplateColumns: columns }}>
        <div className="sticky top-0 left-0 z-30 flex items-end bg-surface px-page py-3 text-12 text-muted" data-head>all projects</div>
        {stages.map((s) => (
          // On a phone the head keeps the name and the count, so it stays short while it sticks; the popover says the rest.
          <div key={s.key} className={`${head} max-md:[&_[data-detail]]:hidden`} data-head>
            <StagePane s={s} href={stageLink(s.key, null)} />
          </div>
        ))}
        <div className={head} data-head>
          <HeadFigure name="needs you" value={needs} line={cards ? `${plural(cards, "card", "cards")} in the inbox` : "no card open"} className={needs ? "pulse-signal text-signal" : "text-muted"} title="open cards and pull requests handed over to you, in every project" href="#/inbox" />
        </div>
        <div className={head} data-head>
          <HeadFigure name="stopped" value={stopped} line={stopped ? "each listed below" : "all moving"} className={stopped ? "text-warning" : "text-muted"} title="what quietly stopped moving, in every project" />
        </div>
        <div className={head} data-head>
          <HeadFigure name="per pr" value={ratio(touches)} line={`touches, ${days} days`} className="text-muted" title={touchesText(touches)} />
        </div>
        <div className={head} data-head />
        {projects.map((row) => {
          const inbox = inInbox(row.project);
          const { needs, stopped } = row.pipeline;
          return (
            <div key={row.project} className="contents" data-grid-row={row.project}>
              <a href={link("/timeline", row.project)} className={`${pinned} flex items-center px-page py-1.5 no-underline hover:bg-raised`} title={row.project}>
                <ProjectName project={row.project} name={names.get(row.project)} className="text-12 text-text" />
              </a>
              {stages.map(({ key }) => (
                <GridCell key={key} s={row.pipeline.stages.find((x) => x.key === key)} stage={key} href={stageLink(key, row.project)!} />
              ))}
              <a href={`#/inbox?project=${encodeURIComponent(row.project)}`} className={`${cell} hover:bg-raised ${needs ? "font-medium text-signal" : "text-muted"}`} title="open cards and pull requests handed over to you" data-col="needs">
                {needs}
              </a>
              <a href={link("/timeline", row.project)} className={`${cell} hover:bg-raised ${stopped ? "text-warning" : "text-muted"}`} title="what quietly stopped moving: listed under its timeline with why" data-col="stopped">
                {stopped}
              </a>
              <span className={`${cell} text-muted`} title={touchesText(row.touches)} data-col="per-pr">
                {ratio(row.touches)}
              </span>
              <span className="flex items-center justify-end gap-2 bg-surface px-page py-1.5 text-12" title={inbox ? `${plural(inbox, "card", "cards")} in the inbox` : undefined}>
                {inbox > 0 && <span className="dot glow-signal" aria-label={`${plural(inbox, "card", "cards")} in the inbox`} style={{ background: "var(--color-signal)" }} data-inbox />}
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

/**
 * Home's one sentence at 20: `Moving` in the slowly moving light, `Stalled: <reason>` in `--warning`, and `N questions
 * for you` in `--signal`, breathing, as a link to the inbox. The words are the server's.
 */
export function Sentence({ sentence }: { sentence: HomeSentence }) {
  if (sentence.kind === "questions")
    return (
      <h1 className="sentence" data-sentence={sentence.kind}>
        <a href="#/inbox" className="pulse-signal text-signal no-underline hover:underline">{sentence.text}</a>
      </h1>
    );
  return (
    <h1 className={`sentence ${sentence.kind === "moving" ? "" : "text-warning"}`} data-sentence={sentence.kind}>
      {sentence.kind === "moving" ? <span className="flow-text">{sentence.text}</span> : sentence.text}
    </h1>
  );
}

export { pulseOf } from "./Floor.tsx";

/** One project on Home: its pulse, its name, what it is doing in a few words, and when it last worked. It opens its timeline. */
export function PulseRow({ row, name, now }: { row: ProjectRow; name: string; now?: number }) {
  const pulse = pulseOf(row);
  const last = row.pulse.lastActivity;
  return (
    <a href={link(row.started ? "/timeline" : "/setup", row.project)} className="row gap-3 py-1.5 no-underline" data-pulse={pulse.label} title={row.project}>
      <span className={`dot ${pulse.live ? "glow" : ""}`} role="img" aria-label={pulse.label} style={{ ...(pulse.ring ? { boxShadow: `inset 0 0 0 1px ${pulse.hue}` } : { background: pulse.hue }), ["--hue" as string]: pulse.hue } as CSSProperties} />
      <ProjectName project={row.project} name={name} className="w-40 flex-none text-13 text-text max-md:w-auto" />
      <span className="min-w-0 flex-1 truncate text-13" data-doing>{row.pulse.doing}</span>
      <span className="flex-none text-right text-11 text-muted" data-last>{last != null ? <><Ago ts={last} now={now} /> ago</> : "nothing yet"}</span>
    </a>
  );
}

/**
 * Home: one sentence, then the org chart (the owner, a node per project, the roles under each) with the feed of what
 * the agents are doing beside it. The tables, what has stopped, recent and next, and the machine wait behind `more`.
 */
/** The feed column's range when dragged; untouched, it is `clamp(340px, 24vw, 460px)`, which `FEED_DEFAULT` stands in for on the keys. */
const FEED_BOUNDS = { min: 300, max: 720 };
const FEED_DEFAULT = 420;

/**
 * The latest digest (`src/digest.ts`) under the sentence, folded: "this morning's digest", its lines, a line
 * about a card a link to it. Written at the machine's digest times; absent before the first.
 */
export function DigestFold({ digest, now = Date.now(), open = false }: { digest: NonNullable<Data["digest"]>; now?: number; open?: boolean }) {
  return (
    <div className="px-page" data-digest={digest.at}>
      <Fold name="digest" label={digestLabel(digest.at, now)} open={open}>
        <ol className="measure mt-1 flex flex-col gap-1 text-13" aria-label="the digest">
          {digest.lines.map((l, i) => (
            <li key={i} className={l.href ? "" : "text-text"}>
              {l.href ? (
                <a href={l.href} className={`text-signal no-underline hover:underline ${l.href.startsWith("#/inbox/") ? "verbatim" : ""}`}>{l.text}</a>
              ) : (
                l.text
              )}
            </li>
          ))}
        </ol>
      </Fold>
    </div>
  );
}

export function Overview({ data, tick = 0 }: { data: Data; tick?: number }) {
  const feed = usePanelWidth("feed", FEED_BOUNDS);
  const { cards, pipeline } = data;
  const names = railNames(data.projects.map((r) => r.project));
  // The held line opens the one project holding issues; held in several, each row says how many.
  return (
    <div className="flex h-full max-lg:h-auto max-lg:flex-col" data-home>
      {/* Two panes from `lg`: the sentence, the chart and `more` scroll on the left; the feed stands at the page's full height on the right with a scroll of its own. */}
      <div className="min-w-0 flex-1 lg:overflow-auto">
      <Sentence sentence={data.sentence} />
      {data.digest && <DigestFold digest={data.digest} />}
      <div className="px-page pb-6" data-floor>
        {data.projects.length ? <HomeChart rows={data.projects} names={names} cards={cards} needs={cards.length} /> : <Empty title="no project is served" docs="several-repositories" />}
      </div>

      </div>
      <aside className={`feed-pane relative min-w-0 flex-none border-border px-page py-4 lg:border-l ${feed.width === null ? "lg:w-[clamp(340px,24vw,460px)]" : ""}`} style={feed.width === null ? undefined : { width: feed.width }} aria-label="what the agents are doing" data-feed-width={feed.width ?? "default"}>
        <PanelEdge side="left" label="resize the feed" width={feed.width} fallback={FEED_DEFAULT} bounds={FEED_BOUNDS} onWidth={feed.set} onReset={feed.reset} />
        <AgentsFeed tick={tick} projects={data.projects.map((r) => r.project)} />
      </aside>
    </div>
  );
}

/**
 * Status (`#/status`), the page under Home: everything Home once kept behind `more`. The headline, what is held,
 * every project's stages in one grid, what has stopped, recent, next, and the machine pinned to the bottom.
 */
export function Status({ data, tick = 0 }: { data: Data; tick?: number }) {
  const { cards, pipeline } = data;
  // The held line opens the one project holding issues; held in several, each row says how many.
  const holding = data.projects.filter((row) => row.pipeline.held);
  const heldIn = holding.length === 1 ? holding[0]!.project : null;
  const stopped = data.projects.flatMap((row) => row.pipeline.stoppedItems.map((item) => ({ project: row.project, item })));
  return (
    <div className="flex min-h-full flex-col" data-status>
        <Headline text={pipeline.headline} needs={pipeline.needs} stopped={pipeline.stopped} href={activityLink(null)} />
        <Graphs tick={tick} />
        <HeldLine count={pipeline.held} href={heldIn ? link("/planning", heldIn) : null} />

        <Section title="all projects" right={<MergedWindow stages={pipeline.stages} />}>
          {data.projects.length > 0 && <StageGrid stages={pipeline.stages} projects={data.projects} inInbox={(p) => cards.filter((c) => c.project === p).length} needs={pipeline.needs} stopped={pipeline.stopped} />}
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

        {stopped.length > 0 && (
          <Section title="stopped" right={<span className="text-12 font-medium text-warning" title="what quietly stopped moving, each with why">{stopped.length}</span>}>
            {stopped.map(({ project, item }, i) => (
              <StoppedRow key={i} item={item} project={project} />
            ))}
          </Section>
        )}

        <Section title="recent" right={<a href={activityLink(null)} className="text-12 text-muted">activity</a>}>
          {pipeline.recent.length ? pipeline.recent.map((x, i) => <RecentRow key={i} item={x} project={x.project} />) : <div className="px-page py-3 text-12 text-muted">nothing merged or handed over this week</div>}
        </Section>

        {data.projects.length > 0 && (
          <Section title="next">
            {data.projects.map((row) => (
              <NextRow key={row.project} next={row.pipeline.next} project={row.project} />
            ))}
          </Section>
        )}
        <MachineBar data={data} />
    </div>
  );
}
