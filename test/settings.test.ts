import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LinearTracker } from "../src/adapters/linear.ts";
import { Phone } from "../src/adapters/ntfy.ts";
import { makeTracker } from "../src/adapters/trackers.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { accountRow } from "../src/core/accounts.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { homePaths, loadHome, saveHome } from "../src/home.ts";
import { secretStore, SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const KEY = "lin_api_sample_9f3c2e71";
const TOPIC = "sample-topic-4b8d1a20";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-settings-"));

describe("the secret store", () => {
  it("is created readable by its owner only", () => {
    const home = tmp();
    const store = secretStore({}, home);
    store.set("LINEAR_API_KEY", KEY);
    const file = homePaths(home).secrets;
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(store.get("LINEAR_API_KEY")).toBe(KEY);
    store.set("LINEAR_API_KEY", null);
    expect(store.get("LINEAR_API_KEY")).toBeUndefined();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses a file others can read, on every read, without its values", () => {
    const home = tmp();
    const store = secretStore({}, home);
    store.set("LINEAR_API_KEY", KEY);
    const file = homePaths(home).secrets;
    chmodSync(file, 0o644);
    expect(() => store.get("LINEAR_API_KEY")).toThrow(`can be read by others (mode 644): run chmod 600 ${file}`);
    expect(() => store.set("SHOGUN_NTFY_TOPIC", TOPIC)).toThrow("can be read by others");
    const view = store.view();
    expect(view.every((s) => s.error?.includes("chmod 600"))).toBe(true);
    expect(JSON.stringify(view)).not.toContain(KEY);
    chmodSync(file, 0o600);
    expect(store.get("LINEAR_API_KEY")).toBe(KEY);
  });

  it("takes an exported variable before the store", () => {
    const home = tmp();
    secretStore({}, home).set("LINEAR_API_KEY", KEY);
    const store = secretStore({ LINEAR_API_KEY: "lin_api_from_the_shell" }, home);
    expect(store.get("LINEAR_API_KEY")).toBe("lin_api_from_the_shell");
    expect(store.view().find((s) => s.name === "LINEAR_API_KEY")).toMatchObject({ source: "env", last4: null });
    // The environment wins even over a store it cannot read.
    chmodSync(homePaths(home).secrets, 0o644);
    expect(store.get("LINEAR_API_KEY")).toBe("lin_api_from_the_shell");
  });

  it("shows a secret set on the board by its last 4 characters, and a short one by none", () => {
    const store = secretStore({}, tmp());
    store.set("LINEAR_API_KEY", KEY);
    store.set("SHOGUN_NTFY_TOPIC", "short");
    expect(store.view().map((s) => [s.name, s.source, s.last4])).toEqual([
      ["LINEAR_API_KEY", "board", "2e71"],
      ["SHOGUN_NTFY_TOPIC", "board", null],
      ["OPENAI_API_KEY", null, null],
      ["ELEVENLABS_API_KEY", null, null],
    ]);
  });
});

describe("a secret set while the daemon runs", () => {
  it("reaches the Linear tracker at its next call", async () => {
    const store = secretStore({}, tmp());
    const seen: string[] = [];
    const fetch = async (_url: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>).authorization!);
      return Response.json({ data: { viewer: { id: "u-1" }, teams: { nodes: [{ id: "t", key: "WID", name: "Widgets", states: { nodes: [{ id: "s1", name: "In Progress" }, { id: "s2", name: "In Review" }] } }] } } });
    };
    const opts = () => ({ team: "WID", ready: { label: "ready" }, states: { working: "In Progress", review: "In Review" }, comments: false, waiting: { label: "waiting" } });
    const tracker = new LinearTracker(() => store.get("LINEAR_API_KEY"), opts, fetch);
    expect((await tracker.checks())[0]).toMatchObject({ name: "linear key", ok: false, detail: "LINEAR_API_KEY is not set" });
    store.set("LINEAR_API_KEY", KEY);
    expect((await tracker.checks()).map((c) => c.ok)).toEqual([true, true]);
    store.set("LINEAR_API_KEY", "lin_api_replaced_0000");
    await tracker.checks();
    expect(seen).toEqual([KEY, KEY, "lin_api_replaced_0000"]);
    // The tracker the daemon makes reads the same store.
    const made = makeTracker("/tmp/widgets", ConfigSchema.parse({ tracker: { kind: "linear", team: "WID" } }), store) as LinearTracker;
    expect(made.kind).toBe("linear");
  });

  it("turns the phone on without a restart", async () => {
    const store = secretStore({}, tmp());
    const posts: string[] = [];
    const send = (async (_url: string | URL | Request, init?: RequestInit) => {
      posts.push(String(init!.body));
      return new Response("");
    }) as typeof fetch;
    const config = ConfigSchema.parse({}).notify.ntfy;
    const phone = new Phone(() => config, store, send);
    await expect(phone.test()).rejects.toThrow("export SHOGUN_NTFY_TOPIC");
    store.set("SHOGUN_NTFY_TOPIC", TOPIC);
    expect(phone.check().detail).toBe("on, through https://ntfy.sh");
    await phone.test();
    expect(JSON.parse(posts[0]!)).toMatchObject({ topic: TOPIC, message: "a test from the board: phone notifications work" });
    config.enabled = false;
    await expect(phone.test()).rejects.toThrow("off: this project's cards are turned off");
  });
});

