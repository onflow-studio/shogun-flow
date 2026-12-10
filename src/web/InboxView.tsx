// The redesign's Inbox (SPEC "Inbox"): what needs the owner, as a 380px list and the open decision beside it. Only the
// cards the owner can finish from the card; the ones set aside for now (checking, queued, snoozed) fold at the list's
// foot. Each card keeps the old inbox's behaviour: its choices, a reply in the owner's words, allow or deny, merge
// through the Merge page's endpoint, snooze (`z`), dismiss; j/k move, Enter opens, `#/inbox/<id>` lands on one.
// Its CSS is `inbox.css`.

import "./inbox.css";
import { type CSSProperties, Fragment, useEffect, useMemo, useRef, useState } from "react";
import { BY_HAND, GRANT } from "../core/grants.ts";
import { HELD, MERGE_QUEUED } from "../core/types.ts";
import { type InboxItem, inboxView } from "../inbox.ts";
import { answering, type Failure, isLeaving, useAnswering } from "./answering.ts";
import { type BoardCard, issueRef, post, scoped } from "./api.ts";
import { pressChoice } from "./arm.ts";
import { projectHue, shortProject, splitArea } from "./cards.tsx";
import { Decided } from "./Decided.tsx";
import { factKey, type MergeFact, useMergeFacts } from "./Inbox.tsx";
import { agentText, askOf, inSections, isHumanTask, kindLabel, matches, shortAge, shownLabels, sourceName, writer } from "./inboxView.ts";
import { fetchCard, type IssueCardData, IssueRef, withRefs } from "./IssueHover.tsx";
import { Markdown } from "./Markdown.tsx";
import { CHECKS, reviewLabel } from "./Merge.tsx";
import { MicButton } from "./MicButton.tsx";
import { type BoardViewProps, PageHeader } from "./Shell.tsx";
import { PanelEdge, roleHue, typing, usePanelWidth } from "./ui.tsx";

const LETTERS = "abcdefgh";

/** The built-in roles' hues, for the square beside "What the … wrote" where the project's roles are not at hand. */
const ROLE_HUES: Record<string, string> = { builder: "#39FF9E", "ci-fixer": "#EDE95C", reviewer: "#A9B8C2", planner: "#FF9CC2", "security-reviewer": "#A6E22E", "ux-reviewer": "#C792EA", triage: "#D8C8A0", "product-manager": "#8C9EFF" };

/** The issue a card is about, as `project|id`, for its card data. */
const issueKey = (i: InboxItem) => (i.issue ? `${i.card.project}|${i.issue.id}` : null);

/** Each item's issue as the card endpoint gives it (title, address, labels, description), read once and kept. */
function useIssueCards(items: InboxItem[]): Map<string, IssueCardData> {
  const [cards, setCards] = useState<Map<string, IssueCardData>>(new Map());
  const wanted = [...new Set(items.map(issueKey).filter((k): k is string => !!k))].sort().join(",");
  useEffect(() => {
    let alive = true;
    for (const k of wanted ? wanted.split(",") : []) {
      const at = k.indexOf("|");
      void fetchCard(k.slice(0, at), k.slice(at + 1)).then((x) => {
        if (!alive || !x || !("title" in x)) return;
        setCards((m) => (m.get(k) === x ? m : new Map(m).set(k, x)));
      });
    }
    return () => void (alive = false);
  }, [wanted]);
  return cards;
}

/** A fold this browser keeps open or closed by name. */
function useFold(name: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(`shogun.fold.${name}`) === "open";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(`shogun.fold.${name}`, open ? "closed" : "open");
    } catch {}
  };
  return [open, toggle];
}

