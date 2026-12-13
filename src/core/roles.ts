// A role is a markdown file: frontmatter (name, title, description, model, agent, on, default) and the
// prompt a session starts with; a `## codex` heading opens the prompt a Codex session gets instead. The built-in ones ship in the package; a file of the same name in
// the repository's `.shogun/roles/` replaces one, and any other file there adds a role. `on` says
// when the role runs: a place in the pipeline, a schedule, or `card` (when a card opens: triage).
import { type ModelFrom, type ModelSets, withModels } from "./role-models.ts";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { splitCodex } from "./auto.ts";
import { eventWords, parseSlots, parseSpan, slotsText, type Slot } from "./schedule.ts";
import { isTier, type Tier, TIERS } from "./tiers.ts";

/**
 * Where in the pipeline a role runs:
 * - `plan`: on an issue marked to be planned (the planner);
 * - `before-build`: on a ready issue, before the builder starts on it;
 * - `build`: on a ready issue, ending on a pull request (the builder);
 * - `after-build`: on the builder's green pull request, next to the reviewer;
 * - `red`: on a handed-over pull request that turned red or stopped merging (the ci-fixer);
 * - `after-merge`: on a merged pull request.
 */
export const PLACES = ["plan", "before-build", "build", "after-build", "red", "after-merge"] as const;
export type Place = (typeof PLACES)[number];

/** Places one role at most holds: the pipeline's own steps. */
export const SINGLE_PLACES: Place[] = ["plan", "build", "red"];

/** Places whose sessions write: a checkout on the run's branch, and a push. Every other role reads and reports. */
export const WRITING_PLACES: Place[] = ["build", "red"];

/**
 * When a role runs: a place; a period (`every 30m`, `every 2h when idle`: only while no builder is
 * at work and nothing ready could start); a time of day (`at 07:00`, `at 08:30, 18:30`, `at 07:30
 * mon`, the machine's local time, once per slot); an event the daemon writes for the project
 * (`on deploy.failed`, any event type, its summary in `{{event}}`); `card`: when a card opens,
 * before the inbox and the phone see it (triage), one role at most; or `escalation`: when a card
 * would reach the owner after that, read once more by the CTO (`src/core/cto.ts`), one role at most;
 * or `follow-up`: when a merge leaves checks for the owner, run first by the verifier
 * (`src/core/verifier.ts`), one role at most.
 */
export type Trigger = { kind: "place"; place: Place } | { kind: "every"; ms: number; text: string; idle: boolean } | { kind: "at"; slots: Slot[]; text: string } | { kind: "event"; type: string; text: string } | { kind: "card" } | { kind: "escalation" } | { kind: "follow-up" };

/** The schedule's bounds: often enough to be useful, rare enough not to fill the machine. */
const MIN_EVERY_MS = 5 * 60_000;
const MAX_EVERY_MS = 7 * 86_400_000;

/** The place a built-in role holds when its file names none, so a repository file replacing one keeps it. */
export const BUILT_IN_PLACES: Record<string, Place> = { planner: "plan", builder: "build", reviewer: "after-build", "ci-fixer": "red" };
/** The built-in role on cards, which a repository file replacing it keeps on them. */
export const BUILT_IN_ON_CARDS = "triage";
/** The built-in role on escalations, which a repository file replacing it keeps on them. */
export const BUILT_IN_ON_ESCALATIONS = "cto";
/** The built-in role on follow-ups, which a repository file replacing it keeps on them. */
export const BUILT_IN_ON_FOLLOW_UPS = "verifier";

