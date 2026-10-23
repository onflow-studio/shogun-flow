import { useEffect, useState } from "react";
import { get, issueRef, type LineItem, type MergeItem, type MergeQueue, post, scoped } from "./api.ts";
import { stageHue } from "./hues.ts";
import { checksKind, conflictsKind, reviewFacts, reviewKind } from "./chips.ts";
import { Explain } from "./Explain.tsx";
import { Ago, Button, Empty, Pill, RoleSquare, roleHue, Section } from "./ui.tsx";

/** The checks as a pill in their colour: green, red, or pending with a moving border. */
type Tone = { label: string; hue: string; moving?: boolean };
export const CHECKS: Record<string, Tone> = {
  green: { label: "checks green", hue: stageHue("merged") },
  red: { label: "checks red", hue: "var(--color-danger)" },
  pending: { label: "checks pending", hue: "var(--color-info)", moving: true },
  none: { label: "no checks", hue: "var(--color-warning)" },
};

/**
 * The review in one chip: re-read pending after an update, passed (and kept through an update with
 * the base, or changed since), asking for changes, or none.
 */
export function reviewLabel(review: MergeItem["review"]): string {
  if (review.reread) return "reviewed · read again after the update";
  if (review.verdict === "changes") return "reviewer asks for changes";
  if (review.verdict === "none") return "not reviewed";
  if (review.updated) return `reviewed · updated to ${review.updated} since`;
  if (review.changed) return `reviewed · then ${review.changed}`;
  return "reviewed: ok";
}

/** What the owner's click merges past that auto-merge would wait on; null when nothing. A revert is never reviewed: its merge is the owner's by design. */
export function overrides(item: Pick<MergeItem, "held" | "review" | "reverts">): string | null {
  const past = [
    item.held && "it's held",
    item.review.verdict === "none" && item.reverts === null && "it's not reviewed",
    item.review.verdict === "changes" && "the reviewer asks for changes",
  ].filter((s): s is string => !!s);
  return past.length ? `your click merges it though ${past.join(" and ")}` : null;
}

