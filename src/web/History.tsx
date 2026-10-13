import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type FinishedRun, get, issueRef, link, type Run, scoped, tokens } from "./api.ts";
import { historyIssues, historyRoles, type HistoryRun, type IssueFilter, type IssueHistory, ISSUE_STATES, type IssueState, outcomeChip, outcomeWhy, runPage, stateHue } from "./history.ts";
import type { Ending } from "../core/outcome.ts";
import { TOKENS, TOUCH } from "./define.ts";
import { RunPanel } from "./RunPanel.tsx";
import { usePoll } from "./poll.ts";
import { Ago, Button, Empty, PanelEdge, Pill, RoleSquare, RunMark, Section, typing, usePanelWidth } from "./ui.tsx";
import { RUN_PANEL_BOUNDS, RUN_PANEL_DEFAULT } from "./RunPanel.tsx";

const DRAW = 25;

/** A page of History as the API answers it: the runs of a page of issues, and whether older issues follow (`next` reads them). */
export interface HistoryPage {
  runs: FinishedRun[];
  live: Run[];
  more: boolean;
  next: string | null;
}

/**
 * The older pages to keep when the first page is read again: they were chained from the first page's
 * `next`, so when that moves (a new issue on top pushes one down) the chain would skip the issue pushed
 * off the first page. Then they're dropped and "older" reads them again.
 */
export function olderAfterRefresh(before: HistoryPage | null, after: HistoryPage, older: HistoryPage[]): HistoryPage[] {
  return older.length && before?.next !== after.next ? [] : older;
}

/** The pages read so far as one list of runs; an issue on a newer page is left out of the older pages, so it is never shown twice. */
export function joinPages(first: HistoryPage, older: HistoryPage[]): { runs: FinishedRun[]; live: Run[] } {
  const runs = [...first.runs];
  const live = [...first.live];
  const seen = new Set(runs.map((r) => r.issue));
  for (const page of older) {
    const fresh = page.runs.filter((r) => !seen.has(r.issue));
    runs.push(...fresh);
    live.push(...page.live.filter((r) => !seen.has(r.issue)));
    for (const r of fresh) seen.add(r.issue);
  }
  return { runs, live };
}

const touchText = (n: number) => `${n} ${n === 1 ? "touch" : "touches"}`;

/** What the touches and tokens columns hold, for a row's tooltip when a run is open beside the list and they are hidden. */
export const numbersTitle = (touches: number, used: number) => `${touchText(touches)} · ${tokens(used)} tokens in and out`;

const tokensTitle = (r: Pick<Run, "tokens_in" | "tokens_out" | "tokens_cache_read" | "tokens_cache_write">) =>
  `tokens in and out (${TOKENS}): ${tokens(r.tokens_in)} in · ${tokens(r.tokens_out)} out · cache ${tokens(r.tokens_cache_read)} read · ${tokens(r.tokens_cache_write)} written`;

/** One run under its issue: its role, how it ended (or that it is at work), why, and its numbers. */
export const EndedRow = memo(function EndedRow({ run, open, compact, roleIndex, now }: { run: HistoryRun; open: boolean; compact: boolean; roleIndex: number; now?: number }) {
  const used = run.tokens_in + run.tokens_out;
  const live = run.ended_at === null;
  const chip = live ? { label: "at work", color: stateHue("at work") } : outcomeChip(run);
  return (
    <a href={link(`/${runPage(run)}/${run.id}`)} className={`row no-underline ${open ? "focused" : ""}`} data-run={run.id} aria-label={`run ${run.id}, ${run.role}, ${chip.label}`} title={compact ? numbersTitle(run.touches ?? 0, used) : undefined}>
      <span className="flex w-5 flex-none justify-center">
        <RunMark run={run} />
      </span>
      <span className="min-w-12 flex-none" />
      <span className="flex min-w-0 flex-1 items-center gap-2 truncate pl-3 text-12 text-muted" title={run.role} data-role={run.role}>
        <RoleSquare index={roleIndex} />
        {run.role}
        <span className={`verbatim hidden min-w-0 truncate ${compact ? "" : "lg:inline"}`}>{outcomeWhy(run)}</span>
      </span>
      <span className="flex w-28 flex-none justify-end" data-outcome={chip.label}>
        <Pill hue={chip.color} moving={live} kind={live ? "state:at work" : `ending:${chip.label as Ending}`} facts={live ? [] : [outcomeWhy(run)].filter(Boolean)} focusable={false}>
          {chip.label}
        </Pill>
      </span>
      <span className={`w-16 flex-none text-right text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`} title={TOUCH}>
        {run.touches ? touchText(run.touches) : ""}
      </span>
      <span className={`w-14 flex-none text-right text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`} title={tokensTitle(run)}>
        {used ? tokens(used) : ""}
      </span>
      <span className="w-12 flex-none text-right text-12 text-muted">{run.pr ? `pr ${run.pr}` : ""}</span>
      <span className="w-20 flex-none whitespace-nowrap text-right text-11 text-muted" data-when>{live ? (
          <>
            since <Ago ts={run.started_at} now={now} />
          </>
        ) : (
          <>
            <Ago ts={run.ended_at!} now={now} /> ago
          </>
        )}
      </span>
    </a>
  );
});

