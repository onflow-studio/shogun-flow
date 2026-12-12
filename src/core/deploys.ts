// Deploys (pure): what a merged pull request's deploy did, from the runs of the deploy workflow
// on the base branch. A deploy run carries every merge made before it started: the merge is
// live once such a run finished green, or red with its deploy job passed and only a later job failed
// (`DeployRun.afterDeploy`), deploying while one runs, and its deploy failed when the latest run after
// it ended red otherwise and none since went live. What the daemon already told is kept
// per run id, so each change is one event.
import type { DeployJob, DeployRun } from "./types.ts";

/** How far back the deploys are read: a merge older than this with no deploy is not waited for. */
export const DEPLOY_WINDOW_MS = 7 * 86_400_000;

/** A merge the deploys are read for: the pull request and when it merged. */
export interface Merge {
  pr: number;
  mergedAt: number;
}

export type ShipState = "live" | "deploying" | "failed" | "waiting";

/**
 * Where one merge stands: live at `liveAt` on `run`, deploying on `run`, failed on `run`, or waiting for a deploy to start.
 * `after`: on a live merge whose run went red after its deploy job passed, the jobs that failed; null otherwise.
 */
export interface Shipped {
  pr: number;
  mergedAt: number;
  state: ShipState;
  liveAt: number | null;
  run: DeployRun | null;
  after?: string[] | null;
}

const green = (r: DeployRun) => r.status === "completed" && r.conclusion === "success";
const red = (r: DeployRun) => r.status === "completed" && r.conclusion !== null && r.conclusion !== "success" && r.conclusion !== "cancelled" && r.conclusion !== "skipped";
const running = (r: DeployRun) => r.status !== "completed";
/** A run that took the release live: green, or red with its deploy job passed and only a later job failed. */
const deployed = (r: DeployRun) => green(r) || (red(r) && !!r.afterDeploy?.length);

/** Each merge's state from the deploy runs, oldest run first. */
export function shippedView(merges: Merge[], runs: DeployRun[]): Shipped[] {
  const sorted = [...runs].sort((a, b) => a.startedAt - b.startedAt);
  return merges.map((m) => {
    const after = sorted.filter((r) => r.startedAt >= m.mergedAt);
    const live = after.find(deployed);
    if (live) return { pr: m.pr, mergedAt: m.mergedAt, state: "live", liveAt: live.finishedAt ?? live.startedAt, run: live, after: green(live) ? null : live.afterDeploy! };
    const last = after.at(-1);
    if (!last) return { pr: m.pr, mergedAt: m.mergedAt, state: "waiting", liveAt: null, run: null, after: null };
    if (running(last)) return { pr: m.pr, mergedAt: m.mergedAt, state: "deploying", liveAt: null, run: last, after: null };
    if (red(last)) return { pr: m.pr, mergedAt: m.mergedAt, state: "failed", liveAt: null, run: last, after: null };
    // Cancelled or skipped after the merge: nothing carried it yet.
    return { pr: m.pr, mergedAt: m.mergedAt, state: "waiting", liveAt: null, run: null, after: null };
  });
}

/** What a deploy run is now, as the daemon tells it once: started, live or failed. */
export type DeployWord = "started" | "live" | "failed";

export interface DeployChange {
  run: DeployRun;
  word: DeployWord;
  /** The merges the run carries: those made before it started and not live before it. */
  carries: number[];
}

/** The word a run stands at; null while queued. A red run whose deploy job passed is live. */
export function deployWord(r: DeployRun): DeployWord | null {
  if (deployed(r)) return "live";
  if (red(r)) return "failed";
  if (r.status === "in_progress") return "started";
  return null;
}

/**
 * The changes to tell, against what was told (`known`: run id to the last word told), and the
 * words to keep. A run told `live` or `failed` is done with; one told `started` is told again when
 * it ends. Each change names the merges the run carries, so the events say which pull requests.
 */
export function deployChanges(runs: DeployRun[], merges: Merge[], known: Record<string, DeployWord>): { changes: DeployChange[]; known: Record<string, DeployWord> } {
  const next: Record<string, DeployWord> = {};
  const changes: DeployChange[] = [];
  const sorted = [...runs].sort((a, b) => a.startedAt - b.startedAt);
  for (const r of sorted) {
    const word = deployWord(r);
    if (!word) continue;
    next[String(r.id)] = word;
    if (known[String(r.id)] === word) continue;
    // A run told live is not told again; a started one is told once more when it ends.
    if (known[String(r.id)] && word === "started") continue;
    const earlierGreen = sorted.filter((o) => deployed(o) && o.id !== r.id && o.startedAt < r.startedAt);
    const carries = merges.filter((m) => m.mergedAt <= r.startedAt && !earlierGreen.some((o) => o.startedAt >= m.mergedAt)).map((m) => m.pr);
    changes.push({ run: r, word, carries });
  }
  return { changes, known: next };
}

/** Whether a job's name says it deploys: `deploy`, `release` or `publish` in it. */
export const isDeployJob = (name: string) => /deploy|release|publish/i.test(name);

/**
 * The jobs that failed in a red deploy run whose deploy job itself passed, so the release is live and
 * only another job (a smoke check after it) failed; null when a deploy job did not pass, no job is
 * named as one, or nothing failed. A job counts as the deploy by its name (`isDeployJob`).
 */
export function failedAfterDeploy(jobs: DeployJob[]): string[] | null {
  const deploy = jobs.filter((j) => isDeployJob(j.name));
  if (!deploy.length || deploy.some((j) => j.conclusion !== "success")) return null;
  const failed = jobs.filter((j) => j.conclusion !== null && !["success", "skipped", "neutral"].includes(j.conclusion));
  return failed.length ? failed.map((j) => j.name) : null;
}

