import { memo, useEffect, useMemo, useRef, useState } from "react";
import { type FinishedRun, get, issueRef, link, type Run, scoped, tokens } from "./api.ts";
import { historyIssues, historyRoles, type HistoryRun, type IssueFilter, type IssueHistory, ISSUE_STATES, type IssueState, outcomeChip, outcomeWhy, runPage, stateHue } from "./history.ts";
import { TOKENS, TOUCH } from "./define.ts";
import { RunPanel } from "./RunPanel.tsx";
import { usePoll } from "./poll.ts";
import { Ago, Empty, Pill, RoleSquare, RunMark, Section, typing } from "./ui.tsx";

const DRAW = 25;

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
    <a href={link(`/${runPage(run)}/${run.id}`)} className={`row no-underline ${open ? "focused" : ""}`} data-run={run.id} title={compact ? numbersTitle(run.touches ?? 0, used) : undefined}>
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
        <Pill hue={chip.color} moving={live}>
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

/** An issue's line: where it ended up, its pull request and when, its runs' touches and tokens added up. */
export const IssueRow = memo(function IssueRow({ item, index, focused, compact = false, now, onFocus }: { item: IssueHistory; index: number; focused: boolean; compact?: boolean; now?: number; onFocus(index: number): void }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" });
  }, [focused]);
  const touches = item.runs.reduce((n, r) => n + (r.touches ?? 0), 0);
  const used = item.runs.reduce((n, r) => n + r.tokens_in + r.tokens_out, 0);
  const last = item.runs.at(-1)!;
  return (
    <a ref={ref} href={link(`/${runPage(last)}/${last.id}`)} onClick={() => onFocus(index)} className={`row focusable no-underline ${focused ? "focused" : ""}`} data-issue={item.issue} title={compact ? numbersTitle(touches, used) : undefined}>
      <span className="w-5 flex-none" />
      <span className="min-w-12 flex-none">{issueRef(item.issue)}</span>
      <span className="verbatim min-w-0 flex-1 truncate">{item.title}</span>
      <span className="flex w-28 flex-none justify-end" data-state={item.state}>
        <Pill hue={stateHue(item.state)} moving={item.state === "at work"}>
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
    </a>
  );
});

/** The columns' names over the rows, each with what it counts on hover; the widths are the rows'. With a run open beside the list, one line: issue · state · pr · when, the numbers in each row's tooltip. */
export function EndedHeader({ compact }: { compact: boolean }) {
  const wide = `max-md:hidden ${compact ? "hidden" : ""}`;
  return (
    <div className="flex h-7 items-center gap-3 whitespace-nowrap border-b border-border pr-3 pl-[14px] text-11 text-muted" data-history-header>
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
  const [data, setData] = useState<{ runs: FinishedRun[]; live: Run[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<IssueFilter>({ role, state: null });
  const [focus, setFocus] = useState(0);
  // An address that names a role (Team's run count links here) filters by it.
  useEffect(() => {
    if (role) setFilter((f) => ({ ...f, role }));
  }, [role]);

  // Read again when the board changes, one read at a time; a failed one backs off. An answer like the last keeps the rows as drawn.
  const seen = useRef("");
  usePoll(
    project,
    (signal) => get<{ runs: FinishedRun[]; live?: Run[] }>(scoped("/history", project), signal),
    {
      every: () => null,
      ok: (d) => Array.isArray(d?.runs),
      onValue: (d) => {
        setFailed(null);
        const text = JSON.stringify(d);
        if (text === seen.current) return;
        seen.current = text;
        setData({ runs: d.runs, live: d.live ?? [] });
      },
      onError: (e) => setFailed(e.message),
    },
    [tick],
  );

  const issues = useMemo(() => (data ? historyIssues(data.runs, data.live, filter) : []), [data, filter]);
  const roles = useMemo(() => {
    const all = data ? historyRoles(data.runs) : [];
    return filter.role && !all.includes(filter.role) ? [...all, filter.role] : all;
  }, [data, filter.role]);
  const at = Math.min(focus, Math.max(0, issues.length - 1));

  // Drawn a screenful at a time, each in its own task, so a long history never holds the main thread in one go.
  const [drawn, setDrawn] = useState(DRAW);
  useEffect(() => setDrawn(DRAW), [project, filter]);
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
  }, [openId, issues]);

  // One listener for the page's life, reading the list and the focus as they are at the key press.
  const keys = useRef({ issues, at });
  keys.current = { issues, at };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { issues, at } = keys.current;
      if (typing(e) || !issues.length) return;
      if (e.key === "j" || e.key === "ArrowDown") setFocus(Math.min(issues.length - 1, at + 1));
      else if (e.key === "k" || e.key === "ArrowUp") setFocus(Math.max(0, at - 1));
      else if (e.key === "Enter") {
        const last = issues[at]!.runs.at(-1)!;
        location.hash = link(`/${runPage(last)}/${last.id}`);
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full min-h-0">
      <div className={`min-w-0 flex-1 overflow-auto ${openId ? "max-lg:hidden" : ""}`}>
        <Section
          title={data ? `history · ${issues.length} ${issues.length === 1 ? "issue" : "issues"}` : "history"}
          right={
            <div className="flex items-center gap-2">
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
            <div className="verbatim px-3 py-3 text-danger">could not read the history: {failed}</div>
          ) : !data ? (
            <Empty title="loading" />
          ) : issues.length ? (
            <>
              <EndedHeader compact={!!openId} />
              {shown.map((it, i) => (
                <div key={it.issue} className="border-b border-border" data-issue-group={it.issue}>
                  <IssueRow item={it} index={i} focused={i === at} compact={!!openId} onFocus={setFocus} />
                  {it.runs.map((r) => (
                    <EndedRow key={r.id} run={r} open={r.id === openId} compact={!!openId} roleIndex={roleIndex(r.role)} />
                  ))}
                </div>
              ))}
            </>
          ) : data.runs.length ? (
            <Empty title="no issue matches" hint="pick another state or role" />
          ) : (
            <Empty title="no finished run yet" hint="an issue shows up here once one of its runs ends" docs="the-board" />
          )}
        </Section>
      </div>
      {openId && (
        <div className="min-w-0 flex-1 border-l border-border bg-surface lg:max-w-[60%] lg:flex-[1.4]">
          <RunPanel key={`${project}/${openId}`} project={project} base="history" id={openId} tick={tick} roleIndex={roleIndex} onError={onError} />
        </div>
      )}
    </div>
  );
}
