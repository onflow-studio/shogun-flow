// The agents' accounts on this machine: a ring per account showing its headroom (the share of its
// window left), the Machine page's panel to add, remove, pin and weight them, and the rail's compact list.
// An account is a name and where its login lives; the login itself happens in a terminal the panel
// tells the owner how to open. Nothing here ever shows a token.
import { useEffect, useState, type CSSProperties } from "react";
import { type AccountView, ApiError, del, get, post, useNow } from "./api.ts";
import { Button } from "./ui.tsx";
import { Line, Panel } from "./Settings.tsx";

const two = (n: number) => String(n).padStart(2, "0");
/** The weights the panel offers; the config takes any between 0.5 and 10. */
const WEIGHTS = [0.5, 1, 2, 3, 4];
/** `resets ~11:00`, with `tomorrow` when it is not today's. */
export function resetsText(resetsAt: number | null, now: number): string | null {
  if (resetsAt == null) return null;
  const at = new Date(resetsAt);
  const clock = `~${two(at.getHours())}:${two(at.getMinutes())}`;
  return `resets ${at.toDateString() === new Date(now).toDateString() ? clock : `${clock} tomorrow`}`;
}

/**
 * What an account's line says beside its ring: exhausted until its reset; what each window leaves
 * (`5h 58% · 7d 82% left · resets ~11:00`, the five-hour one's reset), the headroom alone when the
 * windows were never read apart; or that nothing was heard yet. `short` is the rail's: the shares and the clock alone.
 */
export function headroomText(a: Pick<AccountView, "headroom" | "exhausted" | "resetsAt" | "heardAt"> & Partial<Pick<AccountView, "fiveHour" | "sevenDay" | "has5h">>, now: number, short = false): { text: string; tone: "ok" | "warn" | "muted" } {
  const clock = a.resetsAt != null ? (short ? (resetsText(a.resetsAt, now) ?? "").replace(/^resets /, "").replace(/ tomorrow$/, "") : resetsText(a.resetsAt, now)) : null;
  if (a.exhausted) return { text: short ? `out · ${clock ?? "?"}` : (clock ?? "at its limit"), tone: "warn" };
  if (a.heardAt == null) return { text: short ? "no reading" : "no reading yet", tone: "muted" };
  const tone = a.headroom < 0.2 ? "warn" : "ok";
  const left = (used: number | null | undefined) => (used == null ? null : `${Math.round((1 - Math.max(0, Math.min(1, used))) * 100)}%`);
  const five = a.has5h === false ? null : left(a.fiveHour?.used);
  const seven = left(a.sevenDay?.used);
  // Both windows read: each one's share. One or none: the headroom, as before.
  const shares = five && seven ? [`5h ${five}`, `7d ${seven}`] : [`${Math.round(a.headroom * 100)}%`];
  const text = short ? [...shares, ...(clock ? [clock] : [])].join(" · ") : `${shares.join(" · ")} left${clock ? ` · ${clock}` : ""}`;
  return { text, tone };
}

/** A ring in the stage hues: full while the account has its window, draining as it is used, `--warning` near the end, empty and `--warning` when exhausted. */
export function Ring({ headroom, exhausted, size = 14, label }: { headroom: number; exhausted: boolean; size?: number; label: string }) {
  const hue = exhausted || headroom < 0.2 ? "var(--color-warning)" : "var(--color-stage-merged)";
  const deg = Math.round((exhausted ? 0 : headroom) * 360);
  return <span className="account-ring" role="img" aria-label={label} style={{ width: size, height: size, "--ring-hue": hue, "--ring-deg": `${deg}deg` } as CSSProperties} data-ring={Math.round(headroom * 100)} />;
}

/** The tiers of an account's live runs in a few words: `high ×2, medium`. */
export function tiersLine(tiers: string[]): string {
  const counts = new Map<string, number>();
  for (const t of tiers) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(", ");
}

