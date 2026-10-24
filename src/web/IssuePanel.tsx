// The issue panel (SPEC "Now"): read-only, a 480px drawer from the right (full screen on a phone) that a click on an
// issue opens, on Now and on Done. Escape, the close button or a click on the scrim closes it. No actions: what the
// owner can do lives in the inbox, and the needs-you box links there.
//
// It reads, for its one issue: the card endpoint (title, labels, the whole description as markdown, url), the project's pipeline (its stage,
// its run, what it waits for), the project's state (its live runs and open cards, with the agent's message in full)
// and the timeline (the steps with times).

import "./now.css";
import { Fragment, type JSX, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { span } from "../core/clock.ts";
import { get, type PipelineItem, type PipelineView, type State, type TimelineItem, type TimelineView } from "./api.ts";
import { ProjectTag, RoleChip, splitArea } from "./cards.tsx";
import { fetchCard, type IssueCardData, IssueRef, RefText } from "./IssueHover.tsx";
import { Markdown } from "./Markdown.tsx";
import { COLUMNS, type ColumnKey, inboxButton, type NowState, panelSteps, shownLabels, stateOf, trackAt } from "./now.ts";
import { boardHref } from "./route.ts";

interface PanelData {
  card: IssueCardData | null;
  item: PipelineItem | null;
  stage: string | null;
  state: NowState | null;
  timeline: TimelineItem | null;
}

const enc = encodeURIComponent;

async function readPanel(project: string, issue: string, signal: AbortSignal): Promise<PanelData> {
  const p = `/api/p/${enc(project)}`;
  const [card, pipeline, st, timeline] = await Promise.all([
    fetchCard(project, issue).then((x) => (x && "title" in x ? x : null)),
    get<PipelineView>(`${p}/pipeline`, signal).catch(() => null),
    get<State>(`${p}/state`, signal).catch(() => null),
    get<TimelineView>(`${p}/timeline`, signal).catch(() => null),
  ]);
  const stage = pipeline?.stages.find((s) => s.items.some((x) => x.issue === issue)) ?? null;
  const item = stage?.items.find((x) => x.issue === issue) ?? null;
  const line = timeline?.days.flatMap((d) => d.items).find((x) => x.issue === issue) ?? null;
  const key = (stage?.key ?? null) as ColumnKey | null;
  const state = item ? stateOf(project, item, key === ("merged" as string) || key === ("live" as string) ? null : key, st?.runs ?? [], st?.cards ?? []) : null;
  return { card, item, stage: stage?.key ?? line?.stage ?? card?.line?.stage ?? null, state, timeline: line };
}

const where = (url: string) => (/linear\.app/.test(url) ? "Linear" : "GitHub");

/** The read-only issue panel. `tick` (optional) reads it again when the board's data moves. */
export function IssuePanel({ project, issue, onClose, tick }: { project: string; issue: string; onClose(): void; tick?: number }): JSX.Element {
  const [data, setData] = useState<PanelData | null>(null);
  const [failed, setFailed] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const c = new AbortController();
    readPanel(project, issue, c.signal)
      .then((d) => !c.signal.aborted && (setData(d), setFailed(false)))
      .catch(() => !c.signal.aborted && setFailed(true));
    return () => c.abort();
  }, [project, issue, tick]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      before?.focus?.();
    };
  }, []);

  const title = data?.card?.title ?? data?.item?.title ?? data?.timeline?.title ?? "";
  const { area, title: words } = splitArea(title);
  const labels = shownLabels([...(area ? [area] : []), ...(data?.card?.labels ?? [])]);
  const at = data?.stage === "merged" || data?.stage === "live" ? COLUMNS.length : trackAt(data?.stage);
  const st = data?.state;
  const pr = data?.item?.pr ?? data?.timeline?.pr ?? data?.card?.line?.pr ?? null;
  const url = data?.card?.url || data?.item?.url || data?.timeline?.url || "";
  const { steps, earlier } = panelSteps(data?.timeline?.steps ?? []);
  const description = data?.card?.body || (data?.card?.summary ?? "").replace(/^(What|Goal)\.\s*/, "");
  const message = st?.card ? [st.card.question, st.card.detail].filter(Boolean).join("\n\n") : "";
  const now = Date.now();

  return createPortal(
    <>
      <div className="ip-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="ip-drawer normal-case" role="dialog" aria-modal="true" aria-label={words || `issue ${issue}`}>
        <button ref={closeRef} type="button" className="ip-close" onClick={onClose} aria-label="Close">
          ✕
        </button>
        <div className="ip-body">
          <div className="ip-head">
            <div className="ip-meta">
              <IssueRef project={project} issue={issue} />
              <span aria-hidden="true">·</span>
              <ProjectTag project={project} />
            </div>
            <h2>{words || (data ? `Issue ${issue}` : "")}</h2>
            {labels.length > 0 && (
              <div className="ip-labels">
                {labels.map((l) => (
                  <span key={l} className="ip-label">
                    {l}
                  </span>
                ))}
              </div>
            )}
          </div>
          {!data && !failed && <p className="ip-quiet">Loading…</p>}
          {failed && <p className="ip-quiet">The board could not read this issue.</p>}
          {data && (
            <>
              <ol className="ip-track" aria-label="where it stands">
                {COLUMNS.map((c, n) => (
                  <li key={c.key} data-at={n < at ? "done" : n === at ? "now" : undefined} aria-current={n === at ? "step" : undefined}>
                    {c.name}
                  </li>
                ))}
              </ol>
              {st?.card ? (
                <div className="ip-box ip-needs">
                  {st.role && <RoleChip role={st.role} doing="paused, waits for you" />}
                  <Markdown text={message} project={project} className="ip-q" />
                  <a className="ip-btn" href={`#/inbox/${st.card.id}`}>
                    {inboxButton(st.verb ?? "")}
                  </a>
                </div>
              ) : st?.live ? (
                <div className="issue-card ip-agent" data-live>
                  <RoleChip role={st.live.role} doing={st.doing ?? undefined} />
                </div>
              ) : null}
              {st?.after && (
                <section>
                  <h3>Waits for</h3>
                  <div className="ip-what">
                    {st.after.map((id, i) => (
                      <Fragment key={id}>
                        {i > 0 && ", "}
                        <IssueRef project={project} issue={id} />
                      </Fragment>
                    ))}{" "}
                    to merge first
                  </div>
                </section>
              )}
              {st?.hold && (
                <section>
                  <h3>Waits for</h3>
                  <div className="ip-what">
                    <RefText text={st.hold} project={project} />
                  </div>
                </section>
              )}
              {description && (
                <section>
                  <h3>What it's for</h3>
                  <Markdown text={description} project={project} className="ip-what" />
                </section>
              )}
              {steps.length > 0 && (
                <section>
                  <h3>
                    So far{earlier > 0 && <span className="ip-earlier"> · {earlier} earlier {earlier === 1 ? "step" : "steps"}</span>}
                  </h3>
                  <ul className="ip-steps">
                    {steps.map((s, n) => (
                      <li key={n} data-latest={n === steps.length - 1 || undefined}>
                        <span>
                          <RefText text={s.text.length > 90 ? `${s.text.slice(0, 90)}…` : s.text} project={project} />
                        </span>
                        <span className="t">{s.at ? span(now - s.at) : ""}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
        {(url || pr != null) && (
          <div className="ip-foot">
            {url && (
              <a href={url} target="_blank" rel="noopener noreferrer">
                Open in {where(url)} ↗
              </a>
            )}
            {pr != null && (
              <a href={`https://github.com/${project}/pull/${pr}`} target="_blank" rel="noopener noreferrer">
                PR #{pr} ↗
              </a>
            )}
          </div>
        )}
      </aside>
    </>,
    document.body,
  );
}

/** Where a click on an issue goes when the panel is not at hand: Now, filtered to its project, with it open. */
export function issueHref(project: string, issue: string): string {
  return boardHref("now", project, issue);
}
