// The Team page: the owner on top of an org chart of the project's roles, each with its numbers,
// grouped by where it runs, and the feed of what the agents are doing. Pure: the daemon reads the
// roles, the config and the database and hands them in.
import { modelFromWords } from "./core/role-models.ts";
import type { Config } from "./config.ts";
import { eventWords, slotsWords } from "./core/schedule.ts";
import type { RulesView } from "./core/rules.ts";
import { type Ending, endingOf } from "./core/outcome.ts";
import { isOn, type Place, placeholdersIn, placeholderWarnings, placeOf, type Role, type Trigger, triggerText } from "./core/roles.ts";
import type { EventRow, RoleStats, Run } from "./core/types.ts";

export const TEAM_GROUPS = ["planning", "building", "after-merge", "inbox", "scheduled", "never"] as const;
export type TeamGroup = (typeof TEAM_GROUPS)[number];

const GROUP_NAMES: Record<TeamGroup, string> = { planning: "planning", building: "building", "after-merge": "after merge", inbox: "before the inbox", scheduled: "scheduled", never: "never on its own" };

export interface RoleCard {
  name: string;
  title: string;
  description: string;
  /** The role's place in the list of roles: its hue. */
  index: number;
  /** When it runs, in plain words: "takes ready issues", "after the builder", "every hour". */
  when: string;
  /** Its trigger as the role file writes it. */
  on: string;
  off: boolean;
  error: string | null;
  source: Role["source"];
  version: string;
  prompt: string;
  /** The placeholders its prompt uses, and what is wrong with them: one that does not exist, or one its trigger leaves empty. */
  placeholders: string[];
  placeholderWarnings: string[];
  agent: string;
  /** The model said one way (`modelText`): the role's own or the configuration's by its short name, else `default (<what its latest run reported>)`, else `default`. */
  model: string;
  /** Where the model was set, when a role file or a config names one (`modelFromWords`); null when the configuration's own decides. */
  modelFrom?: string | null;
  live: number;
  runs: number;
  /** Runs that ended: done, failed or stopped. */
  finished: number;
  /** Done out of the runs that ended; null before one ended. */
  success: number | null;
  /** The owner's touches per run; null before the first run. */
  touchesPerRun: number | null;
  /** What the role on cards learnt: the rules the owner confirmed, the pending ones and the patterns asked every time; null on any other role. */
  rules?: RulesView | null;
}

export interface TeamView {
  /** What only the owner decides. */
  owner: string[];
  groups: Array<{ key: TeamGroup; name: string; roles: RoleCard[] }>;
}

/** Where a role sits in the chart: by the place it runs in, or its schedule. */
export function groupOf(role: Role): TeamGroup {
  if (role.trigger?.kind === "every" || role.trigger?.kind === "at" || role.trigger?.kind === "event") return "scheduled";
  if (role.trigger?.kind === "card" || role.trigger?.kind === "escalation" || role.trigger?.kind === "follow-up") return "inbox";
  const place = placeOf(role);
  if (place === "plan") return "planning";
  if (place === "after-merge") return "after-merge";
  return place ? "building" : "never";
}

const PLACE_WORDS: Record<Place, string> = {
  plan: "plans the issues marked to plan",
  "before-build": "before the builder",
  build: "takes ready issues",
  "after-build": "after the builder",
  red: "when a pull request turns red",
  "after-merge": "after merge",
};

