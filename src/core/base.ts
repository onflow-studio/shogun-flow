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

/**
 * The checks that fail on the base, each by its latest finished run: the ones failing at its head,
 * and the ones that failed when last read and have not finished at the new head yet (`done`), so a
 * base whose head just moved is not read as green while its checks run. A head that is green
 * carries nothing over, nor a code host that does not name what finished.
 */
export function latestFailed(before: string[], now: { checks: string; failed: string[]; done?: string[] }): string[] {
  const done = now.done;
  if (!done || now.checks === "green") return now.failed;
  return [...now.failed, ...before.filter((name) => !done.includes(name) && !now.failed.includes(name))];
}

/**
 * The checks a ci-fixer says fail on the base too: the names on the `BASE RED:` lines of its
 * message, each once. Null without such a line, or with one that names nothing.
 */
export function baseVerdict(message: string): string[] | null {
  const names: string[] = [];
  for (const m of message.matchAll(/^\W*BASE RED:[ \t]*(.+)$/gm)) {
    for (const part of m[1]!.split(",")) {
      const name = part.replace(/^[\s`'"*]+|[\s`'"*.;:]+$/g, "").slice(0, 80);
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names.length ? names : null;
}

/** A pull request held on a ci-fixer's word: its head and the base's when it was said, and the checks named. */
export interface SaidHold {
  head: string;
  base: string;
  checks: string[];
}

/**
 * Whether a hold on a ci-fixer's word is over: the pull request's head moved (what was said is of
 * another commit), or the base moved since and is green at its new head. A base that could not be
 * read ends nothing.
 */
export function saidClears(said: SaidHold, prHead: string, base: { head: string; checks: string } | null): boolean {
  if (said.head !== prHead) return true;
  return base !== null && base.head !== said.base && base.checks === "green";
}

/** The one choice on the base's card: the held pull requests' checks asked for again now. */
export const RERUN_HELD = "run their checks again";

/**
 * The one card a project gets for a red base nobody is fixing: the checks and the pull requests
 * that wait for them, lowest first. The first line is its title, the second what it says.
 */
export function baseCardText(base: string, checks: string[], held: Array<{ pr: number; title: string }>, url: string | null): { question: string; detail: string } {
  const prs = [...held].sort((a, b) => a.pr - b.pr);
  const on = checks.length ? ` on ${checks.join(", ")}` : "";
  const many = prs.length > 1;
  const list = prs.map((h) => `#${h.pr}`).join(", ");
  return {
    question: `${base} is red${on}\npull request${many ? "s" : ""} ${list} wait${many ? "" : "s"} for ${base} to be green${on}. ${many ? "They are" : "It is"} updated and checked again on ${many ? "their" : "its"} own once it is; nobody is fixing ${base} from here.`.slice(0, 600),
    detail: [...(url ? [url, ""] : []), ...prs.map((h) => `pull request #${h.pr}: ${h.title}`)].join("\n"),
  };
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
