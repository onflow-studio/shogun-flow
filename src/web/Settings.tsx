import { useEffect, useState } from "react";
import { ApiError, type Check, type Config, type ConfigView, get, link, post, scoped, type SecretView, type State } from "./api.ts";
import { Button, Section } from "./ui.tsx";

const MODES = [
  { value: "auto", title: "prompts off", text: "agents act on their own inside their worktree. a guard refuses known dangerous commands (merging, force-pushing, sudo, reading credentials). it is not a sandbox: an agent can run anything else your user can." },
  { value: "ask", title: "prompts on", text: "agents edit files freely, and every command they want to run becomes a card in your inbox. safer, and much slower." },
] as const;

const METHODS = ["squash", "merge", "rebase"] as const;

/** The fields each section saves, by their path in `shogun.config.json`. */
const SECTIONS = {
  tracker: ["tracker.kind", "tracker.team", "tracker.readyState", "tracker.workingState", "tracker.reviewState", "tracker.comment"],
  agent: ["agent.kind", "agent.model", "agent.permissions"],
  roles: ["roles.review", "roles.plan", "roles.ciFixer", "merge.auto", "merge.method"],
  phone: ["notify.ntfy.enabled", "notify.ntfy.server"],
  dispatch: ["dispatch.maxAgents", "dispatch.maxLoadPerCore", "dispatch.minFreeMemory"],
  labels: ["tracker.readyLabel", "tracker.planLabel", "tracker.workingLabel", "tracker.reviewLabel", "tracker.holdLabel"],
} as const;
type SectionName = keyof typeof SECTIONS;
/** One tab per section, then what shogun-flow needs. The open one is in the address: `#/settings/<tab>`. */
const TABS = [...(Object.keys(SECTIONS) as SectionName[]), "checks"] as const;
type Tab = (typeof TABS)[number];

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

function Line({ label, hint, error, children }: { label: string; hint?: React.ReactNode; error?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-2">
      <div className="w-56 flex-none max-md:w-full">
        <div className={/^[A-Z_]+$/.test(label) ? "verbatim" : undefined}>{label}</div>
        {hint && <div className="text-11 text-dim">{hint}</div>}
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {children}
        {error && <div className="w-full text-12 text-danger">{error}</div>}
      </div>
    </div>
  );
}

function Def({ value }: { value: unknown }) {
  return (
    <>
      default <span className="verbatim text-muted">{value === null || value === undefined ? "none" : String(value)}</span>
    </>
  );
}

function OnOff({ on, onChange, disabled }: { on: boolean; onChange(next: boolean): void; disabled?: boolean }) {
  return (
    <>
      {[true, false].map((v) => (
        <Button key={String(v)} variant={on === v ? "secondary" : "ghost"} aria-pressed={on === v} disabled={disabled} onClick={() => onChange(v)}>
          {v ? "on" : "off"}
        </Button>
      ))}
    </>
  );
}

