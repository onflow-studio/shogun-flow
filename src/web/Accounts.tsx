// The agents' accounts on this machine: on the Machine page, one row per account with its two windows as
// bars (the five-hour one and the week, each with its reset), its pace against an even week, the live runs
// on it, its score and its verdict in words, with the controls to pin, weight and remove it; the form to
// add one, which suggests the login folders found on the machine; and the rail's compact list with a ring
// per account. An account is a name and where its login lives; the login itself happens in a terminal the
// panel tells the owner how to open. Nothing here ever shows a token. The words are the core's
// (`accountRow` in `src/core/accounts.ts`), the same `shogun-flow accounts` prints.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { type AccountView, ApiError, del, get, type LoginFolder, post, useNow } from "./api.ts";
import { accountRow, type Verdict } from "../core/accounts.ts";
import { Button, Pill } from "./ui.tsx";
import { Explain } from "./Explain.tsx";
import { Line, Panel } from "./Settings.tsx";

const two = (n: number) => String(n).padStart(2, "0");
/** The weights the panel offers; the config takes any between 0.5 and 10. */
const WEIGHTS = [0.5, 1, 2, 3, 4];
/** A bar turns to the warning hue from this % used: near the limit. */
export const BAR_WARN = 85;
/** Every verdict an account can carry, each a chip with its hue. */
export const VERDICTS: Record<Verdict, string> = {
  ok: "var(--color-stage-merged)",
  spend: "var(--color-stage-merged)",
  pacing: "var(--color-info)",
  full: "var(--color-warning)",
  busy: "var(--color-accent)",
  held: "var(--color-warning)",
};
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
  if ("provider" in a && a.provider === "bedrock") return { text: "creditLeft" in a ? `$${Number(a.creditLeft).toFixed(2)} credit left` : "credit unknown", tone: a.exhausted ? "warn" : "ok" };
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

/**
 * One window as a bar: the label (`5h`, `7d`), the track filled to the % used in the stage hue (the
 * warning hue from `BAR_WARN`, and whole when the account is out), and the words beside it: the % used and
 * when it resets, `no reading` with the track empty, `none` on a plan without the window.
 */
export function WindowBar({ which, used, out, words }: { which: "5h" | "7d"; used: number | null; out: boolean; words: string }) {
  const share = out ? 100 : Math.max(0, Math.min(100, used ?? 0));
  const hue = out || share >= BAR_WARN ? "var(--color-warning)" : "var(--color-stage-merged)";
  return (
    <span className="flex min-w-0 items-center gap-2 text-12" data-window={which} data-used={used == null ? "" : Math.round(used)}>
      <Explain kind={`window:${which}`} className="mono flex-none text-11 text-muted">{which}</Explain>
      <span className="account-bar flex-none" role="img" aria-label={`${which} ${words}`}>
        <span className="account-bar-fill" style={{ width: `${share}%`, background: hue }} />
      </span>
      <span className={`min-w-0 ${out || share >= BAR_WARN ? "text-warning" : used == null ? "text-muted" : "text-text"}`}>{words}</span>
    </span>
  );
}

