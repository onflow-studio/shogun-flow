// The issues Jarvis names, as floating cards beside the orb: what each is about and where it stands, newest on top.
import { useEffect, useState } from "react";
import { get, issueRef, link, scoped } from "./api.ts";

export interface Mention {
  project: string;
  issue: string;
}

interface IssueCard {
  project: string;
  issue: string;
  title: string;
  url: string;
  state: string | null;
  labels: string[];
  summary: string;
  line: { line: string; now: string; stage: string; pr: number | null; page: string } | null;
}

/** At most this many cards at once; an older one leaves when a new one comes. */
export const FLOATS_MAX = 3;

/** The cards with the newly named first, each once, at most `FLOATS_MAX`. */
export function withMentions(shown: Mention[], named: Mention[]): Mention[] {
  const same = (a: Mention, b: Mention) => a.project === b.project && a.issue.toLowerCase() === b.issue.toLowerCase();
  const fresh = named.filter((m, i) => named.findIndex((n) => same(n, m)) === i);
  return [...fresh, ...shown.filter((s) => !fresh.some((f) => same(f, s)))].slice(0, FLOATS_MAX);
}

const short = (project: string) => project.slice(project.indexOf("/") + 1);

export function IssueFloats({ shown, onClose }: { shown: Mention[]; onClose(m: Mention): void }) {
  if (!shown.length) return null;
  return (
    <aside aria-label="issues Jarvis named" className="pointer-events-none absolute inset-y-4 right-4 z-10 flex w-[min(340px,30%)] flex-col gap-3 overflow-y-auto [scrollbar-width:none] max-xl:hidden">
      {shown.map((m) => (
        <Float key={`${m.project}#${m.issue}`} mention={m} onClose={() => onClose(m)} />
      ))}
    </aside>
  );
}

function Float({ mention, onClose }: { mention: Mention; onClose(): void }) {
  const [card, setCard] = useState<IssueCard | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    get<IssueCard>(scoped(`/issues/${encodeURIComponent(mention.issue)}/card`, mention.project), ctl.signal)
      .then(setCard)
      .catch((e: Error) => !ctl.signal.aborted && setFailed(e.message));
    return () => ctl.abort();
  }, [mention.project, mention.issue]);

  return (
    <article className="pointer-events-auto flex-none rounded-[4px] border border-border bg-surface/95 text-left shadow-[0_8px_30px_rgba(0,0,0,0.5)] backdrop-blur-sm">
      <header className="flex items-center gap-2 border-b border-border bg-raised px-3 py-1.5 text-12">
        <span className="font-semibold text-accent">{issueRef(mention.issue)}</span>
        <span className="truncate text-muted">{short(mention.project)}</span>
        {card?.state && <span className="ml-auto flex-none text-11 text-muted">{card.state}</span>}
        <button type="button" className={`${card?.state ? "" : "ml-auto "}flex-none rounded-row px-1 text-muted hover:text-text focus-visible:text-text`} onClick={onClose} aria-label={`close ${issueRef(mention.issue)}`}>
          ×
        </button>
      </header>
      <div className="grid gap-2 px-3 py-2.5">
        {!card ? (
          <p className="text-12 text-muted">{failed ?? "reading the issue"}</p>
        ) : (
          <>
            <h3 className="text-14 leading-snug text-text">{card.title}</h3>
            {card.line && (
              <p className="text-12 text-accent" title={card.line.line}>
                {card.line.now}
                {card.line.pr !== null && <span className="text-muted"> · PR #{card.line.pr}</span>}
              </p>
            )}
            {card.summary && <p className="line-clamp-5 text-12 leading-relaxed text-muted">{card.summary}</p>}
            {card.labels.length > 0 && <p className="truncate text-11 text-dim">{card.labels.join(" · ")}</p>}
            <div className="flex gap-4 text-12">
              {card.line && (
                <a className="text-muted hover:text-text" href={link(card.line.page, card.project)}>
                  on the board
                </a>
              )}
              {card.url && (
                <a className="text-muted hover:text-text" href={card.url} target="_blank" rel="noreferrer">
                  open in the tracker ↗
                </a>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  );
}
