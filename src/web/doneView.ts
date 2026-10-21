// Done's rows, pure (SPEC "Done"): what got merged, by day, newest first, from each project's `GET /api/p/:project/done`,
// and, behind the filter, the issues that ended without a merge (failed or stopped), from History's runs.
import type { Deploy, FinishedRun, MergedPr, Run } from "./api.ts";
import { issueRef } from "../core/outcome.ts";
import { historyIssues } from "./history.ts";

export type DoneWindow = "today" | "week" | "month";
export const DONE_WINDOWS: Array<{ key: DoneWindow; label: string }> = [
  { key: "today", label: "Today" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];

/** A line on Done: a merged pull request, or an issue whose last run failed or was stopped. */
export interface DoneRow {
  kind: "merged" | "failed" | "stopped";
  project: string;
  issue: string;
  title: string;
  /** The issue's address in its tracker. */
  url: string;
  pr: number | null;
  /** When it merged, or when its last run ended. */
  at: number;
  /** Merged by the daemon on its own. */
  auto: boolean;
  deploy: Deploy | null;
  /** The revert pull request opened for it, when the owner reverted it. */
  revertedBy: number | null;
}

const DAY = 86_400_000;

/** The local midnight starting the day `ts` falls in. */
export function dayStart(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Where a window starts: today since midnight, the week the last seven days, the month the last thirty, by calendar day. */
export function windowStart(w: DoneWindow, now: number): number {
  const today = dayStart(now);
  if (w === "today") return today;
  // Back by calendar days through midnight, so a change of clock (summer time) never shifts the edge by an hour.
  const d = new Date(today);
  d.setDate(d.getDate() - (w === "week" ? 6 : 29));
  return d.getTime();
}

/** The merged pull requests of a project as rows. */
export function mergedRows(prs: MergedPr[]): DoneRow[] {
  return prs.map((p) => ({ kind: "merged", project: p.project, issue: String(p.issue), title: p.title, url: p.url, pr: p.pr, at: p.merged_at, auto: !!p.auto, deploy: p.deploy ?? null, revertedBy: p.reverted_by ?? null }));
}

/** The issues of a project's History page that ended failed or stopped (never merged, nothing at work on them now) as rows. */
export function endedRows(project: string, runs: FinishedRun[], live: Run[]): DoneRow[] {
  const out: DoneRow[] = [];
  for (const h of historyIssues(runs, live, { role: null, state: null })) {
    if (h.state !== "failed" && h.state !== "stopped") continue;
    const last = h.runs[h.runs.length - 1];
    out.push({ kind: h.state, project, issue: h.issue, title: h.title, url: last?.url ?? "", pr: h.pr, at: h.at, auto: false, deploy: null, revertedBy: null });
  }
  return out;
}

/** Whether a row matches the search: its ref (`#12`, `12`, `ENG-4`) or words of its title. */
export function rowMatches(row: Pick<DoneRow, "issue" | "title">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const ref = issueRef(row.issue).toLowerCase();
  return ref === q || row.issue.toLowerCase() === q || ref.includes(q) || row.title.toLowerCase().includes(q);
}

/** The rows in the window and the search, newest first. Ended rows only with `ended`. */
export function doneRows(rows: DoneRow[], o: { window: DoneWindow; now: number; query: string; ended: boolean }): DoneRow[] {
  const from = windowStart(o.window, o.now);
  return rows.filter((r) => r.at >= from && (o.ended || r.kind === "merged") && rowMatches(r, o.query)).sort((a, b) => b.at - a.at);
}

/** A day's heading: `Today`, `Yesterday`, else `Tue 20 Oct`. */
export function dayLabel(ts: number, now: number): string {
  const day = dayStart(ts);
  const today = dayStart(now);
  if (day === today) return "Today";
  if (day === dayStart(today - DAY / 2)) return "Yesterday";
  const d = new Date(ts);
  const weekday = d.toLocaleDateString("en-GB", { weekday: "short" });
  const month = d.toLocaleDateString("en-GB", { month: "short" });
  return `${weekday} ${d.getDate()} ${month}`;
}

export interface DayGroup {
  key: number;
  label: string;
  rows: DoneRow[];
}

/** Rows (newest first) grouped by the day they fall in, newest day first. */
export function dayGroups(rows: DoneRow[], now: number): DayGroup[] {
  const out: DayGroup[] = [];
  for (const r of rows) {
    const key = dayStart(r.at);
    let g = out[out.length - 1];
    if (!g || g.key !== key) out.push((g = { key, label: dayLabel(r.at, now), rows: [] }));
    g.rows.push(r);
  }
  return out;
}

/** A span the way the summary says it: `40 s`, `38 min`, `2 h 5 min`. */
export function spanWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** The median from merge to live over the merged rows that went live; null when none did. */
export function liveMedianOf(rows: DoneRow[]): number | null {
  const spans = rows.filter((r) => r.kind === "merged" && r.deploy?.state === "live" && r.deploy.liveAt !== null).map((r) => r.deploy!.liveAt! - r.at).sort((a, b) => a - b);
  if (!spans.length) return null;
  const mid = Math.floor(spans.length / 2);
  return spans.length % 2 ? spans[mid]! : Math.round((spans[mid - 1]! + spans[mid]!) / 2);
}

const WINDOW_WORDS: Record<DoneWindow, string> = { today: "today", week: "this week", month: "this month" };

/** The summary's parts: `31 merged today`, `27 on their own`, `median 38 min from merge to live`; a part the rows cannot give is left out. */
export function summaryParts(rows: DoneRow[], window: DoneWindow): Array<{ n: string; words: string }> {
  const merged = rows.filter((r) => r.kind === "merged");
  if (!merged.length) return [{ n: "", words: `Nothing merged ${WINDOW_WORDS[window]}` }];
  const parts = [{ n: String(merged.length), words: `merged ${WINDOW_WORDS[window]}` }];
  const auto = merged.filter((r) => r.auto).length;
  if (auto) parts.push({ n: String(auto), words: "on their own" });
  const median = liveMedianOf(merged);
  if (median !== null) parts.push({ n: spanWords(median), words: "from merge to live" });
  return parts;
}

/** The summary as one line of text. */
export function summaryText(rows: DoneRow[], window: DoneWindow): string {
  return summaryParts(rows, window)
    .map((p) => (p.words === "from merge to live" ? `median ${p.n} ${p.words}` : p.n ? `${p.n} ${p.words}` : p.words))
    .join(" · ");
}

/** A deploy's state in words and tone: `live` muted, `deploying` in the accent, `deploy failed` in danger; nothing while it waits. */
export function deployOf(deploy: Deploy | null): { words: string; tone: "muted" | "accent" | "danger" } | null {
  if (!deploy) return null;
  if (deploy.state === "live") return { words: "live", tone: "muted" };
  if (deploy.state === "deploying") return { words: "deploying", tone: "accent" };
  if (deploy.state === "failed") return { words: "deploy failed", tone: "danger" };
  return null;
}

/** The pull request's address: next to the issue's on GitHub, else on the project's repository there (the code host is GitHub). */
export function prUrl(project: string, issueUrl: string, pr: number): string {
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+$/.test(issueUrl)) return issueUrl.replace(/\/issues\/\d+$/, `/pull/${pr}`);
  return `https://github.com/${project}/pull/${pr}`;
}

/**
 * A description's first sentence, on one line: what the row says changed. A heading the description opens with
 * (`What.`, `Done when.`: a sentence of under four words) is skipped. Empty for nothing worth saying.
 */
export function firstSentence(text: string, max = 160): string {
  let flat = text.replace(/\s+/g, " ").trim();
  for (;;) {
    if (!flat) return "";
    const m = /^(.+?[.!?:])(\s|$)/.exec(flat);
    const s = m ? m[1]! : flat;
    if (s.split(" ").length < 4) {
      flat = flat.slice(s.length).trim();
      continue;
    }
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
  }
}
