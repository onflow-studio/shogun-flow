// Home's question, "is anything stuck or waiting on me?", from what the pipeline already knows: what
// needs the owner (open cards, pull requests handed over) and what has quietly stopped moving, each
// with the reason in plain words. Pure: the API gathers the inputs.
import type { Mode } from "./core/dispatcher.ts";
import type { Card, Run } from "./core/types.ts";
import type { PipelineView } from "./pipeline.ts";

/** Something that needs the owner: an open card, or a pull request waiting for them. */
export interface NeedItem {
  kind: "card" | "pr";
  /** The card's kind (`ask`, `permission`, …), or `pr`. */
  label: string;
  issue: string;
  title: string;
  /** One line: the card's question, or what the pull request waits for. */
  detail: string;
  run: string | null;
  pr: number | null;
  /** The board's page that answers it, as a path (`/inbox`, `/merge`). */
  page: string;
  at: number;
}

/** Something that stopped moving, with why. */
export interface StoppedItem {
  kind: "issue" | "place" | "pr" | "run";
  issue: string | null;
  title: string;
  /** Why it does not move, in plain words. */
  reason: string;
  /** True when nothing needs doing: it only waits for a place. */
  quiet: boolean;
  run: string | null;
  pr: number | null;
  page: string;
  /** Since when it has not moved, when that is known. */
  since: number | null;
}

/** `GET /api/p/:project/home`: the headline, the two boxes and the stage strip. */
export interface AttentionView {
  headline: string;
  needs: NeedItem[];
  stopped: StoppedItem[];
}

export interface AttentionInput {
  mode: Mode;
  pipeline: PipelineView;
  /** The project's open cards, each with its run. */
  cards: Array<Card & { run: Run | null }>;
  live: Run[];
  /** Free places at the latest dispatch; 0 before the first one. */
  free: number;
  /** The latest time a place was taken or let go (a run started or ended); null when no run ever did. */
  lastChange: number | null;
  /** For a handed-over pull request, when its checks turned red; absent when they are not red. */
  redSince: Map<number, number>;
  now: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A place left idle this long while issues wait has stopped. */
export const PLACE_IDLE_MS = 30 * MINUTE;
/** A pull request red this long, with nobody on it, has stopped. */
export const RED_MS = HOUR;
/** A live run with no sign of work this long, and no card open, has stopped. */
export const RUN_QUIET_MS = 30 * MINUTE;

/** Waiting only for a place under a cap: nothing for the owner to do. */
const forAPlace = (reason: string) => /cap of \d+ is reached/.test(reason);

export function duration(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))} min`;
  const h = Math.floor(ms / HOUR);
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function headline(needs: number, stopped: number): string {
  if (!needs && !stopped) return "Nothing needs you, nothing has stopped.";
  const first = needs ? `${count(needs, "thing needs", "things need")} you` : "Nothing needs you";
  if (!stopped) return `${first}.`;
  return `${first}, ${needs ? `${stopped} ${stopped === 1 ? "has" : "have"}` : `${count(stopped, "thing has", "things have")}`} stopped.`;
}

export function attentionView(i: AttentionInput): AttentionView {
  const stage = (key: string) => i.pipeline.stages.find((s) => s.key === key)?.items ?? [];
  const red = (pr: number | null) => (pr != null ? i.redSince.get(pr) : undefined);
  const redLong = (pr: number | null) => {
    const since = red(pr);
    return since != null && i.now - since >= RED_MS;
  };

  // Needs you: every open card but a report on a pull request listed below, then the pull requests handed over.
  const ready = stage("ready");
  const readyPrs = new Set(ready.map((x) => x.pr));
  const needs: NeedItem[] = i.cards
    .filter((c) => !(c.kind === "report" && c.run?.pr != null && readyPrs.has(c.run.pr)))
    .map((c) => ({ kind: "card", label: c.kind, issue: c.run?.issue ?? "", title: c.run?.title ?? "", detail: c.question.split("\n")[0]!.slice(0, 160), run: c.run_id, pr: c.run?.pr ?? null, page: "/inbox", at: c.ts }));
  for (const x of ready.filter((x) => !redLong(x.pr))) {
    const since = red(x.pr);
    needs.push({ kind: "pr", label: "pr", issue: x.issue, title: x.title, detail: since != null ? `pull request #${x.pr} has failing checks` : `pull request #${x.pr} waits for you to merge`, run: x.run, pr: x.pr, page: "/merge", at: x.at ?? i.now });
  }

  const stopped: StoppedItem[] = [];
  // Ready issues that cannot start, and why.
  for (const x of [...stage("waiting"), ...stage("planning")].filter((x) => !x.run && x.held)) {
    const quiet = forAPlace(x.held!);
    stopped.push({ kind: "issue", issue: x.issue, title: x.title, reason: quiet ? `only waits for a place: ${x.held}` : x.held!, quiet, run: null, pr: null, page: "/planning", since: null });
  }

  // A place idle while issues wait.
  const waiting = stage("waiting").filter((x) => !x.run).length;
  const idleFor = i.lastChange == null ? null : i.now - i.lastChange;
  if (waiting && (i.mode === "dry" || i.free > 0) && idleFor != null && idleFor >= PLACE_IDLE_MS) {
    const places = i.mode === "dry" ? "every place" : count(i.free, "place", "places");
    const why = i.mode === "dry" ? "the project is paused: nothing starts until it is live" : "none of the waiting issues can start";
    stopped.push({ kind: "place", issue: null, title: `${places} idle for ${duration(idleFor)}`, reason: `${count(waiting, "issue waits", "issues wait")}, but ${why}`, quiet: false, run: null, pr: null, page: "/planning", since: i.lastChange });
  }

  // Pull requests red for hours that nobody is on.
  for (const x of ready.filter((x) => redLong(x.pr))) {
    const since = red(x.pr)!;
    stopped.push({ kind: "pr", issue: x.issue, title: x.title, reason: `pull request #${x.pr} has been red for ${duration(i.now - since)}`, quiet: false, run: x.run, pr: x.pr, page: "/merge", since });
  }

  // Runs with no sign of work and no card open: the card would be in needs you.
  const carded = new Set(i.cards.map((c) => c.run_id));
  for (const r of i.live.filter((r) => !carded.has(r.id) && r.status !== "checking" && i.now - r.last_event_at >= RUN_QUIET_MS)) {
    stopped.push({ kind: "run", issue: r.issue, title: r.title, reason: `the ${r.role} has shown no sign of work for ${duration(i.now - r.last_event_at)}, without an outcome`, quiet: false, run: r.id, pr: r.pr, page: `/development/${r.id}`, since: r.last_event_at });
  }

  return { headline: headline(needs.length, stopped.length), needs, stopped };
}

