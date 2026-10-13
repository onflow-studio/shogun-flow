// Home's org chart: the owner on top, a node per project, and under each its roles as compact cards with their
// numbers. Pure: the API reads the roles, the stats and the live runs and hands them in.
import type { Role } from "./core/roles.ts";
import type { RoleStats, Run } from "./core/types.ts";

/** One role on a project's branch of the chart. */
export interface ChartRole {
  name: string;
  title: string;
  /** Its place in the project's list of roles: its hue. */
  index: number;
  /** Two letters on its avatar: `BU` for the builder, `CF` for the ci-fixer. */
  initials: string;
  /** Its runs at work now. */
  live: number;
  /** Of those, the ones held on a card for the owner. */
  waiting: number;
  runs: number;
  /** Done out of the runs that ended; null before one ended. */
  success: number | null;
}

/** The letters a role's avatar wears: the known roles by name, any other from the first letters of its words. */
export function initialsOf(role: string): string {
  const known: Record<string, string> = { builder: "BU", reviewer: "RV", "ci-fixer": "CF", planner: "PL", triage: "TR", revert: "RT" };
  if (known[role]) return known[role]!;
  const words = role.split(/[-_\s]+/).filter(Boolean);
  const letters = words.length > 1 ? words.map((w) => w[0]!).join("") : role.slice(0, 2);
  return letters.slice(0, 2).toUpperCase();
}

const LIVE = new Set<Run["status"]>(["starting", "working", "checking", "waiting", "idle"]);

/** The project's roles in their order, each with its numbers; `held` names the live runs an open card waits on, whatever their status. */
export function chartRoles({ roles, stats, live, held = [] }: { roles: Array<Pick<Role, "name" | "title">>; stats: RoleStats[]; live: Array<Pick<Run, "id" | "role" | "status">>; held?: string[] }): ChartRole[] {
  const names = roles.map((r) => r.name);
  for (const s of stats) if (!names.includes(s.role) && s.runs) names.push(s.role);
  return names.map((name, index) => {
    const role = roles.find((r) => r.name === name);
    const s = stats.find((x) => x.role === name);
    const finished = s ? s.done + s.failed + s.stopped : 0;
    const mine = live.filter((r) => r.role === name && LIVE.has(r.status));
    return {
      name,
      title: role?.title ?? name,
      index,
      initials: initialsOf(name),
      live: mine.length,
      waiting: mine.filter((r) => r.status === "waiting" || held.includes(r.id)).length,
      runs: s?.runs ?? 0,
      success: finished ? s!.done / finished : null,
    };
  });
}
