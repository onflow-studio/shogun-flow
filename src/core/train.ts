// The merge train (pure): reviewed pull requests whose fast checks are green are merged together
// on a branch of the daemon's own, the full suite runs once on it, and a green train takes every
// one of them into the base in one merge. A red one is split in two until one pull request is left
// to blame. `src/core/trains.ts` drives it; nothing here reads a clock, a database or a code host.
import type { PrState } from "./types.ts";

/** `merge.train` in `shogun.config.json`. */
export interface TrainConfig {
  on: boolean;
  /** The most pull requests one train carries. */
  max: number;
  /** How long a train that is not full waits for more, while another pull request is close to ready. */
  waitMinutes: number;
  /** The checks the train owns, by name (`*` matches any run of characters): a pull request neither waits for them nor is red on them. */
  slow: string[];
  /** How often a red train's failed checks are run again before it is split. */
  reruns: number;
}

export const TRAIN_DEFAULTS: TrainConfig = { on: false, max: 5, waitMinutes: 3, slow: [], reruns: 1 };

/** How a train's branch begins: the daemon's own, made and deleted by it. */
export const TRAIN_BRANCH = "shogun/train-";
export const trainBranch = (n: number): string => `${TRAIN_BRANCH}${n}`;
/** The train a branch is of; null for any other branch. */
export function trainOf(branch: string): number | null {
  const m = /^shogun\/train-(\d+)$/.exec(branch);
  return m ? Number(m[1]) : null;
}

