import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ApiError, type Check, type Config, type ConfigView, type EnvFileView, get, link, post, scoped, type SecretView, type State } from "./api.ts";
import { Button, Orb } from "./ui.tsx";

const MODES = [
  { value: "auto", title: "prompts off", text: "agents act on their own inside their worktree. a guard refuses known dangerous commands (merging, force-pushing, sudo, reading credentials). it is not a sandbox: an agent can run anything else your user can." },
  { value: "ask", title: "prompts on", text: "agents edit files freely, and every command they want to run becomes a card in your inbox. safer, and much slower." },
] as const;

const METHODS = ["squash", "merge", "rebase"] as const;

/** The fields each section saves, by their path in `shogun.config.json`. */
const SECTIONS = {
  tracker: ["tracker.kind", "tracker.team", "tracker.readyState", "tracker.workingState", "tracker.reviewState", "tracker.comment"],
  agent: ["agent.kind", "agent.model", "agent.envFile", "agent.permissions"],
  roles: ["roles.review", "roles.plan", "roles.ciFixer", "merge.auto", "merge.method"],
  phone: ["notify.ntfy.enabled", "notify.ntfy.server"],
  dispatch: ["dispatch.maxAgents", "dispatch.maxLoadPerCore", "dispatch.minFreeMemory"],
  labels: ["tracker.readyLabel", "tracker.planLabel", "tracker.workingLabel", "tracker.reviewLabel", "tracker.holdLabel"],
} as const;
type SectionName = keyof typeof SECTIONS;
/** One tab per section, then what shogun-flow needs. The open one is in the address: `#/settings/<tab>`. */
const TABS = [...(Object.keys(SECTIONS) as SectionName[]), "checks"] as const;
export type Tab = (typeof TABS)[number];

const NUMBERS = new Set(["dispatch.maxAgents", "dispatch.maxLoadPerCore", "dispatch.minFreeMemory"]);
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
export const SECTION_NAMES: Record<Tab, string> = { tracker: "Tracker", agent: "Agent", roles: "Roles", phone: "Phone", dispatch: "Dispatch", labels: "Labels", checks: "What it needs" };

/** The section a settings address opens: the one it names, else the first. */
export function settingsTab(asked: string | null): Tab {
  return (TABS as readonly string[]).includes(asked ?? "") ? (asked as Tab) : "tracker";
}

/** What each section is for, under its title. */
const ABOUT: Record<Tab, string> = {
  tracker: "where issues come from, and what a run says on them",
  agent: "what does the work, on which model, and how far it may go on its own",
  roles: "who reads a pull request before you, and whether shogun-flow merges it",
  phone: "a push to your phone when a card blocks a run",
  dispatch: "how many agents work at once, and when the machine is too busy for one more",
  labels: "the labels shogun-flow reads and writes where issues live",
  checks: "what this machine needs before agents can start",
};

