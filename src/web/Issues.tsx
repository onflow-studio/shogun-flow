import { type ReactNode, useEffect, useRef, useState } from "react";
import { type AuditFinding, type AuditIssue, get, type IssueAudit, issueRef, link, post, scoped } from "./api.ts";
import type { ChipKind } from "./chips.ts";
import { Explain } from "./Explain.tsx";
import { Panel } from "./Settings.tsx";
import { Button, Orb, Section, textOf } from "./ui.tsx";
import { MicButton } from "./MicButton.tsx";

function IssueComposer({ onFiled }: { onFiled(): void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const file = async () => {
    setBusy(true);
    setError("");
    try {
      await post(scoped("/issues/new"), { title, body });
      setTitle(""); setBody(""); onFiled();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <details className="border-b border-border px-[var(--gutter,1.5rem)] py-3 max-md:px-4">
    <summary className="cursor-pointer text-13 text-accent">write a new issue</summary>
    <div className="mt-3 flex flex-col gap-2">
      <input className="field" aria-label="new issue title" placeholder="title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea ref={field} className="field min-h-24 resize-y" aria-label="new issue body" placeholder="what needs doing? end with a done when line" value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex items-center gap-2"><MicButton field={field} value={body} onChange={setBody} /><Button disabled={busy || !title.trim()} onClick={() => void file()}>{busy ? "filing" : "file issue"}</Button></div>
      {error && <span className="text-12 text-danger" role="alert">{error}</span>}
    </div>
  </details>;
}

export type Filter = "all" | "open" | "queued" | "skipped" | "waiting" | "flagged";
const FILTERS: Filter[] = ["all", "open", "queued", "skipped", "waiting", "flagged"];
const SHOWN: Record<Filter, (i: AuditIssue) => boolean> = {
  all: () => true,
  open: (i) => i.state === "open",
  queued: (i) => i.state === "ready" || i.state === "plan",
  skipped: (i) => i.state === "skipped",
  waiting: (i) => i.waits != null,
  flagged: (i) => i.flags.length > 0,
};
const HUE: Partial<Record<Filter, string>> = { queued: "text-accent", flagged: "text-warning" };

/** The issues a panel lists, and how many each filter shows: computed once, the tabs read them. `unqueued` leaves out the queued and the ones at work. */
export function issueCounts(issues: AuditIssue[], unqueued: boolean): { listed: AuditIssue[]; filters: Filter[]; counts: Record<Filter, number> } {
  const listed = unqueued ? issues.filter((i) => i.state === "open" || i.state === "skipped") : issues;
  const filters = unqueued ? FILTERS.filter((f) => f !== "queued") : FILTERS;
  const counts = Object.fromEntries(FILTERS.map((f) => [f, listed.filter(SHOWN[f]).length])) as Record<Filter, number>;
  return { listed, filters, counts };
}

/** Planning's list of the open issues not queued yet, where one click queues one. */
export const NOT_QUEUED = "/planning/not-queued";

/** A repository with no open issue: where to write one, and what makes it one an agent can finish. */
export function NewIssue({ to }: { to: IssueAudit["newIssue"] }) {
  return (
    <>
      no open issues yet:{" "}
      <a href={to.url} target="_blank" rel="noreferrer">
        write one on {to.where} →
      </a>{" "}
      · end it with a “done when” line, so an agent knows when it is finished
    </>
  );
}

/** The way to a first ready issue from an empty state: Planning's not-queued list, or, with no open issue at all, the tracker's new-issue page. Until the issues are read, the list. */
export function QueueOne({ audit }: { audit: Pick<IssueAudit, "issues" | "newIssue"> | null }) {
  return audit && !audit.issues.length ? <NewIssue to={audit.newIssue} /> : <a href={link(NOT_QUEUED)}>or pick one here →</a>;
}

/** `QueueOne`, reading the issues once. */
export function FirstIssue() {
  const [audit, setAudit] = useState<IssueAudit | null>(null);
  useEffect(() => {
    get<IssueAudit>(scoped("/issues/audit"))
      .then(setAudit)
      .catch(() => {});
  }, []);
  return <QueueOne audit={audit} />;
}

/** Why a skipped issue is kept out, as the dispatcher says it: the skip label it carries. */
export function skipReason(issue: Pick<AuditIssue, "labels">, skipLabels: string[]): string | null {
  const wanted = new Set(skipLabels.map((l) => l.toLowerCase()));
  const label = issue.labels.find((l) => wanted.has(l.toLowerCase()));
  return label ? `labelled ${label}` : null;
}

/** Issues at work, handed over or kept out are not shogun-flow's to queue. */
const selectable = (i: AuditIssue) => i.state === "open" || i.state === "ready" || i.state === "plan" || i.state === "next";

export const STATE: Record<AuditIssue["state"], { text: string; className: string } | null> = {
  ready: { text: "ready", className: "border-accent text-accent" },
  plan: { text: "plan", className: "border-info text-info" },
  working: { text: "working", className: "border-accent-dim bg-accent-dim text-text" },
  review: { text: "review", className: "border-info/40 text-info/70" },
  skipped: { text: "skipped", className: "border-border text-muted" },
  next: { text: "next", className: "border-stage-waiting/60 text-stage-waiting" },
  open: null,
};
export const FLAG: Record<AuditIssue["flags"][number], string> = { "no-done-when": "no done when", large: "large", parent: "parent" };

const MARK: Record<AuditFinding["kind"], string> = { "nothing-ready": "var(--color-muted)", "skip-label": "var(--color-warning)", "no-done-when": "var(--color-warning)", large: "var(--color-warning)" };

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The product manager's open proposal on the issue: a chip in the signal colour that opens What's next, where it is answered. */
export function ProposalChip({ proposal }: { proposal: { card: number; move: string; what: string } }) {
  return (
    <a href={link("/next")} className="no-underline" data-proposal={proposal.card} onClick={(e) => e.stopPropagation()}>
      <Badge kind={`proposal:${proposal.move}` as ChipKind} facts={[proposal.what]} className="border-signal/40 text-signal">
        {proposal.move === "wont-do" ? "won't do?" : `${proposal.move}?`}
      </Badge>
    </a>
  );
}

function Badge({ kind, facts, className, children }: { kind: ChipKind; facts?: string[]; className: string; children: ReactNode }) {
  return (
    <Explain kind={kind} facts={facts} className={`inline-block flex-none whitespace-nowrap rounded-[2px] border px-1.5 text-11 leading-4 ${className}`}>
      {children}
    </Explain>
  );
}

/** The panel's chrome: a settings panel, or a stage page's (Planning): the uppercase title line, what it is for at right. */
function Frame({ id, chrome, title, about, children }: { id?: string; chrome: "panel" | "section"; title: ReactNode; about: ReactNode; children: ReactNode }) {
  return chrome === "section" ? (
    <Section id={id} title={textOf(title)} right={<span className="text-11 text-muted max-md:hidden">{about}</span>}>
      {children}
    </Section>
  ) : (
    <Panel title={title} about={about}>
      {children}
    </Panel>
  );
}

/**
 * The open issues and what in them would stall a run (`GET issues/audit`): the counts, the findings
 * with what fixes each, and the list, where issues are queued to build or to plan. `onChanged` hears
 * every change, `onAudit` every audit read; a new `refresh` reads the issues again. `unqueued` lists
 * only the issues not queued and not at work (the planning page shows the queued ones above it). The selection
 * bar sticks above `--pinned` (a pinned bar under the panel, as setup's).
 */
export function IssuesPanel({ id, chrome = "panel", title = "Issues", about = "the open issues, and what in them would stall an agent", unqueued = false, refresh = 0, onChanged, onAudit, onError }: { id?: string; chrome?: "panel" | "section"; title?: ReactNode; about?: ReactNode; unqueued?: boolean; refresh?: number; onChanged?(): void; onAudit?(audit: IssueAudit): void; onError?(e: string): void }) {
  const [audit, setAudit] = useState<IssueAudit | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = (a: IssueAudit) => {
    setAudit(a);
    setFailed(null);
    onAudit?.(a);
  };
  const load = () => {
    setFailed(null);
    return get<IssueAudit>(scoped("/issues/audit"))
      .then(show)
      .catch((e: Error) => setFailed(e.message));
  };
  useEffect(() => {
    void load();
  }, [refresh]);

  /** Runs an action that changes the issues, then reads them again and tells the page. */
  const act = async (what: string, run: () => Promise<IssueAudit | void>) => {
    setBusy(what);
    setError(null);
    try {
      const a = await run();
      if (a) show(a);
      else await load();
      setPicked(new Set());
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
      onError?.((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const mark = (body: { ready?: string[]; plan?: string[] }) => act(body.ready ? "ready" : "plan", () => post<IssueAudit>(scoped("/issues/mark"), body));
  const skip = (label: string) => act(`skip:${label}`, async () => void (await post(scoped("/config"), { patch: { tracker: { skipLabels: [...(audit?.skipLabels ?? []), label] } } })));

  if (!audit)
    return (
      <Frame id={id} chrome={chrome} title={title} about={about}>
        {failed ? (
          <div className="flex flex-wrap items-center gap-3 px-[var(--gutter,1.5rem)] py-4 max-md:px-4">
            <span className="verbatim min-w-0 flex-1 text-13 text-danger">{failed}</span>
            <Button onClick={() => void load()}>retry</Button>
          </div>
        ) : (
          <div className="flex items-center gap-3 px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">
            <Orb state="searching" label="reading the issues" />
            <span>reading the issues</span>
          </div>
        )}
      </Frame>
    );

  const { listed, filters, counts } = issueCounts(audit.issues, unqueued);
  const byId = new Map(listed.map((i) => [i.id, i]));
  const shown = listed.filter(SHOWN[filter]);
  const open = shown.filter(selectable);
  const all = open.length > 0 && open.every((i) => picked.has(i.id));
  const chosen = [...picked].filter((id) => byId.has(id));
  const unplanned = chosen.filter((id) => byId.get(id)!.flags.includes("no-done-when")).length;
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <Frame id={id} chrome={chrome} title={title} about={about}>
      <IssueComposer onFiled={() => void load()} />
      {audit.findings.length > 0 && (
        <ul className="border-b border-border">
          {audit.findings.map((f, i) => (
            <Finding key={`${f.kind}:${f.label ?? i}`} finding={f} busy={busy} canPlan={audit.canPlan} onSkip={skip} onPlan={(ids) => mark({ plan: ids })} />
          ))}
        </ul>
      )}

      {!listed.length ? (
        <div className="px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">{audit.issues.length ? "every open issue is queued or at work" : <NewIssue to={audit.newIssue} />}</div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-[var(--gutter,1.5rem)] py-3 max-md:px-4">
            <div className="seg max-md:w-full" role="group" aria-label="show">
              {filters.map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className="whitespace-nowrap max-md:flex-1 max-md:px-1">
                  {f} <span className={counts[f] ? (HUE[f] ?? "text-muted") : "text-muted"} data-count={f}>{counts[f]}</span>
                </button>
              ))}
            </div>
            <label className={`ml-auto flex items-center gap-2 text-12 ${open.length ? "cursor-pointer text-muted" : "text-muted"}`}>
              <input type="checkbox" className="size-3.5 accent-accent" disabled={!open.length} checked={all} onChange={() => setPicked((p) => new Set(all ? [...p].filter((id) => !open.some((i) => i.id === id)) : [...p, ...open.map((i) => i.id)]))} />
              select all shown
            </label>
          </div>
          <ul className="md:max-h-[min(52vh,440px)] md:overflow-auto">
            {shown.map((i) => (
              <IssueRow key={i.id} issue={i} skipLabels={audit.skipLabels} proposals={audit.proposals?.[i.id] ?? []} picked={picked.has(i.id)} onToggle={() => toggle(i.id)} />
            ))}
            {!shown.length && <li className="px-[var(--gutter,1.5rem)] py-4 text-muted max-md:px-4">nothing here</li>}
          </ul>
        </>
      )}

      {chosen.length > 0 && (
        <div className="sticky bottom-[var(--pinned,0px)] z-[5] flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border bg-bg px-[var(--gutter,1.5rem)] py-3 max-md:px-4">
          <span className="text-13 font-medium text-text">{chosen.length} selected</span>
          <span className="min-w-0 flex-1 text-12 text-muted max-md:basis-full max-md:order-last">{unplanned ? `${many(unplanned, "has", "have")} no done when: ${audit.canPlan ? "better planned first" : "write one first"}` : audit.canPlan ? "an issue with no done when is better planned first" : "an issue with no done when stalls a builder"}</span>
          <Button variant="ghost" disabled={!!busy} onClick={() => setPicked(new Set())}>
            clear
          </Button>
          {audit.canPlan && (
            <Button disabled={!!busy} onClick={() => void mark({ plan: chosen })}>
              {busy === "plan" ? "queuing…" : "plan first"}
            </Button>
          )}
          <Button variant="primary" disabled={!!busy} onClick={() => void mark({ ready: chosen })}>
            {busy === "ready" ? "queuing…" : "queue to build"}
          </Button>
        </div>
      )}
      {error && <div className="verbatim border-t border-border px-[var(--gutter,1.5rem)] py-3 text-13 text-danger max-md:px-4">{error}</div>}
    </Frame>
  );
}

/** One thing that would stall a run, its issues on demand, and what fixes it. */
/** What an issue waits for, short enough for its row: past three issues, a count; the whole line shows on hover. */
function shortWaits(waits: string): string {
  const refs = waits.match(/[\w./-]*#\d+|[A-Z]+-\d+/g) ?? [];
  if (refs.length <= 3) return waits;
  return waits.startsWith("waits for its sub-issues") ? `waits for ${refs.length} sub-issues` : `waits for ${refs.length} issues`;
}

function Finding({ finding: f, busy, canPlan, onSkip, onPlan }: { finding: AuditFinding; busy: string | null; canPlan: boolean; onSkip(label: string): void; onPlan(ids: string[]): void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const plannable = canPlan && (f.kind === "no-done-when" || f.kind === "large");
  return (
    <li className="border-b border-border px-[var(--gutter,1.5rem)] py-3 last:border-b-0 max-md:px-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex min-w-0 flex-1 basis-64 items-start gap-3">
          <span className="dot mt-1.5" aria-hidden="true" style={{ background: MARK[f.kind] }} />
          <span className="min-w-0">
            <span className="verbatim text-text">{f.detail}</span>
            {f.issues.length > 0 && (
              <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="ml-2 cursor-pointer whitespace-nowrap text-12 text-muted hover:text-text max-md:ml-0 max-md:block">
                {many(f.issues.length, "issue")} {open ? "▴" : "▾"}
              </button>
            )}
          </span>
        </span>
        {f.kind === "skip-label" && f.label && (
          <Button className="max-md:ml-5" disabled={!!busy} onClick={() => onSkip(f.label!)}>
            {busy === `skip:${f.label}` ? "saving…" : (
              <>
                skip <span className="verbatim">“{f.label}”</span>
              </>
            )}
          </Button>
        )}
        {plannable && !confirm && (
          <Button className="max-md:ml-5" disabled={!!busy} onClick={() => setConfirm(true)}>
            plan these
          </Button>
        )}
      </div>
      {plannable && confirm && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 pl-5">
          <span className="min-w-0 flex-1 basis-56 text-12 text-muted">the planner runs on each once the project is live, and asks you before anything is built</span>
          <Button variant="ghost" disabled={busy === "plan"} onClick={() => setConfirm(false)}>
            cancel
          </Button>
          <Button variant="primary" disabled={!!busy} onClick={() => onPlan(f.issues)}>
            {busy === "plan" ? "queuing…" : `confirm: plan ${many(f.issues.length, "issue")}`}
          </Button>
        </div>
      )}
      {open && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 pl-5 text-12">
          {f.issues.map((id) => (
            <span key={id} className="verbatim text-muted">
              {issueRef(id)}
            </span>
          ))}
        </div>
      )}
    </li>
  );
}

/** One open issue: a checkbox when it can be queued, its ref and title, where it stands (a skipped one dimmed, with the label that keeps it out), its flags and what it waits for. */
function IssueRow({ issue: i, skipLabels, proposals = [], picked, onToggle }: { issue: AuditIssue; skipLabels: string[]; proposals?: Array<{ card: number; move: string; what: string }>; picked: boolean; onToggle(): void }) {
  const can = selectable(i);
  const state = STATE[i.state];
  const dim = i.state === "skipped" || i.state === "working" || i.state === "review";
  return (
    <li>
      <label className={`relative flex min-h-9 items-center gap-3 border-b border-border px-[var(--gutter,1.5rem)] py-1.5 transition-colors duration-80 max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-2.5 ${picked ? "focused" : can ? "cursor-pointer hover:bg-raised/50" : "cursor-default"}`}>
        <input type="checkbox" className="size-3.5 flex-none accent-accent disabled:opacity-30" disabled={!can} checked={picked} onChange={onToggle} aria-label={`select ${issueRef(i.id)}`} />
        <span className={`verbatim w-12 flex-none text-12 text-muted`}>{issueRef(i.id)}</span>
        <span className={`verbatim min-w-0 flex-1 truncate max-md:basis-[calc(100%-7rem)] ${dim ? "text-muted" : "text-text"}`} title={i.title}>
          {i.title}
        </span>
        <span className="flex flex-none flex-wrap items-center justify-end gap-1.5 max-md:ml-[calc(0.875rem+0.75rem)] max-md:justify-start">
          {i.flags.map((f) => (
            <Badge key={f} kind={`flag:${f}`} className={f === "parent" ? "border-border text-muted" : "border-warning/40 text-warning"}>
              {FLAG[f]}
            </Badge>
          ))}
          {proposals.map((pr) => (
            <ProposalChip key={pr.card} proposal={pr} />
          ))}
          {state && i.state !== "open" && <Badge kind={`audit:${i.state}`} facts={i.state === "skipped" ? [skipReason(i, skipLabels) ?? "skipped"] : []} className={state.className}>{state.text}</Badge>}
          {i.state === "skipped" && (
            <span className="verbatim whitespace-nowrap text-11 text-muted" data-skip>
              {skipReason(i, skipLabels) ?? "skipped"}
            </span>
          )}
          {i.waits && (
            <span className="verbatim whitespace-nowrap text-11 text-muted" title={i.waits}>
              {shortWaits(i.waits)}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}