/** Whether a check's name matches a pattern: the whole name, any case, `*` for any run of characters. */
export function matchCheck(pattern: string, name: string): boolean {
  const re = pattern.trim().split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${re}$`, "i").test(name.trim());
}

/**
 * A pull request as the train's line reads it: its checks without the slow ones the train owns.
 * Red only on a fast check, pending only on a fast check (or on a run still waiting for a runner,
 * which has no name to tell by), else green. Nothing changes without slow patterns, or where the
 * code host does not name what fails and what still runs.
 */
export function fastView(pr: PrState, slow: string[]): PrState {
  if (!slow.length || pr.checks === "none" || !pr.failed || !pr.pending) return pr;
  const fast = (name: string) => !slow.some((p) => matchCheck(p, name));
  const failed = pr.failed.filter(fast);
  const pending = pr.pending.filter(fast);
  // Red with no name to it, or pending with none: what it is cannot be told to be slow.
  const unnamed = (pr.checks === "red" && !pr.failed.length) || (pr.checks === "pending" && !pr.pending.length && !pr.failed.length);
  const checks = unnamed ? pr.checks : failed.length ? "red" : pending.length ? "pending" : "green";
  return { ...pr, checks, failed, pending };
}

/** A reviewed pull request that may ride: what the merge line found nothing against on this pass. */
export interface Waiting {
  pr: number;
  /** The commit the review passed. */
  head: string;
  /** The deciding reviewer's run, which holds its place in line. */
  run: string;
  title: string;
}

/** A pull request on a train, at the commit the train took. */
export interface Rider {
  pr: number;
  head: string;
  run: string;
  title: string;
}

/** One train: a branch from the base's tip with each rider merged in order, and the pull request its checks run on. */
export interface Car {
  n: number;
  branch: string;
  /** The train's own pull request; null until it is opened. */
  pr: number | null;
  url: string | null;
  /** The tip of its branch. */
  head: string | null;
  riders: Rider[];
  /** When it was formed. */
  at: number;
  /** How often its failed checks were run again. */
  reruns: number;
  /** When they were last asked again: what reads red just after is the earlier run. */
  rerunAt: number | null;
}

/** Everything the daemon keeps of a project's train, as one setting: it survives a restart. */
export interface TrainState {
  /** The next train's number. */
  next: number;
  car: Car | null;
  /** The halves of a split train still to check, in order. */
  batches: number[][];
  /** A train whose pull request merged, until each rider's own pull request is closed with it. */
  landed: { n: number; pr: number; url: string | null; riders: Rider[]; at: number } | null;
  /** When each waiting pull request was first ready to ride. */
  since: Record<string, number>;
  /** The pull requests left out of a train, with why, until they ride or leave the line. */
  left: Record<string, { n: number; why: string }>;
  /** The checks a train was red on that fail on the base too: no train forms while they do. */
  base: { n: number; checks: string[] } | null;
  /** The one card for a train the rules could not resolve; nothing moves until it is answered. */
  stuck: { card: number; why: string } | null;
  /** The owner's answer to that card: one at a time, as without a train, until the line is empty. */
  off: boolean;
}

export const emptyTrain = (): TrainState => ({ next: 1, car: null, batches: [], landed: null, since: {}, left: {}, base: null, stuck: null, off: false });

/** The state as kept, whatever an older build or a cut write left in it. */
export function readTrain(text: string | null): TrainState {
  try {
    const s = JSON.parse(text ?? "null") as Partial<TrainState> | null;
    if (!s || typeof s !== "object") return emptyTrain();
    return { ...emptyTrain(), ...s, next: Number.isInteger(s.next) && s.next! > 0 ? s.next! : 1, batches: Array.isArray(s.batches) ? s.batches.filter((b) => Array.isArray(b) && b.length) : [] };
  } catch {
    return emptyTrain();
  }
}

/** Whether a batch leaves now, and with whom; else why it waits. */
export type Batch = { take: Waiting[]; batches: number[][]; why: string } | { take: null; batches: number[][]; why: string };

/**
 * Who rides the next train. A half of a split train goes first, as it was (without those that left
 * the line meanwhile). Else the waiting pull requests in the line's order, `max` at most: at once
 * when the train is full or nothing else is close to ready (`near`: pull requests a reviewer is
 * still reading), else once the oldest has waited `waitMs`.
 */
export function formBatch(i: { waiting: Waiting[]; batches: number[][]; since: Record<string, number>; max: number; waitMs: number; near: number; now: number }): Batch {
  const batches = [...i.batches];
  while (batches.length) {
    const half = batches.shift()!;
    const take = half.map((pr) => i.waiting.find((w) => w.pr === pr)).filter((w): w is Waiting => w != null);
    if (take.length) return { take, batches, why: "a half of a split train" };
  }
  const max = Math.max(1, i.max);
  if (!i.waiting.length) return { take: null, batches, why: "nothing waits" };
  if (i.waiting.length >= max) return { take: i.waiting.slice(0, max), batches, why: "it is full" };
  if (i.near <= 0) return { take: i.waiting, batches, why: "nothing else is close to ready" };
  const oldest = Math.min(...i.waiting.map((w) => i.since[String(w.pr)] ?? i.now));
  if (i.now - oldest >= i.waitMs) return { take: i.waiting, batches, why: `it waited ${Math.round(i.waitMs / 60_000)} min for more` };
  return { take: null, batches, why: `the train fills (${i.waiting.length} of ${max})` };
}

/** A train split in two, the order kept; the first half takes the odd one. */
export function splitBatch<T>(riders: T[]): [T[], T[]] {
  const at = Math.ceil(riders.length / 2);
  return [riders.slice(0, at), riders.slice(at)];
}

/** What a red train does next: its failed checks once more (a flaky one), then split in two, and a train of one names its pull request. */
export type RedStep = { do: "rerun" } | { do: "split"; halves: [number[], number[]] } | { do: "blame"; pr: number };

export function afterRed(car: Pick<Car, "riders" | "reruns">, reruns: number): RedStep {
  if (car.reruns < reruns) return { do: "rerun" };
  if (car.riders.length <= 1) return { do: "blame", pr: car.riders[0]!.pr };
  const [a, b] = splitBatch(car.riders.map((r) => r.pr));
  return { do: "split", halves: [a, b] };
}

/** A failed run asked again still reads red for this long at most before it is believed. */
export const RERUN_GRACE_MS = 3 * 60_000;
/** A train's pull request with no checks this long has none coming: its workflow does not run on the train's branch. */
export const TRAIN_NO_CHECKS_MS = 10 * 60_000;

/**
 * What the train's pull request says of the train: `green` and `red` are verdicts on the riders
 * together, `pending` waits, `late` got no checks at all, `conflict` no longer merges into a base
 * that moved, `closed` and `merged` were done to it from outside.
 */
export type CarResult = "green" | "red" | "pending" | "late" | "conflict" | "closed" | "merged";

export function carResult(car: Pick<Car, "at" | "rerunAt" | "head">, pr: PrState | null, now: number): CarResult {
  if (!pr || pr.state === "closed") return "closed";
  if (pr.state === "merged") return "merged";
  if (pr.mergeable === false) return "conflict";
  if (pr.checks === "none") return now - car.at >= TRAIN_NO_CHECKS_MS ? "late" : "pending";
  if (pr.checks === "red") return car.rerunAt != null && now - car.rerunAt < RERUN_GRACE_MS ? "pending" : "red";
  return pr.checks;
}

/** The riders no longer where the train took them: out of the line (held, changed, closed, sent back), or at another commit. */
export function leftOf(car: Pick<Car, "riders">, waiting: Waiting[]): Array<{ pr: number; why: string }> {
  const out: Array<{ pr: number; why: string }> = [];
  for (const r of car.riders) {
    const now = waiting.find((w) => w.pr === r.pr);
    if (!now) out.push({ pr: r.pr, why: "it left the merge line" });
    else if (now.head !== r.head) out.push({ pr: r.pr, why: "its branch moved" });
  }
  return out;
}

const refs = (prs: number[]): string => prs.map((pr) => `#${pr}`).join(", ");

/** `train 7 (#12, #14)`. */
export const trainName = (car: Pick<Car, "n" | "riders">): string => `train ${car.n} (${refs(car.riders.map((r) => r.pr))})`;

/** Why a reviewed pull request has not merged yet, as the Merge page, the line's events and the log say it. */
export function whyWaits(s: TrainState, pr: number, base: string): string {
  if (s.landed?.riders.some((r) => r.pr === pr)) return `train ${s.landed.n} merged as #${s.landed.pr}: it is closed with it`;
  if (s.car?.riders.some((r) => r.pr === pr)) {
    const others = s.car.riders.filter((r) => r.pr !== pr).map((r) => r.pr);
    const who = `on train ${s.car.n} ${others.length ? `with ${refs(others)}` : "alone"}`;
    if (s.stuck) return `${who}: stopped, the owner decides`;
    if (s.car.pr == null) return `${who}: its branch is being built`;
    return `${who}: ${s.car.reruns ? "its failed checks run once more" : "the full checks run once for all"} (#${s.car.pr})`;
  }
  if (s.stuck) return "the train is stopped: the owner decides";
  if (s.base) return `the train waits for ${base}'s checks (${s.base.checks.join(", ")} fail there too)`;
  if (s.batches.some((b) => b.includes(pr))) return "its train was red and split in two: its half is checked next";
  const left = s.left[String(pr)];
  if (left) return `left out of train ${left.n} (${left.why}): it takes the next one`;
  if (s.car) return `waits for the next train (train ${s.car.n} is being checked)`;
  return "waits for the next train";
}

/** The train's pull request: its title, and a body that names each rider so the code host links them. */
export function trainText(car: Pick<Car, "n" | "riders">, base: string): { title: string; body: string } {
  return {
    title: `Train ${car.n}: ${refs(car.riders.map((r) => r.pr))}`,
    body: [
      `A merge train from shogun-flow: ${base} with each of these reviewed pull requests merged in order, so the full checks run once for all of them.`,
      "",
      ...car.riders.map((r) => `- #${r.pr} ${r.title}`.trimEnd()),
      "",
      `Green, it is merged with a merge commit and each pull request above merges with it. Red, it is split in two and checked again. The branch is the daemon's own: nothing else pushes to it, and it is deleted afterwards.`,
    ].join("\n"),
  };
}

/** The train branches on the remote that no train of now rides: left behind by a crash, to be deleted. */
export function staleBranches(remote: string[], keep: string | null): string[] {
  return remote.filter((b) => trainOf(b) !== null && b !== keep);
}

/** The one card for a train the rules could not resolve. The first line is its title, the second what it says. */
export const TRAIN_RETRY = "try again";
export const TRAIN_ONE_BY_ONE = "merge them one at a time";

export function stuckCardText(car: Pick<Car, "n" | "riders" | "url"> | null, why: string, base: string): { question: string; detail: string } {
  const who = car ? trainName(car) : "the merge train";
  return {
    question: `${who} is stopped\n${why}. Nothing merges on a train until you answer: try again, or let these merge one at a time as without a train.`.slice(0, 600),
    detail: [...(car?.url ? [car.url, ""] : []), ...(car?.riders ?? []).map((r) => `pull request #${r.pr}: ${r.title}`), "", `Into ${base}.`].join("\n"),
  };
}
