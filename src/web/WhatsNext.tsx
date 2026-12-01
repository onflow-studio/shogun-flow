// What's next: what the project's product manager suggests, and where the work stands. Calm by design,
// one idea per block: the goal, the suggestions to accept or reject, what is being worked on now (one
// line per live run, its stage and how long), what is lined up after it (each with what it waits for).
// The conversation with the product manager is on the Backlog page; a link leads there.
import { useState } from "react";
import { answering, type Failure, useAnswering } from "./answering.ts";
import { get, issueRef, type LinedUp, type LinedUpIssue, link, type NowItem, post, scoped, type Suggestion, type WhatsNextView } from "./api.ts";
import { Explain } from "./Explain.tsx";
import { GoalEditor } from "./Goal.tsx";
import { RoleSwitch } from "./RoleSwitch.tsx";
import { stageHue } from "./hues.ts";
import { usePoll } from "./poll.ts";
import { boardHref } from "./route.ts";
import { Ago, Button, Elapsed, Empty, Section } from "./ui.tsx";
import { NEXT_FREE, type NowStage } from "../whatsnext.ts";

/** A now row's hue: the pipeline stage's it is in. */
const NOW_HUES: Record<NowStage, string> = { planning: stageHue("planning"), building: stageHue("building"), reviewing: stageHue("reviewing"), checks: stageHue("reviewing"), fixing: stageHue("reviewing"), line: stageHue("ready") };

/** Where the owner talks to the product manager: the Plan page, filtered to the project. */
export function TalkOnPlan({ project, className = "" }: { project: string | null; className?: string }) {
  return (
    <a href={boardHref("plan", project)} className={`text-13 text-accent no-underline hover:underline ${className}`} data-talk-on-plan>
      Sort the backlog, or talk to your product manager →
    </a>
  );
}

/** One suggestion: the issue's title, the move in plain words, why under it, and accept / reject. */
function SuggestionRow({ s, busy, failure, onAnswer }: { s: Suggestion; busy: boolean; failure?: Failure | undefined; onAnswer(card: number, accept: boolean): void }) {
  return (
    <li className="flex items-start gap-3 border-b border-border px-page py-2.5 last:border-b-0 max-md:flex-wrap" data-suggestion={s.card}>
      <div className="min-w-0 flex-1 max-md:basis-full">
        <div className="flex min-w-0 items-baseline gap-x-2 text-13 max-md:flex-wrap">
          <span className="verbatim flex-none whitespace-nowrap text-12 text-muted">{s.issue ? issueRef(s.issue) : "new issue"}</span>
          {s.url ? (
            <a href={s.url} target="_blank" rel="noreferrer" className="verbatim min-w-0 text-text no-underline hover:underline md:truncate" title={s.title}>
              {s.title}
            </a>
          ) : (
            <span className="verbatim min-w-0 text-text md:truncate" title={s.title}>
              {s.title}
            </span>
          )}
          <span className="flex-none text-info" data-move={s.move} title={s.autoAt ? "accepted on its own two hours after it was made, unless you answer first" : "waits for your click"}>
            {s.line}
          </span>
        </div>
        <div className="verbatim mt-0.5 text-12 text-muted">
          {s.why} · <Ago ts={s.ts} />
        </div>
        {failure ? (
          <div className="verbatim mt-0.5 text-12 text-warning" role="alert" data-failure>
            did not go through: {failure.error}
          </div>
        ) : null}
        {s.refused ? (
          <div className="verbatim mt-0.5 text-12 text-danger" data-refused>
            cannot be filed as written: {s.refused}
          </div>
        ) : null}
      </div>
      <span className="flex flex-none items-center gap-2 max-md:ml-auto">
        <Button disabled={busy || Boolean(s.refused)} onClick={() => onAnswer(s.card, true)}>
          accept
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => onAnswer(s.card, false)}>
          reject
        </Button>
      </span>
    </li>
  );
}

/** The stage word at a now row's left: the pipeline stage the run is in, as the Timeline says it; the finer state goes at the right. */
const STAGE_WORD: Record<NowStage, string> = { planning: "planning", building: "building", reviewing: "reviewing", checks: "reviewing", fixing: "reviewing", line: "ready" };

