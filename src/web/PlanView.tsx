// Backlog (the view `plan`, at `#/plan`): the open issues nobody decided on, and the product manager's page, one thread in two modes. Talk (the default): its briefing, the goal it
// suggests and the pipeline line, then the chat, newest at the bottom, with the composer at the foot and
// "Sort the backlog (N)" under the intro. Triage, a session kept in the address (`mode=triage`): one
// unqueued issue in focus at a time with three buttons (plan / build now / not yet), the recommended one
// lit; deciding collapses the card to a verdict and a Continue button. In a session the composer asks about
// the issue in focus, and the product manager's answer shows under its card. Ending the session, or the
// summary at the end of the backlog, goes back to Talk with the tally.
import "./plan.css";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { aboutPrefix, foldChanges, type PlanMode, planModeOf, threadAbout, withPlanMode } from "../plan.ts";
import { setBacklogCount } from "./backlog-counts.ts";
import { get, type HrMessage, type HrView, type PlanCard, type PlanMove, type PlanView as PlanData, post, scoped } from "./api.ts";
import { shortProject } from "./cards.tsx";
import { boardHref } from "./route.ts";
import { GoalSuggestion } from "./Goal.tsx";
import { fetchCard, IssueRef } from "./IssueHover.tsx";
import { Markdown } from "./Markdown.tsx";
import { usePoll } from "./poll.ts";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";
import { Ago, Empty, PanelEdge, typing, usePanelWidth } from "./ui.tsx";

/** The conversation's panel beside the backlog: dragged from its left edge, kept in the browser (`shogun.panel.plan-chat`). */
export const PLAN_CHAT = { bounds: { min: 320, max: 760 }, fallback: 440 };
/** The issue in focus during a sort, with its whole description: resized the same way (`shogun.panel.plan-ref`). */
export const PLAN_REF = { bounds: { min: 340, max: 900 }, fallback: 520 };

/** The three decisions, as the buttons and verdicts read them. */
const MOVES: Record<PlanMove, { label: string; verdict: string }> = {
  plan: { label: "Write up first", verdict: "queued to be written up" },
  build: { label: "Build now", verdict: "queued to build" },
  later: { label: "Not yet", verdict: "set aside" },
  done: { label: "Already done", verdict: "closed as done" },
  human: { label: "My task", verdict: "yours: in the Human Inbox" },
};
/** The order the buttons always sit in; the recommended one is lit wherever it falls. */
const ORDER: PlanMove[] = ["plan", "build", "later", "done", "human"];
/** The moves that hand the issue to an agent or set it aside; the rest take it off the agents' hands, after a gap. */
const FOR_AGENTS: PlanMove[] = ["plan", "build", "later"];
/** What the product manager says it would do, after the issue's own why. */
const CLAUSE: Record<PlanMove, string> = { plan: "I'd have it written up first.", build: "I'd build it now.", later: "Not urgent — I'd set it aside.", done: "It looks done already — I'd close it.", human: "No agent can do this one — it's yours." };
/** Each flag in a word, for the chip on the card and in the detail. */
const FLAG: Record<PlanCard["flags"][number], { label: string; cls: string }> = {
  large: { label: "big", cls: "big" },
  "no-done-when": { label: "no done-when", cls: "vague" },
  parent: { label: "has sub-issues", cls: "vague" },
};

type Tally = Record<PlanMove, number>;
const NO_TALLY: Tally = { plan: 0, build: 0, later: 0, done: 0, human: 0 };

/** One decided issue, kept client-side so its collapsed row and verdict stay in the thread after it leaves the backlog. */
interface Decided {
  card: PlanCard;
  move: PlanMove;
}

