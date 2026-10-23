import { type CSSProperties, Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type InboxItem, inboxView, type Verb } from "../inbox.ts";
import { HELD, MERGE_QUEUED } from "../core/types.ts";
import { type BoardCard, get, type HomeView, issueRef, link, type MergeItem, type MergeQueue, type Overview, post, projectIndex, type Run, scoped, type State } from "./api.ts";
import { pressChoice } from "./arm.ts";
import { runPage } from "./history.ts";
import { stageHue } from "./hues.ts";
import { Markdown } from "./Markdown.tsx";
import { usePoll } from "./poll.ts";
import { checksKind, conflictsKind, reviewFacts, reviewKind } from "./chips.ts";
import { Explain } from "./Explain.tsx";
import { CHECKS, reviewLabel } from "./Merge.tsx";
import { railNames } from "./rail.ts";
import type { Route } from "./route.ts";
import { Ago, Button, DocsLink, Fold, Orb, PanelEdge, Pill, ProjectName, roleHue, RoleSquare, Ticks, typing, usePanelWidth } from "./ui.tsx";
import { MicButton } from "./MicButton.tsx";

const LETTERS = "abcdefgh";

/** Each verb in its colour: what blocks an agent in the signal, a merge in the ready stage's, a plan in planning's. */
export const VERB_HUES: Record<Verb, string> = {
  ANSWER: "var(--color-signal)",
  ALLOW: "var(--color-signal)",
  UNBLOCK: "var(--color-warning)",
  DECIDE: stageHue("planning"),
  APPLY: "var(--color-info)",
  MERGE: stageHue("ready"),
  RETRY: "var(--color-danger)",
  DO: "var(--color-warning)",
};

export function VerbChip({ verb, focusable }: { verb: Verb; focusable?: boolean }) {
  return (
    <Explain kind={`verb:${verb}`} focusable={focusable} className="verb" style={{ "--hue": VERB_HUES[verb] } as CSSProperties} data-verb={verb}>
      {verb}
    </Explain>
  );
}

/** The last pull request that merged, for the empty inbox. */
export interface LastMerged {
  issue: string;
  title: string;
  pr: number | null;
  at: number;
  project: string;
}

/** What has stopped for the empty inbox with more than one project: every project's, then the overview; one project's, then its Home. */
export function inboxStopped(overview: Pick<Overview, "pipeline" | "projects"> | null, route: Pick<Route, "filter">): StoppedCount | null {
  if (!overview) return null;
  const project = route.filter ?? null;
  if (!project) return { count: overview.pipeline.stopped, href: "#/" };
  const row = overview.projects.find((r) => r.project === project);
  return row ? { count: row.pipeline.stopped, href: link("/timeline", project) } : null;
}

/** The merge page's view of the pull requests the inbox asks to merge, per project. */
export type MergeFact = { item: MergeItem; method: string; holdLabel: string };
export type MergeFacts = Map<string, MergeFact>;
/** The last merge: across projects from the overview's recent, or one project's from its finished runs. */
export function lastMerged(overview: Pick<Overview, "pipeline"> | null, project: string | null, state: Pick<State, "project" | "recent"> | null): LastMerged | null {
  if (overview) {
    const hit = overview.pipeline.recent.filter((r) => r.kind === "merged" && (!project || r.project === project)).sort((a, b) => b.at - a.at)[0];
    return hit ? { issue: hit.issue, title: hit.title, pr: hit.pr, at: hit.at, project: hit.project ?? project ?? "" } : null;
  }
  const run = state?.recent.filter((r) => r.merged_at != null).sort((a, b) => b.merged_at! - a.merged_at!)[0];
  return run ? { issue: run.issue, title: run.title, pr: run.pr, at: run.merged_at!, project: run.project } : null;
}

export const factKey = (project: string, pr: number) => `${project}#${pr}`;

/** How often the merge facts are read again while the inbox asks to merge: checks turn green, conflicts come and go. */
const MERGE_FACTS_EVERY = 10_000;