/** An issue's line: where it ended up, its pull request and when, its runs' touches and tokens added up. A click opens its runs under it, or closes them. */
export const IssueRow = memo(function IssueRow({ item, index, focused, expanded = false, compact = false, now, onFocus, onToggle }: { item: IssueHistory; index: number; focused: boolean; expanded?: boolean; compact?: boolean; now?: number; onFocus(index: number): void; onToggle?(issue: string): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const touches = item.runs.reduce((n, r) => n + (r.touches ?? 0), 0);
  const used = item.runs.reduce((n, r) => n + r.tokens_in + r.tokens_out, 0);
  const runs = `${item.runs.length} ${item.runs.length === 1 ? "run" : "runs"}`;
  return (
    <button
      ref={ref}
      type="button"
      onClick={() => {
        onFocus(index);
        onToggle?.(item.issue);
      }}
      aria-expanded={expanded}
      className={`row focusable w-full text-left ${focused ? "focused" : ""}`}
      data-issue={item.issue}
      title={compact ? `${runs} · ${numbersTitle(touches, used)}` : `${expanded ? "hide" : "show"} its ${runs}`}
    >
      <span className="w-5 flex-none text-center text-11 text-muted" aria-hidden>
        {expanded ? "▾" : "▸"}
      </span>
      <span className="min-w-12 flex-none">{issueRef(item.issue)}</span>
      <span className="verbatim min-w-0 flex-1 truncate" title={item.title}>{item.title}</span>
      <span className="flex w-28 flex-none justify-end" data-state={item.state}>
        <Pill hue={stateHue(item.state)} moving={item.state === "at work"} kind={`state:${item.state}`} focusable={false}>
          {item.state}
        </Pill>
      </span>
      <span className={`w-16 flex-none text-right text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`} title={TOUCH}>
        {touches ? touchText(touches) : ""}
      </span>
      <span className={`w-14 flex-none text-right text-12 text-muted max-md:hidden ${compact ? "hidden" : ""}`} title={`tokens in and out over its runs, without the cache. ${TOKENS}`}>
        {used ? tokens(used) : ""}
      </span>
      <span className="w-12 flex-none text-right text-12 text-muted">{item.pr ? `pr ${item.pr}` : ""}</span>
      <span className="w-20 flex-none whitespace-nowrap text-right text-11 text-muted" data-when>
        <Ago ts={item.at} now={now} /> ago
      </span>
    </button>
  );
});

/** The columns' names over the rows, each with what it counts on hover; the widths are the rows'. With a run open beside the list, one line: issue · state · pr · when, the numbers in each row's tooltip. */
export function EndedHeader({ compact }: { compact: boolean }) {
  const wide = `max-md:hidden ${compact ? "hidden" : ""}`;
  return (
    <div className="flex h-7 items-center gap-3 whitespace-nowrap border-b border-border pr-(--page-x) pl-[calc(var(--page-x)+2px)] text-11 text-muted" data-history-header>
      <span className="w-5 flex-none" />
      <span className="min-w-12 flex-none">issue</span>
      <span className="min-w-0 flex-1 truncate" title="the issue, and under it each run on it: the role, and why it ended that way">{compact ? "" : "title · runs"}</span>
      <span className="w-28 flex-none text-right" title="where the issue ended up (merged, with you, blocked, failed, stopped, at work); under it, how each run ended">state</span>
      <span className={`w-16 flex-none text-right ${wide}`} title={TOUCH}>touches</span>
      <span className={`w-14 flex-none text-right ${wide}`} title={`tokens in and out, without the cache. ${TOKENS}`}>tokens</span>
      <span className="w-12 flex-none text-right" title="the pull request the issue ended on, or the run opened or worked on">pr</span>
      <span className="w-20 flex-none text-right" title="when the issue got there, or the run ended">when</span>
    </div>
  );
}

/** Every issue a run ended on, newest first: where it ended up, its runs under it. A live run lives on Development. */
export function History({ project, openId, tick, role, roleIndex, onError }: { project: string; openId: string | null; tick: number; role: string | null; roleIndex(role: string): number; onError(e: string): void }) {
  const panel = usePanelWidth("run", RUN_PANEL_BOUNDS);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  // The first page, read again on every change of the board, and the older pages read on request, kept under it.
  const [first, setFirst] = useState<HistoryPage | null>(null);
  const [older, setOlder] = useState<HistoryPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState<IssueFilter>({ role, state: null });
  const [focus, setFocus] = useState(0);
  // An address that names a role (Team's run count links here) filters by it.
  useEffect(() => {
    if (role) setFilter((f) => ({ ...f, role }));
  }, [role]);

  const url = (before?: string) => {
    const params = new URLSearchParams();
    if (search) params.set("q", search);
    if (before) params.set("before", before);
    return scoped(`/history${params.size ? `?${params}` : ""}`, project);
  };

  // Read again when the board changes, one read at a time; a failed one backs off. An answer like the last keeps the rows as drawn.
  const seen = useRef("");
  const firstNow = useRef<HistoryPage | null>(null);
  const key = `${project}|${search}`;
  const keyNow = useRef(key);
  keyNow.current = key;
  useEffect(() => {
    seen.current = "";
    firstNow.current = null;
    setFirst(null);
    setOlder([]);
  }, [key]);
  usePoll(
    key,
    (signal) => get<Partial<HistoryPage>>(url(), signal),
    {
      every: () => null,
      ok: (d) => Array.isArray(d?.runs),
      onValue: (d) => {
        setFailed(null);
        const text = JSON.stringify(d);
        if (text === seen.current) return;
        seen.current = text;
        const page = { runs: d.runs!, live: d.live ?? [], more: !!d.more, next: d.next ?? null };
        setOlder((older) => olderAfterRefresh(firstNow.current, page, older));
        firstNow.current = page;
        setFirst(page);
      },
      onError: (e) => setFailed(e.message),
    },
    [tick],
  );

  const last = older.at(-1) ?? first;
  const more = !!last?.more && !!last.next;
  const readOlder = () => {
    if (!last?.next) return;
    setLoading(true);
    const asked = key;
    get<HistoryPage>(url(last.next))
      .then((page) => {
        if (asked === keyNow.current) setOlder((pages) => [...pages, { runs: page.runs, live: page.live ?? [], more: !!page.more, next: page.next ?? null }]);
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => setLoading(false));
  };
  // The pages as one: an issue the first page holds now is left out of the older pages that held it before.
  const data = useMemo(() => (first ? joinPages(first, older) : null), [first, older]);

  const issues = useMemo(() => (data ? historyIssues(data.runs, data.live, filter) : []), [data, filter]);
  const toggle = useCallback((issue: string) => setOpen((o) => {
    const next = new Set(o);
    if (!next.delete(issue)) next.add(issue);
    return next;
  }), []);
  const roles = useMemo(() => {
    const all = data ? historyRoles(data.runs) : [];
    return filter.role && !all.includes(filter.role) ? [...all, filter.role] : all;
  }, [data, filter.role]);
  const at = Math.min(focus, Math.max(0, issues.length - 1));

  // Drawn a screenful at a time, each in its own task, so a long history never holds the main thread in one go.
  const [drawn, setDrawn] = useState(DRAW);
  useEffect(() => setDrawn(DRAW), [project, filter, search]);
  useEffect(() => {
    if (drawn >= issues.length) return;
    const t = setTimeout(() => setDrawn((n) => n + DRAW), 0);
    return () => clearTimeout(t);
  }, [drawn, issues.length]);
  const shown = useMemo(() => issues.slice(0, Math.max(drawn, at + 1)), [issues, drawn, at]);

  // A run opened from a link focuses its issue, once: a later read of the board leaves j and k where they took it.
  const focusedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!openId || focusedFor.current === openId) return;
    const i = issues.findIndex((it) => it.runs.some((r) => r.id === openId));
    if (i < 0) return;
    focusedFor.current = openId;
    setFocus(i);
    setOpen((o) => (o.has(issues[i]!.issue) ? o : new Set(o).add(issues[i]!.issue)));
  }, [openId, issues]);

  // One listener for the page's life, reading the list and the focus as they are at the key press.
  const keys = useRef({ issues, at, toggle });
  keys.current = { issues, at, toggle };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { issues, at } = keys.current;
      if (typing(e) || !issues.length) return;
      if (e.key === "j" || e.key === "ArrowDown") setFocus(Math.min(issues.length - 1, at + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setFocus(Math.max(0, at - 1));
      else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement)) keys.current.toggle(issues[at]!.issue);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full min-h-0">
      <div className={`min-w-0 flex-1 overflow-auto ${openId ? "max-lg:hidden" : ""}`}>
        <Section
          title={data ? `history · ${issues.length} ${issues.length === 1 ? "issue" : "issues"}${more ? " so far" : ""}` : "history"}
          right={
            <div className="flex items-center gap-2">
              <input className="field h-7 w-48 text-12 max-md:w-32" type="search" aria-label="search history" placeholder="search issue or title" spellCheck={false} autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="field h-7 text-12" aria-label="state" value={filter.state ?? ""} onChange={(e) => setFilter({ ...filter, state: (e.target.value || null) as IssueState | null })}>
                <option value="">every state</option>
                {ISSUE_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <select className="field h-7 text-12" aria-label="role" value={filter.role ?? ""} onChange={(e) => setFilter({ ...filter, role: e.target.value || null })}>
                <option value="">every role</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          }
        >
          {failed && !data ? (
            <div className="verbatim px-page py-3 text-danger">could not read the history: {failed}</div>
          ) : !data ? (
            <Empty title="loading" />
          ) : issues.length || more ? (
            <>
              <EndedHeader compact={!!openId} />
              {shown.map((it, i) => (
                <div key={it.issue} className="border-b border-border" data-issue-group={it.issue}>
                  <IssueRow item={it} index={i} focused={i === at} expanded={open.has(it.issue)} compact={!!openId} onFocus={setFocus} onToggle={toggle} />
                  {open.has(it.issue) &&
                    it.runs.map((r) => <EndedRow key={r.id} run={r} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} />)}
                </div>
              ))}
              {!issues.length && <p className="px-page py-3 text-12 text-muted">no issue on the pages read so far matches · older ones may</p>}
              {more && shown.length >= issues.length && (
                <div className="flex justify-center p-3">
                  <Button variant="ghost" onClick={readOlder} disabled={loading}>
                    {loading ? "loading" : "older"}
                  </Button>
                </div>
              )}
            </>
          ) : data.runs.length || search ? (
            <Empty title="no issue matches" hint={search ? "try another search, state or role" : "pick another state or role"} />
          ) : (
            <Empty title="no finished run yet" hint="an issue shows up here once one of its runs ends" docs="the-board" />
          )}
        </Section>
      </div>
      {openId && (
        <div className={`relative min-w-0 border-l border-border bg-surface ${panel.width === null ? "flex-1 lg:max-w-[60%] lg:flex-[1.4]" : "max-lg:flex-1 lg:flex-none"}`} style={panel.width === null ? undefined : { width: panel.width }} data-run-panel-width={panel.width ?? "default"}>
          <PanelEdge side="left" label="resize the run panel" width={panel.width} fallback={RUN_PANEL_DEFAULT} bounds={RUN_PANEL_BOUNDS} onWidth={panel.set} onReset={panel.reset} />
          <RunPanel key={`${project}/${openId}`} project={project} base="history" id={openId} tick={tick} roleIndex={roleIndex} onError={onError} />
        </div>
      )}
    </div>
  );
}