describe("settings through the API", () => {
  function setup() {
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
    const store = secretStore({}, home);
    const calls: string[] = [];
    const sent: Array<{ url: string; body: { topic: string; message: string } }> = [];
    const ntfyFetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("");
    }) as unknown as typeof fetch;
    const tracker = { kind: "github", setup: async () => void calls.push("tracker.setup") } as unknown as Tracker;
    const codeHost = { setup: async () => void calls.push("codeHost.setup") } as unknown as CodeHost;
    const project: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker,
      codeHost,
      runs: (() => {
        // A stub of the run manager: the owner's notes as a setting, nothing typed anywhere.
        let note = "";
        return { notes: () => note, setNotes: async (text: string, by = "owner") => ((note = text.trim()), db.addEvent("acme/widgets", null, by, note ? "owner.note" : "owner.note.cleared", note ? `note to every agent: ${note}` : "the note to every agent was cleared"), { sent: 0, skipped: 0 }) } as unknown as RunManager;
      })(),
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    db.insertRun({ id: "aaaa0001", project: "acme/widgets", issue: "7", title: "issue 7", url: "", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null, branch: "b", workdir: "/tmp/w", session: "s", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: Date.now(), ended_at: null, last_event_at: Date.now(), cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null });
    db.openCard({ project: "acme/widgets", run_id: "aaaa0001", kind: "ask", question: "which port?" });
    const app = makeApi({
      token: "test-token",
      db,
      sessions: { capture: async () => "", attachCommand: () => "" } as unknown as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => loadHome(home).maxAgents,
      home: () => loadHome(home),
      saveHome: (c) => saveHome(c, home),
      homeDir: home,
      reserve: async (name) => void calls.push(`reserve ${name}`),
      secrets: store,
      run: async () => ({ code: 1, stdout: "", stderr: "not here" }),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
      ntfyFetch,
    });
    const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
    const get = (path: string, headers: Record<string, string> = host) => app.request(path, { headers });
    const post = (path: string, body: unknown = {}, headers: Record<string, string> = host) => app.request(path, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    const del = (path: string, headers: Record<string, string> = host) => app.request(path, { method: "DELETE", headers: { ...headers, "content-type": "application/json" } });
    const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
    return { home, repo, db, store, calls, sent, project, get, post, del, p };
  }

  it("sets, reads and clears the owner's note to every agent, refusing an empty one", async () => {
    const { get, post, p, db } = setup();
    expect(await (await get(`${p}/notes`)).json()).toEqual({ notes: "" });
    const empty = await post(`${p}/notes`, { text: "   " });
    expect(empty.status).toBe(400);
    const set = await post(`${p}/notes`, { text: "do not touch the billing module today" });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ notes: "do not touch the billing module today", sent: 0, skipped: 0 });
    expect(await (await get(`${p}/notes`)).json()).toEqual({ notes: "do not touch the billing module today" });
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("owner.note");
    expect((await post(`${p}/notes`, { clear: true })).status).toBe(200);
    expect(await (await get(`${p}/notes`)).json()).toEqual({ notes: "" });
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("owner.note.cleared");
  });

  it("lets how agents may act change, never be unset", async () => {
    const { post, p, project } = setup();
    const r = await post(`${p}/config`, { patch: { agent: { permissions: null } } });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { fields: Record<string, string> }).fields["agent.permissions"]).toMatch(/cannot be unset/);
    expect(project.config.agent.permissions).toBe("auto");
    expect((await post(`${p}/config`, { patch: { agent: { permissions: "ask" } } })).status).toBe(200);
    expect(project.config.agent.permissions).toBe("ask");
  });

  it("sets and clears a secret without ever answering with its value", async () => {
    const { home, get, post, p, store } = setup();
    const answers: string[] = [];
    const keep = async (r: Response) => {
      const text = await r.text();
      answers.push(text);
      return { status: r.status, body: JSON.parse(text) as Record<string, unknown> };
    };
    const set = await keep(await post("/api/secrets/LINEAR_API_KEY", { value: ` ${KEY} ` }));
    expect(set.status).toBe(200);
    expect(store.get("LINEAR_API_KEY")).toBe(KEY);
    expect((set.body.secrets as Array<{ name: string }>).find((s) => s.name === "LINEAR_API_KEY")).toEqual({ name: "LINEAR_API_KEY", what: expect.any(String), source: "board", last4: "2e71", error: null });
    await keep(await post("/api/secrets/SHOGUN_NTFY_TOPIC", { value: TOPIC }));
    await keep(await get("/api/secrets"));
    await keep(await get(`${p}/state`));
    await keep(await get(`${p}/config`));
    await keep(await get(`${p}/activity`));
    await keep(await get(`${p}/checks`));
    await keep(await get("/api/machine"));
    await keep(await post("/api/machine/phone/test"));
    await keep(await get("/api/inbox"));
    // Errors: a value with a space, an unknown secret, a store others can read.
    expect((await keep(await post("/api/secrets/LINEAR_API_KEY", { value: `${KEY} more` }))).status).toBe(400);
    expect((await keep(await post("/api/secrets/GITHUB_TOKEN", { value: KEY }))).status).toBe(404);
    chmodSync(homePaths(home).secrets, 0o644);
    const refused = await keep(await post("/api/secrets/OPENAI_API_KEY", { value: "sk-sample-abcdef123456" }));
    expect(refused.body.error).toContain("chmod 600");
    await keep(await get("/api/secrets"));
    chmodSync(homePaths(home).secrets, 0o600);

    for (const text of answers) for (const secret of [KEY, TOPIC, "sk-sample-abcdef123456"]) expect(text).not.toContain(secret);
    const events = (JSON.parse(answers[5]!) as { events: Array<{ type: string; summary: string }> }).events.filter((e) => e.type === "secret");
    expect(events.map((e) => e.summary)).toEqual(["SHOGUN_NTFY_TOPIC set on the board", "LINEAR_API_KEY set on the board"]);

    expect((await post("/api/secrets/LINEAR_API_KEY", { value: null })).status).toBe(200);
    expect(store.get("LINEAR_API_KEY")).toBeUndefined();
  });

  it("refuses a secret asked through a Host that is not local", async () => {
    const { get, post } = setup();
    for (const host of ["evil.example.com", "evil.example.com:4700", "127.0.0.1.example.com:4700"]) {
      expect((await get("/api/secrets", { host })).status).toBe(403);
      expect((await post("/api/secrets/LINEAR_API_KEY", { value: KEY }, { host })).status).toBe(403);
    }
  });

  it("shows each role's trigger, refuses one it does not know, and turns a role off for the project", async () => {
    const { repo, get, post, p, project } = setup();
    project.roles = () => [
      parseRole("reviewer.md", "---\nname: reviewer\n---\nReview", "built-in"),
      parseRole("audit.md", "---\nname: audit\non: every 6h\n---\nAudit", "repository"),
      parseRole("lint.md", "---\nname: lint\non: whenever\n---\nLint", "repository"),
    ];
    const roles = async () => ((await (await get(`${p}/roles`)).json()) as { roles: Array<{ name: string; when: string; off: boolean; error: string | null }> }).roles;
    expect((await roles()).map((r) => [r.name, r.when, r.off])).toEqual([["reviewer", "after-build", false], ["audit", "every 6h", false], ["lint", "never on its own", false]]);
    expect((await roles())[2]!.error).toContain('on: "whenever" is not a trigger shogun-flow knows');

    expect((await post(`${p}/config`, { patch: { roles: { off: ["audit"], review: false } } })).status).toBe(200);
    expect((await roles()).map((r) => [r.name, r.off])).toEqual([["reviewer", true], ["audit", true], ["lint", false]]);
    expect(JSON.parse(readFileSync(join(repo, "shogun.config.json"), "utf8")).roles).toMatchObject({ off: ["audit"], review: false });
  });

  it("writes a project's sections to its shogun.config.json, the machine's to the home", async () => {
    const { home, repo, calls, get, post, p, project, db } = setup();
    const file = join(repo, "shogun.config.json");
    const r = await post(`${p}/config`, { patch: { tracker: { readyLabel: "go", holdLabel: "keep" }, roles: { review: false }, review: { rounds: 3 }, merge: { auto: true, method: "rebase" }, dispatch: { maxAgents: 5, minFreeMemory: 0.2 }, notify: { ntfy: { enabled: false } } } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { reserved: boolean }).reserved).toBe(false);
    const written = JSON.parse(readFileSync(file, "utf8")) as ReturnType<typeof ConfigSchema.parse>;
    expect(written).toMatchObject({ tracker: { readyLabel: "go", holdLabel: "keep" }, roles: { review: false }, review: { rounds: 3 }, merge: { auto: true, method: "rebase" }, dispatch: { maxAgents: 5, minFreeMemory: 0.2 }, notify: { ntfy: { enabled: false } } });
    // The live config is the same object: the tracker and the runs see the change at once.
    expect(project.config.tracker.readyLabel).toBe("go");
    expect(calls).toEqual(["tracker.setup", "codeHost.setup"]);
    expect(existsSync(join(home, "shogun.config.json"))).toBe(false);

    const m = await post("/api/machine", { maxAgents: 8 });
    expect(m.status).toBe(200);
    expect(loadHome(home)).toMatchObject({ maxAgents: 8, projects: [repo] });
    expect((JSON.parse(readFileSync(file, "utf8")) as { dispatch: { maxAgents: number } }).dispatch.maxAgents).toBe(5);
    const view = (await (await get(`${p}/config`)).json()) as { home: { maxAgents: number }; defaults: { tracker: { readyLabel: string } } };
    expect(view.home.maxAgents).toBe(8);
    expect(view.defaults.tracker.readyLabel).toBe("ready");

    // The digest: off by default with the default times; turned on and given times from the Machine page, written as an event; a wrong time is refused.
    type MachineView = { digest: { on: boolean; at: string }; defaults: { digestAt: string } };
    const before = (await (await get("/api/machine")).json()) as MachineView;
    expect(before.digest).toEqual({ on: false, at: "08:30, 18:30" });
    expect(before.defaults.digestAt).toBe("08:30, 18:30");
    const on = (await (await post("/api/machine", { digest: { on: true, at: "07:00, 19:00" } })).json()) as MachineView;
    expect(on.digest).toEqual({ on: true, at: "07:00, 19:00" });
    expect(loadHome(home).digest).toEqual({ on: true, at: "07:00, 19:00" });
    expect(db.events(5).map((e) => e.summary)).toContain("the digest on, the digest at 07:00, 19:00 for every project");
    const bad = await post("/api/machine", { digest: { at: "noon" } });
    expect(bad.status).toBe(400);
    expect((await bad.json()) as { fields: Record<string, string> }).toMatchObject({ fields: { "digest.at": "times of day, as 08:30, 18:30" } });
    const reset = (await (await post("/api/machine", { digest: { at: "" } })).json()) as MachineView;
    expect(reset.digest.at).toBe("08:30, 18:30");
  });

  it("keeps the agents' accounts on the machine: add one with a folder of its own, pin it, remove it, and never a token in the view", async () => {
    const { home, db, get, post, del } = setup();
    type View = { accounts: Array<{ name: string; agent: string; headroom: number; exhausted: boolean; pinned?: boolean; configDir?: string; runs: number }>; accountsDir: string; login?: string };
    const empty = (await (await get("/api/machine")).json()) as View;
    expect(empty.accounts).toEqual([]);
    expect(empty.accountsDir).toBe(join(home, "accounts"));
    const bad = await post("/api/machine/accounts", { name: "Main Account", agent: "claude" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { fields: Record<string, string> }).fields.name).toContain("letters, digits and dashes");
    const addedRes = await post("/api/machine/accounts", { name: "spare", agent: "claude" });
    expect(addedRes.status).toBe(200);
    const added = (await addedRes.json()) as View;
    // Nobody measured the new account yet: half used, neither first nor last in line.
    expect(added.accounts).toMatchObject([{ name: "spare", agent: "claude", configDir: join(home, "accounts", "spare"), headroom: 0.5, exhausted: false, heardAt: null, runs: 0 }]);
    expect(added.login).toBe(`CLAUDE_CONFIG_DIR=${JSON.stringify(join(home, "accounts", "spare"))} claude /login`);
    expect(existsSync(join(home, "accounts", "spare"))).toBe(true);
    expect((await post("/api/machine/accounts", { name: "spare", agent: "codex" })).status).toBe(400);
    const own = (await (await post("/api/machine/accounts", { name: "main", agent: "claude", dir: "~/.claude" })).json()) as View;
    expect(own.accounts.map((a) => a.name)).toEqual(["spare", "main"]);
    expect(loadHome(home).accounts).toEqual([{ name: "spare", agent: "claude", configDir: join(home, "accounts", "spare") }, { name: "main", agent: "claude", configDir: join(homedir(), ".claude") }]);
    const pinned = (await (await post("/api/machine/accounts/main", { pinned: true })).json()) as View;
    expect(pinned.accounts.map((a) => [a.name, a.pinned ?? false])).toEqual([["spare", false], ["main", true]]);
    expect(JSON.stringify(await (await get("/api/accounts")).json())).not.toMatch(/token|secret/i);
    // Each account carries what the Machine page draws: the windows' %, the pace, the verdict in words; the table the terminal prints reads the same.
    const views = ((await (await get("/api/accounts")).json()) as { accounts: Array<Record<string, unknown>> }).accounts;
    expect(views[0]).toMatchObject({ name: "spare", used5: null, used7: null, pace7: null, words: "ok", pace: null });
    expect(accountRow(views[0] as never, Date.now())).toMatchObject({ kind: "claude", weight: "×1", fiveHour: "no reading", sevenDay: "no reading", pace: "week unknown", live: "none live", verdict: "ok" });
    // The add form's suggestions: the folders found on the machine (the accounts dir's, here), with the account using each one.
    const machine = (await (await get("/api/machine")).json()) as { folders: Array<{ dir: string; path: string; agent: string; login: boolean; inUse: string | null }> };
    expect(machine.folders.find((f) => f.path === join(home, "accounts", "spare"))).toMatchObject({ agent: "claude", login: false, inUse: "spare" });
    expect(JSON.stringify(machine.folders)).not.toMatch(/token|secret/i);
    // Status's graphs: each account's five-hour usage over the day, from its readings.
    db.usageSample("spare", Date.now() - 60_000, 0.42, 0.1);
    const metrics = (await (await get("/api/metrics?hours=24")).json()) as { accounts: Array<{ name: string; agent: string; now: number | null; points: Array<{ used5: number | null }> }> };
    expect(metrics.accounts.map((a) => [a.name, a.agent, a.now])).toEqual([["spare", "claude", 42], ["main", "claude", null]]);
    expect(metrics.accounts[0]!.points.some((p) => p.used5 === 42)).toBe(true);
    expect((await del("/api/machine/accounts/nope")).status).toBe(404);
    const gone = (await (await del("/api/machine/accounts/spare")).json()) as View;
    expect(gone.accounts.map((a) => a.name)).toEqual(["main"]);
    expect(db.activity(["acme/widgets"], { kind: "settings" }).events.map((e) => e.type)).toEqual(expect.arrayContaining(["account.add", "account.pin", "account.remove"]));
    expect(db.activity(["acme/widgets"], { kind: "settings" }).events.map((e) => e.summary).join("\n")).not.toMatch(/token/i);
  });

  it("says the daemon's loops and the worktrees left behind, and removes one that no live run uses", async () => {
    const { get, del, p, project } = setup();
    const removed: string[] = [];
    Object.assign(project.runs, {
      worktreesLeft: async () => [{ name: "issue-8", dir: "/tmp/w8", run: { id: "r8", issue: "8", status: "done", ended_at: 5 }, live: false }].filter((w) => !removed.includes(w.name)),
      removeWorktree: async (name: string) => {
        if (name === "issue-7") throw new Error("issue-7 is in use by a live run (aaaa0001)");
        if (name !== "issue-8") throw new Error(`no worktree ${name}`);
        removed.push(name);
        return "removed .shogun/worktrees/issue-8";
      },
    });
    type View = { loops: Array<{ name: string }>; worktrees: Array<{ project: string; name: string; run: string | null; issue: string | null }> };
    const view = (await (await get("/api/machine")).json()) as View;
    expect(view.loops).toEqual([]);
    expect(view.worktrees).toEqual([{ project: "acme/widgets", name: "issue-8", run: "r8", issue: "8", endedAt: 5 }]);
    const inUse = await del(`${p}/worktrees/issue-7`);
    expect(inUse.status).toBe(400);
    expect(((await inUse.json()) as { error: string }).error).toMatch(/in use by a live run/);
    const gone = await del(`${p}/worktrees/issue-8`);
    expect(gone.status).toBe(200);
    expect(await gone.json()).toEqual({ removed: "issue-8", note: "removed .shogun/worktrees/issue-8", worktrees: [] });
    expect((await del(`${p}/worktrees/issue-9`)).status).toBe(400);
  });

  it("sets the phone up once for the machine: on or off for every project, its server, and a test", async () => {
    const { home, store, sent, db, get, post } = setup();
    type MachineView = { home: { maxAgents: number; port: number }; phone: { set: boolean; on: boolean; server: string; check: { detail: string } } };
    const view = async () => (await (await get("/api/machine")).json()) as MachineView;
    expect(await view()).toMatchObject({ home: { maxAgents: 3, port: 4700 }, phone: { set: false, on: true, server: "https://ntfy.sh" } });
    const unset = await post("/api/machine/phone/test");
    expect(unset.status).toBe(400);
    expect(sent).toEqual([]);

    store.set("SHOGUN_NTFY_TOPIC", TOPIC);
    expect((await view()).phone).toMatchObject({ set: true, on: true, check: { detail: "on, through https://ntfy.sh" } });
    expect((await post("/api/machine", { phone: { server: "https://ntfy.example.com" } })).status).toBe(200);
    expect((await post("/api/machine/phone/test")).status).toBe(200);
    expect(sent).toMatchObject([{ url: "https://ntfy.example.com", body: { topic: TOPIC } }]);
    expect(JSON.stringify(await view())).not.toContain(TOPIC);

    const off = (await (await post("/api/machine", { phone: { on: false } })).json()) as MachineView;
    expect(off.phone).toMatchObject({ set: true, on: false, check: { detail: "off: the phone is turned off for every project, on the machine's settings" } });
    expect(loadHome(home).phone).toEqual({ on: false, server: "https://ntfy.example.com" });
    expect((await post("/api/machine/phone/test")).status).toBe(400);
    expect(sent).toHaveLength(1);
    expect(db.activity(["acme/widgets"], { kind: "settings" }).events.map((e) => e.summary)).toEqual(expect.arrayContaining(["the phone off for every project", "the phone's server https://ntfy.example.com for every project"]));

    const bad = await post("/api/machine", { phone: { server: "not a url" } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { fields: Record<string, string> }).fields["phone.server"]).toBe("a url, http or https");
    expect((await post("/api/machine", { phone: { server: "", on: true } })).status).toBe(200);
    expect(loadHome(home).phone).toEqual({ on: true, server: "https://ntfy.sh" });
  });

  it("puts a field back to its default with null, and answers a schema error by field", async () => {
    const { repo, post, p } = setup();
    const file = join(repo, "shogun.config.json");
    await post(`${p}/config`, { patch: { tracker: { kind: "github", workingState: "Doing" } } });
    expect(JSON.parse(readFileSync(file, "utf8")).tracker.workingState).toBe("Doing");
    await post(`${p}/config`, { patch: { tracker: { workingState: null } } });
    expect(JSON.parse(readFileSync(file, "utf8")).tracker).not.toHaveProperty("workingState");

    const before = readFileSync(file, "utf8");
    const bad = await post(`${p}/config`, { patch: { tracker: { kind: "linear" }, dispatch: { maxAgents: 0 }, review: { rounds: -1 }, notify: { ntfy: { enabled: "yes" } } } });
    expect(bad.status).toBe(400);
    const { fields } = (await bad.json()) as { fields: Record<string, string> };
    expect(Object.keys(fields).sort()).toEqual(["dispatch.maxAgents", "notify.ntfy.enabled", "review.rounds", "tracker.team"]);
    expect(fields["tracker.team"]).toBe("a Linear tracker needs tracker.team, the team's key");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("serves the project again when the tracker or the agent changes, and says so", async () => {
    const { calls, db, post, p } = setup();
    const r = (await (await post(`${p}/config`, { patch: { tracker: { kind: "linear", team: "WID" } } })).json()) as { reserved: boolean; changed: string[] };
    expect(r.reserved).toBe(true);
    expect(r.changed).toEqual(["tracker.kind", "tracker.team"]);
    expect(calls[0]).toBe("reserve acme/widgets");
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("project.reserve");
    const model = (await (await post(`${p}/config`, { patch: { agent: { model: "a-model" } } })).json()) as { reserved: boolean };
    expect(model.reserved).toBe(false);
    const agent = (await (await post(`${p}/config`, { patch: { agent: { kind: "codex" } } })).json()) as { reserved: boolean };
    expect(agent.reserved).toBe(true);
  });

  it("saves skip labels, the interval and the base branch through the same checks, and says what isn't committed", async () => {
    const { repo, calls, get, post, p, project } = setup();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();
    git("init", "-q", "-b", "main");
    git("-c", "user.name=Alex Rivera", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
    git("branch", "release");
    git("add", "shogun.config.json");
    git("-c", "user.name=Alex Rivera", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "config");
    const drift = async () => ((await (await get(`${p}/uncommitted`)).json()) as { uncommitted: { keys: string[]; roles: string[] } }).uncommitted;
    expect(await drift()).toEqual({ keys: [], roles: [] });

    expect((await post(`${p}/config`, { patch: { tracker: { skipLabels: ["blocked", "on hold"] }, dispatch: { intervalSec: 120 } } })).status).toBe(200);
    const bad = await post(`${p}/config`, { patch: { dispatch: { intervalSec: 900 } } });
    expect(bad.status).toBe(400);
    expect(Object.keys(((await bad.json()) as { fields: Record<string, string> }).fields)).toEqual(["dispatch.intervalSec"]);
    const missing = await post(`${p}/config`, { patch: { workspace: { baseBranch: "nope" } } });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { fields: Record<string, string> }).fields["workspace.baseBranch"]).toBe("there is no branch nope in this repository or on origin");
    const base = (await (await post(`${p}/config`, { patch: { workspace: { baseBranch: "release" } } })).json()) as { reserved: boolean };
    expect(base.reserved).toBe(true);
    expect(calls).toContain("reserve acme/widgets");
    expect(JSON.parse(readFileSync(join(repo, "shogun.config.json"), "utf8"))).toMatchObject({ tracker: { skipLabels: ["blocked", "on hold"] }, dispatch: { intervalSec: 120 }, workspace: { baseBranch: "release" } });
    expect(project.config.dispatch.intervalSec).toBe(120);

    mkdirSync(join(repo, ".shogun", "roles"), { recursive: true });
    writeFileSync(join(repo, ".shogun", "roles", "audit.md"), "---\nname: audit\non: every 6h\n---\nAudit");
    expect(await drift()).toEqual({ keys: ["dispatch.intervalSec", "tracker.skipLabels", "workspace.baseBranch"], roles: ["audit.md"] });
    git("add", "shogun.config.json", ".shogun/roles/audit.md");
    git("-c", "user.name=Alex Rivera", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "share");
    expect(await drift()).toEqual({ keys: [], roles: [] });
  });

  it("says nothing about commits outside a git repository", async () => {
    const { get, p } = setup();
    expect(((await (await get(`${p}/uncommitted`)).json()) as { uncommitted: unknown }).uncommitted).toBeNull();
  });
});

