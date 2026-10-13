// Home's org chart: the owner on top with what waits on them, a line down to a bar over the projects, a node per
// project, and under each its roles as compact cards with their numbers. A role with live runs takes the turning
// light and its orb; one held on a card for the owner glows in the signal colour with a `waiting` badge.
import { type CSSProperties } from "react";
import { type BoardCard, type ChartRole, link, projectIndex, type ProjectRow } from "./api.ts";
import { cardLink, pulseOf } from "./Floor.tsx";
import { Ago, Orb, roleHue, roleOrb, RoleSquare } from "./ui.tsx";

const percent = (n: number | null) => (n === null ? "–" : `${Math.round(n * 100)}%`);

/** A role's avatar: a circle in its hue with two letters. */
export function Avatar({ index, initials, small, label }: { index: number; initials: string; small?: boolean; label?: string }) {
  return (
    <span className={`avatar ${small ? "avatar-sm" : ""}`} style={{ "--hue": roleHue(index) } as CSSProperties} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {initials}
    </span>
  );
}

/** One role under its project: the avatar, the title, what is live, and its runs and success. */
function RoleNode({ role, project, cards }: { role: ChartRole; project: string; cards: BoardCard[] }) {
  const live = role.live > 0;
  const waiting = role.waiting > 0;
  const hue = roleHue(role.index);
  // A role held on a card opens that card; one at work opens Development, where its runs are; a quiet one its page on Team.
  const card = waiting ? cards.find((c) => c.run?.role === role.name) : undefined;
  const href = card ? cardLink(card) : live ? link("/development", project) : link(`/team/${encodeURIComponent(role.name)}`, project);
  const state = waiting ? { text: `${role.waiting} waiting on you`, className: "text-signal" } : live ? { text: `${role.live} live`, className: "text-accent" } : { text: "nothing live", className: "text-muted" };
  return (
    <div className={`rounded-pop ${live && !waiting ? "spin-border" : ""} ${waiting ? "glow-signal" : ""}`} style={{ "--hue": waiting ? "var(--color-signal)" : hue } as CSSProperties} data-live={live || undefined}>
      <a href={href} className="chart-role card block px-3 py-2 no-underline" data-role={role.name} data-quiet={live ? undefined : ""} title={`${role.title}: ${state.text}`}>
        <span className="flex items-center gap-2.5">
          <Avatar index={role.index} initials={role.initials} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-13 font-semibold text-text">{role.title}</span>
            <span className={`block text-11 ${state.className}`}>{state.text}</span>
          </span>
          {live && !waiting && <Orb state={roleOrb(role.name)} size={20} label={`${role.title} at work`} />}
          {waiting && <span className="badge" style={{ "--hue": "var(--color-signal)" } as CSSProperties}>waiting</span>}
        </span>
        <span className="mt-2 flex items-baseline gap-3 text-11 text-muted">
          <span>
            <span className="mono text-13 font-semibold text-text">{role.runs}</span> runs
          </span>
          <span>
            <span className="mono text-13 font-semibold text-text">{percent(role.success)}</span> success
          </span>
        </span>
      </a>
    </div>
  );
}

/** A role with nothing live, on one line: its avatar, its name and its runs; it opens the role's page on Team. */
function IdleRole({ role, project }: { role: ChartRole; project: string }) {
  return (
    <a href={link(`/team/${encodeURIComponent(role.name)}`, project)} className="card flex items-center gap-2 px-2.5 py-1.5 no-underline hover:bg-top" data-role={role.name} data-quiet="" title={`${role.title}: nothing live, ${role.runs} runs`}>
      <Avatar index={role.index} initials={role.initials} small />
      <span className="min-w-0 flex-1 truncate text-12 text-text">{role.title}</span>
      <span className="flex-none text-11 text-muted">
        {role.runs > 0 ? <><span className="mono text-text">{role.runs}</span> runs{role.success != null ? ` · ${percent(role.success)}` : ""}</> : "idle"}
      </span>
    </a>
  );
}

