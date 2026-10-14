// Status's graphs: the machine's last day (or week) as four small bar charts, one per question: agents at
// work, merges, cards opened and answered, the machine's load. A bar is a whole slice of the window (two
// hours of a day, a day of a week) with its number written in it; its current value as a figure at the
// right of the title. Read from `GET /api/metrics` (`slicesOf` in `src/core/metrics.ts`), again every minute.
import { useState } from "react";
import { get, type Sample, type Slice } from "./api.ts";
import { STAGE_HUES } from "./hues.ts";
import { usePoll } from "./poll.ts";

/** One series of bars: what it reads off a slice, its hue, how its number is written. */
interface Series {
  key: string;
  name: string;
  read(s: Slice): number | null;
  hue: string;
  figure(v: number): string;
}

/** The current figures in a graph's title, read off the last sample: what stands now. */
interface Now {
  key: string;
  name: string;
  read(s: Sample): number;
  hue: string;
  figure(v: number): string;
}

const whole = (v: number) => String(Math.round(v));

/** The four graphs; cards draws two series side by side, machine shows free memory as a figure only. */
const GRAPHS: Array<{ title: string; series: Series[]; now: Now[]; peak: string }> = [
  {
    title: "agents",
    series: [{ key: "agents", name: "most agents at work at once", read: (s) => s.agents, hue: STAGE_HUES.building, figure: whole }],
    now: [{ key: "agents", name: "agents at work now", read: (s) => s.agents, hue: STAGE_HUES.building, figure: whole }],
    peak: "at once",
  },
  {
    title: "merges",
    series: [{ key: "merges", name: "merged", read: (s) => s.merges, hue: STAGE_HUES.merged, figure: whole }],
    now: [{ key: "merges", name: "merged in the last hour", read: (s) => s.merges, hue: STAGE_HUES.merged, figure: whole }],
    peak: "merged",
  },
  {
    title: "cards",
    series: [
      { key: "opened", name: "cards opened", read: (s) => s.opened, hue: STAGE_HUES.waiting, figure: whole },
      { key: "answered", name: "cards answered", read: (s) => s.answered, hue: STAGE_HUES.reviewing, figure: whole },
    ],
    now: [
      { key: "opened", name: "cards opened in the last hour", read: (s) => s.opened, hue: STAGE_HUES.waiting, figure: whole },
      { key: "answered", name: "cards answered in the last hour", read: (s) => s.answered, hue: STAGE_HUES.reviewing, figure: whole },
    ],
    peak: "cards",
  },
  {
    title: "machine",
    series: [{ key: "load", name: "load per core", read: (s) => s.load, hue: STAGE_HUES.ready, figure: (v) => v.toFixed(1) }],
    now: [
      { key: "load", name: "load per core now", read: (s) => s.load, hue: STAGE_HUES.ready, figure: (v) => v.toFixed(2) },
      { key: "memory", name: "free memory now", read: (s) => s.memory, hue: STAGE_HUES.planning, figure: (v) => `${Math.round(v * 100)}%` },
    ],
    peak: "load",
  },
];

/** How a slice's start is named under the bars: its hour in a day, its weekday in a week. */
export function sliceLabel(ts: number, hours: number): string {
  const d = new Date(ts);
  return hours > 24 ? d.toLocaleDateString(undefined, { weekday: "short" }) : `${String(d.getHours()).padStart(2, "0")}:00`;
}

/** A bar's height as a share of the graph's top (at least 1, so a lone 1 is not a full bar of nothing); never under a sliver when above zero. */
export function barShare(v: number | null, top: number): number {
  if (!v || v <= 0) return 0;
  return Math.max(0.06, v / Math.max(1, top));
}

function Graph({ title, series, now, peak, slices, last, hours }: { title: string; series: Series[]; now: Now[]; peak: string; slices: Slice[]; last: Sample | undefined; hours: number }) {
  const values = slices.flatMap((s) => series.map((x) => x.read(s) ?? 0));
  const top = Math.max(0, ...values);
  const lead = series[0]!;
  return (
    <div className="card min-w-0 px-3 py-2.5" data-graph={title}>
      <div className="flex items-baseline gap-3">
        <span className="label-caps">{title}</span>
        <span className="ml-auto flex gap-3 text-11 text-muted">
          {now.map((l) => (
            <span key={l.key} title={l.name} data-figure={l.key}>
              <span className="mono text-13 font-semibold" style={{ color: l.hue }}>{last ? l.figure(l.read(last)) : "–"}</span>
              {now.length > 1 && <span className="ml-1">{l.key}</span>}
            </span>
          ))}
        </span>
      </div>
      <div className="mt-2 flex h-16 items-end gap-0.5 border-b border-border" role="img" aria-label={`${title} over the last ${hours === 24 ? "day" : "week"}`} data-bars={slices.length}>
        {slices.map((s, i) => (
          <div key={s.from} className="flex h-full min-w-0 flex-1 items-end gap-px" title={`${sliceLabel(s.from, hours)}–${sliceLabel(s.to, hours)}: ${series.map((x) => `${x.name} ${x.read(s) === null ? "–" : x.figure(x.read(s)!)}`).join(", ")}`} data-slice={i}>
            {series.map((x) => {
              const v = x.read(s);
              const share = barShare(v, top);
              const inside = share >= 0.2;
              return (
                <div key={x.key} className="relative flex h-full min-w-0 flex-1 flex-col justify-end">
                  {share > 0 && !inside && <span className="mono pb-px text-center text-[9px] leading-none text-muted opacity-60">{x.figure(v!)}</span>}
                  {share > 0 && (
                    <div className="flex items-end justify-center rounded-t-[2px] pb-0.5" style={{ height: `${share * 100}%`, background: `linear-gradient(to top, color-mix(in srgb, ${x.hue} 55%, transparent), ${x.hue})`, opacity: i === slices.length - 1 ? 1 : 0.8 }} data-value={x.figure(v!)}>
                      {inside && <span className="mono text-[9px] leading-none text-bg opacity-55">{x.figure(v!)}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-1 flex text-11 text-muted">
        <span>{slices[0] ? sliceLabel(slices[0].from, hours) : ""}</span>
        <span className="ml-auto">
          now{top > 0 ? ` · peak ${lead.figure(top)} ${peak}` : ""}
        </span>
      </div>
    </div>
  );
}

type Metrics = { hours: number; since: number; until: number; samples: Sample[]; slices: Slice[] };

/** The four graphs over a day, or a week on the toggle; read again every minute while the page is open. */
export function Graphs({ tick = 0 }: { tick?: number }) {
  const [hours, setHours] = useState<24 | 168>(24);
  const [data, setData] = useState<Metrics | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  usePoll("metrics", (signal) => get<Metrics>(`/api/metrics?hours=${hours}`, signal), { every: () => 60_000, onValue: (d) => (setData(d), setFailed(null)), onError: (e) => setFailed(e.message) }, [tick, hours]);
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
            <Graph key={g.title} title={g.title} series={g.series} now={g.now} peak={g.peak} slices={shown?.slices ?? []} last={shown?.samples.at(-1)} hours={hours} />
          ))}
        </div>
      )}
      {shown && !shown.samples.length && <div className="pt-2 text-12 text-muted">no samples yet: the daemon takes one every 30 seconds</div>}
    </section>
  );
}