/** One account's line: ring, name, agent, headroom and the live runs on it, with their tiers. */
function AccountLine({ a, now, right }: { a: AccountView; now: number; right?: React.ReactNode }) {
  const h = headroomText(a, now);
  return (
    <div className="flex items-center gap-3 py-2 text-13" data-account={a.name}>
      <Ring headroom={a.headroom} exhausted={a.exhausted} size={18} label={`${a.name}: ${h.text}`} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="verbatim font-medium text-text">{a.name}</span>
          <span className="text-11 text-muted">{a.agent}</span>
          {a.pinned && <span className="badge" style={{ "--hue": "var(--color-accent)" } as CSSProperties}>pinned</span>}
          {a.weight != null && a.weight !== 1 && <span className="text-11 text-muted">weight {a.weight}</span>}
          {a.verdict !== "ok" && (
            <span className="badge" style={{ "--hue": a.verdict === "pacing" ? "var(--color-accent)" : "var(--color-warning)" } as CSSProperties} data-verdict={a.verdict}>
              {a.verdict}
            </span>
          )}
          {a.runs > 0 && (
            <span className="text-11 text-accent" data-tiers={a.tiers?.join(",") ?? ""}>
              {a.runs} {a.runs === 1 ? "run" : "runs"}
              {a.tiers?.length ? <span className="text-muted"> · {tiersLine(a.tiers)}</span> : null}
            </span>
          )}
        </span>
        <span className="verbatim block truncate text-11 text-muted" title={a.configDir ?? a.home ?? ""}>{a.configDir ?? a.home ?? "the owner's own login"}</span>
        <span className="block truncate text-11 text-muted" data-reason>{a.reason}</span>
      </span>
      <span className={`flex-none text-12 ${h.tone === "warn" ? "text-warning" : h.tone === "ok" ? "text-stage-merged" : "text-muted"}`} data-headroom>{h.text}</span>
      {right}
    </div>
  );
}

/**
 * The Machine page's accounts: the list with each one's headroom, add (a name, the agent, where its
 * login lives, left empty for a folder under `~/.shogun/accounts/`), remove, pin, and each one's
 * weight (how many live runs it takes at once, in units of the pool's cap: the first thing to tune
 * when the pool is busy). Adding says the terminal command that logs the account in; shogun-flow
 * never logs in itself.
 */
