// "What the agents are doing" on Home: one block per run live now or ended in the last day across every project,
// newest first: the role's avatar, its name in its hue, the project, how many updates and how long ago; then its
// lines on a thread, a dot per line in the role's hue: what it said in a tinted bubble, its tools summed up, a
// question in the signal colour, a pull request in the accent, a merge in green. Chips filter by role.
import { type CSSProperties, useState } from "react";
import { type FeedEntry, get, issueRef, link } from "./api.ts";
import { initialsOf } from "../chart.ts";
import { Avatar } from "./Chart.tsx";
import { runPage } from "./history.ts";
import { usePoll } from "./poll.ts";
import { foldItems, kindClass, togglePick } from "./team.ts";
import { railNames } from "./rail.ts";
import { Ago, Empty, Orb, roleHue, roleOrb, runOrb } from "./ui.tsx";

/** The roles' hues on Home: by first appearance in the feed, since the feed spans projects whose roles differ. */
function hueIndex(feed: FeedEntry[]): (role: string) => number {
  const order: string[] = [];
  for (const f of feed) if (!order.includes(f.run.role)) order.push(f.run.role);
  return (role) => Math.max(0, order.indexOf(role));
}

/** The feed with one block per agent and issue: a role that ran several times on the same issue in one project is one block, its lines joined newest first, under its newest run. */
export function mergeRuns(feed: FeedEntry[]): Array<FeedEntry & { runs: number }> {
  const out: Array<FeedEntry & { runs: number }> = [];
  const at = new Map<string, number>();
  for (const f of feed) {
    const key = `${f.project}\u0000${f.run.role}\u0000${f.run.issue}`;
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, out.length);
      out.push({ ...f, runs: 1 });
    } else {
      const m = out[i]!;
      m.items = [...m.items, ...f.items].sort((a, b) => b.ts - a.ts);
      m.runs++;
      if (m.run.ended_at !== null && f.run.ended_at === null) m.run = f.run;
    }
  }
  return out;
}

/** A time to the minute: two items in the same minute say it once. */
const minute = (ts: number) => Math.floor(ts / 60_000);

function Block({ entry, index, name, now }: { entry: FeedEntry & { runs: number }; index: number; name: string; now?: number }) {
  const [open, setOpen] = useState(false);
  const { run, items } = entry;
  const hue = roleHue(index);
  const working = run.ended_at === null && runOrb(run) !== null;
  const { shown, folded } = foldItems(items, open);
  return (
    <li className="feed-block px-3 py-2.5" style={{ "--hue": hue } as CSSProperties} data-feed-run={run.id} data-live={working || undefined}>
      <a href={link(`/${runPage(run)}/${run.id}`, entry.project)} className="flex min-w-0 items-center gap-2.5 no-underline">
        <Avatar index={index} initials={initialsOf(run.role)} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-13 font-semibold" style={{ color: hue }}>{run.role}</span>
            {working && <Orb state={roleOrb(run.role)} size={14} label={`${run.role} at work`} />}
            <span className="flex-none text-11 text-muted">{items.length === 1 ? "1 update" : `${items.length} updates`}{entry.runs > 1 ? ` · ${entry.runs} runs` : ""}</span>
          </span>
          <span className="flex items-center gap-2 text-11 text-muted">
            <span className="verbatim truncate">{name}</span>
            <span className="mono flex-none">{issueRef(run.issue)}</span>
          </span>
        </span>
        <span className="mono flex-none text-[10px] text-dim" data-ago>{items[0] ? <Ago ts={items[0].ts} now={now} /> : <Ago ts={run.started_at} now={now} />}</span>
      </a>
      {shown.length ? (
        <ul className="feed-thread mt-2.5 flex flex-col gap-2">
          {shown.map((e, i) => (
            <li key={e.id} className="feed-item text-12" data-kind={e.kind}>
              <span className="flex items-center gap-2">
                <span className={`font-medium ${kindClass(e.kind) === "text-muted" ? "text-text" : kindClass(e.kind)}`}>{e.kind}</span>
                {minute(e.ts) !== minute(i === 0 ? items[0]!.ts : shown[i - 1]!.ts) && <span className="mono ml-auto flex-none text-[10px] text-dim" data-ago><Ago ts={e.ts} now={now} /></span>}
              </span>
              {e.kind === "said" || e.kind === "note" || e.kind === "asked" ? (
                <div className={`feed-bubble verbatim text-12 ${e.kind === "asked" ? "text-signal" : ""}`} style={e.kind === "asked" ? ({ "--hue": "var(--color-signal)" } as CSSProperties) : undefined}>{e.text}</div>
              ) : (
                <div className={`verbatim mt-0.5 text-12 ${kindClass(e.kind)}`}>{e.text}</div>
              )}
            </li>
          ))}
          {folded > 0 && (
            <li className="feed-item">
              <button type="button" className="text-12 text-muted hover:text-text" onClick={() => setOpen(true)}>
                {folded} earlier {folded === 1 ? "update" : "updates"}
              </button>
            </li>
          )}
        </ul>
      ) : (
        <div className="mt-2 text-12 text-muted">no update yet</div>
      )}
    </li>
  );
}

/** The feed, read every 5 s while a run is live, else when the board changes. */
export function AgentsFeed({ tick, projects }: { tick: number; projects: string[] }) {
  const [feed, setFeed] = useState<FeedEntry[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const live = !!feed?.some((f) => f.run.ended_at === null);
  usePoll(
    "feed",
    (signal) => get<{ feed: FeedEntry[] }>("/api/feed", signal),
    { every: () => (live ? 5000 : null), onValue: (d) => (setFeed(d.feed), setFailed(null)), onError: (e) => setFailed(e.message) },
    [tick, live],
  );
  const names = railNames(projects);
  const index = hueIndex(feed ?? []);
  const roles = [...new Set((feed ?? []).map((f) => f.run.role))];
  const shown = mergeRuns(picked.length ? (feed ?? []).filter((f) => picked.includes(f.run.role)) : (feed ?? []));
  return (
    <div data-agents-feed>
      <div className="feed-head sticky top-0 z-10 flex items-center gap-2 px-1 pb-2">
        <span className="dot glow" style={{ background: "var(--color-stage-merged)", "--hue": "var(--color-stage-merged)" } as CSSProperties} aria-hidden="true" />
        <h2 className="text-15 font-semibold text-text">what the agents are doing</h2>
      </div>
      {roles.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-1 pb-3" role="group" aria-label="filter by role">
          <button type="button" className="chip text-11" aria-pressed={!picked.length} onClick={() => setPicked([])}>
            all roles
          </button>
          {roles.map((r) => (
            <button key={r} type="button" className="chip text-11" aria-pressed={picked.includes(r)} onClick={() => setPicked(togglePick(picked, r))}>
              <span className="dot" style={{ width: 6, height: 6, background: roleHue(index(r)) }} aria-hidden="true" />
              {r}
            </button>
          ))}
        </div>
      )}
      {failed && !feed ? (
        <div className="verbatim px-1 text-12 text-danger">could not read the feed: {failed}</div>
      ) : !feed ? (
        <div className="px-1 text-12 text-muted">loading</div>
      ) : !shown.length ? (
        <Empty title="nothing yet" hint="what a run says, the tools it uses, its questions and pull requests show here while it works, and for a day after" />
      ) : (
        <ol className="flex flex-col gap-2.5" aria-live="polite" aria-relevant="additions">
          {shown.map((f) => (
            <Block key={f.run.id} entry={f} index={index(f.run.role)} name={names.get(f.project) ?? f.project} />
          ))}
        </ol>
      )}
    </div>
  );
}
