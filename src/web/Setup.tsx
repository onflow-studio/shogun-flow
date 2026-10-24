import { useEffect, useState } from "react";
import { ApiError, get, issueRef, link, post, scoped, type SetupSection, type SetupView, type State } from "./api.ts";
import { IssuesPanel } from "./Issues.tsx";
import { PhonePanel } from "./Machine.tsx";
import { usePoll } from "./poll.ts";
import { type Head, OnOff, Panel, type SectionControls, Settings, TAB_HUES, Unprotected } from "./Settings.tsx";
import { LOCAL_STACK } from "../trust.ts";
import { Button, HUES, Links, Orb } from "./ui.tsx";

type Step = SetupSection["key"] | "start";

/** The setup's steps, in order. */
const STEPS: Step[] = ["checks", "tracker", "agent", "issues", "phone", "start"];

/**
 * Whether a project's setup asks for the phone: only while the machine has none, since the phone is
 * one for every project. Decided when its setup is first read, so setting the phone up there keeps the step.
 */
const withPhone = new Map<string, boolean>();
/** The steps, with the phone's or without it. */
export const setupSteps = (phone: boolean): Step[] => (phone ? STEPS : STEPS.filter((k) => k !== "phone"));
const stepsOf = (project: string): Step[] => setupSteps(withPhone.get(project) !== false);
const NAMES: Record<Step, string> = { checks: "What it needs", tracker: "Where issues come from", agent: "The agent", issues: "Your issues", phone: "Your phone", start: "Start" };
/** Each step's hue, from the role palette; Start takes the moving light. */
const HUE: Record<SetupSection["key"], string> = { checks: TAB_HUES.checks!, tracker: TAB_HUES.tracker!, agent: TAB_HUES.agent!, issues: HUES[3]!, phone: TAB_HUES.phone! };

/** `#3`, `#3 and #7`, `#3, #7 and #9`. */
function refs(ids: string[]): string {
  const r = ids.map(issueRef);
  return r.length < 2 ? (r[0] ?? "") : `${r.slice(0, -1).join(", ")} and ${r.at(-1)}`;
}

/** What starting now would do, in plain words. */
function preview(view: SetupView, readyLabel: string): React.ReactNode {
  const { builds, plans, waiting } = view.preview;
  if (!builds.length && !plans.length)
    return (
      <>
        nothing is ready yet: label an issue <span className="verbatim text-text">{readyLabel}</span> and it starts, or <a href={link(`/setup/step-${STEPS.indexOf("issues") + 1}`)}>pick one in your issues →</a>
      </>
    );
  const what = builds.length ? `picks up ${refs(builds)}${plans.length ? ` and plans ${refs(plans)}` : ""}` : `plans ${refs(plans)}`;
  return `starting now ${what}${waiting ? `; ${waiting} more ${waiting === 1 ? "waits" : "wait"} in the queue` : ""}`;
}

/** The step an address names: `step-3` is the third. Null for none or a step that does not exist. */
function stepOf(id: string | null, steps: Step[]): number | null {
  const n = Number(/^step-(\d+)$/.exec(id ?? "")?.[1]);
  return Number.isInteger(n) && n >= 1 && n <= steps.length ? n - 1 : null;
}

/** The breadcrumb's name for a setup address: `Step 3 · The agent`. */
export function setupStepName(id: string | null, project: string): string {
  const steps = stepsOf(project);
  const i = stepOf(id, steps);
  return i === null ? "Step 1" : `Step ${i + 1} · ${NAMES[steps[i]!]}`;
}

const goTo = (i: number, replace = false) => {
  const to = link(`/setup/step-${i + 1}`);
  if (replace) location.replace(to);
  else location.hash = to;
};

const sectionOf = (view: SetupView | null, key: Step) => (key === "start" ? undefined : view?.sections.find((s) => s.key === key));
/** A step is behind you when it is done, or optional. */
const passed = (view: SetupView | null, key: Step) => {
  const s = sectionOf(view, key);
  return !!s && (s.state === "done" || s.optional);
};

