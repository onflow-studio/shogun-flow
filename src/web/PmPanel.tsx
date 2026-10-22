// The product manager beside Next (SPEC "Next"): the existing product manager chat (`/api/p/:project/pm`, its
// `answer` and `end`) restyled. A deep navy panel with a few faint stars; before anything is said, "What's next?",
// one line with the open count, and prompt buttons that send their words; then the chat (avatar, name, time; the
// owner's turns as bubbles at the right) with its open suggestions as cards to accept or reject. Periwinkle is its
// voice. "New conversation" ends the session and starts the view afresh; "past conversations" shows what came before.

import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { get, type HrMessage, type HrView, post, scoped, type Suggestion, type WhatsNextView } from "./api.ts";
import { shortProject, splitArea } from "./cards.tsx";
import { IssueRef } from "./IssueHover.tsx";
import { Markdown } from "./Markdown.tsx";
import { pmOpening } from "./next.ts";
import { usePoll } from "./poll.ts";
import { Ago } from "./ui.tsx";

const SINCE = (project: string) => `shogun.next.pm.since:${project}`;

function readSince(project: string): number {
  try {
    return Number(localStorage.getItem(SINCE(project))) || 0;
  } catch {
    return 0;
  }
}

const I = {
  spark: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  history: (
    <>
      <path d="M4 12a8 8 0 1 0 2.3-5.7" />
      <path d="M4 4v4h4" />
      <path d="M12 8v4l3 2" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  hide: <path d="M9 6l6 6-6 6" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  next: (
    <>
      <path d="M5 12h13" />
      <path d="M13 6l6 6-6 6" />
    </>
  ),
  sharpen: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  split: (
    <>
      <path d="M6 4v6a4 4 0 0 0 4 4h8" />
      <path d="M6 20v-6" />
      <path d="M15 11l3 3-3 3" />
    </>
  ),
  idea: (
    <>
      <path d="M9 18h6M10 21h4" />
      <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />
    </>
  ),
  drop: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  send: <path d="M4 12l16-8-6 16-3-7z" />,
};

function Icon({ d }: { d: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {d}
    </svg>
  );
}

/** One turn: the product manager's with its avatar, name and time, its open question's choices; the owner's as a bubble at the right. */
function Turn({ m, project, busy, onPick }: { m: HrMessage; project: string; busy: boolean; onPick(option: number): void }) {
  if (m.who === "owner")
    return (
      <li className="pm-turn owner">
        <div className="bubble">{m.text}</div>
        <div className="when">
          <Ago ts={m.ts} />
        </div>
      </li>
    );
  if (m.who === "change" || m.who === "note")
    return (
      <li className={`pm-turn line ${m.who}`}>
        <Markdown text={m.text} project={project} />
      </li>
    );
  return (
    <li className="pm-turn agent">
      <span className="pm-ic small" aria-hidden="true">
        <Icon d={I.spark} />
      </span>
      <div className="body">
        <div className="who">
          <span className="n">Product manager</span>
          {m.who === "ask" && m.status === "open" && <span className="asks">asks you</span>}
          <span className="when">
            <Ago ts={m.ts} />
          </span>
        </div>
        <Markdown text={m.text} project={project} className="pm-md" />
        {m.who === "ask" && m.status === "open" && m.choices.length > 0 && (
          <div className="pm-choices">
            {m.choices.map((c, i) => (
              <button key={i} type="button" disabled={busy} onClick={() => onPick(i)} title={c.description}>
                {c.label.replace(/\s*\(recommended\)\s*/i, "")}
                {/\(recommended\)/i.test(c.label) && <span className="rec">recommended</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

/** A suggestion as a card: the issue, the move in plain words, why, and accept / reject. */
function SuggestionCard({ s, project, busy, onAnswer }: { s: Suggestion; project: string; busy: boolean; onAnswer(accept: boolean): void }) {
  return (
    <li className="pm-sugg" data-suggestion={s.card}>
      <div className="meta">
        {s.issue ? <IssueRef project={project} issue={s.issue} /> : <span>New issue</span>}
        <span className="move">{s.line}</span>
      </div>
      <div className="title">
        {splitArea(s.title).area && <span className="area">{splitArea(s.title).area}</span>}
        {splitArea(s.title).title}
      </div>
      {s.body ? <div className="full">{s.body}</div> : s.why && <div className="why">{s.why}</div>}
      {s.refused && <div className="refused">Cannot be filed as written: {s.refused}</div>}
      <div className="acts">
        <button type="button" className="accept" disabled={busy || Boolean(s.refused)} onClick={() => onAnswer(true)}>
          Accept
        </button>
        <button type="button" disabled={busy} onClick={() => onAnswer(false)}>
          Reject
        </button>
      </div>
    </li>
  );
}

export interface PmPanelProps {
  /** The project it talks about. */
  project: string;
  /** With every project picked: the projects to choose from; null with one picked. */
  projects: string[] | null;
  onProject(project: string): void;
  /** From the project's audit: the open issues nobody queued, those lined up, the vague and the big ones. */
  counts: { open: number; lined: number; vague: number; large: number };
  tick: number;
  onError(message: string): void;
  /** Full screen (a phone). */
  full: boolean;
  onHide(): void;
  /** The drag handle on the panel's left edge, which resizes it (hidden under `lg`); none on a phone. */
  edge?: ReactNode;
}

export function PmPanel({ project, projects, onProject, counts, tick, onError, full, onHide, edge }: PmPanelProps) {
  const [chat, setChat] = useState<HrView | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [answering, setAnswering] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [since, setSince] = useState(() => readSince(project));
  const [history, setHistory] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const working = chat?.status === "starting" || chat?.status === "working";

  useEffect(() => {
    setSince(readSince(project));
    setHistory(false);
    setChat(null);
    setSuggestions([]);
    setError(null);
  }, [project]);

  // On the board's tick: What's next brings the chat and the open suggestions in one read.
  usePoll(
    `wn:${project}`,
    (signal) => get<WhatsNextView>(scoped("/whats-next", project), signal),
    { every: () => null, onValue: (v) => (setChat(v.chat), setSuggestions(v.suggestions)), onError: (e) => setError(e.message) },
    [tick],
  );
  // Every 3 s while it works, the chat alone.
  useEffect(() => {
    if (!working) return;
    const c = new AbortController();
    const t = setInterval(() => {
      get<HrView>(scoped("/pm", project), c.signal)
        .then(setChat)
        .catch((e: Error) => !c.signal.aborted && setError(e.message));
    }, 3000);
    return () => (clearInterval(t), c.abort());
  }, [working, project]);

  const messages = (chat?.messages ?? []).filter((m) => history || m.ts > since);
  const earlier = (chat?.messages ?? []).some((m) => m.ts <= since);
  const talking = messages.length > 0 || working;
  const count = messages.length + suggestions.length;
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [count, working]);

  const send = (words: string) => {
    const said = words.trim();
    if (!said || busy) return;
    setBusy(true);
    setError(null);
    post<HrView>(scoped("/pm", project), { text: said })
      .then((v) => (setChat(v), setText("")))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const pick = (m: HrMessage, option: number) => {
    setBusy(true);
    post<HrView>(scoped("/pm/answer", project), { message: m.id, option })
      .then(setChat)
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const answer = (s: Suggestion, accept: boolean) => {
    setAnswering(s.card);
    post<WhatsNextView>(scoped(`/suggestions/${s.card}/${accept ? "accept" : "reject"}`, project))
      .then((v) => (setChat(v.chat), setSuggestions(v.suggestions)))
      .catch((e: Error) => onError(e.message))
      .finally(() => setAnswering(null));
  };
  const fresh = () => {
    const now = Date.now();
    try {
      localStorage.setItem(SINCE(project), String(now));
    } catch {}
    setSince(now);
    setHistory(false);
    const live = chat && chat.status !== "none" && chat.status !== "ended";
    if (live) post<HrView>(scoped("/pm/end", project)).then(setChat).catch((e: Error) => setError(e.message));
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(text);
    }
  };

  const name = shortProject(project);
  const opening = pmOpening(counts.open, counts.lined, name);
  const asks: Array<{ icon: ReactNode; words: string; n?: number }> = [
    { icon: I.next, words: "What should come next?" },
    ...(counts.vague ? [{ icon: I.sharpen, words: "Sharpen the vague ones", n: counts.vague }] : []),
    ...(counts.large ? [{ icon: I.split, words: "Split the big ones", n: counts.large }] : []),
    { icon: I.idea, words: "I have a new idea" },
    { icon: I.drop, words: "What can we drop?" },
  ];

  // The open suggestions as cards: under the chat, or under the opening's prompts before anything is said.
  const cards = suggestions.length > 0 && (
    <div className="pm-cards">
      <div className="pm-sugg-h">Suggestions · {suggestions.length}</div>
      <ul className="pm-suggs">
        {suggestions.map((s) => (
          <SuggestionCard key={s.card} s={s} project={project} busy={answering === s.card} onAnswer={(a) => answer(s, a)} />
        ))}
      </ul>
    </div>
  );

  return (
    <aside className="pm" data-full={full || undefined} aria-label="Product manager">
      {!full && edge}
      <div className="pm-h">
        <span className="pm-ic" aria-hidden="true">
          <Icon d={I.spark} />
        </span>
        <span className="n">Product manager</span>
        <span className="tools">
          <button type="button" title={history ? "Hide past conversations" : "Past conversations"} aria-pressed={history} disabled={!earlier} onClick={() => setHistory(!history)}>
            <Icon d={I.history} />
          </button>
          <button type="button" title="New conversation" onClick={fresh}>
            <Icon d={I.plus} />
          </button>
          <button type="button" title={full ? "Close" : "Hide"} onClick={onHide}>
            <Icon d={full ? I.close : I.hide} />
          </button>
        </span>
      </div>
      {projects && projects.length > 1 && (
        <label className="pm-about">
          <span>About</span>
          <select value={project} onChange={(e) => onProject(e.target.value)} aria-label="the project the product manager talks about">
            {projects.map((p) => (
              <option key={p} value={p}>
                {shortProject(p)}
              </option>
            ))}
          </select>
        </label>
      )}
      {talking ? (
        <div className="pm-chat" ref={list}>
          <ol aria-live="polite" aria-relevant="additions">
            {messages.map((m) => (
              <Turn key={m.id} m={m} project={project} busy={busy} onPick={(o) => pick(m, o)} />
            ))}
            {working && (
              <li className="pm-turn agent thinking">
                <span className="pm-ic small" aria-hidden="true">
                  <Icon d={I.spark} />
                </span>
                <span className="dots" aria-label="the product manager is thinking">
                  <i />
                  <i />
                  <i />
                </span>
              </li>
            )}
          </ol>
          {cards}
        </div>
      ) : (
        <div className="pm-hello">
          <h2>
            What's <em>next</em>?
          </h2>
          <p>
            <b>{opening.count}</b>
            {opening.rest}
          </p>
          <div className="pm-asks">
            {asks.map((a) => (
              <button key={a.words} type="button" disabled={busy} onClick={() => send(a.words)}>
                <Icon d={a.icon} />
                {a.words}
                {a.n ? <span className="c">{a.n}</span> : null}
              </button>
            ))}
          </div>
          {cards}
        </div>
      )}
      <div className="pm-compose">
        {error && <div className="pm-error">{error}</div>}
        <div className="cbox">
          <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={key} placeholder={chat?.status === "waiting" ? "Or answer in your own words" : "Ask about the backlog, or describe an issue"} aria-label="message to the product manager" />
          <button type="button" className="send" aria-label="Send" disabled={busy || !text.trim()} onClick={() => send(text)}>
            <Icon d={I.send} />
          </button>
        </div>
      </div>
    </aside>
  );
}
