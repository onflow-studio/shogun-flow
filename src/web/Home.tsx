import { type CSSProperties, useEffect, useState } from "react";
import { ago, get, issueRef, link, scoped, useNow, type HomeView, type NeedItem, type StageSummary, type State, type StoppedItem } from "./api.ts";
import { stageHue } from "./hues.ts";
import { STAGES } from "./route.ts";
import { Empty, ProjectName, Section } from "./ui.tsx";

/** A stage's count: in its hue when it moves, `--warning` when held, dim when empty. */
const countColor = (s: StageSummary): string => (s.state === "moving" ? stageHue(s.key) : s.state === "held" ? "var(--color-warning)" : "var(--color-dim)");
const Square = ({ s }: { s: StageSummary }) => <span className="inline-block size-2 flex-none" style={{ background: stageHue(s.key) }} />;

const name = (x: { issue: string | null; title: string }) => (
  <>
    {x.issue && <span className="flex-none text-muted">{issueRef(x.issue)}</span>}
    <span className="verbatim min-w-0 truncate">{x.title}</span>
  </>
);

function NeedRow({ item, now }: { item: NeedItem; now: number }) {
  return (
    <a href={link(item.page)} className="row gap-3 py-1.5 no-underline max-md:flex-wrap">
      <span className="dot" style={{ background: "var(--color-signal)" }} />
      <span className="w-20 flex-none text-12 text-signal max-md:w-auto">{item.label}</span>
      <span className="flex min-w-0 flex-1 items-center gap-3">{name(item)}</span>
      <span className="min-w-0 flex-[2] truncate text-12 text-muted max-md:basis-full max-md:pl-5">{item.detail}</span>
      <span className="w-16 flex-none text-right text-11 text-dim max-md:hidden">{ago(item.at, now)} ago</span>
    </a>
  );
}

/** Something that stopped, with its reason in full; on the overview, `project` names it and the row opens that project's page. */
export function StoppedRow({ item, now, project }: { item: StoppedItem; now: number; project?: string }) {
  return (
    <a href={link(item.page, project)} className="row gap-3 py-1.5 no-underline max-md:flex-wrap">
      <span className="dot" style={item.quiet ? { boxShadow: "inset 0 0 0 1px var(--color-dim)" } : { background: "var(--color-warning)" }} />
      {project && <ProjectName project={project} className="flex-none text-12 text-muted" />}
      <span className={`flex min-w-0 flex-1 items-center gap-3 ${item.quiet ? "text-muted" : ""}`}>{name(item)}</span>
      <span className={`min-w-0 flex-[2] text-12 max-md:basis-full max-md:pl-5 ${item.quiet ? "text-dim" : "text-muted"}`}>
        {item.reason}
        {item.quiet && " · nothing to do"}
      </span>
      <span className="w-16 flex-none text-right text-11 text-dim max-md:hidden">{item.since ? `${ago(item.since, now)} ago` : ""}</span>
    </a>
  );
}

/** The stage strip: each stage's count, coloured by its state; `href` names the page a stage opens, if any. `small` is a project's row on the overview. */
export function Strip({ stages, href, small }: { stages: StageSummary[]; href?: (key: StageSummary["key"]) => string; small?: boolean }) {
  return (
    <nav className={`grid gap-px bg-border ${small ? "grid-cols-[repeat(auto-fit,minmax(88px,1fr))]" : "grid-cols-[repeat(auto-fit,minmax(140px,1fr))] border-b border-border"}`} aria-label="stages">
      {stages.map((s) => {
        const body = small ? (
          <>
            <Square s={s} />
            <span className="truncate text-11 text-dim">{STAGES[s.key].name}</span>
            <span className="ml-auto text-12 font-medium" style={{ color: countColor(s) }}>{s.count}</span>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 text-12 text-muted">
              <Square s={s} />
              {STAGES[s.key].name}
            </div>
            <div className="mt-1 text-20 font-semibold" style={{ color: countColor(s) }}>{s.count}</div>
            <div className="mt-1 text-12 break-words text-dim">{s.detail}</div>
          </>
        );
        const moving = s.state === "moving" ? "flow-edge flow-edge-top" : "";
        const className = `bg-surface no-underline ${moving} ${small ? "flex items-center gap-2 px-3 py-1.5" : "block px-4 py-3"}`;
        const style = { "--hue": stageHue(s.key) } as CSSProperties;
        return href ? (
          <a key={s.key} href={href(s.key)} className={`${className} hover:bg-raised`} style={style} title={s.detail} data-stage={s.key}>
            {body}
          </a>
        ) : (
          <div key={s.key} className={className} style={style} title={s.detail} data-stage={s.key}>
            {body}
          </div>
        );
      })}
    </nav>
  );
}

export function Home({ state, tick }: { state: State; tick: number }) {
  const now = useNow(30_000);
  const [view, setView] = useState<HomeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read again when the board changes, and every minute: what has stopped depends on the time.
  const minute = Math.floor(now / 60_000);
  useEffect(() => {
    let alive = true;
    get<HomeView>(scoped("/home"))
      .then((v) => alive && (setView(v), setError(null)))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [state.project, tick, minute]);

  if (!view) return error ? <Empty title="home could not be read" hint={error} /> : <div className="p-6 text-dim">loading</div>;
  const quiet = !view.needs.length && !view.stopped.length;

  return (
    <div className="mx-auto max-w-[960px]">
      <h1 className={`px-3 pt-6 pb-5 text-20 font-semibold ${quiet ? "text-muted" : "text-text"}`}>{view.headline}</h1>

      {!quiet && (
        <>
          <Section title="needs you" right={view.needs.length ? <span className="text-12 font-medium text-signal">{view.needs.length}</span> : undefined}>
            {view.needs.length ? view.needs.map((x, i) => <NeedRow key={i} item={x} now={now} />) : <div className="px-4 py-3 text-12 text-dim">no card open and no pull request waiting for you</div>}
          </Section>
          <Section title="stopped" right={view.stopped.length ? <span className="text-12 font-medium text-warning">{view.stopped.length}</span> : undefined}>
            {view.stopped.length ? view.stopped.map((x, i) => <StoppedRow key={i} item={x} now={now} />) : <div className="px-4 py-3 text-12 text-dim">everything that was started is moving</div>}
          </Section>
        </>
      )}

      <Section title="stages">
        <Strip stages={view.stages} href={(key) => link(STAGES[key].page)} />
      </Section>
    </div>
  );
}
