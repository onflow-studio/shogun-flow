import { useEffect, useRef, type ReactNode } from "react";
import { CARDS, docs, GUARD, helpShortcuts, labels, OUTCOMES, STOPPING } from "./help.ts";

/** The conventions on one screen: shortcuts, labels, cards, outcomes, the guard and what only the owner decides. */
export function Help({ many, ready, hold, onClose }: { many: boolean; ready: string; hold: string; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="help-backdrop" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="help" tabIndex={-1} className="help" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-border px-4 py-2">
          <h2 className="flex-1 text-15 font-medium">help</h2>
          <a href={docs("what-it-does")} target="_blank" rel="noreferrer" className="text-12">
            README
          </a>
          <button type="button" className="text-12 text-muted hover:text-text" onClick={onClose}>
            esc
          </button>
        </div>
        <div className="help-grid p-4">
          <Section title="keyboard">
            {helpShortcuts(many).map((s) => (
              <Row key={s.keys} term={<kbd className="help-key">{s.keys}</kbd>} text={s.does} />
            ))}
          </Section>
          <Section title="labels">
            {labels(ready, hold).map((l) => (
              <Row key={l.label} term={<span className="verbatim text-info">{l.label}</span>} text={l.does} />
            ))}
          </Section>
          <Section title="cards in the inbox">
            {CARDS.map((c) => (
              <Row key={c.kind} term={<span className="text-signal">{c.kind}</span>} text={c.answer} />
            ))}
            <p className="mt-1 text-muted">the inbox is the only place you answer anything. a lettered choice answers with its key.</p>
          </Section>
          <Section title="outcomes">
            {OUTCOMES.map((o) => (
              <Row key={o.line} term={<span className="verbatim text-accent">{o.line}</span>} text={o.means} />
            ))}
          </Section>
          <Section title="the guard refuses">
            {GUARD.map((g) => (
              <p key={g} className="text-muted">
                {g}
              </p>
            ))}
            <p className="mt-1 text-muted">a guard against known mistakes, not a sandbox.</p>
          </Section>
          <Section title="stopping">
            {STOPPING.map((s) => (
              <Row key={s.what} term={<span className="verbatim text-info">{s.what}</span>} text={s.how} />
            ))}
          </Section>
          <Section title="only the owner decides">
            <p className="text-muted">merging pull requests (or turning auto-merge on), secrets, production.</p>
            <p className="mt-1 text-muted">agents never merge: the daemon does, on your click or with auto-merge.</p>
          </Section>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="mb-2 text-12 text-muted">{title}</h3>
      <div className="flex flex-col gap-1 text-12">{children}</div>
    </section>
  );
}

function Row({ term, text }: { term: ReactNode; text: string }) {
  return (
    <div className="flex gap-3">
      <span className="w-[16ch] flex-none">{term}</span>
      <span className="min-w-0 text-muted">{text}</span>
    </div>
  );
}
