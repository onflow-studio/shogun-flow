import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { BOUNDARY, CLOSED_FILES, LOCAL_STACK, MCP_WARNING, PROMPTS_OFF, PROMPTS_ON, SECOND_CHANGES, TRUST, TRUST_BREAKS } from "../trust.ts";
import { SETTINGS_TABS } from "./route.ts";
import { ApiError, type Check, type Config, type ConfigView, type EnvChange, type EnvFileView, get, type GrantView, link, post, type MachineView, type Role, scoped, type SecretView, type ServiceView, type State, type Uncommitted } from "./api.ts";
import { Button, HUES, Links, Orb } from "./ui.tsx";
import { GoalEditor } from "./Goal.tsx";
import { NotesEditor } from "./Notes.tsx";
import { teamName, teamNames, teamsOf } from "../teams.ts";

const MODES = [
  { value: "auto", title: "prompts off", text: PROMPTS_OFF },
  { value: "ask", title: "prompts on", text: PROMPTS_ON },
] as const;

/** What prompts on means for codex: its own sandbox, not a card per command. */
const CODEX_ASK = "codex works in its own sandbox: it writes in its worktree and the repository's git folder, and anything beyond that becomes a card in your inbox. safer, and slower.";

const METHODS = ["squash", "merge", "rebase"] as const;

/** The fields each section saves, by their path in `shogun.config.json`. */
const SECTIONS = {
  tracker: ["tracker.kind", "tracker.team", "tracker.readyState", "tracker.workingState", "tracker.reviewState", "tracker.comment", "tracker.skipLabels"],
  agent: ["agent.kind", "agent.model", "agent.envFile", "agent.localStack", "agent.permissions"],
  roles: ["roles.review", "roles.plan", "roles.ciFixer", "roles.off", "roles.on", "merge.auto", "merge.method"],
  phone: ["notify.ntfy.enabled"],
  dispatch: ["dispatch.maxAgents", "dispatch.intervalSec", "dispatch.maxCpuBusy", "dispatch.maxLoadPerCore", "dispatch.minFreeMemory", "dispatch.testWorkers", "dispatch.keepRunsDays", "dispatch.pull", "review.rounds", "workspace.baseBranch", "codeHost.deployWorkflow", "codeHost.deployStatus"],
  labels: ["tracker.readyLabel", "tracker.planLabel", "tracker.workingLabel", "tracker.reviewLabel", "tracker.holdLabel", "tracker.nextLabel"],
} as const;
type SectionName = keyof typeof SECTIONS;
/** The tabs that save to the config file; Notes and What it needs are not of them. */
const isSection = (t: Tab): t is SectionName => t in SECTIONS;
/** One tab per section, then what shogun-flow needs. The open one is in the address: `#/settings/<tab>`. */
const TABS = SETTINGS_TABS;
export type Tab = (typeof TABS)[number];

/** The built-in roles keep the switch they had in `shogun.config.json`; a role off by default is turned on by name in `roles.on`, every other role off by name in `roles.off`. */
const ROLE_SWITCHES: Record<string, string> = { reviewer: "roles.review", planner: "roles.plan", "ci-fixer": "roles.ciFixer" };

const NUMBERS = new Set(["dispatch.maxAgents", "dispatch.intervalSec", "dispatch.maxCpuBusy", "dispatch.testWorkers", "dispatch.maxLoadPerCore", "dispatch.minFreeMemory", "dispatch.keepRunsDays", "dispatch.pull", "review.rounds"]);
/** Linear's states when they are not named. */
const STATE_DEFAULTS: Record<string, string> = { "tracker.workingState": "In Progress", "tracker.reviewState": "In Review" };