/** A project's node: its square, its name, what it is doing and its pulse dot; it opens the timeline. */
function ProjectNode({ row, name, cards, now }: { row: ProjectRow; name: string; cards: BoardCard[]; now?: number }) {
  const pulse = pulseOf(row);
  const last = row.pulse.lastActivity;
  const questions = row.pulse.sentence.kind === "questions";
  // What it is doing opens the question itself when there is one (the one card, or the inbox filtered to the project); the name opens the timeline.
  const ask = questions ? (cards.length === 1 ? cardLink(cards[0]!) : `#/inbox?project=${encodeURIComponent(row.project)}`) : null;
  const doing = <span className={`block truncate text-12 ${questions ? "text-signal" : row.pulse.sentence.kind === "stalled" ? "text-warning" : "text-muted"}`} data-doing>{row.pulse.doing}</span>;
  return (
    <div className="card px-3 py-2.5" data-pulse={pulse.label} data-project-node={row.project}>
      <a href={link(row.started ? "/timeline" : "/setup", row.project)} className="flex items-center gap-2 no-underline" title={`${row.project}: open its timeline`}>
        <span className={`dot flex-none ${pulse.live ? "glow" : ""}`} role="img" aria-label={pulse.label} style={{ ...(pulse.ring ? { boxShadow: `inset 0 0 0 1px ${pulse.hue}` } : { background: pulse.hue }), ["--hue" as string]: pulse.hue } as CSSProperties} />
        <RoleSquare index={projectIndex(row.project)} />
        <span className="verbatim min-w-0 flex-1 truncate text-15 font-semibold text-text">{name}</span>
        <span className="flex-none text-11 text-muted" data-last-activity>{last != null ? <><Ago ts={last} now={now} /> ago</> : "nothing yet"}</span>
      </a>
      {ask ? (
        <a href={ask} className="mt-1 block no-underline hover:underline" title="open the question" data-ask>
          {doing}
        </a>
      ) : (
        <span className="mt-1 block">{doing}</span>
      )}
    </div>
  );
}

/** The chart: the owner, the bar, a column per project with its node and its roles. */
export function HomeChart({ rows, names, cards, needs, now }: { rows: ProjectRow[]; names: Map<string, string>; cards: BoardCard[]; needs: number; now?: number }) {
  return (
    <div data-chart>
      <section aria-label="the owner" className="chart-owner card mx-auto max-w-xs px-4 py-3 text-center">
        <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-top text-15 font-semibold text-text" aria-hidden="true">
          you
        </div>
        <div className="label-caps mt-2">the owner</div>
        <div className="mt-1 text-11 text-muted">merging, secrets, production</div>
        {needs > 0 ? (
          <a href="#/inbox" className="badge pulse-signal mt-2 no-underline" style={{ "--hue": "var(--color-signal)" } as CSSProperties} data-owner-needs>
            {needs} waiting on you
          </a>
        ) : (
          <span className="badge mt-2" style={{ "--hue": "var(--color-stage-merged)" } as CSSProperties}>nothing waits on you</span>
        )}
      </section>
      <div className="chart-stem mx-auto h-5 w-px" aria-hidden="true" />
      <div className="chart-bar grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-x-3" role="list" aria-label="projects">
        {rows.map((row) => (
          <section key={row.project} role="listitem" aria-label={row.project} className="min-w-0" data-panel={row.project}>
            <div className="chart-stub ml-5 h-4 w-px" aria-hidden="true" />
            <div className={`rounded-pop ${row.roles.some((r) => r.live > 0 && r.waiting === 0) ? "spin-border" : ""}`} style={{ "--hue": "var(--color-accent)" } as CSSProperties} data-project-live={row.roles.some((r) => r.live > 0) || undefined}>
              <ProjectNode row={row} name={names.get(row.project) ?? row.project} cards={cards.filter((c) => c.project === row.project)} now={now} />
            </div>
            {row.started && row.roles.length > 0 && (
              <ul className="chart-spine ml-5 mt-3 flex flex-col gap-2 pl-3">
                {row.roles.filter((r) => r.live > 0 || r.waiting > 0).map((r) => (
                  <li key={r.name} className="chart-twig relative">
                    <RoleNode role={r} project={row.project} cards={cards.filter((c) => c.project === row.project)} />
                  </li>
                ))}
                {row.roles.filter((r) => r.live === 0 && r.waiting === 0).map((r) => (
                  <li key={r.name} className="chart-twig relative">
                    <IdleRole role={r} project={row.project} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
