// "Decided for you": what the CTO decided in the owner's place (`src/core/cto.ts`), newest first, folded at the foot of
// the Inbox list. Each row opens on what was asked, what was done, why and what was checked, and takes the owner's own
// answer to overrule it. An overrule that came too late (the run ended, the pull request merged) says so on the row.

import { useEffect, useState } from "react";
import type { DecisionView } from "../core/cto.ts";
import { ago, get, post, scoped } from "./api.ts";
import { projectHue, shortProject } from "./cards.tsx";
import { IssueRef } from "./IssueHover.tsx";
import { usePoll } from "./poll.ts";

interface Decisions {
  on: boolean;
  decisions: DecisionView[];
}

const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

/** The decisions matching the search box, by what was asked, decided and why. */
export function matchesDecision(d: Pick<DecisionView, "line" | "question" | "answer" | "why" | "project" | "issue">, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || [d.line, d.question, d.answer, d.why, d.project, d.issue ?? ""].some((t) => t.toLowerCase().includes(q));
}

/** What the row says once the owner overruled it: told to the session, or too late and why. */
export function overruledWords(o: NonNullable<DecisionView["overruled"]>): string {
  return o.sent ? `You overruled it: “${o.answer}”. The session was told.` : `You overruled it: “${o.answer}”. Too late to change this one: ${o.late ?? "nothing is running to change."}`;
}

function Row({ d, named, open, onToggle, onDone, onError }: { d: DecisionView; named: boolean; open: boolean; onToggle(): void; onDone(): void; onError(e: string): void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const overrule = () => {
    const answer = text.trim();
    if (!answer || busy) return;
    setBusy(true);
    post(scoped(`/cards/${d.id}/overrule`, d.project), { text: answer })
      .then(() => {
        setText("");
        onDone();
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <li className="ix-decided" data-decision={d.id} data-overruled={d.overruled ? "" : undefined}>
      <button type="button" className="ix-item" aria-expanded={open} onClick={onToggle}>
        <span className="ix-kind">{d.overruled ? "overruled" : "decided"}</span>
        <span className="ix-title">{d.line}</span>
        <span className="ix-meta">
          {named && (
            <>
              <span className="sq" aria-hidden="true" style={{ background: projectHue(d.project) }} />
              <span>{shortProject(d.project)}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          {d.issue && (
            <>
              <IssueRef project={d.project} issue={d.issue} className="ref" />
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>{ago(d.at)}</span>
        </span>
      </button>
      {open && (
        <div className="ix-decided-body">
          <dl>
            <dt>asked</dt>
            <dd>{firstLine(d.question)}</dd>
            <dt>decided</dt>
            <dd>{d.answer}</dd>
            <dt>why</dt>
            <dd>
              {d.why}
              {d.confidence ? ` (confidence: ${d.confidence})` : ""}
            </dd>
            {d.checked.length > 0 && (
              <>
                <dt>checked</dt>
                <dd>{d.checked.join(" · ")}</dd>
              </>
            )}
            {d.scope && (
              <>
                <dt>suggests</dt>
                <dd>{d.scope} (a change of scope: not applied, yours to decide)</dd>
              </>
            )}
          </dl>
          {d.overruled ? (
            <p className="ix-decided-said" data-late={d.overruled.sent ? undefined : ""}>
              {overruledWords(d.overruled)}
            </p>
          ) : (
            <form
              className="ix-decided-form"
              onSubmit={(e) => {
                e.preventDefault();
                overrule();
              }}
            >
              {d.choices.length > 0 && (
                <div className="ix-decided-choices">
                  {d.choices
                    .filter((c) => c !== d.answer)
                    .map((c) => (
                      <button key={c} type="button" className="ix-b2" aria-pressed={text === c} onClick={() => setText(c)}>
                        {c}
                      </button>
                    ))}
                </div>
              )}
              <div className="ix-reply">
                <input className="field" aria-label={`your own answer to overrule decision ${d.id}`} placeholder="your own answer" value={text} onChange={(e) => setText(e.target.value)} />
                <button type="submit" className="ix-b2" disabled={busy || !text.trim()}>
                  {busy ? "overruling…" : "overrule"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The fold. `openId` is a card's id from the address (`#/inbox/<id>`, as the daily list of decisions links it): when
 * it names a decision, the fold and that row open.
 */
export function Decided({ project, named, query, tick, openId, fold, onError }: { project: string | null; named: boolean; query: string; tick: number; openId: number | null; fold: [boolean, () => void]; onError(e: string): void }) {
  const [data, setData] = useState<Decisions | null>(null);
  const [again, setAgain] = useState(0);
  const [shown, setShown] = useState<number | null>(openId);
  usePoll<Decisions>(`decisions:${project ?? ""}`, (signal) => get<Decisions>(`/api/decisions${project ? `?project=${encodeURIComponent(project)}` : ""}`, signal), { every: () => 60_000, ok: (v) => Array.isArray(v?.decisions), onValue: setData }, [tick, again]);
  const all = data?.decisions ?? [];
  const linked = openId != null && all.some((d) => d.id === openId);
  useEffect(() => {
    if (linked) setShown(openId);
  }, [linked, openId]);
  const [kept, toggle] = fold;
  const open = kept || linked;
  const items = all.filter((d) => matchesDecision(d, query));
  if (!items.length) return null;
  return (
    <div className="ix-aside" data-decided>
      <button type="button" className="ix-fold" aria-expanded={open} onClick={toggle}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span>
          Decided for you <b>{items.length}</b> · by the CTO, each with why; overrule any
        </span>
      </button>
      {open && (
        <ul className="ix-parked" aria-label="Decided for you">
          {items.map((d) => (
            <Row key={d.id} d={d} named={named} open={shown === d.id} onToggle={() => setShown(shown === d.id ? null : d.id)} onDone={() => setAgain((n) => n + 1)} onError={onError} />
          ))}
        </ul>
      )}
    </div>
  );
}
