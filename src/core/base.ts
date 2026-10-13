// A red base branch: when a pull request's failing checks fail on the base too, the pull request
// is not the problem. Pure; the run manager asks the code host for both sides.

/** How the issue of a run that fixes the base branch begins: it works on the base, not on an issue in the tracker. */
export const BASE_FIX = "base-";

/** The short form of a commit, as the run on it is named. */
export const short = (sha: string): string => sha.slice(0, 7);

/**
 * Whether the pull request's red is the base's: every check that fails on it fails on the base
 * at its head too. Unknown names on either side, or no failing check, decide nothing.
 */
export function failsOnBase(prFailed: string[] | undefined, baseFailed: string[]): boolean {
  if (!prFailed?.length || !baseFailed.length) return false;
  return prFailed.every((name) => baseFailed.includes(name));
}

/** The issue a run fixing the base works on, named after the red commit. */
export function baseIssue(base: string, head: string, failed: string[], url: string): { id: string; title: string; body: string; url: string; labels: string[] } {
  const names = failed.join(", ");
  return {
    id: `${BASE_FIX}${short(head)}`,
    title: `${base} is red at ${short(head)}: ${names}`,
    body: `The checks ${names} fail on ${base} at ${head}. Every pull request waits for ${base} to be green again.`,
    url,
    labels: [],
  };
}