export function useMergeFacts(items: InboxItem[]): MergeFacts {
  const [facts, setFacts] = useState<MergeFacts>(new Map());
  const merges = items.filter((i) => i.verb === "MERGE");
  const wanted = [...new Set(merges.map((i) => i.card.project))].sort();
  // A new poller when the projects change, a read at once when the merge items do, and every 10 s meanwhile.
  usePoll(
    wanted.join(","),
    async (signal) => {
      const all = await Promise.all(wanted.map((p) => get<MergeQueue>(scoped("/merge", p), signal).then((q) => [p, q] as const)));
      const next: MergeFacts = new Map();
      for (const [p, q] of all) for (const item of q.pullRequests) next.set(factKey(p, item.pr), { item, method: q.method, holdLabel: q.holdLabel });
      return next;
    },
    { every: () => (wanted.length ? MERGE_FACTS_EVERY : null), onValue: setFacts },
    [merges.map((i) => i.card.id).join(",")],
  );
  return facts;
}


/** One item in the list: the verb, the issue's title, then what it is about, the project and when. */
/** A time of day as the board says it (`14:20`). */
const clockOf = (ts: number) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * The cards out of the list for now, folded at its foot: the ones the owner snoozed, each with when it comes back, and
 * the merges set aside while their pull request is updated, checked or fixed (`HELD`), back once it can be merged, and
 * the merges the owner already clicked, queued until green (`MERGE_QUEUED`), back only when that merge did not go through.
 * They are out of every count meanwhile, so the folds are the one place that still names them.
 */
export function Snoozed({ cards, named, open = false }: { cards: BoardCard[]; named: boolean; open?: boolean }) {
  const held = cards.filter((c) => c.snoozed_until === HELD);
  const queued = cards.filter((c) => c.snoozed_until === MERGE_QUEUED);
  const snoozed = cards.filter((c) => c.snoozed_until !== HELD && c.snoozed_until !== MERGE_QUEUED);
  return (
    <>
      <AsideFold name="inbox-queued" label="queued" cards={queued} named={named} open={open} back={() => "merges once green"} />
      <AsideFold name="inbox-checking" label="checking" cards={held} named={named} open={open} back={() => "back once it can be merged"} />
      <AsideFold name="inbox-snoozed" label="snoozed" cards={snoozed} named={named} open={open} back={(c) => (c.snoozed_until != null ? `back at ${clockOf(c.snoozed_until)}` : "")} />
    </>
  );
}