export function AccountsPanel({ accounts, accountsDir, onChanged, onError }: { accounts: AccountView[]; accountsDir: string; onChanged(list: AccountView[]): void; onError(e: string): void }) {
  const now = useNow();
  const [name, setName] = useState("");
  const [agent, setAgent] = useState<"claude" | "codex">("claude");
  const [dir, setDir] = useState("");
  const [error, setError] = useState<{ field: string; text: string } | null>(null);
  const [login, setLogin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = () => {
    setBusy(true);
    setError(null);
    post<{ accounts: AccountView[]; login: string }>("/api/machine/accounts", { name: name.trim(), agent, ...(dir.trim() ? { dir: dir.trim() } : {}) })
      .then((r) => {
        onChanged(r.accounts);
        setLogin(r.login);
        setName("");
        setDir("");
      })
      .catch((e: Error) => {
        if (e instanceof ApiError && Object.keys(e.fields).length) {
          const [field, text] = Object.entries(e.fields)[0]!;
          setError({ field, text });
        } else onError(e.message);
      })
      .finally(() => setBusy(false));
  };
  const remove = (a: AccountView) => {
    del<{ accounts: AccountView[] }>(`/api/machine/accounts/${encodeURIComponent(a.name)}`)
      .then((r) => onChanged(r.accounts))
      .catch((e: Error) => onError(e.message));
  };
  const change = (a: AccountView, patch: { pinned?: boolean; weight?: number }) => {
    post<{ accounts: AccountView[] }>(`/api/machine/accounts/${encodeURIComponent(a.name)}`, patch)
      .then((r) => onChanged(r.accounts))
      .catch((e: Error) => onError(e.message));
  };
  const pin = (a: AccountView, pinned: boolean) => change(a, { pinned });

  return (
    <Panel id="accounts" title="Accounts" about="the agents' accounts on this machine: a new run takes the one whose windows will be least spent once it has run two hours (an account about to reset is fine near its limit), and moves to another when it hits its usage limit. A full, busy or held account is skipped; one spending its week ahead of pace is the last resort. The weight is how many runs an account takes at once, in units of the pool's cap">
      <div className="px-6 max-md:px-4" data-accounts-list>
        {accounts.length ? (
          accounts.map((a) => (
            <AccountLine
              key={a.name}
              a={a}
              now={now}
              right={
                <span className="flex flex-none items-center gap-1">
                  <select className="field w-20 text-12" aria-label={`weight of ${a.name}`} title="weight: how many live runs it takes at once, in units of the pool's cap" value={String(a.weight ?? 1)} onChange={(e) => change(a, { weight: Number(e.target.value) })} data-weight>
                    {(WEIGHTS.includes(a.weight ?? 1) ? WEIGHTS : [...WEIGHTS, a.weight!].sort((x, y) => x - y)).map((w) => (
                      <option key={w} value={String(w)}>
                        ×{w}
                      </option>
                    ))}
                  </select>
                  <Button variant="ghost" onClick={() => pin(a, !a.pinned)} title={a.pinned ? "unpin: the pool picks by score again" : "pin: every run of this agent takes it while it is ok"}>
                    {a.pinned ? "unpin" : "pin"}
                  </Button>
                  <Button variant="ghost" onClick={() => remove(a)} title="take it off the list; its login stays where it is">
                    remove
                  </Button>
                </span>
              }
            />
          ))
        ) : (
          <div className="py-3 text-13 text-muted">no account added: every agent runs on your own login. add a second one to keep working through a usage limit.</div>
        )}
      </div>
      <Line label="add an account" hint={<>a name, the agent, and where its login lives; left empty, a folder of its own under <span className="verbatim">{accountsDir}</span></>} error={error?.text}>
        <div className="flex w-full flex-wrap items-center gap-2">
          <input className="field w-40" aria-label="account name" placeholder="name" value={name} onChange={(e) => setName(e.target.value)} />
          <select className="field w-28" aria-label="agent" value={agent} onChange={(e) => setAgent(e.target.value as "claude" | "codex")}>
            <option value="claude">claude</option>
            <option value="codex">codex</option>
          </select>
          <input className="field min-w-0 flex-1" aria-label="login folder" placeholder="folder (optional)" value={dir} onChange={(e) => setDir(e.target.value)} />
          <Button variant="primary" disabled={busy || !name.trim()} onClick={add}>
            {busy ? "adding" : "add"}
          </Button>
        </div>
      </Line>
      {login && (
        <div className="px-6 pb-4 text-12 text-muted max-md:px-4" data-login-hint>
          added. log it in from a terminal, then runs can take it:
          <pre className="verbatim mt-1 rounded-row bg-status px-3 py-2 text-12 text-text">{login}</pre>
        </div>
      )}
    </Panel>
  );
}

/** The rail's accounts: a ring per account with its headroom; with none added, one line per agent as before. */
export function RailAccounts({ agents, limit, tick }: { agents: string[]; limit: string | null; tick: number }) {
  const [accounts, setAccounts] = useState<AccountView[] | null>(null);
  const now = useNow();
  useEffect(() => {
    get<{ accounts: AccountView[] }>("/api/accounts")
      .then((r) => setAccounts(r.accounts))
      .catch(() => setAccounts(null));
  }, [tick]);
  if (!agents.length) return null;
  const pool = accounts?.filter((a) => agents.includes(a.agent)) ?? [];
  return (
    <section className="rail-panel folded:hidden" aria-label="accounts" data-accounts>
      <span className="label-caps">accounts</span>
      <ul className="mt-1.5 flex flex-col gap-1">
        {pool.length
          ? pool.map((a) => {
              const h = headroomText(a, now, true);
              const full = headroomText(a, now);
              return (
                <li key={a.name} className="flex items-center gap-2 text-12" data-rail-account={a.name} title={`${a.name}: ${full.text}`}>
                  <Ring headroom={a.headroom} exhausted={a.exhausted} label={`${a.name}: ${full.text}`} />
                  <span className="verbatim flex-none truncate text-text">{a.name}</span>
                  <span className={`mono ml-auto min-w-0 truncate text-11 ${h.tone === "warn" ? "text-warning" : "text-muted"}`}>{h.text}</span>
                </li>
              );
            })
          : agents.map((a, i) => {
              const hit = i === 0 && limit;
              return (
                <li key={a} className="flex items-center gap-2 text-12">
                  <span className="dot" style={{ width: 6, height: 6, background: hit ? "var(--color-warning)" : "var(--color-stage-merged)" }} aria-hidden="true" />
                  <span className="verbatim min-w-0 flex-1 truncate text-text">{a}</span>
                  <span className={`truncate text-11 ${hit ? "text-warning" : "text-muted"}`}>{hit ? limit : "ok"}</span>
                </li>
              );
            })}
      </ul>
    </section>
  );
}