/** One account's row: ring, name, kind, weight and pin; its two bars; its pace, live runs, score and verdict; the controls at the end. */
function AccountLine({ a, now, right }: { a: AccountView; now: number; right?: ReactNode }) {
  const h = headroomText(a, now);
  const row = accountRow(a, now);
  return (
    <div className="grid items-center gap-x-6 gap-y-2 border-b border-border py-3 last:border-b-0 lg:grid-cols-[minmax(12rem,1fr)_minmax(14rem,1.1fr)_minmax(14rem,1.1fr)_auto]" data-account={a.name} data-verdict={a.verdict}>
      <span className="flex min-w-0 items-center gap-3">
        <Ring headroom={a.headroom} exhausted={a.exhausted} size={18} label={`${a.name}: ${h.text}`} />
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="verbatim font-medium text-text">{a.name}</span>
            <span className="text-11 text-muted" data-kind={a.agent}>{a.agent}</span>
            <Pill kind="weight" hue="var(--color-muted)">{row.weight}</Pill>
            {a.pinned && <Pill kind="pinned" hue="var(--color-accent)">pinned</Pill>}
          </span>
          <span className="verbatim block truncate text-11 text-muted" data-dir>{a.provider === "bedrock" ? `${a.aws?.profile} · ${a.aws?.region}` : a.configDir ?? a.home ?? "the owner's own login"}</span>
        </span>
      </span>
      {a.provider === "bedrock" ? <span className="text-12 text-text">{row.fiveHour}</span> : <WindowBar which="5h" used={a.used5} out={a.exhausted} words={row.fiveHour} />}
      {a.provider === "bedrock" ? <span className="text-12 text-muted">{row.sevenDay}</span> : <WindowBar which="7d" used={a.used7} out={false} words={row.sevenDay} />}
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-12 lg:col-span-3 lg:col-start-1">
        {a.provider === "bedrock" ? <span className="text-muted">{row.pace}</span> : <Explain kind="pace" className={a.pace7 != null && a.pace7 > 0 ? "text-warning" : "text-muted"} data-pace={a.pace7 == null ? "" : String(Math.round(a.pace7))}>{row.pace}</Explain>}
        <span className="text-dim" aria-hidden="true">·</span>
        <Explain kind="live-runs" className={a.runs ? "text-accent" : "text-muted"} data-live={String(a.runs)} data-tiers={a.tiers?.join(",") ?? ""}>
          {row.live}
          {a.tiers?.length ? <span className="text-muted"> ({tiersLine(a.tiers)})</span> : null}
        </Explain>
        <span className="text-dim" aria-hidden="true">·</span>
        <Explain kind="score" className="mono text-muted" data-score={row.score}>
          score {row.score}
        </Explain>
        <Pill kind={`verdict:${a.verdict}`} hue={VERDICTS[a.verdict]} facts={[a.reason]}>
          {a.words}
        </Pill>
      </span>
      <span className="flex items-center justify-end gap-1 lg:col-start-4 lg:row-start-1 lg:row-span-2">{right}</span>
    </div>
  );
}

/** Where the add form's folder may come from: a suggestion found on the machine, with whether a login is there and who uses it already. */
function FolderOption({ f, chosen, onPick }: { f: LoginFolder; chosen: boolean; onPick(): void }) {
  return (
    <button type="button" className={`flex w-full items-center gap-3 rounded-row px-2 py-1 text-left text-12 hover:bg-raised ${chosen ? "bg-raised" : ""}`} disabled={!!f.inUse} aria-pressed={chosen} onClick={onPick} data-folder={f.path}>
      <span className="verbatim min-w-0 flex-1 truncate text-text">{f.dir}</span>
      <span className="flex-none text-11 text-muted">{f.agent}</span>
      <span className={`flex-none text-11 ${f.inUse ? "text-muted" : f.login ? "text-stage-merged" : "text-muted"}`}>{f.inUse ? `used by ${f.inUse}` : f.login ? "login found" : "no login yet"}</span>
    </button>
  );
}

/**
 * The Machine page's accounts: the table with each one's windows, pace, live runs, score and verdict;
 * add (a name, the agent, where its login lives: a folder found on the machine, one typed, or left empty
 * for a folder of its own under `~/.shogun/accounts/`), remove, pin, and each one's weight (how many live
 * runs it takes at once, in units of the pool's cap: the first thing to tune when the pool is busy).
 * Adding says the terminal command that logs the account in; shogun-flow never logs in itself.
 */