function AsideFold({ name, label, cards, named, open, back }: { name: string; label: string; cards: BoardCard[]; named: boolean; open: boolean; back(card: BoardCard): string }) {
  if (!cards.length) return null;
  const items = inboxView(cards).flatMap((g) => g.items).sort((a, b) => (a.card.snoozed_until ?? 0) - (b.card.snoozed_until ?? 0));
  return (
    <Fold name={name} label={`${label} · ${items.length}`} open={open}>
      <ul className="pb-2" aria-label={`${label} cards`} data-snoozed={label}>
        {items.map((i) => (
          <li key={i.card.id} className="inbox-row cursor-default" data-snoozed-card={i.card.id}>
            <span className="flex items-start gap-2">
              <VerbChip verb={i.verb} focusable={false} />
              <span className="wrap-words verbatim min-w-0 flex-1 text-13 text-muted">
                {i.issue && <span className="text-dim">{issueRef(i.issue.id)} </span>}
                {i.title}
              </span>
            </span>
            <span className="wrap-words mt-1 block text-12 text-dim">
              {named && (
                <>
                  <ProjectName project={i.card.project} name={i.card.project.slice(i.card.project.indexOf("/") + 1)} className="align-middle" />
                  <span aria-hidden="true"> · </span>
                </>
              )}
              <span data-back-at>{back(i.card)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Fold>
  );
}

export function ItemRow({ item, selected, fresh, named, onSelect }: { item: InboxItem; selected: boolean; fresh: boolean; named: boolean; onSelect(): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const { card } = item;
  return (
    <button ref={ref} type="button" onClick={onSelect} className={`inbox-row focusable ${selected ? "focused" : ""} ${fresh ? "arrive" : ""}`} aria-current={selected ? "true" : undefined} data-card={card.id}>
      <span className="flex items-start gap-2">
        <VerbChip verb={item.verb} focusable={false} />
        <span className="wrap-words verbatim min-w-0 flex-1 text-13 font-medium text-text">
          {item.issue && <span className="text-muted">{issueRef(item.issue.id)} </span>}
          {item.title}
        </span>
      </span>
      <span className="wrap-words mt-1 block text-12 text-muted">
        <Ticks text={item.what} />
        {named && (
          <>
            <span className="text-dim" aria-hidden="true"> · </span>
            <ProjectName project={card.project} name={card.project.slice(card.project.indexOf("/") + 1)} className="align-middle" />
          </>
        )}
        <span className="text-dim" aria-hidden="true"> · </span>
        <span className="whitespace-nowrap text-11">
          <Ago ts={card.ts} />
        </span>
      </span>
    </button>
  );
}

/** A long message folds after about a screen, with `show all`. */
function Folded({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 4);
  });
  return (
    <div>
      <div ref={ref} className={`inbox-message measure ${open ? "" : "max-h-[60vh] overflow-hidden"} ${long && !open ? "folded-fade" : ""}`}>
        {children}
      </div>
      {(long || open) && (
        <button type="button" className="mt-1 text-12 text-accent hover:underline" onClick={() => setOpen(!open)}>
          {open ? "show less" : "show all"}
        </button>
      )}
    </div>
  );
}

/** The facts that apply: the pull request's checks, review, files and conflicts, why it was held, how long a run has waited. */
function Facts({ item, merge, reviewerIndex }: { item: InboxItem; merge: MergeFact | undefined; reviewerIndex: number }) {
  const facts: ReactNode[] = [];
  const pr = merge?.item;
  if (pr) {
    const checks = pr.noChecks ? { label: pr.noChecks, hue: "var(--color-warning)" } : pr.checks ? CHECKS[pr.checks]! : { label: "checks unknown", hue: "var(--color-muted)" };
    facts.push(
      <Pill key="checks" hue={checks.hue} moving={"moving" in checks ? checks.moving : undefined} kind={checksKind(pr.checks)}>
        {checks.label}
      </Pill>,
    );
    if (pr.review.verdict !== "none") {
      facts.push(
        <Pill key="review" hue={roleHue(reviewerIndex)} kind={reviewKind(pr.review)} facts={reviewFacts(pr.review)}>
          {reviewLabel(pr.review)}
        </Pill>,
      );
    } else facts.push(<Pill key="review" hue="var(--color-muted)" kind="review:none">not reviewed</Pill>);
    if (pr.files !== null) facts.push(<Pill key="files" hue="var(--color-muted)" kind="files">{`${pr.files} ${pr.files === 1 ? "file" : "files"} changed`}</Pill>);
    const conflicts = pr.mergeable === false ? { label: "conflicts", hue: "var(--color-warning)" } : pr.mergeable ? { label: "no conflicts", hue: "var(--color-accent)" } : { label: "conflicts unknown", hue: "var(--color-muted)" };
    facts.push(<Pill key="conflicts" hue={conflicts.hue} kind={conflictsKind(pr.mergeable)}>{conflicts.label}</Pill>);
    if (pr.held) facts.push(<Pill key="label" hue="var(--color-warning)" kind="hold-label">{`label ${merge.holdLabel}`}</Pill>);
    if (pr.doing)
      facts.push(
        <Pill key="doing" hue="var(--color-info)" moving kind="doing">
          <span className="verbatim">{pr.doing}</span>
        </Pill>,
      );
  }
  if (item.hold)
    facts.push(
      <Pill key="hold" hue="var(--color-warning)" kind="held" facts={[`auto-merge held it: ${item.hold}`]}>
        <span className="verbatim">{`held: ${item.hold.replace(/^it /, "")}`}</span>
      </Pill>,
    );
  if (item.paused)
    facts.push(
      <Pill key="waited" hue="var(--color-signal)" kind="paused">
        run paused <Ago ts={item.card.ts} />
      </Pill>,
    );
  if (!facts.length) return null;
  return (
    <div className="flex flex-wrap gap-2" data-facts>
      {facts}
    </div>
  );
}

/** The open item: its title, what it needs, its facts, the message, and its own actions, primary first. */
export function ItemDetail({ item, merge, roleIndex, onBack, onError, mergeArmed, setMergeArmed, choiceArmed, setChoiceArmed }: { item: InboxItem; merge: MergeFact | undefined; roleIndex(role: string): number; onBack(): void; onError(e: string): void; mergeArmed: boolean; setMergeArmed(on: boolean): void; choiceArmed: number | null; setChoiceArmed(i: number | null): void }) {
  const { card } = item;
  const run = card.run;
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  // The agent's words wait behind one line: the item is the triage line and the choices.
  const [note, setNote] = useState(false);
  const act = (p: Promise<unknown>) => {
    setBusy(true);
    p.catch((e: Error) => onError(e.message)).finally(() => setBusy(false));
  };
  const answer = (body: { option?: number; text?: string }) => act(post(scoped(`/cards/${card.id}/answer`, card.project), body));
  const dismiss = () => act(card.kind === "report" ? post(scoped(`/cards/${card.id}/answer`, card.project), {}) : post(scoped(`/cards/${card.id}/dismiss`, card.project)));
  const snooze = () => act(post(scoped(`/cards/${card.id}/snooze`, card.project)));
  const prUrl = merge?.item.prUrl ?? item.prUrl;
  const refused = item.verb === "MERGE" ? (merge ? merge.item.refused : "reading the pull request") : null;
  const doMerge = () => {
    setMergeArmed(false);
    if (run?.pr) act(post(scoped(`/merge/${run.pr}`, card.project)));
  };
  const press = (i: number) => {
    const p = pressChoice(choiceArmed, card.choices, i);
    setChoiceArmed(p.armed);
    if (p.armed !== null) setMergeArmed(false);
    if (p.act) answer({ option: i });
  };
  const live = run && run.ended_at === null;

  return (
    <article className="px-6 py-5 max-md:px-4" data-open-card={card.id}>
      <button type="button" className="mb-3 text-13 text-muted hover:text-text md:hidden" onClick={onBack}>
        ← inbox
      </button>
      <div className="flex flex-wrap items-center gap-2 text-12 text-muted">
        <VerbChip verb={item.verb} />
        <ProjectName project={card.project} />
        {run && (
          <>
            <span className="text-dim" aria-hidden="true">·</span>
            <RoleSquare index={roleIndex(run.role)} />
            <span>{run.role}</span>
          </>
        )}
        <span className="text-dim" aria-hidden="true">·</span>
        <span className="whitespace-nowrap">
          <Ago ts={card.ts} />
        </span>
      </div>
      <h1 className="wrap-words verbatim mt-2 text-20 font-medium text-text">{item.title}</h1>
      {item.issue && (
        <div className="mt-1 flex flex-wrap gap-x-3 text-12">
          {item.issue.url ? (
            <a href={item.issue.url} target="_blank" rel="noreferrer" className="text-muted">
              issue {issueRef(item.issue.id)}
            </a>
          ) : (
            <span className="text-muted">issue {issueRef(item.issue.id)}</span>
          )}
          {run?.pr && prUrl && (
            <a href={prUrl} target="_blank" rel="noreferrer" className="text-muted">
              pull request #{run.pr}
            </a>
          )}
        </div>
      )}

      <section className="mt-5">
        <div className="label-caps">needs you</div>
        <p className="wrap-words verbatim measure mt-1 text-15 text-text whitespace-pre-line" data-needs>
          <Ticks text={item.needs} />
        </p>
      </section>

      <div className="mt-3">
        <Facts item={item} merge={merge} reviewerIndex={roleIndex("reviewer")} />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2" data-actions>
        {item.verb === "MERGE" &&
          (refused ? (
            <Button disabled title={`cannot merge: ${refused}`}>
              merge
            </Button>
          ) : merge?.item.queued ? (
            <Button disabled title={merge.item.doing ?? undefined}>
              queued
            </Button>
          ) : mergeArmed ? (
            <>
              <Button variant="primary" shortcut="m" disabled={busy} onClick={doMerge}>
                {`merge it (${merge?.method ?? "squash"})`}
              </Button>
              <Button variant="ghost" onClick={() => setMergeArmed(false)}>
                not yet
              </Button>
            </>
          ) : (
            <Button
              className={busy ? "" : "btn-flow"}
              shortcut="m"
              disabled={busy}
              onClick={() => {
                setChoiceArmed(null);
                setMergeArmed(true);
              }}
            >
              {busy ? "merging" : "merge"}
            </Button>
          ))}
        {card.choices.map((choice, i) => choice.takesText ? null : choiceArmed === i ? (
          <Fragment key={i}>
            <Button variant="primary" shortcut={LETTERS[i]} disabled={busy} onClick={() => press(i)} title={choice.description} data-armed>
              <span className="wrap-words">{`yes, ${choice.label.replace(/\s*\(recommended\)\s*/i, "")}`}</span>
            </Button>
            <Button variant="ghost" onClick={() => setChoiceArmed(null)}>
              not yet
            </Button>
          </Fragment>
        ) : (
          <Button key={i} variant={i === 0 && !card.recommended ? "primary" : "secondary"} className={card.recommended === i ? "btn-recommended" : ""} shortcut={LETTERS[i]} disabled={busy} onClick={() => press(i)} title={choice.description}>
            <span className="wrap-words">{choice.label.replace(/\s*\(recommended\)\s*/i, "")}</span>
            {card.recommended === i && <span className="text-11 text-info">recommended</span>}
          </Button>
        ))}
        {prUrl && (
          <a className="btn no-underline" href={prUrl} target="_blank" rel="noreferrer" aria-keyshortcuts="o">
            <span className="label">open pull request</span>
            <span className="key max-md:hidden" aria-hidden="true">
              o
            </span>
          </a>
        )}
        {run && (
          <a className="btn no-underline" href={link(`/${runPage(run)}/${run.id}`, card.project)}>
            <span className="label">{live ? "terminal" : "open run"}</span>
          </a>
        )}
        {item.dismiss && (
          <Button variant="ghost" disabled={busy} onClick={dismiss}>
            {item.dismiss}
          </Button>
        )}
        <Button variant="ghost" shortcut="z" disabled={busy} onClick={snooze} title="out of the inbox, the counts and the phone for four hours, then back as new" data-snooze>
          snooze 4 h
        </Button>
      </div>
      {refused && item.verb === "MERGE" && merge && <p className="wrap-words mt-2 text-12 text-warning">{`cannot merge: ${refused}`}</p>}

      {item.takesText && (
        <form
          className="mt-3 flex items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            answer({ text: text.trim() });
            setText("");
          }}
        >
          <textarea ref={field} rows={2} className="field min-w-0 flex-1 resize-y" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }} placeholder={card.choices.some((c) => c.takesText) ? "or wait: wait until 2026-10-20 · wait for https://… · pkg@1.2.3 · owner/repo#12" : card.choices.length ? "or answer in your own words" : "reply to the agent"} title={card.choices.find((c) => c.takesText)?.description} aria-label="reply to the agent" />
          <MicButton field={field} value={text} onChange={setText} />
          <Button type="submit" disabled={busy || !text.trim()}>
            send
          </Button>
        </form>
      )}

      {item.message && card.kind === "stuck" && (
        <section className="mt-6">
          <div className="label-caps">what it waits for</div>
          <div className="mt-2">
            <Folded><Markdown text={item.message} className="text-13" /></Folded>
          </div>
        </section>
      )}
      {item.message && card.kind !== "stuck" && (
        <section className="mt-6">
          <button type="button" className="flex items-center gap-2 text-12 text-accent hover:underline" aria-expanded={note} aria-controls="agent-note" onClick={() => setNote(!note)} data-note>
            <span aria-hidden="true">{note ? "▾" : "▸"}</span>
            {note ? "hide" : "show"} {card.kind === "report" ? `the ${run?.role ?? "agent"}'s report` : item.screen ? (card.kind === "proposal" ? "the change" : "the screen") : `the ${run?.role ?? "agent"}'s note`}
          </button>
          {note && (
            <div id="agent-note" className="mt-2">
              <Folded>{item.screen ? <pre className="screen screen-fit p-2 text-muted">{item.message}</pre> : <Markdown text={item.message} className="text-13" />}</Folded>
            </div>
          )}
        </section>
      )}

      {item.note && <AgentNote note={item.note} role={run?.role ?? "agent"} />}
    </article>
  );
}

