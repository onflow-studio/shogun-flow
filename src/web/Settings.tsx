import { useEffect, useState } from "react";
import { type Check, get, post, scoped, type State } from "./api.ts";
import { Button, Section } from "./ui.tsx";

const MODES = [
  { value: "auto", title: "prompts off", text: "agents act on their own inside their worktree. a guard refuses known dangerous commands (merging, force-pushing, sudo, reading credentials). it is not a sandbox: an agent can run anything else your user can." },
  { value: "ask", title: "prompts on", text: "agents edit files freely, and every command they want to run becomes a card in your inbox. safer, and much slower." },
] as const;

const METHODS = ["squash", "merge", "rebase"] as const;

function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-2">
      <div className="w-56 flex-none">
        <div>{label}</div>
        {hint && <div className="text-11 text-dim">{hint}</div>}
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

export function Settings({ state, onError }: { state: State; onError(e: string): void }) {
  const s = state.settings;
  const [label, setLabel] = useState(s.readyLabel);
  const [model, setModel] = useState(s.model ?? "");
  const [checks, setChecks] = useState<Check[] | null>(null);
  const save = (body: Record<string, unknown>) => post(scoped("/settings"), body).catch((e: Error) => onError(e.message));
  const loadChecks = () => {
    setChecks(null);
    get<{ checks: Check[] }>(scoped("/checks"))
      .then((r) => setChecks(r.checks))
      .catch((e: Error) => onError(e.message));
  };
  useEffect(loadChecks, []);

  return (
    <div className="mx-auto max-w-[960px] overflow-auto">
      <Section title="how agents may act">
        {!s.permissions && <div className="px-3 py-2 text-warning">nothing is chosen yet. agents do not start until you choose.</div>}
        {MODES.map((m) => (
          <button key={m.value} type="button" onClick={() => save({ permissions: m.value })} className={`row focusable w-full items-start py-3 text-left ${s.permissions === m.value ? "focused" : ""}`}>
            <span className="dot mt-1.5" style={s.permissions === m.value ? { background: "var(--color-accent)" } : { boxShadow: "inset 0 0 0 1px var(--color-dim)" }} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{m.title}</span>
              <span className="block max-w-[80ch] text-12 text-muted">{m.text}</span>
            </span>
          </button>
        ))}
        <div className="px-3 py-2 text-11 text-dim">a change applies to runs that start after it.</div>
      </Section>

      <Section title="dispatch">
        <Line label="agents at once" hint="the cap on live runs">
          <Button variant="ghost" disabled={s.maxAgents <= 1} onClick={() => save({ maxAgents: s.maxAgents - 1 })}>
            −
          </Button>
          <span className="w-6 text-center text-15 font-semibold">{s.maxAgents}</span>
          <Button variant="ghost" disabled={s.maxAgents >= 20} onClick={() => save({ maxAgents: s.maxAgents + 1 })}>
            +
          </Button>
        </Line>
        <Line label="ready label" hint="an open issue with it joins the queue">
          <input className="field w-48" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button disabled={!label.trim() || label.trim() === s.readyLabel} onClick={() => save({ readyLabel: label.trim() })}>
            save
          </Button>
        </Line>
        <Line label="model" hint="empty = the agent's own default">
          <input className="field w-48" value={model} onChange={(e) => setModel(e.target.value)} placeholder="default" />
          <Button disabled={model.trim() === (s.model ?? "")} onClick={() => save({ model: model.trim() || null })}>
            save
          </Button>
        </Line>
        <Line label="comment on issues" hint="say on the issue when a run starts and ends">
          <Button onClick={() => save({ comment: !s.comment })}>{s.comment ? "on" : "off"}</Button>
        </Line>
        <div className="px-3 py-2 text-11 text-dim">
          saved to <span className="verbatim text-muted">shogun.config.json</span>. commit it to share this setup. base branch: <span className="verbatim text-muted">{state.baseBranch}</span>
        </div>
      </Section>

      <Section title="merging">
        <Line label="merge on its own" hint="off = every pull request waits for you">
          <Button onClick={() => save({ autoMerge: !s.autoMerge })}>{s.autoMerge ? "on" : "off"}</Button>
        </Line>
        <Line label="method">
          {METHODS.map((m) => (
            <Button key={m} variant={s.mergeMethod === m ? "secondary" : "ghost"} aria-pressed={s.mergeMethod === m} onClick={() => save({ mergeMethod: m })}>
              {m}
            </Button>
          ))}
        </Line>
        <div className="max-w-[90ch] px-3 py-2 text-11 text-dim">
          when on, shogun-flow merges a pull request from a run once the reviewer said <span className="verbatim text-muted">REVIEW OK</span>, its checks are green and it merges cleanly. the label <span className="verbatim text-muted">{s.holdLabel}</span> on a pull request keeps it for you. agents never merge.
        </div>
      </Section>

      <Section
        title="what shogun-flow needs"
        right={
          <Button variant="ghost" onClick={loadChecks}>
            check again
          </Button>
        }
      >
        {checks === null ? (
          <div className="px-3 py-2 text-dim">checking</div>
        ) : (
          checks.map((c) => (
            <div key={c.name} className="flex gap-3 border-b border-border px-3 py-2">
              <span className={`w-10 flex-none ${c.ok ? "text-accent" : "text-danger"}`}>{c.ok ? "ok" : "fail"}</span>
              <span className="w-40 flex-none">{c.name}</span>
              <span className="verbatim min-w-0 flex-1 text-muted">
                {c.detail}
                {!c.ok && c.fix && <span className="block text-text">{c.fix}</span>}
              </span>
            </div>
          ))
        )}
      </Section>
    </div>
  );
}