/** The numbered steps across the top, and the light filling up to where you are. */
function Stepper({ steps, view, at, reach, onPick }: { steps: Step[]; view: SetupView | null; at: number; reach: number; onPick(i: number): void }) {
  return (
    <div className="mb-6">
      <ol className="flex items-start gap-2">
        {steps.map((key, i) => {
          const s = sectionOf(view, key);
          const done = key !== "start" && s?.state === "done";
          const failing = s?.state === "failing";
          const current = i === at;
          const hue = key === "start" ? "var(--color-accent)" : HUE[key];
          const style = done ? { background: hue, color: "var(--color-bg)" } : current ? { boxShadow: `inset 0 0 0 2px ${hue}`, color: hue } : failing ? { boxShadow: "inset 0 0 0 1px var(--color-danger)", color: "var(--color-danger)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)", color: "var(--color-muted)" };
          return (
            <li key={key} className="min-w-0 flex-1">
              <button type="button" disabled={i > reach} onClick={() => onPick(i)} className="flex w-full flex-col items-center gap-2 text-center disabled:cursor-default" aria-label={`step ${i + 1}: ${NAMES[key]}${done ? ", done" : failing ? ", failing" : ""}`} aria-current={current ? "step" : undefined}>
                <span className="step-dot" style={style}>
                  {done ? "✓" : i + 1}
                </span>
                <span className={`text-12 normal-case max-md:hidden ${current ? "font-medium" : ""}`} style={{ color: current ? hue : "var(--color-muted)" }}>
                  {key === "start" && current ? <span className="flow-text">{NAMES[key]}</span> : NAMES[key]}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="mt-4 h-0.5 overflow-hidden rounded-full bg-border">
        <div className="flow-bar h-full transition-[width] duration-150" style={{ width: `${(at / (steps.length - 1)) * 100}%` }} />
      </div>
    </div>
  );
}

/** Back at left, what holds you at the middle, next at right: held at the foot of the screen, however long the step. */
export function Nav({ onBack, hint, children }: { onBack: (() => void) | null; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 mt-2 flex flex-wrap items-center gap-3 border-t border-border bg-bg py-3 max-md:px-4">
      {onBack ? (
        <Button variant="ghost" onClick={onBack}>
          ← back
        </Button>
      ) : (
        <span />
      )}
      <span className="min-w-0 flex-1 text-right text-12 text-muted">{hint}</span>
      {children}
    </div>
  );
}

/**
 * A project that was never started: one step at a time (what it needs, the tracker, the agent,
 * the issues, the phone), then Start, which takes it live. Nothing runs until then.
 */
export function Setup({ state, step, onError, onStarted }: { state: State; step: string | null; onError(e: string): void; onStarted(): void }) {
  const [view, setView] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const [moving, setMoving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** The daemon's question before auto-merge goes on with no branch protection. */
  const [unprotectedAsk, setUnprotectedAsk] = useState<string | null>(null);
  /** The daemon's question before going live with a failed sandbox probe. */
  const [sandboxAsk, setSandboxAsk] = useState<string | null>(null);
  const [queued, setQueued] = useState(0);
  const queue = state.plan ? state.plan.start.length + state.plan.waiting.length : 0;

  const fetchView = () =>
    get<SetupView>(scoped("/setup")).then((v) => {
      if (!withPhone.has(state.project)) withPhone.set(state.project, !v.phone.machine);
      return v;
    });
  useEffect(() => {
    let alive = true;
    fetchView()
      .then((v) => {
        if (!alive) return;
        setView(v);
        setFailed(null);
      })
      .catch((e: Error) => alive && setFailed(e.message));
    return () => {
      alive = false;
    };
  }, [state.project, state.mode, state.started, state.settings.permissions, state.plan?.at, queue, bump]);

  const steps = stepsOf(state.project);
  /** How far you may go: every step up to the first one that still needs you. */
  const firstOpen = steps.findIndex((k) => k !== "start" && !passed(view, k));
  const reach = firstOpen === -1 ? steps.length - 1 : firstOpen;
  const asked = stepOf(step, steps);
  // An address without a step, or past where you may go, opens on the first step that still needs you.
  const at = asked === null || (view && asked > reach) ? (view ? reach : 0) : asked;
  useEffect(() => {
    if (view && at !== asked) goTo(at, true);
  }, [view, at, asked]);
  const setAt = (i: number) => goTo(i);
  const key = steps[at]!;
  const back = at > 0 ? () => setAt(at - 1) : null;

  /** This project's urgent cards to the phone, or not: the phone itself is the machine's. */
  const [cards, setCards] = useState(false);
  const setProjectPhone = (on: boolean) => {
    setCards(true);
    post(scoped("/config"), { patch: { notify: { ntfy: { enabled: on } } } })
      .then(() => fetchView())
      .then(setView)
      .catch((e: Error) => onError(e.message))
      .finally(() => setCards(false));
  };

  /** The phone's step saves as it goes: read the setup again, and go on. */
  const nextFromPhone = () => {
    setMoving(true);
    fetchView()
      .then((v) => {
        setView(v);
        setAt(at + 1);
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => setMoving(false));
  };

  /** Saves the step when it has changes, then goes on if it is now behind you. */
  const next = async (c: SectionControls) => {
    if (key === "start" || key === "issues" || key === "phone") return;
    setMoving(true);
    try {
      if (c.dirty(key) && !(await c.save(key))) return;
      const v = await fetchView();
      setView(v);
      if (passed(v, key)) setAt(at + 1);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setMoving(false);
    }
  };

  const start = (sandbox = false) => {
    setStarting(true);
    setStartError(null);
    post<SetupView>(scoped("/setup/start"), sandbox ? { sandbox } : undefined)
      .then((v) => {
        setSandboxAsk(null);
        setView(v);
        location.hash = link("/timeline");
        onStarted();
      })
      .catch((e: Error) => (e instanceof ApiError && e.ask === "sandbox" ? setSandboxAsk(e.message) : e instanceof ApiError ? setStartError(e.message) : onError(e.message)))
      .finally(() => setStarting(false));
  };

  /** The sandbox probe again, now: the daemon reuses the last verdict until something that decides it changed. */
  const probeAgain = () =>
    post<SetupView>(scoped("/setup/probe"))
      .then(setView)
      .catch((e: Error) => onError(e.message));
  // While a probe runs, its verdict is read again every 5 s until it lands; a failed read backs off.
  const probing = !!view?.probe?.running;
  usePoll<SetupView | null>(
    `${state.project}:${probing}`,
    (signal) => (probing ? get<SetupView>(scoped("/setup"), signal) : Promise.resolve(null)),
    {
      every: () => (probing ? 5_000 : null),
      onValue: (v) => v && setView(v),
    },
    [],
  );

  const confirmAutoMerge = (unprotected = false) => {
    setConfirming(true);
    post<SetupView>(scoped("/setup/auto-merge"), { on: true, unprotected })
      .then((v) => {
        setUnprotectedAsk(null);
        setView(v);
      })
      .catch((e: Error) => (e instanceof ApiError && e.ask === "unprotected" ? setUnprotectedAsk(e.message) : onError(e.message)))
      .finally(() => setConfirming(false));
  };

  /** The owner's yes, on this machine, to the local stack the shared config opens. */
  const confirmLocalStack = () => {
    setConfirming(true);
    post<SetupView>(scoped("/setup/local-stack"), { on: true })
      .then(setView)
      .catch((e: Error) => onError(e.message))
      .finally(() => setConfirming(false));
  };

  /** The owner's yes, on this machine, to auto-merge already on with no branch protection. */
  const acknowledgeUnprotected = () => {
    setConfirming(true);
    post<SetupView>(scoped("/setup/unprotected"))
      .then(setView)
      .catch((e: Error) => onError(e.message))
      .finally(() => setConfirming(false));
  };

  const heads: Partial<Record<SetupSection["key"], Head>> = {};
  for (const k of steps) {
    if (k === "start") continue;
    const s = sectionOf(view, k);
    heads[k] = {
      title: (
        <span className="flex flex-wrap items-center gap-x-3">
          <span style={{ color: HUE[k] }}>{NAMES[k]}</span>
          {(k === "phone" || k === "issues") && <span className="inline-block whitespace-nowrap rounded-[2px] border border-border px-1.5 text-11 font-normal lowercase text-muted">optional</span>}
        </span>
      ),
      ...(s
        ? {
            about: (
              <>
                <span className={s.state === "failing" ? "text-danger" : undefined}>{s.detail}</span>
                {s.notes?.length ? (
                  <span className="mt-2 block">
                    <span className="block text-text">how it works differently</span>
                    {s.notes.map((n) => (
                      <span key={n} className="block">
                        · {n}
                      </span>
                    ))}
                  </span>
                ) : null}
                {s.lines?.map((l) => (
                  <span key={l} className="mt-2 block">
                    {l}
                  </span>
                ))}
                {s.warnings?.map((w) => (
                  <span key={w} className="mt-2 block text-warning">
                    <Links text={w} />
                  </span>
                ))}
              </>
            ),
          }
        : {}),
    };
  }
  const blockers = view?.blockers ?? [];

  return (
    <div className="px-6 py-8 max-md:px-0 max-md:py-0">
      <div className="mb-6 max-md:mb-4 max-md:px-4 max-md:pt-5">
        <div className="text-12 text-muted">
          step {at + 1} of {steps.length}
        </div>
        <h1 className="mt-1 text-20 font-semibold normal-case">
          Set up <span className="flow-text verbatim">{state.project}</span>
        </h1>
        <p className="mt-1 text-13 text-muted">one part at a time, then start. nothing runs until you do.</p>
      </div>

      <div className="max-md:px-4">
        <Stepper steps={steps} view={view} at={at} reach={reach} onPick={setAt} />
      </div>

      <div key={key} className="step-in">
        {key === "issues" ? (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4" style={{ "--pinned": "57px" } as React.CSSProperties}>
            <IssuesPanel title={heads.issues!.title} about={heads.issues!.about ?? "what the agents would pick up, and what in it would stall them"} onAudit={(a) => setQueued(a.counts.ready + a.counts.plan)} onChanged={() => setBump((n) => n + 1)} />
            <Nav onBack={back} hint={queued ? undefined : <span className="max-md:hidden">queue issues now, or label them later</span>}>
              <Button variant="primary" onClick={() => setAt(at + 1)}>
                {queued ? "next →" : "skip →"}
              </Button>
            </Nav>
          </div>
        ) : key === "phone" ? (
          <div className="grid gap-4">
            <PhonePanel id="setup-phone" title={heads.phone!.title} about={<>{heads.phone!.about} <span className="block mt-1">set up once on this machine, for every project: the next project you add skips this step.</span></>} onChanged={() => setBump((n) => n + 1)} onError={onError} />
            <Nav onBack={back}>
              <Button variant="primary" disabled={moving} onClick={nextFromPhone}>
                {moving ? "reading" : sectionOf(view, "phone")?.state === "done" ? "next →" : "skip →"}
              </Button>
            </Nav>
          </div>
        ) : key !== "start" ? (
          <Settings
            state={state}
            tab={null}
            onError={onError}
            layout="stacked"
            sections={[key as Exclude<Step, "start" | "issues" | "phone">]}
            heads={heads}
            onSaved={() => setBump((n) => n + 1)}
            footer={(c) => {
              const s = sectionOf(view, key);
              const dirty = c.dirty(key);
              const ok = dirty || passed(view, key);
              const skip = !dirty && s?.optional && s.state !== "done";
              return (
                <Nav onBack={back} hint={!ok ? (s?.state === "failing" ? "fix this to go on" : "finish this step to go on") : dirty ? "your changes are saved as you go on" : undefined}>
                  <Button variant={ok ? "primary" : "secondary"} disabled={!ok || moving || c.saving} onClick={() => void next(c)}>
                    {moving || c.saving ? "saving" : dirty ? "save and next →" : skip ? "skip →" : "next →"}
                  </Button>
                </Nav>
              );
            }}
          />
        ) : (
          <>
            <Panel id="setup-start" title={<span className="flow-text">Start</span>} about="go live: agents start on the issues that are ready, and on each one that becomes ready">
              {!view ? (
                <div className={`px-6 py-4 max-md:px-4 ${failed ? "verbatim text-danger" : "text-muted"}`}>{failed ?? "reading the setup"}</div>
              ) : blockers.length ? (
                <div className="px-6 py-4 max-md:px-4">
                  <div className="text-13 text-muted">before you can start:</div>
                  <ul className="mt-2">
                    {blockers.map((b, i) => (
                      <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-2 last:border-b-0">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="dot" aria-hidden="true" style={{ background: "var(--color-danger)" }} />
                          <span className="verbatim min-w-0 text-text">{b.detail}</span>
                        </span>
                        <Button variant="ghost" onClick={() => setAt(steps.indexOf(b.section))}>
                          {NAMES[b.section].toLowerCase()} ←
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="flex items-start gap-6 px-6 py-6 max-md:px-4">
                  <Orb state={starting ? "connecting" : "breathing"} size={64} label={starting ? "starting" : "ready to start"} />
                  <div className="min-w-0 flex-1">
                  <div className="verbatim text-15 text-text">{preview(view, state.settings.readyLabel)}</div>
                  {view.preview.error && <div className="verbatim mt-1 text-13 text-danger">{view.preview.error}</div>}
                  <div className="mt-4 flex flex-wrap gap-2 text-12">
                    {(view.sections.filter((s) => s.state === "done") ?? []).map((s) => (
                      <span key={s.key} className="rounded-[2px] border px-2 py-0.5" style={{ borderColor: HUE[s.key], color: HUE[s.key] }}>
                        {NAMES[s.key].toLowerCase()} ✓
                      </span>
                    ))}
                  </div>
                  </div>
                </div>
              )}
              <div className="border-t border-border bg-bg px-6 py-3 text-12 text-muted max-md:px-4">{state.settings.permissions === "auto" ? "prompts off" : state.settings.permissions === "ask" ? "prompts on" : "no permission mode chosen"} · up to {state.settings.maxAgents} at once · turn it off any time</div>
              {view?.phone.machine && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-6 py-3 max-md:px-4">
                  <span className="min-w-0 text-13 text-muted">
                    send this project's urgent cards to your phone
                    {!view.phone.on && <span className="text-warning"> · the phone is off for every project</span>} · <a href="#/machine">phone settings →</a>
                  </span>
                  <span className={cards ? "opacity-60" : undefined}>
                    <OnOff label="send this project's urgent cards to your phone" on={view.phone.project} onChange={(on) => !cards && setProjectPhone(on)} />
                  </span>
                </div>
              )}
              {view?.sharedAutoMerge && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-6 py-3 max-md:px-4">
                  <span className="text-13 text-warning">{unprotectedAsk ?? "auto-merge is on in the shared config: turn it on here too? until you do, pull requests wait for you."}</span>
                  <span className="flex flex-wrap gap-2">
                    {unprotectedAsk && (
                      <Button variant="ghost" disabled={confirming} onClick={() => setUnprotectedAsk(null)}>
                        not now
                      </Button>
                    )}
                    <Button variant="secondary" disabled={confirming} onClick={() => confirmAutoMerge(!!unprotectedAsk)}>
                      {confirming ? "turning it on" : unprotectedAsk ? "turn it on anyway" : "turn it on here"}
                    </Button>
                  </span>
                </div>
              )}
              {view?.sharedLocalStack && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-6 py-3 max-md:px-4" data-local-stack>
                  <span className="min-w-0 text-13">
                    <span className="block text-warning">the local stack is on in the shared config: turn it on here too? until you do, runs can't start the app.</span>
                    <span className="mt-1 block leading-relaxed text-muted">{LOCAL_STACK}</span>
                  </span>
                  <Button variant="secondary" disabled={confirming} onClick={confirmLocalStack}>
                    {confirming ? "turning it on" : "turn it on here"}
                  </Button>
                </div>
              )}
              {view?.unprotected && state.settings.autoMerge && <Unprotected acknowledged={view.unprotected.acknowledged} busy={confirming} onAcknowledge={acknowledgeUnprotected} off={{ href: link("/settings/roles") }} />}
              {view?.probe && !sandboxAsk && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-6 py-3 max-md:px-4">
                  <span className={`verbatim min-w-0 text-13 ${view.probe.failed ? "text-warning" : view.probe.proven ? "text-text" : "text-muted"}`}>{view.probe.detail}</span>
                  <Button variant="ghost" disabled={probing} onClick={probeAgain}>
                    {probing ? "probing" : "probe again"}
                  </Button>
                </div>
              )}
              {sandboxAsk && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-6 py-3 max-md:px-4">
                  <span className="verbatim min-w-0 text-13 text-warning">{sandboxAsk}</span>
                  <span className="flex flex-wrap gap-2">
                    <Button variant="ghost" disabled={starting} onClick={() => setSandboxAsk(null)}>
                      not now
                    </Button>
                    <Button variant="secondary" disabled={starting} onClick={() => start(true)}>
                      {starting ? "starting" : "start anyway"}
                    </Button>
                  </span>
                </div>
              )}
              {startError && <div className="verbatim border-t border-border px-6 py-3 text-13 text-danger max-md:px-4">{startError}</div>}
            </Panel>
            <div className="mt-4">
              <Nav onBack={back} hint={blockers.length ? "finish the steps above first" : undefined}>
                <button type="button" disabled={!view || blockers.length > 0 || starting} onClick={() => start()} className={`h-10 rounded-[2px] px-6 text-15 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${view && !blockers.length ? "flow-bar cursor-pointer text-bg" : "cursor-default border border-border text-dim"}`}>
                  {starting ? "starting" : "start →"}
                </button>
              </Nav>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
