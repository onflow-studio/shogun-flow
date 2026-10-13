// Home's floor: one panel per project that draws what is happening there rather than listing it (DESIGN.md,
// Density). The agents at work as orbs thinking the way their role does, each with the last line a person reads
// off its feed; the issues as dots moving left to right over the stages; and the pulse, the events per hour over
// the last day. A quiet project folds to its header, its reason and its pulse.
import { type CSSProperties } from "react";
import { type BoardCard, type FloorAgent, type FloorView, issueRef, link, projectIndex, type ProjectRow } from "./api.ts";
import { Explain } from "./Explain.tsx";
import { STAGES } from "./route.ts";
import { Ago, Orb, roleHue, RoleSquare } from "./ui.tsx";
import { stageHue } from "./hues.ts";
import type { StageKey } from "../pipeline.ts";

/** A project's pulse: the dot's hue and whether it breathes, from its own sentence and state. */
export function pulseOf(row: Pick<ProjectRow, "started" | "mode" | "runs" | "pulse">): { hue: string; ring: boolean; live: boolean; label: string } {
  if (!row.started) return { hue: "var(--color-warning)", ring: true, live: false, label: "setting up" };
  const s = row.pulse.sentence.kind;
  if (s === "questions") return { hue: "var(--color-signal)", ring: false, live: true, label: "questions for you" };
  if (s === "stalled") return { hue: "var(--color-warning)", ring: false, live: false, label: "stalled" };
  if (row.mode !== "live") return { hue: "var(--color-warning)", ring: true, live: false, label: "off" };
  return { hue: "var(--color-accent)", ring: false, live: row.runs > 0, label: "moving" };
}

/** The address that opens a card in the Inbox. */
export const cardLink = (card: Pick<BoardCard, "id">) => `#/inbox/${card.id}`;
const firstLine = (text: string) => text.split("\n").find((l) => l.trim()) ?? text;

/** A question on no run (the dispatcher's stuck card): its first line in the signal colour, opening the card. */
function Question({ card, now }: { card: BoardCard; now?: number }) {
  return (
    <a href={cardLink(card)} className="floor-agent flex min-w-0 items-start gap-3 rounded-pop px-2 py-2 no-underline glow-signal hover:bg-raised" style={{ "--hue": "var(--color-signal)" } as CSSProperties} data-question={card.id}>
      <span className="flex size-12 flex-none items-center justify-center max-md:size-8">
        <span className="dot" role="img" aria-label="needs you" style={{ width: 12, height: 12, background: "var(--color-signal)" }} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-12">
          <span className="text-text">{card.kind}</span>
          {card.issue && <span className="text-muted">{issueRef(card.issue)}</span>}
          <span className="ml-auto flex-none text-11 text-muted" data-ago><Ago ts={card.ts} now={now} /></span>
        </span>
        <span className="verbatim line-clamp-2 text-13 text-signal">{card.run_id ? firstLine(card.question) : card.question.split("\n").slice(1).join(" ").trim() || firstLine(card.question)}</span>
      </span>
    </a>
  );
}

/** How many dots a stage shows before `+N`: four fit beside `+N` with six stages across a narrow panel. */
const DOTS = 4;
const STAGE_ORDER: StageKey[] = ["waiting", "planning", "building", "reviewing", "ready", "merged"];
/** The strip's short names: one word each, so six fit on a phone. */
const STRIP_NAMES: Record<StageKey, string> = { waiting: "waiting", planning: "planning", building: "building", reviewing: "reviewing", ready: "merge", merged: "merged" };

/** The agent's last line as a person reads it: its own words in quotes, a question in the signal colour, the rest as the feed says it. */
function lastLine(last: NonNullable<FloorAgent["last"]>): { text: string; className: string } {
  switch (last.kind) {
    case "said":
    case "note":
      return { text: `“${last.text}”`, className: "text-text" };
    case "asked":
      return { text: `asks: ${last.text}`, className: "text-signal" };
    case "handed over":
      return { text: `handed over ${last.text}`, className: "text-accent" };
    case "opened":
      return { text: last.text, className: "text-accent" };
    case "merged":
      return { text: `merged ${last.text}`, className: "text-stage-merged" };
    case "passed":
      return { text: last.text, className: "text-accent" };
    case "sent back":
      return { text: `sent back: ${last.text}`, className: "text-info" };
    case "triaged":
      return { text: `triage ${last.text}`, className: "text-muted" };
    default:
      return { text: last.text, className: "text-muted" };
  }
}

/** The built-in roles in the order they are defined, for their hues: the same order every role list keeps. */
const ROLE_ORDER = ["builder", "reviewer", "ci-fixer", "planner", "triage", "revert"];
const roleIndex = (role: string) => {
  const i = ROLE_ORDER.indexOf(role);
  return i >= 0 ? i : ROLE_ORDER.length + [...role].reduce((n, c) => n + c.charCodeAt(0), 0);
};