function CheckRows({ checks }: { checks: Check[] }) {
  return (
    <>
      {checks.map((c) => (
        <div key={c.name} className="flex flex-wrap gap-x-3 border-b border-border px-3 py-2">
          <span className={`w-10 flex-none ${c.ok ? "text-accent" : "text-danger"}`}>{c.ok ? "ok" : "fail"}</span>
          <span className="w-40 flex-none">{c.name}</span>
          <span className="verbatim min-w-0 flex-1 text-muted max-md:basis-full">
            {c.detail}
            {!c.ok && c.fix && <span className="block text-text">{c.fix}</span>}
          </span>
        </div>
      ))}
    </>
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
          {def !== undefined && (
            <>
              {" · "}
              <Def value={def} />
            </>
          )}
        </>
      }
      error={error}
    >
      <input className={`field ${wide ? "w-72" : "w-48"} max-md:w-full`} aria-label={label} inputMode={NUMBERS.has(path) ? "decimal" : undefined} value={String(value ?? "")} placeholder={def === undefined || def === null ? "" : String(def)} onChange={(e) => onChange(path, e.target.value)} />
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
        <input className="field verbatim w-64 max-md:w-full" type="password" autoComplete="off" spellCheck={false} aria-label={secret.name} value={value} onChange={(e) => setValue(e.target.value)} placeholder={secret.source === "board" ? "replace it" : "paste it here"} />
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

export function Settings({ state, tab: asked, onError }: { state: State; tab: string | null; onError(e: string): void }) {
  const tab: Tab = (TABS as readonly string[]).includes(asked ?? "") ? (asked as Tab) : "tracker";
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
      .then((r) => setChecks(r.checks))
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

  const save = async (section: SectionName) => {
    if (section === "tracker" && readyBy === "state" && !String(d("tracker.readyState") ?? "").trim()) {
      setErrors((e) => ({ ...e, "tracker.readyState": "name the state that means ready" }));
      return;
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
      const r = patch ? await post<{ config: Config; reserved: boolean; warning: string | null }>(scoped("/config"), { patch }) : null;
      const config = r?.config ?? saved;
      setView({ ...view, config, home });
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
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fields).length) {
        setErrors({ ...cleared, ...e.fields });
        setNotes((n) => ({ ...n, [section]: { text: "not saved: check the fields marked", tone: "danger" } }));
      } else setNotes((n) => ({ ...n, [section]: { text: `not saved: ${(e as Error).message}`, tone: "danger" } }));
    } finally {
      setSaving(null);
    }
  };

  const Footer = ({ section, children }: { section: SectionName; children?: React.ReactNode }) => {
    const note = notes[section];
    return (
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <Button variant={dirty(section) ? "primary" : "secondary"} disabled={!dirty(section) || saving !== null} onClick={() => void save(section)}>
          {saving === section ? "saving" : "save"}
        </Button>
        {children}
        {note && <span className={`text-12 ${note.tone === "ok" ? "text-muted" : note.tone === "warning" ? "text-warning" : "text-danger"}`}>{note.text}</span>}
      </div>
    );
  };

  const linear = d("tracker.kind") === "linear";
  const codex = d("agent.kind") === "codex";
  const secret = (name: SecretView["name"]) => <Secret secret={secrets.find((s) => s.name === name)} onChange={setSecrets} onError={onError} />;
  const defaults = view.defaults;

  return (
    <div className="mx-auto max-w-[960px] overflow-auto pb-8">
      <nav className="flex flex-wrap gap-2 border-b border-border px-3 py-2 text-12" aria-label="settings sections">
        {TABS.map((t) => {
          const failing = t === "checks" ? (checks ?? []).filter((c) => !c.ok).length : 0;
          const invalid = t !== "checks" && Object.keys(errors).some((k) => (SECTIONS[t] as readonly string[]).includes(k) || (t === "dispatch" && k === "home.maxAgents"));
          return (
            <a key={t} href={link(`/settings/${t}`)} className="chip no-underline" aria-current={tab === t ? "page" : undefined}>
              {t === "checks" ? "what it needs" : t}
              {t !== "checks" && (invalid || dirty(t)) && <span className="dot" title={invalid ? "check the fields marked" : "not saved"} style={{ background: invalid ? "var(--color-danger)" : "var(--color-warning)" }} />}
              {failing > 0 && <span className="text-danger">{failing}</span>}
            </a>
          );
        })}
      </nav>

      {tab === "tracker" && (
        <Section title="tracker">
          <Line label="issues come from" hint="pull requests stay on github either way" error={errors["tracker.kind"]}>
            {(["github", "linear"] as const).map((k) => (
              <Button key={k} variant={d("tracker.kind") === k ? "secondary" : "ghost"} aria-pressed={d("tracker.kind") === k} onClick={() => set("tracker.kind", k)}>
                {k}
              </Button>
            ))}
          </Line>
          {linear && (
            <>
              <Text path="tracker.team" value={d("tracker.team")} error={errors["tracker.team"]} onChange={set} label="team" hint="the team's key, as in ENG-123" />
              <Line label="ready means" hint="what puts an issue in the queue" error={errors["tracker.readyState"]}>
                {(["label", "state"] as const).map((k) => (
                  <Button key={k} variant={readyBy === k ? "secondary" : "ghost"} aria-pressed={readyBy === k} onClick={() => setReadyBy(k)}>
                    {k === "label" ? "a label" : "a state"}
                  </Button>
                ))}
                {readyBy === "state" ? (
                  <input className="field w-48 max-md:w-full" aria-label="ready state" value={String(d("tracker.readyState") ?? "")} placeholder="Todo" onChange={(e) => set("tracker.readyState", e.target.value)} />
                ) : (
                  <span className="text-12 text-dim">
                    the ready label, <span className="verbatim text-muted">{String(d("tracker.readyLabel"))}</span> (labels tab)
                  </span>
                )}
              </Line>
              <Text path="tracker.workingState" value={d("tracker.workingState")} error={errors["tracker.workingState"]} onChange={set} label="in progress state" hint="where a claimed issue moves" def={STATE_DEFAULTS["tracker.workingState"]} />
              <Text path="tracker.reviewState" value={d("tracker.reviewState")} error={errors["tracker.reviewState"]} onChange={set} label="in review state" hint="where an issue moves when its pull request is handed over" def={STATE_DEFAULTS["tracker.reviewState"]} />
              {secret("LINEAR_API_KEY")}
            </>
          )}
          <Line label="comment on issues" hint={<>say on the issue when a run starts and ends · <Def value={defaults.tracker.comment ? "on" : "off"} /></>}>
            <OnOff on={!!d("tracker.comment")} onChange={(v) => set("tracker.comment", v)} />
          </Line>
          <Footer section="tracker">
            {linear && (
              <Button
                variant="ghost"
                disabled={trackerChecks === "checking" || dirty("tracker")}
                title={dirty("tracker") ? "save first" : undefined}
                onClick={() => {
                  setTrackerChecks("checking");
                  post<{ checks: Check[] }>(scoped("/tracker/check"))
                    .then((r) => setTrackerChecks(r.checks))
                    .catch((e: Error) => setTrackerChecks([{ name: "linear", ok: false, detail: e.message }]));
                }}
              >
                {trackerChecks === "checking" ? "checking" : "check"}
              </Button>
            )}
          </Footer>
          {linear && trackerChecks === "checking" && <div className="px-3 py-2 text-dim">checking the key, the team and its states</div>}
          {linear && Array.isArray(trackerChecks) && <CheckRows checks={trackerChecks} />}
        </Section>
      )}

      {tab === "agent" && (
        <Section title="agent">
          <Line label="agent" hint="what every role runs on, unless its role names another" error={errors["agent.kind"]}>
            {(["claude", "codex"] as const).map((k) => (
              <Button key={k} variant={d("agent.kind") === k ? "secondary" : "ghost"} aria-pressed={d("agent.kind") === k} onClick={() => set("agent.kind", k)}>
                {k === "claude" ? "claude code" : "codex"}
              </Button>
            ))}
          </Line>
          <Text path="agent.model" value={d("agent.model")} error={errors["agent.model"]} onChange={set} label="model" hint="empty = the agent's own default" def={defaults.agent.model} wide />
          {codex && secret("OPENAI_API_KEY")}
          <div className="border-b border-border">
            <div className="px-3 pt-2">how agents may act</div>
            {!d("agent.permissions") && <div className="px-3 py-1 text-warning">nothing is chosen yet. agents do not start until you choose.</div>}
            {MODES.map((m) => (
              <button key={m.value} type="button" aria-pressed={d("agent.permissions") === m.value} onClick={() => set("agent.permissions", m.value)} className={`row focusable w-full items-start border-b-0 py-3 text-left ${d("agent.permissions") === m.value ? "focused" : ""}`}>
                <span className="dot mt-1.5" style={d("agent.permissions") === m.value ? { background: "var(--color-accent)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{m.title}</span>
                  <span className="block max-w-[80ch] text-12 text-muted">{m.text}</span>
                </span>
              </button>
            ))}
          </div>
          <Footer section="agent">
            <span className="text-11 text-dim">applies to runs that start after it.</span>
          </Footer>
        </Section>
      )}

      {tab === "roles" && (
        <Section title="roles">
          <Line label="review" hint={<>a reviewer reads each green pull request first · <Def value="on" /></>}>
            <OnOff on={!!d("roles.review")} onChange={(v) => set("roles.review", v)} />
          </Line>
          <Line label="plan" hint={<>an issue with the plan label starts a planner · <Def value="on" /></>}>
            <OnOff on={!!d("roles.plan")} onChange={(v) => set("roles.plan", v)} />
          </Line>
          <Line label="ci fixer" hint={<>takes a handed-over pull request that turns red · <Def value="on" /></>}>
            <OnOff on={!!d("roles.ciFixer")} onChange={(v) => set("roles.ciFixer", v)} />
          </Line>
          <Line label="merge on its own" hint={<>off = every pull request waits for you · <Def value="off" /></>}>
            <OnOff on={!!d("merge.auto")} onChange={(v) => set("merge.auto", v)} />
          </Line>
          <Line label="merge method" hint={<Def value={defaults.merge.method} />}>
            {METHODS.map((m) => (
              <Button key={m} variant={d("merge.method") === m ? "secondary" : "ghost"} aria-pressed={d("merge.method") === m} onClick={() => set("merge.method", m)}>
                {m}
              </Button>
            ))}
          </Line>
          <div className="max-w-[90ch] px-3 py-2 text-11 text-dim">
            when on, shogun-flow merges a pull request from a run once the reviewer said <span className="verbatim text-muted">REVIEW OK</span>, its checks are green and it merges cleanly. the label <span className="verbatim text-muted">{saved.tracker.holdLabel}</span> on a pull request keeps it for you. agents never merge.
          </div>
          <Footer section="roles" />
        </Section>
      )}

      {tab === "phone" && (
        <Section title="phone">
          <Line label="notifications" hint={<>cards that block a run, through ntfy · <Def value="on" /></>}>
            <OnOff on={!!d("notify.ntfy.enabled")} onChange={(v) => set("notify.ntfy.enabled", v)} />
          </Line>
          <Text path="notify.ntfy.server" value={d("notify.ntfy.server")} error={errors["notify.ntfy.server"]} onChange={set} label="server" hint="ntfy.sh or your own" def={defaults.notify.ntfy.server} wide />
          {secret("SHOGUN_NTFY_TOPIC")}
          <Footer section="phone">
            <Button
              variant="ghost"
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
        </Section>
      )}

      {tab === "dispatch" && (
        <Section title="dispatch">
          <Text path="dispatch.maxAgents" value={d("dispatch.maxAgents")} error={errors["dispatch.maxAgents"]} onChange={set} label="agents at once" hint="this project's cap on live runs, 1 to 20" def={defaults.dispatch.maxAgents} />
          <Line label="machine-wide cap" hint={<>every project's runs together, 1 to 50 · <Def value={view.homeDefaults.maxAgents} /></>} error={errors["home.maxAgents"]}>
            <input className="field w-48 max-md:w-full" aria-label="machine-wide cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} />
          </Line>
          <Text path="dispatch.maxLoadPerCore" value={d("dispatch.maxLoadPerCore")} error={errors["dispatch.maxLoadPerCore"]} onChange={set} label="load limit" hint="no new start while the load per core is above it" def={defaults.dispatch.maxLoadPerCore} />
          <Text path="dispatch.minFreeMemory" value={d("dispatch.minFreeMemory")} error={errors["dispatch.minFreeMemory"]} onChange={set} label="memory limit" hint="no new start while free memory is below this share, 0 to 1" def={defaults.dispatch.minFreeMemory} />
          <Footer section="dispatch">
            <span className="text-11 text-dim">
              base branch <span className="verbatim text-muted">{state.baseBranch}</span>
            </span>
          </Footer>
        </Section>
      )}

      {tab === "labels" && (
        <Section title="labels">
          <Text path="tracker.readyLabel" value={d("tracker.readyLabel")} error={errors["tracker.readyLabel"]} onChange={set} label="ready" hint="an open issue with it joins the queue" def={defaults.tracker.readyLabel} />
          <Text path="tracker.planLabel" value={d("tracker.planLabel")} error={errors["tracker.planLabel"]} onChange={set} label="plan" hint="an issue with it gets a planner first" def={defaults.tracker.planLabel} />
          <Text path="tracker.workingLabel" value={d("tracker.workingLabel")} error={errors["tracker.workingLabel"]} onChange={set} label="working" hint="on an issue while a run works on it" def={defaults.tracker.workingLabel} />
          <Text path="tracker.reviewLabel" value={d("tracker.reviewLabel")} error={errors["tracker.reviewLabel"]} onChange={set} label="review" hint="on an issue whose pull request is handed over" def={defaults.tracker.reviewLabel} />
          <Text path="tracker.holdLabel" value={d("tracker.holdLabel")} error={errors["tracker.holdLabel"]} onChange={set} label="hold" hint="a pull request with it is never merged on its own" def={defaults.tracker.holdLabel} />
          <Footer section="labels">
            <span className="text-11 text-dim">a new label is made where issues live.</span>
          </Footer>
        </Section>
      )}

      {tab !== "checks" && (
        <div className="px-3 pb-6 text-11 text-dim">
          sections save to <span className="verbatim text-muted">shogun.config.json</span> (commit it to share this setup); the machine-wide cap to <span className="verbatim text-muted">~/.shogun/config.json</span>; secrets to <span className="verbatim text-muted">~/.shogun/secrets.json</span>, readable by you only.
        </div>
      )}

      {tab === "checks" && (
        <Section
          title="what shogun-flow needs"
          right={
            <Button variant="ghost" onClick={loadChecks}>
              check again
            </Button>
          }
        >
          {checks === null ? <div className="px-3 py-2 text-dim">checking</div> : <CheckRows checks={checks} />}
        </Section>
      )}
    </div>
  );
}