/** On a card triage rewrote: what the agent itself wrote, behind "show the agent's note". */
function AgentNote({ note, role }: { note: string; role: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="mt-6" data-agent-note>
      <button type="button" className="text-12 text-accent hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "hide the agent's note" : "show the agent's note"}
      </button>
      {open && (
        <div className="mt-2">
          <div className="label-caps">what the {role} wrote</div>
          <div className="mt-2">
            <Folded>
              <Markdown text={note} className="text-13" />
            </Folded>
          </div>
        </div>
      )}
    </section>
  );
}

/** What has stopped where the empty inbox looks, and the page that lists it: the overview, or a project's Home. */
export interface StoppedCount {
  count: number;
  href: string;
}

/** With one project there is no overview: the empty inbox reads Home's stopped count itself. */
function useHomeStopped(given: StoppedCount | null | undefined): StoppedCount | null {
  const [read, setRead] = useState<StoppedCount | null>(null);
  useEffect(() => {
    if (given !== undefined) return;
    let alive = true;
    get<HomeView>(scoped("/home"))
      .then((v) => alive && setRead({ count: v.stopped.length, href: link("/timeline") }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [given]);
  return given === undefined ? read : given;
}

/**
 * A card a new owner opens from the empty inbox to see what one looks like: marked as an example, counted nowhere,
 * and its buttons only say what they would do. Fictional data only.
 */
export function SampleCard({ onClose }: { onClose(): void }) {
  const [said, setSaid] = useState<string | null>(null);
  const would = (what: string) => setSaid(`on a real card, this ${what}. This one is an example: nothing was sent.`);
  return (
    <article className="px-6 py-5 text-left max-md:px-4" data-sample-card>
      <div className="flex flex-wrap items-center gap-2 text-12 text-muted">
        <Pill hue="var(--color-info)" kind="example">example</Pill>
        <VerbChip verb="ANSWER" />
        <span>acme/widgets</span>
        <span className="text-dim" aria-hidden="true">·</span>
        <span>builder</span>
        <span className="text-dim" aria-hidden="true">·</span>
        <span>2 min</span>
      </div>
      <h1 className="wrap-words verbatim mt-2 text-20 font-medium text-text">Add a dark mode toggle</h1>
      <div className="mt-1 text-12 text-muted">issue #12 · the issue's own title, never the agent's sentence</div>

      <section className="mt-5">
        <div className="label-caps">needs you</div>
        <p className="wrap-words measure mt-1 text-15 text-text">The builder asks which settings page the toggle belongs on; its run waits for your answer.</p>
      </section>
      <div className="mt-3 flex flex-wrap gap-2">
        <Pill hue="var(--color-signal)" kind="paused">run paused 2 min</Pill>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button variant="primary" className="btn-recommended" onClick={() => would("answers the builder with the choice and its run goes on")}>
          <span>appearance</span>
          <span className="text-11 text-info">recommended</span>
        </Button>
        <Button onClick={() => would("answers the builder with the choice and its run goes on")}>general</Button>
        <Button variant="ghost" onClick={onClose}>
          close the example
        </Button>
      </div>
      {said && <p className="wrap-words mt-2 text-12 text-info" role="status">{said}</p>}

      <section className="mt-6">
        <div className="label-caps">what the builder says</div>
        <p className="wrap-words measure mt-2 text-13 text-muted">The issue asks for a toggle but not where. The appearance page holds the other display settings, so I would put it there.</p>
      </section>

      <section className="mt-6 border-t border-border pt-4">
        <div className="label-caps">how to read a card</div>
        <ul className="wrap-words mt-2 list-disc space-y-1 pl-5 text-12 text-muted">
          <li>the verb says what you are asked to do: ANSWER, ALLOW, DECIDE, APPLY, MERGE, RETRY or UNBLOCK</li>
          <li>needs you is the one sentence to act on; the facts under it say what holds the run</li>
          <li>the buttons are the agent's own choices, its recommendation marked; a letter key picks one</li>
          <li>the inbox is the only place you answer: what blocks an agent comes first</li>
        </ul>
      </section>
    </article>
  );
}

/** The empty inbox: a moment, not a footnote. The orb thinks while agents work and breathes when all is quiet. */
export function InboxEmpty({ runs, merged, dry, stopped: given }: { runs: Run[]; merged: LastMerged | null; dry: boolean; stopped?: StoppedCount | null }) {
  const stopped = useHomeStopped(given);
  const [sample, setSample] = useState(false);
  if (sample) return <SampleCard onClose={() => setSample(false)} />;
  return (
    <div className="flex flex-col items-center px-4 py-16 text-center" data-inbox-empty>
      <Orb state={runs.length ? "working" : "breathing"} size={160} label={runs.length ? "agents at work" : "quiet"} />
      <h1 className="verbatim mt-6 text-20 font-medium text-text">
        Nothing needs you.
        {stopped && stopped.count > 0 && (
          <span className="text-15 font-normal text-muted" data-inbox-stopped>
            {" · "}
            <a href={stopped.href} className="text-warning">
              {`${stopped.count} ${stopped.count === 1 ? "thing has" : "things have"} stopped → ${stopped.href === "#/" ? "home" : "timeline"}`}
            </a>
          </span>
        )}
      </h1>
      <p className="wrap-words mt-3 max-w-[520px] text-13 text-muted">
        {runs.length ? (
          <>
            {`${runs.length} ${runs.length === 1 ? "agent" : "agents"} at work: `}
            {runs.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ", "}
                <a href={link(`/development/${r.id}`, r.project)} title={r.title}>
                  {issueRef(r.issue)}
                </a>
              </span>
            ))}
          </>
        ) : dry ? (
          "nothing running: the project is off"
        ) : (
          "nothing running"
        )}
      </p>
      {merged && (
        <p className="wrap-words mt-1 max-w-[520px] text-13 text-muted">
          last merged:{" "}
          <a href={link("/done", merged.project)} className="verbatim">
            {issueRef(merged.issue)} {merged.title}
          </a>
          {merged.pr !== null && ` · pull request #${merged.pr}`} · <Ago ts={merged.at} /> ago
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-4">
        <button type="button" className="text-13 text-accent hover:underline" onClick={() => setSample(true)} data-sample-open>
          see what a card looks like
        </button>
        <DocsLink section="the-board" />
      </div>
    </div>
  );
}

/** The list's width when dragged from its edge; 360px untouched. */
const LIST_BOUNDS = { min: 280, max: 560 };
const LIST_DEFAULT = 360;

/**
 * What needs you, as a list and the open item, like a mail client. With more than one project: every
 * project's, each naming its project, or one project's when `filter` names it; tabs on top with counts.
 */
export function Inbox({ cards: every, snoozed: everySnoozed = [], projects, filter, runs, merged, dry, stopped, roleIndex, onError, openId }: { openId?: string | null; cards: BoardCard[]; snoozed?: BoardCard[]; projects: string[]; filter: string | null; runs: Run[]; merged: LastMerged | null; dry: boolean; stopped?: StoppedCount | null; roleIndex(role: string): number; onError(e: string): void }) {
  const many = projects.length > 1;
  const cards = filter ? every.filter((c) => c.project === filter) : every;
  const snoozed = filter ? everySnoozed.filter((c) => c.project === filter) : everySnoozed;
  const groups = useMemo(() => inboxView(cards), [cards]);
  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of inboxView(every)) for (const i of g.items) m.set(i.card.project, (m.get(i.card.project) ?? 0) + 1);
    return m;
  }, [every]);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const facts = useMergeFacts(items);
  const [selectedId, setSelectedId] = useState<number | null>(openId ? Number(openId) : null);
  const [opened, setOpened] = useState(false);
  // `#/inbox/<card>` lands on that card: a link from Home's floor, or the phone's.
  useEffect(() => {
    if (openId) setSelectedId(Number(openId));
  }, [openId]);
  const [mergeArmed, setMergeArmed] = useState(false);
  const [choiceArmed, setChoiceArmed] = useState<number | null>(null);
  const list = usePanelWidth("inbox", LIST_BOUNDS);
  const width = list.width ?? LIST_DEFAULT;
  const at = Math.max(0, items.findIndex((i) => i.card.id === selectedId));
  const item = items[at];
  const seen = useRef<Set<number> | null>(null);
  const fresh = new Set<number>();
  // The first look only takes note; an item that lands afterwards glows.
  if (seen.current) for (const c of cards) if (!seen.current.has(c.id)) fresh.add(c.id);
  useEffect(() => {
    seen.current = new Set(cards.map((c) => c.id));
  });
  useEffect(() => {
    setMergeArmed(false);
    setChoiceArmed(null);
  }, [item?.card.id]);
  const select = (i: number) => {
    const next = items[Math.max(0, Math.min(items.length - 1, i))];
    if (next) setSelectedId(next.card.id);
  };
  const mergeOf = (i: InboxItem | undefined) => (i?.card.run?.pr ? facts.get(factKey(i.card.project, i.card.run.pr)) : undefined);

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
      }
      else if (e.key === "Escape" && opened) setOpened(false);
      else if (e.key === "o") {
        const url = mergeOf(item)?.item.prUrl ?? item.prUrl;
        if (!url) return;
        window.open(url, "_blank", "noopener,noreferrer");
      } else if (e.key === "z") {
        post(scoped(`/cards/${card.id}/snooze`, card.project)).catch((err: Error) => onError(err.message));
      } else if (e.key === "m" && item.verb === "MERGE") {
        const merge = mergeOf(item);
        if (!merge || merge.item.refused || merge.item.queued || !card.run?.pr) return;
        setChoiceArmed(null);
        if (!mergeArmed) setMergeArmed(true);
        else {
          setMergeArmed(false);
          post(scoped(`/merge/${card.run.pr}`, card.project)).catch((err: Error) => onError(err.message));
        }
      } else {
        const i = LETTERS.indexOf(e.key);
        if (i < 0 || i >= card.choices.length) return;
        const p = pressChoice(choiceArmed, card.choices, i);
        setChoiceArmed(p.armed);
        if (p.armed !== null) setMergeArmed(false);
        if (p.act) post(scoped(`/cards/${card.id}/answer`, card.project), { option: i }).catch((err: Error) => onError(err.message));
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      {many && filter && (
        <div className="flex items-center gap-2 border-b border-border px-page py-1.5 text-12 text-muted" data-inbox-filter>
          <RoleSquare index={projectIndex(filter)} />
          <span className="verbatim">{railNames(projects).get(filter)}</span>
          <span>· {counts.get(filter) ?? 0} of {total}</span>
          <a href="#/inbox" className="ml-auto text-12 text-muted hover:text-text">all projects</a>
        </div>
      )}
      {items.length && item ? (
        <div className="flex min-h-0 flex-1">
          <div className={`relative flex-none overflow-y-auto border-r border-border max-md:w-full! max-md:border-r-0 ${opened ? "max-md:hidden" : ""}`} style={{ width }} data-inbox-list>
            {groups.map((g) => (
              <section key={g.group} aria-label={g.label}>
                <div className="inbox-group label-caps">{g.label}</div>
                {g.items.map((i) => (
                  <ItemRow
                    key={i.card.id}
                    item={i}
                    selected={i.card.id === item.card.id}
                    fresh={fresh.has(i.card.id)}
                    named={many && !filter}
                    onSelect={() => {
                      setSelectedId(i.card.id);
                      setOpened(true);
                    }}
                  />
                ))}
              </section>
            ))}
            <Snoozed cards={snoozed} named={many && !filter} />
            <PanelEdge side="right" label="resize the list" width={list.width} fallback={LIST_DEFAULT} bounds={LIST_BOUNDS} onWidth={list.set} onReset={list.reset} />
          </div>
          <div className={`min-w-0 flex-1 overflow-y-auto ${opened ? "" : "max-md:hidden"}`} data-inbox-detail>
            <ItemDetail key={item.card.id} item={item} merge={mergeOf(item)} roleIndex={roleIndex} onBack={() => setOpened(false)} onError={onError} mergeArmed={mergeArmed} setMergeArmed={setMergeArmed} choiceArmed={choiceArmed} setChoiceArmed={setChoiceArmed} />
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <InboxEmpty runs={runs} merged={merged} dry={dry} stopped={stopped} />
          <div className="px-page">
            <Snoozed cards={snoozed} named={many} />
          </div>
        </div>
      )}
    </div>
  );
}