const clockOf = (ts: number) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** One set of cards out of the list for now, folded at its foot: what they are and when they come back. */
function AsideFold({ name, label, why, cards, named, query, back }: { name: string; label: string; why: string; cards: BoardCard[]; named: boolean; query: string; back(card: BoardCard): string }) {
  const [open, toggle] = useFold(name);
  const items = inboxView(cards)
    .flatMap((g) => g.items)
    .filter((i) => matches(i, query))
    .sort((a, b) => (a.card.snoozed_until ?? 0) - (b.card.snoozed_until ?? 0));
  if (!items.length) return null;
  return (
    <div className="ix-aside" data-snoozed={name.replace("inbox-", "")}>
      <button type="button" className="ix-fold" aria-expanded={open} onClick={toggle}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span>
          {label} <b>{items.length}</b> · {why}
        </span>
      </button>
      {open && (
        <ul className="ix-parked" aria-label={`${label} cards`}>
          {items.map((i) => (
            <li key={i.card.id} className="ix-item" data-snoozed-card={i.card.id}>
              <span className="ix-kind">{kindLabel(i.verb)}</span>
              <span className="ix-title">{splitArea(i.title).title}</span>
              <span className="ix-meta">
                {named && (
                  <>
                    <span className="sq" aria-hidden="true" style={{ background: projectHue(i.card.project) }} />
                    <span>{shortProject(i.card.project)}</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                {i.issue && (
                  <>
                    <IssueRef project={i.card.project} issue={i.issue.id} className="ref" />
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span data-back-at>{back(i.card)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The cards set aside: queued merges, merges being checked, and the ones the owner snoozed. */
function Aside({ cards, named, query }: { cards: BoardCard[]; named: boolean; query: string }) {
  const held = cards.filter((c) => c.snoozed_until === HELD);
  const queued = cards.filter((c) => c.snoozed_until === MERGE_QUEUED);
  const snoozed = cards.filter((c) => c.snoozed_until !== HELD && c.snoozed_until !== MERGE_QUEUED);
  return (
    <>
      <AsideFold name="inbox-checking" label="Checking" why="back once they can be merged" cards={held} named={named} query={query} back={() => "back once it can be merged"} />
      <AsideFold name="inbox-queued" label="Queued" why="merge on their own once green" cards={queued} named={named} query={query} back={() => "merges once green"} />
      <AsideFold name="inbox-snoozed" label="Snoozed" why="back as new when the time comes" cards={snoozed} named={named} query={query} back={(c) => (c.snoozed_until != null ? `back at ${clockOf(c.snoozed_until)}` : "")} />
    </>
  );
}

/** One item in the list: its kind, the issue's title, then the project, the reference and the age. */
function ItemRow({ item, labels, selected, named, now, failed, onSelect }: { item: InboxItem; labels: string[] | undefined; selected: boolean; named: boolean; now: number; failed: boolean; onSelect(): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const { card } = item;
  const task = card.kind === "task" || isHumanTask(labels);
  return (
    <button ref={ref} type="button" className="ix-item" aria-current={selected ? "true" : undefined} onClick={onSelect} data-card={card.id} data-failed={failed || undefined}>
      <span className="ix-kind" data-task={task || undefined}>
        {kindLabel(item.verb, labels)}
      </span>
      <span className="ix-title">{splitArea(item.title).title}</span>
      <span className="ix-meta">
        {named && (
          <>
            <span className="sq" aria-hidden="true" style={{ background: projectHue(card.project) }} />
            <span>{shortProject(card.project)}</span>
          </>
        )}
        {named && item.issue && <span aria-hidden="true">·</span>}
        {item.issue && <IssueRef project={card.project} issue={item.issue.id} className="ref" />}
        {failed && (
          <span className="ix-failed" data-failed-mark>
            did not go through
          </span>
        )}
        <span className="age">{shortAge(now - card.ts)}</span>
      </span>
    </button>
  );
}

/** The pull request's address: the Merge page's, the card's, else made from a GitHub issue's address. */
function prUrlOf(item: InboxItem, merge: MergeFact | undefined, issueUrl: string | null): string | null {
  const pr = item.card.run?.pr;
  if (merge?.item.prUrl) return merge.item.prUrl;
  if (item.prUrl) return item.prUrl;
  if (pr && issueUrl && /github\.com\/[^/]+\/[^/]+\/issues\/\d+/.test(issueUrl)) return issueUrl.replace(/\/issues\/\d+.*$/, `/pull/${pr}`);
  return null;
}

/** The pull request's facts for a merge, in one quiet line: checks, review, files, conflicts, what is being done. */
function mergeLine(merge: MergeFact): string {
  const pr = merge.item;
  const parts = [pr.checks ? CHECKS[pr.checks]!.label : "checks unknown", reviewLabel(pr.review)];
  if (pr.files !== null) parts.push(`${pr.files} ${pr.files === 1 ? "file" : "files"} changed`);
  parts.push(pr.mergeable === false ? "conflicts" : pr.mergeable ? "no conflicts" : "conflicts unknown");
  if (pr.held) parts.push(`label ${merge.holdLabel}`);
  if (pr.doing) parts.push(pr.doing);
  return parts.join(" · ");
}

/** The ask's words: a command in backticks as code, the references in it hoverable. */
function AskText({ text, project }: { text: string; project: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : <span key={i}>{withRefs(part, project)}</span>))}
    </>
  );
}

const KINDS_WITH_SCREEN = new Set(["permission", "screen", "idle"]);

/**
 * The values a grant still needs, typed once on this machine: one hidden field per secret, labelled
 * with its name. What is typed lives in this form's state alone, cleared once it is posted.
 */
function GrantForm({ names, project, busy, onGrant }: { names: string[]; project: string; busy: boolean; onGrant(values: Record<string, string>): Promise<unknown> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  return (
    <form
      className="ix-grant"
      data-grant
      onSubmit={(e) => {
        e.preventDefault();
        void onGrant(values).finally(() => setValues({}));
      }}
    >
      {names.map((name) => (
        <label key={name}>
          <span className="mono">{name}</span>
          <input type="password" autoComplete="off" spellCheck={false} className="field" value={values[name] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))} data-secret={name} />
          <span className="ix-explain">kept on this machine for {project}; never shown again</span>
        </label>
      ))}
      <button type="submit" className="ix-b1" disabled={busy || names.some((name) => !values[name]?.trim())}>
        Grant
      </button>
    </form>
  );
}

/** How to reach the owner's own session in the run's worktree: the attach command, selected whole in one click. */
function AttachLine({ command }: { command: string }) {
  return (
    <div className="ix-attach" data-attach>
      <span className="ix-explain">Your Claude Code session is open in the run's worktree. In a terminal on this machine:</span>
      <span className="mono verbatim select-all">{command}</span>
    </div>
  );
}

/** An issue's description as markdown: one run together into a line split back at its section words, a written one as it is. */
const sectioned = (text: string) => (text.includes("\n") ? text : inSections(text));

/** The open item: where it comes from, what it is for, the ask, its own choices, and what the agent wrote. */
function ItemDetail({ item, issue, merge, now, failure, onBack, onError, onSend, mergeArmed, setMergeArmed, choiceArmed, setChoiceArmed, missing, always, setAlways, onGrant, attached, onByHand }: { item: InboxItem; issue: IssueCardData | undefined; merge: MergeFact | undefined; now: number; failure: Failure | undefined; onBack(): void; onError(e: string): void; onSend(run: () => Promise<unknown>, draft?: string): void; mergeArmed: boolean; setMergeArmed(on: boolean): void; choiceArmed: number | null; setChoiceArmed(i: number | null): void; missing: string[] | null; always: boolean; setAlways(on: boolean): void; onGrant(values?: Record<string, string>): Promise<unknown>; attached: string | null; onByHand(): Promise<unknown> }) {
  const { card } = item;
  const run = card.run;
  const project = card.project;
  // A reply that did not go through comes back with the card, as it was typed.
  const [text, setText] = useState(failure?.text ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const act = (p: Promise<unknown>) => {
    setBusy(true);
    p.catch((e: Error) => onError(e.message)).finally(() => setBusy(false));
  };
  // Answering, dismissing, snoozing and merging take the card off the board at the click; the request goes meanwhile.
  const answer = (body: { option?: number; text?: string }) => onSend(() => post(scoped(`/cards/${card.id}/answer`, project), body), body.text);
  const dismiss = () => onSend(() => (card.kind === "report" ? post(scoped(`/cards/${card.id}/answer`, project), {}) : post(scoped(`/cards/${card.id}/dismiss`, project))));
  const snooze = () => onSend(() => post(scoped(`/cards/${card.id}/snooze`, project)));
  const doMerge = () => {
    setMergeArmed(false);
    if (run?.pr) onSend(() => post(scoped(`/merge/${run.pr}`, project)));
  };
  const press = (i: number) => {
    const p = pressChoice(choiceArmed, card.choices, i);
    setChoiceArmed(p.armed);
    if (p.armed !== null) setMergeArmed(false);
    // "Do it for me" grants what the project keeps; the values it lacks are typed below. "I'll do it" opens the owner's session, shown below.
    if (p.act && card.choices[i]?.label === GRANT) act(onGrant());
    else if (p.act && card.choices[i]?.label === BY_HAND) act(onByHand());
    else if (p.act) answer({ option: i });
  };
  // The session's attach command: the card keeps it once its choices changed, the click's answer has it at once.
  const attach = card.choices.find((c) => c.attach)?.attach ?? attached;

  const labels = issue?.labels ?? [];
  // A task card is the owner's own: its kind shows before the card endpoint answers with the labels.
  const own = card.kind === "task";
  const task = own || isHumanTask(labels);
  const issueUrl = item.issue?.url ?? issue?.url ?? null;
  const prUrl = prUrlOf(item, merge, issueUrl);
  const ask = askOf(item, issue?.summary);
  // A task card keeps the issue's description itself, whole; on another card about a task it is the card endpoint's.
  const description = own ? sectioned(item.message ?? "") : issue?.body || (issue?.summary ? inSections(issue.summary) : "");
  const wrote = own ? null : agentText(item, ask);
  const screen = item.screen && KINDS_WITH_SCREEN.has(card.kind);
  const isMerge = item.verb === "MERGE";
  const refused = isMerge ? (merge ? merge.item.refused : "reading the pull request") : null;
  const choices = card.choices.map((c, i) => ({ c, i })).filter(({ c }) => !c.takesText);
  // The first choice, or the one the agent recommends, is the primary button; a merge's own button comes first.
  const primary = isMerge ? -1 : (card.recommended ?? choices[0]?.i ?? -1);
  const by = writer(item);
  const hue = run ? (ROLE_HUES[run.role] ?? roleHue(0)) : "var(--color-info)";

  return (
    <article className="ix-detail-in" data-open-card={card.id}>
      <div className="ix-top">
        <button type="button" className="ix-back" onClick={onBack}>
          ← Inbox
        </button>
        <span className="sq" aria-hidden="true" style={{ background: projectHue(project) }} />
        <span className="ix-project">{shortProject(project)}</span>
        {item.issue && (
          <>
            <span aria-hidden="true">·</span>
            {issueUrl ? (
              <a className="ix-src mono" href={issueUrl} target="_blank" rel="noopener noreferrer">
                {issueRef(item.issue.id)} in {sourceName(issueUrl)} ↗
              </a>
            ) : (
              <span className="mono">{issueRef(item.issue.id)}</span>
            )}
          </>
        )}
        {run?.pr && (
          <>
            <span aria-hidden="true">·</span>
            {prUrl ? (
              <a className="ix-src" href={prUrl} target="_blank" rel="noopener noreferrer">
                PR #{run.pr} ↗
              </a>
            ) : (
              <span>PR #{run.pr}</span>
            )}
          </>
        )}
        <span className="age">{shortAge(now - card.ts) === "now" ? "just now" : `${shortAge(now - card.ts)} ago`}</span>
      </div>

      <div className="ix-body">
        <div>
          <div className="ix-kind" data-task={task || undefined}>
            {kindLabel(item.verb, labels)}
          </div>
          <h2 className="ix-h">{splitArea(item.title).title}</h2>
          {!task && ask.purpose && (
            <p className="ix-for" data-purpose>
              {ask.purpose}
            </p>
          )}
          {task && shownLabels(labels).length > 0 && (
            <div className="ix-labels" data-labels>
              {shownLabels(labels).map((l) => (
                <span key={l} className="ix-label">
                  {l}
                </span>
              ))}
            </div>
          )}
        </div>

        {task && (description || (own && issueUrl)) && (
          <section className="ix-issue" data-issue-text>
            <h3>The issue</h3>
            {description && <Markdown text={description} project={project} className="ix-prose" />}
            {issueUrl && (
              <a className="ix-src" href={issueUrl} target="_blank" rel="noopener noreferrer">
                Open the issue in {sourceName(issueUrl)} ↗
              </a>
            )}
          </section>
        )}

        <div className="ix-ask" data-task={task || undefined} data-needs>
          <AskText text={ask.ask} project={project} />
        </div>

        <div className="ix-acts">
          {failure && (
            <p className="ix-explain ix-warn verbatim" role="alert" data-failure>
              <b>Did not go through.</b> {failure.error}
            </p>
          )}
          <div className="ix-row" data-actions>
            {isMerge &&
              (refused ? (
                <button type="button" className="ix-b1" disabled>
                  Merge
                </button>
              ) : merge?.item.queued ? (
                <button type="button" className="ix-b1" disabled>
                  Queued
                </button>
              ) : mergeArmed ? (
                <>
                  <button type="button" className="ix-b1" disabled={busy} onClick={doMerge} aria-keyshortcuts="m">
                    Merge it ({merge?.method ?? "squash"})
                  </button>
                  <button type="button" className="ix-b2" onClick={() => setMergeArmed(false)}>
                    Not yet
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="ix-b1"
                  disabled={busy}
                  onClick={() => {
                    setChoiceArmed(null);
                    setMergeArmed(true);
                  }}
                  aria-keyshortcuts="m"
                >
                  {busy ? "Merging" : "Merge"}
                </button>
              ))}
            {choices.map(({ c, i }) =>
              choiceArmed === i ? (
                <Fragment key={i}>
                  <button type="button" className="ix-b1" disabled={busy} onClick={() => press(i)} aria-keyshortcuts={LETTERS[i]} title={c.description} data-armed>
                    Yes, {c.label.replace(/\s*\(recommended\)\s*/i, "")}
                  </button>
                  <button type="button" className="ix-b2" onClick={() => setChoiceArmed(null)}>
                    Not yet
                  </button>
                </Fragment>
              ) : (
                <button key={i} type="button" className={i === primary ? "ix-b1" : "ix-b2"} disabled={busy} onClick={() => press(i)} aria-keyshortcuts={LETTERS[i]} title={c.description}>
                  {c.label.replace(/\s*\(recommended\)\s*/i, "")}
                </button>
              ),
            )}
            {item.dismiss && (
              <button type="button" className="ix-b3" disabled={busy} onClick={dismiss} title={item.dismiss}>
                Dismiss
              </button>
            )}
            <button type="button" className="ix-b3" disabled={busy} onClick={snooze} aria-keyshortcuts="z" title="Out of the inbox, the counts and the phone for four hours, then back as new" data-snooze>
              Snooze 4 h
            </button>
          </div>
          {attach && <AttachLine command={attach} />}
          {card.choices.some((c) => c.label === GRANT) && (
            <label className="ix-always" data-always>
              <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
              Always allow for this project
            </label>
          )}
          {missing && missing.length > 0 && <GrantForm names={missing} project={project} busy={busy} onGrant={(values) => new Promise<void>((done) => act(onGrant(values).finally(done)))} />}
          {isMerge && merge && <p className="ix-explain">{mergeLine(merge)}</p>}
          {refused && merge && <p className="ix-explain ix-warn">Cannot merge: {refused}</p>}
          {item.takesText && !task && (
            <form
              className="ix-reply"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                answer({ text: text.trim() });
                setText("");
              }}
            >
              <textarea
                ref={field}
                rows={1}
                className="field"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={card.choices.some((c) => c.takesText) ? "Or wait: wait until 2026-10-20 · wait for https://… · pkg@1.2.3 · owner/repo#12" : card.choices.length ? "Or answer in your own words" : `Reply to the ${by}`}
                title={card.choices.find((c) => c.takesText)?.description}
                aria-label="reply to the agent"
              />
              <MicButton field={field} value={text} onChange={setText} />
              <button type="submit" className="ix-b2" disabled={busy || !text.trim()}>
                Send
              </button>
            </form>
          )}
        </div>

        {wrote && screen && (
          <details className="ix-screen">
            <summary>Show the screen</summary>
            <pre>{wrote}</pre>
          </details>
        )}
        {wrote && !screen && (
          <section className="ix-note" data-agent-note>
            <h3>
              <span className="sq" aria-hidden="true" style={{ background: hue }} />
              {card.kind === "stuck" ? "What it waits for" : item.screen ? (card.kind === "proposal" ? "The change" : "Why") : `What the ${by} wrote`}
            </h3>
            {item.screen ? <pre className="ix-pre">{wrote}</pre> : <Markdown text={wrote} project={project} className="ix-prose" />}
          </section>
        )}
      </div>
    </article>
  );
}

/** The list's width until its edge is dragged, and how far it goes. */
export const LIST_DEFAULT = 380;
export const LIST_BOUNDS = { min: 300, max: 560 };

/**
 * The Inbox and the Human Inbox: the list and the open decision, filtered to the project picked and the search.
 * `only` splits the two: `needs` shows the cards that need an answer, `tasks` the owner's own `human task` cards.
 * Either view can still open any card by its `#/inbox/<id>` or `#/tasks/<id>` address, even one the other view lists.
 */
export function InboxView({ project, projects, overview, state, id, search, tick, onError, only = "needs" }: BoardViewProps & { only?: "needs" | "tasks" }) {
  const every = overview?.cards ?? state?.cards ?? [];
  const everySnoozed = overview?.snoozed ?? state?.snoozed ?? [];
  const cards = useMemo(() => (project ? every.filter((c) => c.project === project) : every), [every, project]);
  const isTask = only === "tasks";
  const snoozed = (project ? everySnoozed.filter((c) => c.project === project) : everySnoozed).filter((c) => (isTask ? c.kind === "task" : c.kind !== "task"));
  // Every card as an item, so a deep link opens one this view does not list; the list itself keeps only this view's cards.
  const all = useMemo(() => inboxView(cards).flatMap((g) => g.items), [cards]);
  const mine = useMemo(() => all.filter((i) => (isTask ? i.group === "tasks" : i.group !== "tasks")), [all, isTask]);
  const items = useMemo(() => mine.filter((i) => matches(i, search.query)), [mine, search.query]);
  const issues = useIssueCards(all);
  const facts = useMergeFacts(all);
  const named = !project && projects.length > 1;
  // The board's tick moves the ages along.
  const now = useMemo(() => Date.now(), [tick, cards]);

  const [selectedId, setSelectedId] = useState<number | null>(id ? Number(id) : null);
  // On a phone the list comes first; opening an item shows it full width.
  const [opened, setOpened] = useState(!!id);
  useEffect(() => {
    if (id) {
      setSelectedId(Number(id));
      setOpened(true);
    } else setOpened(false);
  }, [id]);
  const [mergeArmed, setMergeArmed] = useState(false);
  const [choiceArmed, setChoiceArmed] = useState<number | null>(null);
  const decidedFold = useFold("inbox-decided");
  // The secrets a grant still needs typed, for the card that asked; never their values.
  const [needs, setNeeds] = useState<{ card: number; names: string[] } | null>(null);
  // "Always allow for this project": off by default, never remembered from one card to the next.
  const [always, setAlways] = useState(false);
  const grant = (card: BoardCard, values?: Record<string, string>) =>
    post<{ ok: boolean; missing?: string[] }>(scoped(`/cards/${card.id}/grant`, card.project), { ...(values ? { values } : {}), ...(always ? { always } : {}) }).then((r) => setNeeds(r.ok ? null : { card: card.id, names: r.missing ?? [] }));
  // "I'll do it": the owner's own session in the run's worktree, and how to attach to it.
  const [attached, setAttached] = useState<{ card: number; command: string } | null>(null);
  const byHand = (card: BoardCard) => post<{ attach: string }>(scoped(`/cards/${card.id}/by-hand`, card.project)).then((r) => setAttached({ card: card.id, command: r.attach }));
  const inList = items.findIndex((i) => i.card.id === selectedId);
  const at = Math.max(0, inList);
  // A card this view does not list, reached by its address, still opens; the list's own card otherwise.
  const item = (selectedId != null && inList < 0 ? all.find((i) => i.card.id === selectedId) : undefined) ?? items[at];
  useEffect(() => {
    setMergeArmed(false);
    setChoiceArmed(null);
    setAlways(false);
  }, [item?.card.id]);
  const select = (i: number) => {
    const next = items[Math.max(0, Math.min(items.length - 1, i))];
    if (next) setSelectedId(next.card.id);
  };
  // An answer takes the card off the board at the click and focus moves to the next card, the one below it, else the one above;
  // the request goes meanwhile. A request that fails brings the card back with its error, and the focus with it unless the
  // owner has moved on to another card by then (its row says so).
  const { failures } = useAnswering();
  const selected = useRef<number | null>(null);
  selected.current = item?.card.id ?? null;
  const moved = useRef(new Map<number, number | null>());
  const send = (card: BoardCard, run: () => Promise<unknown>, draft?: string) => {
    if (isLeaving(card.id)) return;
    const k = items.findIndex((i) => i.card.id === card.id);
    const next = k < 0 ? items[0] : (items[k + 1] ?? items[k - 1]);
    moved.current.set(card.id, next?.card.id ?? null);
    if (selected.current === card.id) setSelectedId(next?.card.id ?? null);
    void answering(card.id, run, draft ? { draft } : {}).then((r) => {
      const to = moved.current.get(card.id);
      moved.current.delete(card.id);
      if (r !== "failed") return;
      if (selected.current === (to ?? null)) {
        setSelectedId(card.id);
        setOpened(true);
      }
    });
  };
  const mergeOf = (i: InboxItem | undefined) => (i?.card.run?.pr ? facts.get(factKey(i.card.project, i.card.run.pr)) : undefined);
  const issueOf = (i: InboxItem) => {
    const k = issueKey(i);
    return k ? issues.get(k) : undefined;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || !item) return;
      const { card } = item;
      if (e.key === "j" || e.key === "ArrowDown") select(at + 1);
      else if (e.key === "k" || e.key === "ArrowUp") select(at - 1);
      else if (e.key === "Enter") {
        // A focused button or link takes its own Enter.
        if ((e.target as HTMLElement | null)?.closest?.("button, a, [role=button], select, summary")) return;
        setOpened(true);
      } else if (e.key === "Escape" && opened) setOpened(false);
      else if (e.key === "o") {
        const url = prUrlOf(item, mergeOf(item), item.issue?.url ?? issueOf(item)?.url ?? null);
        if (!url) return;
        window.open(url, "_blank", "noopener,noreferrer");
      } else if (e.key === "z") {
        send(card, () => post(scoped(`/cards/${card.id}/snooze`, card.project)));
      } else if (e.key === "m" && item.verb === "MERGE") {
        const merge = mergeOf(item);
        if (!merge || merge.item.refused || merge.item.queued || !card.run?.pr) return;
        setChoiceArmed(null);
        if (!mergeArmed) setMergeArmed(true);
        else {
          setMergeArmed(false);
          const pr = card.run.pr;
          send(card, () => post(scoped(`/merge/${pr}`, card.project)));
        }
      } else {
        const i = LETTERS.indexOf(e.key);
        if (i < 0 || i >= card.choices.length || card.choices[i]!.takesText) return;
        const p = pressChoice(choiceArmed, card.choices, i);
        setChoiceArmed(p.armed);
        if (p.armed !== null) setMergeArmed(false);
        if (p.act && card.choices[i]!.label === GRANT) grant(card).catch((err: Error) => onError(err.message));
        else if (p.act && card.choices[i]!.label === BY_HAND) byHand(card).catch((err: Error) => onError(err.message));
        else if (p.act) send(card, () => post(scoped(`/cards/${card.id}/answer`, card.project), { option: i }));
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // One width for every page that is a list beside its detail (the Inbox, the Human Inbox), kept in this browser.
  const list = usePanelWidth("list", LIST_BOUNDS);
  const empty = search.query.trim() && mine.length ? `Nothing matches “${search.query.trim()}”.` : isTask ? "No tasks for you." : "Nothing needs you.";
  return (
    <div className="ix" data-opened={(opened && !!item) || undefined} style={list.width !== null ? ({ "--panel-list": `${list.width}px` } as CSSProperties) : undefined}>
      <div className="edge-at" data-edge="list">
        <PanelEdge side="right" label="resize the list" width={list.width} fallback={LIST_DEFAULT} bounds={LIST_BOUNDS} onWidth={list.set} onReset={list.reset} />
      </div>
      <section className="ix-list" data-inbox-list>
        <PageHeader
          title={
            <>
              {isTask ? "Human Inbox" : "Inbox"}
              {mine.length > 0 && <span className="ix-count">{mine.length}</span>}
            </>
          }
          search={search}
        />
        <div className="ix-items">
          {items.length ? (
            items.map((i) => (
              <ItemRow
                key={i.card.id}
                item={i}
                labels={issueOf(i)?.labels}
                selected={i.card.id === item?.card.id}
                named={named}
                now={now}
                failed={failures.has(i.card.id)}
                onSelect={() => {
                  setSelectedId(i.card.id);
                  setOpened(true);
                }}
              />
            ))
          ) : (
            <p className="ix-empty" data-inbox-empty>
              {empty}
            </p>
          )}
        </div>
        <Aside cards={snoozed} named={named} query={search.query} />
        {!isTask && <Decided project={project} named={named} query={search.query} tick={tick} openId={id ? Number(id) : null} fold={decidedFold} onError={onError} />}
      </section>
      <section className="ix-detail" data-inbox-detail>
        {item ? (
          <ItemDetail key={item.card.id} item={item} issue={issueOf(item)} merge={mergeOf(item)} now={now} failure={failures.get(item.card.id)} onBack={() => setOpened(false)} onError={onError} onSend={(run, draft) => send(item.card, run, draft)} mergeArmed={mergeArmed} setMergeArmed={setMergeArmed} choiceArmed={choiceArmed} setChoiceArmed={setChoiceArmed} missing={needs?.card === item.card.id ? needs.names : null} always={always} setAlways={setAlways} onGrant={(values) => grant(item.card, values)} attached={attached?.card === item.card.id ? attached.command : null} onByHand={() => byHand(item.card)} />
        ) : (
          <p className="ix-empty ix-empty-detail">{empty}</p>
        )}
      </section>
    </div>
  );
}
