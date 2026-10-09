// Windows of time on the board (today: the last 24 hours, last 7 days, last 30 days), kept honest for a young
// project: a window longer than the project's whole life would only repeat a shorter one. Pure.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How long a project has been running, in plain words: `5 hours`, `3 days`. */
export function ageText(since: number, now: number): string {
  const ms = Math.max(0, now - since);
  if (ms < DAY) {
    const h = Math.max(1, Math.floor(ms / HOUR));
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  const d = Math.floor(ms / DAY);
  return `${d} ${d === 1 ? "day" : "days"}`;
}

/** True when a window of `days` reaches back past the project's start: it holds the project's whole life. */
export const coversAll = (days: number, since: number | null, now: number): boolean => since != null && days * DAY >= now - since;

/** What a window is called: `today` (the last 24 hours, as Home and the overview say it), `last 7 days`, or, when it holds the whole life, `since the project started, 3 days`. */
export const windowLabel = (days: number, since: number | null, now: number): string =>
  coversAll(days, since, now) ? `since the project started, ${ageText(since!, now)}` : days === 1 ? "today" : `last ${days} days`;

/**
 * The windows worth showing, shortest first: each of `days` until one holds the project's whole life, which
 * says so; the longer ones after it would show the same numbers, so they are left out. `since` null: all of them.
 */
export function windows(days: number[], since: number | null, now: number): Array<{ days: number; label: string }> {
  const out: Array<{ days: number; label: string }> = [];
  for (const d of [...days].sort((a, b) => a - b)) {
    out.push({ days: d, label: windowLabel(d, since, now) });
    if (coversAll(d, since, now)) break;
  }
  return out;
}
