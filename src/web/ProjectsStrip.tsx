// The header's projects strip: every project on every page, one chip each in the owner's order, so the owner sees
// from anywhere that they are progressing. A chip: the project's hue square, its short name and its pulse (a small
// `working` orb with its agents' count while agents work, else a dot in the pulse's hue). The current project's
// chip sits on `--accent-dim` with the light under it. A click goes to that project keeping the page, as the
// selector does; past six, the rest fold into a `+N` that opens the selector. Quiet: no glow, only the orb moves.
import { type ProjectRow, projectIndex } from "./api.ts";
import { hasTeams, teamsOf } from "../teams.ts";
import { Explain } from "./Explain.tsx";
import { pulseOf } from "./Floor.tsx";
import { railNames, switchTarget } from "./rail.ts";
import type { View } from "./route.ts";
import { Orb, RoleSquare } from "./ui.tsx";

/** How many chips the strip shows before folding the rest into `+N`. */
export const STRIP_MAX = 6;

/** The pulses a chip can show, as the chips' dictionary names them. */
export const PULSES = ["moving", "working", "questions", "stalled", "off", "setting-up"] as const;
export type Pulse = (typeof PULSES)[number];

/** How many of a project's agents are at work: the ones with an orb, else its live runs. */
export function workingIn(row: ProjectRow): number {
  return row.floor?.agents.filter((a) => a.orb !== null).length || row.runs;
}

/** A project's pulse on the strip, from its row: working while agents work (the orb), else the pulse dot's state. */
export function stripPulse(row: ProjectRow): Pulse {
  const p = pulseOf(row);
  if (p.label === "setting up") return "setting-up";
  if (p.label === "off") return "off";
  if (workingIn(row) > 0) return "working";
  if (p.label === "questions for you") return "questions";
  if (p.label === "stalled") return "stalled";
  return "moving";
}

function Chip({ row, name, current, view, id, questions, filter }: { row: ProjectRow; name: string; current: boolean; view: View; id: string | null; questions: number; filter: string | null }) {
  const pulse = stripPulse(row);
  const working = pulse === "working" ? workingIn(row) : 0;
  const dot = pulseOf(row);
  const facts = [`${row.project}: ${row.pulse.doing}`, ...(questions ? [`${questions} ${questions === 1 ? "question" : "questions"} for you`] : [])];
  return (
    <Explain kind={`pulse:${pulse}`} facts={facts} focusable={false} className="flex-none" data-strip-chip={row.project} data-strip-pulse={pulse}>
      <a
        // On the Inbox the chips are its filter: a chip filters to its project, the filtering one again clears it.
        href={view === "inbox" ? (filter === row.project ? "#/inbox" : `#/inbox?project=${encodeURIComponent(row.project)}`) : switchTarget(row.project, view, id, row.started)}
        className={`strip-chip flex h-7 items-center gap-1.5 rounded-row px-2 text-12 no-underline ${current ? "bg-accent-dim text-text" : "text-muted hover:bg-raised hover:text-text"}`}
        aria-current={current ? "true" : undefined}
        title={`${row.project}: ${row.pulse.doing}`}
      >
        <RoleSquare index={projectIndex(row.project)} />
        <span className="verbatim max-[1500px]:hidden">{name}</span>
        {pulse === "working" ? (
          <>
            <Orb state="working" size={14} label={`${working} ${working === 1 ? "agent" : "agents"} at work`} />
            <span className="text-accent">{working}</span>
          </>
        ) : (
          <span className="dot" role="img" aria-label={dot.label} style={{ width: 6, height: 6, ...(dot.ring ? { boxShadow: `inset 0 0 0 1px ${dot.hue}` } : { background: dot.hue }) }} />
        )}
        {questions > 0 && <span className="text-signal">{questions}</span>}
      </a>
    </Explain>
  );
}

/** `cards`: every project's open cards, as the overview lists them: a chip's questions are the ones on its project, what the Inbox badge counts. */
export function ProjectsStrip({ rows, cards, current, view, id, onMore, filter = null }: { rows: ProjectRow[]; cards: Array<{ project: string }>; current: string | null; view: View; id: string | null; onMore(): void; filter?: string | null }) {
  if (rows.length < 2) return null;
  const names = railNames(rows.map((r) => r.project));
  // The current project always shows: it takes the last place when it is past the fold.
  let shown = rows.slice(0, STRIP_MAX);
  const rest = rows.length - STRIP_MAX;
  if (rest > 0 && current && !shown.some((r) => r.project === current)) shown = [...shown.slice(0, -1), rows.find((r) => r.project === current)!];
  const chip = (row: ProjectRow) => <Chip key={row.project} row={row} name={names.get(row.project) ?? row.project} current={view === "inbox" ? row.project === filter : row.project === current} view={view} id={id} filter={filter} questions={cards.filter((c) => c.project === row.project).length} />;
  // With teams, the chips shown sit under their team's name, a thin divider between groups; the names are hidden on a phone, the squares stay.
  const groups = teamsOf(shown.map((r) => r.project), (p) => shown.find((r) => r.project === p)?.team ?? null);
  const grouped = hasTeams(groups);
  return (
    <nav className="flex min-w-0 items-center gap-1 max-md:gap-0.5" aria-label="projects" data-strip data-teams={grouped || undefined}>
      {grouped
        ? groups.map((g, i) => (
            <span key={g.name ?? ""} className="strip-group flex min-w-0 items-center gap-1 max-md:gap-0.5" role="group" aria-label={g.name ?? "other projects"} data-strip-team={g.name ?? ""}>
              {i > 0 && <span className="strip-divider" aria-hidden="true" />}
              <span className="strip-team max-[1500px]:hidden" aria-hidden="true">{g.name ?? "other"}</span>
              {g.projects.map((p) => chip(shown.find((r) => r.project === p)!))}
            </span>
          ))
        : shown.map(chip)}
      {rest > 0 && (
        <button type="button" className="strip-chip flex h-7 flex-none items-center rounded-row px-2 text-12 text-muted hover:bg-raised hover:text-text" onClick={onMore} title={`${rest} more: open the list`} data-strip-more>
          +{rest}
        </button>
      )}
    </nav>
  );
}
