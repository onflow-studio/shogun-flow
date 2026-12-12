import qrcode from "qrcode-generator";
import { useEffect, useState, type ReactNode } from "react";
import { ApiError, type BoardKeyView, get, type MachineView, type Overview as OverviewData, post, type ProjectRow, type RemoteView, type SecretView, type ServiceView, useNow } from "./api.ts";
import { teamName, teamNames, teamsOf } from "../teams.ts";
import { railNames } from "./rail.ts";
import { RoleSquare } from "./ui.tsx";
import { projectIndex } from "./api.ts";
import { heartbeatText } from "./heartbeat.ts";
import { Def, Line, OnOff, Panel, Secret, ServiceRow } from "./Settings.tsx";
import { Ago, Button, Orb } from "./ui.tsx";
import { AccountsPanel } from "./Accounts.tsx";
import { placesWords } from "../core/dispatcher.ts";
import { loopLine } from "../core/loops.ts";
import { del } from "./api.ts";

/** The daemon's loops, one line each with its last tick, ticking with the page's clock. */
function LoopsLine({ loops }: { loops: MachineView["loops"] }) {
  const now = useNow();
  if (!loops.length) return null;
  return (
    <Line label="the loops" hint="each loop of the daemon and when it last ticked; one whose pass never finishes is started again and the Activity page says so">
      <span className="flex flex-col gap-1 text-12 text-muted" data-loops>
        {loops.map((l) => (
          <span key={l.name} className={l.restarts ? "text-warning" : undefined} data-loop={l.name}>
            {loopLine(l, now)}
          </span>
        ))}
      </span>
    </Line>
  );
}

/** The worktrees no live run uses, each with the run that left it and a `remove`; the sweep takes the ended runs' on its own. */
function WorktreesPanel({ worktrees, onChanged, onError }: { worktrees: MachineView["worktrees"]; onChanged(list: MachineView["worktrees"]): void; onError(e: string): void }) {
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const names = railNames(worktrees.map((w) => w.project));
  const remove = (w: MachineView["worktrees"][number]) => {
    setBusy(`${w.project}/${w.name}`);
    del<{ worktrees: MachineView["worktrees"] }>(`/api/p/${encodeURIComponent(w.project)}/worktrees/${encodeURIComponent(w.name)}`)
      .then((r) => onChanged(r.worktrees))
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(null));
  };
  return (
    <Panel title="Worktrees left behind" about="checkouts under .shogun/worktrees no live run uses: a finished run's goes in the daily sweep, a folder no run of this machine made waits for you">
      {worktrees.length ? (
        worktrees.map((w) => (
          <div key={`${w.project}/${w.name}`} className="flex items-center gap-3 border-b border-border px-6 py-3 max-md:px-4" data-worktree={w.name}>
            <RoleSquare index={projectIndex(w.project)} />
            <span className="verbatim text-13 text-muted">{names.get(w.project) ?? w.project}</span>
            <span className="mono min-w-0 flex-1 truncate text-13 text-text">{w.name}</span>
            <span className="text-12 text-muted">
              {w.run ? (
                <>
                  run <span className="mono">{w.run.slice(0, 8)}</span>
                  {w.endedAt != null && (
                    <>
                      , ended <Ago ts={w.endedAt} now={now} /> ago
                    </>
                  )}
                </>
              ) : (
                "no run of this machine"
              )}
            </span>
            <Button variant="ghost" disabled={busy === `${w.project}/${w.name}`} onClick={() => remove(w)}>
              remove
            </Button>
          </div>
        ))
      ) : (
        <div className="px-6 py-4 text-13 text-muted max-md:px-4">nothing left behind</div>
      )}
    </Panel>
  );
}

type Note = { text: string; tone: "ok" | "warning" | "danger" };
const noteClass = (n: Note) => `text-12 ${n.tone === "ok" ? "text-muted" : n.tone === "warning" ? "text-warning" : "text-danger"}`;