describe("a Codex session", () => {
  it("exports a key set on the board at launch, never writing it into the script", async () => {
    const { CodexAgent } = await import("../src/adapters/codex.ts");
    const launch = new CodexAgent().launch({ runId: "r1", name: "#7", runDir: "/tmp/r", workdir: "/tmp/w", promptFile: "/tmp/p", permissions: "auto", model: null, env: { SHOGUN_RUN_ID: "r1" }, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", secretCommand: (n) => `secret ${n}` });
    expect(launch.script).toContain(`[ -n "\${OPENAI_API_KEY:-}" ] || { k="$(secret OPENAI_API_KEY)"`);
  });

  it("reads only the secrets meant for sessions, from a store only its owner reads", async () => {
    const { execFileSync } = await import("node:child_process");
    const home = tmp();
    const store = secretStore({}, home);
    store.set("OPENAI_API_KEY", "sk-sample-abcdef123456");
    store.set("LINEAR_API_KEY", KEY);
    const bin = join(import.meta.dirname, "..", "bin", "shogun-secret.mjs");
    const read = (name: string) => execFileSync(process.execPath, [bin, store.file, name], { encoding: "utf8" });
    expect(read("OPENAI_API_KEY")).toBe("sk-sample-abcdef123456");
    expect(read("LINEAR_API_KEY")).toBe("");
    chmodSync(store.file, 0o644);
    expect(read("OPENAI_API_KEY")).toBe("");
  });
});

// Keep the fixture helpers honest: a store file is JSON with mode 600.
it("writes the store as JSON", () => {
  const store = new SecretStore(join(tmp(), "nested", "secrets.json"), {});
  store.set("OPENAI_API_KEY", "sk-sample-abcdef123456");
  expect(JSON.parse(readFileSync(store.file, "utf8"))).toEqual({ OPENAI_API_KEY: "sk-sample-abcdef123456" });
  writeFileSync(store.file, "not json", { mode: 0o600 });
  expect(() => store.get("LINEAR_API_KEY")).toThrow("is not valid JSON");
});
