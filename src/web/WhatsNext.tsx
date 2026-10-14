// What's next: the owner talks to the project's product manager and sees what it suggests. Calm by
// design, one idea per block: the goal, the suggestions to accept or reject, what is lined up; the
// chat at the right (under the blocks on a narrow screen), resizable from its edge.
import { type CSSProperties, useState } from "react";
import { get, issueRef, type LinedUp, type LinedUpIssue, link, post, scoped, type Suggestion, type WhatsNextView } from "./api.ts";
import { PmChat } from "./Chat.tsx";
import { GoalEditor } from "./Goal.tsx";
import { RoleSwitch } from "./RoleSwitch.tsx";
import { stageHue } from "./hues.ts";
import { usePoll } from "./poll.ts";
import { Ago, Button, Empty, PanelEdge, Section, usePanelWidth } from "./ui.tsx";

const CHAT_BOUNDS = { min: 320, max: 720 };
const CHAT_DEFAULT = 400;

/** One suggestion: the issue's title, the move in plain words, why under it, and accept / reject. */
function SuggestionRow({ s, busy, onAnswer }: { s: Suggestion; busy: boolean; onAnswer(card: number, accept: boolean): void }) {
  return (
    <li className="flex items-start gap-3 border-b border-border px-page py-2.5 last:border-b-0 max-md:flex-wrap" data-suggestion={s.card}>
      <div className="min-w-0 flex-1 max-md:basis-full">
        <div className="flex min-w-0 items-baseline gap-x-2 text-13 max-md:flex-wrap">
          <span className="verbatim flex-none whitespace-nowrap text-12 text-muted">{issueRef(s.issue)}</span>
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
      </div>
      <span className="flex flex-none items-center gap-2 max-md:ml-auto">
        <Button disabled={busy} onClick={() => onAnswer(s.card, true)}>
          accept
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => onAnswer(s.card, false)}>
          reject
        </Button>
      </span>
    </li>
  );
}

/** A group of what is lined up: a small stage word in its hue before each title. */
function LinedUpRows({ word, hue, issues, ranked = false }: { word: string; hue: string; issues: LinedUpIssue[]; ranked?: boolean }) {
  return (
    <>
      {issues.map((i, k) => (
        <li key={`${word}:${i.id}`} className="flex min-h-8 items-baseline gap-3 border-b border-border px-page py-1.5 text-13 last:border-b-0" data-lined-up={word}>
          <span className="w-16 flex-none text-11" style={{ color: hue }}>
            {ranked ? `${word} ${k + 1}` : word}
          </span>
          <span className="verbatim w-20 flex-none whitespace-nowrap text-12 text-muted">{issueRef(i.id)}</span>
          <a href={i.url} target="_blank" rel="noreferrer" className="verbatim min-w-0 flex-1 truncate text-text no-underline hover:underline" title={i.title}>
            {i.title}
          </a>
        </li>
      ))}
    </>
  );
}

function LinedUpList({ lined }: { lined: LinedUp }) {
  if (!lined.build.length && !lined.plan.length && !lined.next.length) {
    return <p className="px-page py-3 text-13 text-muted">nothing lined up: accept a suggestion, or queue issues on Planning.</p>;
  }
  return (
    <ul aria-label="lined up">
      <LinedUpRows word="build" hue={stageHue("waiting")} issues={lined.build} />
      <LinedUpRows word="plan" hue={stageHue("planning")} issues={lined.plan} />
      <LinedUpRows word="next" hue="var(--color-muted)" issues={lined.next} ranked />
    </ul>
  );
}

/** The page's blocks from its view: the goal, the suggestions, what is lined up. Pure, for the page and its tests. */
export function WhatsNextBlocks({ project, view, busy, onAnswer, onError }: { project: string; view: WhatsNextView; busy: number | null; onAnswer(card: number, accept: boolean): void; onError(e: string): void }) {
  const n = view.suggestions.length;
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
              <SuggestionRow key={s.card} s={s} busy={busy === s.card} onAnswer={onAnswer} />
            ))}
          </ul>
        ) : (
          <div className="px-page py-3 text-13 text-muted" data-no-suggestions>
            <p>no suggestions. ask the product manager in the chat, or it reads the backlog every 6 hours when it is on.</p>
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
      <Section title="lined up">{view.linedUp ? <LinedUpList lined={view.linedUp} /> : <p className="verbatim px-page py-3 text-13 text-warning">{view.error ?? "could not read the issues"}</p>}</Section>
    </>
  );
}

/** What's next: read again whenever the board changes (a saved goal, a turn that ended on suggestions, an answer). */
export function WhatsNext({ project, tick, onError }: { project: string; tick: number; onError(e: string): void }) {
  const [view, setView] = useState<WhatsNextView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const chat = usePanelWidth("pm", CHAT_BOUNDS);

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

  const answer = (card: number, accept: boolean) => {
    setBusy(card);
    post<WhatsNextView>(scoped(`/suggestions/${card}/${accept ? "accept" : "reject"}`, project))
      .then(setView)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(null));
  };

  return (
    <div className="flex h-full min-h-0 max-lg:flex-col max-lg:overflow-auto">
      <div className="min-w-0 flex-1 pt-2 lg:overflow-auto">
        {view ? (
          <WhatsNextBlocks project={project} view={view} busy={busy} onAnswer={answer} onError={onError} />
        ) : failed ? (
          <div className="verbatim px-page py-3 text-danger">could not read what's next: {failed}</div>
        ) : (
          <Empty title="loading" />
        )}
      </div>
      <PmChat
        project={project}
        tick={tick}
        className="lg:w-[var(--chat-w)] max-lg:min-h-[480px]"
        style={{ "--chat-w": `${chat.width ?? CHAT_DEFAULT}px` } as CSSProperties}
        edge={<PanelEdge side="left" label="resize the chat" width={chat.width} fallback={CHAT_DEFAULT} bounds={CHAT_BOUNDS} onWidth={chat.set} onReset={chat.reset} />}
      />
    </div>
  );
}
