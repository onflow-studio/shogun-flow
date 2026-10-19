import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ago, get, type HrMessage, type HrView, post, scoped, useNow } from "./api.ts";
import { Markdown } from "./Markdown.tsx";
import { usePoll } from "./poll.ts";
import { Ago, Button, Orb } from "./ui.tsx";
import { MicButton } from "./MicButton.tsx";

/** What tells the board's two chats apart: HR's on Team, the product manager's on What's next. */
interface ChatWords {
  /** The endpoint under the project: `/hr`, `/pm`. */
  path: "/hr" | "/pm";
  id: string;
  /** The bar's title, and the agent's name on its lines. */
  label: string;
  /** Its name in a sentence. */
  name: string;
  /** Its possessive in a sentence. */
  owns: string;
  /** What the bar says before the first message. */
  none: string;
  /** What `end` leaves. */
  end: string;
  /** The field's placeholder. */
  placeholder: string;
  /** The empty chat: what to ask for. */
  empty: ReactNode;
}

const HR: ChatWords = {
  path: "/hr",
  id: "team-hr",
  label: "hr",
  name: "HR",
  owns: "HR's",
  none: "say how the team should change",
  end: "let HR's session go; the changes stay",
  placeholder: "say how the team should change",
  empty: (
    <>
      tell HR how the team should change: <span className="verbatim text-muted">add a security reviewer after the builder</span>, <span className="verbatim text-muted">run the planner every hour</span>, <span className="verbatim text-muted">use a cheaper model for the ci-fixer</span>. it writes role files in .shogun/roles/ and the settings, and leaves them uncommitted.
    </>
  ),
};

const PM: ChatWords = {
  path: "/pm",
  id: "next-pm",
  label: "product manager",
  name: "the product manager",
  owns: "the product manager's",
  none: "ask what to do next",
  end: "let the product manager's session go; its suggestions stay",
  placeholder: "ask what to do next, or tell it what matters this week",
  empty: (
    <>
      ask the product manager what to do next, tell it what matters this week, or ask what to drop. it reads the goal and the open issues; what it suggests lands beside the chat for you to accept or reject. it changes nothing itself.
    </>
  ),
};

const STATUS: Record<HrView["status"], string> = {
  none: "",
  starting: "starting",
  working: "working",
  waiting: "asks you",
  idle: "listening",
  ended: "ended: say something to start again",
};

/** How long the session has been quiet, once it has been a minute. */
function Idle({ since, owns }: { since: number; owns: string }) {
  const now = useNow();
  if (now - since < 60_000) return null;
  return (
    <span className="whitespace-nowrap text-11 text-muted" title={`${owns} session ends on its own after an hour idle; the conversation stays`}>
      · idle {ago(since, now)}
    </span>
  );
}

