// Plan: the owner sorts the intake backlog one issue at a time, the product manager advising. A calm
// thread — a greeting, then one unqueued issue in focus with its detail and three buttons (plan / build
// now / not yet), the recommended one lit. Deciding collapses the card to a verdict and a Continue
// button; Continue reveals the next. Split and file-a-related-issue open the product manager's chat, the
// composer at the foot of the thread. Next no longer carries this; it is the Plan view's now.
import "./plan.css";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { get, type HrMessage, type HrView, type PlanCard, type PlanMove, type PlanView as PlanData, post, scoped } from "./api.ts";
import { shortProject } from "./cards.tsx";
import { GoalSuggestion } from "./Goal.tsx";
import { Markdown } from "./Markdown.tsx";
import { usePoll } from "./poll.ts";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";
import { Ago, Empty } from "./ui.tsx";

/** The three decisions, as the buttons and verdicts read them. */
const MOVES: Record<PlanMove, { label: string; verdict: string }> = {
  plan: { label: "Plan first", verdict: "into planning" },
  build: { label: "Build now", verdict: "into building" },
  later: { label: "Not yet", verdict: "set aside" },
};
/** The order the buttons always sit in; the recommended one is lit wherever it falls. */
const ORDER: PlanMove[] = ["plan", "build", "later"];
/** What the product manager says it would do, after the issue's own why. */
const CLAUSE: Record<PlanMove, string> = { plan: "I'd plan it first.", build: "I'd build it now.", later: "Not urgent — I'd set it aside." };
/** Each flag in a word, for the chip on the card and in the detail. */
const FLAG: Record<PlanCard["flags"][number], { label: string; cls: string }> = {
  large: { label: "big", cls: "big" },
  "no-done-when": { label: "no done-when", cls: "vague" },
  parent: { label: "has sub-issues", cls: "vague" },
};

/** One decided issue, kept client-side so its collapsed row and verdict stay in the thread after it leaves the backlog. */
interface Decided {
  card: PlanCard;
  move: PlanMove;
}

/** The issue's detail: the body, its labels, and a link to the tracker. Shown in the side pane on desktop, inline on a phone. */
function Detail({ card }: { card: PlanCard }) {
  return (
    <>
      <p className="plan-detail-body verbatim">{card.body}</p>
      <div className="plan-detail-meta">
        {card.labels.length > 0 && (
          <div className="row">
            <span className="k">labels</span>
            <span className="v verbatim">{card.labels.join(", ")}</span>
          </div>
        )}
      </div>
      <a className="plan-detail-link" href={card.url} target="_blank" rel="noreferrer">
        open on the tracker ↗
      </a>
    </>
  );
}