export interface Role {
  name: string;
  title: string;
  description: string;
  model: string | null;
  /** The agent the role runs on (`claude`, `codex`, or `auto`: any agent with an account, at the `build` place; `src/core/auto.ts`); null = the one in the configuration. */
  agent: string | null;
  /** The account the role's runs are pinned to (`src/core/accounts.ts`); null = the pool's choice. */
  account: string | null;
  /** `tier: high`: every run of the role starts on this tier, whatever the issue says (`src/core/tiers.ts`); null = the issue's. */
  tier: Tier | null;
  /** When the role runs; null when it says nothing it can be run on, or says it wrong (`error`). */
  trigger: Trigger | null;
  /** `also: on issue.opened`: an event the role runs on besides its schedule; null for none. */
  also: Extract<Trigger, { kind: "event" }> | null;
  /** Why the role is refused: it never runs. */
  error: string | null;
  /** `cooldown: 20m`: not again within the window after a start; null for none. */
  cooldownMs: number | null;
  /** `once: true` (the default): one live run of the role at a time. */
  once: boolean;
  /** `only: { label: "Bug report" }` or `only: { state: "Backlog" }`: start only while such open issues exist, listed in `{{issues}}`. */
  only: { label?: string; state?: string } | null;
  /** `default: off`: the role runs only once the project turns it on (`roles.on`); a built-in that ships off. */
  defaultOff: boolean;
  /** `paths: src/web/**, *.css`: a role at `after-build` that reads only pull requests touching a matching file; one touching none passes it without a session. Null reads every pull request. */
  paths: string[] | null;
  /** The prompt a session starts with: the body before its `## codex` heading, when it has one. */
  prompt: string;
  /** The body from a `## codex` heading to the end of the file: what a Codex session gets in place of `prompt` (`promptFor`); null without one, and the same prompt goes to every agent. */
  codexPrompt: string | null;
  /** Hash of the file's content: a changed prompt is a new version. */
  version: string;
  source: "built-in" | "repository";
  /** Where `model` was set (`src/core/role-models.ts`): the role's file, or a config that names it for the role; unset on a role read without the configs. */
  modelFrom?: ModelFrom | null;
}

const UNITS: Record<string, number> = { m: 60_000, min: 60_000, minute: 60_000, minutes: 60_000, h: 3_600_000, hour: 3_600_000, hours: 3_600_000 };

/** `after-build`, `every 30m`, `every 2h when idle`, `at 07:00`, `at 07:30 mon`, `on deploy.failed`, `card`; throws with what is wrong and what is known. */
export function parseTrigger(text: string): Trigger {
  const t = text.trim().toLowerCase();
  if ((PLACES as readonly string[]).includes(t)) return { kind: "place", place: t as Place };
  if (t === "card") return { kind: "card" };
  if (t === "escalation") return { kind: "escalation" };
  if (t === "follow-up") return { kind: "follow-up" };
  const every = t.match(/^every\s+(\d+)\s*([a-z]+?)(\s+when\s+idle)?$/);
  if (every && UNITS[every[2]!]) {
    const n = Number(every[1]);
    const ms = n * UNITS[every[2]!]!;
    if (ms < MIN_EVERY_MS || ms > MAX_EVERY_MS) throw new Error(`on: ${text}: a schedule runs every 5 minutes at the most often and every 7 days at the least`);
    const idle = !!every[3];
    return { kind: "every", ms, text: `every ${n}${UNITS[every[2]!] === 60_000 ? "m" : "h"}${idle ? " when idle" : ""}`, idle };
  }
  const at = t.match(/^at\s+(.+)$/);
  if (at) {
    const slots = parseSlots(at[1]!);
    if (!slots) throw new Error(`on: ${text}: a time of day is written at 07:00, at 08:30, 18:30 or at 07:30 mon`);
    return { kind: "at", slots, text: slotsText(slots) };
  }
  const on = t.match(/^on\s+([a-z][a-z0-9_.-]*)$/);
  if (on) return { kind: "event", type: on[1]!, text: `on ${on[1]}` };
  throw new Error(`on: "${text}" is not a trigger shogun-flow knows. use a place (${PLACES.join(", ")}), card, escalation, follow-up, a schedule (every 30m, every 2h when idle, at 07:00, at 07:30 mon) or an event (on deploy.failed)`);
}

/** How a trigger is written. */
export function triggerText(t: Trigger | null): string {
  return !t ? "never on its own" : t.kind === "place" ? t.place : t.kind === "card" ? "card" : t.kind === "escalation" ? "escalation" : t.kind === "follow-up" ? "follow-up" : t.text;
}

/** An event trigger's type in words, for the Team page. */
export { eventWords };

