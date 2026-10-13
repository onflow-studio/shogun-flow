import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { get, type IssueAudit, issueRef, link, type PipelineView, post, scoped, type State } from "./api.ts";
import { StuckFix } from "./Home.tsx";
import { IssuesPanel } from "./Issues.tsx";
import { type PlanningRow, planningView } from "./queue.ts";
import { stageHue } from "./hues.ts";
import { Button, DocsLink, LitOrb, Orb, Section, Ticks } from "./ui.tsx";

type As = "ready" | "plan" | "off";

/**
 * What comes next: the issues waiting to start, the ones being planned, then the open issues not
 * queued yet with the audit. Every action goes through `issues/mark`, whose answer is the new audit,
 * so the page follows at once; the pipeline is read again whenever the board's state changes.
 */
export function Planning({ state, focus, onError }: { state: State; focus?: string | null; onError(e: string): void }) {
  const [audit, setAudit] = useState<IssueAudit | null>(null);
  const [pipeline, setPipeline] = useState<PipelineView | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<PipelineView>(scoped("/pipeline"))
      .then(setPipeline)
      .catch(() => {});
  }, [state]);

  // `#/planning/not-queued` (an empty state's "pick one here") lands on the list once it is read.
  const read = !!audit;
  useEffect(() => {
    if (read && focus === "not-queued") document.getElementById("not-queued")?.scrollIntoView({ block: "start" });
  }, [read, focus]);

  const act = async (id: string, as: As, ids = [id]) => {
    setBusy(`${id}:${as}`);
    setError(null);
    try {
      setAudit(await post<IssueAudit>(scoped("/issues/mark"), { [as]: ids }));
      setRefresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
      onError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const unpark = async (issue: string) => {
    setBusy(`${issue}:unpark`);
    setError(null);
    try {
      await post(scoped(`/park/${encodeURIComponent(issue)}/unpark`));
      setRefresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
      onError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const view = audit ? planningView(audit, pipeline, state.runs.map((r) => r.issue), { plan: state.plan, cap: state.settings.maxAgents }) : null;
  const canPlan = !!audit?.canPlan && !!view?.planOn;
  const reading = (
    <div className="flex items-center gap-3 px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">
      <Orb state="searching" label="reading the issues" />
      <span>reading the issues</span>
    </div>
  );

  return (
    <div className="h-full min-h-0 overflow-auto" style={{ "--gutter": "var(--page-x)" } as CSSProperties}>
      <Section title={view ? `waiting · ${view.waiting.length}` : "waiting"} right={<span className="text-11 text-muted max-md:hidden">ready to build and not started yet, each with what holds it</span>}>
        {!view ? reading : !view.waiting.length ? (
          <div className="px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">nothing ready to start: queue an issue to build below · <DocsLink section="what-it-does" /></div>
        ) : (
          <ul>
            {view.waiting.map((r) => (
              <Row key={r.issue} row={r}>
                <WaitingActions row={r} canPlan={canPlan} busy={busy} act={act} onDone={() => setRefresh((n) => n + 1)} />
              </Row>
            ))}
          </ul>
        )}
      </Section>

      <Section title={view?.planOn && view.planning.length ? `planning · ${view.planning.length}` : "planning"} right={<span className="text-11 text-muted max-md:hidden">issues the planner writes up first, its runs, and plans waiting for your decision in the inbox</span>}>
        {!view ? reading : !audit!.canPlan ? (
          <div className="px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">issues from linear cannot be planned yet: the planner works through github</div>
        ) : !view.planOn ? (
          <div className="px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">
            the planner is off: turn it on in <a href={link("/settings/roles")}>settings, roles</a>
          </div>
        ) : !view.planning.length ? (
          <div className="px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">nothing to plan: send a rough issue to the planner below · <DocsLink section="what-it-does" /></div>
        ) : (
          <ul>
            {view.planning.map((r) => (
              <Row key={`${r.issue}:${r.run ?? ""}`} row={r}>
                {r.kind === "queued" && (
                  <>
                    <Button disabled={!!busy} onClick={() => void act(r.issue, "ready")}>
                      {busy === `${r.issue}:ready` ? "moving…" : "build instead"}
                    </Button>
                    <Button variant="ghost" disabled={!!busy} onClick={() => void act(r.issue, "off")}>
                      {busy === `${r.issue}:off` ? "taking off…" : "off the queue"}
                    </Button>
                  </>
                )}
                {r.kind === "run" && r.run && <a href={link(`/development/${r.run}`)} className="text-12">open run</a>}
                {r.kind === "needs" && <a href={link("/inbox")} className="text-12 text-signal">answer in the inbox</a>}
              </Row>
            ))}
          </ul>
        )}
        {error && <div className="verbatim border-t border-border px-[var(--gutter,1.5rem)] py-3 text-13 text-danger max-md:px-4">{error}</div>}
      </Section>

      {state.parks.length > 0 && (
        <Section title={`parked · ${state.parks.length}`} right={<span className="text-11 text-muted max-md:hidden">waiting for something outside the repository; shogun-flow probes hourly and queues them again when it clears</span>}>
          <ul>
            {state.parks.map((park) => (
              <li key={park.issue} className="flex min-h-9 items-center gap-3 border-b border-border px-[var(--gutter,1.5rem)] py-1.5 last:border-b-0 max-md:flex-wrap max-md:gap-y-1 max-md:px-4 max-md:py-2.5" data-park={park.issue}>
                <span className="dot" aria-hidden="true" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span className="verbatim w-12 flex-none text-12 text-muted">{issueRef(park.issue)}</span>
                <span className="verbatim min-w-0 flex-1 truncate text-12 text-muted" title={park.what}>{park.line}</span>
                <Button disabled={busy === `${park.issue}:unpark`} onClick={() => unpark(park.issue)} title="queued to build on the next pass">
                  unpark now
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <IssuesPanel id="not-queued" chrome="section" title="not queued yet" about="the open issues no agent will start, and what in them would stall one" unqueued refresh={refresh} onAudit={setAudit} onError={onError} />
    </div>
  );
}

/** One issue: its mark (the waiting hue, or the planner's orb while it plans), ref, title, why it waits (in `--warning` when held), and what can be done with it. */
function Row({ row: r, children }: { row: PlanningRow; children: React.ReactNode }) {
  const needs = r.kind === "needs";
  return (
    <li className="flex min-h-9 items-center gap-3 border-b border-border px-[var(--gutter,1.5rem)] py-1.5 last:border-b-0 max-md:flex-wrap max-md:gap-y-1 max-md:px-4 max-md:py-2.5">
      {r.kind === "run" ? <LitOrb state="composing" hue={stageHue("planning")} label="planning" /> : <span className="dot" aria-hidden="true" style={{ background: needs ? "var(--color-signal)" : stageHue("waiting") }} />}
      <span className="verbatim w-12 flex-none text-12 text-muted">{issueRef(r.issue)}</span>
      <a href={r.url} target="_blank" rel="noreferrer" className="verbatim min-w-0 flex-1 truncate text-text no-underline max-md:basis-[calc(100%-6rem)]" title={r.title}>
        {r.title}
      </a>
      <span className={`verbatim max-w-[40%] flex-none truncate text-12 max-md:ml-8 max-md:max-w-none max-md:basis-[calc(100%-2rem)] ${needs ? "text-signal" : r.held ? "text-warning" : "text-muted"}`} title={r.why}>
        <Ticks text={r.why} />
      </span>
      <span className="flex flex-none items-center gap-2 max-md:ml-8">{children}</span>
    </li>
  );
}

/** What a waiting row offers: a stuck one its one fix, queueing what it waits for, with the rest under `more`; any other, planning it first or taking it off the queue. */
export function WaitingActions({ row: r, canPlan, busy, act, onDone }: { row: PlanningRow; canPlan: boolean; busy: string | null; act(id: string, as: As, ids?: string[]): Promise<void>; onDone(): void }) {
  return r.stuck ? (
    <>
      <StuckFix ids={r.stuck} plan={false} onDone={onDone} />
      <More
        label={`more for ${issueRef(r.issue)}`}
        disabled={!!busy}
        moving={!!busy?.startsWith(`${r.issue}:`)}
        items={stuckMore(r, canPlan).map((m) => ({ key: m.key, text: m.text, run: () => act(r.issue, m.as, m.ids) }))}
      />
    </>
  ) : (
    <>
      {canPlan && (
        <Button disabled={!!busy} onClick={() => void act(r.issue, "plan")}>
          {busy === `${r.issue}:plan` ? "moving…" : "plan first"}
        </Button>
      )}
      <Button variant="ghost" disabled={!!busy} onClick={() => void act(r.issue, "off")}>
        {busy === `${r.issue}:off` ? "taking off…" : "off the queue"}
      </Button>
    </>
  );
}

/** What a stuck row keeps under `more`, each naming the issue it acts on: planning what it waits for first, planning it first, taking it off the queue. */
export function stuckMore(r: PlanningRow, canPlan: boolean): Array<{ key: string; text: string; as: As; ids?: string[] }> {
  const stuck = r.stuck ?? [];
  return [
    ...(canPlan
      ? [
          { key: "plan-stuck", text: `plan ${stuck.map(issueRef).join(", ")} first`, as: "plan" as As, ids: stuck },
          { key: "plan", text: `plan ${issueRef(r.issue)} first`, as: "plan" as As },
        ]
      : []),
    { key: "off", text: `take ${issueRef(r.issue)} off the queue`, as: "off" as As },
  ];
}

/** Where a menu opens next to its button, in viewport coordinates: below it, or above it when there is less room below than the menu needs and more above. Right edges aligned. */
export function menuPlace(button: { top: number; bottom: number; right: number }, view: { width: number; height: number }, items: number): CSSProperties {
  const right = view.width - button.right;
  const below = view.height - button.bottom;
  return below < 4 + items * 44 + 10 && button.top > below ? { right, bottom: view.height - button.top + 4 } : { right, top: button.bottom + 4 };
}

/** The actions a row keeps out of the way: a `more` button opening a menu, each item naming the issue it acts on. The menu is drawn on the page's body, under the button or above it when there is no room below, so a panel that clips its rows never cuts it off. */
function More({ label, disabled, moving, items }: { label: string; disabled: boolean; moving: boolean; items: Array<{ key: string; text: string; run(): Promise<void> }> }) {
  const [at, setAt] = useState<CSSProperties | null>(null);
  const button = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const open = at !== null;
  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => !!t && (button.current?.contains(t as Node) || menu.current?.contains(t as Node));
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !inside(e.target)) setAt(null);
    };
    const away = () => setAt(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, [open]);
  const toggle = () => {
    if (open || !button.current) return setAt(null);
    setAt(menuPlace(button.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, items.length));
  };
  return (
    <span ref={button}>
      <Button variant="ghost" disabled={disabled} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {moving ? "moving…" : "more"}
      </Button>
      {at &&
        createPortal(
          <span ref={menu} className="menu menu-float" role="menu" style={at}>
            {items.map((i) => (
              <button
                key={i.key}
                type="button"
                role="menuitem"
                onClick={() => {
                  setAt(null);
                  void i.run();
                }}
              >
                {i.text}
              </button>
            ))}
          </span>,
          document.body,
        )}
    </span>
  );
}
