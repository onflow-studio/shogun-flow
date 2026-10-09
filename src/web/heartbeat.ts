// The status line's heartbeat: the daemon is alive, when it last looked at the tracker, when it looks next.

export interface Heartbeat {
  /** When the daemon started. */
  startedAt: number;
  /** When it last looked at the project's tracker; null before its first look. */
  lookedAt: number | null;
  /** When it looks next; null before its first look. */
  nextAt: number | null;
}

/** A span in its largest unit: 12 s, 5 min, 2 h, 3 d. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

/** `looked 12 s ago · next in 48 s · up 2 h`; across projects, the uptime alone. */
export function heartbeatText(beat: Partial<Heartbeat> & { startedAt: number }, now: number): string {
  const parts: string[] = [];
  if (beat.lookedAt != null) parts.push(`looked ${span(now - beat.lookedAt)} ago`);
  else if (beat.lookedAt === null) parts.push("not looked yet");
  if (beat.nextAt != null) parts.push(beat.nextAt > now ? `next in ${span(beat.nextAt - now)}` : "looking now");
  parts.push(`up ${span(now - beat.startedAt)}`);
  return parts.join(" · ");
}
