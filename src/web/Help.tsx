import { useEffect, useRef, type ReactNode } from "react";
import { BOUNDARY, CARDS, CLOSED_FILES, SANDBOX, docs, GH_MAY, GUARD, type HelpSection, helpShortcuts, HOW_IT_WORKS, labels, OUTCOMES, PAGES, ROLE_PLACES, SEVERAL, STOPPING, TRIAGE, TRUST, TRUST_BREAKS } from "./help.ts";

/**
 * The conventions on one screen: how it works, the pages, shortcuts, labels, cards, outcomes, roles, the guard,
 * merging and several repositories. `at` opens it at one of them, marked: a page's "how this works" link.
 */
export function Help({ many, ready, hold, at, onClose }: { many: boolean; ready: string; hold: string; at?: HelpSection; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    if (at) ref.current?.querySelector(`[data-help="${at}"]`)?.scrollIntoView?.({ block: "start" });
  }, [at]);
  const mark = (section: HelpSection) => ({ section, at: at === section });
  return (
    <div className="help-backdrop" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="help" tabIndex={-1} className="help" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-top px-4 py-2">
          <h2 className="flex-1 text-15 font-medium">help</h2>
          <a href={docs(at ?? "what-it-does")} target="_blank" rel="noreferrer" className="text-12">
            README
          </a>
          <button type="button" className="text-12 text-muted hover:text-text" onClick={onClose}>
            esc
          </button>
        </div>
        <div className="help-grid p-4">
          <Section title="how it works" {...mark("what-it-does")}>
            {HOW_IT_WORKS.map((step, i) => (
              <Row key={i} term={<span className="text-muted">{i + 1}</span>} text={step} narrow />
            ))}
          </Section>
          <Section title="pages" {...mark("the-board")}>
            {PAGES.map((p) => (
              <Row key={p.page} term={<span className="text-text">{p.page}</span>} text={p.shows} />
            ))}
          </Section>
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
          <Section title="roles" {...mark("roles")}>
            <p className="text-muted">a role is a markdown file: frontmatter and the prompt a session starts with. copy a built-in one to .shogun/roles/ to change it; any other file there adds one.</p>
            {ROLE_PLACES.map((r) => (
              <Row key={r.on} term={<span className="verbatim text-info">{r.on}</span>} text={r.runs} />
            ))}
            <p className="mt-1 text-muted">a role's page on team lists the placeholders its prompt uses, and warns about one that is never filled there.</p>
            <p className="mt-1 text-muted">{TRIAGE}</p>
          </Section>
          <Section title="what you trust" {...mark("how-agents-may-act")}>
            <p className="text-muted">{TRUST}</p>
            <p className="mt-1 text-muted">{TRUST_BREAKS}</p>
            <p className="mt-1 text-muted">{BOUNDARY}</p>
          </Section>
          <Section title="the guard refuses">
            {GUARD.map((g) => (
              <p key={g} className="text-muted">
                {g}
              </p>
            ))}
            <p className="mt-1 text-muted">gh runs outside the sandbox, so the guard is its only boundary, and goes by an allowlist. what gh may do:</p>
            {GH_MAY.map((g) => (
              <p key={g} className="text-muted">
                {g}
              </p>
            ))}
            <p className="mt-1 text-muted">a second layer, for what a push or a gh call means. with prompts on, every command becomes a card instead.</p>
            <p className="mt-1 text-muted">{CLOSED_FILES}</p>
            <p className="mt-1 text-muted">{SANDBOX}</p>
          </Section>
          <Section title="stopping">
            {STOPPING.map((s) => (
              <Row key={s.what} term={<span className="verbatim text-info">{s.what}</span>} text={s.how} />
            ))}
          </Section>
          <Section title="only the owner decides" {...mark("merging-from-the-board")}>
            <p className="text-muted">merging pull requests (or turning auto-merge on), secrets, production.</p>
            <p className="mt-1 text-muted">agents never merge: the daemon does, on your click or with auto-merge.</p>
            <p className="mt-1 text-muted">merge merges a green pull request without conflicts; revert on done opens a revert pull request that waits for your click.</p>
          </Section>
          <Section title="several repositories" {...mark("several-repositories")}>
            {SEVERAL.map((line) => (
              <p key={line} className="text-muted">
                {line}
              </p>
            ))}
          </Section>
        </div>
      </div>
    </div>
  );
}

function Section({ title, section, at, children }: { title: string; section?: HelpSection; at?: boolean; children: ReactNode }) {
  return (
    <section className="min-w-0 scroll-mt-14" data-help={section} data-at={at || undefined}>
      <h3 className={`mb-2 text-12 ${at ? "text-accent" : "text-muted"}`}>{title}</h3>
      <div className="flex flex-col gap-1 text-12">{children}</div>
    </section>
  );
}

function Row({ term, text, narrow }: { term: ReactNode; text: string; narrow?: boolean }) {
  return (
    <div className="flex gap-3">
      <span className={`${narrow ? "w-[2ch]" : "w-[16ch]"} flex-none`}>{term}</span>
      <span className="min-w-0 text-muted">{text}</span>
    </div>
  );
}
