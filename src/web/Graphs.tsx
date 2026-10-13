// Status's graphs: the machine's last day (or week) as four small lines drawn inline, one per question:
// agents at work, merges an hour, cards opened and answered an hour, the machine's load and free memory.
// Each line in a stage's hue on a bare baseline, its current value as a figure at the right, a title per
// point for the hover. Read from `GET /api/metrics` (`src/core/metrics.ts`), again every minute while open.
import { useState } from "react";
import { get, type Sample } from "./api.ts";
import { STAGE_HUES } from "./hues.ts";
import { usePoll } from "./poll.ts";

/** One line: what it reads off a sample, its hue, how its figure is written. */
interface Line {
  key: string;
  name: string;
  read(s: Sample): number;
  hue: string;
  figure(v: number): string;
}

/** The four graphs; machine draws two lines (load, memory) on one chart. */
const GRAPHS: Array<{ title: string; lines: Line[] }> = [
  { title: "agents", lines: [{ key: "agents", name: "agents at work", read: (s) => s.agents, hue: STAGE_HUES.building, figure: (v) => String(Math.round(v)) }] },
  { title: "merges", lines: [{ key: "merges", name: "merged in the last hour", read: (s) => s.merges, hue: STAGE_HUES.merged, figure: (v) => String(Math.round(v)) }] },
  {
    title: "cards",
    lines: [
      { key: "opened", name: "cards opened in the last hour", read: (s) => s.opened, hue: STAGE_HUES.waiting, figure: (v) => String(Math.round(v)) },
      { key: "answered", name: "cards answered in the last hour", read: (s) => s.answered, hue: STAGE_HUES.reviewing, figure: (v) => String(Math.round(v)) },
    ],
  },
  {
    title: "machine",
    lines: [
      { key: "load", name: "load per core", read: (s) => s.load, hue: STAGE_HUES.ready, figure: (v) => v.toFixed(2) },
      { key: "memory", name: "free memory", read: (s) => s.memory, hue: STAGE_HUES.planning, figure: (v) => `${Math.round(v * 100)}%` },
    ],
  },
];

const W = 300;
const H = 56;
const PAD = 2;

/** A line's path over the samples: x by time across the window, y by value against the line's own top (at least 1, so a flat zero sits on the baseline). */
export function linePath(samples: Sample[], read: (s: Sample) => number, since: number, until: number): { d: string; max: number } {
  const span = Math.max(1, until - since);
  const values = samples.map(read);
  const max = Math.max(1, ...values);
  const x = (ts: number) => PAD + ((ts - since) / span) * (W - 2 * PAD);
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const d = samples.map((s, i) => `${i ? "L" : "M"}${x(s.ts).toFixed(1)} ${y(read(s)).toFixed(1)}`).join(" ");
  return { d, max };
}

const when = (ts: number, hours: number) => {
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return hours > 24 ? `${d.toLocaleDateString(undefined, { weekday: "short" })} ${hm}` : hm;
};

function Graph({ title, lines, samples, since, until, hours }: { title: string; lines: Line[]; samples: Sample[]; since: number; until: number; hours: number }) {
  const last = samples.at(-1);
  return (
    <div className="card min-w-0 px-3 py-2.5" data-graph={title}>
      <div className="flex items-baseline gap-3">
        <span className="label-caps">{title}</span>
        <span className="ml-auto flex gap-3 text-11 text-muted">
          {lines.map((l) => (
            <span key={l.key} title={l.name} data-figure={l.key}>
              <span className="mono text-13 font-semibold" style={{ color: l.hue }}>{last ? l.figure(l.read(last)) : "–"}</span>
              {lines.length > 1 && <span className="ml-1">{l.key}</span>}
            </span>
          ))}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1.5 block h-14 w-full" preserveAspectRatio="none" role="img" aria-label={`${title} over the last ${hours === 24 ? "day" : "week"}`}>
        <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="var(--color-border)" strokeWidth="1" />
        {lines.map((l) => {
          const { d } = linePath(samples, l.read, since, until);
          return d ? <path key={l.key} d={d} fill="none" stroke={l.hue} strokeWidth="1.25" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /> : null;
        })}
        {samples.map((s) => (
          <rect key={s.ts} x={PAD + ((s.ts - since) / Math.max(1, until - since)) * (W - 2 * PAD) - 1} y={0} width={2} height={H} fill="transparent">
            <title>{`${when(s.ts, hours)}: ${lines.map((l) => `${l.name} ${l.figure(l.read(s))}`).join(", ")}`}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}

/** The four graphs over a day, or a week on the toggle; read again every minute while the page is open. */
export function Graphs({ tick = 0 }: { tick?: number }) {
  const [hours, setHours] = useState<24 | 168>(24);
  const [data, setData] = useState<{ hours: number; since: number; until: number; samples: Sample[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  usePoll("metrics", (signal) => get<{ hours: number; since: number; until: number; samples: Sample[] }>(`/api/metrics?hours=${hours}`, signal), { every: () => 60_000, onValue: (d) => (setData(d), setFailed(null)), onError: (e) => setFailed(e.message) }, [tick, hours]);
  const shown = data && data.hours === hours ? data : null;
  return (
    <section className="mb-6 px-page" data-graphs>
      <div className="flex h-8 items-center justify-between border-b border-border">
        <span className="label-caps">the last {hours === 24 ? "day" : "week"}</span>
        <span className="seg" role="group" aria-label="window">
          <button type="button" className="text-12" aria-pressed={hours === 24} onClick={() => setHours(24)}>24 h</button>
          <button type="button" className="text-12" aria-pressed={hours === 168} onClick={() => setHours(168)}>7 d</button>
        </span>
      </div>
      {failed && !shown ? (
        <div className="verbatim py-3 text-12 text-danger">could not read the samples: {failed}</div>
      ) : (
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {GRAPHS.map((g) => (
            <Graph key={g.title} title={g.title} lines={g.lines} samples={shown?.samples ?? []} since={shown?.since ?? 0} until={shown?.until ?? 1} hours={hours} />
          ))}
        </div>
      )}
      {shown && !shown.samples.length && <div className="pt-2 text-12 text-muted">no samples yet: the daemon takes one every 30 seconds</div>}
    </section>
  );
}
