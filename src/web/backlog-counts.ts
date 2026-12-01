// How many issues each project has on its backlog (open, nobody decided on), for the projects column while the
// Backlog page is open. Kept outside React so the page and the column agree: the page writes the count of the project
// it shows as it sorts, the column reads the others' audits, on opening and once a minute (the daemon keeps an audit
// 30 s, so this is one tracker read per project a minute at most, and none while another page is open).

import { useEffect, useSyncExternalStore } from "react";
import { get, type IssueAudit, scoped } from "./api.ts";

/** How often the column reads the audits again while the Backlog page is open. */
export const BACKLOG_EVERY_MS = 60_000;

let counts: Readonly<Record<string, number>> = {};
const listeners = new Set<() => void>();

/** The issues of an audit nobody decided on: the ones the Backlog page sorts. */
export function backlogOf(audit: Pick<IssueAudit, "issues">): number {
  return audit.issues.filter((i) => i.state === "open").length;
}

/** Keeps a project's count; the column follows. */
export function setBacklogCount(project: string, n: number): void {
  if (counts[project] === n) return;
  counts = { ...counts, [project]: n };
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const read = () => counts;

/** Each project's backlog count as far as it is known; read from the daemon while `on`. */
export function useBacklogCounts(projects: string[], on: boolean): Readonly<Record<string, number>> {
  const now = useSyncExternalStore(subscribe, read, read);
  const key = projects.join("\n");
  useEffect(() => {
    if (!on || !projects.length) return;
    const c = new AbortController();
    const load = () => {
      for (const p of projects)
        get<IssueAudit>(scoped("/issues/audit", p), c.signal)
          .then((a) => !c.signal.aborted && setBacklogCount(p, backlogOf(a)))
          .catch(() => {});
    };
    load();
    const t = setInterval(load, BACKLOG_EVERY_MS);
    return () => (clearInterval(t), c.abort());
  }, [key, on]);
  return now;
}
