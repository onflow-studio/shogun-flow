import { useEffect, useState } from "react";
import { ApiError, get, issueRef, link, post, scoped, type SetupSection, type SetupView, type State } from "./api.ts";
import { type Head, Panel, Settings } from "./Settings.tsx";
import { Button } from "./ui.tsx";

/** The setup's sections, in order, with their numbered titles. */
const TITLES: Record<SetupSection["key"], string> = { checks: "1 · What it needs", tracker: "2 · Where issues come from", agent: "3 · The agent", phone: "4 · Your phone" };
const ORDER: Array<SetupSection["key"]> = ["checks", "tracker", "agent", "phone"];

function Mark({ state }: { state: SetupSection["state"] }) {
  if (state === "done")
    return (
      <svg aria-label="done" viewBox="0 0 12 12" className="size-3 flex-none" fill="none" stroke="var(--color-accent)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 6.5 L5 9.2 L10 3" />
      </svg>
    );
  if (state === "failing") return <span className="dot" aria-label="failing" style={{ background: "var(--color-danger)" }} />;
  return null;
}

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
        nothing is ready yet: label an issue <span className="verbatim text-text">{readyLabel}</span> and it starts
      </>
    );
  const what = builds.length ? `picks up ${refs(builds)}${plans.length ? ` and plans ${refs(plans)}` : ""}` : `plans ${refs(plans)}`;
  return `starting now ${what}${waiting ? `; ${waiting} more ${waiting === 1 ? "waits" : "wait"} in the queue` : ""}`;
}

const scrollTo = (key: SetupSection["key"]) => document.getElementById(`setup-${key}`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });

/**
 * A project that was never started: every part configured on one page, in order, then Start,
 * which takes it live. Nothing runs until then.
 */
export function Setup({ state, onError, onStarted }: { state: State; onError(e: string): void; onStarted(): void }) {
  const [view, setView] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const queue = state.plan ? state.plan.start.length + state.plan.waiting.length : 0;

  useEffect(() => {
    let alive = true;
    get<SetupView>(scoped("/setup"))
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

  const start = () => {
    setStarting(true);
    setStartError(null);
    post<SetupView>(scoped("/setup/start"))
      .then((v) => {
        setView(v);
        location.hash = link("/home");
        onStarted();
      })
      .catch((e: Error) => (e instanceof ApiError ? setStartError(e.message) : onError(e.message)))
      .finally(() => setStarting(false));
  };

  const heads: Partial<Record<SetupSection["key"], Head>> = {};
  for (const key of ORDER) {
    const s = view?.sections.find((x) => x.key === key);
    heads[key] = {
      title: (
        <>
          {TITLES[key]}
          {(s?.optional ?? key === "phone") && <span className="ml-3 inline-block whitespace-nowrap rounded-[2px] border border-border px-1.5 align-middle text-11 font-normal lowercase text-dim">optional</span>}
        </>
      ),
      ...(s ? { about: <span className={s.state === "failing" ? "text-danger" : undefined}>{s.detail}</span>, mark: <Mark state={s.state} /> } : {}),
    };
  }
  const blockers = view?.blockers ?? [];

  return (
    <div className="mx-auto max-w-[880px] px-6 py-6 max-md:px-0 max-md:py-0">
      <div className="mb-6 max-md:mb-4 max-md:px-4 max-md:pt-5">
        <h1 className="text-20 font-semibold normal-case">
          Set up <span className="verbatim">{state.project}</span>
        </h1>
        <p className="mt-1 text-13 text-muted">configure each part, then start. nothing runs until you do.</p>
      </div>

      <Settings state={state} tab={null} onError={onError} layout="stacked" sections={ORDER} heads={heads} onSaved={() => setBump((n) => n + 1)} />

      <div className="mt-4 max-md:pb-6">
        <Panel id="setup-start" title="5 · Start" about="go live: agents start on the issues that are ready, and on each one that becomes ready">
          {!view ? (
            <div className={`px-6 py-4 max-md:px-4 ${failed ? "verbatim text-danger" : "text-dim"}`}>{failed ?? "reading the setup"}</div>
          ) : blockers.length ? (
            <div className="px-6 py-4 max-md:px-4">
              <div className="text-13 text-muted">before you can start:</div>
              <ul className="mt-2">
                {blockers.map((b, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-2 last:border-b-0">
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="dot" style={{ background: "var(--color-danger)" }} />
                      <span className="verbatim min-w-0 text-text">{b.detail}</span>
                    </span>
                    <Button variant="ghost" onClick={() => scrollTo(b.section)}>
                      {TITLES[b.section].replace(/^\d · /, "").toLowerCase()} ↑
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="px-6 py-4 max-md:px-4">
              <div className="verbatim text-15 text-text">{preview(view, state.settings.readyLabel)}</div>
              {view.preview.error && <div className="verbatim mt-1 text-13 text-danger">{view.preview.error}</div>}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-bg px-6 py-3 max-md:px-4">
            <span className="text-12 text-dim">{state.settings.permissions === "auto" ? "prompts off" : state.settings.permissions === "ask" ? "prompts on" : "no permission mode chosen"} · up to {state.settings.maxAgents} at once · pause starts any time</span>
            <Button variant={view && !blockers.length ? "primary" : "secondary"} disabled={!view || blockers.length > 0 || starting} onClick={start} className="ml-auto">
              {starting ? "starting" : "start"}
            </Button>
          </div>
          {startError && <div className="verbatim border-t border-border px-6 py-3 text-13 text-danger max-md:px-4">{startError}</div>}
        </Panel>
      </div>
    </div>
  );
}