/** What an agent that shows no orb is doing, as its dot's words. */
const STILL: Partial<Record<FloorAgent["status"], string>> = { waiting: "needs you", idle: "idle", failed: "failed", done: "done", stopped: "stopped" };

/** One agent: its orb (or a dot while it is still), the role and the issue under it, its last line beside, and how long ago. */
function Agent({ a, project, index, now, card }: { a: FloorAgent; project: string; index: number; now?: number; card?: BoardCard }) {
  const hue = roleHue(index);
  const line = card ? { text: `${card.kind === "permission" ? "asks to" : "asks:"} ${firstLine(card.question)}`, className: "text-signal" } : a.last ? lastLine(a.last) : { text: a.orb === "connecting" ? "starting" : "planning its work", className: "text-muted" };
  const label = `${a.role} on ${issueRef(a.issue)}: ${card ? "needs you" : a.orb ?? STILL[a.status] ?? a.status}`;
  return (
    <a href={card ? cardLink(card) : link(`/development/${a.runId}`, project)} className={`floor-agent flex min-w-0 items-start gap-3 rounded-pop px-2 py-2 no-underline hover:bg-raised ${a.waits || card ? "glow-signal" : ""}`} style={{ "--hue": a.waits || card ? "var(--color-signal)" : hue } as CSSProperties} title={`${issueRef(a.issue)} ${a.title}`} data-agent={a.runId} data-orb={a.orb ?? "still"}>
      <span className="floor-orb flex size-12 flex-none items-center justify-center max-md:size-8">
        {a.orb ? <Orb state={a.orb} size={48} label={label} /> : <span className="dot" role="img" aria-label={label} style={{ width: 12, height: 12, background: a.waits || card ? "var(--color-signal)" : a.status === "failed" ? "var(--color-danger)" : "var(--color-warning)" }} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-12">
          <RoleSquare index={index} />
          <span className="text-text">{a.role}</span>
          <span className="text-muted">{issueRef(a.issue)}</span>
          <span className="ml-auto flex-none text-11 text-muted" data-ago>{a.last ? <Ago ts={a.last.ts} now={now} /> : <Ago ts={a.startedAt} now={now} />}</span>
        </span>
        <span className={`verbatim line-clamp-2 text-13 ${line.className}`} data-last={a.last?.kind ?? "none"}>{line.text}</span>
      </span>
    </a>
  );
}

/** The issues on the stages, left to right, as dots in each stage's hue; a stage with none shows one dim mark. Keyed by issue, so a dot moving stages is the same node. */
function FlowStrip({ stages, project }: { stages: FloorView["stages"]; project: string | null }) {
  const by = new Map(stages.map((s) => [s.key, s.issues]));
  return (
    <div className="flex items-end gap-1 max-md:gap-0.5" role="list" aria-label="issues by stage" data-strip>
      {STAGE_ORDER.map((key) => {
        const issues = by.get(key) ?? [];
        const href = project ? link(STAGES[key].page, project) : undefined;
        return (
          <a key={key} href={href} role="listitem" className="group flex min-w-0 flex-1 flex-col gap-1.5 overflow-hidden no-underline" data-strip-stage={key} data-count={issues.length} title={`${STAGES[key].name}: ${issues.length ? issues.map(issueRef).join(", ") : "nothing"}`}>
            <span className="flex h-3 items-center gap-1" style={{ "--hue": stageHue(key) } as CSSProperties}>
              {issues.length ? (
                issues.slice(0, DOTS).map((issue) => <span key={issue} className="floor-dot" style={{ background: stageHue(key) }} aria-hidden="true" />)
              ) : (
                <span className="floor-dot floor-dot-empty" aria-hidden="true" />
              )}
              {issues.length > DOTS && <span className="text-11 leading-none text-muted">+{issues.length - DOTS}</span>}
            </span>
            <Explain kind={`stage:${key}`} focusable={false} className="flex items-center gap-1 text-11 text-muted group-hover:text-text">
              <span className="inline-block size-2 flex-none md:hidden" style={{ background: stageHue(key) }} aria-hidden="true" />
              <span className="truncate max-md:hidden">{STRIP_NAMES[key]}</span>
              {issues.length > 0 && <span style={{ color: stageHue(key) }}>{issues.length}</span>}
            </Explain>
          </a>
        );
      })}
    </div>
  );
}

/** The hour a bin names, from its index and the current time. */
function hourLabel(i: number, now: number): string {
  const d = new Date(now);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() - (23 - i));
  return `${String(d.getHours()).padStart(2, "0")}:00`;
}

