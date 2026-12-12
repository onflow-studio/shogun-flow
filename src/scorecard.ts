// The scorecard's reads: what `scorecard` (pure, `src/core/scorecard.ts`) is given, gathered from the
// database for one project or for every project the daemon serves. The API and the digest share it,
// so they never disagree.
import type { Db } from "./core/db.ts";
import { dayStarts, SCORE_DAYS, SCORE_EVENTS, SCORE_LOOKBACK_MS, scorecard, type Scorecard, type ScoreCard } from "./core/scorecard.ts";

export function scorecardOf(db: Db, o: { projects: string[]; cap: number; caps?: Array<{ project: string; cap: number }>; now?: number; days?: number }): Scorecard {
  const now = o.now ?? Date.now();
  const days = o.days ?? SCORE_DAYS;
  const since = dayStarts(now, days)[0]!;
  const cards = db.scoreCards(o.projects, since).map((r) => ({ ...r, cto: r.cto ? (JSON.parse(String(r.cto)) as ScoreCard["cto"]) : null }) as unknown as ScoreCard);
  return scorecard({
    now,
    days,
    cap: o.cap,
    caps: (o.caps ?? []).filter((c) => o.projects.includes(c.project)),
    cards,
    runs: db.scoreRuns(o.projects, since),
    events: db.eventsOfTypes(o.projects, SCORE_EVENTS, since - SCORE_LOOKBACK_MS),
    samples: db.metrics(since, now, Number.MAX_SAFE_INTEGER).map((s) => ({ ts: s.ts, agents: s.agents, projects: s.projects ?? null })),
    rules: o.projects.flatMap((project) => db.triageRules(project).filter((r) => r.status === "confirmed").map((r) => ({ project, kind: r.kind, pattern: r.pattern }))),
  });
}