/** The median of merge to live over the shipped merges that went live; null without any. */
export function liveMedian(shipped: Shipped[]): number | null {
  const spans = shipped.filter((s) => s.state === "live" && s.liveAt != null).map((s) => s.liveAt! - s.mergedAt).sort((a, b) => a - b);
  if (!spans.length) return null;
  const mid = Math.floor(spans.length / 2);
  return spans.length % 2 ? spans[mid]! : Math.round((spans[mid - 1]! + spans[mid]!) / 2);
}

/** The deploy's state in a few words for a row: `live 12 min after merge`, `deploying`, `deploy failed`, `waiting for a deploy`. */
export function shipWords(s: Pick<Shipped, "state" | "liveAt" | "mergedAt">): string {
  if (s.state === "live" && s.liveAt != null) return `live ${spanWords(s.liveAt - s.mergedAt)} after merge`;
  if (s.state === "live") return "live";
  if (s.state === "deploying") return "deploying";
  if (s.state === "failed") return "deploy failed";
  return "waiting for a deploy";
}

/** A span in the words a row has room for: `40 s`, `12 min`, `2 h 5 min`. */
export function spanWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** The check an outright failed deploy failed on: the deploy itself. */
export const DEPLOY_ITSELF = "the deploy";

/** One failed deploy on a card: its run, where to read it, and the pull requests it carried. */
export interface EpisodeDeploy {
  run: number;
  url: string;
  prs: number[];
}

/**
 * A failure that goes on: the check that fails (`failedCheck`), whether the release went live before it
 * failed (`smoke`: a job after the deploy job, so production runs code its check refuses), and every deploy
 * that failed on it since the card opened, oldest first. One card, and one question, for all of them.
 */
export interface Episode {
  check: string;
  smoke: boolean;
  deploys: EpisodeDeploy[];
}

/** The name a failing check is known by across deploys: the jobs that failed after the deploy job, else the deploy itself. */
export const failedCheck = (afterDeploy?: string[] | null): string => (afterDeploy?.length ? [...afterDeploy].sort().join(", ") : DEPLOY_ITSELF);

/** An episode with one more deploy; a deploy already on it (run again) is written over, in its place. */
export function withDeploy(e: Episode, d: EpisodeDeploy): Episode {
  const at = e.deploys.findIndex((x) => x.run === d.run);
  return { ...e, deploys: at < 0 ? [...e.deploys, d] : e.deploys.map((x, i) => (i === at ? d : x)) };
}

/** An episode kept as a setting, read back; null when it is not one. */
export function readEpisode(text: string | null): Episode | null {
  if (!text) return null;
  try {
    const e = JSON.parse(text) as Partial<Episode>;
    if (typeof e.check !== "string" || !Array.isArray(e.deploys)) return null;
    return { check: e.check, smoke: e.smoke === true, deploys: e.deploys.filter((d) => typeof d?.run === "number").map((d) => ({ run: d.run, url: String(d.url ?? ""), prs: Array.isArray(d.prs) ? d.prs.filter((n) => typeof n === "number") : [] })) };
  } catch {
    return null;
  }
}

/** What auto-merge says while it waits on a release whose check failed (`merge.holdOnFailedDeploy`). */
export const holdWords = (check: string): string => `the last deploy went live and ${check} failed after it: auto-merge waits until a deploy passes or the owner answers its card`;

/**
 * A deploy card's detail: the first merge's address (`head`), then each failed deploy with what it carried,
 * and, while auto-merge waits on it (`holds`), a line saying so.
 */
export function episodeDetail(head: string, e: Episode, holds: boolean): string {
  const lines = e.deploys.map((d) => `- deploy ${d.run}${d.prs.length ? `, carrying ${d.prs.map((pr) => `#${pr}`).join(", ")}` : ""}: ${d.url}`);
  const many = e.deploys.length > 1;
  const title = e.smoke ? `${e.check} failed after ${many ? `each of these ${e.deploys.length} deploys` : "this deploy"} went live:` : many ? `The ${e.deploys.length} deploys that failed:` : "The deploy that failed:";
  const hold = holds ? ["", "Auto-merge waits while this card is open: it goes on once a deploy passes or you answer."] : [];
  return [head, "", title, ...lines, ...hold].join("\n").trim();
}

/** The latest deploy run that finished with a verdict (not cancelled or skipped); null without one. */
export function lastFinished(runs: DeployRun[]): DeployRun | null {
  return (
    [...runs]
      .filter((r) => green(r) || red(r))
      .sort((a, b) => a.startedAt - b.startedAt)
      .at(-1) ?? null
  );
}

/** The latest finished deploy when it passed, so every earlier failure is over; null otherwise. */
export function passedLast(runs: DeployRun[]): DeployRun | null {
  const last = lastFinished(runs);
  return last && green(last) ? last : null;
}

/** An episode read off a card opened before episodes were kept: its check from the question, its one deploy from the run kept for it. */
export function legacyEpisode(question: string, detail: string | null, run: number): Episode {
  const smoke = /is live; (.+) failed after it:/.exec(question);
  const pr = /the (?:release|deploy) of #(\d+)/.exec(question);
  const url =
    (detail ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//.test(l))
      .at(-1) ?? "";
  return { check: smoke ? failedCheck(smoke[1]!.split(", ")) : DEPLOY_ITSELF, smoke: !!smoke, deploys: [{ run, url, prs: pr ? [Number(pr[1])] : [] }] };
}