/** The mode in the address, followed as it changes; setting it writes the address, so a reload keeps the session. */
function useMode(): [PlanMode, (mode: PlanMode) => void] {
  const [mode, setMode] = useState<PlanMode>(() => planModeOf(location.hash));
  useEffect(() => {
    const on = () => setMode(planModeOf(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const set = (next: PlanMode) => {
    setMode(next);
    const to = withPlanMode(location.hash, next);
    if (to !== location.hash) location.hash = to;
  };
  return [mode, set];
}

/** The issue's detail: the body, its labels, and a link to the tracker. Shown in the side pane on desktop, inline on a phone. */
function Detail({ card, project }: { card: PlanCard; project?: string | undefined }) {
  // The whole description, as the issue panel reads it: the card carries only its first lines, shown until it arrives.
  const [full, setFull] = useState<{ id: string; body: string } | null>(null);
  useEffect(() => {
    if (!project) return;
    let on = true;
    fetchCard(project, card.id).then((c) => on && c && "body" in c && c.body && setFull({ id: card.id, body: c.body }));
    return () => void (on = false);
  }, [project, card.id]);
  const body = full?.id === card.id ? full.body : null;
  return (
    <>
      {body ? <Markdown text={body} project={project ?? null} className="plan-detail-body plan-detail-full" /> : <p className="plan-detail-body verbatim">{card.body}</p>}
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
export function CurrentCard({ card, project, last, busy, onDecide, onOverflow }: { card: PlanCard; project?: string | undefined; last: boolean; busy: boolean; onDecide(move: PlanMove): void; onOverflow(kind: "split" | "file"): void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="plan-pm">
        <span className="who mono">pm›</span>
        <div className="body">
          <p>
            <span className="hl mono">{card.ref}</span> — <span className="verbatim">{card.title}</span>. {CLAUSE[card.rec]}
          </p>
          <p className="why">{card.why}</p>
        </div>
      </div>
      <div className="plan-card" data-plan-card={card.id} data-last={last || undefined}>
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
          <Detail card={card} project={project} />
        </div>
        <div className="plan-acts">
          {ORDER.map((m) => {
            const rec = card.rec === m;
            return (
              <button key={m} type="button" className={`plan-act${rec ? " rec" : ""}${FOR_AGENTS.includes(m) ? "" : " mine"}`} data-move={m} disabled={busy} onClick={() => onDecide(m)}>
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
    </>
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

/** Talk's one action under the intro: start a session on the issues nobody queued, or say none wait. */
export function SortAction({ waiting, onStart }: { waiting: number; onStart(): void }) {
  return (
    <div className="plan-turn">
      <div className="plan-sort" data-sort>
        {waiting > 0 ? (
          <>
            <button type="button" className="plan-sort-go" onClick={onStart} aria-keyshortcuts="t">
              Sort the backlog ({waiting})
            </button>
            <span className="hint">
              {waiting === 1 ? "one issue is" : `${waiting} issues are`} not queued yet · one at a time · <kbd className="mono">t</kbd>
            </span>
          </>
        ) : (
          <span className="hint" data-sort-none>
            Nothing's waiting to be sorted: every open issue is queued or set aside.
          </span>
        )}
      </div>
    </div>
  );
}

/** The backlog as a list under the sort action: every issue nobody decided on, with the move recommended for it. A row starts the session on that issue. */
export function BacklogList({ project, cards, onPick }: { project: string; cards: PlanCard[]; onPick(card: PlanCard): void }) {
  if (!cards.length) return null;
  return (
    <div className="plan-turn">
      <ul className="plan-list" data-backlog aria-label="the backlog">
        {cards.map((c) => (
          <li key={c.id} className="plan-list-row" data-backlog-issue={c.id}>
            <IssueRef project={project} issue={c.id} className="ref mono" />
            <button type="button" className="t verbatim" onClick={() => onPick(c)} title={`sort ${c.ref}: ${c.title}`}>
              {c.title}
            </button>
            {c.flags.map((f) => (
              <span key={f} className={`plan-chip ${FLAG[f].cls}`}>
                {FLAG[f].label}
              </span>
            ))}
            <span className={`rec ${c.rec}`} title={c.why}>
              {MOVES[c.rec].label.toLowerCase()}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The owner's own tasks, apart from the agents' backlog: the open issues labelled `human task`, which no agent takes. They are answered in the Human Inbox. */
export function MineList({ project, mine }: { project: string; mine: NonNullable<PlanData["mine"]> }) {
  if (!mine.length) return null;
  return (
    <div className="plan-turn">
      <div className="plan-mine-head" data-mine>
        <span className="t">Yours</span>
        <span className="c">{mine.length}</span>
        <span className="hint">no agent takes these</span>
        <a href={boardHref("tasks", project)}>Human Inbox →</a>
      </div>
      <ul className="plan-list plan-mine" aria-label="your own tasks">
        {mine.map((m) => (
          <li key={m.id} className="plan-list-row" data-mine-issue={m.id}>
            <IssueRef project={project} issue={m.id} className="ref mono" />
            <a className="t verbatim" href={m.url} target="_blank" rel="noreferrer" title={m.title}>
              {m.title}
            </a>
            <span className="rec human">yours</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The owner's words: a message sent about an issue in a session shows its ref, not the prefix the product manager reads. */
function OwnerWords({ text }: { text: string }) {
  const about = /^About (\S+) \[.*?\]: ([\s\S]*)$/.exec(text);
  if (!about) return <>{text}</>;
  return (
    <>
      <span className="plan-you-ref mono">{about[1]}</span> {about[2]}
    </>
  );
}

/** The product manager's chat turns in the thread: the owner's bubbles and the product manager's lines. `strip` takes a prefix off the owner's words. */
function ChatTurns({ messages, strip, onAnswer }: { messages: HrMessage[]; strip?: string; onAnswer(message: number, option: number): void }) {
  return (
    <>
      {foldChanges(messages).map((item) => {
        if (item.kind === "changes")
          return (
            <details key={`changes-${item.id}`} className="plan-turn plan-changes" data-chat-changes={item.lines.length}>
              <summary>
                <span className="who mono">✓</span>
                <span className="body quiet">{item.lines.length} moves made on the board</span>
              </summary>
              <ul>
                {item.lines.map((l) => (
                  <li key={l.id}>
                    <Markdown text={l.text} />
                  </li>
                ))}
              </ul>
            </details>
          );
        const m = item.message;
        return m.who === "owner" ? (
          <div key={m.id} className="plan-turn" data-chat-line="owner">
            <div className="plan-you">
              <div className="bubble verbatim">{strip && m.text.startsWith(strip) ? m.text.slice(strip.length) : <OwnerWords text={m.text} />}</div>
            </div>
          </div>
        ) : (
          <div key={m.id} className="plan-turn" data-chat-line={m.who}>
            <div className="plan-pm">
              <span className="who mono">{m.who === "change" ? "✓" : "pm›"}</span>
              <div className={`body${m.who === "change" || m.who === "note" ? " quiet" : ""}`}>
                <Markdown text={m.text} />
                {m.status === "open" && m.choices.length > 0 && (
                  <div className="plan-acts plan-choices">
                    {m.choices.map((c, k) => (
                      <button key={c.label} type="button" className="plan-act" title={c.description} onClick={() => onAnswer(m.id, k)}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

/** While the product manager's session works: a quiet line in its voice. */
function Thinking() {
  return (
    <div className="plan-turn" data-thinking>
      <div className="plan-pm">
        <span className="who mono">pm›</span>
        <span className="body plan-thinking" role="status">
          thinking…
        </span>
      </div>
    </div>
  );
}

/** The session tallied: at the end of the backlog, with the way back to Talk; or in Talk, the session just ended. */
export function Summary({ tally, ended = false, onBack }: { tally: Tally; ended?: boolean; onBack?(): void }) {
  const rows: Array<[PlanMove, string]> = [
    ["build", "queued to build"],
    ["plan", "queued to be written up first"],
    ["later", "set aside for now"],
    ["done", "closed as done already"],
    ["human", "yours, in the Human Inbox"],
  ];
  const any = tally.build + tally.plan + tally.later + tally.done + tally.human > 0;
  return (
    <div className="plan-turn">
      <div className="plan-summary" data-summary={ended ? "ended" : "end"}>
        <h2>{ended ? "Session ended" : "That is the backlog"}</h2>
        {any ? (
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
        ) : (
          <div className="tail">Nothing was decided this time.</div>
        )}
        {!ended && <div className="tail">I'll keep the queue moving, and let you know when a new batch piles up.</div>}
        {onBack && (
          <button type="button" className="plan-continue plan-back" onClick={onBack}>
            Back to talk <span className="mono">→</span>
          </button>
        )}
      </div>
    </div>
  );
}

const EMPTY_CHAT: HrView = { status: "none", messages: [], attach: null, quietSince: null };

export function PlanView({ project, projects, search, tick, onError }: BoardViewProps) {
  const proj = project ?? projects[0] ?? null;
  const [mode, setMode] = useMode();
  const triage = mode === "triage";
  const [data, setData] = useState<PlanData | null>(null);
  const [chat, setChat] = useState<HrView>(EMPTY_CHAT);
  const [failed, setFailed] = useState<string | null>(null);
  const [decided, setDecided] = useState<Decided[]>([]);
  const [gate, setGate] = useState<string | null>(null);
  const [ended, setEnded] = useState<Tally | null>(null);
  /** The issue a session starts on, when the owner picked one from the list. */
  const [first, setFirst] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  /** Clear asks once: the first press arms it, the second forgets the conversation. */
  const [clearing, setClearing] = useState(false);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const convo = useRef<HTMLDivElement>(null);
  const talk = useRef<HTMLDivElement>(null);
  const chatW = usePanelWidth("plan-chat", PLAN_CHAT.bounds);
  const refW = usePanelWidth("plan-ref", PLAN_REF.bounds);
  const current = useRef<HTMLDivElement>(null);

  // A fresh project starts a fresh session's history.
  useEffect(() => {
    setDecided([]);
    setGate(null);
    setEnded(null);
    setFirst(null);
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
  const undecided = (data?.cards ?? []).filter((c) => !decidedIds.has(c.id));
  const remaining = first ? [...undecided.filter((c) => c.id === first), ...undecided.filter((c) => c.id !== first)] : undecided;
  const current0 = triage && !gate ? (remaining[0] ?? null) : null;
  const lastOne = remaining.length <= 1;
  const tally = decided.reduce((t, d) => ((t[d.move] += 1), t), { ...NO_TALLY });
  const total = decided.length + remaining.length;
  const done = triage && !!data && !gate && remaining.length === 0;
  const waiting = data && !data.error ? remaining.length : 0;

  // The projects column's count for this project follows the session as it sorts.
  const known = !!data && !data.error;
  useEffect(() => {
    if (proj && known) setBacklogCount(proj, undecided.length);
  }, [proj, known, undecided.length]);

  const start = (from?: PlanCard) => {
    setEnded(null);
    setFirst(from?.id ?? null);
    setMode("triage");
  };
  const end = () => {
    if (decided.length) setEnded(tally);
    setDecided([]);
    setGate(null);
    setMode("talk");
  };

  // `t` starts a session from Talk, Esc ends one; never while typing, and `g t` stays the board's.
  const keys = useRef({ triage, waiting, start, end });
  keys.current = { triage, waiting, start, end };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.defaultPrevented) return;
      const k = keys.current;
      if (e.key === "t" && !k.triage && k.waiting > 0) {
        e.preventDefault();
        k.start();
      } else if (e.key === "Escape" && k.triage) {
        e.preventDefault();
        k.end();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Talk keeps the newest line in view: the conversation's own scroll, in its panel beside the backlog, to its foot.
  const lines = chat.messages.length;
  useLayoutEffect(() => {
    const box = talk.current;
    if (!box || triage) return;
    box.scrollTop = box.scrollHeight;
  }, [triage, lines, working, !!data]);

  // In a session, pin the card in focus to the top once cards have been decided: the focus turn carries a
  // screen of runway in CSS (`min-height`), so it can always scroll up under the header. Two frames let that
  // height settle, then set scrollTop directly — smooth and scrollIntoView scrolls proved unreliable inside
  // the app's webview.
  useLayoutEffect(() => {
    const box = convo.current;
    if (!box || !triage) return;
    // A session opens at its first card, never at the foot Talk left the conversation scrolled to.
    if (decided.length === 0) {
      box.scrollTop = 0;
      return;
    }
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const turn = current.current;
        if (!turn) return;
        box.scrollTop += turn.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
      }),
    );
  }, [current0?.id, gate, decided.length, triage]);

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

  const overflow = (kind: "split" | "file") => {
    const seed = kind === "split" ? "This looks too big — how should it split into parts?" : "File a related issue: ";
    setDraft(seed);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(seed.length, seed.length);
    });
  };

  // In a session the words go out about the issue in focus, so the product manager answers about that issue.
  const about = triage ? (current0 ?? null) : null;
  const send = () => {
    const words = draft.trim();
    if (!words || sending) return;
    setSending(true);
    setDraft("");
    post<HrView>(scoped("/pm", proj ?? ""), { text: about ? `${aboutPrefix(about)}${words}` : words })
      .then(setChat)
      .catch((e: Error) => (setDraft(words), onError(e.message)))
      .finally(() => setSending(false));
  };

  const answer = (message: number, option: number) => {
    post<HrView>(scoped("/pm/answer", proj ?? ""), { message, option })
      .then(setChat)
      .catch((e: Error) => onError(e.message));
  };

  // The lines about the issue in focus, under its card; the product manager working on the last of them.
  const inline = current0 ? threadAbout(chat.messages, current0.ref) : [];
  const asked = inline.length > 0 && chat.messages.at(-1)?.id === inline.at(-1)?.id;

  const right =
    data && !data.error ? (
      triage ? (
        <span className="plan-pile">
          <b>{remaining.length}</b> <span className="words">{remaining.length === 1 ? "issue" : "issues"} to sort</span>
          {total > 0 && (
            <span className="plan-bar" aria-hidden="true">
              <i style={{ width: `${total ? (decided.length / total) * 100 : 0}%` }} />
            </span>
          )}
          <button type="button" className="plan-end" onClick={end} aria-keyshortcuts="Escape" data-end-session>
            End session
          </button>
        </span>
      ) : null
    ) : null;

  const placeholder = about ? `ask about ${about.ref}…` : "ask your product manager…";

  // An armed Clear left alone goes back on its own.
  useEffect(() => {
    if (!clearing) return;
    const t = setTimeout(() => setClearing(false), 4000);
    return () => clearTimeout(t);
  }, [clearing]);
  const clear = () => {
    if (!clearing) return setClearing(true);
    setClearing(false);
    setSending(true);
    post<HrView>(scoped("/pm/clear", proj ?? ""), {})
      .then(setChat)
      .catch((e: Error) => onError(`the conversation was not cleared: ${e.message}`))
      .finally(() => setSending(false));
  };

  const composer = (
    <div className="plan-composer">
      {about && (
        <div className="plan-about mono" data-about={about.ref}>
          about {about.ref}
        </div>
      )}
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
          placeholder={placeholder}
          aria-label={about ? `ask your product manager about ${about.ref}` : "ask your product manager"}
        />
        <button type="button" className="send mono" onClick={send} disabled={sending || !draft.trim()} aria-label="send">
          ↵
        </button>
      </div>
    </div>
  );

  return (
    <div className="plan-split" data-plan-mode={mode}>
      <div className="plan-main">
        <PageHeader title="Backlog" search={search} right={right} />
        <div className="plan-convo" ref={convo}>
          <div className="plan-thread">
            {failed && !data ? (
              <p className="plan-error verbatim" role="status">
                Could not read {proj ? shortProject(proj) : "the"} issues: {failed}
              </p>
            ) : !data ? (
              <Empty title="loading" />
            ) : triage ? (
              <>
                {data.error && (
                  <p className="plan-error verbatim" role="status">
                    {data.error}
                  </p>
                )}
                {decided.map((d, k) => (
                  <DecidedCard key={d.card.id} d={d} last={k === decided.length - 1 && remaining.length === 0} gate={gate === d.card.id} onContinue={() => setGate(null)} />
                ))}
                {current0 && (
                  <div ref={current} className="plan-turn" data-current>
                    <CurrentCard card={current0} project={proj ?? undefined} last={lastOne} busy={busy} onDecide={(m) => decide(current0, m)} onOverflow={overflow} />
                    {inline.length > 0 && (
                      <div className="plan-inline" data-inline={current0.ref}>
                        <ChatTurns messages={inline} strip={aboutPrefix(current0)} onAnswer={answer} />
                        {asked && working && <Thinking />}
                      </div>
                    )}
                  </div>
                )}
                {done && <Summary tally={tally} onBack={end} />}
              </>
            ) : (
              <>
                {data.error && (
                  <p className="plan-error verbatim" role="status">
                    {data.error}
                  </p>
                )}
                <Intro project={proj ?? ""} briefing={data.briefing} goalSuggestion={data.goalSuggestion} pipeline={data.pipeline} waiting={waiting} onGoal={reload} onError={onError} />
                {!data.error && <SortAction waiting={waiting} onStart={() => start()} />}
                {!data.error && remaining.length > 0 && (
                  <div className="plan-turn">
                    <div className="plan-mine-head" data-agents>
                      <span className="t">For agents</span>
                      <span className="c">{remaining.length}</span>
                      <span className="hint">to sort: build, write up, set aside, or take as yours</span>
                    </div>
                  </div>
                )}
                {!data.error && <BacklogList project={proj ?? ""} cards={remaining} onPick={start} />}
                {!data.error && <MineList project={proj ?? ""} mine={data.mine ?? []} />}
                {ended && <Summary tally={ended} ended />}
              </>
            )}
          </div>
          {triage && composer}
        </div>
      </div>
      {!triage && (
        <aside className="plan-chat" aria-label="your product manager" data-plan-chat style={{ "--chat-w": `${chatW.width ?? PLAN_CHAT.fallback}px` } as CSSProperties}>
          <PanelEdge side="left" label="resize the conversation" width={chatW.width} fallback={PLAN_CHAT.fallback} bounds={PLAN_CHAT.bounds} onWidth={chatW.set} onReset={chatW.reset} />
          <div className="plan-chat-head">
            <span className="plan-ref-label mono">product manager</span>
            {chat.messages.length > 0 && (
              <button type="button" className="plan-clear" data-clear-chat={clearing ? "armed" : ""} disabled={sending} onClick={clear} onBlur={() => setClearing(false)} title="forget this conversation and start fresh; what was queued or suggested stays">
                {clearing ? "Clear it? Press again" : "Clear"}
              </button>
            )}
          </div>
          <div className="plan-chat-lines" ref={talk}>
            {chat.messages.length === 0 && !working && <p className="plan-chat-none">Ask what to do next, or about any issue. It reads the backlog and suggests; it changes nothing on its own.</p>}
            <ChatTurns messages={chat.messages} onAnswer={answer} />
            {working && <Thinking />}
          </div>
          {composer}
        </aside>
      )}
      {current0 && (
        <aside className="plan-ref" aria-label="current issue" style={{ "--ref-w": `${refW.width ?? PLAN_REF.fallback}px` } as CSSProperties}>
          <PanelEdge side="left" label="resize the issue in focus" width={refW.width} fallback={PLAN_REF.fallback} bounds={PLAN_REF.bounds} onWidth={refW.set} onReset={refW.reset} />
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
            <Detail card={current0} project={proj ?? undefined} />
          </div>
        </aside>
      )}
    </div>
  );
}
