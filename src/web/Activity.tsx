import { Fragment, useEffect, useRef, useState } from "react";
import { ACTIVITY_KINDS, type ActivityKind, type ActivityRow, dayKey, dayLabel, isKind, KIND_NAMES, typeName, who } from "../activity.ts";
import { get, issueRef, link, scoped, useNow } from "./api.ts";
import { docs } from "./help.ts";
import { Ago, Button, Empty, ProjectName, RoleSquare } from "./ui.tsx";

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
    <div className="mx-auto max-w-[1100px]">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-3">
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
        <p className="border-b border-border px-3 py-2 text-12 text-muted">
          the merges only · <a href={activityLink(project, "prs")}>every pull request</a>
        </p>
      )}

      {error && !rows ? (
        <Empty title="activity could not be read" hint={error} />
      ) : !rows ? (
        <div className="p-6 text-muted">loading</div>
      ) : !rows.length ? (
        search || kind ? (
          <Empty title="nothing matches" hint="try another kind or search" docs={docs("the-board")} />
        ) : (
          <Empty
            title="nothing happened yet"
            hint={
              <>
                what shogun-flow, its agents and you do shows here · the daemon's own plumbing (serving, spools, cleanup) is under <a href={activityLink(project, "daemon")}>daemon</a>
              </>
            }
            docs={docs("the-board")}
          />
        )
      ) : (
        <div role="list" aria-label="activity">
          {rows.map((e, i) => (
            <Fragment key={e.id}>
              {(i === 0 || dayKey(e.ts) !== dayKey(rows[i - 1]!.ts)) && <DayLine ts={e.ts} />}
              <ActivityLine e={e} across={!project} roleIndex={roleIndex} />
            </Fragment>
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
    <div role="listitem" className="border-b border-border bg-surface px-3 py-1 text-11 text-muted" data-day={dayKey(ts)}>
      {dayLabel(ts, now)}
    </div>
  );
}

/** A run's event row, as on its page, with who did it and its run's issue; a row with a run opens the run. */
function ActivityLine({ e, across, roleIndex }: { e: ActivityRow; across: boolean; roleIndex?(role: string): number }) {
  const agent = e.actor === "agent" && e.role;
  const cells = (
    <>
      <span className="w-12 flex-none text-right text-11 text-muted" title={new Date(e.ts).toLocaleString()}>
        <Ago ts={e.ts} />
      </span>
      {across && <ProjectName project={e.project} name={e.project.split("/").pop()} className="w-28 flex-none text-muted" />}
      <span className={`flex w-24 flex-none items-center gap-2 truncate ${e.actor === "owner" ? "text-text" : "text-muted"}`} data-who={who(e)}>
        {agent && !across && roleIndex && <RoleSquare index={roleIndex(e.role!)} />}
        <span className="truncate">{who(e)}</span>
      </span>
      <span className="w-28 flex-none truncate text-muted" title={e.type}>
        {typeName(e.type)}
      </span>
      <span className="verbatim min-w-0 flex-1 truncate text-muted max-md:basis-full" title={e.summary}>
        {e.summary}
      </span>
      {e.run_id && (
        <span className="flex w-56 min-w-0 flex-none items-center gap-2 max-md:w-auto" title={e.title ?? e.run_id}>
          {e.issue && <span className="flex-none text-muted">{issueRef(e.issue)}</span>}
          <span className="verbatim min-w-0 truncate text-accent">{e.title ?? e.run_id}</span>
        </span>
      )}
    </>
  );
  const row = "flex items-center gap-3 border-b border-border px-3 py-1 text-12 max-md:flex-wrap";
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