/** A decided card: dimmed, its buttons gone, a verdict line; while it is the gate, a Continue button that reveals the next. */
export function DecidedCard({ d, last, gate, onContinue }: { d: Decided; last: boolean; gate: boolean; onContinue(): void }) {
  return (
    <div className="plan-turn">
      <div className="plan-card done" data-plan-card={d.card.id} data-decided={d.move}>
        <div className="plan-card-head">
          <span className="plan-card-ref mono">{d.card.ref}</span>
          <span className="plan-ttl verbatim">{d.card.title}</span>
        </div>
        <div className="plan-verdict">
          <span className={`into ${d.move}`}>{MOVES[d.move].verdict}</span>
          {gate && (
            <button type="button" className="plan-continue" onClick={onContinue}>
              {last ? "See the summary" : "Continue"} <span className="mono">→</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The issue in focus: its detail (inline on a phone), and the three buttons with the recommended one lit, plus the overflow. */
export function CurrentCard({ card, last, busy, onDecide, onOverflow }: { card: PlanCard; last: boolean; busy: boolean; onDecide(move: PlanMove): void; onOverflow(kind: "split" | "file"): void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="plan-turn" data-current>
      <div className="plan-pm">
        <span className="who mono">pm›</span>
        <div className="body">
          <p>
            <span className="hl mono">{card.ref}</span> — <span className="verbatim">{card.title}</span>. {CLAUSE[card.rec]}
          </p>
          <p className="why">{card.why}</p>
        </div>
      </div>
      <div className="plan-card" data-plan-card={card.id}>
        <div className="plan-card-head">
          <span className="plan-card-ref mono">{card.ref}</span>
          <span className="plan-ttl verbatim">{card.title}</span>
          {card.flags.length > 0 && (
            <span className="plan-flags">
              {card.flags.map((f) => (
                <span key={f} className={`plan-chip ${FLAG[f].cls}`}>
                  {FLAG[f].label}
                </span>
              ))}
            </span>
          )}
        </div>
        <div className="plan-card-detail">
          <Detail card={card} />
        </div>
        <div className="plan-acts">
          {ORDER.map((m) => {
            const rec = card.rec === m;
            return (
              <button key={m} type="button" className={`plan-act${rec ? " rec" : ""}`} disabled={busy} onClick={() => onDecide(m)}>
                {rec && <span className="tick mono">✓</span>}
                {MOVES[m].label}
                {rec && <span className="rec-tag mono">recommended</span>}
              </button>
            );
          })}
          <button type="button" className="plan-act more" aria-label="more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            ⋯
          </button>
        </div>
        {open && (
          <div className="plan-overflow">
            <button type="button" className="plan-act" disabled={busy} onClick={() => onOverflow("split")}>
              split into parts
            </button>
            <button type="button" className="plan-act" disabled={busy} onClick={() => onOverflow("file")}>
              file a related issue
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The pipeline at a glance as one line: the non-zero stages, then how many are left to sort. */
function pipelineLine(p: PlanData["pipeline"], waiting: number): string {
  const parts = p
    ? [
        [p.building, "building"],
        [p.reviewing, "in review"],
        [p.ready, "ready to merge"],
        [p.queued, "queued"],
      ].flatMap(([n, label]) => ((n as number) > 0 ? [`${n} ${label}`] : []))
    : [];
  if (waiting > 0) parts.push(`${waiting} to sort`);
  return parts.length ? parts.join(" · ") : "the pipeline is clear";
}

/**
 * The intro: the product manager's cached briefing (its strategy and why), the goal it suggests while
 * the project has none (with a button that makes it the goal), and the pipeline at a glance beneath.
 */
export function Intro({ project, briefing, goalSuggestion, pipeline, waiting, onGoal, onError }: { project: string; briefing: PlanData["briefing"]; goalSuggestion: PlanData["goalSuggestion"]; pipeline: PlanData["pipeline"]; waiting: number; onGoal?(): void; onError(e: string): void }) {
  return (
    <div className="plan-turn">
      <div className="plan-pm">
        <span className="who mono">pm›</span>
        <div className="body">
          {briefing ? (
            <p className="verbatim" data-briefing>
              {briefing.text}
            </p>
          ) : (
            <p data-briefing-none>
              {waiting > 0
                ? `${waiting} ${waiting === 1 ? "issue is" : "issues are"} not queued yet — let's sort them so the agents have something to pull. I'll go one at a time; change my call whenever I'm wrong.`
                : "Nothing's waiting to be sorted. I'll pull a briefing together next time I run."}
            </p>
          )}
          {goalSuggestion && <GoalSuggestion project={project} text={goalSuggestion.text} variant="plan" onUsed={onGoal} onError={onError} />}
          <p className="why" data-pipeline>
            {pipelineLine(pipeline, waiting)}
            {briefing ? (
              <>
                {" · "}
                <Ago ts={briefing.ts} />
              </>
            ) : null}
          </p>
        </div>
      </div>
    </div>
  );
}

/** The product manager's chat turns in the thread: the owner's bubbles and the product manager's lines. */
function ChatTurns({ messages, onAnswer }: { messages: HrMessage[]; onAnswer(message: number, option: number): void }) {
  return (
    <>
      {messages.map((m) =>
        m.who === "owner" ? (
          <div key={m.id} className="plan-turn">
            <div className="plan-you">
              <div className="bubble verbatim">{m.text}</div>
            </div>
          </div>
        ) : (
          <div key={m.id} className="plan-turn">
            <div className="plan-pm">
              <span className="who mono">pm›</span>
              <div className="body">
                <Markdown text={m.text} />
                {m.status === "open" && m.choices.length > 0 && (
                  <div className="plan-acts">
                    {m.choices.map((c, k) => (
                      <button key={c.label} type="button" className="plan-act" onClick={() => onAnswer(m.id, k)}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ),
      )}
    </>
  );
}

/** The batch tallied once the backlog is clear. */
export function Summary({ tally }: { tally: Record<PlanMove, number> }) {
  const rows: Array<[PlanMove, string]> = [
    ["build", "into building now"],
    ["plan", "to plan first"],
    ["later", "set aside for now"],
  ];
  return (
    <div className="plan-turn">
      <div className="plan-summary">
        <h2>That is the backlog</h2>
        <div className="rows">
          {rows.map(([m, label]) =>
            tally[m] ? (
              <div key={m}>
                <span className={`n ${m}`}>{tally[m]}</span>
                <span>{label}</span>
              </div>
            ) : null,
          )}
        </div>
        <div className="tail">I'll keep the queue moving, and let you know when a new batch piles up.</div>
      </div>
    </div>
  );
}

const EMPTY_CHAT: HrView = { status: "none", messages: [], attach: null, quietSince: null };

export function PlanView({ project, projects, search, tick, onError }: BoardViewProps) {
  const proj = project ?? projects[0] ?? null;
  const [data, setData] = useState<PlanData | null>(null);
  const [chat, setChat] = useState<HrView>(EMPTY_CHAT);
  const [failed, setFailed] = useState<string | null>(null);
  const [decided, setDecided] = useState<Decided[]>([]);
  const [gate, setGate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const convo = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLDivElement>(null);

  // A fresh project starts a fresh session's history.
  useEffect(() => {
    setDecided([]);
    setGate(null);
  }, [proj]);

  usePoll(
    proj ?? "",
    (signal) => get<PlanData>(scoped("/plan", proj ?? ""), signal),
    { every: () => null, onValue: (v) => (setData(v), setFailed(null)), onError: (e) => setFailed(e.message) },
    [tick],
  );
  // The chat is cheap to read (no tracker call), so it polls on its own while the session works; a sent
  // message starts it working, which starts the polling again.
  const working = chat.status === "working" || chat.status === "starting";
  usePoll(
    proj ?? "",
    (signal) => get<HrView>(scoped("/pm", proj ?? ""), signal),
    { every: () => (working ? 3000 : null), onValue: setChat, onError: () => {} },
    [tick, working],
  );

  const decidedIds = new Set(decided.map((d) => d.card.id));
  const remaining = (data?.cards ?? []).filter((c) => !decidedIds.has(c.id));
  const current0 = gate ? null : (remaining[0] ?? null);
  const lastOne = remaining.length <= 1;
  const tally = decided.reduce((t, d) => ((t[d.move] += 1), t), { plan: 0, build: 0, later: 0 } as Record<PlanMove, number>);
  const total = decided.length + remaining.length;
  const done = !!data && !current0 && !gate && remaining.length === 0;

  // Pin the card in focus to the top: resolved cards scroll up out of view, this one sits under the header.
  // Give the focus turn a screen of runway (the scroll area's own height) so it can always reach the top, then
  // set scrollTop directly — smooth and scrollIntoView scrolls proved unreliable inside the app's webview.
  // The focus turn carries a screen of runway in CSS (`min-height`), so it can always scroll up under the
  // header with the decided cards out of view. Two frames let that height settle, then set scrollTop directly
  // — smooth and scrollIntoView scrolls proved unreliable inside the app's webview.
  useLayoutEffect(() => {
    const box = convo.current;
    // The first card sits below the intro; only once cards have been decided does the next one pin to the top.
    if (!box || decided.length === 0) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const turn = current.current;
        if (!turn) return;
        box.scrollTop += turn.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
      }),
    );
  }, [current0?.id, gate, decided.length]);

  const decide = (card: PlanCard, move: PlanMove) => {
    setBusy(true);
    post<PlanData>(scoped("/plan/decide", proj ?? ""), { issue: card.id, move })
      .then((v) => {
        setDecided((d) => [...d, { card, move }]);
        setGate(card.id);
        setData(v);
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };

  // Read the page again once the suggested goal is saved, so the suggestion gives way to the goal.
  const reload = () => {
    get<PlanData>(scoped("/plan", proj ?? ""))
      .then(setData)
      .catch((e: Error) => onError(e.message));
  };

  const overflow = (card: PlanCard, kind: "split" | "file") => {
    const seed = kind === "split" ? `${card.ref} looks too big — how should it split into parts?` : `File a related issue to ${card.ref}: `;
    setDraft(seed);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(seed.length, seed.length);
    });
  };

  const send = () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setDraft("");
    post<HrView>(scoped("/pm", proj ?? ""), { text })
      .then(setChat)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };

  const answer = (message: number, option: number) => {
    post<HrView>(scoped("/pm/answer", proj ?? ""), { message, option })
      .then(setChat)
      .catch((e: Error) => onError(e.message));
  };

  return (
    <div className="plan-split">
      <div className="plan-main">
        <PageHeader
          title="Plan"
          search={search}
          right={
            data && !data.error ? (
              <span className="plan-pile">
                <b>{remaining.length}</b> {remaining.length === 1 ? "issue" : "issues"} to sort
                {total > 0 && (
                  <span className="plan-bar" aria-hidden="true">
                    <i style={{ width: `${total ? (decided.length / total) * 100 : 0}%` }} />
                  </span>
                )}
              </span>
            ) : null
          }
        />
        <div className="plan-convo" ref={convo}>
          <div className="plan-thread">
            {failed && !data ? (
              <p className="plan-error verbatim" role="status">
                Could not read {proj ? shortProject(proj) : "the"} issues: {failed}
              </p>
            ) : data?.error ? (
              <p className="plan-error verbatim" role="status">
                {data.error}
              </p>
            ) : !data ? (
              <Empty title="loading" />
            ) : total === 0 && chat.messages.length === 0 && !data.briefing && !data.goalSuggestion ? (
              <Empty title="Nothing to sort" hint="Every open issue is queued or set aside. New ones show up here as they come in — or ask the product manager below." />
            ) : (
              <>
                <Intro project={proj ?? ""} briefing={data.briefing} goalSuggestion={data.goalSuggestion} pipeline={data.pipeline} waiting={remaining.length} onGoal={reload} onError={onError} />
                {decided.map((d, k) => (
                  <DecidedCard key={d.card.id} d={d} last={k === decided.length - 1 && remaining.length === 0} gate={gate === d.card.id} onContinue={() => setGate(null)} />
                ))}
                {current0 && (
                  <div ref={current}>
                    <CurrentCard card={current0} last={lastOne} busy={busy} onDecide={(m) => decide(current0, m)} onOverflow={(kind) => overflow(current0, kind)} />
                  </div>
                )}
                {done && <Summary tally={tally} />}
                <ChatTurns messages={chat.messages} onAnswer={answer} />
              </>
            )}
          </div>
          <div className="plan-composer">
            <div className="box">
              <input
                ref={input}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder="say what you think…"
                aria-label="say what you think"
              />
              <button type="button" className="send mono" onClick={send} disabled={busy} aria-label="send">
                ↵
              </button>
            </div>
          </div>
        </div>
      </div>
      {current0 && (
        <aside className="plan-ref" aria-label="current issue" style={{ "--ref-w": "380px" } as CSSProperties}>
          <div className="plan-ref-label mono">in focus</div>
          <div className="plan-ref-card">
            <div className="plan-ref-head">
              <span className="plan-ref-ref mono">{current0.ref}</span>
              {current0.flags.length > 0 && (
                <span className="plan-flags">
                  {current0.flags.map((f) => (
                    <span key={f} className={`plan-chip ${FLAG[f].cls}`}>
                      {FLAG[f].label}
                    </span>
                  ))}
                </span>
              )}
            </div>
            <h2 className="plan-ref-ttl verbatim">{current0.title}</h2>
            <Detail card={current0} />
          </div>
        </aside>
      )}
    </div>
  );
}