/** The meta at a row's right: on a phone it drops to a line of its own under the title. */
const META = "max-md:basis-full";

/** What is being worked on now: one line per live run, its stage in the pipeline's words, the issue, the role when it is not the builder, how long; a click opens the run. */
function NowRows({ items }: { items: NowItem[] }) {
  return (
    <ul aria-label="now">
      {items.map((x) => (
        <li key={x.run} className="flex min-h-8 items-baseline gap-3 border-b border-border px-page py-1.5 text-13 last:border-b-0 max-md:flex-wrap" data-now={x.run} data-now-stage={x.stage}>
          <Explain kind={`now:${x.stage}`} facts={[x.word, ...(x.held ? [x.held] : [])]} className="w-16 flex-none text-11 max-md:w-auto" style={{ color: NOW_HUES[x.stage] }}>
            {STAGE_WORD[x.stage]}
          </Explain>
          <span className="verbatim w-20 flex-none whitespace-nowrap text-12 text-muted max-md:w-auto">{issueRef(x.issue)}</span>
          <a href={link(`/development/${x.run}`)} className="verbatim min-w-0 flex-1 truncate text-text no-underline hover:underline" title={x.title}>
            {x.title}
          </a>
          <span className={`flex max-w-[50%] flex-none items-baseline gap-2 text-12 ${META} max-md:max-w-none`}>
            {x.role !== "builder" && (
              <span className="flex-none text-muted" data-role={x.role}>
                {x.role}
              </span>
            )}
            {x.word !== STAGE_WORD[x.stage] && (
              <span className="verbatim min-w-0 truncate text-muted" data-now-word>
                {x.word}
              </span>
            )}
            {x.held && (
              <a href={link("/inbox")} className="flex-none text-signal no-underline hover:underline" title={x.held} data-held>
                waits for you
              </a>
            )}
            <span className="flex-none tabular-nums text-muted" data-elapsed>
              <Elapsed since={x.since} />
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A group of what is lined up: a small stage word in its hue before each title, and what each waits for at the right. */
function LinedUpRows({ word, hue, issues, ranked = false }: { word: string; hue: string; issues: LinedUpIssue[]; ranked?: boolean }) {
  return (
    <>
      {issues.map((i, k) => (
        <li key={`${word}:${i.id}`} className="flex min-h-8 items-baseline gap-3 border-b border-border px-page py-1.5 text-13 last:border-b-0 max-md:flex-wrap" data-lined-up={word}>
          <span className="w-16 flex-none text-11 max-md:w-auto" style={{ color: hue }}>
            {ranked ? `${word} ${k + 1}` : word}
          </span>
          <span className="verbatim w-20 flex-none whitespace-nowrap text-12 text-muted max-md:w-auto">{issueRef(i.id)}</span>
          <a href={i.url} target="_blank" rel="noreferrer" className="verbatim min-w-0 flex-1 truncate text-text no-underline hover:underline" title={i.title}>
            {i.title}
          </a>
          {i.waits && (
            <span className={`verbatim max-w-[40%] flex-none truncate text-12 ${i.waits === NEXT_FREE ? "text-muted" : "text-warning"} ${META} max-md:max-w-none`} title={i.waits} data-waits>
              {i.waits}
            </span>
          )}
        </li>
      ))}
    </>
  );
}

/** `after`: something is in motion, so an empty list says so. */
function LinedUpList({ lined, after }: { lined: LinedUp; after: boolean }) {
  if (!lined.build.length && !lined.plan.length && !lined.next.length) {
    return <p className="px-page py-3 text-13 text-muted">{after ? "nothing lined up after these." : "nothing lined up: accept a suggestion, or queue issues on Planning."}</p>;
  }
  return (
    <ul aria-label="lined up">
      <LinedUpRows word="build" hue={stageHue("waiting")} issues={lined.build} />
      <LinedUpRows word="plan" hue={stageHue("planning")} issues={lined.plan} />
      <LinedUpRows word="next" hue="var(--color-muted)" issues={lined.next} ranked />
    </ul>
  );
}

/** The page's blocks from its view: the goal, the suggestions, what is being worked on now, what is lined up. Pure, for the page and its tests. */
export function WhatsNextBlocks({ project, view, busy, failures, onAnswer, onError }: { project: string; view: WhatsNextView; busy: number | null; failures?: ReadonlyMap<number, Failure>; onAnswer(card: number, accept: boolean): void; onError(e: string): void }) {
  const n = view.suggestions.length;
  const live = view.now.length;
  const lined = view.linedUp;
  const nothingLined = lined != null && !lined.build.length && !lined.plan.length && !lined.next.length;
  return (
    <>
      <Section title="goal">
        <div className="flex px-page py-3" data-whats-next-goal>
          <GoalEditor project={project} goal={view.goal} labelled={false} empty="no goal yet: write one so the product manager reads the backlog against it" onError={onError} />
        </div>
      </Section>
      <Section title={n ? `suggestions · ${n}` : "suggestions"}>
        {n ? (
          <ul aria-label="suggestions">
            {view.suggestions.map((s) => (
              <SuggestionRow key={s.card} s={s} busy={busy === s.card} failure={failures?.get(s.card)} onAnswer={onAnswer} />
            ))}
          </ul>
        ) : (
          <div className="px-page py-3 text-13 text-muted" data-no-suggestions>
            <p>no suggestions. ask the product manager on Backlog, or it reads the backlog every 6 hours when it is on.</p>
            {!view.role.on &&
              (view.role.exists ? (
                <div className="mt-2 flex flex-wrap items-center gap-3" data-pm-off>
                  <span>it is off in this project.</span>
                  <RoleSwitch project={project} role="product-manager" on={false} />
                  <a href={link("/team/product-manager")} className="text-12 text-muted">what it does</a>
                </div>
              ) : (
                <p className="mt-1">
                  this project has no product-manager role: <a href={link("/team")}>see Team</a>
                </p>
              ))}
          </div>
        )}
      </Section>
      <Section title={live ? `now · ${live}` : "now"}>
        {live ? (
          <NowRows items={view.now} />
        ) : (
          <p className="px-page py-3 text-13 text-muted" data-nothing-now>
            {nothingLined ? "nothing in motion and nothing lined up: accept a suggestion, or queue issues on Planning." : "nothing in motion."}
          </p>
        )}
      </Section>
      {/* With nothing in motion and nothing lined up, the line above said both. */}
      {(live > 0 || !nothingLined) && <Section title="lined up">{lined ? <LinedUpList lined={lined} after={live > 0} /> : <p className="verbatim px-page py-3 text-13 text-warning">{view.error ?? "could not read the issues"}</p>}</Section>}
    </>
  );
}

/** What's next: read again whenever the board changes (a saved goal, a turn that ended on suggestions, an answer). */
export function WhatsNext({ project, tick, onError }: { project: string; tick: number; onError(e: string): void }) {
  const [view, setView] = useState<WhatsNextView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  usePoll(
    project,
    (signal) => get<WhatsNextView>(scoped("/whats-next", project), signal),
    {
      every: () => null,
      onValue: (v) => (setView(v), setFailed(null)),
      onError: (e) => setFailed(e.message),
    },
    [tick],
  );

  // A suggestion leaves at the click and comes back with its reason if the daemon refuses it (a new issue that cannot be filed as written).
  // It is in no list of cards, so only the clock releases it; the answer's own view no longer lists it.
  const { leaving, failures } = useAnswering();
  const answer = (card: number, accept: boolean) => {
    void answering(card, () => post<WhatsNextView>(scoped(`/suggestions/${card}/${accept ? "accept" : "reject"}`, project)).then(setView), { by: "time" });
  };
  const shown = view && leaving.size ? { ...view, suggestions: view.suggestions.filter((s) => !leaving.has(s.card)) } : view;

  return (
    <div className="h-full min-h-0 overflow-auto pt-2">
      <div className="px-page pb-2">
        <TalkOnPlan project={project} />
      </div>
      {shown ? (
        <WhatsNextBlocks project={project} view={shown} busy={null} failures={failures} onAnswer={answer} onError={onError} />
      ) : failed ? (
        <div className="verbatim px-page py-3 text-danger">could not read what's next: {failed}</div>
      ) : (
        <Empty title="loading" />
      )}
    </div>
  );
}