/** Events per hour over the last day, 24 bars in the project's hue; an hour with none is a hairline. */
function PulseLine({ hours, hue, now }: { hours: number[]; hue: string; now: number }) {
  const max = Math.max(1, ...hours);
  const total = hours.reduce((n, h) => n + h, 0);
  return (
    <div className="flex h-7 items-end gap-px" role="img" aria-label={total ? `${total} events in the last day` : "no events in the last day"} title={total ? `${total} events in the last day` : "no events in the last day"} data-pulse-line>
      {hours.map((n, i) => (
        <span key={i} className="min-w-0 flex-1 rounded-t-[1px]" style={{ height: n ? `${Math.max(8, Math.round((n / max) * 100))}%` : 1, background: n ? hue : "var(--color-border)", opacity: n ? 0.45 + 0.55 * (n / max) : 1 }} title={`${n} ${n === 1 ? "event" : "events"}, ${hourLabel(i, now)}`} />
      ))}
    </div>
  );
}

/** The panel's border: the light turning around it while agents work, a plain hairline otherwise. What needs you or stalled says so in the header's dot and words, never in the border. */
function panelClass(row: ProjectRow): { className: string; style?: CSSProperties } {
  const working = row.floor.agents.some((a) => a.orb !== null);
  return { className: working ? "spin-border border-transparent" : "border-border" };
}

/** One project on the floor: its header, its agents, its strip and its pulse. A quiet one folds to the header, its reason and its pulse. */
export function ProjectPanel({ row, name, cards = [], now = Date.now() }: { row: ProjectRow; name: string; cards?: BoardCard[]; now?: number }) {
  const pulse = pulseOf(row);
  const hue = roleHue(projectIndex(row.project));
  const { floor } = row;
  const working = floor.agents.some((a) => a.orb !== null);
  const open = cards.filter((c) => c.status === "open");
  const byRun = new Map(open.filter((c) => c.run_id).map((c) => [c.run_id, c]));
  const loose = open.filter((c) => !byRun.has(c.run_id) || !floor.agents.some((a) => a.runId === c.run_id));
  const quiet = floor.quiet || !row.started || (!working && !open.length);
  const panel = panelClass(row);
  const last = row.pulse.lastActivity;
  const reason = row.pulse.sentence.kind === "stalled" ? row.pulse.sentence.text.replace(/^Stalled: (?:[^·]+ · )?/, "") : row.pulse.doing;
  const to = link(row.started ? "/timeline" : "/setup", row.project);
  return (
    <section className={`floor-panel flex min-w-0 flex-col rounded-pop border bg-surface ${panel.className} ${quiet ? "floor-quiet" : ""}`} style={panel.style} aria-label={row.project} data-pulse={pulse.label} data-panel={row.project} data-quiet={quiet || undefined}>
      <a href={to} className="flex items-center gap-2 px-3 pt-3 pb-2 no-underline" title={row.project}>
        <span className={`dot flex-none ${pulse.live ? "glow" : ""}`} role="img" aria-label={pulse.label} style={{ ...(pulse.ring ? { boxShadow: `inset 0 0 0 1px ${pulse.hue}` } : { background: pulse.hue }), ["--hue" as string]: pulse.hue } as CSSProperties} />
        <RoleSquare index={projectIndex(row.project)} />
        <span className="verbatim truncate text-15 font-medium text-text">{name}</span>
        <span className="ml-auto min-w-0 truncate text-12 text-muted" data-doing>{row.pulse.doing}</span>
        <span className="flex-none text-11 text-muted" data-last-activity>{last != null ? <><Ago ts={last} now={now} /> ago</> : "nothing yet"}</span>
      </a>
      {quiet ? (
        <div className="flex items-center gap-3 px-3 pb-3 text-13">
          <span className="dot flex-none" aria-hidden="true" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
          <span className={row.pulse.sentence.kind === "stalled" ? "text-warning" : row.pulse.sentence.kind === "questions" ? "text-signal" : "text-muted"} data-reason>{row.pulse.sentence.kind === "questions" ? row.pulse.sentence.text : reason}</span>
        </div>
      ) : (
        <>
          <div className="floor-agents grid gap-1 px-1 pb-1" role="list" aria-label="agents at work">
            {floor.agents.map((a) => (
              <div key={a.runId} role="listitem" className="min-w-0">
                <Agent a={a} project={row.project} index={roleIndex(a.role)} now={now} card={byRun.get(a.runId)} />
              </div>
            ))}
            {loose.map((c) => (
              <div key={c.id} role="listitem" className="min-w-0">
                <Question card={c} now={now} />
              </div>
            ))}
            {!floor.agents.length && !loose.length && (
              <div className="flex items-center gap-3 px-2 py-2 text-13 text-muted">
                <span className="dot flex-none" aria-hidden="true" style={{ boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span data-reason>{row.pulse.sentence.kind === "questions" ? row.pulse.sentence.text : reason}</span>
              </div>
            )}
          </div>
          {working && (
            <div className="px-3 pt-2 pb-1">
              <FlowStrip stages={floor.stages} project={row.started ? row.project : null} />
            </div>
          )}
        </>
      )}
      {working && (
        <div className="px-3 pt-2 pb-3">
          <PulseLine hours={floor.hours} hue={hue} now={now} />
        </div>
      )}
    </section>
  );
}