export function AccountsPanel({ accounts, accountsDir, folders = [], onChanged, onError }: { accounts: AccountView[]; accountsDir: string; folders?: LoginFolder[]; onChanged(list: AccountView[]): void; onError(e: string): void }) {
  const now = useNow();
  const [name, setName] = useState("");
  const [agent, setAgent] = useState<"claude" | "codex">("claude");
  const [dir, setDir] = useState("");
  const [bedrock, setBedrock] = useState(false);
  const [profile, setProfile] = useState("");
  const [region, setRegion] = useState("");
  const [credit, setCredit] = useState("");
  const [expires, setExpires] = useState("");
  const [error, setError] = useState<{ field: string; text: string } | null>(null);
  const [login, setLogin] = useState<string | null>(null);
  const [addedBedrock, setAddedBedrock] = useState(false);
  const [busy, setBusy] = useState(false);

  const add = () => {
    setBusy(true);
    setError(null);
    post<{ accounts: AccountView[]; login: string }>("/api/machine/accounts", bedrock ? { name: name.trim(), agent: "claude", provider: "bedrock", aws: { profile: profile.trim(), region: region.trim() }, budget: { credit: Number(credit), expires } } : { name: name.trim(), agent, ...(dir.trim() ? { dir: dir.trim() } : {}) })
      .then((r) => {
        onChanged(r.accounts);
        setLogin(r.login);
        setAddedBedrock(bedrock);
        setName("");
        setDir("");
        setProfile("");
        setRegion("");
        setCredit("");
        setExpires("");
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
  const suggested = folders.filter((f) => f.agent === agent);
  // Picking a suggested folder fills the field and names the account after the folder when the name is still empty.
  const pick = (f: LoginFolder) => {
    setDir(f.path === dir ? "" : f.path);
    if (!name.trim() && f.path !== dir) setName(f.dir.replace(/^~\//, "").replace(/^\.(claude|codex)-?/, "").replace(/^\.shogun\/accounts\//, "").replace(/[^a-z0-9-]/gi, "-").toLowerCase() || agent);
  };

  return (
    <Panel id="accounts" title="Accounts" about="the agents' accounts on this machine: a new run takes the one whose windows will be least spent once it has run two hours (an account about to reset is fine near its limit), and moves to another when it hits its usage limit. A full, busy or held account is skipped; one spending its week ahead of pace is the last resort. The weight is how many runs an account takes at once, in units of the pool's cap. The same table is shogun-flow accounts in a terminal">
      <div className="px-6 max-md:px-4" data-accounts-list>
        {accounts.length ? (
          accounts.map((a) => (
            <AccountLine
              key={a.name}
              a={a}
              now={now}
              right={
                <>
                  <select className="field w-20 text-12" aria-label={`weight of ${a.name}`} value={String(a.weight ?? 1)} onChange={(e) => change(a, { weight: Number(e.target.value) })} data-weight>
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
                </>
              }
            />
          ))
        ) : (
          <div className="py-3 text-13 text-muted">no account added: every agent runs on your own login. add a second one to keep working through a usage limit.</div>
        )}
      </div>
      <Line label="add an account" hint={bedrock ? "Claude uses the named AWS profile outside the session shell. Set the credit in USD and the last day it can be spent." : <>a name, the agent, and where its login lives: one of the folders found on this machine, one you type, or left empty for a folder of its own under <span className="verbatim">{accountsDir}</span>. only whether a login file is there is read</>} error={error?.text}>
        <div className="grid w-full gap-2">
          <div className="flex w-full flex-wrap items-center gap-2">
            <input className="field w-40" aria-label="account name" placeholder="name" value={name} onChange={(e) => setName(e.target.value)} />
            <select className="field w-28" aria-label="agent" value={agent} disabled={bedrock} onChange={(e) => setAgent(e.target.value as "claude" | "codex")}>
              <option value="claude">claude</option>
              <option value="codex">codex</option>
            </select>
            {!bedrock && <input className="field min-w-0 flex-1" aria-label="login folder" placeholder="folder (optional)" value={dir} onChange={(e) => setDir(e.target.value)} />}
            <Button variant="primary" disabled={busy || !name.trim() || (bedrock && (!profile.trim() || !region.trim() || !(Number(credit) > 0) || !expires))} onClick={add}>
              {busy ? "adding" : "add"}
            </Button>
          </div>
          <label className="flex items-center gap-2 text-12 text-muted"><input type="checkbox" checked={bedrock} onChange={(e) => { setBedrock(e.target.checked); if (e.target.checked) setAgent("claude"); }} />Claude on Amazon Bedrock</label>
          {bedrock && <div className="flex flex-wrap gap-2">
            <input className="field" aria-label="AWS profile" placeholder="AWS profile" value={profile} onChange={(e) => setProfile(e.target.value)} />
            <input className="field" aria-label="AWS region" placeholder="region, e.g. us-east-1" value={region} onChange={(e) => setRegion(e.target.value)} />
            <input className="field" aria-label="credit in USD" type="number" min="0.01" step="0.01" placeholder="credit USD" value={credit} onChange={(e) => setCredit(e.target.value)} />
            <input className="field" aria-label="credit expiry" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </div>}
          {suggested.length > 0 && (
            <div className="grid gap-0.5" data-folders>
              <span className="text-11 text-muted">found on this machine:</span>
              {suggested.map((f) => (
                <FolderOption key={f.path} f={f} chosen={f.path === dir} onPick={() => pick(f)} />
              ))}
            </div>
          )}
        </div>
      </Line>
      {login && (
        <div className="px-6 pb-4 text-12 text-muted max-md:px-4" data-login-hint>
          {addedBedrock ? "added. check access from a terminal before starting runs:" : "added. log it in from a terminal, then runs can take it:"}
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
