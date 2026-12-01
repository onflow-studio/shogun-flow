// The issue hover card (SPEC "Everywhere"): resting the pointer on an issue reference anywhere on the board shows, after
// ~280ms, a small card with its title, where it stands, a short description and a link to its tracker. The card's data
// comes from `GET /api/p/:project/issues/:issue/card`, fetched on the first hover and kept for the page's life, so an
// issue that is not on the board (closed, another project's parent) still shows its title and state. A pull request
// reference (`PR #12`) shows a pull request card from `GET /api/p/:project/pr/:pr`.
//
// What the other views use:
// - `<IssueRef project issue />` (or `pr`): the mono reference with a dotted underline, hoverable.
// - `withRefs(text, project)` / `<RefText text project />`: plain text with its references made hoverable: Linear keys
//   anywhere (when the board has seen that key's prefix), `#123` and `PR #123` only where the project is known.
// - `refOfCode(text, project)`: an inline code span that is just a reference, for the markdown renderer.
// - `learnIssues(project, ids)`: tells the hover which project a Linear prefix belongs to.
// - `<HoverCardHost />` is mounted once by the shell (App.tsx); `setHoverRuns(runs)` tells it which agents are at work.

import { type CSSProperties, type FocusEvent, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { StageKey } from "../pipeline.ts";
import { get, issueRef, projectIndex, type Run } from "./api.ts";
import { HUES } from "./ui.tsx";

// ---- what is known about issues ----

/** The card endpoint's answer. */
export interface IssueCardData {
  project: string;
  issue: string;
  title: string;
  url: string;
  /** `open`, `closed`, or the tracker's own state name (Linear's); null when the tracker did not answer. */
  state: string | null;
  labels: string[];
  /** Its description made plain and cut: the hover card's few lines. */
  summary: string;
  /** Its description whole, as markdown (cut only past 64 KB): the Inbox's and Now's issue panel's text. */
  body: string;
  /** Its line on the project's timeline, when it is in motion there. */
  line: { line: string; now: string; stage: StageKey | "stopped"; pr: number | null; page: string } | null;
}

/** The pull request endpoint's answer, as much of it as the card reads. */
export interface PrCardData {
  pr: { number: number; url: string; state: "open" | "merged" | "closed"; checks: "green" | "red" | "pending" | "none"; mergeable: boolean | null } | null;
  runs: Array<{ issue: string; title: string; role: string }>;
}

const LINEAR_KEY = /^([A-Z][A-Z0-9]{1,9})-(\d+)$/;

/** Which project each Linear prefix belongs to, learnt from every issue the board shows. */
const prefixes = new Map<string, string>();

/** Notes the issues of a project, so a Linear key in text finds its project by its prefix. */
export function learnIssues(project: string, ids: Iterable<string>): void {
  for (const id of ids) {
    const m = LINEAR_KEY.exec(id);
    if (m && !prefixes.has(m[1]!)) prefixes.set(m[1]!, project);
  }
}

/** The project a Linear key belongs to by its prefix, or null when the board has not seen that prefix. */
export function projectOfKey(key: string): string | null {
  const m = LINEAR_KEY.exec(key);
  return m ? (prefixes.get(m[1]!) ?? null) : null;
}

/** Forgets every prefix learnt: for tests. */
export function forgetPrefixes(): void {
  prefixes.clear();
}

const cards = new Map<string, Promise<IssueCardData | PrCardData | null>>();
const resolved = new Map<string, IssueCardData | PrCardData | null>();

const keyOf = (project: string, issue: string, pr: boolean) => `${project}|${pr ? "pr-" : ""}${issue}`;

/** An issue's (or pull request's) card, fetched once and kept; null when the tracker has no such issue. */
export function fetchCard(project: string, issue: string, pr = false): Promise<IssueCardData | PrCardData | null> {
  const k = keyOf(project, issue, pr);
  let p = cards.get(k);
  if (!p) {
    const path = pr ? `/api/p/${encodeURIComponent(project)}/pr/${encodeURIComponent(issue)}` : `/api/p/${encodeURIComponent(project)}/issues/${encodeURIComponent(issue)}/card`;
    p = get<IssueCardData | PrCardData>(path)
      .then((x) => x)
      .catch(() => null)
      .then((x) => (resolved.set(k, x), x));
    cards.set(k, p);
  }
  return p;
}

// ---- references in text ----

/** One piece of a text: words as they are, or a reference to make hoverable. */
export type RefSegment = string | { text: string; project: string; issue: string; pr: boolean };

/**
 * A text cut into words and references: Linear keys anywhere whose prefix belongs to a known project (`prefixOf`), and,
 * where `project` is known, `#123` (an issue) and `PR #123` (a pull request). Nothing inside a word or a URL's fragment.
 */
export function refSegments(text: string, project: string | null, prefixOf: (key: string) => string | null = projectOfKey): RefSegment[] {
  const out: RefSegment[] = [];
  const re = /(^|[^\w/&#-])(?:(PR\s?)?#(\d+)\b|([A-Z][A-Z0-9]{1,9}-\d+)\b)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const at = m.index + m[1]!.length;
    let seg: RefSegment | null = null;
    if (m[4]) {
      const owner = prefixOf(m[4]) ?? null;
      if (owner) seg = { text: m[4], project: owner, issue: m[4], pr: false };
    } else if (project && m[3]) {
      seg = { text: text.slice(at, m.index + m[0].length), project, issue: m[3], pr: !!m[2] };
    }
    if (!seg) continue;
    if (at > last) out.push(text.slice(last, at));
    out.push(seg);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out.length ? out : [text];
}

/** An inline code span that is a reference and nothing else (`SKL-12`, `#42`, `PR #7`), else null. Code blocks never are. */
export function refOfCode(text: string, project: string | null, prefixOf: (key: string) => string | null = projectOfKey): Exclude<RefSegment, string> | null {
  const segs = refSegments(text.trim(), project, prefixOf);
  return segs.length === 1 && typeof segs[0] !== "string" ? segs[0]! : null;
}

/** A text with its references made hoverable, as React nodes. */
export function withRefs(text: string, project: string | null): ReactNode[] {
  return refSegments(text, project).map((s, i) => (typeof s === "string" ? s : <IssueRef key={i} project={s.project} issue={s.issue} pr={s.pr} label={s.text} />));
}

/** A text with its references made hoverable. */
export function RefText({ text, project }: { text: string; project: string | null }) {
  return <>{withRefs(text, project)}</>;
}

// ---- the reference ----

interface Target {
  el: HTMLElement;
  project: string;
  issue: string;
  pr: boolean;
}

let target: Target | null = null;
let showTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** How long the pointer rests on a reference before its card shows. */
export const HOVER_MS = 280;

function arm(t: Target): void {
  clearTimeout(hideTimer);
  if (target?.el === t.el) return;
  clearTimeout(showTimer);
  void fetchCard(t.project, t.issue, t.pr);
  showTimer = setTimeout(() => {
    target = t;
    emit();
  }, HOVER_MS);
}

function disarm(): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    target = null;
    emit();
  }, 120);
}

