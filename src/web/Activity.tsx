import { useEffect, useRef, useState } from "react";
import { ACTIVITY_KINDS, type ActivityKind, type ActivityRow, isKind, KIND_NAMES, who } from "../activity.ts";
import { ago, get, issueRef, link, scoped, useNow } from "./api.ts";
import { docs } from "./help.ts";
import { Button, Empty, ProjectName, RoleSquare } from "./ui.tsx";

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
  const now = useNow(30_000);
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
        <Empty title={search || kind ? "nothing matches" : "nothing happened yet"} hint={search || kind ? "try another kind or search" : "what shogun-flow, its agents and you do shows here"} docs={docs("the-board")} />
      ) : (
        <div role="list" aria-label="activity">
          {rows.map((e) => (
            <ActivityLine key={e.id} e={e} now={now} across={!project} roleIndex={roleIndex} />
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

/** A run's event row, as on its page, with who did it and, when it has one, its run's issue (a link to the run). */
function ActivityLine({ e, now, across, roleIndex }: { e: ActivityRow; now: number; across: boolean; roleIndex?(role: string): number }) {
  const agent = e.actor === "agent" && e.role;
  return (
    <div role="listitem" className="flex items-center gap-3 border-b border-border px-3 py-1 text-12 max-md:flex-wrap" data-type={e.type}>
      <span className="w-12 flex-none text-right text-11 text-muted" title={new Date(e.ts).toLocaleString()}>
        {ago(e.ts, now)}
      </span>
      {across && <ProjectName project={e.project} name={e.project.split("/").pop()} className="w-28 flex-none text-muted" />}
      <span className={`flex w-24 flex-none items-center gap-2 truncate ${e.actor === "owner" ? "text-text" : "text-muted"}`} data-who={who(e)}>
        {agent && !across && roleIndex && <RoleSquare index={roleIndex(e.role!)} />}
        <span className="truncate">{who(e)}</span>
      </span>
      <span className="w-28 flex-none truncate text-muted">{e.type}</span>
      <span className="verbatim min-w-0 flex-1 truncate text-muted max-md:basis-full" title={e.summary}>
        {e.summary}
      </span>
      {e.run_id && (
        <a href={link(`/history/${encodeURIComponent(e.run_id)}`, e.project)} className="flex w-56 min-w-0 flex-none items-center gap-2 no-underline max-md:w-auto" title={e.title ?? e.run_id}>
          {e.issue && <span className="flex-none text-muted">{issueRef(e.issue)}</span>}
          <span className="verbatim min-w-0 truncate text-muted">{e.title ?? e.run_id}</span>
        </a>
      )}
    </div>
  );
}