type Tree = Record<string, unknown>;
const at = (tree: unknown, path: string): unknown => path.split(".").reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree);
function nest(tree: Tree, path: string, value: unknown): void {
  const keys = path.split(".");
  let o = tree;
  for (const k of keys.slice(0, -1)) o = (o[k] ??= {}) as Tree;
  o[keys.at(-1)!] = value;
}
/** What a field sends: empty is its default, a number field's text is a number when it reads as one. */
function outgoing(path: string, value: unknown): unknown {
  if (value === "" || value === undefined) return null;
  if (NUMBERS.has(path) && typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return value;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

type Note = { text: string; tone: "ok" | "warning" | "danger" };

/** Each section's name: a place, so in sentence case, as the rail's are. */
export const SECTION_NAMES: Record<Tab, string> = { tracker: "Tracker", agent: "Agent", roles: "Roles", phone: "Phone", dispatch: "Dispatch", labels: "Labels", notes: "Notes", checks: "What it needs" };

/** The hue of a section that is also a setup step, the same as its step's; the others are underlined in the light. */
export const TAB_HUES: Partial<Record<Tab, string>> = { checks: HUES[0], tracker: HUES[1], agent: HUES[2], phone: HUES[4] };

/** The section a settings address opens: the one it names, else the first. */
export function settingsTab(asked: string | null): Tab {
  return (TABS as readonly string[]).includes(asked ?? "") ? (asked as Tab) : "tracker";
}

/** What each section is for, under its title. */
const ABOUT: Record<Tab, string> = {
  tracker: "where issues come from, and what a run says on them",
  agent: "what does the work, on which model, and how far it may go on its own",
  roles: "which roles run and when, and whether shogun-flow merges a pull request",
  phone: "whether this project's urgent cards reach your phone",
  dispatch: "how many agents work at once, and when the machine is too busy for one more",
  labels: "the labels shogun-flow reads and writes where issues live",
  notes: "a note to every agent: typed into the live sessions now, told to every new one until cleared",
  checks: "what this machine needs before agents can start",
};

/** A section of the settings: a raised panel with its title and what it is for, and at right its mark and actions. */
export function Panel({ id, title, about, mark, right, children }: { id?: string; title: ReactNode; about: ReactNode; mark?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 overflow-clip rounded-[4px] border border-border bg-surface max-md:rounded-none max-md:border-x-0">
      <header className="flex items-start justify-between gap-4 border-b border-border bg-raised px-6 py-5 max-md:flex-wrap max-md:gap-y-2 max-md:px-4">
        <div className="min-w-0 max-md:flex-1 max-md:basis-56">
          <h2 className="text-20 font-semibold normal-case">{title}</h2>
          <p className="verbatim measure mt-1 text-13 text-muted">{about}</p>
        </div>
        {(mark || right) && (
          <div className="flex flex-none items-center gap-3">
            {right}
            {mark}
          </div>
        )}
      </header>
      {children}
    </section>
  );
}

/** The role on cards (triage), as the agent section says it: which role, on which agent and model, and whether it is on. Turned off on Roles. */
export function TriageLine({ roles, agent, off }: { roles: Role[]; agent: string; off: string[] }) {
  const triage = roles.find((r) => r.trigger?.kind === "card");
  if (!triage) return null;
  const on = !triage.error && !off.includes(triage.name);
  return (
    <Line label="triage" hint={<>reads every card before you do: answers what an engineer would, asks you one plain question, or leaves a note on the board. its rule of thumb is in the role's file; change it on team or in .shogun/roles/</>} error={triage.error ?? undefined}>
      <span className="text-13">
        <a href={link("/team")} className="text-accent hover:underline">
          {triage.title}
        </a>
        <span className="text-muted"> on </span>
        <span className="verbatim">{triage.agent ?? agent}</span>
        <span className="text-muted">, model </span>
        <span className="verbatim">{triage.model ?? "the agent's default"}</span>
        <span className="text-muted">{on ? "" : ": off, so every card reaches you as written"}</span>
      </span>
    </Line>
  );
}

/** The project's team, as on the Machine page: typed in a field with the names in use to pick from, written on Enter or when the field is left. */
/** The backlog pull's switch, local to this machine like the mode: on, the dispatcher pulls from the next list while the queue is short. */
export function PullLine({ project, on, target, onError }: { project: string; on: boolean; target: number; onError(e: string): void }) {
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(on);
  useEffect(() => setNow(on), [on]);
  const flip = (next: boolean) => {
    setBusy(true);
    setNow(next);
    post(scoped("/pull", project), { on: next })
      .catch((e: Error) => {
        setNow(!next);
        onError(e.message);
      })
      .finally(() => setBusy(false));
  };
  return (
    <Line label="pull from the next list" hint={`while fewer than ${target} issues are queued, the top of the next list is queued, one a pass. on this machine, not in the config`}>
      <span className={busy ? "opacity-60" : ""}>
        <OnOff on={now} onChange={flip} label="pull from the next list" />
      </span>
    </Line>
  );
}

export function TeamLine({ project, onError }: { project: string; onError(e: string): void }) {
  const [rows, setRows] = useState<Array<{ project: string; team: string | null }> | null>(null);
  const [value, setValue] = useState("");
  const load = () =>
    get<{ projects: Array<{ project: string; team: string | null }> }>("/api/projects")
      .then((r) => {
        setRows(r.projects);
        setValue(r.projects.find((p) => p.project === project)?.team ?? "");
      })
      .catch((e: Error) => onError(e.message));
  useEffect(() => {
    void load();
  }, [project]);
  if (!rows || rows.length < 2) return null;
  const known = teamNames(teamsOf(rows.map((r) => r.project), (p) => rows.find((r) => r.project === p)?.team ?? null));
  const kept = rows.find((p) => p.project === project)?.team ?? null;
  const commit = () => {
    const team = teamName(value);
    if (team === kept) return;
    post("/api/projects/team", { project, team })
      .then(() => load())
      .catch((e: Error) => onError(e.message));
  };
  return (
    <Line label="team" hint={<>groups this project with others on Home, in the header and in the selector; kept on <a href="#/machine">the machine</a>, not in the repository</>}>
      <input
        className="field w-56 max-md:w-full"
        aria-label="team"
        placeholder="no team"
        list="shogun-teams-settings"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
      />
      <datalist id="shogun-teams-settings">
        {known.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </Line>
  );
}

export function Line({ label, hint, error, children }: { label: string; hint?: React.ReactNode; error?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-8 gap-y-3 border-b border-border px-6 py-4 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] max-md:px-4">
      <div className="min-w-0">
        <div className={`text-15 font-medium ${/^[A-Z_]+$/.test(label) ? "verbatim" : ""}`}>{label}</div>
        {hint && <div className="mt-1 text-13 leading-relaxed text-muted">{hint}</div>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 self-center">
        {children}
        {error && <div className="w-full text-12 text-danger">{error}</div>}
      </div>
    </div>
  );
}

/** What auto-merge with no branch protection says while it is on: the boundary in plain words, until the owner says yes on this machine; quiet after. */
export const UNPROTECTED_LINE = "auto-merge is on with no branch protection: the guard and the sandbox are the boundary";

/** The standing line on Settings and setup while auto-merge is on with no branch protection. */
export function Unprotected({ acknowledged, busy, onAcknowledge, off, className = "border-t" }: { acknowledged: boolean; busy: boolean; onAcknowledge(): void; off: { href: string } | { onClick(): void }; className?: string }) {
  if (acknowledged) return <div className={`${className} border-border px-6 py-3 text-12 text-muted max-md:px-4`} data-unprotected="quiet">{UNPROTECTED_LINE}; you said yes on this machine</div>;
  return (
    <div className={`${className} flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-border px-6 py-3 max-md:px-4`} data-unprotected="ask">
      <span className="min-w-0 text-13 text-warning">{UNPROTECTED_LINE}</span>
      <span className="flex flex-wrap items-center gap-3">
        {"href" in off ? (
          <a href={off.href} className="text-13">
            turn auto-merge off →
          </a>
        ) : (
          <Button variant="ghost" disabled={busy} onClick={off.onClick}>
            turn auto-merge off
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={onAcknowledge}>
          {busy ? "saving" : "got it"}
        </Button>
      </span>
    </div>
  );
}

/** One of a few values, as joined buttons. */
function Choice<T extends string | boolean>({ value, options, onChange, label, className = "" }: { value: T; options: ReadonlyArray<readonly [T, string]>; onChange(next: T): void; label: string; className?: string }) {
  return (
    <div className={`seg ${className}`} role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Def({ value, of }: { value: unknown; of?: string }) {
  return (
    <span className="ml-1 inline-block whitespace-nowrap rounded-[2px] border border-border px-1.5 text-11 text-muted">
      default <span className="verbatim text-muted">{value === null || value === undefined ? "none" : String(value)}</span>
      {of && <>, {of}</>}
    </span>
  );
}

export function OnOff({ on, onChange, label }: { on: boolean; onChange(next: boolean): void; label: string }) {
  return <Choice label={label} className="seg-switch" value={on} options={[[true, "on"], [false, "off"]]} onChange={onChange} />;
}

function CheckRows({ checks }: { checks: Check[] }) {
  return (
    <>
      {checks.map((c) => (
        <div key={c.name} className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border px-6 py-3 last:border-b-0 max-md:px-4">
          <span className={`w-10 flex-none ${c.warn ? "text-warning" : c.ok ? "text-accent" : "text-danger"}`}>{c.warn ? "warn" : c.ok ? "ok" : "fail"}</span>
          <span className="w-44 flex-none font-medium">{c.name}</span>
          <span className="verbatim min-w-0 flex-1 text-muted max-md:basis-full">
            {c.detail}
            {(!c.ok || c.warn) && c.fix && (
              <span className="block text-text">
                <Links text={c.fix} />
              </span>
            )}
          </span>
        </div>
      ))}
    </>
  );
}

/** Whether the daemon is kept running (`shogun-flow install`): not a check, since a board in a terminal works as well. */
export function ServiceRow({ value }: { value: ServiceView | null }) {
  if (!value) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border px-6 py-3 max-md:px-4" role="status">
      <span className={`w-10 flex-none ${value.kept ? "text-accent" : "text-muted"}`}>{value.kept ? "yes" : "no"}</span>
      <span className="w-44 flex-none font-medium">kept running</span>
      <span className="verbatim min-w-0 flex-1 text-muted max-md:basis-full">{value.line}</span>
    </div>
  );
}

/** One variable of the environment file as the board edits it. A saved one's value is never read back: it can be replaced or removed. */
type EnvRow = { id: number; key: string; value: string; saved: boolean; replacing: boolean; removed: boolean };
let envRowId = 0;
const envRows = (env: EnvFileView | null): EnvRow[] => (env?.names ?? []).map((key) => ({ id: ++envRowId, key, value: "", saved: true, replacing: false, removed: false }));
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** What the rows change in the file, or null when nothing. */
function envChangeOf(rows: EnvRow[]): EnvChange | null {
  const set: Record<string, string> = {};
  const remove: string[] = [];
  for (const r of rows) {
    if (r.saved && r.removed) remove.push(r.key);
    else if (!r.removed && (!r.saved || r.replacing) && (r.key.trim() || r.value)) set[r.key.trim()] = r.value;
  }
  return Object.keys(set).length || remove.length ? { set, remove } : null;
}

/** What is wrong with each row before anything is sent, by `envrow.<id>`. The daemon checks again. */
function envRowErrors(rows: EnvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.removed || (r.saved && !r.replacing)) {
      if (!r.removed) seen.add(r.key);
      continue;
    }
    const key = r.key.trim();
    if (!key && !r.value) continue;
    if (!key) out[`envrow.${r.id}`] = "name the variable";
    else if (!ENV_NAME.test(key)) out[`envrow.${r.id}`] = "a name is letters, digits and _, not starting with a digit";
    else if (key.startsWith("SHOGUN_")) out[`envrow.${r.id}`] = "shogun-flow sets SHOGUN_ variables itself";
    else if (seen.has(key)) out[`envrow.${r.id}`] = `${key} is already in the list`;
    else if (/[\r\n\0]/.test(r.value)) out[`envrow.${r.id}`] = "a value is one line";
    else if (r.value.length > 4096) out[`envrow.${r.id}`] = "a value is at most 4096 characters";
    if (key) seen.add(key);
  }
  return out;
}

/** The variables sessions start with: one row each, add and remove. Values go to the file, never back. */
function EnvVars({ env, rows, setRows, errors, path, onPath }: { env: EnvFileView | null; rows: EnvRow[]; setRows(f: (rows: EnvRow[]) => EnvRow[]): void; errors: Record<string, string>; path: string; onPath(path: string): void }) {
  const [other, setOther] = useState(false);
  const edit = (id: number, patch: Partial<EnvRow>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const fieldError = (r: EnvRow) => errors[`envrow.${r.id}`] ?? errors[`env.${r.key.trim()}`];
  return (
    <Line
      label="environment"
      hint={
        <>
          variables every session of this project starts with: a cloud profile, another claude code config dir, a tool's settings. values are write-only: once saved, they can be replaced or removed, never shown.
        </>
      }
      error={errors["env.new"]}
    >
      <div className="grid w-full gap-2">
        {rows.map((r) =>
          r.removed ? (
            <div key={r.id} className="flex items-center gap-2 text-13">
              <span className="verbatim min-w-0 flex-1 truncate text-muted line-through">{r.key}</span>
              <span className="text-12 text-warning">removed on save</span>
              <Button variant="ghost" onClick={() => edit(r.id, { removed: false })}>
                undo
              </Button>
            </div>
          ) : (
            <div key={r.id} className="grid gap-1">
              <div className="flex items-center gap-2 max-md:flex-wrap">
                {r.saved ? (
                  <span className="field verbatim flex w-52 flex-none items-center max-md:w-full">{r.key}</span>
                ) : (
                  <input className="field verbatim w-52 flex-none max-md:w-full" aria-label="variable name" placeholder="e.g. AWS_PROFILE" spellCheck={false} autoComplete="off" value={r.key} onChange={(e) => edit(r.id, { key: e.target.value })} />
                )}
                {r.saved && !r.replacing ? (
                  <span className="field flex min-w-0 flex-1 items-center justify-between text-muted">
                    •••• set
                    <button type="button" className="text-12 text-muted hover:text-text" onClick={() => edit(r.id, { replacing: true })}>
                      replace
                    </button>
                  </span>
                ) : (
                  <input className="field verbatim min-w-0 flex-1" aria-label={`${r.key || "variable"} value`} placeholder={r.saved ? "the new value" : "value"} spellCheck={false} autoComplete="off" value={r.value} onChange={(e) => edit(r.id, { value: e.target.value })} />
                )}
                <Button variant="ghost" aria-label={`remove ${r.key || "this variable"}`} onClick={() => (r.saved ? edit(r.id, { removed: true }) : setRows((rs) => rs.filter((x) => x.id !== r.id)))}>
                  ✕
                </Button>
              </div>
              {fieldError(r) && <div className="text-12 text-danger">{fieldError(r)}</div>}
            </div>
          ),
        )}
        <div>
          <Button variant="ghost" onClick={() => setRows((rs) => [...rs, { id: ++envRowId, key: "", value: "", saved: false, replacing: false, removed: false }])}>
            + add a variable
          </Button>
        </div>
        {env?.error && <div className="verbatim text-12 text-danger">{env.error}</div>}
        {env && env.ignored.length > 0 && <div className="text-12 text-warning">ignored, shogun-flow sets these itself: {env.ignored.join(" ")}</div>}
        {env && env.logins.length > 0 && <div className="text-12 text-warning">{env.logins.join(", ")} in the environment file would give agents your GitHub login inside the sandbox; {env.logins.length === 1 ? "it's" : "they're"} not passed to sessions</div>}
        <div className="text-12 text-muted">
          {env ? (
            <>
              kept in <span className="verbatim text-muted">{env.path}</span>, readable by you only.{" "}
            </>
          ) : (
            <>
              kept in <span className="verbatim text-muted">~/.shogun/env/</span>, readable by you only, made when you first save one.{" "}
            </>
          )}
          <button type="button" className="text-muted underline decoration-dim underline-offset-2 hover:text-text" onClick={() => setOther((o) => !o)}>
            {other ? "keep it there" : "use another file"}
          </button>
        </div>
        {other && <input className="field verbatim w-full max-w-md" aria-label="environment file" placeholder="e.g. ~/.config/acme/widgets.env" value={path} onChange={(e) => onPath(e.target.value)} />}
      </div>
    </Line>
  );
}

/** The secrets the project's owner granted to runs: always (every session starts with it) or run by run, each with a way to take it back. Names only. */
export function GrantedSecrets({ grants, onRevoke, onForget }: { grants: GrantView[] | null; onRevoke(name: string): void; onForget(name: string): void }) {
  return (
    <Line
      label="secrets granted to runs"
      hint="what you gave a blocked run from its card. always: every session of this project starts with it. run by run: only the run you granted it to. a live session keeps a revoked secret until it starts again."
    >
      <div className="grid w-full gap-2">
        {!grants?.length && <span className="text-13 text-muted">none yet</span>}
        {grants?.map((g) => (
          <div key={g.name} className="flex items-center gap-2 max-md:flex-wrap" data-grant={g.name}>
            <span className="verbatim min-w-0 flex-1 truncate">{g.name}</span>
            <span className={`text-12 ${g.always ? "text-accent" : "text-muted"}`}>{g.always ? "always" : "run by run"}</span>
            {g.always && (
              <Button variant="ghost" aria-label={`revoke ${g.name}`} onClick={() => onRevoke(g.name)}>
                revoke
              </Button>
            )}
            <Button variant="danger" aria-label={`forget ${g.name}`} onClick={() => onForget(g.name)}>
              forget
            </Button>
          </div>
        ))}
      </div>
    </Line>
  );
}

/** The phone as the machine has it, in one line, and where it is set up: it is one for every project. */
export function PhoneLine({ machine }: { machine: MachineView | null }) {
  const phone = machine?.phone;
  const text = !phone ? "reading the machine's phone" : !phone.set ? "not set up yet: set it up once, for every project" : !phone.on ? "turned off for every project" : `on for every project, through ${phone.server.replace(/^https?:\/\//, "")}`;
  return (
    <Line label="your phone" hint="set up once on this machine, for every project: the topic, the code to scan, a test">
      <span className={`text-13 ${phone && (!phone.set || !phone.on) ? "text-warning" : "text-muted"}`}>{text}</span>
      <a href="#/machine" className="text-13">
        the machine's phone settings →
      </a>
    </Line>
  );
}

/** The labels that keep an issue from starting: one chip each, removed with its ✕, added by name. */
export function SkipLabels({ value, error, onChange }: { value: string[]; error?: string; onChange(next: string[]): void }) {
  const [name, setName] = useState("");
  const add = () => {
    const next = [...value];
    for (const label of name.split(",").map((l) => l.trim())) {
      if (label && !next.some((l) => l.toLowerCase() === label.toLowerCase())) next.push(label);
    }
    if (next.length > value.length) onChange(next);
    setName("");
  };
  return (
    <Line label="skip labels" hint="an issue carrying any of these never starts, to be built or planned" error={error}>
      <div className="grid w-full gap-2">
        {value.length === 0 ? (
          <span className="text-13 text-muted">none</span>
        ) : (
          <div className="flex flex-wrap gap-2">
            {value.map((l) => (
              <span key={l} className="verbatim inline-flex items-center gap-1 rounded-[2px] border border-border px-2 py-0.5 text-13">
                {l}
                <button type="button" className="text-12 text-muted hover:text-text" aria-label={`remove ${l}`} onClick={() => onChange(value.filter((x) => x !== l))}>
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input className="field verbatim w-56 max-md:w-full" aria-label="a label to skip" placeholder={value.length ? "another label" : "e.g. blocked, on hold"} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="ghost" disabled={!name.trim()}>
            + add
          </Button>
        </form>
      </div>
    </Line>
  );
}

/** The MCP servers the project allows its sessions, from the committed config: none by default, and a warning when there are. */
export function McpServers({ value }: { value: Config["agent"]["mcpServers"] }) {
  const servers = Object.entries(value ?? {});
  return (
    <Line label="mcp servers" hint={<>what a session may use beyond its shell and file tools: <span className="verbatim">agent.mcpServers</span> in shogun.config.json. yours from claude code or codex are never loaded.</>}>
      {servers.length ? (
        <div className="grid min-w-0 gap-1 text-13">
          {servers.map(([name, s]) => (
            <div key={name} className="min-w-0 break-words">
              <span className="verbatim text-text">{name}</span> <span className="verbatim text-muted">{"url" in s ? s.url : [s.command, ...s.args].join(" ")}</span>
            </div>
          ))}
          <div className="text-warning" role="status">
            {MCP_WARNING}
          </div>
        </div>
      ) : (
        <span className="text-13 text-muted">none: sessions get no mcp tools</span>
      )}
    </Line>
  );
}

/** The settings and role files not committed yet: committing them shares them with the team. */
export function UncommittedLine({ value }: { value: Uncommitted | null }) {
  if (!value || (!value.keys.length && !value.roles.length)) return null;
  const n = value.keys.length;
  const r = value.roles.length;
  return (
    <div className="mb-3 rounded-[4px] border border-border bg-surface px-4 py-3 text-13 text-warning max-md:mx-4" role="status">
      {n > 0 && (
        <div>
          {n} {n === 1 ? "setting isn't" : "settings aren't"} committed: commit <span className="verbatim text-muted">shogun.config.json</span> to share {n === 1 ? "it" : "them"}.{" "}
          <span className="verbatim text-muted">{value.keys.join(" ")}</span>
        </div>
      )}
      {r > 0 && (
        <div className={n ? "mt-1" : ""}>
          {r} {r === 1 ? "role file isn't" : "role files aren't"} committed: commit <span className="verbatim text-muted">.shogun/roles/</span> to share {r === 1 ? "it" : "them"}.{" "}
          <span className="verbatim text-muted">{value.roles.join(" ")}</span>
        </div>
      )}
    </div>
  );
}

/** Models each agent takes by name; anything else is typed in. */
const MODELS: Record<string, Array<[string, string]>> = {
  claude: [
    ["opus", "opus, the latest"],
    ["sonnet", "sonnet, the latest"],
    ["haiku", "haiku, the latest"],
    ["claude-opus-5-5", "claude-opus-5-5"],
    ["claude-sonnet-5-5", "claude-sonnet-5-5"],
    ["claude-haiku-4-5", "claude-haiku-4-5"],
    ["claude-fable-5-1", "claude-fable-5-1"],
  ],
  codex: [],
};

/** The model: the agent's default, one it takes by name, or another typed in. */
function ModelPick({ kind, value, error, onChange }: { kind: string; value: string; error?: string; onChange(v: string): void }) {
  const known = MODELS[kind] ?? [];
  const [typing, setTyping] = useState(() => !!value && !known.some(([v]) => v === value));
  const custom = typing || (!!value && !known.some(([v]) => v === value));
  return (
    <Line label="model" hint="which model the agent runs on" error={error}>
      <select
        className="field w-64 max-md:w-full"
        aria-label="model"
        value={custom ? "__other" : value}
        onChange={(e) => {
          const v = e.target.value;
          setTyping(v === "__other");
          onChange(v === "__other" || v === "" ? "" : v);
        }}
      >
        <option value="">the agent's default</option>
        {known.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
        <option value="__other">other…</option>
      </select>
      {custom && <input className="field verbatim w-56 max-md:w-full" aria-label="model name" placeholder={kind === "codex" ? "a codex model" : "claude-…"} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Line>
  );
}

/** A text or number field of the config, its default said once, beside the label. */
function Text({ path, label, hint, def, defOf, placeholder, wide, value, error, onChange }: { path: string; label: string; hint: string; def?: unknown; defOf?: string; placeholder?: string; wide?: boolean; value: unknown; error?: string; onChange(path: string, value: string): void }) {
  return (
    <Line
      label={label}
      hint={
        <>
          {hint}
          {def !== undefined && <Def value={def} of={defOf} />}
        </>
      }
      error={error}
    >
      <input className={`field ${wide ? "w-full max-w-md" : "w-56"} max-md:w-full`} aria-label={label} inputMode={NUMBERS.has(path) ? "decimal" : undefined} value={String(value ?? "")} placeholder={placeholder} onChange={(e) => onChange(path, e.target.value)} />
    </Line>
  );
}

/** A secret: where it comes from, a write-only field to set or replace it, and clear. */
export function Secret({ secret, onChange, onError }: { secret: SecretView | undefined; onChange(s: SecretView[]): void; onError(e: string): void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!secret) return null;
  const send = (v: string | null) =>
    post<{ secrets: SecretView[] }>(`/api/secrets/${secret.name}`, { value: v })
      .then((r) => {
        setValue("");
        setError(null);
        onChange(r.secrets);
      })
      .catch((e: Error) => (e instanceof ApiError ? setError(e.message) : onError(e.message)));
  const status =
    secret.source === "env" ? (
      <span className="text-accent">set from the environment</span>
    ) : secret.source === "board" ? (
      <span className="text-accent">set on the board{secret.last4 ? ` · …${secret.last4}` : ""}</span>
    ) : (
      <span className="text-warning">not set</span>
    );
  return (
    <Line label={secret.name} hint={secret.what} error={secret.error ?? error ?? undefined}>
      <span className="w-full text-12">
        {status}
        {secret.source === "env" && <span className="text-muted"> · the exported variable wins while it is set</span>}
      </span>
      <form
        className="flex min-w-0 flex-1 flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) void send(value.trim());
        }}
      >
        <input className="field verbatim w-full max-w-sm" type="password" autoComplete="off" spellCheck={false} aria-label={secret.name} value={value} onChange={(e) => setValue(e.target.value)} placeholder={secret.source === "board" ? "replace it" : "paste it here"} />
        <Button type="submit" disabled={!value.trim()}>
          {secret.source === "board" ? "replace" : "set"}
        </Button>
        {secret.source === "board" && (
          <Button variant="danger" onClick={() => void send(null)}>
            clear
          </Button>
        )}
      </form>
    </Line>
  );
}

/** How a section's panel is headed when the settings are stacked on another page: the setup's numbered titles, its state's line and mark. */
export type Head = { title: ReactNode; about?: ReactNode; mark?: ReactNode };

/** What a wizard needs of the stacked sections: whether one has unsaved changes, and to save it (true when it saved). */
export interface SectionControls {
  dirty(t: Tab): boolean;
  save(t: Tab): Promise<boolean>;
  saving: boolean;
}

/**
 * The settings: one section at a time with the list of them at left (`tabs`), or the given
 * sections stacked in that order, each panel anchored at `setup-<section>` (`stacked`, the setup page).
 * `onSaved` hears every change that may move the setup: a save, a secret, the checks run again.
 */
export function Settings({ state, tab: asked, onError, layout = "tabs", sections = [], heads = {}, onSaved, onAgain, footer }: { state: State; tab: string | null; onError(e: string): void; layout?: "tabs" | "stacked"; sections?: Tab[]; heads?: Partial<Record<Tab, Head>>; onSaved?(): void; onAgain?(): void; footer?(controls: SectionControls): ReactNode }) {
  const tab = settingsTab(asked);
  const [view, setView] = useState<ConfigView | null>(null);
  const [draft, setDraft] = useState<Config | null>(null);
  const [cap, setCap] = useState("");
  const [readyBy, setReadyBy] = useState<"label" | "state">("label");
  const [secrets, setSecrets] = useState<SecretView[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Partial<Record<SectionName, Note>>>({});
  const [saving, setSaving] = useState<SectionName | null>(null);
  const [trackerChecks, setTrackerChecks] = useState<Check[] | null | "checking">(null);
  const [machine, setMachine] = useState<MachineView | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [service, setService] = useState<ServiceView | null>(null);
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [grants, setGrants] = useState<GrantView[] | null>(null);
  const [again, setAgain] = useState<"idle" | "confirm" | "sending">("idle");
  const [roles, setRoles] = useState<Role[]>([]);
  const [drift, setDrift] = useState<Uncommitted | null>(null);
  /** The daemon's question before auto-merge goes on with no branch protection. */
  const [unprotectedAsk, setUnprotectedAsk] = useState<string | null>(null);
  const [unprotectedBusy, setUnprotectedBusy] = useState(false);

  const load = () => {
    Promise.all([get<ConfigView>(scoped("/config")), get<{ secrets: SecretView[] }>("/api/secrets")])
      .then(([v, s]) => {
        setView(v);
        const draft = structuredClone(v.config);
        // Not chosen on this machine yet: the shared config's answer is picked as the suggestion, to be saved.
        if (!draft.agent.permissions && v.shared.permissions) draft.agent.permissions = v.shared.permissions;
        setDraft(draft);
        setCap(String(v.home.maxAgents));
        setReadyBy(v.config.tracker.readyState ? "state" : "label");
        setSecrets(s.secrets);
        setEnv(envRows(v.envFile));
      })
      .catch((e: Error) => onError(e.message));
    get<{ roles: Role[] }>(scoped("/roles"))
      .then((r) => setRoles(r.roles))
      .catch(() => {});
    get<{ grants: GrantView[] }>(scoped("/grants"))
      .then((r) => setGrants(r.grants))
      .catch(() => setGrants(null));
    get<MachineView>("/api/machine")
      .then(setMachine)
      .catch(() => setMachine(null));
  };
  const loadChecks = () => {
    setChecks(null);
    get<{ service: ServiceView }>("/api/service")
      .then((r) => setService(r.service))
      .catch(() => setService(null));
    get<{ checks: Check[] }>(scoped("/checks"))
      .then((r) => {
        setChecks(r.checks);
        onSaved?.();
      })
      .catch((e: Error) => onError(e.message));
  };
  const loadDrift = () => {
    get<{ uncommitted: Uncommitted | null }>(scoped("/uncommitted"))
      .then((r) => setDrift(r.uncommitted))
      .catch(() => {});
  };
  useEffect(() => {
    load();
    loadChecks();
    loadDrift();
  }, [state.project]);
  // A commit happens in a terminal: coming back to the board reads it again.
  useEffect(() => {
    window.addEventListener("focus", loadDrift);
    return () => window.removeEventListener("focus", loadDrift);
  }, [state.project]);

  if (!view || !draft) return <div className="px-3 py-2 text-muted">loading settings</div>;
  const saved = view.config;
  const d = (path: string) => at(draft, path);
  const set = (path: string, value: unknown) =>
    setDraft((cur) => {
      const next = structuredClone(cur!) as unknown as Tree;
      nest(next, path, value);
      return next as unknown as Config;
    });

  /** The patch a section would send: its fields whose draft differs from what is saved. */
  const patchOf = (section: SectionName): Tree | null => {
    const patch: Tree = {};
    let n = 0;
    for (const path of SECTIONS[section]) {
      let value = outgoing(path, d(path));
      if (path === "tracker.readyState" && readyBy === "label") value = null;
      if (same(value, at(saved, path))) continue;
      nest(patch, path, value);
      n++;
    }
    return n ? patch : null;
  };
  const capChanged = cap.trim() !== String(view.home.maxAgents);
  const envChange = envChangeOf(env);
  const dirty = (section: SectionName) => !!patchOf(section) || (section === "dispatch" && capChanged) || (section === "tracker" && readyBy === "state" && !d("tracker.readyState")) || (section === "agent" && !!envChange);

  const save = async (section: SectionName, unprotected = false): Promise<boolean> => {
    if (section === "tracker" && readyBy === "state" && !String(d("tracker.readyState") ?? "").trim()) {
      setErrors((e) => ({ ...e, "tracker.readyState": "name the state that means ready" }));
      return false;
    }
    const cleared = Object.fromEntries(Object.entries(errors).filter(([k]) => !(SECTIONS[section] as readonly string[]).includes(k) && !(section === "dispatch" && k === "home.maxAgents") && !(section === "agent" && k.startsWith("env"))));
    if (section === "agent") {
      const wrong = envRowErrors(env);
      if (Object.keys(wrong).length) {
        setErrors({ ...cleared, ...wrong });
        setNotes((n) => ({ ...n, agent: { text: "not saved: check the variables marked", tone: "danger" } }));
        return false;
      }
    }
    setSaving(section);
    try {
      let home = view.home;
      if (section === "dispatch" && capChanged) {
        const n = Number(cap);
        if (!Number.isInteger(n) || n < 1 || n > 50) throw new ApiError("check the fields marked", { "home.maxAgents": "a whole number from 1 to 50" });
        home = (await post<{ home: { maxAgents: number } }>("/api/machine", { maxAgents: n })).home;
      }
      const patch = patchOf(section);
      const r = patch ? await post<{ config: Config; reserved: boolean; warning: string | null; envFile: EnvFileView | null }>(scoped("/config"), { patch, unprotected }) : null;
      const config = r?.config ?? saved;
      let envFile = r ? r.envFile : view.envFile;
      // The variables go after the config, so a new file path is where they land.
      if (section === "agent" && envChange) {
        envFile = (await post<{ envFile: EnvFileView | null }>(scoped("/env"), envChange)).envFile;
        setEnv(envRows(envFile));
      }
      const configNow = section === "agent" && envChange && envFile && !config.agent.envFile ? { ...config, agent: { ...config.agent, envFile: envFile.path } } : config;
      if (section === "roles") setUnprotectedAsk(null);
      setView({ ...view, config: configNow, home, envFile, unprotectedAcknowledged: view.unprotectedAcknowledged || unprotected });
      setCap(String(home.maxAgents));
      setDraft((cur) => {
        const next = structuredClone(cur!) as unknown as Tree;
        for (const path of SECTIONS[section]) nest(next, path, at(configNow, path));
        return next as unknown as Config;
      });
      setErrors(cleared);
      const what = section === "tracker" ? "tracker" : section === "dispatch" ? "base branch" : "agent";
      setNotes((n) => ({
        ...n,
        [section]: r?.warning ? { text: r.warning, tone: "warning" } : r?.reserved ? { text: `saved. the project is served again with the new ${what}; running sessions went on.`, tone: "ok" } : { text: section === "dispatch" && capChanged && !patch ? "saved to the machine's config.json" : "saved to shogun.config.json", tone: "ok" },
      }));
      if (section === "tracker") setTrackerChecks(null);
      loadDrift();
      onSaved?.();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.ask === "unprotected") {
        setUnprotectedAsk(e.message);
        setNotes((n) => ({ ...n, [section]: { text: "not saved: auto-merge waits for your answer", tone: "warning" } }));
      } else if (e instanceof ApiError && Object.keys(e.fields).length) {
        setErrors({ ...cleared, ...e.fields });
        setNotes((n) => ({ ...n, [section]: { text: "not saved: check the fields marked", tone: "danger" } }));
      } else setNotes((n) => ({ ...n, [section]: { text: `not saved: ${(e as Error).message}`, tone: "danger" } }));
      return false;
    } finally {
      setSaving(null);
    }
  };

  /** The owner's yes, on this machine, to auto-merge already on with no branch protection: the line goes quiet. */
  const acknowledgeUnprotected = () => {
    setUnprotectedBusy(true);
    post(scoped("/setup/unprotected"))
      .then(() => setView((v) => (v ? { ...v, unprotectedAcknowledged: true } : v)))
      .catch((e: Error) => onError(e.message))
      .finally(() => setUnprotectedBusy(false));
  };
  /** Auto-merge off at once, without the rest of the section's unsaved changes. */
  const turnAutoMergeOff = () => {
    setUnprotectedBusy(true);
    post<{ config: Config }>(scoped("/config"), { patch: { merge: { auto: false } } })
      .then((r) => {
        setView((v) => (v ? { ...v, config: r.config } : v));
        set("merge.auto", false);
        onSaved?.();
      })
      .catch((e: Error) => onError(e.message))
      .finally(() => setUnprotectedBusy(false));
  };

  /** The foot of a section: what it is about or its own actions at left, its note and save at right. */
  const Footer = ({ section, children }: { section: SectionName; children?: React.ReactNode }) => {
    const note = notes[section];
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 bg-bg px-6 py-3 max-md:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
        <div className="flex flex-wrap items-center gap-3">
          {note && <span className={`text-12 ${note.tone === "ok" ? "text-muted" : note.tone === "warning" ? "text-warning" : "text-danger"}`}>{note.text}</span>}
          {!note && dirty(section) && <span className="text-12 text-warning">not saved</span>}
          {/* A wizard saves with its own next button. */}
          {!footer && (
            <Button variant={dirty(section) ? "primary" : "secondary"} disabled={!dirty(section) || saving !== null} onClick={() => void save(section)}>
              {saving === section ? "saving" : "save"}
            </Button>
          )}
        </div>
      </div>
    );
  };

  const linear = d("tracker.kind") === "linear";
  const codex = d("agent.kind") === "codex";
  // Under auto a builder may land on Codex, so its key is offered; the permission texts stay Claude Code's, the agent every other role runs on.
  const codexToo = codex || d("agent.kind") === "auto";
  const secret = (name: SecretView["name"]) => <Secret
      secret={secrets.find((s) => s.name === name)}
      onChange={(s) => {
        setSecrets(s);
        onSaved?.();
      }}
      onError={onError}
    />;
  const defaults = view.defaults;
  const hint = (text: React.ReactNode) => <span className="text-12 text-muted">{text}</span>;

  /** Each section as one panel, headed by its own name or by what the page stacking it gives. */
  const head = (t: Tab) => ({ id: layout === "stacked" ? `setup-${t}` : undefined, title: heads[t]?.title ?? SECTION_NAMES[t], about: heads[t]?.about ?? ABOUT[t], mark: heads[t]?.mark });
  const panels: Record<Tab, () => ReactNode> = {
    tracker: () => (
      <Panel {...head("tracker")}>
        <Line label="issues come from" hint="pull requests stay on github either way" error={errors["tracker.kind"]}>
          <Choice label="issues come from" value={d("tracker.kind") as string} options={[["github", "github"], ["linear", "linear"]]} onChange={(k) => set("tracker.kind", k)} />
        </Line>
        {linear && (
          <>
            <Text path="tracker.team" value={d("tracker.team")} error={errors["tracker.team"]} onChange={set} label="team" hint="the team's key, the ENG in ENG-123" placeholder="e.g. ENG" />
            <Line label="ready means" hint="what puts an issue in the queue" error={errors["tracker.readyState"]}>
              <Choice label="ready means" value={readyBy} options={[["label", "a label"], ["state", "a state"]]} onChange={(k) => setReadyBy(k as "label" | "state")} />
              {readyBy === "state" ? (
                <input className="field w-56 max-md:w-full" aria-label="ready state" value={String(d("tracker.readyState") ?? "")} placeholder="e.g. Todo" onChange={(e) => set("tracker.readyState", e.target.value)} />
              ) : (
                hint(
                  <>
                    the ready label, <span className="verbatim text-muted">{String(d("tracker.readyLabel"))}</span>, set under labels
                  </>,
                )
              )}
            </Line>
            <Text path="tracker.workingState" value={d("tracker.workingState")} error={errors["tracker.workingState"]} onChange={set} label="in progress state" hint="where a claimed issue moves" def={STATE_DEFAULTS["tracker.workingState"]} />
            <Text path="tracker.reviewState" value={d("tracker.reviewState")} error={errors["tracker.reviewState"]} onChange={set} label="in review state" hint="where an issue moves when its pull request is handed over" def={STATE_DEFAULTS["tracker.reviewState"]} />
            {secret("LINEAR_API_KEY")}
          </>
        )}
        <SkipLabels value={(d("tracker.skipLabels") as string[] | undefined) ?? []} error={errors["tracker.skipLabels"] ?? Object.entries(errors).find(([k]) => k.startsWith("tracker.skipLabels."))?.[1]} onChange={(v) => set("tracker.skipLabels", v)} />
        <Line label="comment on issues" hint={<>say on the issue when a run starts and ends <Def value={defaults.tracker.comment ? "on" : "off"} /></>}>
          <OnOff label="comment on issues" on={!!d("tracker.comment")} onChange={(v) => set("tracker.comment", v)} />
        </Line>
        {linear && trackerChecks === "checking" && <div className="border-b border-border px-6 py-3 text-muted max-md:px-4">checking the key, the team and its states</div>}
        {linear && Array.isArray(trackerChecks) && (
          <div className="border-b border-border">
            <CheckRows checks={trackerChecks} />
          </div>
        )}
        <Footer section="tracker">
          {linear && (
            <Button
              disabled={trackerChecks === "checking" || dirty("tracker")}
              title={dirty("tracker") ? "save first" : undefined}
              onClick={() => {
                setTrackerChecks("checking");
                post<{ checks: Check[] }>(scoped("/tracker/check"))
                  .then((r) => setTrackerChecks(r.checks))
                  .catch((e: Error) => setTrackerChecks([{ name: "linear", ok: false, detail: e.message }]));
              }}
            >
              {trackerChecks === "checking" ? "checking" : "check linear"}
            </Button>
          )}
        </Footer>
      </Panel>
    ),

    agent: () => (
      <Panel {...head("agent")}>
        <Line label="agent" hint="what every role runs on, unless its role names another; auto: a builder takes the account with the most room, claude code's or codex's, every other role runs on claude code" error={errors["agent.kind"]}>
          <Choice
            label="agent"
            value={d("agent.kind") as string}
            options={[["claude", "claude code"], ["codex", "codex"], ["auto", "auto"]]}
            onChange={(k) => {
              // A model is one agent's: another agent starts on its own default.
              if (k !== d("agent.kind")) set("agent.model", null);
              set("agent.kind", k);
            }}
          />
        </Line>
        <ModelPick key={String(d("agent.kind"))} kind={String(d("agent.kind"))} value={String(d("agent.model") ?? "")} error={errors["agent.model"]} onChange={(v) => set("agent.model", v)} />
        <TriageLine roles={roles} agent={String(d("agent.kind"))} off={(d("roles.off") as string[] | undefined) ?? []} />
        {secret("OPENAI_API_KEY")}
        <EnvVars env={view.envFile} rows={env} setRows={setEnv} errors={errors} path={String(d("agent.envFile") ?? "")} onPath={(v) => set("agent.envFile", v)} />
        <GrantedSecrets
          grants={grants}
          onRevoke={(name) => void post<{ grants: GrantView[] }>(scoped(`/grants/${encodeURIComponent(name)}/revoke`)).then((r) => setGrants(r.grants)).catch((e: Error) => onError(e.message))}
          onForget={(name) => void post<{ grants: GrantView[] }>(scoped(`/grants/${encodeURIComponent(name)}/forget`)).then((r) => setGrants(r.grants)).catch((e: Error) => onError(e.message))}
        />
        <McpServers value={saved.agent.mcpServers} />
        <Line
          label="local stack"
          hint={
            <>
              each run may start the app on ports of its own and reach it on this machine, to capture what its issue needs <Def value="off" />
              {view.shared.localStack && !saved.agent.localStack && !d("agent.localStack") && <span className="mt-1 block text-warning">the shared config turns it on. each machine chooses for itself: turn it on and save to open it here.</span>}
            </>
          }
          error={errors["agent.localStack"]}
        >
          <OnOff label="local stack" on={!!d("agent.localStack")} onChange={(v) => set("agent.localStack", v)} />
        </Line>
        {/* The trade, read before the save opens it: said plainly while turning it on, quiet once it is. */}
        {!!d("agent.localStack") && (
          <div className={`border-b border-border px-6 py-3 text-13 leading-relaxed max-md:px-4 ${saved.agent.localStack ? "text-muted" : "text-text"}`} data-local-stack>
            {LOCAL_STACK}
          </div>
        )}
        <div className="border-b border-border px-6 py-4 max-md:px-4">
          <div className="text-15 font-medium">how agents may act</div>
          <div className="mt-1 text-13 text-muted">{saved.agent.permissions ? "what an agent may do without asking you, on this machine" : view.shared.permissions ? <span className="text-warning">the shared config says prompts {view.shared.permissions === "auto" ? "off" : "on"}, picked below. each machine chooses for itself: save to choose it here.</span> : <span className="text-warning">nothing is chosen yet. agents do not start until you choose.</span>}</div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {MODES.map((m) => (
              <button key={m.value} type="button" className="option" aria-pressed={d("agent.permissions") === m.value} onClick={() => set("agent.permissions", m.value)}>
                <span className="dot mt-1.5 flex-none" aria-hidden="true" style={d("agent.permissions") === m.value ? { background: "var(--color-accent)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span className="min-w-0">
                  <span className="block text-15 font-medium">{m.title}</span>
                  <span className="mt-1 block text-13 leading-relaxed text-muted">{m.value === "ask" ? (codex ? CODEX_ASK : m.text) : codex ? m.text : `${m.text} ${CLOSED_FILES}`}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="mt-4 grid gap-1 text-13 leading-relaxed text-muted" data-trust>
            <span className="text-text">either way</span>
            <span>{TRUST}</span>
            <span>{TRUST_BREAKS}</span>
            <span>{BOUNDARY}</span>
          </div>
        </div>
        <Footer section="agent">{hint("applies to runs that start after it")}</Footer>
      </Panel>
    ),

    roles: () => (
      <Panel {...head("roles")}>
        {roles.map((r) => {
          const offList = (d("roles.off") as string[] | undefined) ?? [];
          const onList = (d("roles.on") as string[] | undefined) ?? [];
          const sw = ROLE_SWITCHES[r.name];
          // A role off by default (`default: off` in its file) is on only by name in `roles.on`; any other is off by name in `roles.off`.
          const on = sw ? !!d(sw) : r.defaultOff ? onList.includes(r.name) && !offList.includes(r.name) : !offList.includes(r.name);
          const flip = (v: boolean) => {
            if (sw) return set(sw, v);
            if (r.defaultOff) return set("roles.on", v ? [...new Set([...onList, r.name])] : onList.filter((n) => n !== r.name));
            set("roles.off", v ? offList.filter((n) => n !== r.name) : [...offList, r.name]);
          };
          const builds = r.trigger?.kind === "place" && r.trigger.place === "build";
          return (
            <Line
              key={r.name}
              label={r.title}
              hint={
                <>
                  runs <span className="verbatim text-text">{r.when}</span>
                  {r.description && <span className="mt-1 block text-12 text-muted">{r.description}</span>}
                </>
              }
              error={r.error ?? undefined}
            >
              {r.error ? (
                hint("refused, it never runs: fix the file in .shogun/roles/")
              ) : !r.trigger ? (
                hint("its file names no on: trigger, so nothing starts it")
              ) : builds ? (
                hint("always on: it builds every ready issue")
              ) : (
                <OnOff label={r.title} on={on} onChange={flip} />
              )}
            </Line>
          );
        })}
        <Line
          label="merge on its own"
          hint={
            <>
              once the reviewer said <span className="verbatim">REVIEW OK</span>, its checks are green and it merges cleanly. the label <span className="verbatim">{saved.tracker.holdLabel}</span> keeps a pull request for you; {SECOND_CHANGES}; agents never merge <Def value="off" />
            </>
          }
        >
          <OnOff
            label="merge on its own"
            on={!!d("merge.auto")}
            onChange={(v) => {
              setUnprotectedAsk(null);
              set("merge.auto", v);
            }}
          />
        </Line>
        {unprotectedAsk && d("merge.auto") ? (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-6 py-3 max-md:px-4">
            <span className="text-13 text-warning">{unprotectedAsk}</span>
            <span className="flex flex-wrap gap-2">
              <Button
                variant="ghost"
                disabled={saving !== null}
                onClick={() => {
                  setUnprotectedAsk(null);
                  set("merge.auto", false);
                }}
              >
                keep it off
              </Button>
              <Button variant="secondary" disabled={saving !== null} onClick={() => void save("roles", true)}>
                {saving === "roles" ? "turning it on" : "turn it on anyway"}
              </Button>
            </span>
          </div>
        ) : saved.merge.auto && checks?.some((c) => c.name === "branch protection" && c.ok && c.warn) ? (
          <Unprotected className="border-b" acknowledged={view.unprotectedAcknowledged} busy={unprotectedBusy} onAcknowledge={acknowledgeUnprotected} off={{ onClick: turnAutoMergeOff }} />
        ) : null}
        <Line label="merge method" hint={<>how a pull request is merged <Def value={defaults.merge.method} /></>}>
          <Choice label="merge method" value={d("merge.method") as string} options={METHODS.map((m) => [m, m] as const)} onChange={(m) => set("merge.method", m)} />
        </Line>
        <Footer section="roles" />
      </Panel>
    ),

    phone: () => (
      <Panel {...head("phone")}>
        <Line label="this project's cards" hint={<>send this project's urgent cards to your phone: a question, a permission, a run that stopped <Def value="on" /></>}>
          <OnOff label="this project's cards" on={!!d("notify.ntfy.enabled")} onChange={(v) => set("notify.ntfy.enabled", v)} />
        </Line>
        <PhoneLine machine={machine} />
        <Footer section="phone" />
      </Panel>
    ),

    dispatch: () => (
      <Panel {...head("dispatch")}>
        <Text path="dispatch.maxAgents" value={d("dispatch.maxAgents")} error={errors["dispatch.maxAgents"]} onChange={set} label="agents at once" hint="this project's cap on agents at work, 1 to 20; a run waiting for you holds no place" def={defaults.dispatch.maxAgents} />
        <Line label="machine-wide cap" hint={<>every project's runs together, 1 to 50, also on <a href="#/machine">the machine's settings</a> <Def value={view.homeDefaults.maxAgents} /></>} error={errors["home.maxAgents"]}>
          <input className="field w-56 max-md:w-full" aria-label="machine-wide cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} />
        </Line>
        <Text path="dispatch.intervalSec" value={d("dispatch.intervalSec")} error={errors["dispatch.intervalSec"]} onChange={set} label="looks every" hint="seconds between looks for ready issues, 15 to 600" def={defaults.dispatch.intervalSec} />
        <Text path="review.rounds" value={d("review.rounds")} error={errors["review.rounds"]} onChange={set} label="review rounds" hint="times a review requesting changes goes back to a builder, 0 to 10; after that it goes to you" def={defaults.review.rounds} />
        <Text path="workspace.baseBranch" value={d("workspace.baseBranch")} error={errors["workspace.baseBranch"]} onChange={set} label="base branch" hint={saved.workspace.baseBranch ? "where runs start from and pull requests go, the repository's default branch when empty. it must exist here or on origin" : "where runs start from and pull requests go. it must exist here or on origin"} def={saved.workspace.baseBranch ? undefined : state.baseBranch} defOf="the repository's" />
        <Text path="codeHost.deployWorkflow" value={d("codeHost.deployWorkflow")} error={errors["codeHost.deployWorkflow"]} onChange={set} label="deploy workflow" hint="the workflow, by file name or name, whose runs on the base branch take a merge live; empty: deploys are not followed" />
        <Text path="codeHost.deployStatus" value={d("codeHost.deployStatus")} error={errors["codeHost.deployStatus"]} onChange={set} label="deploy status" hint="the commit status on the base branch that says a deploy finished, for a deployer outside the workflows; set this or the workflow, not both" />
        <Text path="dispatch.maxCpuBusy" value={d("dispatch.maxCpuBusy")} error={errors["dispatch.maxCpuBusy"]} onChange={set} label="cpu limit" hint="no new start while the share of the CPU in use over the last minute is above it, 0 to 1" def={defaults.dispatch.maxCpuBusy} />
        <Text path="dispatch.maxLoadPerCore" value={d("dispatch.maxLoadPerCore")} error={errors["dispatch.maxLoadPerCore"]} onChange={set} label="load limit" hint="only where the CPU in use cannot be read: no new start while the load per core is above it" def={defaults.dispatch.maxLoadPerCore} />
        <Text path="dispatch.minFreeMemory" value={d("dispatch.minFreeMemory")} error={errors["dispatch.minFreeMemory"]} onChange={set} label="memory limit" hint="no new start while free memory is below this share, 0 to 1" def={defaults.dispatch.minFreeMemory} />
        <Text path="dispatch.testWorkers" value={d("dispatch.testWorkers")} error={errors["dispatch.testWorkers"]} onChange={set} label="test workers" hint="workers each session's test runners may use at once; empty: the machine's cores shared by its cap of agents; 0: no limit set" />
        <Text path="dispatch.keepRunsDays" value={d("dispatch.keepRunsDays")} error={errors["dispatch.keepRunsDays"]} onChange={set} label="keep run folders" hint="days a finished run's folder in .shogun/runs stays; its history stays on the board" def={defaults.dispatch.keepRunsDays} />
        <PullLine project={state.project} on={state.settings.pull} target={state.settings.pullTarget} onError={onError} />
        <div className="flex items-start gap-4 px-page py-4" data-goal-row>
          <div className="w-56 flex-none max-md:w-full">
            <div className="text-15">goal</div>
            <div className="text-13 text-muted">one paragraph the product manager reads the backlog against; also on Planning</div>
          </div>
          <GoalEditor project={state.project} goal={state.settings.goal} onError={onError} />
        </div>
        <Text path="dispatch.pull" value={d("dispatch.pull")} error={errors["dispatch.pull"]} onChange={set} label="pull target" hint="issues the pull keeps queued ahead of the builders, to build or to plan; twice the cap when empty" def={state.settings.pullTarget} defOf="twice the cap," />
        <TeamLine project={state.project} onError={onError} />
        <Footer section="dispatch">{hint("a new base branch applies to runs that start after it")}</Footer>
      </Panel>
    ),

    labels: () => (
      <Panel {...head("labels")}>
        <Text path="tracker.readyLabel" value={d("tracker.readyLabel")} error={errors["tracker.readyLabel"]} onChange={set} label="ready" hint="an open issue with it joins the queue" def={defaults.tracker.readyLabel} />
        <Text path="tracker.planLabel" value={d("tracker.planLabel")} error={errors["tracker.planLabel"]} onChange={set} label="plan" hint="an issue with it gets a planner first" def={defaults.tracker.planLabel} />
        <Text path="tracker.workingLabel" value={d("tracker.workingLabel")} error={errors["tracker.workingLabel"]} onChange={set} label="working" hint="on an issue while a run works on it" def={defaults.tracker.workingLabel} />
        <Text path="tracker.reviewLabel" value={d("tracker.reviewLabel")} error={errors["tracker.reviewLabel"]} onChange={set} label="review" hint="on an issue whose pull request is handed over" def={defaults.tracker.reviewLabel} />
        <Text path="tracker.holdLabel" value={d("tracker.holdLabel")} error={errors["tracker.holdLabel"]} onChange={set} label="hold" hint="a pull request with it is never merged on its own" def={defaults.tracker.holdLabel} />
        <Text path="tracker.nextLabel" value={d("tracker.nextLabel")} error={errors["tracker.nextLabel"]} onChange={set} label="next" hint="an open issue with it is on the next list: ranked on planning, pulled into the queue when the queue runs short" def={defaults.tracker.nextLabel} />
        <Footer section="labels">{hint("a new label is made where issues live")}</Footer>
      </Panel>
    ),

    notes: () => (
      <Panel {...head("notes")}>
        <NotesEditor project={state.project} tick={0} onError={onError} />
        <div className="border-t border-border bg-bg px-6 py-3 text-12 text-muted max-md:px-4">kept on this machine, never in the repository; HR can set it too, from the chat on Team</div>
      </Panel>
    ),
    checks: () => (
      <Panel
        {...head("checks")}
        right={
          <Button variant="ghost" onClick={loadChecks}>
            check again
          </Button>
        }
      >
        {checks === null ? (
          <div className="flex items-center gap-3 px-6 py-4 text-muted max-md:px-4">
            <Orb state="searching" label="checking" />
            checking
          </div>
        ) : <CheckRows checks={layout === "stacked" ? checks.filter((c) => !c.name.startsWith("phone")) : checks} />}
        {layout === "tabs" && <ServiceRow value={service} />}
        {state.started && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border bg-bg px-6 py-3 max-md:px-4">
            <span className="text-13 text-muted">set this project up again: off, and the setup page until you press start again</span>
            {again === "idle" ? (
              <Button variant="ghost" onClick={() => setAgain("confirm")}>
                run setup again
              </Button>
            ) : (
              <span className="flex flex-wrap items-center gap-2">
                <Button
                  variant="danger"
                  disabled={again === "sending"}
                  onClick={() => {
                    setAgain("sending");
                    post(scoped("/setup/again"))
                      .then(() => onAgain?.())
                      .catch((e: Error) => onError(e.message))
                      .finally(() => setAgain("idle"));
                  }}
                >
                  {again === "sending" ? "going back" : "confirm: back to setup"}
                </Button>
                <Button variant="ghost" disabled={again === "sending"} onClick={() => setAgain("idle")}>
                  cancel
                </Button>
              </span>
            )}
          </div>
        )}
      </Panel>
    ),
  };

  if (layout === "stacked")
    return (
      <div className="grid gap-4">
        {sections.map((t) => (
          <Fragment key={t}>{panels[t]()}</Fragment>
        ))}
        {footer?.({ dirty: (t) => isSection(t) && dirty(t), save: (t) => (isSection(t) ? save(t) : Promise.resolve(true)), saving: saving !== null })}
      </div>
    );

  return (
    <div className="h-full overflow-auto">
      <div className="grid gap-x-8 gap-y-4 px-6 py-6 md:grid-cols-[176px_minmax(0,1fr)] max-md:px-0 max-md:py-0">
        <nav className="flex gap-1 max-md:overflow-x-auto max-md:border-b max-md:border-border max-md:px-3 max-md:py-2 md:sticky md:top-0 md:flex-col md:self-start" aria-label="settings sections">
          {TABS.map((t) => {
            const failing = t === "checks" ? (checks ?? []).filter((c) => !c.ok).length : 0;
            const invalid = isSection(t) && Object.keys(errors).some((k) => (SECTIONS[t] as readonly string[]).includes(k) || (t === "dispatch" && k === "home.maxAgents"));
            return (
              <a key={t} href={link(`/settings/${t}`)} className="subnav-row" aria-label={[SECTION_NAMES[t], invalid ? "check the fields marked" : isSection(t) && dirty(t) ? "not saved" : "", failing ? `${failing} failing` : ""].filter(Boolean).join(", ")} aria-current={tab === t ? "page" : undefined} style={TAB_HUES[t] ? ({ "--hue": TAB_HUES[t] } as CSSProperties) : undefined}>
                <span className="flex-1">{SECTION_NAMES[t]}</span>
                {isSection(t) && (invalid || dirty(t)) && <span className="dot" aria-hidden="true" title={invalid ? "check the fields marked" : "not saved"} style={{ background: invalid ? "var(--color-danger)" : "var(--color-warning)" }} />}
                {failing > 0 && <span className="text-12 text-danger">{failing}</span>}
              </a>
            );
          })}
        </nav>

        <div className="min-w-0">
          {isSection(tab) && <UncommittedLine value={drift} />}
          {panels[tab]()}

          {isSection(tab) && (
            <p className="mt-3 px-1 text-11 leading-relaxed text-muted max-md:px-4 max-md:pb-6">
              settings save to <span className="verbatim text-muted">shogun.config.json</span> (commit it to share this setup); the machine-wide cap to <span className="verbatim text-muted">~/.shogun/config.json</span>; secrets to <span className="verbatim text-muted">~/.shogun/secrets.json</span>, readable by you only.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