export function parseRole(file: string, text: string, source: Role["source"]): Role {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  for (const line of (m?.[1] ?? "").split("\n")) {
    const kv = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (kv) meta[kv[1]!] = kv[2]!.trim().replace(/^["']|["']$/g, "");
  }
  const name = meta.name || file.replace(/\.md$/, "");
  const paths = meta.paths ? meta.paths.split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean) : [];
  let trigger: Trigger | null = null;
  let error: string | null = null;
  let cooldownMs: number | null = null;
  let only: Role["only"] = null;
  let also: Role["also"] = null;
  try {
    if (meta.on) trigger = parseTrigger(meta.on);
    else if (BUILT_IN_PLACES[name]) trigger = { kind: "place", place: BUILT_IN_PLACES[name] };
    else if (name === BUILT_IN_ON_CARDS) trigger = { kind: "card" };
    else if (name === BUILT_IN_ON_ESCALATIONS) trigger = { kind: "escalation" };
    else if (name === BUILT_IN_ON_FOLLOW_UPS) trigger = { kind: "follow-up" };
    if (meta.also) {
      const t = parseTrigger(meta.also);
      if (t.kind !== "event") throw new Error(`also: ${meta.also}: only an event goes beside a schedule (also: on issue.opened)`);
      also = t;
    }
    if (meta.cooldown) {
      cooldownMs = parseSpan(meta.cooldown);
      if (cooldownMs === null) throw new Error(`cooldown: ${meta.cooldown}: a cooldown is written 20m, 2h or 1d`);
    }
    if (meta.only) {
      only = parseOnly(meta.only);
      if (!only) throw new Error(`only: ${meta.only}: written only: { label: "Bug report" } or only: { state: "Backlog" }`);
    }
    if (meta.tier && !isTier(meta.tier.toLowerCase())) throw new Error(`tier: ${meta.tier}: a tier is one of ${TIERS.join(", ")}`);
  } catch (e) {
    error = `${file}: ${(e as Error).message}`;
  }
  return {
    name,
    title: meta.title || name,
    description: meta.description || "",
    model: meta.model || null,
    agent: meta.agent || null,
    account: meta.account || null,
    tier: meta.tier && isTier(meta.tier.toLowerCase()) ? (meta.tier.toLowerCase() as Tier) : null,
    trigger,
    also,
    error,
    cooldownMs,
    once: meta.once === undefined ? true : !/^(false|no|off|0)$/i.test(meta.once),
    only,
    defaultOff: /^(off|false|no|0)$/i.test(meta.default ?? ""),
    paths: paths.length ? paths : null,
    ...splitCodex(m ? m[2]! : text),
    version: createHash("sha256").update(text).digest("hex").slice(0, 8),
    source,
  };
}

/** `{ label: "Bug report" }`, `{ state: "Backlog" }`, or both; null when it says neither. */
function parseOnly(text: string): Role["only"] {
  const out: NonNullable<Role["only"]> = {};
  for (const m of text.matchAll(/(label|state)\s*:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s][^,}]*))/g)) {
    const value = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (value) out[m[1] as "label" | "state"] = value;
  }
  return out.label || out.state ? out : null;
}

/** Each role file as last read, by where it is: the roles are asked for many times a second, the files change once in a while. */
const readRoles = new Map<string, { stamp: string; role: Role }>();

/**
 * One role file, read and parsed again only when the file changed (its time, size or inode); each call gets
 * a copy of its own, since `loadRoles` writes the model and a refusal onto what it returns.
 */
function readRole(dir: string, file: string, source: Role["source"]): Role {
  const path = join(dir, file);
  const key = `${source}:${path}`;
  const st = statSync(path, { bigint: true });
  const stamp = `${st.mtimeNs}:${st.size}:${st.ino}`;
  let kept = readRoles.get(key);
  if (kept?.stamp !== stamp) {
    kept = { stamp, role: parseRole(file, readFileSync(path, "utf8"), source) };
    readRoles.set(key, kept);
  }
  return { ...kept.role };
}

