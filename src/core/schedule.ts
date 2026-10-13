// When a role on a clock, on an event or on a period is due: pure, under a clock the caller passes.
// The run manager reads these before it starts a run of its own (`scheduled`, `onEvent`).
import type { Issue } from "./types.ts";
import type { Role, Trigger } from "./roles.ts";

/** A time of day a role runs at, and the day of the week when it names one (0 = Sunday, as `Date` counts). */
export interface Slot {
  hour: number;
  minute: number;
  day?: number;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_WORDS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

/** `07:00`, `08:30, 18:30`, `07:30 mon`: the slots, or null when the text is not a time of day. */
export function parseSlots(text: string): Slot[] | null {
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const slots: Slot[] = [];
  for (const part of parts) {
    const m = part.match(/^(\d{1,2}):(\d{2})(?:\s+([a-z]{3})[a-z]*)?$/);
    if (!m) return null;
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    if (hour > 23 || minute > 59) return null;
    const slot: Slot = { hour, minute };
    if (m[3]) {
      const day = DAYS.indexOf(m[3]);
      if (day < 0) return null;
      slot.day = day;
    }
    slots.push(slot);
  }
  return slots;
}

const two = (n: number) => String(n).padStart(2, "0");

/** `at 07:00`, `at 08:30, 18:30`, `at 07:30 mon`: how the slots are written. */
export function slotsText(slots: Slot[]): string {
  return `at ${slots.map((s) => `${two(s.hour)}:${two(s.minute)}${s.day !== undefined ? ` ${DAYS[s.day]}` : ""}`).join(", ")}`;
}

/** The slots in words: `at 07:00`, `at 08:30 and 18:30`, `Mondays at 07:30`. */
export function slotsWords(slots: Slot[]): string {
  const time = (s: Slot) => `${two(s.hour)}:${two(s.minute)}`;
  const days = new Set(slots.map((s) => s.day));
  if (days.size === 1 && !days.has(undefined)) {
    const day = DAY_WORDS[[...days][0]!];
    return `${day} at ${join(slots.map(time))}`;
  }
  return `at ${join(slots.map((s) => (s.day !== undefined ? `${time(s)} on ${DAY_WORDS[s.day]}` : time(s))))}`;
}

function join(parts: string[]): string {
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The key of a slot on a day: what is kept as the last start, so a slot starts once. */
export function slotKey(now: Date, slot: Slot): string {
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(slot.hour)}:${two(slot.minute)}`;
}

/**
 * The slot that is due now: the latest slot of today whose time has passed (on its day, when it
 * names one), unless it was started already (`last` is its key). A slot missed by a day is not made
 * up: yesterday's never comes due.
 */
export function dueSlot(slots: Slot[], now: Date, last: string | null): string | null {
  const today = slots.filter((s) => s.day === undefined || s.day === now.getDay()).filter((s) => s.hour * 60 + s.minute <= now.getHours() * 60 + now.getMinutes());
  if (!today.length) return null;
  const latest = today.reduce((a, b) => (a.hour * 60 + a.minute >= b.hour * 60 + b.minute ? a : b));
  const key = slotKey(now, latest);
  return key === last ? null : key;
}

/** `20m`, `2h`, `1d`: milliseconds, or null when it is not a span. */
export function parseSpan(text: string): number | null {
  const m = text.trim().toLowerCase().match(/^(\d+)\s*(m|min|minutes?|h|hours?|d|days?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]!.startsWith("m") ? 60_000 : m[2]!.startsWith("h") ? 3_600_000 : 86_400_000;
  return n * unit;
}

/** Common event types in words; any other reads `on <type>`. */
const EVENT_WORDS: Record<string, string> = {
  "deploy.failed": "when a deploy fails",
  "deploy.live": "when a deploy goes live",
  "deploy.started": "when a deploy starts",
  "pr.red": "when a pull request turns red",
  "pr.green": "when a pull request turns green",
  "pr.merged": "when a pull request merges",
  "base.red": "when the base branch turns red",
  "base.green": "when the base branch is green again",
  "issue.ready": "when an issue becomes ready",
  "issues.mark": "when an issue is queued",
  "run.start": "when a run starts",
  "card": "when a card opens",
  "limit.hit": "when the usage limit is hit",
  "machine.slept": "when the machine wakes",
};

export function eventWords(type: string): string {
  return EVENT_WORDS[type] ?? `on ${type}`;
}

/** The issues a role's `only:` picks: by a label (case-insensitive) or a state the tracker names. */
export function onlyIssues(issues: Issue[], only: NonNullable<Role["only"]>): Issue[] {
  return issues.filter((i) => (only.label ? i.labels.some((l) => l.toLowerCase() === only.label!.toLowerCase()) : true) && (only.state ? (i.state ?? "").toLowerCase() === only.state.toLowerCase() : true));
}

/** `{{issues}}`: the matching issues, one a line; `(none)` without any. */
export function issuesText(issues: Issue[]): string {
  return issues.length ? issues.map((i) => `- ${i.id} ${i.title}${i.url ? ` (${i.url})` : ""}`).join("\n") : "(none)";
}

/**
 * Why a role may not start now, or null when it may: it has a live run (`once`), its last run was
 * within the cooldown, or `only:` matches no issue. The period of an `every` trigger and the slot
 * of an `at` one are the caller's.
 */
export function heldBy(role: Pick<Role, "once" | "cooldownMs" | "only">, state: { live: boolean; lastStartedAt: number | null; matching: Issue[] | null }, now: number): string | null {
  if (role.once && state.live) return "a run of it is live";
  if (role.cooldownMs && state.lastStartedAt != null && now - state.lastStartedAt < role.cooldownMs) return `its cooldown of ${spanWords(role.cooldownMs)} has not passed`;
  if (role.only && state.matching && !state.matching.length) return `no issue matches its only: ${onlyWords(role.only)}`;
  return null;
}

export function onlyWords(only: NonNullable<Role["only"]>): string {
  return [only.label ? `label "${only.label}"` : null, only.state ? `state "${only.state}"` : null].filter(Boolean).join(", ");
}

/** `20 min`, `2 h`, `1 d`. */
export function spanWords(ms: number): string {
  if (ms % 86_400_000 === 0) return `${ms / 86_400_000} d`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Whether a trigger is one the monitor starts on its own clock: a period or a time of day. */
export function onClock(t: Trigger | null): t is Extract<Trigger, { kind: "every" | "at" }> {
  return t?.kind === "every" || t?.kind === "at";
}
