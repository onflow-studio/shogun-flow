import { type ReactNode, useEffect, useState } from "react";
import { type Deploy, get, issueRef, link, scoped, tokens, type DoneView, type MergedPr, type TokenStats, type TouchStats } from "./api.ts";
import { TOKENS, TOUCH } from "./define.ts";
import { Explain } from "./Explain.tsx";
import { stageHue } from "./hues.ts";
import { RevertButton } from "./Revert.tsx";
import { Ago, Button, Empty, Section } from "./ui.tsx";
import { windows } from "../windows.ts";

/** How long a merge stays fresh: a row that merged within it glows merged green as it appears. */
const AFTERGLOW_MS = 60_000;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Touches per merged pull request: one decimal, none when it is a whole number. */
function ratio(s: TouchStats): string {
  if (!s.merged) return "–";
  const r = s.touches / s.merged;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

const MERGED = "pull requests from runs merged, by shogun-flow on its own (auto-merge) or by you";

/** How many merged and how many of them shogun-flow merged on its own: `22 pull requests · 20 on its own`. */
export const mergedDetail = (merged: number, auto: number) => `${plural(merged, "pull request", "pull requests")}${merged ? ` · ${auto} on its own` : ""}`;

/** A number on top, in its hue (merged green, touches in the accent, tokens in the info) when there is one. */
function Tile({ label, value, detail, on, hue, means }: { label: string; value: string; detail: string; on: boolean; hue: string; means: string }) {
  return (
    <div className="flex-1 bg-surface px-page py-3" title={means}>
      <div className="text-12 text-muted">{label}</div>
      <div className={`mt-1 text-20 font-semibold ${on ? "" : "text-muted"}`} style={on ? { color: hue } : undefined}>
        {value}
      </div>
      <div className="mt-1 text-12 text-muted">{detail}</div>
    </div>
  );
}

const touchTile = (s: TouchStats, label: string) => (
  <Tile key={s.days} label={label} value={ratio(s)} on={s.merged > 0} hue="var(--color-accent)" means={`your touches per merged pull request. ${TOUCH}`} detail={s.merged ? `${plural(s.merged, "merged pull request", "merged pull requests")} · ${plural(s.touches, "touch", "touches")}` : "no merged pull request"} />
);

function tokenTile(s: TokenStats, label: string) {
  const per = (n: number) => tokens(n / s.merged);
  return (
    <Tile
      key={s.days}
      label={label}
      value={s.merged ? `${per(s.input)} in · ${per(s.output)} out` : "–"}
      on={s.merged > 0}
      hue="var(--color-info)"
      means={`tokens per merged pull request, over every run that led to it. ${TOKENS}`}
      detail={s.merged ? `cache ${per(s.cacheRead)} read · ${per(s.cacheWrite)} written · ${plural(s.merged, "merged pull request", "merged pull requests")}` : "no merged pull request"}
    />
  );
}

/** A merged pull request; with `onError`, the revert action too (a revert itself and one already reverted have none). */
export function MergedRow({ item, now, onError }: { item: MergedPr; now?: number; onError?(e: string): void }) {
  const prUrl = /\/issues\/\d+$/.test(item.url) ? item.url.replace(/\/issues\/\d+$/, `/pull/${item.pr}`) : null;
  const used = item.input + item.output;
  return (
    <div className={`row cursor-default max-md:flex-wrap ${(now ?? Date.now()) - item.merged_at < AFTERGLOW_MS ? "afterglow-merged" : ""}`}>
      <span className="dot" aria-hidden="true" style={{ background: stageHue("merged") }} />
      <span className="min-w-12 flex-none text-muted">{issueRef(item.issue)}</span>
      <a className="verbatim min-w-0 flex-1 truncate no-underline" href={link(`/history/${item.run_id}`)} title={item.title}>
        {item.title}
      </a>
      <span className="w-16 flex-none text-right text-12 text-muted">
        {prUrl ? (
          <a href={prUrl} target="_blank" rel="noreferrer">
            pr {item.pr}
          </a>
        ) : (
          `pr ${item.pr}`
        )}
      </span>
      <span className="w-24 flex-none text-right">
        <Explain kind="touches" className={`text-12 ${item.touches ? "text-text" : "text-muted"}`} data-chip="touches">{plural(item.touches, "touch", "touches")}</Explain>
      </span>
      <span className="w-28 flex-none text-right max-md:hidden">
        <Explain kind="tokens" facts={used ? [`cache ${tokens(item.cacheRead)} read · ${tokens(item.cacheWrite)} written`] : []} className="text-12 text-muted" data-chip="tokens">
          {used ? `${tokens(item.input)} in · ${tokens(item.output)} out` : "no tokens"}
        </Explain>
      </span>
      <span className="w-20 flex-none text-right max-md:hidden">
        {item.auto ? (
          <Explain kind="merged:auto" className="text-11 text-muted" data-chip="auto-merge">
            auto-merge
          </Explain>
        ) : null}
      </span>
      {item.deploy && (
        <span className="w-36 flex-none truncate text-right text-11 max-md:hidden" data-deploy={item.deploy.state}>
          {item.deploy.url ? (
            <a href={item.deploy.url} target="_blank" rel="noreferrer" className={`no-underline hover:underline ${deployClass(item.deploy.state)}`} title="the deploy run">
              {item.deploy.words}
            </a>
          ) : (
            <span className={deployClass(item.deploy.state)}>{item.deploy.words}</span>
          )}
        </span>
      )}
      <span className="w-20 flex-none whitespace-nowrap text-right text-11 text-muted max-md:hidden" title="merged">
        <Ago ts={item.merged_at} now={now} /> ago
      </span>
      {item.reverts ? (
        <span className="flex-none text-11 text-warning">{`revert of #${item.reverts}`}</span>
      ) : item.reverted_by ? (
        <span className="flex-none text-11 text-warning">{`reverted in #${item.reverted_by}`}</span>
      ) : (
        onError && <RevertButton project={item.project} pr={item.pr} onError={onError} />
      )}
    </div>
  );
}

/** A deploy's state in its colour: live in merged green, failed in `--danger`, the rest muted. */
const deployClass = (state: Deploy["state"]) => (state === "live" ? "text-stage-merged" : state === "failed" ? "text-danger" : "text-muted");

/** A span of ms as a tile reads it: `40 s`, `12 min`, `2 h 5 min`. */
function spanText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** How many merged pull requests a page shows; "older" shows the next as many. */
export const DONE_PAGE = 50;

/** The merged pull requests a page at a time, newest first, as History reads its issues: the first page, then "older". */
export function MergedList({ prs, onError }: { prs: MergedPr[]; onError?(e: string): void }) {
  const [pages, setPages] = useState(1);
  const shown = prs.slice(0, pages * DONE_PAGE);
  return (
    <>
      {shown.map((item) => (
        <MergedRow key={`${item.pr}`} item={item} onError={onError} />
      ))}
      {shown.length < prs.length && (
        <div className="flex justify-center p-3">
          <Button variant="ghost" onClick={() => setPages((n) => n + 1)}>
            older
          </Button>
        </div>
      )}
    </>
  );
}

/** What got merged: the counts and the numbers per merged pull request on top, the merged pull requests below. */
export function Done({ project, tick, onError }: { project: string; tick: number; onError(e: string): void }) {
  const [view, setView] = useState<DoneView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    get<DoneView>(scoped("/done", project))
      .then((v) => alive && (setView(v), setFailed(null)))
      .catch((e: Error) => alive && setFailed(e.message));
    return () => {
      alive = false;
    };
  }, [project, tick]);

  if (!view) return failed ? <Empty title="done could not be read" hint={failed} /> : <div className="p-6 text-muted">loading</div>;
  const prs = view.pullRequests;
  // A window longer than the project's life repeats a shorter one: the first that holds it all says so, the rest are left out.
  const shown = <T extends { days: number }>(stats: T[], tile: (s: T, label: string) => ReactNode) =>
    windows(stats.map((s) => s.days), view.since, view.now).map((w) => tile(stats.find((s) => s.days === w.days)!, w.label));
  const merged = [
    { days: 1, n: view.merged.day, auto: view.auto.day },
    { days: 7, n: view.merged.week, auto: view.auto.week },
  ];

  return (
    <div className="h-full min-h-0 overflow-auto">
      <p className="measure px-page pt-3 pb-3 text-12 text-muted" data-define="touch">
        {TOUCH} · tokens: {TOKENS}
      </p>
      <Section title="merged">
        <div className="flex gap-px border-b border-border bg-border">
          {shown(merged, (m, label) => <Tile key={m.days} label={label} value={String(m.n)} on={m.n > 0} hue={stageHue("merged")} means={MERGED} detail={mergedDetail(m.n, m.auto)} />)}
          {view.liveMedian !== null && <Tile label="merge to live" value={spanText(view.liveMedian)} on hue={stageHue("merged")} means="the median time from a merge to the deploy that took it live, over the last week's merges" detail="median, last 7 days" />}
        </div>
      </Section>
      <Section title="your touches per merged pull request">
        <div className="flex gap-px border-b border-border bg-border">{shown(view.touches, touchTile)}</div>
      </Section>
      <Section title="tokens per merged pull request">
        <div className="flex gap-px border-b border-border bg-border">{shown(view.tokens, tokenTile)}</div>
      </Section>
      <Section title={prs.length ? `merged pull requests · ${prs.length}` : "merged pull requests"}>
        {prs.length ? (
          <MergedList key={project} prs={prs} onError={onError} />
        ) : (
          <Empty title="nothing merged yet" hint="when a pull request from a run is merged, it shows up here with its issue, how often you had to step in for it and the tokens it used. fewer touches is better." docs="the-board" />
        )}
      </Section>
    </div>
  );
}