/** `models`: what the project's and the machine's configs set per role (`withModels`); a repository role file's own `model:` wins over both. */
export function loadRoles(builtInDir: string, repoDir: string, models?: ModelSets): Role[] {
  const roles = new Map<string, Role>();
  for (const [dir, source] of [
    [builtInDir, "built-in"],
    [repoDir, "repository"],
  ] as const) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
      const role = readRole(dir, f, source);
      roles.set(role.name, role);
    }
  }
  // A step of the pipeline is one role's: a second one claiming it is refused.
  const all = [...roles.values()];
  if (models) withModels(all, models);
  for (const place of SINGLE_PLACES) {
    const [first, ...more] = all.filter((r) => !r.error && placeOf(r) === place);
    for (const r of more) r.error = `on: ${place} is ${first!.name}'s place: one role at most runs there. replace ${first!.name}.md, or pick another place`;
  }
  // Cards are read by one role: a second one claiming them is refused.
  const [first, ...more] = all.filter((r) => !r.error && r.trigger?.kind === "card");
  for (const r of more) r.error = `on: card is ${first!.name}'s: one role at most reads the cards. replace ${first!.name}.md, or pick a place`;
  // Escalations are read by one role too.
  const [cto, ...others] = all.filter((r) => !r.error && r.trigger?.kind === "escalation");
  for (const r of others) r.error = `on: escalation is ${cto!.name}'s: one role at most reads what would reach the owner. replace ${cto!.name}.md, or pick a place`;
  // Follow-ups are run by one role too.
  const [verifier, ...rest] = all.filter((r) => !r.error && r.trigger?.kind === "follow-up");
  for (const r of rest) r.error = `on: follow-up is ${verifier!.name}'s: one role at most runs the checks a merge left. replace ${verifier!.name}.md, or pick a place`;
  return all;
}

/** The place a role runs in, when it runs in one. */
export function placeOf(role: Role): Place | null {
  return role.trigger?.kind === "place" ? role.trigger.place : null;
}

/** The role that reads every card before the inbox does (`on: card`), when one is on. */
export function roleOnCards(roles: Role[], off: string[] = []): Role | null {
  return roles.find((r) => r.trigger?.kind === "card" && isOn(r, off)) ?? null;
}

/** The role that reads a card that would reach the owner (`on: escalation`, the CTO), when one is on in the project; the machine's switch is the daemon's. */
export function roleOnEscalations(roles: Role[], off: string[] = []): Role | null {
  return roles.find((r) => r.trigger?.kind === "escalation" && isOn(r, off)) ?? null;
}

/** The role that runs the checks a merge left for the owner before the card reaches them (`on: follow-up`, the verifier), when one is on. */
export function roleOnFollowUps(roles: Role[], off: string[] = []): Role | null {
  return roles.find((r) => r.trigger?.kind === "follow-up" && isOn(r, off)) ?? null;
}

/** Whether the role runs: it is not refused, says when, and the project did not turn it off (`rolesOff` in config.ts counts a `default: off` role the project did not turn on as off). */
export function isOn(role: Role, off: string[]): boolean {
  return !role.error && role.trigger !== null && !off.includes(role.name);
}

/** The roles that run at a place, in the order they are listed. */
export function rolesAt(roles: Role[], place: Place, off: string[] = []): Role[] {
  return roles.filter((r) => placeOf(r) === place && isOn(r, off));
}

/** Whether a role reads this pull request: one without `paths:` reads every one; with them, only when a file of the diff matches a pattern (`matchPath`); unknown files (null) are read. */
export function readsFiles(role: Pick<Role, "paths">, files: string[] | null, match: (pattern: string, path: string) => boolean): boolean {
  if (!role.paths || files === null) return true;
  return files.some((f) => role.paths!.some((p) => match(p, f)));
}

/** Whether a role's sessions only read and report; a role no longer known reads, unless it was the builder or the ci-fixer. */
export function readsOnly(role: Role | undefined, name: string): boolean {
  const place = role ? placeOf(role) : BUILT_IN_PLACES[name];
  return !place || !WRITING_PLACES.includes(place);
}

/** Where a placeholder may be filled: a place in the pipeline, `every` for a role on a clock (a period or a time of day), `event` for one on an event, or `card` for the one on cards. */
export type FilledAt = Place | "every" | "event" | "card";

