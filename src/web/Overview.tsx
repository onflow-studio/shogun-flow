import { type CSSProperties } from "react";
import { link, type HomeSentence, type Overview as Data, type ProjectRow, type StageSummary } from "./api.ts";
import { activityLink } from "./Activity.tsx";
import { useExplain } from "./Explain.tsx";
import { countColor, Headline, HeldLine, MergedWindow, NextRow, RecentRow, StagePane, stageFacts, StoppedRow } from "./Home.tsx";
import { TOUCH } from "./define.ts";
import { loadBar, STAGE_ORB } from "./hues.ts";
import { railNames } from "./rail.ts";
import { STAGES } from "./route.ts";
import { Empty, Fold, Orb, ProjectName, Section } from "./ui.tsx";
import { MACHINE_LIMITS, placesWords } from "../core/dispatcher.ts";
import { digestLabel } from "../digest.ts";
import { inboxView, type InboxItem } from "../inbox.ts";
import { hasTeams, teamsOf } from "../teams.ts";
import { Graphs } from "./Graphs.tsx";
import { Scorecard } from "./Scorecard.tsx";

/** The projects in the owner's order, grouped by team when any project is in one (a group's name null for those in none). */
export function byTeam(projects: ProjectRow[]): { name: string | null; rows: ProjectRow[] }[] {
  const groups = teamsOf(projects.map((r) => r.project), (p) => projects.find((r) => r.project === p)?.team ?? null);
  if (!hasTeams(groups)) return [{ name: null, rows: projects }];
  return groups.map((g) => ({ name: g.name ?? "other", rows: g.projects.map((p) => projects.find((r) => r.project === p)!) }));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const status = (row: ProjectRow) => (!row.started ? "setting up" : row.mode === "live" ? "live" : "off");
/** The page a project's stage opens: merged its merges on Activity, live Done (every project's, or the one's), the others the stage's own page. */
const stageLink = (key: StageSummary["key"], project: string | null) => (key === "merged" ? activityLink(project, "merges") : key === "live" ? link(STAGES.live.page, project) : project ? link(STAGES[key].page, project) : undefined);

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

/** The machine, pinned to the bottom of the overview's view across its width: agents out of the cap, the CPU in use (the load per core where it cannot be read), free memory. */
export function MachineBar({ data }: { data: Pick<Data, "live" | "waiting" | "maxAgents" | "machine"> }) {
  const { machine } = data;
  const working = data.live - (data.waiting ?? 0);
  const capFull = working >= data.maxAgents;
  const maxCpuBusy = machine?.limits.maxCpuBusy ?? MACHINE_LIMITS.maxCpuBusy;
  return (
    <div className="sticky bottom-0 z-20 mt-auto flex items-stretch divide-x divide-border border-t border-border bg-surface" aria-label="machine" role="region" data-machine>
      <Gauge label="agents" means="runs at work now, over every project, out of the machine's cap" value={placesWords(working, data.maxAgents, data.waiting)} hint={capFull ? "the cap is reached" : "the cap over every project"} warn={capFull} ratio={data.maxAgents ? working / data.maxAgents : 0} />
      {machine && (
        <>
          {machine.cpuBusy != null ? (
            <Gauge label="cpu" means="the share of the CPU in use over the last minute" value={`${percent(machine.cpuBusy)} busy`} hint={`starts hold above ${percent(maxCpuBusy)}`} warn={machine.cpuBusy > maxCpuBusy} ratio={machine.cpuBusy / maxCpuBusy} />
          ) : (
          <Gauge label="load" means="the 1-minute load average per core" value={`${Number(machine.loadPerCore.toFixed(2))} per core`} hint={`starts hold above ${machine.limits.maxLoadPerCore}`} warn={machine.loadPerCore > machine.limits.maxLoadPerCore} ratio={machine.loadPerCore / machine.limits.maxLoadPerCore} />
          )}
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
    <div className="isolate max-h-[70dvh] overflow-auto overscroll-x-contain border-b border-border" data-grid>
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
        {byTeam(projects).flatMap((group) => [
          ...(group.name ? [
            <div key={`team ${group.name}`} className="bg-surface px-page pt-3 pb-1 label-caps text-dim" style={{ gridColumn: "1 / -1" }} data-grid-team={group.name}>
              <span className="sticky left-0">{group.name}</span>
            </div>,
          ] : []),
          ...group.rows.map((row) => {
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
          }),
        ])}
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
 * The latest digest (`src/digest.ts`) on the Status page, folded: "this morning's digest", its lines, a line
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

/** A project's dot on Home, by its state: the signal colour when it waits on the owner, cyan while agents work, warning when stopped or off, dim when quiet. */
const DOTS: Record<ProjectRow["pulse"]["state"], { hue: string; ring: boolean; glow: boolean; label: string }> = {
  needs: { hue: "var(--color-signal)", ring: false, glow: true, label: "waits on you" },
  working: { hue: "var(--color-accent)", ring: false, glow: true, label: "working" },
  stopped: { hue: "var(--color-warning)", ring: false, glow: false, label: "stopped" },
  quiet: { hue: "var(--color-dim)", ring: false, glow: false, label: "quiet" },
  off: { hue: "var(--color-warning)", ring: true, glow: false, label: "off" },
  setup: { hue: "var(--color-warning)", ring: true, glow: false, label: "setting up" },
};

/** Home's second line: whether the work moves, how many agents are at it and what shipped in the last day. */
export function workingLine(data: Pick<Data, "projects" | "live" | "sentence" | "working">): { kind: HomeSentence["kind"]; text: string } {
  const shipped = data.projects.reduce((n, r) => n + (r.pulse.shippedToday ?? 0), 0);
  const facts = [data.live ? plural(data.live, "agent at work", "agents at work") : null, shipped ? `${plural(shipped, "change", "changes")} shipped today` : null].filter(Boolean);
  const working = data.working ?? data.sentence;
  if (working.kind === "stalled") return { kind: "stalled", text: working.text };
  if (!facts.length) return { kind: "moving", text: "All quiet: nothing is being worked on" };
  return { kind: "moving", text: `Working · ${facts.join(" · ")}` };
}

/** What waits on the owner, one line each; several of one kind in one project are one line ("6 pull requests ready to merge"). */
export type Need = { key: string; project: string; title: string; detail: string; verb: string; href: string; cards: number };

const GROUPED: Partial<Record<InboxItem["verb"], (n: number) => string>> = {
  MERGE: (n) => `${n} pull requests ready to merge`,
  ANSWER: (n) => `${n} questions`,
  DECIDE: (n) => `${n} decisions`,
  ALLOW: (n) => `${n} permissions to allow`,
  RETRY: (n) => `${n} runs to retry`,
  UNBLOCK: (n) => `${n} issues to unblock`,
  APPLY: (n) => `${n} changes to apply`,
  DO: (n) => `${n} tasks of yours`,
};

export function needsOf(items: InboxItem[]): Need[] {
  const groups = new Map<string, InboxItem[]>();
  for (const i of items) {
    const key = `${i.card.project} ${i.verb}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  return [...groups].map(([key, group]) => {
    const first = group[0]!;
    if (group.length === 1) return { key, project: first.card.project, title: first.title, detail: first.needs, verb: first.verb.toLowerCase(), href: `#/inbox/${first.card.id}`, cards: 1 };
    return { key, project: first.card.project, title: GROUPED[first.verb]?.(group.length) ?? `${group.length} decisions`, detail: group.map((i) => i.title).join(" · "), verb: first.verb.toLowerCase(), href: `#/inbox?project=${encodeURIComponent(first.card.project)}`, cards: group.length };
  });
}

/** One line of what waits on the owner: the project, the work, what is asked; it opens the card, or the project's inbox for several. */
function NeedRow({ need, name }: { need: Need; name: string }) {
  return (
    <a href={need.href} className="row gap-3 py-2 no-underline" data-need={need.cards}>
      <ProjectName project={need.project} name={name} className="w-40 flex-none text-13 text-muted max-md:hidden" />
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-13 text-text ${need.cards === 1 ? "verbatim" : ""}`}>{need.title}</span>
        <span className="verbatim block truncate text-12 text-muted">{need.detail}</span>
      </span>
      <span className="flex-none text-12 font-medium text-signal">{need.verb} ›</span>
    </a>
  );
}

/** One project on Home: its dot, its name and what it is doing in one plain sentence. It opens its timeline. */
function ProjectLine({ row, name }: { row: ProjectRow; name: string }) {
  const dot = DOTS[row.pulse.state ?? "quiet"];
  return (
    <a href={link(row.started ? "/timeline" : "/setup", row.project)} className="row gap-3 py-2 no-underline" data-project-line={dot.label} title={row.project}>
      <span className={`dot ${dot.glow ? "glow" : ""}`} role="img" aria-label={dot.label} style={{ ...(dot.ring ? { boxShadow: `inset 0 0 0 1px ${dot.hue}` } : { background: dot.hue }), ["--hue" as string]: dot.hue } as CSSProperties} />
      <ProjectName project={row.project} name={name} className="w-40 flex-none text-13 text-text max-md:w-28" />
      <span className="verbatim min-w-0 flex-1 truncate text-13 text-muted" data-line>{row.pulse.line ?? row.pulse.doing}</span>
    </a>
  );
}

/**
 * Home answers three things and nothing else: what needs the owner, whether the work moves, and what each project is
 * doing in one plain sentence. The details are a click away: a decision opens in the Inbox, a project its timeline.
 */
export function Overview({ data }: { data: Data; tick?: number }) {
  const names = railNames(data.projects.map((r) => r.project));
  const items = inboxView(data.cards).flatMap((g) => g.items);
  const needs = needsOf(items);
  const working = workingLine(data);
  // What stopped and needs doing, in every live project; what only waits for a place, or for the owner's own hold, is not on Home.
  const stopped = working.kind === "stalled" ? data.projects.flatMap((row) => row.pipeline.stoppedItems.filter((item) => !item.quiet).map((item) => ({ project: row.project, item }))) : [];
  return (
    <div className="mx-auto w-full max-w-[1200px] py-4" data-home>
      <Section title={items.length ? `needs you · ${items.length}` : "needs you"} right={items.length ? <a href="#/inbox" className="text-12 text-muted">inbox</a> : undefined}>
        {needs.length ? needs.map((need) => <NeedRow key={need.key} need={need} name={names.get(need.project) ?? need.project} />) : <div className="px-page py-3 text-13 text-muted" data-needs-none>Nothing needs you.</div>}
      </Section>
      {stopped.length ? (
        // What stopped is never a sentence alone: each line says why, and a stuck one carries its fix.
        <Section title={`stopped · ${stopped.length}`} right={<a href="#/status" className="text-12 text-muted">status</a>}>
          {stopped.map(({ project, item }, i) => (
            <StoppedRow key={i} item={item} project={project} />
          ))}
          <div className="pb-4" />
        </Section>
      ) : (
        <div className={`px-page pb-6 text-15 ${working.kind === "stalled" ? "text-warning" : "text-text"}`} data-working={working.kind}>
          {working.text.startsWith("Working") ? <span className="flow-text">{working.text}</span> : working.text}
        </div>
      )}
      <Section title="projects" right={<a href="#/status" className="text-12 text-muted">status</a>}>
        {data.projects.length ? (
          byTeam(data.projects).map((group) => (
            <div key={group.name ?? ""} data-team={group.name ?? undefined}>
              {group.name && <div className="px-page pt-3 pb-1 label-caps text-dim">{group.name}</div>}
              {group.rows.map((row) => <ProjectLine key={row.project} row={row} name={names.get(row.project) ?? row.project} />)}
            </div>
          ))
        ) : (
          <Empty title="no project is served" docs="several-repositories" />
        )}
      </Section>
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
        {data.digest && <DigestFold digest={data.digest} />}
        <Graphs tick={tick} />
        <Scorecard projects={data.projects.map((row) => row.project)} tick={tick} />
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