/** One pull request: what it is, what stands between it and a merge, and the button. */
export function PrRow({ item, method, holdLabel, now, reviewerIndex, onMerged, onError }: { item: MergeItem; method: string; holdLabel: string; now?: number; reviewerIndex: number; onMerged(): void; onError(e: string): void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const checks: Tone = item.noChecks ? { label: item.noChecks, hue: "var(--color-warning)" } : item.checks ? CHECKS[item.checks]! : { label: "checks unknown", hue: "var(--color-muted)" };
  const reviewed = item.review.verdict !== "none";
  const review = reviewLabel(item.review);
  const conflicts = item.mergeable === false ? { label: "conflicts", tone: "text-warning" } : item.mergeable ? { label: "no conflicts", tone: "text-accent" } : { label: "conflicts unknown", tone: "text-muted" };
  const merge = () => {
    setConfirm(false);
    setBusy(true);
    post(scoped(`/merge/${item.pr}`))
      .then(onMerged)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="border-b border-border px-page py-2">
      <div className="flex min-h-8 items-center gap-3">
        <span className="min-w-12 flex-none text-muted">{issueRef(item.issue)}</span>
        <a className="verbatim min-w-0 flex-1 truncate font-medium no-underline" href={item.url} target="_blank" rel="noreferrer" title={item.title}>
          {item.title}
        </a>
        {item.prUrl ? (
          <a className="flex-none text-12 text-muted" href={item.prUrl} target="_blank" rel="noreferrer">
            pr {item.pr}
          </a>
        ) : (
          <span className="flex-none text-12 text-muted">pr {item.pr}</span>
        )}
        <span className="w-16 flex-none text-right text-11 text-muted max-md:hidden" title="handed over">
          <Ago ts={item.at} now={now} /> ago
        </span>
        {item.refused ? (
          <Button disabled title={`cannot merge: ${item.refused}`}>
            merge
          </Button>
        ) : item.queued ? (
          <Button disabled title={item.doing ?? undefined}>
            queued
          </Button>
        ) : confirm ? (
          <>
            <Button variant="primary" onClick={merge}>
              {`merge it (${method})`}
            </Button>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              not yet
            </Button>
          </>
        ) : (
          <Button className={busy ? "" : "btn-flow"} disabled={busy} onClick={() => setConfirm(true)}>
            {busy ? "merging" : "merge"}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-15 text-12 max-md:pl-0">
        <Explain kind={reviewKind(item.review)} facts={reviewFacts(item.review)} className={`flex items-center gap-2 ${reviewed ? "" : "text-muted"}`} style={reviewed ? { color: roleHue(reviewerIndex) } : undefined} data-review={item.review.verdict}>
          {reviewed && <RoleSquare index={reviewerIndex} />}
          {review}
        </Explain>
        <Pill hue={checks.hue} moving={checks.moving} kind={checksKind(item.checks)}>
          {checks.label}
        </Pill>
        <Explain kind={conflictsKind(item.mergeable)} className={conflicts.tone}>{conflicts.label}</Explain>
        {item.reverts && <Explain kind="revert" className="text-warning" data-revert={String(item.reverts)}>{`revert of #${item.reverts}`}</Explain>}
        {item.draft && <Explain kind="draft" className="text-warning">draft</Explain>}
        {item.held && <Explain kind="hold-label" className="text-warning">{`label ${holdLabel}`}</Explain>}
        <span className="text-muted">{item.auto}</span>
      </div>
      {item.doing && (
        <div className="verbatim pl-15 pt-1 text-12 text-info max-md:pl-0" data-doing>
          {item.doing}
        </div>
      )}
      {item.refused ? (
        <div className="verbatim pl-15 pt-1 text-12 text-warning max-md:pl-0">{`cannot merge: ${item.refused}`}</div>
      ) : (
        overrides(item) && (
          <div className="pl-15 pt-1 text-12 text-warning max-md:pl-0" data-overrides>
            {overrides(item)}
          </div>
        )
      )}
    </div>
  );
}

/** Each state of the merge line in its colour: moving while shogun-flow or an agent works on it. */
export const LINE: Record<LineItem["state"], Tone> = {
  merging: { label: "merging", hue: stageHue("merged"), moving: true },
  updating: { label: "updating", hue: "var(--color-info)", moving: true },
  checks: { label: "checks", hue: "var(--color-info)", moving: true },
  next: { label: "next", hue: stageHue("ready") },
  waiting: { label: "in line", hue: "var(--color-muted)" },
  conflict: { label: "conflict", hue: "var(--color-warning)", moving: true },
  red: { label: "fixing", hue: "var(--color-danger)", moving: true },
  reread: { label: "reading", hue: "var(--color-info)", moving: true },
};

/** One pull request in the merge line: its place, what it is and what it waits for. */
export function LineRow({ item }: { item: LineItem }) {
  const tone = LINE[item.state];
  return (
    <div className="flex min-h-8 items-center gap-3 border-b border-border px-page py-1" data-line={item.state}>
      <span className="w-6 flex-none text-right text-muted" title={item.place ? `place ${item.place} in line` : "out of line for now"}>
        {item.place ?? "·"}
      </span>
      <span className="min-w-12 flex-none text-muted">{issueRef(item.issue)}</span>
      <a className="verbatim min-w-0 flex-1 truncate no-underline" href={item.url} target="_blank" rel="noreferrer" title={item.title}>
        {item.title}
      </a>
      <span className="flex-none text-12 text-muted">pr {item.pr}</span>
      <Pill hue={tone.hue} moving={tone.moving} kind={`line:${item.state}`} facts={[item.text]}>
        {tone.label}
      </Pill>
      <span className="w-72 flex-none truncate text-12 max-md:hidden">{item.text}</span>
    </div>
  );
}

/** The pull requests waiting for the owner, and the merge button: the daemon merges a green one without conflicts. */
export function Merge({ project, tick, roleIndex, onError }: { project: string; tick: number; roleIndex(role: string): number; onError(e: string): void }) {
  const [queue, setQueue] = useState<MergeQueue | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let alive = true;
    get<MergeQueue>(scoped("/merge", project))
      .then((d) => alive && (setQueue(d), setFailed(null)))
      .catch((e: Error) => alive && setFailed(e.message));
    return () => {
      alive = false;
    };
  }, [project, tick, again]);

  const prs = queue?.pullRequests ?? [];
  const line = queue?.line ?? [];
  const placed = line.filter((x) => x.place != null).length;
  return (
    <div className="h-full min-h-0 overflow-auto">
      {line.length > 0 && (
        <Section title={`merging · ${placed} in line`} right={<span className="text-11 text-muted">one at a time, first first</span>}>
          {line.map((item) => (
            <LineRow key={item.pr} item={item} />
          ))}
        </Section>
      )}
      <Section
        title={queue ? `merge · ${prs.length} ${prs.length === 1 ? "pull request" : "pull requests"}` : "merge"}
        right={queue && <span className="text-11 text-muted">{queue.autoMerge ? `auto-merge on · ${queue.method}` : `auto-merge off · ${queue.method}`}</span>}
      >
        {failed ? (
          <div className="verbatim px-page py-3 text-danger">could not read the pull requests: {failed}</div>
        ) : !queue ? (
          <div className="px-page py-3 text-12 text-muted">asking the code host</div>
        ) : prs.length ? (
          prs.map((item) => <PrRow key={item.pr} item={item} method={queue.method} holdLabel={queue.holdLabel} reviewerIndex={roleIndex("reviewer")} onMerged={() => setAgain((n) => n + 1)} onError={onError} />)
        ) : (
          <Empty title="nothing waits for you to merge" hint="a pull request a run hands over shows up here" docs="merging-from-the-board" />
        )}
      </Section>
    </div>
  );
}