/** A section of the settings: a raised panel with its title and what it is for, and at right its mark and actions. */
export function Panel({ id, title, about, mark, right, children }: { id?: string; title: ReactNode; about: ReactNode; mark?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 overflow-hidden rounded-[4px] border border-border bg-surface max-md:rounded-none max-md:border-x-0">
      <header className="flex items-start justify-between gap-4 border-b border-border bg-raised px-6 py-5 max-md:flex-wrap max-md:gap-y-2 max-md:px-4">
        <div className="min-w-0 max-md:flex-1 max-md:basis-56">
          <h2 className="text-20 font-semibold normal-case">{title}</h2>
          <p className="verbatim mt-1 text-13 text-muted">{about}</p>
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

function Line({ label, hint, error, children }: { label: string; hint?: React.ReactNode; error?: string; children: React.ReactNode }) {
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

/** One of a few values, as joined buttons. */
function Choice<T extends string | boolean>({ value, options, onChange, label }: { value: T; options: ReadonlyArray<readonly [T, string]>; onChange(next: T): void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function Def({ value }: { value: unknown }) {
  return (
    <span className="ml-1 inline-block whitespace-nowrap rounded-[2px] border border-border px-1.5 text-11 text-dim">
      default <span className="verbatim text-muted">{value === null || value === undefined ? "none" : String(value)}</span>
    </span>
  );
}

function OnOff({ on, onChange, label }: { on: boolean; onChange(next: boolean): void; label: string }) {
  return <Choice label={label} value={on} options={[[true, "on"], [false, "off"]]} onChange={onChange} />;
}

function CheckRows({ checks }: { checks: Check[] }) {
  return (
    <>
      {checks.map((c) => (
        <div key={c.name} className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border px-6 py-3 last:border-b-0 max-md:px-4">
          <span className={`w-10 flex-none ${c.ok ? "text-accent" : "text-danger"}`}>{c.ok ? "ok" : "fail"}</span>
          <span className="w-44 flex-none font-medium">{c.name}</span>
          <span className="verbatim min-w-0 flex-1 text-muted max-md:basis-full">
            {c.detail}
            {!c.ok && c.fix && <span className="block text-text">{c.fix}</span>}
          </span>
        </div>
      ))}
    </>
  );
}

/** What the environment file sets, by name only: its values never reach the board. */
function EnvFile({ env }: { env: EnvFileView }) {
  return (
    <div className="grid gap-x-8 gap-y-1 border-b border-border px-6 py-3 text-12 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] max-md:px-4">
      <div className="text-muted">sessions start with</div>
      <div className="verbatim min-w-0">
        {env.error ? <span className="text-danger">{env.error}</span> : env.names.length ? <span className="flex flex-wrap gap-1.5">{env.names.map((n) => <span key={n} className="rounded-[2px] border border-border bg-bg px-1.5 text-muted">{n}</span>)}</span> : <span className="text-dim">no variables</span>}
        {env.ignored.length > 0 && <span className="mt-1 block text-warning">ignored, shogun-flow sets these itself: {env.ignored.join(" ")}</span>}
      </div>
    </div>
  );
}

/** A text or number field of the config, with its default as the placeholder. */
function Text({ path, label, hint, def, wide, value, error, onChange }: { path: string; label: string; hint: string; def?: unknown; wide?: boolean; value: unknown; error?: string; onChange(path: string, value: string): void }) {
  return (
    <Line
      label={label}
      hint={
        <>
          {hint}
          {def !== undefined && <Def value={def} />}
        </>
      }
      error={error}
    >
      <input className={`field ${wide ? "w-full max-w-md" : "w-56"} max-md:w-full`} aria-label={label} inputMode={NUMBERS.has(path) ? "decimal" : undefined} value={String(value ?? "")} placeholder={def === undefined || def === null ? "" : String(def)} onChange={(e) => onChange(path, e.target.value)} />
    </Line>
  );
}

/** A secret: where it comes from, a write-only field to set or replace it, and clear. */
function Secret({ secret, onChange, onError }: { secret: SecretView | undefined; onChange(s: SecretView[]): void; onError(e: string): void }) {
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
        {secret.source === "env" && <span className="text-dim"> · the exported variable wins while it is set</span>}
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
  const [phoneNote, setPhoneNote] = useState<Note | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [again, setAgain] = useState<"idle" | "confirm" | "sending">("idle");

  const load = () => {
    Promise.all([get<ConfigView>(scoped("/config")), get<{ secrets: SecretView[] }>("/api/secrets")])
      .then(([v, s]) => {
        setView(v);
        setDraft(structuredClone(v.config));
        setCap(String(v.home.maxAgents));
        setReadyBy(v.config.tracker.readyState ? "state" : "label");
        setSecrets(s.secrets);
      })
      .catch((e: Error) => onError(e.message));
  };
  const loadChecks = () => {
    setChecks(null);
    get<{ checks: Check[] }>(scoped("/checks"))
      .then((r) => {
        setChecks(r.checks);
        onSaved?.();
      })
      .catch((e: Error) => onError(e.message));
  };
  useEffect(() => {
    load();
    loadChecks();
  }, [state.project]);

  if (!view || !draft) return <div className="px-3 py-2 text-dim">loading settings</div>;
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
  const dirty = (section: SectionName) => !!patchOf(section) || (section === "dispatch" && capChanged) || (section === "tracker" && readyBy === "state" && !d("tracker.readyState"));

  const save = async (section: SectionName): Promise<boolean> => {
    if (section === "tracker" && readyBy === "state" && !String(d("tracker.readyState") ?? "").trim()) {
      setErrors((e) => ({ ...e, "tracker.readyState": "name the state that means ready" }));
      return false;
    }
    setSaving(section);
    const cleared = Object.fromEntries(Object.entries(errors).filter(([k]) => !(SECTIONS[section] as readonly string[]).includes(k) && !(section === "dispatch" && k === "home.maxAgents")));
    try {
      let home = view.home;
      if (section === "dispatch" && capChanged) {
        const n = Number(cap);
        if (!Number.isInteger(n) || n < 1 || n > 50) throw new ApiError("check the fields marked", { "home.maxAgents": "a whole number from 1 to 50" });
        home = (await post<{ home: { maxAgents: number } }>("/api/machine", { maxAgents: n })).home;
      }
      const patch = patchOf(section);
      const r = patch ? await post<{ config: Config; reserved: boolean; warning: string | null; envFile: EnvFileView | null }>(scoped("/config"), { patch }) : null;
      const config = r?.config ?? saved;
      setView({ ...view, config, home, envFile: r ? r.envFile : view.envFile });
      setCap(String(home.maxAgents));
      setDraft((cur) => {
        const next = structuredClone(cur!) as unknown as Tree;
        for (const path of SECTIONS[section]) nest(next, path, at(config, path));
        return next as unknown as Config;
      });
      setErrors(cleared);
      const what = section === "tracker" ? "tracker" : "agent";
      setNotes((n) => ({
        ...n,
        [section]: r?.warning ? { text: r.warning, tone: "warning" } : r?.reserved ? { text: `saved. the project is served again with the new ${what}; running sessions went on.`, tone: "ok" } : { text: section === "dispatch" && capChanged && !patch ? "saved to the machine's config.json" : "saved to shogun.config.json", tone: "ok" },
      }));
      if (section === "tracker") setTrackerChecks(null);
      onSaved?.();
      return true;
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fields).length) {
        setErrors({ ...cleared, ...e.fields });
        setNotes((n) => ({ ...n, [section]: { text: "not saved: check the fields marked", tone: "danger" } }));
      } else setNotes((n) => ({ ...n, [section]: { text: `not saved: ${(e as Error).message}`, tone: "danger" } }));
      return false;
    } finally {
      setSaving(null);
    }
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
  const secret = (name: SecretView["name"]) => <Secret
      secret={secrets.find((s) => s.name === name)}
      onChange={(s) => {
        setSecrets(s);
        onSaved?.();
      }}
      onError={onError}
    />;
  const defaults = view.defaults;
  const hint = (text: React.ReactNode) => <span className="text-12 text-dim">{text}</span>;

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
            <Text path="tracker.team" value={d("tracker.team")} error={errors["tracker.team"]} onChange={set} label="team" hint="the team's key, as in ENG-123" />
            <Line label="ready means" hint="what puts an issue in the queue" error={errors["tracker.readyState"]}>
              <Choice label="ready means" value={readyBy} options={[["label", "a label"], ["state", "a state"]]} onChange={(k) => setReadyBy(k as "label" | "state")} />
              {readyBy === "state" ? (
                <input className="field w-56 max-md:w-full" aria-label="ready state" value={String(d("tracker.readyState") ?? "")} placeholder="Todo" onChange={(e) => set("tracker.readyState", e.target.value)} />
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
        <Line label="comment on issues" hint={<>say on the issue when a run starts and ends <Def value={defaults.tracker.comment ? "on" : "off"} /></>}>
          <OnOff label="comment on issues" on={!!d("tracker.comment")} onChange={(v) => set("tracker.comment", v)} />
        </Line>
        {linear && trackerChecks === "checking" && <div className="border-b border-border px-6 py-3 text-dim max-md:px-4">checking the key, the team and its states</div>}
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
        <Line label="agent" hint="what every role runs on, unless its role names another" error={errors["agent.kind"]}>
          <Choice label="agent" value={d("agent.kind") as string} options={[["claude", "claude code"], ["codex", "codex"]]} onChange={(k) => set("agent.kind", k)} />
        </Line>
        <Text path="agent.model" value={d("agent.model")} error={errors["agent.model"]} onChange={set} label="model" hint="empty = the agent's own default" def={defaults.agent.model} wide />
        {codex && secret("OPENAI_API_KEY")}
        <Text path="agent.envFile" value={d("agent.envFile")} error={errors["agent.envFile"]} onChange={set} label="environment file" hint="variables every session of this project starts with: KEY=value lines, outside the repository, chmod 600. empty = none" wide />
        {view.envFile && <EnvFile env={view.envFile} />}
        <div className="border-b border-border px-6 py-4 max-md:px-4">
          <div className="text-15 font-medium">how agents may act</div>
          <div className="mt-1 text-13 text-muted">{d("agent.permissions") ? "what an agent may do without asking you" : <span className="text-warning">nothing is chosen yet. agents do not start until you choose.</span>}</div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {MODES.map((m) => (
              <button key={m.value} type="button" className="option" aria-pressed={d("agent.permissions") === m.value} onClick={() => set("agent.permissions", m.value)}>
                <span className="dot mt-1.5 flex-none" style={d("agent.permissions") === m.value ? { background: "var(--color-accent)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span className="min-w-0">
                  <span className="block text-15 font-medium">{m.title}</span>
                  <span className="mt-1 block text-13 leading-relaxed text-muted">{m.text}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
        <Footer section="agent">{hint("applies to runs that start after it")}</Footer>
      </Panel>
    ),

    roles: () => (
      <Panel {...head("roles")}>
        <Line label="review" hint={<>a reviewer reads each green pull request first <Def value="on" /></>}>
          <OnOff label="review" on={!!d("roles.review")} onChange={(v) => set("roles.review", v)} />
        </Line>
        <Line label="plan" hint={<>an issue with the plan label starts a planner <Def value="on" /></>}>
          <OnOff label="plan" on={!!d("roles.plan")} onChange={(v) => set("roles.plan", v)} />
        </Line>
        <Line label="ci fixer" hint={<>takes a handed-over pull request that turns red <Def value="on" /></>}>
          <OnOff label="ci fixer" on={!!d("roles.ciFixer")} onChange={(v) => set("roles.ciFixer", v)} />
        </Line>
        <Line
          label="merge on its own"
          hint={
            <>
              once the reviewer said <span className="verbatim">REVIEW OK</span>, its checks are green and it merges cleanly. the label <span className="verbatim">{saved.tracker.holdLabel}</span> keeps a pull request for you; agents never merge <Def value="off" />
            </>
          }
        >
          <OnOff label="merge on its own" on={!!d("merge.auto")} onChange={(v) => set("merge.auto", v)} />
        </Line>
        <Line label="merge method" hint={<>how a pull request is merged <Def value={defaults.merge.method} /></>}>
          <Choice label="merge method" value={d("merge.method") as string} options={METHODS.map((m) => [m, m] as const)} onChange={(m) => set("merge.method", m)} />
        </Line>
        <Footer section="roles" />
      </Panel>
    ),

    phone: () => (
      <Panel {...head("phone")}>
        <Line label="notifications" hint={<>cards that block a run, through ntfy <Def value="on" /></>}>
          <OnOff label="notifications" on={!!d("notify.ntfy.enabled")} onChange={(v) => set("notify.ntfy.enabled", v)} />
        </Line>
        <Text path="notify.ntfy.server" value={d("notify.ntfy.server")} error={errors["notify.ntfy.server"]} onChange={set} label="server" hint="ntfy.sh or your own" def={defaults.notify.ntfy.server} wide />
        {secret("SHOGUN_NTFY_TOPIC")}
        <Footer section="phone">
          <Button
            disabled={dirty("phone")}
            title={dirty("phone") ? "save first" : undefined}
            onClick={() => {
              setPhoneNote(null);
              post(scoped("/phone/test"))
                .then(() => setPhoneNote({ text: "sent: it should be on your phone now", tone: "ok" }))
                .catch((e: Error) => setPhoneNote({ text: e.message, tone: "warning" }));
            }}
          >
            send a test
          </Button>
          {phoneNote && <span className={`text-12 ${phoneNote.tone === "ok" ? "text-muted" : "text-warning"}`}>{phoneNote.text}</span>}
        </Footer>
      </Panel>
    ),

    dispatch: () => (
      <Panel {...head("dispatch")}>
        <Text path="dispatch.maxAgents" value={d("dispatch.maxAgents")} error={errors["dispatch.maxAgents"]} onChange={set} label="agents at once" hint="this project's cap on live runs, 1 to 20" def={defaults.dispatch.maxAgents} />
        <Line label="machine-wide cap" hint={<>every project's runs together, 1 to 50 <Def value={view.homeDefaults.maxAgents} /></>} error={errors["home.maxAgents"]}>
          <input className="field w-56 max-md:w-full" aria-label="machine-wide cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} />
        </Line>
        <Text path="dispatch.maxLoadPerCore" value={d("dispatch.maxLoadPerCore")} error={errors["dispatch.maxLoadPerCore"]} onChange={set} label="load limit" hint="no new start while the load per core is above it" def={defaults.dispatch.maxLoadPerCore} />
        <Text path="dispatch.minFreeMemory" value={d("dispatch.minFreeMemory")} error={errors["dispatch.minFreeMemory"]} onChange={set} label="memory limit" hint="no new start while free memory is below this share, 0 to 1" def={defaults.dispatch.minFreeMemory} />
        <Footer section="dispatch">
          {hint(
            <>
              base branch <span className="verbatim text-muted">{state.baseBranch}</span>
            </>,
          )}
        </Footer>
      </Panel>
    ),

    labels: () => (
      <Panel {...head("labels")}>
        <Text path="tracker.readyLabel" value={d("tracker.readyLabel")} error={errors["tracker.readyLabel"]} onChange={set} label="ready" hint="an open issue with it joins the queue" def={defaults.tracker.readyLabel} />
        <Text path="tracker.planLabel" value={d("tracker.planLabel")} error={errors["tracker.planLabel"]} onChange={set} label="plan" hint="an issue with it gets a planner first" def={defaults.tracker.planLabel} />
        <Text path="tracker.workingLabel" value={d("tracker.workingLabel")} error={errors["tracker.workingLabel"]} onChange={set} label="working" hint="on an issue while a run works on it" def={defaults.tracker.workingLabel} />
        <Text path="tracker.reviewLabel" value={d("tracker.reviewLabel")} error={errors["tracker.reviewLabel"]} onChange={set} label="review" hint="on an issue whose pull request is handed over" def={defaults.tracker.reviewLabel} />
        <Text path="tracker.holdLabel" value={d("tracker.holdLabel")} error={errors["tracker.holdLabel"]} onChange={set} label="hold" hint="a pull request with it is never merged on its own" def={defaults.tracker.holdLabel} />
        <Footer section="labels">{hint("a new label is made where issues live")}</Footer>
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
          <div className="flex items-center gap-3 px-6 py-4 text-dim max-md:px-4">
            <Orb state="searching" label="checking" />
            checking
          </div>
        ) : <CheckRows checks={layout === "stacked" && sections.includes("phone") ? checks.filter((c) => !c.name.startsWith("phone")) : checks} />}
        {state.started && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border bg-bg px-6 py-3 max-md:px-4">
            <span className="text-13 text-muted">set this project up again: a dry run and the setup page until you press start again</span>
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
        {footer?.({ dirty: (t) => t !== "checks" && dirty(t), save: (t) => (t === "checks" ? Promise.resolve(true) : save(t)), saving: saving !== null })}
      </div>
    );

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto grid max-w-[1120px] gap-x-8 gap-y-4 px-6 py-6 md:grid-cols-[176px_minmax(0,1fr)] max-md:px-0 max-md:py-0">
        <nav className="flex gap-1 max-md:overflow-x-auto max-md:border-b max-md:border-border max-md:px-3 max-md:py-2 md:sticky md:top-0 md:flex-col md:self-start" aria-label="settings sections">
          {TABS.map((t) => {
            const failing = t === "checks" ? (checks ?? []).filter((c) => !c.ok).length : 0;
            const invalid = t !== "checks" && Object.keys(errors).some((k) => (SECTIONS[t] as readonly string[]).includes(k) || (t === "dispatch" && k === "home.maxAgents"));
            return (
              <a key={t} href={link(`/settings/${t}`)} className="subnav-row" aria-current={tab === t ? "page" : undefined}>
                <span className="flex-1">{SECTION_NAMES[t]}</span>
                {t !== "checks" && (invalid || dirty(t)) && <span className="dot" title={invalid ? "check the fields marked" : "not saved"} style={{ background: invalid ? "var(--color-danger)" : "var(--color-warning)" }} />}
                {failing > 0 && <span className="text-12 text-danger">{failing}</span>}
              </a>
            );
          })}
        </nav>

        <div className="min-w-0">
          {panels[tab]()}

          {tab !== "checks" && (
            <p className="mt-3 px-1 text-11 leading-relaxed text-dim max-md:px-4 max-md:pb-6">
              settings save to <span className="verbatim text-muted">shogun.config.json</span> (commit it to share this setup); the machine-wide cap to <span className="verbatim text-muted">~/.shogun/config.json</span>; secrets to <span className="verbatim text-muted">~/.shogun/secrets.json</span>, readable by you only.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
