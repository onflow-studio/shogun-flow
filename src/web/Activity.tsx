import { useEffect, useRef, useState } from "react";
import { ACTIVITY_KINDS, type ActivityItem, type ActivityKind, type ActivityRow, activityGroups, dayKey, dayLabel, type IssueGroup, isKind, KIND_NAMES, type ProjectBlock, spanAgo, typeName, who } from "../activity.ts";
import { ago, get, issueRef, link, projectIndex, scoped, useNow } from "./api.ts";
import { Ago, Button, Empty, RoleSquare, roleHue } from "./ui.tsx";

/** Where the page lives: a project's, or every project's (`project` null). `kind` is the filter in the address. */
export const activityLink = (project: string | null, kind: ActivityKind | null = null): string => {
  const path = `/activity${kind ? `/${kind}` : ""}`;
  return project ? link(path, project) : `#${path}`;
};

/**
 * Everything shogun-flow did, newest first: one project's events, or every project's with each row naming its
 * project. Filtered by kind (in the address, so Home can link to the merges) and by a search; older rows on request.
 */
export function Activity({ project, filter, tick, roleIndex }: { project: string | null; filter: string | null; tick: number; roleIndex?(role: string): number }) {
  const kind = isKind(filter) ? filter : null;
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const filters = `${project ?? ""}|${kind ?? ""}|${search}`;
  const shown = useRef(filters);

  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const url = (before?: number) => {
    const params = new URLSearchParams();
    if (kind) params.set("kind", kind);
    if (search) params.set("q", search);
    if (before) params.set("before", String(before));
    const qs = params.size ? `?${params}` : "";
    return project ? scoped(`/activity${qs}`, project) : `/api/activity${qs}`;
  };

  // The newest rows, read again on every change of the board; older rows already read stay below them.
  useEffect(() => {
    let alive = true;
    const same = shown.current === filters;
    get<{ events: ActivityRow[]; more: boolean }>(url())
      .then((page) => {
        if (!alive) return;
        shown.current = filters;
        const last = page.events.at(-1)?.id ?? 0;
        setRows((prev) => (same && prev ? [...page.events, ...prev.filter((r) => r.id < last)] : page.events));
        if (!same || page.more) setMore(page.more);
        setError(null);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [filters, tick]);

  const older = () => {
    const last = rows?.at(-1)?.id;
    if (!last) return;
    setLoading(true);
    get<{ events: ActivityRow[]; more: boolean }>(url(last))
      .then((page) => {
        setRows((prev) => [...(prev ?? []), ...page.events]);
        setMore(page.more);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-page py-3">
        <nav className="flex flex-wrap gap-2" aria-label="kinds">
          <a href={activityLink(project)} className="chip no-underline" aria-current={kind ? undefined : "page"}>
            everything
          </a>
          {ACTIVITY_KINDS.map((k) => (
            <a key={k} href={activityLink(project, k)} className="chip no-underline" aria-current={kind === k || (kind === "merges" && k === "prs") ? "page" : undefined}>
              {KIND_NAMES[k]}
            </a>
          ))}
        </nav>
        <span className="flex-1" />
        <input className="field w-64 max-md:w-full" type="search" aria-label="search activity" placeholder="search" spellCheck={false} autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {kind === "merges" && (
        <p className="border-b border-border px-page py-2 text-12 text-muted">
          the merges only · <a href={activityLink(project, "prs")}>every pull request</a>
        </p>
      )}

      {error && !rows ? (
        <Empty title="activity could not be read" hint={error} />
      ) : !rows ? (
        <div className="p-6 text-muted">loading</div>
      ) : !rows.length ? (
        search || kind ? (
          <Empty title="nothing matches" hint="try another kind or search" docs="the-board" />
        ) : (
          <Empty
            title="nothing happened yet"
            hint={
              <>
                what shogun-flow, its agents and you do shows here · the daemon's own plumbing (serving, spools, cleanup) is under <a href={activityLink(project, "daemon")}>daemon</a>
              </>
            }
            docs="the-board"
          />
        )
      ) : (
        <div role="list" aria-label="activity">
          {activityGroups(rows, !project).map((day) => (
            <div key={day.day} role="none">
              <DayLine ts={day.ts} />
              {day.blocks.map((block) => (
                <Block key={block.key} block={block} open={open} onOpen={(key) => setOpen((o) => new Set(o).add(key))} roleIndex={roleIndex} />
              ))}
            </div>
          ))}
          {more && (
            <div className="flex justify-center p-3">
              <Button variant="ghost" onClick={older} disabled={loading}>
                {loading ? "loading" : "older"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The line above a day's rows: today, yesterday, or its date. It turns over at midnight on its own clock. */
function DayLine({ ts }: { ts: number }) {
  const now = useNow(60_000);
  return (
    <div role="listitem" className="border-b border-border bg-surface px-page py-1 text-11 text-muted" data-day={dayKey(ts)}>
      {dayLabel(ts, now)}
    </div>
  );
}

/** How many rows of a run's group show before the rest fold under `N more`. */
const FOLD = 5;

/**
 * A run of one project's events. Across projects it carries the project's hue down its left edge and a header: its
 * short name, its time span and how many events; on a single project's page it is only its rows.
 */
export function Block({ block, open, onOpen, roleIndex }: { block: ProjectBlock; open: ReadonlySet<string>; onOpen(key: string): void; roleIndex?(role: string): number }) {
  const parts = block.parts.map((p) => ("group" in p ? <Group key={p.group.key} group={p.group} open={open.has(p.group.key)} onOpen={() => onOpen(p.group.key)} roleIndex={block.project ? undefined : roleIndex} /> : <ActivityLine key={p.item.row.id} item={p.item} roleIndex={block.project ? undefined : roleIndex} />));
  if (!block.project) return <>{parts}</>;
  return (
    <div role="none" className="border-l-2" style={{ borderLeftColor: roleHue(projectIndex(block.project)) }} data-project={block.project}>
      <BlockHeader block={block} />
      {parts}
    </div>
  );
}

function BlockHeader({ block }: { block: ProjectBlock }) {
  useNow(30_000);
  const name = block.project!.split("/").pop();
  return (
    <div role="listitem" className="flex items-center gap-3 border-b border-border px-page py-1 text-12" title={block.project!}>
      <span className="verbatim font-semibold text-text">{name}</span>
      <span className="text-11 text-muted">{spanAgo(block.newest, block.oldest, (ts) => ago(ts))}</span>
      <span className="text-11 text-muted">
        {block.count} {block.count === 1 ? "event" : "events"}
      </span>
    </div>
  );
}

/** An issue's events of the day, every run of it, under its title, which opens its newest run; past `FOLD` rows the rest open on a click. */
function Group({ group, open, onOpen, roleIndex }: { group: IssueGroup; open: boolean; onOpen(): void; roleIndex?(role: string): number }) {
  const shown = open ? group.items : group.items.slice(0, FOLD);
  const hidden = group.items.length - shown.length;
  return (
    <div role="none" data-run={group.run_id}>
      <div role="listitem" className="border-b border-border px-page py-1 text-12">
        <a href={link(`/history/${encodeURIComponent(group.run_id)}`, group.project)} className="flex min-w-0 items-center gap-2 no-underline" title={group.title ?? group.run_id}>
          {group.issue && <span className="flex-none text-muted">{issueRef(group.issue)}</span>}
          <span className="verbatim min-w-0 truncate text-accent">{group.title ?? group.run_id}</span>
          {group.runs.length > 1 && <span className="flex-none text-muted" data-runs={group.runs.length}>{group.runs.length} runs</span>}
        </a>
      </div>
      {shown.map((item) => (
        <ActivityLine key={item.row.id} item={item} inGroup roleIndex={roleIndex} />
      ))}
      {hidden > 0 && (
        <div role="listitem" className="border-b border-border text-12">
          <button type="button" className="w-full cursor-pointer py-1 pl-[calc(var(--page-x,12px)+1.25rem)] pr-[var(--page-x,12px)] text-left text-muted hover:bg-surface hover:text-text" onClick={onOpen} aria-label={`${hidden} more of ${group.issue ? issueRef(group.issue) : group.run_id}`}>
            {hidden} more
          </button>
        </div>
      )}
    </div>
  );
}

/** An event's row, as on its run's page, with who did it and the status changes it caused; a row with a run opens the run. Under its issue's title, indented and without the issue. */
function ActivityLine({ item, inGroup = false, roleIndex }: { item: ActivityItem; inGroup?: boolean; roleIndex?(role: string): number }) {
  const e = item.row;
  const agent = e.actor === "agent" && e.role;
  const cells = (
    <>
      <span className="w-12 flex-none text-right text-11 text-muted" title={new Date(e.ts).toLocaleString()}>
        <Ago ts={e.ts} />
      </span>
      <span className={`flex w-24 flex-none items-center gap-2 truncate ${e.actor === "owner" ? "text-text" : "text-muted"}`} data-who={who(e)}>
        {agent && roleIndex && <RoleSquare index={roleIndex(e.role!)} />}
        <span className="truncate">{who(e)}</span>
      </span>
      <span className="w-28 flex-none truncate text-muted" title={e.type}>
        {typeName(e.type)}
      </span>
      <span className="verbatim min-w-0 flex-[3_1_0%] truncate text-muted max-md:basis-full" title={item.statuses.length ? `${e.summary} · status ${item.statuses.join(", ")}` : e.summary}>
        {e.summary}
        {item.statuses.length > 0 && (
          <span className="text-11 text-dim" data-status>
            {" "}
            · {item.statuses.join(" · ")}
          </span>
        )}
      </span>
      {e.run_id && !inGroup && (
        <span className="flex min-w-0 flex-[2_1_14rem] items-center gap-2 max-md:basis-full" title={e.title ?? e.run_id}>
          {e.issue && <span className="flex-none text-muted">{issueRef(e.issue)}</span>}
          <span className="verbatim min-w-0 truncate text-accent">{e.title ?? e.run_id}</span>
        </span>
      )}
    </>
  );
  const row = `flex items-center gap-3 border-b border-border py-1 text-12 max-md:flex-wrap ${inGroup ? "pl-[calc(var(--page-x,12px)+1.25rem)] pr-[var(--page-x,12px)]" : "px-page"}`;
  return e.run_id ? (
    <div role="listitem" data-type={e.type}>
      <a href={link(`/history/${encodeURIComponent(e.run_id)}`, e.project)} className={`${row} text-text no-underline hover:bg-surface`} aria-label={`${typeName(e.type)}: ${e.summary} · open the run${e.issue ? ` of ${issueRef(e.issue)}` : ""}`}>
        {cells}
      </a>
    </div>
  ) : (
    <div role="listitem" className={row} data-type={e.type}>
      {cells}
    </div>
  );
}
