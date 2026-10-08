// The Team page: the owner on top of an org chart of the project's roles, each with its numbers,
// grouped by where it runs, and the feed of what the agents are doing. Pure: the daemon reads the
// roles, the config and the database and hands them in.
import type { Config } from "./config.ts";
import { isOn, placeOf, type Role, triggerText } from "./core/roles.ts";
import type { EventRow, RoleStats, Run } from "./core/types.ts";

export const TEAM_GROUPS = ["planning", "building", "after-merge", "scheduled", "never"] as const;
export type TeamGroup = (typeof TEAM_GROUPS)[number];

const GROUP_NAMES: Record<TeamGroup, string> = { planning: "planning", building: "building", "after-merge": "after merge", scheduled: "scheduled", never: "never on its own" };

export interface RoleCard {
  name: string;
  title: string;
  description: string;
  /** The role's place in the list of roles: its hue. */
  index: number;
  when: string;
  off: boolean;
  error: string | null;
  source: Role["source"];
  version: string;
  prompt: string;
  agent: string;
  /** The role's own model, else the configuration's, else what its latest run reported; null when none says. */
  model: string | null;
  live: number;
  runs: number;
  /** Runs that ended: done, failed or stopped. */
  finished: number;
  /** Done out of the runs that ended; null before one ended. */
  success: number | null;
  /** The owner's touches per run; null before the first run. */
  touchesPerRun: number | null;
}

export interface TeamView {
  /** What only the owner decides. */
  owner: string[];
  groups: Array<{ key: TeamGroup; name: string; roles: RoleCard[] }>;
}

/** Where a role sits in the chart: by the place it runs in, or its schedule. */
export function groupOf(role: Role): TeamGroup {
  if (role.trigger?.kind === "every") return "scheduled";
  const place = placeOf(role);
  if (place === "plan") return "planning";
  if (place === "after-merge") return "after-merge";
  return place ? "building" : "never";
}

export function teamView({ roles, off, config, stats }: { roles: Role[]; off: string[]; config: Config; stats: RoleStats[] }): TeamView {
  const cards = roles.map((r, index): RoleCard & { group: TeamGroup } => {
    const s = stats.find((x) => x.role === r.name);
    const finished = s ? s.done + s.failed + s.stopped : 0;
    return {
      group: groupOf(r),
      name: r.name,
      title: r.title,
      description: r.description,
      index,
      when: triggerText(r.trigger),
      off: !isOn(r, off) && !r.error && r.trigger !== null,
      error: r.error,
      source: r.source,
      version: r.version,
      prompt: r.prompt,
      agent: r.agent ?? config.agent.kind,
      model: r.model ?? config.agent.model ?? s?.model ?? null,
      live: s?.live ?? 0,
      runs: s?.runs ?? 0,
      finished,
      success: finished ? s!.done / finished : null,
      touchesPerRun: s?.runs ? s.touches / s.runs : null,
    };
  });
  return {
    owner: [config.merge.auto ? "merging what auto-merge leaves to you" : "merging pull requests", "secrets", "production"],
    groups: TEAM_GROUPS.map((key) => ({ key, name: GROUP_NAMES[key], roles: cards.filter((c) => c.group === key).map(({ group: _, ...c }) => c) })).filter((g) => g.roles.length),
  };
}

/** The events the feed shows: what the agent does and says, the questions it asks and the pull requests. */
export const FEED_TYPES = ["tool", "note", "prompt", "card", "answer", "reply", "pr", "turn.end", "pr.merged", "pr.red", "pr.green", "status"];

export interface FeedRun {
  run: Pick<Run, "id" | "issue" | "title" | "role" | "status" | "pr" | "started_at" | "ended_at">;
  events: Array<Pick<EventRow, "id" | "ts" | "type" | "summary">>;
}

/** The feed's runs as the board gets them, without what it has no use for. */
export function feedView(rows: Array<{ run: Run; events: EventRow[] }>): FeedRun[] {
  return rows.map(({ run, events }) => ({
    run: { id: run.id, issue: run.issue, title: run.title, role: run.role, status: run.status, pr: run.pr, started_at: run.started_at, ended_at: run.ended_at },
    events: events.map((e) => ({ id: e.id, ts: e.ts, type: e.type, summary: e.summary })),
  }));
}