function Message({ m, project, words, onView, onError }: { m: HrMessage; project: string; words: ChatWords; onView(v: HrView): void; onError(e: string): void }) {
  const [busy, setBusy] = useState(false);
  const pick = (option: number) => {
    setBusy(true);
    post<HrView>(scoped(`${words.path}/answer`, project), { message: m.id, option })
      .then(onView)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  const agent = m.who === "hr" || m.who === "pm";
  const who = m.who === "owner" ? "you" : agent ? words.label : m.who === "ask" ? `${words.label} asks` : m.who === "change" ? (words.path === "/pm" ? "suggested" : "changed") : "note";
  const tone = m.who === "owner" ? "text-muted" : m.who === "ask" ? (m.status === "open" ? "text-signal" : "text-info") : m.who === "change" ? "text-accent" : agent ? "text-info" : "text-muted";
  // The agent's lines carry a faint periwinkle edge, the owner's a faint cyan one.
  const edge = m.who === "owner" ? "edge-owner" : agent || m.who === "ask" ? "edge-hr" : "";
  return (
    <li className={`border-b border-border px-3 py-2 ${edge}`}>
      <div className="flex items-center gap-2 text-11">
        <span className={tone}>{who}</span>
        <span className="ml-auto text-muted">
          <Ago ts={m.ts} />
        </span>
      </div>
      {agent || m.who === "ask" ? (
        <Markdown text={m.text} className="mt-1 text-13 text-text" />
      ) : (
        <div className={`verbatim mt-1 whitespace-pre-wrap break-words text-13 ${m.who === "note" ? "text-muted" : m.who === "owner" ? "text-muted" : "text-text"}`}>{m.text}</div>
      )}
      {m.who === "ask" && m.status === "open" && m.choices.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {m.choices.map((c, i) => (
            <Button key={i} disabled={busy} onClick={() => pick(i)} title={c.description}>
              <span className="verbatim max-w-[30ch] truncate">{c.label.replace(/\s*\(recommended\)\s*/i, "")}</span>
              {/\(recommended\)/i.test(c.label) && <span className="text-11 text-info">recommended</span>}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

/**
 * A chat with an agent on the board: the owner says something, the agent answers here, asks here with
 * its choices, and says what it changed or suggested. Read again when the board changes, and every few
 * seconds while the agent works.
 */
function Chat({ project, tick, words, className = "lg:w-[360px]", style, edge }: { project: string; tick: number; words: ChatWords; className?: string; style?: CSSProperties; edge?: ReactNode }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<HrView | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const working = view?.status === "starting" || view?.status === "working";

  // Every 3 s while the agent works, one read at a time; a failed one backs off.
  usePoll(
    project,
    (signal) => get<HrView>(scoped(words.path, project), signal),
    {
      every: () => (working ? 3000 : null),
      onValue: setView,
      onError: (e) => setError(e.message),
    },
    [tick, working],
  );

  const count = view?.messages.length ?? 0;
  useEffect(() => {
    // The list's own scroll, never the page's: on a phone the panels stack and the page would open at the chat.
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [count]);

  const send = () => {
    const said = text.trim();
    if (!said || busy) return;
    setBusy(true);
    setError(null);
    post<HrView>(scoped(words.path, project), { text: said })
      .then((v) => (setView(v), setText("")))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const stop = () =>
    post<HrView>(scoped(`${words.path}/end`, project))
      .then(setView)
      .catch((e: Error) => setError(e.message));
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const status = view?.status ?? "none";
  const live = status !== "none" && status !== "ended";
  return (
    <aside id={words.id} aria-label={words.label} className={`relative flex min-h-0 flex-none flex-col border-border lg:border-l max-lg:border-t ${className}`} style={style}>
      {edge}
      <div className={`flex h-8 flex-none items-center gap-2 border-b border-border px-3 ${working ? "flow-edge flow-edge-top" : ""}`} data-live={working || undefined}>
        <span className="label-caps">{words.label}</span>
        {working && <Orb state="composing" label={`${words.label} is working`} />}
        <span className={`truncate text-11 ${status === "waiting" ? "text-signal" : "text-muted"}`}>{status === "none" ? words.none : STATUS[status]}</span>
        {live && view?.quietSince && <Idle since={view.quietSince} owns={words.owns} />}
        {live && (
          <button type="button" className="ml-auto whitespace-nowrap text-12 text-muted hover:text-text" onClick={stop} title={words.end}>
            end
          </button>
        )}
      </div>
      <ol ref={list} className="min-h-0 flex-1 overflow-auto" aria-live="polite" aria-relevant="additions">
        {!view?.messages.length && <li className="px-3 py-3 text-12 text-muted">{words.empty}</li>}
        {view?.messages.map((m) => (
          <Message key={m.id} m={m} project={project} words={words} onView={setView} onError={setError} />
        ))}
      </ol>
      <div className="flex-none border-t border-border p-3">
        {error && <div className="verbatim mb-2 text-12 text-danger">{error}</div>}
        {view?.attach && <div className="verbatim mb-2 truncate text-11 text-muted" title={`watch ${words.owns} session from a terminal`}>{view.attach}</div>}
        <div className="flex items-end gap-2">
          <textarea ref={field} className="field h-auto min-h-16 flex-1 resize-y py-1.5" rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={status === "waiting" ? "or answer in your own words" : words.placeholder} aria-label={`message to ${words.label}`} />
          <MicButton field={field} value={text} onChange={setText} />
          <Button className="btn-flow flow-bar" disabled={busy || !text.trim()} onClick={send}>
            send
          </Button>
        </div>
      </div>
    </aside>
  );
}

/** HR: the chat on the Team page. The owner says how the team should change; HR answers, asks and says what it changed. */
export function Hr({ project, tick }: { project: string; tick: number }) {
  return <Chat project={project} tick={tick} words={HR} />;
}

/** The product manager: the chat on What's next, resizable from its left edge (`edge`). Its suggestions are the page's. */
export function PmChat({ project, tick, style, className, edge }: { project: string; tick: number; style?: CSSProperties; className?: string; edge?: ReactNode }) {
  return <Chat project={project} tick={tick} words={PM} style={style} className={className} edge={edge} />;
}
