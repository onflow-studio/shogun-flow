import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ago, get, type HrMessage, type HrView, post, scoped, useNow } from "./api.ts";
import { Markdown } from "./Markdown.tsx";
import { usePoll } from "./poll.ts";
import { Ago, Button, Orb } from "./ui.tsx";

const STATUS: Record<HrView["status"], string> = {
  none: "say how the team should change",
  starting: "starting",
  working: "working",
  waiting: "asks you",
  idle: "listening",
  ended: "ended: say something to start again",
};

/** How long HR's session has been quiet, once it has been a minute. */
function Idle({ since }: { since: number }) {
  const now = useNow();
  if (now - since < 60_000) return null;
  return (
    <span className="whitespace-nowrap text-11 text-muted" title="HR's session ends on its own after an hour idle; the conversation stays">
      · idle {ago(since, now)}
    </span>
  );
}

function Message({ m, project, onView, onError }: { m: HrMessage; project: string; onView(v: HrView): void; onError(e: string): void }) {
  const [busy, setBusy] = useState(false);
  const pick = (option: number) => {
    setBusy(true);
    post<HrView>(scoped("/hr/answer", project), { message: m.id, option })
      .then(onView)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  const who = m.who === "owner" ? "you" : m.who === "hr" ? "hr" : m.who === "ask" ? "hr asks" : m.who === "change" ? "changed" : "note";
  const tone = m.who === "owner" ? "text-muted" : m.who === "ask" ? (m.status === "open" ? "text-signal" : "text-info") : m.who === "change" ? "text-accent" : m.who === "hr" ? "text-info" : "text-muted";
  // HR's lines carry a faint periwinkle edge, the owner's a faint cyan one.
  const edge = m.who === "owner" ? "edge-owner" : m.who === "hr" || m.who === "ask" ? "edge-hr" : "";
  return (
    <li className={`border-b border-border px-3 py-2 ${edge}`}>
      <div className="flex items-center gap-2 text-11">
        <span className={tone}>{who}</span>
        <span className="ml-auto text-muted">
          <Ago ts={m.ts} />
        </span>
      </div>
      {m.who === "hr" || m.who === "ask" ? (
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
 * HR: the chat on the Team page. The owner says how the team should change; HR answers here, asks
 * here with its choices, and says what it changed. Read again when the board changes, and every few
 * seconds while HR works.
 */
export function Hr({ project, tick }: { project: string; tick: number }) {
  const [view, setView] = useState<HrView | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const working = view?.status === "starting" || view?.status === "working";

  // Every 3 s while HR works, one read at a time; a failed one backs off.
  usePoll(
    project,
    (signal) => get<HrView>(scoped("/hr", project), signal),
    {
      every: () => (working ? 3000 : null),
      onValue: setView,
      onError: (e) => setError(e.message),
    },
    [tick, working],
  );

  const count = view?.messages.length ?? 0;
  useEffect(() => {
    // The list's own scroll, never the page's: on a phone the panels stack and the page would open at HR.
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [count]);

  const send = () => {
    const said = text.trim();
    if (!said || busy) return;
    setBusy(true);
    setError(null);
    post<HrView>(scoped("/hr", project), { text: said })
      .then((v) => (setView(v), setText("")))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const stop = () =>
    post<HrView>(scoped("/hr/end", project))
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
    <aside id="team-hr" aria-label="hr" className="flex min-h-0 flex-none flex-col border-border lg:w-[360px] lg:border-l max-lg:border-t">
      <div className={`flex h-8 flex-none items-center gap-2 border-b border-border px-3 ${working ? "flow-edge flow-edge-top" : ""}`} data-live={working || undefined}>
        <span className="label-caps">hr</span>
        {working && <Orb state="composing" label="hr is working" />}
        <span className={`truncate text-11 ${status === "waiting" ? "text-signal" : "text-muted"}`}>{STATUS[status]}</span>
        {live && view?.quietSince && <Idle since={view.quietSince} />}
        {live && (
          <button type="button" className="ml-auto whitespace-nowrap text-12 text-muted hover:text-text" onClick={stop} title="let HR's session go; the changes stay">
            end
          </button>
        )}
      </div>
      <ol ref={list} className="min-h-0 flex-1 overflow-auto" aria-live="polite" aria-relevant="additions">
        {!view?.messages.length && (
          <li className="px-3 py-3 text-12 text-muted">
            tell HR how the team should change: <span className="verbatim text-muted">add a security reviewer after the builder</span>, <span className="verbatim text-muted">run the planner every hour</span>, <span className="verbatim text-muted">use a cheaper model for the ci-fixer</span>. it writes role files in .shogun/roles/ and the settings, and leaves them uncommitted.
          </li>
        )}
        {view?.messages.map((m) => (
          <Message key={m.id} m={m} project={project} onView={setView} onError={setError} />
        ))}
      </ol>
      <div className="flex-none border-t border-border p-3">
        {error && <div className="verbatim mb-2 text-12 text-danger">{error}</div>}
        {view?.attach && <div className="verbatim mb-2 truncate text-11 text-muted" title="watch HR's session from a terminal">{view.attach}</div>}
        <div className="flex items-end gap-2">
          <textarea className="field h-auto min-h-16 flex-1 resize-y py-1.5" rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={status === "waiting" ? "or answer in your own words" : "say how the team should change"} aria-label="message to hr" />
          <Button className="btn-flow flow-bar" disabled={busy || !text.trim()} onClick={send}>
            send
          </Button>
        </div>
      </div>
    </aside>
  );
}