const ALL: readonly FilledAt[] = [...PLACES, "every", "event", "card"];
const ON_AN_ISSUE: readonly FilledAt[] = [...PLACES, "card"];
const ON_A_PR: readonly FilledAt[] = ["after-build", "red", "after-merge", "card"];
const ON_A_CARD: readonly FilledAt[] = ["card"];
const ON_BUILD: readonly FilledAt[] = ["build"];
const ON_THE_PROJECT: readonly FilledAt[] = ["every", "event"];

/**
 * The placeholders a role's prompt may use, what each holds and where it is filled: the one list
 * the run manager fills, the README's table and the Team page's check are read against.
 */
export const PLACEHOLDERS = [
  { name: "issue", holds: "the issue as shown: `#42`, `ENG-123`", filled: ON_AN_ISSUE },
  { name: "number", holds: "the issue's id in the tracker: `42`, `ENG-123`", filled: ON_AN_ISSUE },
  { name: "title", holds: "the issue's title; on a schedule, the role's title", filled: ALL },
  { name: "body", holds: "the issue's description, `(no description)` when empty; on a schedule, the role's description", filled: ALL },
  { name: "url", holds: "the issue's address in the tracker", filled: ON_AN_ISSUE },
  { name: "repo", holds: "the repository's slug: `acme/widgets`", filled: ALL },
  { name: "branch", holds: "the branch the session works on: the run's branch, or the base branch for a role that reads before a pull request exists, after merge or on a schedule", filled: ALL },
  { name: "base", holds: "the base branch pull requests go to: `main`", filled: ALL },
  { name: "pr", holds: "the pull request's number; empty for `build`, where the builder opens it (set only when a review sends it back), and on a card of a run without one", filled: ON_A_PR },
  { name: "ask", holds: "how the role's agent asks the owner a question, one clause", filled: ALL },
  { name: "lane", holds: "for a builder on an issue whose plan names a serial lane (`lane: db`): one sentence naming the lane and the pull request holding it, so it knows what it merges after; empty otherwise", filled: ON_BUILD },
  { name: "lanes", holds: "the project's serial lanes (`dispatch.lanes`), one per line as `name: paths`; `(none)` without any", filled: ALL },
  { name: "stack", holds: "whether the session can run the project's app. For a run: what its shell can reach on this machine, and what to do when the issue needs the running app. On a card: the same in one sentence, for triage", filled: ALL },
  { name: "reading", holds: "how the role reads its issue in the tracker: on GitHub with `gh issue view --comments`; on Linear from the description in the prompt and, for a planner, the issue's comments, which shogun-flow reads for it", filled: ON_AN_ISSUE },
  { name: "writing", holds: "how a planner writes the issue's new description: on GitHub with `gh issue edit --body-file`; on Linear in its last message, between a `PLAN DESCRIPTION` line and an `END PLAN DESCRIPTION` line, which shogun-flow writes into the issue", filled: ON_AN_ISSUE },
  { name: "splitting", holds: "how a planner splits work too big for one pull request: on GitHub, sub-issues and blocked-by links filed with `gh`; on Linear, a `## Parts` section for the owner to file", filled: ON_AN_ISSUE },
  { name: "card", holds: "the card as the agent wrote it: its kind, whether its run waits on it, its text, its choices and its detail", filled: ON_A_CARD },
  { name: "feed", holds: "the run's feed: what its session did and said, oldest first", filled: ON_A_CARD },
  { name: "message", holds: "the run's last message, or `(none)`", filled: ON_A_CARD },
  { name: "checks", holds: "the run's pull request as shogun-flow read it before the session: its state, checks and conflicts, its head and when it was made, the failing checks by name, the commits since the last review (`2 commits since the reviewer's verdict`, each with its time and subject), for the CTO its last comments, and where the session stands (the run's worktree, a read-only checkout at the pull request's head or the base branch's tip, or an empty folder); `(no pull request)` and the checkout alone without one", filled: ON_A_CARD },
  { name: "refs", holds: "where each issue or pull request the card names stands, as the tracker and the code host say (`ENG-12: Done (closed 2026-12-09), ENG-13: parent of this issue, open`): the session cannot reach every tracker itself", filled: ON_A_CARD },
  { name: "answers", holds: "the owner's last answers to cards of the same kind on the project, newest first, each named by its card; `(none yet)` without any", filled: ON_A_CARD },
  { name: "rules", holds: "what triage learnt on cards of the kind: the patterns the owner wants asked every time, and the answers counted towards a rule so far; `(none yet)` without any", filled: ON_A_CARD },
  { name: "escalation", holds: "for the role on escalations (the CTO): why the card came to it, what triage made of it or that triage could not read it; empty for triage", filled: ON_A_CARD },
  { name: "decisions", holds: "for the role on escalations (the CTO): its own last decisions on cards of the same kind on the project, each with whether it stood or the owner overruled it; `(none yet)` without any, and empty for triage", filled: ON_A_CARD },
  { name: "event", holds: "the event the role runs on: its type and summary (`deploy.failed: the deploy of #41 failed`); empty on a schedule", filled: ON_THE_PROJECT },
  { name: "issues", holds: "the open issues the role's `only:` matches, one a line with id, title and address; `(none)` without any, and empty for a role without `only:`", filled: ON_THE_PROJECT },
  { name: "suggestions", holds: "the suggestions open on the project (the product manager's `PROPOSE` lines the owner has not accepted or rejected yet), one a line as `- queue #10 to build: why`; `(none open)` without any", filled: ON_THE_PROJECT },
  { name: "decided", holds: "what was decided on the product manager's suggestions in the last 30 days, newest first, one a line with its day and who decided (`- 2026-12-13: move #13 to later (accepted on its own after two hours without an answer)`; accepted by the owner, accepted on its own, declined by the owner); `(nothing decided lately)` without any", filled: ON_THE_PROJECT },
  { name: "goal", holds: "the project's goal as the owner wrote it on Planning (`<project>:goal`), one paragraph; `(no goal yet)` without one", filled: ON_THE_PROJECT },
] as const satisfies ReadonlyArray<{ name: string; holds: string; filled: readonly FilledAt[] }>;

