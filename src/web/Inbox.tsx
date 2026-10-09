import { useEffect, useRef, useState } from "react";
import { issueRef, link, post, scoped, type BoardCard } from "./api.ts";
import { runPage } from "./history.ts";
import { Ago, Button, Empty, ProjectName, RoleSquare, typing } from "./ui.tsx";

const LETTERS = "abcdefgh";

function prUrl(card: BoardCard): string | null {
  return card.detail?.match(/https:\/\/\S+\/pull\/\d+/)?.[0] ?? null;
}

export function CardView({ card, focused, roleIndex, onFocus, onError, fresh, named }: { card: BoardCard; focused: boolean; roleIndex: number; onFocus(): void; onError(e: string): void; fresh: boolean; named: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);

  const send = (body: { option?: number; text?: string }) => {
    setBusy(true);
    post(scoped(`/cards/${card.id}/answer`, card.project), body)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  const url = prUrl(card);
  const acknowledge = card.kind === "report" || (card.kind === "blocked" && !card.choices.length);
  const takesText = card.kind !== "report" && card.kind !== "plan" && card.kind !== "failed" && card.kind !== "proposal";

  return (
    <div ref={ref} onClick={onFocus} className={`focusable flow-edge flow-edge-signal border-b border-border bg-surface px-4 py-3 ${focused ? "focused" : ""} ${fresh ? "arrive" : ""}`} data-card={card.id}>
      <div className="flex items-center gap-2 text-12 text-muted">
        {named && (
          <>
            <ProjectName project={card.project} className="flex-none max-md:max-w-[40%]" />
            <span className="text-dim" aria-hidden="true">·</span>
          </>
        )}
        <span className="dot" aria-hidden="true" style={{ background: card.kind === "report" || card.kind === "plan" || card.kind === "proposal" ? "var(--color-accent)" : card.kind === "failed" ? "var(--color-danger)" : "var(--color-signal)" }} />
        <span className="flex-none">{card.kind === "ask" ? "question" : card.kind === "screen" ? "prompt on screen" : card.kind === "report" ? (card.run?.merged_at ? "merged" : "ready for review") : card.kind === "plan" ? "plan ready" : card.kind === "proposal" ? "HR proposes" : card.kind}</span>
        <span className="text-dim" aria-hidden="true">·</span>
        <RoleSquare index={roleIndex} />
        <span>{card.run?.role ?? (card.kind === "proposal" ? "HR" : "agent")}</span>
        {card.run && (
          <a className="verbatim truncate" href={link(`/${runPage(card.run)}/${card.run.id}`, card.project)} onClick={(e) => e.stopPropagation()}>
            {issueRef(card.run.issue)} {card.run.title}
          </a>
        )}
        <span className="ml-auto flex-none text-11 text-muted"><Ago ts={card.ts} /></span>
      </div>

      <div className="verbatim mt-2 text-15 font-medium text-text">{card.question}</div>
      {card.detail && <pre className="screen mt-2 max-h-56 p-2 text-muted">{card.detail}</pre>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {card.choices.map((choice, i) => (
          <Button key={i} className={card.recommended === i ? "btn-recommended" : ""} shortcut={focused ? LETTERS[i] : undefined} disabled={busy} onClick={() => send({ option: i })} title={choice.description}>
            <span className="verbatim max-w-[48ch] truncate">{choice.label.replace(/\s*\(recommended\)\s*/i, "")}</span>
            {card.recommended === i && <span className="text-11 text-info">recommended</span>}
          </Button>
        ))}
        {url && (
          <a className="btn no-underline" href={url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            <span className="label">open pull request</span>
          </a>
        )}
        {acknowledge && (
          <Button variant={url ? "primary" : "secondary"} shortcut={focused ? "a" : undefined} disabled={busy} onClick={() => send({})}>
            done
          </Button>
        )}
        {card.kind !== "report" && (
          <Button variant="ghost" disabled={busy} onClick={() => post(scoped(`/cards/${card.id}/dismiss`, card.project)).catch((e: Error) => onError(e.message))}>
            dismiss
          </Button>
        )}
      </div>

      {takesText && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            send({ text: text.trim() });
            setText("");
          }}
        >
          <input className="field flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder={card.choices.length ? "or answer in your own words" : "reply to the agent"} />
          <Button type="submit" disabled={busy || !text.trim()}>
            send
          </Button>
        </form>
      )}
    </div>
  );
}

/**
 * The cards that need you. With more than one project: every project's cards, each with its
 * project's name, or one project's when `filter` names it.
 */
export function Inbox({ cards: every, projects, filter, working, dry, roleIndex, onError }: { cards: BoardCard[]; projects: string[]; filter: string | null; working: number; dry: boolean; roleIndex(role: string): number; onError(e: string): void }) {
  const many = projects.length > 1;
  const cards = filter ? every.filter((c) => c.project === filter) : every;
  const [focus, setFocus] = useState(0);
  const seen = useRef<Set<number> | null>(null);
  const fresh = new Set<number>();
  // The first look only takes note; a card that lands afterwards glows.
  if (seen.current) for (const c of cards) if (!seen.current.has(c.id)) fresh.add(c.id);
  useEffect(() => {
    seen.current = new Set(cards.map((c) => c.id));
  });
  const at = Math.min(focus, Math.max(0, cards.length - 1));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || !cards.length) return;
      const card = cards[at]!;
      if (e.key === "j" || e.key === "ArrowDown") setFocus(Math.min(cards.length - 1, at + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setFocus(Math.max(0, at - 1));
      else if (e.key === "Enter" && card.run) location.hash = link(`/${runPage(card.run)}/${card.run.id}`, card.project);
      else {
        const i = LETTERS.indexOf(e.key);
        if (i < 0) return;
        if (i < card.choices.length) post(scoped(`/cards/${card.id}/answer`, card.project), { option: i }).catch((err: Error) => onError(err.message));
        else if (i === 0 && (card.kind === "report" || (card.kind === "blocked" && !card.choices.length))) post(scoped(`/cards/${card.id}/answer`, card.project), {}).catch((err: Error) => onError(err.message));
        else return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cards, at, onError]);

  const chips = many && (
    <nav className="flex flex-wrap gap-2 border-b border-border px-3 py-2 text-12" aria-label="filter by project">
      <a href="#/inbox" className="chip no-underline" aria-current={filter ? undefined : "page"}>
        all <span className={every.length ? "text-signal" : "text-muted"}>{every.length}</span>
      </a>
      {projects.map((p) => {
        const n = every.filter((c) => c.project === p).length;
        return (
          <a key={p} href={link("/inbox", p)} className="chip no-underline" aria-current={filter === p ? "page" : undefined}>
            <ProjectName project={p} />
            <span className={n ? "text-signal" : "text-muted"}>{n}</span>
          </a>
        );
      })}
    </nav>
  );
  return (
    <div className="mx-auto max-w-[960px]">
      {chips}
      {cards.length ? (
        cards.map((card, i) => <CardView key={card.id} card={card} focused={i === at} roleIndex={roleIndex(card.run?.role ?? "")} onFocus={() => setFocus(i)} onError={onError} fresh={fresh.has(card.id)} named={many && !filter} />)
      ) : (
        <Empty title="0 need you" hint={working ? "the army is working" : dry ? "nothing running: the project is off" : "nothing running"} docs="the-board" {...(working ? { orb: "working" as const } : {})} />
      )}
    </div>
  );
}
