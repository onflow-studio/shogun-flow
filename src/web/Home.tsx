import { type AnimationEvent, type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { get, issueRef, link, post, scoped, type HomeView, type NeedItem, type NextView, type RecentItem, type StageSummary, type State, type StoppedItem, useNow } from "./api.ts";
import { activityLink } from "./Activity.tsx";
import { Explain, useExplain } from "./Explain.tsx";
import { type Heartbeat, heartbeatText } from "./heartbeat.ts";
import { STAGE_ORB, stageHue } from "./hues.ts";
import { FirstIssue } from "./Issues.tsx";
import { STAGES } from "./route.ts";
import { Ago, Button, Empty, Orb, ProjectName, Section, Ticks } from "./ui.tsx";

/** A stage's count: in its hue when it moves, `--warning` when held, dim when empty. */
export const countColor = (s: StageSummary): string => (s.state === "moving" ? stageHue(s.key) : s.state === "held" ? "var(--color-warning)" : "var(--color-muted)");
const Square = ({ s }: { s: StageSummary }) => <span aria-hidden="true" className="inline-block size-2 flex-none" style={{ background: stageHue(s.key) }} />;

/**
 * The headline at 20: when quiet, in the slowly moving light; otherwise the needs-you count in `--signal`, breathing,
 * and the stopped count in `--warning`. The words are the server's. `href` opens what happened: the Activity page.
 */
export function Headline({ text, needs, stopped, href }: { text: string; needs: number; stopped: number; href?: string }) {
  const open = (body: ReactNode) => (href ? <a href={href} aria-label={text} className="text-inherit no-underline hover:underline">{body}</a> : body);
  if (!needs && !stopped) {
    return (
      <h1 className="px-page pt-6 pb-5 text-20 font-semibold">
        {open(<span className="flow-text">{text}</span>)}
      </h1>
    );
  }
  // The first number is what needs you when anything does, the next what has stopped.
  const order = [needs ? "needs" : null, stopped ? "stopped" : null].filter(Boolean);
  let n = 0;
  const parts: ReactNode[] = text.split(/(\d+)/).map((part, i) => {
    if (!/^\d+$/.test(part)) return part;
    const kind = order[n++];
    if (kind === "needs") return <span key={i} className="pulse-signal text-signal" data-count="needs">{part}</span>;
    if (kind === "stopped") return <span key={i} className="text-warning" data-count="stopped">{part}</span>;
    return part;
  });
  return (
    <h1 className="px-page pt-6 pb-5 text-20 font-semibold text-text" title="needs you: open cards and pull requests handed over to you · stopped: what quietly stopped moving, with why">
      {open(parts)}
    </h1>
  );
}

const name = (x: { issue: string | null; title: string }) => (
  <>
    {x.issue && <span className="flex-none text-muted">{issueRef(x.issue)}</span>}
    <span className="verbatim min-w-0 truncate" title={x.title}>{x.title}</span>
  </>
);

function NeedRow({ item, now }: { item: NeedItem; now?: number }) {
  return (
    <a href={link(item.page)} className="row gap-3 py-1.5 no-underline max-md:flex-wrap">
      <span className="dot glow-signal" aria-hidden="true" style={{ background: "var(--color-signal)" }} />
      <span className="w-20 flex-none text-12 text-signal max-md:w-auto">{item.label}</span>
      <span className="flex min-w-0 flex-1 items-center gap-3">{name(item)}</span>
      <span className="min-w-0 flex-[2] truncate text-12 text-muted max-md:basis-full max-md:pl-5" title={item.detail.replaceAll("`", "")}><Ticks text={item.detail} /></span>
      <span className="w-16 flex-none text-right text-11 text-muted max-md:hidden"><Ago ts={item.at} now={now} /> ago</span>
    </a>
  );
}

/**
 * A stuck issue's fix in place: queue the issues it waits for, to build or to plan, through the tracker (an event each).
 * `project` names the project on the overview; `onDone` follows the answer.
 */
export function StuckFix({ ids, plan, project, onDone }: { ids: string[]; plan: boolean; project?: string; onDone?(): void }) {
  const [busy, setBusy] = useState<"ready" | "plan" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refs = ids.map(issueRef).join(", ");
  const act = async (as: "ready" | "plan") => {
    setBusy(as);
    setError(null);
    try {
      await post(scoped("/issues/mark", project ?? undefined), { [as]: ids });
      onDone?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <span className="flex flex-none items-center gap-2" data-fix={ids.join(",")}>
      <Button disabled={!!busy} onClick={() => void act("ready")} title={`queue ${refs} to build: it gets the ready label`}>
        {busy === "ready" ? "queueing…" : `queue ${refs}`}
      </Button>
      {plan && (
        <Button variant="ghost" disabled={!!busy} onClick={() => void act("plan")} title={`queue ${refs} to plan: a planner writes it up first`}>
          {busy === "plan" ? "queueing…" : `plan ${refs}`}
        </Button>
      )}
      {error && <span className="verbatim max-w-[32ch] truncate text-12 text-danger" title={error}>{error}</span>}
    </span>
  );
}

/** Something that stopped, with its reason in full; on the overview, `project` names it and the row opens that project's page. A stuck issue offers its fix beside it. */
export function StoppedRow({ item, now, project }: { item: StoppedItem; now?: number; project?: string }) {
  const body = (
    <>
      <span className="dot" aria-hidden="true" style={item.quiet ? { boxShadow: "inset 0 0 0 1px var(--color-dim)" } : { background: "var(--color-warning)" }} />
      {project && <ProjectName project={project} className="flex-none text-12 text-muted" />}
      <span className={`flex min-w-0 flex-1 items-center gap-3 ${item.quiet ? "text-muted" : ""}`}>{name(item)}</span>
      <span className={`min-w-0 flex-[2] text-12 max-md:basis-full max-md:pl-5 text-muted`}>
        <Ticks text={item.reason} />
        {item.quiet && " · nothing to do"}
      </span>
    </>
  );
  const style = item.quiet ? undefined : { boxShadow: "inset 2px 0 0 color-mix(in srgb, var(--color-warning) 70%, transparent)" };
  const since = <span className="w-16 flex-none text-right text-11 text-muted max-md:hidden">{item.since ? <><Ago ts={item.since} now={now} /> ago</> : ""}</span>;
  if (!item.fix) {
    return (
      <a href={link(item.page, project)} className="row gap-3 py-1.5 no-underline max-md:flex-wrap" style={style}>
        {body}
        {since}
      </a>
    );
  }
  return (
    <div className="row cursor-default gap-3 py-1.5 max-md:flex-wrap" style={style}>
      <a href={link(item.page, project)} className="flex min-w-0 flex-[3] items-center gap-3 text-text no-underline max-md:flex-wrap">
        {body}
      </a>
      <StuckFix ids={item.fix.ids} plan={item.fix.plan} project={project} />
      {since}
    </div>
  );
}

/**
 * What the owner holds on purpose (a project still in setup, a skip label): one quiet line, never counted as stopped.
 * `items` lists the reasons on Home; on the overview only the count is known.
 */
export function HeldLine({ count, items, href }: { count: number; items?: StoppedItem[]; href: string | null }) {
  if (!count) return null;
  const reasons = new Map<string, number>();
  for (const x of items ?? []) reasons.set(x.reason, (reasons.get(x.reason) ?? 0) + 1);
  const why = [...reasons].map(([reason, n]) => `${n} ${reason}`).join(", ");
  const Tag = href ? "a" : "div";
  return (
    <Tag {...(href ? { href } : {})} className="row cursor-default gap-3 py-1.5 text-12 text-muted no-underline" data-held={count}>
      <span className="dot" aria-hidden="true" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
      <span className="min-w-0 flex-1 truncate">
        <Explain kind="held-by-you" facts={items?.map((x) => `${issueRef(x.issue!)} ${x.title}: ${x.reason}`)} focusable={!href}>{`held by you · ${count} ${count === 1 ? "issue" : "issues"}`}</Explain>
        {why && `: ${why}`}
        {" · nothing to do until you let go"}
      </span>
    </Tag>
  );
}

/** A pull request that just merged or was handed over; on the overview, `project` names it. It opens Done or the run. */
export function RecentRow({ item, now, project }: { item: RecentItem; now?: number; project?: string }) {
  const merged = item.kind === "merged";
  return (
    <a href={link(item.page, project)} className="row gap-3 py-1.5 no-underline max-md:flex-wrap" data-recent={item.kind}>
      <span className="dot" aria-hidden="true" style={{ background: stageHue(merged ? "merged" : "ready") }} />
      <span className="w-20 flex-none text-12 text-muted max-md:w-auto">{merged ? "merged" : "handed over"}</span>
      {project && <ProjectName project={project} className="flex-none text-12 text-muted" />}
      <span className="flex min-w-0 flex-1 items-center gap-3">{name(item)}</span>
      {item.pr != null && <span className="flex-none text-12 text-muted">#{item.pr}</span>}
      <span className="w-16 flex-none text-right text-11 text-muted max-md:hidden"><Ago ts={item.at} now={now} /> ago</span>
    </a>
  );
}

/** The label in "label an issue `ready`" is the trigger label: it explains itself. */
const queueLabel = (_: string, before: string) => (before.endsWith("label an issue ") ? ("trigger-label" as const) : undefined);

/** What the next pass would start, or why nothing would; it opens Planning. On the overview, `project` names it. */
export function NextRow({ next, project }: { next: NextView; project?: string }) {
  const refs = next.items.map((x) => `${issueRef(x.issue)}${x.plan ? " (plan)" : ""}`).join(", ");
  return (
    <a href={link("/planning", project)} className="row gap-3 py-1.5 no-underline max-md:flex-wrap" data-next={next.items.length}>
      <span className="dot" aria-hidden="true" style={next.items.length ? { background: stageHue("waiting") } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
      {project && <ProjectName project={project} className="flex-none text-12 text-muted" />}
      <span className={`min-w-0 flex-1 truncate text-12 ${next.items.length ? "text-text" : "text-muted"}`}><Ticks text={next.line} chip={queueLabel} /></span>
      {refs && <span className="verbatim min-w-0 flex-[2] truncate text-12 text-muted" title={next.items.map((x) => `${issueRef(x.issue)} ${x.title}`).join("\n")}>{next.items.length === 1 ? `${refs} ${next.items[0]!.title}` : refs}</span>}
    </a>
  );
}

/**
 * The window the last stage's count covers, for the head of the section its strip is in: `merged this week`, or `live
 * this week` while deploys are followed. Over projects that do and projects that do not, both carry one: `merged and
 * live this week`, or each with its own when they differ.
 */
export function MergedWindow({ stages }: { stages: StageSummary[] }) {
  const named = stages.filter((s) => s.window);
  if (!named.length) return null;
  const text = named.every((s) => s.window === named[0]!.window) ? `${named.map((s) => s.key).join(" and ")} ${named[0]!.window}` : named.map((s) => `${s.key} ${s.window}`).join(" · ");
  return <span className="text-11 text-muted" data-merged-window>{text}</span>;
}

/**
 * The stage strip: each stage's count, coloured by its state; `href` names the page a stage opens, if any. On a phone
 * two across, the last of an odd count (live after merged, or planning off) across both.
 */
export function Strip({ stages, href }: { stages: StageSummary[]; href?: (key: StageSummary["key"]) => string | undefined }) {
  return (
    <nav className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-px border-b border-border bg-border max-md:grid-cols-2 max-md:[&>*:last-child:nth-child(odd)]:col-span-2" aria-label="stages">
      {stages.map((s) => (
        <StagePane key={s.key} s={s} href={href?.(s.key)} />
      ))}
    </nav>
  );
}

/** The facts behind a stage's count: its window, and its line. */
export function stageFacts(s: StageSummary | undefined): string[] {
  if (!s) return [];
  return [s.window, ...s.detail.replaceAll("`", "").split("\n")].filter((x): x is string => !!x && !!x.trim());
}

/**
 * One stage: a hue edge on top (moving while the stage moves), the count in its hue, and, on a stage agents work in,
 * their orb beside it while it moves. Merged, and live, glow green for a moment when the count goes up.
 */
export function StagePane({ s, href }: { s: StageSummary; href?: string }) {
  const moving = s.state === "moving";
  const orb = moving ? STAGE_ORB[s.key] : undefined;
  const previous = useRef(s.count);
  const [glow, setGlow] = useState(false);
  useEffect(() => {
    if ((s.key === "merged" || s.key === "live") && s.count > previous.current) setGlow(true);
    previous.current = s.count;
  }, [s.key, s.count]);

  const body = (
    <>
      <div className="flex items-center gap-2 text-12 text-muted">
        <Square s={s} />
        {STAGES[s.key].name}
      </div>
      <div className="mt-1 flex items-center gap-2">
        <span className="text-20 font-semibold" style={{ color: countColor(s) }}>{s.count}</span>
        {orb && <Orb state={orb} label={`${STAGES[s.key].name}: at work`} />}
      </div>
      {s.detail && <div className="mt-1 text-12 break-words whitespace-pre-line text-muted" data-detail><Ticks text={s.detail} /></div>}
    </>
  );
  // At rest the edge holds still in the hue, faint when the stage is empty; while it moves, the light runs along it.
  const edge = moving ? "flow-edge flow-edge-top" : "";
  const className = `bg-surface no-underline ${edge} ${glow ? "afterglow-merged" : ""} block px-page py-3`;
  const hue = stageHue(s.key);
  const style = {
    "--hue": hue,
    boxShadow: moving ? undefined : `inset 0 2px 0 ${s.state === "empty" ? `color-mix(in srgb, ${hue} 25%, transparent)` : hue}`,
  } as CSSProperties;
  const explain = useExplain(`stage:${s.key}`, stageFacts(s));
  const props = { ...explain.props, className, style, "data-stage": s.key, onAnimationEnd: (e: AnimationEvent<HTMLElement>) => e.animationName === "afterglow-merged" && setGlow(false) };
  return href ? (
    <a href={href} {...props} className={`${className} hover:bg-raised`}>
      {body}
      {explain.nodes}
    </a>
  ) : (
    <div {...props} tabIndex={0}>
      {body}
      {explain.nodes}
    </div>
  );
}

/** The heartbeat, ticking every second: when the daemon last looked at the tracker, when it looks next, and how long it has run. */
function Beat({ beat }: { beat: Heartbeat }) {
  const now = useNow();
  return <span className="text-11 text-muted" title="when the daemon last looked at the tracker for ready issues, when it looks next, and how long it has run" data-heartbeat>{heartbeatText(beat, now)}</span>;
}

/**
 * What a project's timeline keeps behind `more`: the old Home. What needs you, what has stopped and why, the stage
 * strip, recent and next, each a link to its page. Nothing is answered here.
 */
export function ProjectDetails({ state, tick }: { state: State; tick: number }) {
  const [view, setView] = useState<HomeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read again when the board changes, and every minute: what has stopped depends on the time.
  useEffect(() => {
    let alive = true;
    const read = () =>
      get<HomeView>(scoped("/home"))
        .then((v) => alive && (setView(v), setError(null)))
        .catch((e: Error) => alive && setError(e.message));
    read();
    const t = setInterval(read, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [state.project, tick]);

  if (!view) return error ? <Empty title="home could not be read" hint={error} /> : <div className="p-6 text-muted">loading</div>;
  const quiet = !view.needs.length && !view.stopped.length;

  return (
    <div>
      <Headline text={view.headline} needs={view.needs.length} stopped={view.stopped.length} href={activityLink(state.project)} />
      <HeldLine count={view.held.length} items={view.held} href={link("/planning")} />

      {!quiet && (
        <>
          <Section title="needs you" right={view.needs.length ? <a href={link("/inbox")} className="text-12 font-medium text-signal no-underline hover:underline" title="open cards and pull requests handed over to you: the inbox, this project's" aria-label={`${view.needs.length} in the inbox`}>{view.needs.length}</a> : undefined}>
            {view.needs.length ? view.needs.map((x, i) => <NeedRow key={i} item={x} />) : <div className="px-page py-3 text-12 text-muted">no card open and no pull request waiting for you</div>}
          </Section>
          <Section title="stopped" right={view.stopped.length ? <span className="text-12 font-medium text-warning" title="what quietly stopped moving, each with why">{view.stopped.length}</span> : undefined}>
            {view.stopped.length ? view.stopped.map((x, i) => <StoppedRow key={i} item={x} />) : <div className="px-page py-3 text-12 text-muted">everything that was started is moving</div>}
          </Section>
        </>
      )}

      <Section title="stages" right={<MergedWindow stages={view.stages} />}>
        <Strip stages={view.stages} href={(key) => (key === "merged" ? activityLink(state.project, "merges") : link(STAGES[key].page))} />
      </Section>

      <Section title="recent" right={<a href={link("/done")} className="text-12 text-muted">done</a>}>
        {view.recent.length ? view.recent.map((x, i) => <RecentRow key={i} item={x} />) : <div className="px-page py-3 text-12 text-muted">nothing merged or handed over this week</div>}
      </Section>
      <Section title="next" right={<Beat beat={state.heartbeat} />}>
        <NextRow next={view.next} />
        {!view.next.items.length && !view.stages.some((s) => (s.key === "waiting" || s.key === "planning") && s.count > 0) && (
          <div className="pr-(--page-x) pb-3 pl-[calc(var(--page-x)+24px)] text-12 text-muted">
            <FirstIssue />
          </div>
        )}
      </Section>
    </div>
  );
}