/**
 * An issue reference: `#42` or `SKL-12` in the mono face with a dotted underline (`PR #7` with `pr`), its card shown
 * after resting on it. `label` replaces the words shown; `className` adds to `issue-ref`.
 */
export function IssueRef({ project, issue, pr = false, label, className = "" }: { project: string; issue: string | number; pr?: boolean; label?: ReactNode; className?: string }) {
  const id = String(issue);
  useEffect(() => learnIssues(project, [id]), [project, id]);
  const on = (e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => arm({ el: e.currentTarget, project, issue: id, pr });
  return (
    <span className={`issue-ref ${className}`} data-issue={keyOf(project, id, pr)} onMouseEnter={on} onMouseLeave={disarm} onFocus={on} onBlur={disarm}>
      {label ?? (pr ? `PR #${id}` : issueRef(id))}
    </span>
  );
}

// ---- the card ----

/** Each stage's name on the card, as the board's columns say it. */
export const STAGE_WORDS: Record<StageKey | "stopped", string> = { planning: "Writing up", waiting: "Queued", building: "Building", reviewing: "Review", ready: "To merge", merged: "Merged", live: "Live", stopped: "Stopped" };

/** Runs at work, so the card says which agent is on an issue. */
let liveRuns: Run[] = [];
export function setHoverRuns(runs: Run[]): void {
  liveRuns = runs;
}

/** Where an issue stands, in the card's words: its stage and hue, and the agent on it or what it is doing. */
export function hoverStatus(card: IssueCardData, runs: Run[] = liveRuns): { name: string; hue: string; extra: string | null } {
  const run = runs.find((r) => r.project === card.project && r.issue === card.issue && r.status !== "idle");
  const done = card.line?.stage === "merged" || card.line?.stage === "live";
  if (card.line && !done && card.state !== "closed") {
    const stage = card.line.stage;
    const hue = stage === "stopped" ? "var(--color-warning)" : `var(--color-stage-${stage})`;
    return { name: STAGE_WORDS[stage], hue, extra: run ? `${run.role.replace(/-/g, " ")} on it` : card.line.now || null };
  }
  if (done) return { name: STAGE_WORDS[card.line!.stage], hue: `var(--color-stage-${card.line!.stage})`, extra: null };
  if (card.state === "closed") return { name: "Closed", hue: "var(--color-dim)", extra: null };
  return { name: "Backlog", hue: "var(--color-dim)", extra: card.state && card.state !== "open" ? card.state : "nobody committed" };
}

const isPr = (x: IssueCardData | PrCardData): x is PrCardData => "runs" in x && !("title" in x);
const where = (url: string) => (/linear\.app/.test(url) ? "Linear" : "GitHub");
const shortName = (project: string) => project.slice(project.indexOf("/") + 1);

function CardBody({ t, data }: { t: Target; data: IssueCardData | PrCardData | null | undefined }) {
  const ref = t.pr ? `PR #${t.issue}` : issueRef(t.issue);
  const head = (
    <div className="hc-meta">
      <span className="mono">{ref}</span>
      <span aria-hidden="true">·</span>
      <span className="hc-sq" aria-hidden="true" style={{ background: HUES[projectIndex(t.project) % HUES.length] }} />
      <span>{shortName(t.project)}</span>
    </div>
  );
  if (data === undefined) return <>{head}<div className="hc-status">Loading…</div></>;
  if (data === null) return <>{head}<div className="hc-status">The tracker did not answer for this one.</div></>;
  if (isPr(data)) {
    const pr = data.pr;
    const hue = pr?.state === "merged" ? "var(--color-stage-merged)" : pr?.state === "closed" ? "var(--color-dim)" : "var(--color-info)";
    const state = pr ? (pr.state === "open" ? "Open" : pr.state === "merged" ? "Merged" : "Closed") : "Unknown";
    const checks = pr && pr.state === "open" ? { green: "checks green", red: "checks red", pending: "checks running", none: "no checks" }[pr.checks] : null;
    const url = pr?.url ?? `https://github.com/${t.project}/pull/${t.issue}`;
    return (
      <>
        {head}
        <div className="hc-title">{data.runs[0]?.title ?? `Pull request #${t.issue}`}</div>
        <div className="hc-status">
          <span className="hc-stage"><i style={{ background: hue }} />{state}</span>
          {checks && <span>· {checks}</span>}
        </div>
        <a className="hc-link" href={url} target="_blank" rel="noopener noreferrer">Open the pull request ↗</a>
      </>
    );
  }
  const st = hoverStatus(data);
  const summary = data.summary.replace(/^(What|Goal)\.\s*/, "");
  return (
    <>
      {head}
      <div className="hc-title">{data.title.replace(/^\[[^\]]+\]\s*/, "")}</div>
      <div className="hc-status">
        <span className="hc-stage"><i style={{ background: st.hue }} />{st.name}</span>
        {st.extra && <span>· {st.extra}</span>}
      </div>
      {summary && <div className="hc-desc">{summary}</div>}
      {data.url && <a className="hc-link" href={data.url} target="_blank" rel="noopener noreferrer">Open in {where(data.url)} ↗</a>}
    </>
  );
}

