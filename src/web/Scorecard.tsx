// Status's scorecard: the last week day by day, for the machine or one project. One row per figure
// (`ScoreRow` from `src/core/scorecard.ts`): seven small bars, today, yesterday and the week. Read
// from `GET /api/scorecard` or `GET /api/p/:project/scorecard`, again every five minutes.
import { useState } from "react";
import { figureWords, type Scorecard as Score, type ScoreRow } from "../core/scorecard.ts";
import { get } from "./api.ts";
import { barShare } from "./Graphs.tsx";
import { STAGE_HUES } from "./hues.ts";
import { usePoll } from "./poll.ts";
import { Fold, Section } from "./ui.tsx";

/** A row's bars: each day's share of the row's own peak, today's at full strength. */
export function Spark({ row, days }: { row: ScoreRow; days: number[] }) {
  const top = row.unit === "share" ? 1 : Math.max(0, ...row.days.map((v) => v ?? 0));
  const hue = row.better === "less" ? STAGE_HUES.waiting : row.better === "more" ? STAGE_HUES.merged : STAGE_HUES.building;
  const day = (ts: number) => new Date(ts).toLocaleDateString(undefined, { weekday: "short" });
  return (
    <span className="flex h-4 w-20 items-end gap-px" role="img" aria-label={`${row.label}, day by day: ${row.days.map((v, i) => `${day(days[i]!)} ${figureWords(v, row.unit)}`).join(", ")}`} data-spark={row.key}>
      {row.days.map((v, i) => (
        <span key={i} className="min-w-0 flex-1 rounded-t-[1px]" style={{ height: v ? `${barShare(v, top) * 100}%` : "1px", background: v ? hue : "var(--color-border)", opacity: i === row.days.length - 1 ? 1 : 0.6 }} />
      ))}
    </span>
  );
}

/** The table itself, drawn from a scorecard: a heading per group, a row per figure. */
export function ScoreTable({ score }: { score: Score }) {
  const groups = [...new Set(score.rows.map((r) => r.group))];
  return (
    // Narrower than its columns can go (under about 340px) the table scrolls in its own pane, never the page.
    <div className="overflow-x-auto">
    <table className="w-full border-collapse text-12" data-scorecard>
      <thead>
        <tr className="text-11 text-muted">
          <th className="py-1 pl-page text-left font-normal" scope="col">figure</th>
          <th className="px-2 py-1 text-left font-normal" scope="col">7 days</th>
          <th className="px-2 py-1 text-right font-normal" scope="col">today</th>
          <th className="px-2 py-1 text-right font-normal" scope="col">yesterday</th>
          <th className="py-1 pr-page text-right font-normal" scope="col">week</th>
        </tr>
      </thead>
      {groups.map((group) => (
        <tbody key={group} data-group={group}>
          <tr>
            <th colSpan={5} scope="colgroup" className="label-caps pt-3 pb-1 pl-page text-left text-dim">{group}</th>
          </tr>
          {score.rows.filter((r) => r.group === group).map((r) => (
            <tr key={r.key} className="border-t border-border" data-row={r.key}>
              <th scope="row" className={`py-1 pl-page text-left font-normal ${r.label.startsWith("·") ? "text-muted" : "text-text"}`}>{r.label}</th>
              <td className="px-2 py-1"><Spark row={r} days={score.days} /></td>
              <td className="mono px-2 py-1 text-right text-text">{figureWords(r.days.at(-1) ?? null, r.unit)}</td>
              <td className="mono px-2 py-1 text-right text-muted">{figureWords(r.days.at(-2) ?? null, r.unit)}</td>
              <td className="mono py-1 pr-page text-right text-muted">{figureWords(r.week, r.unit)}</td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
    </div>
  );
}

/** The section on Status: the machine's scorecard, or one project's on the picker. */
export function Scorecard({ projects, tick = 0 }: { projects: string[]; tick?: number }) {
  const [project, setProject] = useState("");
  const [score, setScore] = useState<{ of: string; score: Score } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const path = project ? `/api/p/${encodeURIComponent(project)}/scorecard` : "/api/scorecard";
  usePoll(`scorecard:${project}`, (signal) => get<Score>(path, signal), { every: () => 300_000, ok: (v) => Array.isArray(v?.rows), onValue: (v) => (setScore({ of: project, score: v }), setFailed(null)), onError: (e) => setFailed(e.message) }, [tick, project]);
  const shown = score?.of === project ? score.score : null;
  return (
    <Section
      title="scorecard"
      right={
        <select className="bg-transparent text-12 text-muted" aria-label="whose scorecard" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">the machine</option>
          {projects.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
      }
    >
      {failed && !shown ? (
        <div className="verbatim px-page py-3 text-12 text-danger">could not read the scorecard: {failed}</div>
      ) : shown ? (
        <>
          <ScoreTable score={shown} />
          <div className="px-page pt-2">
            <Fold name="scorecard-approximate" label="what is approximate">
              <ul className="measure mt-1 flex list-disc flex-col gap-1 pl-4 text-12 text-muted">
                {shown.approximate.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Fold>
          </div>
        </>
      ) : (
        <div className="px-page py-3 text-12 text-muted">reading the last week</div>
      )}
    </Section>
  );
}