/** A model's short name: `claude-opus-4-1-20250805` is `opus 4.1`, `claude-3-5-sonnet-latest` is `sonnet 3.5`; an alias or another vendor's id stays as written. */
export function modelName(id: string): string {
  const m = id.replace(/-(\d{8}|latest)(?=$|\[)/, "").match(/^claude-(?:([a-z]+)-(\d+)(?:-(\d{1,2}))?|(\d+)(?:-(\d{1,2}))?-([a-z]+))(\[.*\])?$/);
  if (!m) return id;
  const [family, major, minor] = m[1] ? [m[1], m[2], m[3]] : [m[6], m[4], m[5]];
  return `${family} ${major}${minor ? `.${minor}` : ""}${m[7] ?? ""}`;
}

/** The model a role runs, said one way: the one chosen (the role's or the configuration's) by its short name; none chosen, `default`, with what its latest run reported in brackets when one did. */
export function modelText(chosen: string | null, reported: string | null): string {
  if (chosen) return modelName(chosen);
  return reported ? `default (${modelName(reported)})` : "default";
}

/** When a role runs, in plain words; a role with no trigger runs only when asked. */
export function whenText(t: Trigger | null, also: Extract<Trigger, { kind: "event" }> | null = null): string {
  const main = whenMain(t);
  return also ? `${main}, and ${eventWords(also.type)}` : main;
}

function whenMain(t: Trigger | null): string {
  if (!t) return "on demand";
  if (t.kind === "place") return PLACE_WORDS[t.place];
  if (t.kind === "card") return "when a card opens, before you see it";
  if (t.kind === "escalation") return "when a card would reach you, while the machine's CTO is on";
  if (t.kind === "follow-up") return "when a merge leaves checks for you, before you see them";
  if (t.kind === "at") return slotsWords(t.slots);
  if (t.kind === "event") return eventWords(t.type);
  const m = t.text.match(/^every (\d+)([mh])/);
  if (!m) return t.text;
  const n = Number(m[1]);
  const unit = m[2] === "h" ? "hour" : "minute";
  return `${n === 1 ? `every ${unit}` : `every ${n} ${unit}s`}${t.idle ? ", when idle" : ""}`;
}

export function teamView({ roles, off, config, stats, rules = null }: { roles: Role[]; off: string[]; config: Config; stats: RoleStats[]; rules?: RulesView | null }): TeamView {
  const cards = roles.map((r, index): RoleCard & { group: TeamGroup } => {
    const s = stats.find((x) => x.role === r.name);
    const finished = s ? s.done + s.failed + s.stopped : 0;
    return {
      group: groupOf(r),
      name: r.name,
      title: r.title,
      description: r.description,
      index,
      when: whenText(r.trigger, r.also),
      on: triggerText(r.trigger),
      off: !isOn(r, off) && !r.error && r.trigger !== null,
      error: r.error,
      source: r.source,
      version: r.version,
      prompt: r.prompt,
      placeholders: placeholdersIn(r.prompt),
      placeholderWarnings: placeholderWarnings(r.prompt, r.trigger, r.also),
      agent: r.agent ?? config.agent.kind,
      model: modelText(r.model ?? config.agent.model ?? null, s?.model ?? null),
      modelFrom: modelFromWords(r),
      live: s?.live ?? 0,
      runs: s?.runs ?? 0,
      finished,
      success: finished ? s!.done / finished : null,
      touchesPerRun: s?.runs ? s.touches / s.runs : null,
      rules: r.trigger?.kind === "card" && isOn(r, off) ? rules : null,
    };
  });
  return {
    owner: [config.merge.auto ? "merging what auto-merge leaves to you" : "merging pull requests", "secrets", "production"],
    groups: TEAM_GROUPS.map((key) => ({ key, name: GROUP_NAMES[key], roles: cards.filter((c) => c.group === key).map(({ group: _, ...c }) => c) })).filter((g) => g.roles.length),
  };
}

/** The events the feed reads: what the agent does and says, the questions it asks and its pull requests. */
export const FEED_TYPES = ["tool", "note", "turn.end", "card", "pr", "pr.merged", "issue.opened", "issue.comment", "net.refused", "host.allowed", "secret.asked", "run.followup", "triage.handled", "triage.question", "triage.note", "triage.waits", "triage.rule.withdrawn"];

/** How far back a run's events are read: enough for its tool calls to be summed up. */
export const FEED_PER_RUN = 80;

/** One line of the feed: what the agent said, the tools it used summed up, a question, a pull request. */
export interface FeedItem {
  id: number;
  ts: number;
  kind: "said" | "note" | "tools" | "asked" | "opened" | "handed over" | "merged" | "sent back" | "passed" | "triaged";
  text: string;
}

export interface FeedRun {
  run: Pick<Run, "id" | "issue" | "title" | "role" | "status" | "pr" | "started_at" | "ended_at" | "agent" | "account">;
  /** How the run ended, in History's words; null while it is live. */
  ending: Ending | null;
  /** Newest first. */
  items: FeedItem[];
}

const COMMANDS = new Set(["Bash", "shell", "exec_command", "local_shell", "container.exec", "unified_exec"]);
const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
const READS = new Set(["Read", "NotebookRead", "view_image"]);
const SEARCHES = new Set(["Grep", "Glob", "LS", "ToolSearch"]);
const WEB = new Set(["WebFetch", "WebSearch", "web_search"]);

/** What a command did, in a few words; null when it is just a command. */
function commandKind(cmd: string): string | null {
  if (/\b(test|tests|vitest|jest|pytest|mocha|rspec)\b/.test(cmd)) return "ran the tests";
  if (/\b(typecheck|tsc|lint|eslint|biome|clippy|ruff|mypy)\b/.test(cmd)) return "ran the checks";
  if (/\b(build|compile)\b/.test(cmd)) return "built it";
  if (/\bgh pr create\b/.test(cmd)) return "opened a pull request";
  if (/\bgh pr checks\b/.test(cmd)) return "watched the checks";
  if (/\bgit commit\b/.test(cmd)) return "committed";
  if (/\bgit push\b/.test(cmd)) return "pushed";
  if (/\b(install|add)\b/.test(cmd) && /\b(pnpm|npm|yarn|bun|pip|cargo)\b/.test(cmd)) return "installed packages";
  return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A run of tool calls summed up: "read 6 files, edited 4 files, ran the tests". */
export function sumTools(summaries: string[]): string {
  const said: string[] = [];
  const sets = { read: new Set<string>(), edited: new Set<string>(), searched: 0, commands: 0, web: 0, other: new Set<string>() };
  const order: string[] = [];
  const mark = (key: string) => order.includes(key) || order.push(key);
  // Oldest first, so the line reads in the order the agent worked.
  for (const s of [...summaries].reverse()) {
    const i = s.indexOf(": ");
    const tool = i < 0 ? s : s.slice(0, i);
    const detail = i < 0 ? "" : s.slice(i + 2);
    if (COMMANDS.has(tool)) {
      const kind = commandKind(detail);
      if (kind) {
        if (!said.includes(kind)) said.push(kind);
        mark(`said:${kind}`);
      } else {
        sets.commands++;
        mark("commands");
      }
    } else if (EDITS.has(tool)) {
      sets.edited.add(detail || `${sets.edited.size}`);
      mark("edited");
    } else if (READS.has(tool)) {
      sets.read.add(detail || `${sets.read.size}`);
      mark("read");
    } else if (SEARCHES.has(tool)) {
      sets.searched++;
      mark("searched");
    } else if (WEB.has(tool)) {
      sets.web++;
      mark("web");
    } else if (tool !== "AskUserQuestion" && tool !== "TodoWrite") {
      sets.other.add(tool.replace(/^mcp__/, "").replace(/__/g, " "));
      mark("other");
    }
  }
  const parts = order.map((key) => {
    if (key.startsWith("said:")) return key.slice(5);
    if (key === "read") return `read ${plural(sets.read.size, "file")}`;
    if (key === "edited") return `edited ${plural(sets.edited.size, "file")}`;
    if (key === "searched") return "searched the code";
    if (key === "commands") return `ran ${plural(sets.commands, "command")}`;
    if (key === "web") return "looked on the web";
    return `used ${[...sets.other].join(", ")}`;
  });
  return parts.join(", ") || "planned its work";
}

/** A line that is not the agent's own words: a tag a tool or the harness put in its turn. */
const notItsWords = (text: string) => !text.trim() || /^\s*<[a-z][\w-]*[\s>]/i.test(text);

/** A run's events, newest first, as the lines a person reads: consecutive tool calls become one, plumbing is left out. */
export function feedItems(events: Array<Pick<EventRow, "id" | "ts" | "type" | "summary">>): FeedItem[] {
  const items: FeedItem[] = [];
  let tools: Array<Pick<EventRow, "id" | "ts" | "summary">> = [];
  const flush = () => {
    if (tools.length) items.push({ id: tools[0]!.id, ts: tools[0]!.ts, kind: "tools", text: sumTools(tools.map((t) => t.summary)) });
    tools = [];
  };
  for (const e of events) {
    if (e.type === "tool") {
      tools.push(e);
      continue;
    }
    const item = feedItem(e);
    if (!item) continue;
    flush();
    items.push(item);
  }
  flush();
  return items;
}

function feedItem(e: Pick<EventRow, "id" | "ts" | "type" | "summary">): FeedItem | null {
  const at = { id: e.id, ts: e.ts };
  const s = e.summary;
  switch (e.type) {
    case "note":
      return notItsWords(s) ? null : { ...at, kind: "note", text: s };
    case "turn.end": {
      if (notItsWords(s)) return null;
      const ready = s.match(/^READY PR #?(\d+)/);
      if (ready) return { ...at, kind: "handed over", text: `pull request #${ready[1]}` };
      if (s.startsWith("REVIEW CHANGES: ")) return { ...at, kind: "sent back", text: s.slice(16) };
      if (s === "REVIEW OK") return { ...at, kind: "passed", text: "the review found nothing to change" };
      if (s === "PLAN READY") return { ...at, kind: "said", text: "the plan is ready" };
      return { ...at, kind: "said", text: s.replace(/^(BLOCKED|PLAN BLOCKED): /, "blocked: ") };
    }
    case "card": {
      // Only the agent's own questions: the other cards are shogun's.
      const m = s.match(/^(ask|permission): ([\s\S]*)$/);
      return m ? { ...at, kind: "asked", text: m[2]! } : null;
    }
    case "pr":
      return { ...at, kind: "opened", text: s };
    case "pr.merged":
      return { ...at, kind: "merged", text: s.replace(/^pull request (#\d+) merged.*$/, "pull request $1") };
    // What the run wrote to the tracker through `shogun-issue`: an issue it filed, a comment it posted.
    case "issue.opened":
      return { ...at, kind: "opened", text: `issue ${s}` };
    case "issue.comment":
      return { ...at, kind: "note", text: s };
    // A secret only the owner has, which its card asks for: the name, never a value.
    case "secret.asked":
      return { ...at, kind: "asked", text: s.replace(/^the \S+ asked for (\S+)$/, "for $1, a secret only you have") };
    // What the builder left to the owner because the run cannot reach the app.
    case "run.followup":
      return { ...at, kind: "note", text: s };
    // Triage's line on a card: what it answered for the owner, asked them, noted, or parked the issue on. The card's kind in front is dropped.
    case "triage.handled":
      return { ...at, kind: "triaged", text: `handled: ${s.replace(/^\w+: /, "")}` };
    case "triage.question":
      return { ...at, kind: "triaged", text: `asked you: ${s.replace(/^\w+: /, "")}` };
    case "triage.note":
      return { ...at, kind: "triaged", text: `note: ${s.replace(/^\w+: /, "")}` };
    case "triage.waits":
      return { ...at, kind: "triaged", text: `parked: ${s.replace(/^\w+: /, "")}` };
    case "triage.rule.withdrawn":
      return { ...at, kind: "triaged", text: s };
    default:
      return null;
  }
}

/** The feed's runs as the board gets them: each with its lines, newest first. */
export function feedView(rows: Array<{ run: Run; events: EventRow[] }>): FeedRun[] {
  return rows.map(({ run, events }) => ({
    run: { id: run.id, issue: run.issue, title: run.title, role: run.role, status: run.status, pr: run.pr, started_at: run.started_at, ended_at: run.ended_at, agent: run.agent, account: run.account },
    ending: run.ended_at === null ? null : endingOf(run),
    items: feedItems(events),
  }));
}