export type PlaceholderName = (typeof PLACEHOLDERS)[number]["name"];

/** The placeholders only a card fills: what triage, the CTO and the verifier read. */
export const CARD_PLACEHOLDERS = ["card", "feed", "message", "checks", "refs", "answers", "rules", "escalation", "decisions"] as const satisfies readonly PlaceholderName[];

/** The placeholders a prompt uses, each once, in the order they first appear. */
export function placeholdersIn(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!))];
}

/** What is wrong with a role's placeholders: one that does not exist, or one its trigger leaves empty. */
export function placeholderWarnings(prompt: string, trigger: Trigger | null, also: Role["also"] = null): string[] {
  const at: FilledAt | null = !trigger ? null : trigger.kind === "every" || trigger.kind === "at" ? "every" : trigger.kind === "event" ? "event" : trigger.kind === "card" || trigger.kind === "escalation" || trigger.kind === "follow-up" ? "card" : trigger.place;
  const where = at === "every" ? "on a schedule" : at === "event" ? "on an event" : at === "card" ? "on a card" : `at ${at}`;
  // A role on a schedule that also runs on an event (`also:`) fills the event's placeholders on that run and leaves them empty on the clock's: neither is a warning.
  const filledAt = (p: (typeof PLACEHOLDERS)[number]) => (p.filled as readonly FilledAt[]).includes(at!) || (!!also && (p.filled as readonly FilledAt[]).includes("event"));
  return placeholdersIn(prompt).flatMap((name) => {
    const known = PLACEHOLDERS.find((p) => p.name === name);
    if (!known) return [`{{${name}}} is not a placeholder: it stays as written`];
    if (at && !filledAt(known)) return [`{{${name}}} is empty ${where}`];
    return [];
  });
}

/** Fills `{{name}}` placeholders; an unknown one is left as written. */
export function fillPrompt(prompt: string, vars: Record<string, string | number>): string {
  return prompt.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole));
}