/** A QR code as plain SVG squares, dark on light with the four-module quiet border, so any phone camera reads it. */
function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cells: string[] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) cells.push(`M${c + 4} ${r + 4}h1v1h-1z`);
  return (
    <svg viewBox={`0 0 ${n + 8} ${n + 8}`} width={size} height={size} role="img" aria-label={`QR code for ${text}`} className="flex-none rounded-[2px]" shapeRendering="crispEdges">
      <rect width={n + 8} height={n + 8} fill="#e6fbff" />
      <path d={cells.join("")} fill="#030507" />
    </svg>
  );
}

/** A topic nobody could guess: `shogun-` and 16 hex characters from the browser's random source. */
const newTopic = () => `shogun-${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

/**
 * How to get pushes on the phone, in four steps, with a topic made here: it is set at once, and
 * shown (with a QR code to scan) only right after, since the board never reads a secret back.
 */
function PhoneSetup({ server, topic, onSecrets, onError }: { server: string; topic: SecretView | undefined; onSecrets(s: SecretView[]): void; onError(e: string): void }) {
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sure, setSure] = useState(false);
  // The code is for the topic made here: once the stored topic is another one, it would mislead.
  const stale = !!fresh && (topic?.source !== "board" || (!!topic.last4 && !fresh.endsWith(topic.last4)));
  useEffect(() => {
    if (stale) setFresh(null);
  }, [stale]);
  const fromEnv = topic?.source === "env";
  const replaces = topic?.source === "board" && !fresh;
  const base = (server || "https://ntfy.sh").replace(/\/+$/, "");
  const generate = () => {
    if (replaces && !sure) return setSure(true);
    const value = newTopic();
    post<{ secrets: SecretView[] }>("/api/secrets/SHOGUN_NTFY_TOPIC", { value })
      .then((r) => {
        onSecrets(r.secrets);
        setFresh(value);
        setSure(false);
        setCopied(false);
      })
      .catch((e: Error) => onError(e.message));
  };
  const copy = () => {
    if (!fresh) return;
    void navigator.clipboard?.writeText(fresh).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="grid gap-6 border-b border-border px-6 py-5 md:grid-cols-[minmax(0,1fr)_auto] max-md:px-4">
      <div className="min-w-0">
        <div className="text-15 font-medium">on your phone</div>
        <ol className="mt-3 grid list-decimal gap-2 pl-5 text-13 text-muted marker:text-dim">
          <li>
            install <span className="text-text">ntfy</span>, free on the App Store and Google Play.
          </li>
          <li>generate a topic here: a name nobody could guess, since anyone who knows it can read your pushes. or paste your own below.</li>
          <li>
            scan the code with your phone, or in the app tap <span className="text-text">+</span> and subscribe to the topic on <span className="verbatim text-text">{base.replace(/^https?:\/\//, "")}</span>. a second phone subscribes the same way.
          </li>
          <li>
            <span className="text-text">send a test</span>, below: it should reach your phone in a few seconds.
          </li>
        </ol>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant={topic?.source ? "secondary" : "primary"} disabled={fromEnv} onClick={generate}>
            {sure ? "confirm: replace the topic" : topic?.source === "board" ? "generate a new topic" : "generate a topic"}
          </Button>
          {sure && (
            <Button variant="ghost" onClick={() => setSure(false)}>
              cancel
            </Button>
          )}
          {fromEnv && <span className="text-12 text-muted">the topic comes from the environment, which wins: change it there.</span>}
          {sure && <span className="text-12 text-warning">every phone stops getting pushes until it subscribes to the new one.</span>}
        </div>
      </div>
      {fresh ? (
        <div className="flex flex-col items-center gap-2">
          <Qr text={`${base}/${fresh}`} />
          <button type="button" onClick={copy} className="verbatim text-12 text-muted hover:text-text" title="copy the topic">
            {fresh} {copied ? "· copied" : "· copy"}
          </button>
        </div>
      ) : (
        <div className="flex h-[168px] w-[168px] items-center justify-center rounded-[2px] border border-dashed border-border px-4 text-center text-12 text-muted max-md:hidden">{topic?.source ? "a code to scan shows here when you generate a topic" : "generate a topic and a code to scan shows here"}</div>
      )}
    </div>
  );
}

/**
 * The phone, one for every project on this machine: on or off, the topic and the code to scan,
 * the server, a test. A project only turns its own cards on or off. The machine's page shows it,
 * and so does a project's setup while the machine has no phone yet.
 */
export function PhonePanel({ id, title = "Phone", about = "a push to your phone when a card blocks a run, for every project on this machine", footer, onChanged, onError }: { id?: string; title?: ReactNode; about?: ReactNode; footer?: ReactNode; onChanged?(): void; onError(e: string): void }) {
  const [view, setView] = useState<MachineView | null>(null);
  const [secrets, setSecrets] = useState<SecretView[]>([]);
  const [server, setServer] = useState("");
  const [serverError, setServerError] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    Promise.all([get<MachineView>("/api/machine"), get<{ secrets: SecretView[] }>("/api/secrets")])
      .then(([v, s]) => {
        setView(v);
        setServer(v.phone.server);
        setSecrets(s.secrets);
      })
      .catch((e: Error) => onError(e.message));
  useEffect(() => {
    void load();
  }, []);

  if (!view) return <div className="px-3 py-2 text-muted">reading the phone</div>;
  const phone = view.phone;
  const serverDirty = server.trim() !== phone.server;

  /** Saves the phone's settings for the machine; true when saved. */
  const save = async (patch: { on?: boolean; server?: string }): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await post<MachineView>("/api/machine", { phone: patch });
      setView(r);
      setServer(r.phone.server);
      setServerError(null);
      onChanged?.();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.fields["phone.server"]) setServerError(e.fields["phone.server"]);
      else onError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setNote(null);
    // The test goes out with the saved settings: a new server is saved first.
    if (serverDirty && !(await save({ server: server.trim() }))) return;
    post("/api/machine/phone/test")
      .then(() => setNote({ text: "sent: it should be on your phone now", tone: "ok" }))
      .catch((e: Error) => setNote({ text: e.message, tone: "warning" }));
  };

  return (
    <Panel id={id} title={title} about={about}>
      <Line label="phone" hint={<>off, no project's cards reach it; each project also turns its own cards on or off <Def value="on" /></>}>
        <OnOff label="phone" on={phone.on} onChange={(on) => void save({ on })} />
        {!phone.on && <span className="w-full text-12 text-warning">off for every project: nothing is sent until you turn it on.</span>}
      </Line>
      <PhoneSetup
        server={phone.server}
        topic={secrets.find((x) => x.name === "SHOGUN_NTFY_TOPIC")}
        onSecrets={(s) => {
          setSecrets(s);
          void load();
          onChanged?.();
        }}
        onError={onError}
      />
      <Line label="server" hint={<>the public one or your own <Def value={view.defaults.server} /></>} error={serverError ?? undefined}>
        <input className="field w-full max-w-md max-md:w-full" aria-label="server" value={server} onChange={(e) => setServer(e.target.value)} />
        {serverDirty && (
          <Button disabled={busy} onClick={() => void save({ server: server.trim() })}>
            save
          </Button>
        )}
      </Line>
      <Secret
        secret={secrets.find((s) => s.name === "SHOGUN_NTFY_TOPIC")}
        onChange={(s) => {
          setSecrets(s);
          void load();
          onChanged?.();
        }}
        onError={onError}
      />
      <div className="flex flex-wrap items-center justify-between gap-3 bg-bg px-6 py-3 max-md:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button disabled={busy} onClick={() => void test()}>
            {serverDirty ? "save and send a test" : "send a test"}
          </Button>
          {note && <span className={noteClass(note)}>{note.text}</span>}
        </div>
        {footer}
      </div>
    </Panel>
  );
}

/** The machine's own settings, for every project: the phone, the cap, the port, whether the daemon is kept running. */
/** The daemon as the status line used to say it: how many agents work out of the cap, and how long it has run. */
function DaemonLine({ overview }: { overview: Pick<OverviewData, "live" | "waiting" | "maxAgents" | "startedAt"> | null }) {
  const now = useNow();
  if (!overview) return null;
  return (
    <Line label="the daemon" hint="agents at work over every project, out of the machine's cap, and how long the daemon has run">
      <span className="flex items-center gap-2 text-13 text-muted" data-daemon>
        {overview.live - (overview.waiting ?? 0) > 0 && <Orb state="working" label="agents at work" />}
        <span>{placesWords(overview.live - (overview.waiting ?? 0), overview.maxAgents, overview.waiting)}</span>
        <span>·</span>
        <span>{heartbeatText({ startedAt: overview.startedAt }, now)}</span>
      </span>
    </Line>
  );
}

/** One project's team, typed in a field with the names in use to pick from; written on Enter or when the field is left. */
function TeamField({ row, name, known, onTeam }: { row: Pick<ProjectRow, "project" | "team">; name: string; known: string[]; onTeam(project: string, team: string | null): void }) {
  const [value, setValue] = useState(row.team ?? "");
  useEffect(() => setValue(row.team ?? ""), [row.team]);
  const commit = () => {
    const team = teamName(value);
    if (team !== (row.team ?? null)) onTeam(row.project, team);
  };
  return (
    <div className="flex items-center gap-3 border-b border-border px-6 py-3 max-md:px-4" data-team-row={row.project}>
      <RoleSquare index={projectIndex(row.project)} />
      <span className="verbatim min-w-0 flex-1 truncate text-13" title={row.project}>{name}</span>
      <input
        className="field w-56 max-md:w-40"
        aria-label={`team of ${row.project}`}
        placeholder="no team"
        list="shogun-teams"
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
      <datalist id="shogun-teams">
        {known.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </div>
  );
}

/** Teams: each project's team, by name, on the Machine page. The list is grouped by them on Home and in the selector. */
export function TeamsPanel({ rows, onTeam }: { rows: Array<Pick<ProjectRow, "project" | "team">>; onTeam(project: string, team: string | null): void }) {
  const names = railNames(rows.map((r) => r.project));
  const known = teamNames(teamsOf(rows.map((r) => r.project), (p) => rows.find((r) => r.project === p)?.team ?? null));
  return (
    <Panel title="Teams" about="group your projects: a team's name on each one. Home, the header and the selector show them together; an empty field takes a project out of its team">
      {rows.map((r) => (
        <TeamField key={r.project} row={r} name={names.get(r.project) ?? r.project} known={known} onTeam={onTeam} />
      ))}
      {!rows.length && <div className="px-6 py-4 text-13 text-muted max-md:px-4">no project is served</div>}
    </Panel>
  );
}


/** A list typed one per line, saved on blur or Enter; what is kept comes back from the daemon. */
function ListField({ label, value, placeholder, onSave }: { label: string; value: string[]; placeholder: string; onSave(list: string[]): void }) {
  const [text, setText] = useState(value.join("\n"));
  useEffect(() => setText(value.join("\n")), [value.join("\n")]);
  const save = () => {
    const list = text.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
    if (list.join("\n") !== value.join("\n")) onSave(list);
  };
  return <textarea className="field w-72 max-md:w-full" rows={Math.max(2, Math.min(6, text.split("\n").length))} aria-label={label} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && save()} />;
}

/**
 * Lets one more browser in: a key the daemon mints for this browser, already let in, as a link for
 * this machine and one for each host on the proxy's list, to copy (or scan, on a phone). Good once.
 */
function LinkBrowser({ onError }: { onError(e: string): void }) {
  const [made, setMade] = useState<BoardKeyView | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const now = useNow();
  const live = made && made.expires > now ? made : null;
  const make = () =>
    post<BoardKeyView>("/api/board/key")
      .then((k) => {
        setMade(k);
        setCopied(null);
      })
      .catch((e: Error) => onError(e.message));
  const copy = (url: string) => void navigator.clipboard?.writeText(url).then(() => setCopied(url), () => setCopied(null));
  return (
    <Line label="another browser" hint="a link that lets one more browser in, once, within ten minutes: your phone over the private network, or another browser on this machine. it is good for one browser only">
      <div className="grid w-full gap-3" data-link-browser>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={make}>{live ? "make a new link" : "link another browser"}</Button>
          {live && (
            <span className="text-12 text-muted">
              good once, until <span className="mono">{new Date(live.expires).toLocaleTimeString([], { timeStyle: "short" })}</span>
            </span>
          )}
          {made && !live && <span className="text-12 text-muted">the link expired: make a new one</span>}
        </div>
        {live?.links.map((l) => (
          <div key={l.url} className="flex min-w-0 items-center gap-3" data-board-link={l.where}>
            {l.where !== "this machine" && <Qr text={l.url} size={112} />}
            <div className="grid min-w-0 gap-1">
              <span className="text-12 text-muted">{l.where === "this machine" ? "on this machine, or a device with an SSH tunnel to it" : `through the proxy, on ${l.where}`}</span>
              <button type="button" onClick={() => copy(l.url)} className="verbatim min-w-0 break-all text-left text-12 text-text hover:text-accent">
                {l.url} <span className="text-muted">{copied === l.url ? "· copied" : "· copy"}</span>
              </button>
            </div>
          </div>
        ))}
      </div>
    </Line>
  );
}

/**
 * Remote access over a private network: on or off, the proxy's hosts, its identity header and the
 * allow list, the last use, and the owner's own command for each way of serving. The daemon never
 * listens anywhere but 127.0.0.1: the instructions are for a proxy the owner runs. A browser elsewhere
 * is let in once, through a link a browser already let in makes here.
 */
export function RemotePanel({ remote, onChanged, onError }: { remote: RemoteView; onChanged(next: MachineView): void; onError(e: string): void }) {
  const [header, setHeader] = useState(remote.header);
  const [note, setNote] = useState<Note | null>(null);
  useEffect(() => setHeader(remote.header), [remote.header]);
  const save = (patch: Partial<Pick<RemoteView, "on" | "hosts" | "header" | "allow">>) =>
    post<MachineView>("/api/machine/remote", patch)
      .then((v) => {
        onChanged(v);
        setNote({ text: "saved to the machine's config.json", tone: "ok" });
      })
      .catch((e: Error) => {
        setNote({ text: `not saved: ${e.message}`, tone: "danger" });
        onError(e.message);
      });
  return (
    <Panel id="remote" title="Remote access" about="the board on your other devices over a private network you already run; the daemon keeps listening on this machine only" right={<OnOff on={remote.on} onChange={(on) => void save({ on })} label="remote access" />}>
      <div className="px-6 py-3 text-13 max-md:px-4" role="status" data-remote-line>
        <span className={remote.on ? (remote.allow.length && remote.hosts.length ? "text-accent" : "text-warning") : "text-muted"}>{remote.line}</span>
        {remote.last && <span className="ml-3 text-12 text-muted">last used <span className="mono">{new Date(remote.last.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</span></span>}
      </div>
      <Line label="hosts" hint="the names the proxy answers on, as a browser sends them in Host (the port when not 443), one per line">
        <ListField label="remote hosts" value={remote.hosts} placeholder="this-machine.your-network" onSave={(hosts) => void save({ hosts })} />
      </Line>
      <Line label="who may" hint={<>the identities the proxy puts in its <span className="mono">{remote.header}</span> header, one per line; nobody listed, nobody comes in</>}>
        <ListField label="allowed identities" value={remote.allow} placeholder="you@example.com" onSave={(allow) => void save({ allow })} />
      </Line>
      <Line label="identity header" hint={<>the header the proxy sets with who is on the other side <Def value="x-forwarded-user" /></>}>
        <input className="field w-72 max-md:w-full" aria-label="identity header" value={header} onChange={(e) => setHeader(e.target.value)} onBlur={() => header.trim() !== remote.header && void save({ header })} />
      </Line>
      <LinkBrowser onError={onError} />
      <div className="grid gap-3 border-t border-border px-6 py-4 max-md:px-4" data-remote-instructions>
        <div className="text-12 text-muted">what you run, one or the other; shogun-flow runs neither:</div>
        {remote.instructions.map((i) => (
          <div key={i.kind} className="grid gap-1">
            <div className="text-13 font-medium">{i.title}</div>
            <pre className="verbatim overflow-x-auto rounded-[4px] bg-status px-3 py-2 text-12">{i.command}</pre>
            {i.lines.map((l, n) => (
              <div key={n} className="text-12 text-muted">{l}</div>
            ))}
          </div>
        ))}
      </div>
      {note && (
        <div className="flex justify-end border-t border-border bg-bg px-6 py-3 max-md:px-4">
          <span className={noteClass(note)}>{note.text}</span>
        </div>
      )}
    </Panel>
  );
}

/** What the CTO's switch says it will and will never decide, in one sentence (docs/roles.md says the same). */
export const CTO_SENTENCE =
  "decides the routine cards for you on every project (an agent's question, a blocked or failed run, a plan to build, a hand-over to send back, a blocker nobody queued, checks to run again), and never a secret, production, money, deleting data, a merge, what agents may do or an issue's scope";

/**
 * The CTO: a second reader above triage for every project on the machine. Off until turned on; a
 * project opts out by turning the `cto` role off on its Team page.
 */
export function CtoPanel({ view, onChanged, onError }: { view: MachineView; onChanged(v: MachineView): void; onError(e: string): void }) {
  const save = (patch: { on?: boolean; digest?: boolean }) => {
    post<MachineView>("/api/machine", { cto: patch })
      .then(onChanged)
      .catch((e: Error) => onError(e.message));
  };
  return (
    <Panel id="cto" title="CTO" about="a second reader above triage: each decision is listed under Decided for you in the Inbox, with why, and you can overrule it">
      <Line label="cto" hint={<>{CTO_SENTENCE} <Def value="off" /></>}>
        <OnOff label="cto" on={view.cto.on} onChange={(on) => save({ on })} />
      </Line>
      <Line label="daily list" hint={<>once a day, the decisions made for you, on the phone when it is on; sent whether or not the digest is <Def value="on" /></>}>
        <OnOff label="the CTO's daily list" on={view.cto.digest} onChange={(digest) => save({ digest })} />
      </Line>
    </Panel>
  );
}

/**
 * The digest: twice a day (or whenever the owner says), what shipped, what is stuck and what waits,
 * over every project, on Home and on the phone. Off until turned on; the times are a role's `at`.
 */
export function DigestPanel({ view, onChanged, onError }: { view: MachineView; onChanged(v: MachineView): void; onError(e: string): void }) {
  const [at, setAt] = useState(view.digest.at);
  const [atError, setAtError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const atDirty = at.trim() !== view.digest.at;
  const save = (patch: { on?: boolean; at?: string }) => {
    setBusy(true);
    post<MachineView>("/api/machine", { digest: patch })
      .then((r) => {
        onChanged(r);
        setAt(r.digest.at);
        setAtError(null);
      })
      .catch((e: Error) => {
        if (e instanceof ApiError && e.fields["digest.at"]) setAtError(e.fields["digest.at"]);
        else onError(e.message);
      })
      .finally(() => setBusy(false));
  };
  return (
    <Panel id="digest" title="Digest" about="a short note of what shipped, what is stuck and what waits for you, over every project: on Home, and on the phone when it is on">
      <Line label="digest" hint={<>off, nothing is written or sent <Def value="off" /></>}>
        <OnOff label="digest" on={view.digest.on} onChange={(on) => save({ on })} />
      </Line>
      <Line label="at" hint={<>times of day, the machine's clock, as a role's <span className="verbatim">at</span> <Def value={view.defaults.digestAt} /></>} error={atError ?? undefined}>
        <input className="field w-56 max-md:w-full" aria-label="digest times" value={at} onChange={(e) => setAt(e.target.value)} onKeyDown={(e) => e.key === "Enter" && atDirty && save({ at: at.trim() })} />
        {atDirty && (
          <Button variant="primary" disabled={busy} onClick={() => save({ at: at.trim() })}>
            save
          </Button>
        )}
      </Line>
    </Panel>
  );
}

/**
 * Jarvis: a voice to talk about every project, on its page above Home. Off until turned on; it needs
 * ElevenLabs' key (restricted to ElevenAgents write) and an agent, which the daemon makes in the account.
 */
export function JarvisPanel({ view, onChanged, onError }: { view: MachineView; onChanged(v: MachineView): void; onError(e: string): void }) {
  const [secrets, setSecrets] = useState<SecretView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(view.jarvis.name ?? "");
  const nameDirty = name.trim() !== (view.jarvis.name ?? "");
  useEffect(() => {
    get<{ secrets: SecretView[] }>("/api/secrets")
      .then((r) => setSecrets(r.secrets))
      .catch((e: Error) => onError(e.message));
  }, []);
  const send = (path: string, body: unknown) => {
    setBusy(true);
    setError(null);
    post<MachineView>(path, body)
      .then(onChanged)
      .catch((e: Error) => (e instanceof ApiError ? setError(e.message) : onError(e.message)))
      .finally(() => setBusy(false));
  };
  const key = secrets.find((x) => x.name === "ELEVENLABS_API_KEY");
  return (
    <Panel id="jarvis" title="Jarvis" about="an experiment: a voice above Home to talk about every project. it knows what Home knows, looks deeper when asked, and changes things only after your spoken yes. the voice is an ElevenLabs agent in your account, billed there">
      <Line label="jarvis" hint={<>on, Jarvis sits above Home in the rail <Def value="off" /></>}>
        <OnOff label="jarvis" on={view.jarvis.on} onChange={(on) => send("/api/machine", { jarvis: { on } })} />
      </Line>
      <Line label="speaks up" hint={<>in a talk, Jarvis says when something needs you: a new card, a pull request turning red, a failed deploy, the usage limit, a merge you queued. never while it speaks, at most once in 30 seconds <Def value="on" /></>}>
        <OnOff label="speaks up" on={view.jarvis.interrupt} onChange={(interrupt) => send("/api/machine", { jarvis: { interrupt } })} />
      </Line>
      <Line label="pauses radio flow" hint={<>a talk from this machine pauses Radio Flow while it plays, and plays it again when the talk pauses or ends. never from the phone <Def value="on" /></>}>
        <OnOff label="pauses radio flow" on={view.jarvis.music} onChange={(music) => send("/api/machine", { jarvis: { music } })} />
      </Line>
      <Line label="your name" hint="what Jarvis calls you when it says hello; kept on this machine only. empty, it names no one">
        <input className="field w-56 max-md:w-full" aria-label="your name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && nameDirty && send("/api/machine", { jarvis: { name: name.trim() } })} />
        {nameDirty && (
          <Button variant="primary" disabled={busy} onClick={() => send("/api/machine", { jarvis: { name: name.trim() } })}>
            save
          </Button>
        )}
      </Line>
      <Secret
        secret={key}
        onChange={(s) => {
          setSecrets(s);
          get<MachineView>("/api/machine").then(onChanged).catch(() => {});
        }}
        onError={onError}
      />
      <Line label="agent" hint="the ElevenLabs agent Jarvis talks through: made in your account once, its voice and model yours to change there" error={error ?? undefined}>
        {view.jarvis.agentId ? (
          <>
            <span className="verbatim text-13 text-muted">{view.jarvis.agentId}</span>
            <Button variant="ghost" disabled={busy} onClick={() => send("/api/jarvis/agent", { agentId: null })}>
              forget
            </Button>
          </>
        ) : (
          <Button variant="primary" disabled={busy || !view.jarvis.key} onClick={() => send("/api/jarvis/agent", {})}>
            {busy ? "making it" : view.jarvis.key ? "make the agent" : "set the key first"}
          </Button>
        )}
      </Line>
    </Panel>
  );
}

export function Machine({ onError, overview = null, onTeam }: { onError(e: string): void; overview?: (Pick<OverviewData, "live" | "waiting" | "maxAgents" | "startedAt"> & { projects?: Array<Pick<ProjectRow, "project" | "team">> }) | null; onTeam?(project: string, team: string | null): void }) {
  const [view, setView] = useState<MachineView | null>(null);
  const [service, setService] = useState<ServiceView | null>(null);
  const [cap, setCap] = useState("");
  const [capError, setCapError] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    get<MachineView>("/api/machine")
      .then((v) => {
        setView(v);
        setCap(String(v.home.maxAgents));
      })
      .catch((e: Error) => onError(e.message));
    get<{ service: ServiceView }>("/api/service")
      .then((r) => setService(r.service))
      .catch(() => setService(null));
  }, []);

  const capDirty = !!view && cap.trim() !== String(view.home.maxAgents);
  const saveCap = () => {
    const n = Number(cap);
    if (!Number.isInteger(n) || n < 1 || n > 50) return setCapError("a whole number from 1 to 50");
    setSaving(true);
    post<MachineView>("/api/machine", { maxAgents: n })
      .then((r) => {
        setView(r);
        setCap(String(r.home.maxAgents));
        setCapError(null);
        setNote({ text: "saved to the machine's config.json", tone: "ok" });
      })
      .catch((e: Error) => setNote({ text: `not saved: ${e.message}`, tone: "danger" }))
      .finally(() => setSaving(false));
  };

  return (
    <div className="h-full overflow-auto">
      <div className="grid gap-4 px-6 py-6 max-md:px-0 max-md:py-0">
        <PhonePanel onError={onError} />
        {onTeam && overview?.projects && overview.projects.length > 1 && <TeamsPanel rows={overview.projects} onTeam={onTeam} />}
        {view && <AccountsPanel accounts={view.accounts} accountsDir={view.accountsDir} folders={view.folders} onChanged={(accounts) => setView({ ...view, accounts })} onError={onError} />}
        {view && <WorktreesPanel worktrees={view.worktrees} onChanged={(worktrees) => setView({ ...view, worktrees })} onError={onError} />}
        {view && <RemotePanel remote={view.remote} onChanged={setView} onError={onError} />}
        {view && <DigestPanel view={view} onChanged={setView} onError={onError} />}
        {view && <CtoPanel view={view} onChanged={setView} onError={onError} />}
        {view && <JarvisPanel view={view} onChanged={setView} onError={onError} />}
        <Panel title="This machine" about="what every project on this machine shares">
          <DaemonLine overview={overview} />
          {view && <LoopsLine loops={view.loops} />}
          {view ? (
            <>
              <Line label="machine-wide cap" hint={<>how many agents work at once, over every project, 1 to 50 <Def value={view.defaults.maxAgents} /></>} error={capError ?? undefined}>
                <input className="field w-56 max-md:w-full" aria-label="machine-wide cap" inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} />
              </Line>
              <Line label="port" hint="where the board listens; the next free one is taken when it is in use. read when the daemon starts">
                <span className="verbatim text-13 text-muted">{view.home.port}</span>
              </Line>
            </>
          ) : (
            <div className="px-6 py-4 text-muted max-md:px-4">reading the machine</div>
          )}
          <ServiceRow value={service} />
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border bg-bg px-6 py-3 max-md:px-4">
            {note && <span className={noteClass(note)}>{note.text}</span>}
            {!note && capDirty && <span className="text-12 text-warning">not saved</span>}
            <Button variant={capDirty ? "primary" : "secondary"} disabled={!capDirty || saving} onClick={saveCap}>
              {saving ? "saving" : "save"}
            </Button>
          </div>
        </Panel>
        <p className="px-1 text-11 leading-relaxed text-muted max-md:px-4 max-md:pb-6">
          these save to <span className="verbatim text-muted">~/.shogun/config.json</span> (the accounts as names and folders, never a token), and the topic to <span className="verbatim text-muted">~/.shogun/secrets.json</span>, readable by you only. each project's own settings are on its settings page.
        </p>
      </div>
    </div>
  );
}
