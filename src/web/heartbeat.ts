// The status line's heartbeat: the daemon is alive, when it last looked at the tracker, when it looks next.

import { span, WAKE_GRACE_MS } from "../core/clock.ts";

export { span };

export interface Heartbeat {
  /** When the daemon started. */
  startedAt: number;
  /** When it last looked at the project's tracker; null before its first look. */
  lookedAt: number | null;
  /** When it looks next; null before its first look. */
  nextAt: number | null;
  /** The last wake from a sleep of the machine: when, and how long it slept; null when it has not slept. */
  woke?: { at: number; ms: number } | null;
  /** The agent's usage limit sessions are stopped on (`Claude's usage limit, resumes ~11:00`); null when none. */
  limit?: string | null;
}

/**
 * `looked 12 s ago · next in 48 s · up 2 h`, `slept 6 h · looking now · up 2 d` just after a wake, and
 * `stalled: Claude's usage limit, resumes ~11:00` in front while sessions are stopped on it; across projects, the uptime alone.
 */
export function heartbeatText(beat: Partial<Heartbeat> & { startedAt: number }, now: number): string {
  const parts: string[] = beat.limit ? [`stalled: ${beat.limit}`] : [];
  // Just after a wake the last look is old news: say the machine slept, not that the daemon is late.
  if (beat.woke && now - beat.woke.at < WAKE_GRACE_MS) return [...parts, `slept ${span(beat.woke.ms)}`, "looking now", `up ${span(now - beat.startedAt)}`].join(" · ");
  if (beat.lookedAt != null) parts.push(`looked ${span(now - beat.lookedAt)} ago`);
  else if (beat.lookedAt === null) parts.push("not looked yet");
  if (beat.nextAt != null) parts.push(beat.nextAt > now ? `next in ${span(beat.nextAt - now)}` : "looking now");
  parts.push(`up ${span(now - beat.startedAt)}`);
  return parts.join(" · ");
}
