import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { RULE_AFTER, type RulesView, type RuleView } from "../core/rules.ts";
import { type FeedRun, get, issueRef, link, post, type RoleCard, scoped, type TeamView } from "./api.ts";
import { endingHue, runPage } from "./history.ts";
import { RUNS, SUCCESS, TOUCH, TOUCHES_PER_RUN } from "./define.ts";
import { Hr } from "./Chat.tsx";
import { NotesEditor } from "./Notes.tsx";
import { RoleSwitch } from "./RoleSwitch.tsx";
import { usePoll } from "./poll.ts";
import { filterFeed, foldItems, kindClass, readFeedShown, threadFeed, togglePick, writeFeedShown } from "./team.ts";
import { docs } from "./help.ts";
import { Ago, Empty, Orb, RoleSquare, RunMark, roleHue, roleOrb, runOrb } from "./ui.tsx";

type TeamData = TeamView & { feed: FeedRun[] };

const percent = (n: number | null) => (n === null ? "–" : `${Math.round(n * 100)}%`);
const perRun = (n: number | null) => (n === null ? "–" : Number.isInteger(n) ? String(n) : n.toFixed(1));

/** The role's state in one word: refused, off, or how many runs are live. */
function roleState(r: RoleCard): { text: string; className: string } {
  if (r.error) return { text: "refused", className: "text-danger" };
  if (r.off) return { text: "off", className: "text-warning" };
  return r.live ? { text: `${r.live} live`, className: "text-accent" } : { text: "nothing live", className: "text-muted" };
}

/** History filtered by a role: where a role's run count leads. */
export const roleHistory = (role: string) => link(`/history?role=${encodeURIComponent(role)}`);

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What the role on cards learnt, in one line: "2 rules · 1 pending · 1 asked every time", or that it learnt nothing yet. */
export function rulesLine(rules: RulesView): string {
  const parts = [rules.confirmed.length && count(rules.confirmed.length, "rule"), rules.pending.length && `${rules.pending.length} pending`, rules.asked.length && `${rules.asked.length} asked every time`].filter(Boolean);
  return parts.join(" · ") || "no rules yet";
}