/** The one hover card on the page: mounted once by the shell. */
export function HoverCardHost() {
  const t = useSyncExternalStore(subscribe, () => target);
  const box = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<IssueCardData | PrCardData | null | undefined>(undefined);
  const [pos, setPos] = useState<CSSProperties>({ top: -9999, left: -9999 });
  useEffect(() => {
    if (!t) return;
    const k = keyOf(t.project, t.issue, t.pr);
    setData(resolved.has(k) ? resolved.get(k) : undefined);
    let alive = true;
    void fetchCard(t.project, t.issue, t.pr).then((x) => alive && setData(x));
    return () => void (alive = false);
  }, [t]);
  useLayoutEffect(() => {
    if (!t || !box.current) return;
    if (!t.el.isConnected) return void (target = null);
    const r = t.el.getBoundingClientRect();
    const h = box.current.offsetHeight;
    const top = r.bottom + 8 + h > innerHeight ? Math.max(8, r.top - h - 8) : r.bottom + 8;
    setPos({ top, left: Math.min(innerWidth - 348, Math.max(8, r.left - 8)) });
  }, [t, data]);
  useEffect(() => {
    if (!t) return;
    const away = () => {
      target = null;
      emit();
    };
    window.addEventListener("scroll", away, true);
    window.addEventListener("hashchange", away);
    return () => {
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("hashchange", away);
    };
  }, [t]);
  if (!t) return null;
  return createPortal(
    <div ref={box} className="hover-card normal-case" role="tooltip" style={pos} onMouseEnter={() => clearTimeout(hideTimer)} onMouseLeave={disarm}>
      <CardBody t={t} data={data} />
    </div>,
    document.body,
  );
}