/** The rules the role on cards learnt, listed: confirmed with how often each was applied, pending with how many of three, and the patterns asked every time. */
export function Rules({ rules }: { rules: RulesView }) {
  const line = (r: RuleView) => `on a ${r.kind} card, when ${r.pattern}: ${r.answer}`;
  const lists: Array<[string, RuleView[], (r: RuleView) => string]> = [
    ["rules the owner confirmed", rules.confirmed, (r) => (r.applied ? `applied ${count(r.applied, "time")}` : "not applied yet")],
    ["pending: the same answer three times makes a proposal", rules.pending, (r) => (r.status === "proposed" ? "proposed, in the inbox" : `${r.applied} of ${RULE_AFTER}`)],
    ["asked every time", rules.asked, () => "a question every time"],
  ];
  return (
    <div className="mt-3 max-w-[80ch]" aria-label="rules">
      {lists.map(([title, rows, note]) => (
        <section key={title} className="mt-2">
          <h3 className="label-caps">{title}</h3>
          {rows.length ? (
            <ul className="mt-1">
              {rows.map((r) => (
                <li key={`${r.kind}:${r.pattern}:${r.answer}`} className="flex gap-3 border-b border-border py-1.5">
                  <span className="verbatim min-w-0 flex-1 text-text">{line(r)}</span>
                  <span className="flex-none text-11 text-muted">{note(r)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-12 text-muted">none</p>
          )}
        </section>
      ))}
    </div>
  );
}

function Stat({ label, value, means, href }: { label: string; value: string; means: string; href?: string }) {
  // The card is a link already, so the run count's own link is a click that goes there instead.
  const go = href
    ? (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        location.hash = href;
      }
    : undefined;
  return (
    <div className="min-w-0" title={means}>
      <dt className="whitespace-nowrap text-11 text-muted">{label}</dt>
      <dd className={`verbatim truncate text-12 text-text ${go ? "underline decoration-dim underline-offset-2 hover:decoration-text" : ""}`} onClick={go} data-href={href}>
        {value}
      </dd>
    </div>
  );
}

/** A role's card: its hue on the top edge; while it has live runs, a moving border and a glow in that hue, and its orb.
 * The moving border is the wrapper's, a 1px ring outside the card, since the opaque card would cover one drawn under it. */
export function Card({ role, open }: { role: RoleCard; open: boolean }) {
  const state = roleState(role);
  const live = role.live > 0;
  return (
    <div className={`rounded-[2px] ${live ? "flow-border glow p-px" : ""}`} style={{ "--hue": roleHue(role.index) } as CSSProperties} data-live={live || undefined}>
      <a
        href={link(`/team/${encodeURIComponent(role.name)}`)}
        className={`team-card team-card-hue focusable block rounded-[2px] border border-border bg-surface px-3 py-2 no-underline transition-opacity duration-[80ms] hover:bg-raised ${open ? "focused" : ""} ${live ? "" : "opacity-80 hover:opacity-100"}`}
        aria-current={open ? "page" : undefined}
      >
        <span className="flex items-center gap-2">
          <RoleSquare index={role.index} />
          <span className="min-w-0 flex-1 truncate font-medium text-text">{role.title}</span>
          {live && <Orb state={roleOrb(role.name)} label={`${role.title} at work`} />}
          <span className={`text-11 ${state.className}`}>{state.text}</span>
        </span>
        <span className="mt-0.5 block text-12 text-muted">{role.when}</span>
        {/* The three numbers sit on one line at the narrowest card the chart allows. */}
        <dl className="mt-2 grid grid-cols-[repeat(3,auto)] justify-start gap-x-4 gap-y-1">
          <Stat label="runs" value={String(role.runs)} means={RUNS} href={roleHistory(role.name)} />
          <Stat label="success" value={percent(role.success)} means={SUCCESS} />
          <Stat label="touches/run" value={perRun(role.touchesPerRun)} means={`${TOUCHES_PER_RUN}. ${TOUCH}`} />
          <div className="col-span-3 min-w-0">
            <dt className="sr-only">agent and model</dt>
            <dd className="verbatim break-words text-11 text-muted">
              {role.agent}
              {` · ${role.model}`}
            </dd>
          </div>
          {role.rules && (
            <div className="col-span-3 min-w-0">
              <dt className="sr-only">rules</dt>
              <dd className="text-11 text-muted">{rulesLine(role.rules)}</dd>
            </div>
          )}
        </dl>
      </a>
    </div>
  );
}

/** The owner on top, then the roles grouped by where they run. */
function Chart({ team, openRole, project, onAdded }: { team: TeamView; openRole: string | null; project: string; onAdded(): void }) {
  return (
    <div>
      <section aria-label="the owner" className="flow-border mx-auto max-w-sm rounded-[2px] border border-accent-dim bg-surface px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-text">you</span>
          <span className="text-12 text-muted">the owner</span>
        </div>
        <div className="mt-1 text-11 text-muted">only you decide</div>
        <ul className="mt-1 text-12 text-muted">
          {team.owner.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </section>
      {/* The connectors, in a faint light that fades from the owner down: to a bar over the groups, a stub to each group, and a line along each group's cards. */}
      <div className="team-stem mx-auto h-4 w-px" aria-hidden="true" />
      <div className="team-bar grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-x-4 border-t">
        {team.groups.map((g) => (
          <section key={g.key} aria-label={g.name} className="min-w-0">
            <div className="team-stub ml-2 h-3 w-px" aria-hidden="true" />
            <h2 className="label-caps mb-2">{g.name}</h2>
            <ul className="team-spine ml-2 flex flex-col gap-2 border-l pl-3">
              {g.roles.map((r) => (
                <li key={r.name} className="team-twig relative">
                  <Card role={r} open={r.name === openRole} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-6 max-w-[80ch] text-12 text-muted">
        a role is a markdown file. put one in <span className="verbatim text-muted">.shogun/roles/</span> to change a built-in role or add your own, and commit it to share it.
      </p>
      <AddRole project={project} have={team.groups.flatMap((g) => g.roles.map((r) => r.name))} onAdded={onAdded} />
    </div>
  );
}

interface ExampleRole {
  name: string;
  title: string;
  description: string;
  when: string;
}

/** "Add a role": the example roles the package ships, each copied into `.shogun/roles/` with one click, to be filled in and committed. */
function AddRole({ project, have, onAdded }: { project: string; have: string[]; onAdded(): void }) {
  const [examples, setExamples] = useState<ExampleRole[] | null>(null);
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!open || examples) return;
    get<{ examples: ExampleRole[] }>("/api/roles/examples").then((d) => setExamples(d.examples)).catch((e: Error) => setSaid(`could not read the examples: ${e.message}`));
  }, [open, examples]);
  const add = (name: string) => {
    setSaid(null);
    post<{ file: string }>(scoped("/roles/add", project), { name })
      .then((r) => (setSaid(`copied to ${r.file}: fill in its setup section, then commit it`), onAdded()))
      .catch((e: Error) => setSaid(e.message));
  };
  return (
    <div className="mt-3" data-add-role>
      <button type="button" className="text-12 text-muted hover:text-text" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} add a role
      </button>
      {open && (
        <ul className="mt-2 flex max-w-[80ch] flex-col gap-1" aria-label="example roles">
          {examples === null && !said && <li className="text-12 text-muted">loading</li>}
          {examples?.map((e) => {
            const has = have.includes(e.name);
            return (
              <li key={e.name} className="flex items-start gap-3 rounded-[2px] border border-border bg-surface px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2 text-13">
                    <span className="font-medium text-text">{e.title}</span>
                    <span className="verbatim text-11 text-muted">{e.when}</span>
                  </span>
                  <span className="verbatim mt-0.5 block text-12 text-muted">{e.description}</span>
                </span>
                <button type="button" className="btn flex-none" disabled={has} title={has ? "this repository has a role of that name already" : `copy ${e.name}.md into .shogun/roles/`} onClick={() => add(e.name)}>
                  <span className="label px-3">{has ? "added" : "add"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {said && <p className="verbatim mt-2 max-w-[80ch] text-12 text-muted" role="status">{said}</p>}
    </div>
  );
}

/** A role's setup: what it is, when and on what it runs, its version and where it comes from, and its prompt. */
export function RoleSetup({ role, project }: { role: RoleCard; project: string }) {
  const rows: Array<[string, ReactNode]> = [
    ["when", role.when],
    ["on", role.on],
    ["agent", role.agent],
    ["model", role.modelFrom ? `${role.model} · set in ${role.modelFrom}` : role.model],
    ["uses", role.placeholders.length ? role.placeholders.map((p) => `{{${p}}}`).join(" ") : "no placeholders"],
    ["version", role.version],
    ["from", role.source === "built-in" ? "built in" : "this repository's .shogun/roles/"],
    [
      "numbers",
      <>
        <a href={roleHistory(role.name)} title={RUNS}>{`${role.runs} ${role.runs === 1 ? "run" : "runs"}`}</a>
        {" · "}
        <span title={SUCCESS}>{percent(role.success)} success</span>
        {" · "}
        <span title={`${TOUCHES_PER_RUN}. ${TOUCH}`}>{perRun(role.touchesPerRun)} touches / run</span>
      </>,
    ],
  ];
  return (
    <div>
      <a href={link("/team")} className="text-12 text-muted no-underline hover:text-text">
        ← team
      </a>
      <div className="mt-2 flex items-center gap-2">
        <RoleSquare index={role.index} />
        <h2 className="text-20 font-semibold">{role.title}</h2>
      </div>
      {role.description && <p className="verbatim mt-1 max-w-[80ch] text-muted">{role.description}</p>}
      {role.error && <p className="verbatim mt-2 max-w-[80ch] text-danger">refused, it never runs: {role.error}</p>}
      {role.off && (
        <div className="mt-2 flex flex-wrap items-center gap-3" data-role-off>
          <span className="text-warning">off in this project</span>
          <RoleSwitch project={project} role={role.name} on={false} />
        </div>
      )}
      {role.placeholderWarnings.length > 0 && (
        <ul className="verbatim mt-2 max-w-[80ch] text-warning" aria-label="placeholders">
          {role.placeholderWarnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
          <li>
            <a href={docs("roles")} target="_blank" rel="noreferrer" className="text-muted">
              what each placeholder holds
            </a>
          </li>
        </ul>
      )}
      <dl className="mt-3 max-w-[80ch]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-3 border-b border-border py-1.5">
            <dt className="w-20 flex-none text-muted">{k}</dt>
            <dd className="verbatim min-w-0 flex-1 text-text">{v}</dd>
          </div>
        ))}
      </dl>
      {role.rules && <Rules rules={role.rules} />}
      <p className="mt-4 max-w-[80ch] text-12 text-muted" data-role-shared>
        {role.source === "built-in"
          ? "the built-in prompt, the same for every project. It needs no change to fit this one: each run reads this project's goal, its CLAUDE.md and README, and its open issues. To change it for this project only, ask HR; it writes a copy into this repository's .shogun/roles/."
          : "this repository's own copy in .shogun/roles/: it applies to this project only."}
      </p>
      <pre className="screen verbatim mt-2 whitespace-pre-wrap p-3 text-muted">{role.prompt}</pre>
    </div>
  );
}

/**
 * One run in the feed: its role, issue and title, a live orb while it works, and its lines, the older ones folded.
 * With `earlier`, the same role's older runs on the issue: "4 runs" opens them under it.
 */
export function FeedGroup({ entry, hue, now, earlier = [] }: { entry: FeedRun; hue: number; now?: number; earlier?: FeedRun[] }) {
  const [open, setOpen] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const { run, items } = entry;
  const ending = entry.ending ? { label: entry.ending, color: endingHue(entry.ending) } : null;
  const { shown, folded } = foldItems(items, open);
  // The left edge in the role's hue; it moves while the run works.
  const working = run.ended_at === null && runOrb(run) !== null;
  return (
    <li className={`border-b border-border px-3 py-2 ${working ? "flow-edge" : "edge-hue"}`} style={{ "--hue": roleHue(hue) } as CSSProperties} data-live={working || undefined}>
      <div className="flex min-w-0 items-center gap-2">
      <a href={link(`/${runPage(run)}/${run.id}`)} className="flex min-w-0 flex-1 items-center gap-2 no-underline">
        <span className="flex w-5 flex-none justify-center">
          <RunMark run={run} />
        </span>
        <RoleSquare index={hue} />
        <span className="flex-none text-12 text-muted">{run.role}</span>
        <span className="flex-none text-11 text-muted" data-agent={run.agent} data-account={run.account ?? undefined}>
          {run.agent}
          {run.account ? ` · ${run.account}` : ""}
        </span>
        <span className="flex-none text-12 text-muted">{issueRef(run.issue)}</span>
        <span className="verbatim min-w-0 flex-1 truncate text-12 text-text">{run.title}</span>
        {ending && (
          <span className="flex-none text-12" style={{ color: ending.color }} data-outcome={ending.label}>
            {ending.label}
          </span>
        )}
        <span className="flex-none text-11 text-muted">{items.length === 1 ? "1 update" : `${items.length} updates`}</span>
      </a>
        {earlier.length > 0 && (
          <button type="button" className="flex-none text-11 text-muted hover:text-text" aria-expanded={runsOpen} title={`${runsOpen ? "hide" : "show"} the ${run.role}'s earlier runs on ${issueRef(run.issue)}`} onClick={() => setRunsOpen(!runsOpen)} data-runs={earlier.length + 1}>
            {earlier.length + 1} runs {runsOpen ? "▴" : "▾"}
          </button>
        )}
      </div>
      {shown.length ? (
        <ul className="mt-1 pl-7">
          {shown.map((e) => (
            <li key={e.id} className="flex gap-2 text-12">
              <span className={`w-20 flex-none whitespace-nowrap ${kindClass(e.kind)}`}>{e.kind}</span>
              <span className="verbatim min-w-0 flex-1 truncate text-muted" title={e.text}>
                {e.text}
              </span>
              <span className="flex-none text-11 text-muted">
                <Ago ts={e.ts} now={now} />
              </span>
            </li>
          ))}
          {folded > 0 && (
            <li>
              <button type="button" className="text-12 text-muted hover:text-text" onClick={() => setOpen(true)}>
                {folded} earlier {folded === 1 ? "update" : "updates"}
              </button>
            </li>
          )}
        </ul>
      ) : (
        <div className="mt-1 pl-7 text-12 text-muted">no update yet</div>
      )}
      {runsOpen && (
        <ol className="mt-2 ml-7 border-t border-border" aria-label={`earlier ${run.role} runs on ${issueRef(run.issue)}`}>
          {earlier.map((e) => (
            <FeedGroup key={e.run.id} entry={e} hue={hue} now={now} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** "What the agents are doing": each live or recent run with what it said and did, filtered by role. */
function Feed({ feed, roles }: { feed: FeedRun[]; roles: RoleCard[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const hue = (role: string) => roles.find((r) => r.name === role)?.index ?? 0;
  const present = roles.filter((r) => feed.some((f) => f.run.role === r.name));
  const shown = filterFeed(feed, picked);
  return (
    <>
      {feed.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 py-2" role="group" aria-label="filter by role">
          <button type="button" className="chip text-12" aria-pressed={!picked.length} onClick={() => setPicked([])}>
            all roles
          </button>
          {present.map((r) => (
            <button key={r.name} type="button" className="chip text-12" aria-pressed={picked.includes(r.name)} onClick={() => setPicked(togglePick(picked, r.name))}>
              <RoleSquare index={r.index} />
              {r.name}
            </button>
          ))}
        </div>
      )}
      {!feed.length ? (
        <Empty title="nothing yet" hint="what a run says, the tools it uses, its questions and pull requests show here while it works, and for a day after" docs="roles" />
      ) : (
        <ol aria-live="polite" aria-relevant="additions">
          {threadFeed(shown).map(([entry, ...earlier]) => (
            <FeedGroup key={entry!.run.id} entry={entry!} earlier={earlier} hue={hue(entry!.run.role)} />
          ))}
        </ol>
      )}
    </>
  );
}

/**
 * Team: the owner and the roles as an org chart, a role's setup when its card is opened, and the
 * feed of what the agents are doing beside it. Read again when the board's state changes, and every
 * few seconds while a run is live, since a tool call does not change the board.
 */
export function Team({ project, openRole, tick }: { project: string; openRole: string | null; tick: number }) {
  const [team, setTeam] = useState<TeamData | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [feedShown, setFeedShown] = useState(readFeedShown);
  const live = !!team?.feed.some((f) => f.run.ended_at === null);

  // Every 5 s while a run is live and the feed shows, one read at a time; a failed one backs off.
  usePoll(
    project,
    (signal) => get<TeamData>(scoped("/team", project), signal),
    {
      every: () => (live && feedShown ? 5000 : null),
      onValue: (d) => (setTeam(d), setFailed(null)),
      onError: (e) => setFailed(e.message),
    },
    [tick, live, feedShown],
  );

  const toggle = () => {
    writeFeedShown(!feedShown);
    setFeedShown(!feedShown);
  };

  if (!team) return failed ? <div className="verbatim px-3 py-3 text-danger">could not read the team: {failed}</div> : <Empty title="loading" />;
  const roles = team.groups.flatMap((g) => g.roles);
  const role = openRole ? roles.find((r) => r.name === openRole) : undefined;

  return (
    // HR's chat sits at the right, always open. From 1400px the feed is a column of its own between
    // the chart and HR; below it the feed goes under the chart, so the chart keeps the width a card needs.
    <div className="flex h-full min-h-0 max-lg:flex-col max-lg:overflow-auto">
      <div className="min-w-0 flex-1 lg:min-w-[320px] lg:overflow-auto min-[1400px]:flex min-[1400px]:overflow-visible">
        <div className="min-w-0 min-[1400px]:min-w-[320px] min-[1400px]:flex-1 min-[1400px]:overflow-auto">
          <div className="flex h-8 items-center justify-between gap-3 border-b border-border px-3">
            <span className="label-caps min-w-0 truncate whitespace-nowrap">team · {roles.length} {roles.length === 1 ? "role" : "roles"}</span>
            <button type="button" className="flex-none whitespace-nowrap text-12 text-muted hover:text-text" aria-expanded={feedShown} aria-controls="team-feed" title="what the agents are doing" onClick={toggle}>
              {feedShown ? "hide the feed" : "show the feed"}
            </button>
          </div>
          <div className="p-4">{openRole && role ? <RoleSetup role={role} project={project} /> : openRole ? <Empty title={`no role named ${openRole}`} hint="pick one on the team" /> : roles.length ? <Chart team={team} openRole={null} project={project} onAdded={() => get<TeamData>(scoped("/team", project)).then(setTeam).catch(() => {})} /> : <Empty title="no roles" docs="roles" />}</div>
        </div>
        {feedShown && (
          <aside id="team-feed" aria-label="what the agents are doing" className="border-t border-border min-[1400px]:w-[380px] min-[1400px]:flex-none min-[1400px]:overflow-auto min-[1400px]:border-t-0 min-[1400px]:border-l">
            <div className="flex h-8 items-center border-b border-border px-3">
              <span className="label-caps">what the agents are doing</span>
            </div>
            <div className="border-b border-border" data-team-notes>
              <div className="flex h-8 items-center px-3">
                <span className="label-caps">a note to every agent</span>
              </div>
              <NotesEditor project={project} tick={tick} compact />
            </div>
            <Feed feed={team.feed} roles={roles} />
          </aside>
        )}
      </div>
      <Hr project={project} tick={tick} />
    </div>
  );
}
