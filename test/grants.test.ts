import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { grantLines as readStoreFor } from "../bin/shogun-grant.mjs";
import { ClaudeAgent, ownerScript } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { eventKind } from "../src/activity.ts";
import { Db } from "../src/core/db.ts";
import { BY_HAND, byHandChoices, byHandPrompt, DONE_BY_HAND, doneText, GRANT, grantChoices, grantedNote, namesText, SCRUB_MIN, scrub, secretsAsked, SKIP_SECRET, skipText } from "../src/core/grants.ts";
import { OWNER_MARKER } from "../src/core/orphans.ts";
import { parseRole } from "../src/core/roles.ts";
import { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, LaunchRequest, PrState, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { projectGrants } from "../src/grants.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { inboxItem } from "../src/inbox.ts";
import { eventLine } from "../src/log.ts";
import { GRANT_BIN } from "../src/paths.ts";
import { SECRET_NAMES, secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const P = "acme/widgets";
/** A sample value: fictional, long enough to be scrubbed. */
const VALUE = "sk_test_sample_4f9a2c71e";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-grants-"));
const ISSUE: Issue = { id: "7", title: "Take payments at checkout", body: "Charge the card with Stripe's test mode.", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };
const BLOCKED = "The checkout flow is built; its payment test talks to Stripe's test mode.\n\nNEEDS SECRET: STRIPE_API_KEY\nBLOCKED: the payment test needs Stripe's test key, which only the owner has";

describe("what the agent asks for", () => {
  it("reads the names on NEEDS SECRET lines, each once, never shogun-flow's own", () => {
    expect(secretsAsked(BLOCKED)).toEqual(["STRIPE_API_KEY"]);
    expect(secretsAsked("NEEDS SECRET: STRIPE_API_KEY, SENTRY_TOKEN\n- NEEDS SECRET: `MAPS_KEY` SENTRY_TOKEN.\nBLOCKED: keys")).toEqual(["STRIPE_API_KEY", "SENTRY_TOKEN", "MAPS_KEY"]);
    expect(secretsAsked("**NEEDS SECRET:** STRIPE_API_KEY")).toEqual(["STRIPE_API_KEY"]);
    // Not a variable name, shogun-flow's own, or not a line of its own: nothing.
    expect(secretsAsked("NEEDS SECRET: stripe key, SHOGUN_RUN_ID, 9LIVES")).toEqual([]);
    expect(secretsAsked("It NEEDS SECRET: STRIPE_API_KEY")).toEqual([]);
    expect(secretsAsked("BLOCKED: needs a key")).toEqual([]);
  });

  it("offers do it for me, I'll do it and skip, naming the secrets", () => {
    expect(grantChoices(["STRIPE_API_KEY"])).toEqual([
      { label: GRANT, description: "grants STRIPE_API_KEY to this run only; its value is never shown", secretNames: ["STRIPE_API_KEY"] },
      { label: BY_HAND, description: "opens a Claude Code session of your own in the run's worktree, with this card's context; the agent waits until you say you are done" },
      { label: SKIP_SECRET, description: "the agent goes on without it, or ends blocked" },
    ]);
    expect(grantChoices(["STRIPE_API_KEY", "SENTRY_TOKEN"]).map((c) => c.description)).toEqual(["grants STRIPE_API_KEY and SENTRY_TOKEN to this run only; their values are never shown", expect.any(String), "the agent goes on without them, or ends blocked"]);
    // Once the owner's session is open: done first, with how to reach it, the two others as they were.
    expect(byHandChoices(["STRIPE_API_KEY"], "attach owner-r1").map((c) => [c.label, c.attach ?? null])).toEqual([[DONE_BY_HAND, "attach owner-r1"], [GRANT, null], [SKIP_SECRET, null]]);
    expect(namesText(["A", "B", "C"])).toBe("A, B and C");
  });

  it("tells the session the names it has now, or to go on without them", () => {
    expect(grantedNote(["STRIPE_API_KEY"])).toBe("The owner granted STRIPE_API_KEY to this run: it is in your environment under that name now. Use it by name; never print its value or write it into a file, a commit, the pull request or a message. Go on from where you stopped.");
    expect(grantedNote(["A_KEY", "B_KEY"])).toMatch(/^The owner granted A_KEY and B_KEY to this run: they are in your environment under those names now\. Use them by name; never print their values/);
    expect(skipText(["STRIPE_API_KEY"])).toBe("The owner will not give STRIPE_API_KEY. Go on without it where the issue allows; if it cannot be done without it, end with BLOCKED: and say what is left.");
    expect(doneText(["STRIPE_API_KEY"])).toBe("The owner did the step by hand. Try again from where you stopped; if STRIPE_API_KEY is still missing, end with NEEDS SECRET and BLOCKED again.");
    expect(doneText(["A_KEY", "B_KEY"])).toContain("if A_KEY and B_KEY are still missing");
  });

  it("scrubs each value of eight characters or more, the longest first", () => {
    expect(scrub(`curl -u ${VALUE}: and again ${VALUE}`, [{ name: "STRIPE_API_KEY", value: VALUE }])).toBe("curl -u [STRIPE_API_KEY]: and again [STRIPE_API_KEY]");
    expect(scrub("the word secret stays", [{ name: "SHORT", value: "secret" }])).toBe("the word secret stays");
    expect("x".repeat(SCRUB_MIN)).toHaveLength(8);
    expect(scrub(`${VALUE}_extra`, [{ name: "A", value: VALUE }, { name: "B", value: `${VALUE}_extra` }])).toBe("[B]");
  });
});

describe("the store", () => {
  it("keeps a project's own secrets apart, and leaves shogun-flow's own as they were", () => {
    const home = tmp();
    const store = secretStore({ STRIPE_API_KEY: "from-the-shell-env" }, home);
    store.set("LINEAR_API_KEY", "lin_api_sample_9f3c2e71");
    store.setFor(P, "STRIPE_API_KEY", VALUE);
    store.setFor("acme/gadgets", "SENTRY_TOKEN", "sentry_sample_5d1e9b03");
    expect(store.getFor(P, "STRIPE_API_KEY")).toBe(VALUE);
    // Never another project's entry, a machine-wide one or the environment.
    expect(store.getFor(P, "SENTRY_TOKEN")).toBeUndefined();
    expect(store.getFor(P, "LINEAR_API_KEY")).toBeUndefined();
    expect(secretStore({ MAPS_KEY: "from-the-shell-env" }, home).getFor(P, "MAPS_KEY")).toBeUndefined();
    expect(store.keptFor(P)).toEqual(["STRIPE_API_KEY"]);
    expect(store.keptFor("acme/gadgets")).toEqual(["SENTRY_TOKEN"]);
    // `get`, `set` and `view` are shogun-flow's own, as before: the project's entries are not listed.
    expect(store.get("LINEAR_API_KEY")).toBe("lin_api_sample_9f3c2e71");
    expect(store.view().map((v) => [v.name, v.source])).toEqual(SECRET_NAMES.map((name) => [name, name === "LINEAR_API_KEY" ? "board" : null]));
    store.set("LINEAR_API_KEY", null);
    expect(store.getFor(P, "STRIPE_API_KEY")).toBe(VALUE);
    store.setFor(P, "STRIPE_API_KEY", null);
    expect(store.keptFor(P)).toEqual([]);
    expect(statSync(store.file).mode & 0o777).toBe(0o600);
  });

  it("is what a project's grants read: never a GitHub login, never a session marker", () => {
    const home = tmp();
    const store = secretStore({}, home);
    store.setFor(P, "STRIPE_API_KEY", VALUE);
    const envFile = join(tmp(), "widgets.env");
    writeFileSync(envFile, "MAPS_KEY=maps_sample_77c1a0e2\n", { mode: 0o600 });
    const grants = projectGrants(store, P, () => envFile, "node");
    expect(grants.refusal("STRIPE_API_KEY")).toBeNull();
    expect(grants.refusal("GH_TOKEN")).toMatch(/GitHub login/);
    expect(grants.refusal("SHOGUN_RUN_ID")).toMatch(/shogun-flow's own/);
    expect(grants.refusal("CLAUDECODE")).toMatch(/marks a session/);
    expect(grants.kept("STRIPE_API_KEY")).toBe(true);
    expect(grants.kept("MAPS_KEY")).toBe(true);
    expect(grants.kept("SENTRY_TOKEN")).toBe(false);
    expect(grants.kept("constructor")).toBe(false);
    expect(grants.command([])).toBeNull();
    expect(grants.command(["STRIPE_API_KEY"])).toBe(`node '${GRANT_BIN}' '${store.file}' '${P}' 'STRIPE_API_KEY'`);
    expect(grants.command(["MAPS_KEY"])).toBeNull();
    expect(grants.values(["STRIPE_API_KEY", "MAPS_KEY", "SENTRY_TOKEN"])).toEqual([{ name: "STRIPE_API_KEY", value: VALUE }, { name: "MAPS_KEY", value: "maps_sample_77c1a0e2" }]);
  });
});

describe("the reader", () => {
  const storeFile = (entries: Record<string, string>, mode = 0o600) => {
    const file = join(tmp(), "secrets.json");
    writeFileSync(file, JSON.stringify(entries), { mode });
    chmodSync(file, mode);
    return file;
  };
  const read = (file: string, ...names: string[]) => spawnSync(process.execPath, [GRANT_BIN, file, P, ...names], { encoding: "utf8" });

  it("exports only the names this project keeps, and says which it could not give", () => {
    const file = storeFile({ [`${P}:STRIPE_API_KEY`]: VALUE, "acme/gadgets:SENTRY_TOKEN": "sentry_sample_5d1e9b03", OPENAI_API_KEY: "sk-machine-sample-0a1b2c3d", [`${P}:GH_TOKEN`]: "ghp_sample_1234abcd" });
    const r = read(file, "STRIPE_API_KEY", "SENTRY_TOKEN", "OPENAI_API_KEY", "GH_TOKEN");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`export STRIPE_API_KEY='${VALUE}'\n`);
    expect(r.stderr).toMatch(/not kept for acme\/widgets.*: SENTRY_TOKEN, OPENAI_API_KEY, GH_TOKEN/);
    expect(r.stderr).not.toContain("sentry_sample");
    expect(readStoreFor(file, P, ["STRIPE_API_KEY", "STRIPE_API_KEY"]).lines).toBe(`export STRIPE_API_KEY='${VALUE}'\n`);
  });

  it("gives a launch script the value as it was typed, quotes and all", () => {
    const file = storeFile({ [`${P}:STRIPE_API_KEY`]: `it's $HOME "quoted"` });
    const r = spawnSync("bash", ["-c", `eval "$("${process.execPath}" '${GRANT_BIN}' '${file}' '${P}' STRIPE_API_KEY)"; printf %s "$STRIPE_API_KEY"`], { encoding: "utf8" });
    expect(r.stdout).toBe(`it's $HOME "quoted"`);
  });

  it("refuses a store others can read, and a store that is not there keeps nothing", () => {
    const r = read(storeFile({ [`${P}:STRIPE_API_KEY`]: VALUE }, 0o644), "STRIPE_API_KEY");
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/can be read by others \(mode 644\)/);
    const none = read(join(tmp(), "secrets.json"), "STRIPE_API_KEY");
    expect(none.status).toBe(0);
    expect(none.stdout).toBe("");
  });
});

describe("the launch scripts", () => {
  const req = (workdir: string): LaunchRequest => ({ runId: "r1", name: "#7 x", runDir: join(tmp(), "r1"), workdir, promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: { SHOGUN_RUN_ID: "r1" }, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", envFile: { path: "/home/sample/widgets.env", command: "node shogun-env.mjs /home/sample/widgets.env" }, grants: { command: "node shogun-grant.mjs /home/sample/secrets.json acme/widgets STRIPE_API_KEY" } });

  it("read the granted secrets after the environment file, by a command and never a value", () => {
    for (const { script } of [new ClaudeAgent().launch(req("/tmp/w")), new CodexAgent().launch(req(tmp()))]) {
      const lines = script.split("\n");
      const env = lines.indexOf('eval "$__shogun_env"');
      const grant = lines.indexOf('__shogun_grant="$(node shogun-grant.mjs /home/sample/secrets.json acme/widgets STRIPE_API_KEY)" || exit 1');
      expect(env).toBeGreaterThan(0);
      expect(grant).toBe(env + 2);
      expect(lines.slice(grant + 1, grant + 3)).toEqual(['eval "$__shogun_grant"', "unset __shogun_grant"]);
      expect(lines.findIndex((l) => l.startsWith("export "))).toBeGreaterThan(grant);
    }
    const { grants: _, ...plain } = req("/tmp/w");
    expect(new ClaudeAgent().launch(plain).script).not.toContain("__shogun_grant");
  });
});

// ---- the run manager, the API and the inbox, together ----

class FakeTracker implements Tracker, CodeHost {
  kind = "fake";
  repoInfo = async () => ({ slug: P, baseBranch: "main" });
  setup = async () => [];
  ready = async () => [ISSUE];
  issue = async (id: string) => (id === ISSUE.id ? ISSUE : null);
  claim = async () => {};
  handOver = async () => {};
  release = async () => {};
  toPlan = async () => [];
  next = async () => [];
  markReady = async () => {};
  open = async () => [ISSUE];
  mark = async () => {};
  prForBranch = async () => null;
  pr = async (): Promise<PrState | null> => null;
  merge = async () => {};
  updateBranch = async () => {};
  behind = async () => false;
  touched = async () => [];
  revert = async () => ({ number: 43, url: "https://github.com/acme/widgets/pull/43", branch: "revert" });
  merged = async () => {};
  reopen = async () => {};
}

class FakeWorkspace implements Workspace {
  kind = "fake";
  root = tmp();
  prepare = async (n: string) => {
    mkdirSync(join(this.root, `issue-${n}`), { recursive: true });
    return join(this.root, `issue-${n}`);
  };
  head = async () => "1f3a9c0";
  release = async () => "removed";
}

class FakeSessions implements Sessions {
  alive = new Map<string, { dead: boolean; exitStatus: number | null }>();
  sent: string[] = [];
  started: string[] = [];
  start = async (name: string, _cwd: string, script: string) => {
    this.started.push(script);
    this.alive.set(name, { dead: false, exitStatus: null });
  };
  list = async () => this.alive;
  capture = async () => "";
  sendText = async (_: string, text: string) => void this.sent.push(`text:${text}`);
  sendKeys = async (_: string, keys: string[]) => void this.sent.push(`keys:${keys.join(",")}`);
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

const BUILDER = parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in");
const REMOTE = "box.example.ts.net";

/** `claude`: whether Claude Code is on PATH for the owner's own session. */
function setup(o: { claude?: boolean } = {}) {
  const home = tmp();
  const repo = tmp();
  const db = new Db(":memory:");
  // What the daemon's log would say, line by line, as the daemon hangs it on the events.
  const log: string[] = [];
  db.onEvent = (project, runId, actor, type, summary) => {
    const line = eventLine(project, runId, actor, type, summary);
    if (line) log.push(line);
  };
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  saveConfig(repo, config);
  saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: true, hosts: [REMOTE], header: "x-forwarded-user", allow: ["owner@example.com"] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: false, server: "https://ntfy.sh" } }, home);
  const store = secretStore({}, home);
  const sessions = new FakeSessions();
  const tracker = new FakeTracker();
  const dataDir = join(repo, ".shogun");
  const runs = new RunManager({
    db,
    project: P,
    baseBranch: "main",
    dataDir,
    tmpRoot: tmp(),
    tracker,
    codeHost: tracker,
    workspace: new FakeWorkspace(),
    agent: new ClaudeAgent(),
    sessions,
    notifiers: [],
    roles: () => [BUILDER],
    settings: () => ({ permissions: "auto", model: null, off: [], merge: { auto: false, method: "squash" } }),
    mayStart: () => true,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    env: (id) => ({ SHOGUN_RUN_ID: id }),
    changed: () => {},
    cleanupDelayMs: 0,
    followEveryMs: 0,
    grants: projectGrants(store, P, () => null, "node"),
    ownerSession: { installed: () => o.claude ?? true, script: ownerScript },
  });
  const project: Served = { project: P, repo, baseBranch: "main", config, tracker, codeHost: tracker, runs, roles: () => [BUILDER], rolesDir: join(dataDir, "roles"), phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch), plan: null };
  const app = makeApi({
    token: "test-token",
    db,
    sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => loadHome(home),
    saveHome: (c) => saveHome(c, home),
    reserve: async () => {},
    secrets: store,
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
  const send = (host: Record<string, string>) => (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers: { ...host, "x-shogun-token": "test-token", "content-type": "application/json" }, body: JSON.stringify(body) });
  const post = send({ host: "127.0.0.1:4700" });
  const remote = send({ host: REMOTE, "x-forwarded-user": "owner@example.com" });
  const get = (path: string) => app.request(path, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
  const p = `/api/p/${encodeURIComponent(P)}`;
  /** A builder that ends blocked on Stripe's key: its run and its card. */
  const blocked = async (message = BLOCKED) => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "started", sessionId: "session-1" });
    await runs.onHook(run.id, "Stop", { last_assistant_message: message });
    return { run, card: db.openCards(run.id)[0]! };
  };
  return { db, log, store, sessions, runs, get, post, remote, p, dataDir, blocked };
}

/** Every file under a folder, as text. */
function filesUnder(dir: string): Array<{ file: string; text: string }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [{ file: join(dir, e.name), text: readFileSync(join(dir, e.name), "utf8") }]));
}

describe("granting a secret from the card", () => {
  it("keeps a secret card's names after an unrelated answer, so skip cannot stop the run", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    await s.runs.reply(run.id, "carry on with the rest meanwhile");
    await s.runs.onSignal(run, { kind: "ask", questions: [{ question: "Which part first?", options: [{ label: "Tests" }, { label: "Docs" }] }] });
    const ask = s.db.openCards(run.id).find((item) => item.kind === "ask")!;
    expect((await s.post(`${s.p}/cards/${ask.id}/answer`, { option: 0 })).status).toBe(200);
    expect(s.runs.askedOn(card)).toEqual(["STRIPE_API_KEY"]);
    expect(await (await s.post(`${s.p}/cards/${card.id}/grant`)).json()).toEqual({ ok: false, missing: ["STRIPE_API_KEY"] });
    expect((await s.post(`${s.p}/cards/${card.id}/answer`, { option: 2 })).status).toBe(200);
    expect(s.db.getCard(card.id)?.answer).toBe("(skipped STRIPE_API_KEY)");
    expect(s.db.getRun(run.id)?.status).toBe("working");
    expect(s.sessions.sent.at(-1)).toBe(`text:${skipText(["STRIPE_API_KEY"])}`);
  });

  it("grants from a secret card after another card on the run was answered", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    await s.runs.onSignal(run, { kind: "ask", questions: [{ question: "Which part first?", options: [{ label: "Tests" }] }] });
    const ask = s.db.openCards(run.id).find((item) => item.kind === "ask")!;
    await s.post(`${s.p}/cards/${ask.id}/answer`, { option: 0 });
    s.store.setFor(P, "STRIPE_API_KEY", VALUE);
    expect((await s.post(`${s.p}/cards/${card.id}/answer`, { option: 0 })).status).toBe(200);
    expect(s.db.getCard(card.id)?.answer).toBe("(granted STRIPE_API_KEY)");
    expect(s.sessions.started).toHaveLength(2);
    expect(s.db.getRun(run.id)?.resumes).toBe(0);
  });

  it("asks for the value while the project keeps none, and takes it only from this machine", async () => {
    const { post, remote, p, card, store, db, sessions, run } = await (async () => {
      const s = setup();
      return { ...s, ...(await s.blocked()) };
    })();
    // The inbox's line: no reply field to paste a value into.
    expect(inboxItem({ ...card, run: db.getRun(run.id) })).toMatchObject({ needs: "The builder needs a secret only you have: do it for me, I'll do it, or skip.", takesText: false, group: "waiting" });
    expect(await (await post(`${p}/cards/${card.id}/grant`)).json()).toEqual({ ok: false, missing: ["STRIPE_API_KEY"] });
    // The keyboard and Jarvis answer by index: a value is typed on the card, in the inbox.
    const byIndex = await post(`${p}/cards/${card.id}/answer`, { option: 0 });
    expect(byIndex.status).toBe(400);
    expect(((await byIndex.json()) as { error: string }).error).toMatch(/^type STRIPE_API_KEY's value on the card in the inbox, on this machine/);
    // A value from another machine is refused; only the names the card asks for are taken.
    const denied = await remote(`${p}/cards/${card.id}/grant`, { values: { STRIPE_API_KEY: VALUE } });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: string }).error).toMatch(/on this machine/);
    expect(await (await remote(`${p}/cards/${card.id}/grant`)).json()).toEqual({ ok: false, missing: ["STRIPE_API_KEY"] });
    const other = await post(`${p}/cards/${card.id}/grant`, { values: { OPENAI_API_KEY: VALUE } });
    expect(other.status).toBe(400);
    expect(((await other.json()) as { error: string }).error).toBe('"OPENAI_API_KEY" is not a secret this card asks for');
    expect((await post(`${p}/cards/${card.id}/grant`, { values: { STRIPE_API_KEY: "two\nlines" } })).status).toBe(400);
    expect(store.keptFor(P)).toEqual([]);
    expect(db.getCard(card.id)?.status).toBe("open");
    expect(sessions.started).toHaveLength(1);
    // Typed here: kept under the project, and the run resumes with it.
    expect(await (await post(`${p}/cards/${card.id}/grant`, { values: { STRIPE_API_KEY: ` ${VALUE}\n` } })).json()).toEqual({ ok: true });
    expect(store.getFor(P, "STRIPE_API_KEY")).toBe(VALUE);
    expect(db.events(50, P).filter((e) => e.type === "secret").map((e) => [e.actor, e.summary])).toEqual([["owner", "STRIPE_API_KEY set for acme/widgets on the board"]]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "(granted STRIPE_API_KEY)" });
    expect(sessions.started).toHaveLength(2);
    expect(db.getRun(run.id)?.resumes).toBe(0);
  });

  it("grants what is kept in one click, wherever the board is, and by index", async () => {
    const s = setup();
    s.store.setFor(P, "STRIPE_API_KEY", VALUE);
    s.store.setFor(P, "SENTRY_TOKEN", "sentry_sample_5d1e9b03");
    const { run, card } = await s.blocked();
    expect(await (await s.remote(`${s.p}/cards/${card.id}/grant`)).json()).toEqual({ ok: true });
    expect(s.sessions.started).toHaveLength(2);
    // Skip, by index: the agent goes on without it.
    await s.runs.onHook(run.id, "Stop", { last_assistant_message: BLOCKED.replace("STRIPE_API_KEY", "MAPS_KEY") });
    const maps = s.db.openCards(run.id)[0]!;
    expect((await s.post(`${s.p}/cards/${maps.id}/answer`, { option: 2 })).status).toBe(200);
    expect(s.sessions.sent.at(-1)).toBe(`text:${skipText(["MAPS_KEY"])}`);
    expect(s.db.getCard(maps.id)?.answer).toBe("(skipped MAPS_KEY)");
    // A kept one granted by index; the run's session starts with both now.
    await s.runs.onHook(run.id, "Stop", { last_assistant_message: BLOCKED.replace("STRIPE_API_KEY", "SENTRY_TOKEN") });
    const sentry = s.db.openCards(run.id)[0]!;
    expect((await s.post(`${s.p}/cards/${sentry.id}/answer`, { option: 0 })).status).toBe(200);
    expect(s.db.getCard(sentry.id)?.answer).toBe("(granted SENTRY_TOKEN)");
    expect(readFileSync(s.sessions.started.at(-1)!, "utf8")).toContain("'acme/widgets' 'STRIPE_API_KEY' 'SENTRY_TOKEN')\" || exit 1");
    expect(s.db.getRun(run.id)?.resumes).toBe(0);
  });

  it("never stores the value: not in an event, a card, the run's folder or the log, whatever the agent echoes", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    expect(await (await s.post(`${s.p}/cards/${card.id}/grant`, { values: { STRIPE_API_KEY: VALUE } })).json()).toEqual({ ok: true });
    const launch = readFileSync(join(s.dataDir, "runs", run.id, "launch.sh"), "utf8");
    expect(launch).toContain(`'${GRANT_BIN}' '${s.store.file}' 'acme/widgets' 'STRIPE_API_KEY')" || exit 1`);
    expect(readFileSync(join(s.dataDir, "runs", run.id, "resume.txt"), "utf8")).toContain(grantedNote(["STRIPE_API_KEY"]));
    // The agent prints the value anyway: what is kept of its words has the name in its place.
    await s.runs.onSignal(run, { kind: "tool", summary: `Bash: curl -u ${VALUE}: https://api.stripe.com/v1/charges` });
    await s.runs.onSignal(run, { kind: "progress", stage: `checking ${VALUE}` });
    await s.runs.onHook(run.id, "Stop", { last_assistant_message: `Stripe says the key ${VALUE} is not a test key.\n\nNEEDS SECRET: STRIPE_API_KEY\nBLOCKED: Stripe refuses ${VALUE}` });
    const again = s.db.openCards(run.id)[0]!;
    expect(again.question).toBe("Stripe refuses [STRIPE_API_KEY]");
    expect(s.db.getRun(run.id)?.last_message).toContain("the key [STRIPE_API_KEY] is not a test key");
    // Granted before and asked again: the value was wrong, so it is asked for again.
    expect(await (await s.post(`${s.p}/cards/${again.id}/grant`)).json()).toEqual({ ok: false, missing: ["STRIPE_API_KEY"] });
    const cards = [card.id, again.id].map((id) => s.db.getCard(id));
    const runRow: Run | null = s.db.getRun(run.id);
    const kept = [JSON.stringify(s.db.events(500, P)), JSON.stringify(cards), JSON.stringify(runRow), ...s.log, ...filesUnder(join(s.dataDir, "runs", run.id)).map((f) => f.text)];
    expect(kept.filter((text) => text.includes(VALUE))).toEqual([]);
    expect(s.log.some((line) => line.includes("[STRIPE_API_KEY]"))).toBe(true);
  });
});

describe("doing the step by hand", () => {
  it("writes a prompt naming the issue, the run, the reason and the secrets, and what the session must not do", () => {
    const prompt = byHandPrompt({ issue: { ref: "#7", title: ISSUE.title, url: ISSUE.url }, run: { role: "builder", branch: "shogun/7-take-payments" }, reason: "the payment test needs Stripe's test key", names: ["STRIPE_API_KEY"], tail: "The checkout flow is built.\nNEEDS SECRET: STRIPE_API_KEY" });
    expect(prompt).toContain(`A shogun-flow builder run is blocked on #7, "Take payments at checkout" (${ISSUE.url}), working on branch shogun/7-take-payments in this worktree.`);
    expect(prompt).toContain("The agent ended blocked: the payment test needs Stripe's test key");
    expect(prompt).toContain("It asked for: STRIPE_API_KEY. Only the owner has it.");
    expect(prompt).toContain("> The checkout flow is built.\n> NEEDS SECRET: STRIPE_API_KEY");
    expect(prompt).toMatch(/The owner is doing this step by hand, with your help/);
    expect(prompt).toMatch(/Do not commit or push anything: the run goes on with the work/);
    expect(prompt).toMatch(/Never print a secret's value/);
    expect(prompt).toContain(`press "${DONE_BY_HAND}" on the card in the inbox`);
  });

  it("starts the owner's own Claude Code in the worktree: user settings, prompts on, the prompt from its file, nothing of the run's", () => {
    const dir = tmp();
    const workdir = join(dir, "issue-7");
    const out = join(dir, "out");
    const bin = join(dir, "bin");
    for (const d of [workdir, out, bin]) mkdirSync(d);
    const promptFile = join(dir, "owner-prompt.txt");
    writeFileSync(promptFile, "Help the owner with Stripe's test key.\n");
    const script = ownerScript({ runId: "r1", workdir, promptFile });
    // No run settings, no MCP config, no hooks to the daemon, no environment file nor grant: no value can be in it.
    for (const word of ["--settings", "--mcp-config", "--append-system-prompt", "--dangerously", "bypassPermissions", "hook", "__shogun_grant", "__shogun_env", VALUE]) expect(script).not.toContain(word);
    expect(script).toContain(`exec claude --permission-mode default --setting-sources user --strict-mcp-config "$(cat '${promptFile}')"`);
    // Run with a stand-in claude that says where it started, with what and in which environment.
    writeFileSync(join(bin, "claude"), '#!/bin/bash\npwd -P > "$OUT/cwd"\nprintf "%s\\n" "${@:1:$#-1}" > "$OUT/flags"\nprintf "%s" "${@: -1}" > "$OUT/prompt"\nenv > "$OUT/env"\n', { mode: 0o755 });
    const file = join(dir, "owner.sh");
    writeFileSync(file, script, { mode: 0o600 });
    const r = spawnSync("bash", [file], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, OUT: out, SHOGUN_RUN_ID: "r1", SHOGUN_HOOK_SECRET_FILE: "/x/secret", STRIPE_API_KEY_SOURCE: "kept", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", TMUX: "/tmp/tmux-501/shogun,1,0", TMUX_PANE: "%1" } });
    expect(r.status).toBe(0);
    expect(readFileSync(join(out, "cwd"), "utf8").trim()).toBe(realpathSync(workdir));
    expect(readFileSync(join(out, "flags"), "utf8").trim().split("\n")).toEqual(["--permission-mode", "default", "--setting-sources", "user", "--strict-mcp-config"]);
    expect(readFileSync(join(out, "prompt"), "utf8")).toBe("Help the owner with Stripe's test key.");
    const env = readFileSync(join(out, "env"), "utf8").split("\n");
    expect(env.filter((l) => /^(SHOGUN_|CLAUDECODE=|CLAUDE_CODE_ENTRYPOINT=|TMUX)/.test(l))).toEqual([`${OWNER_MARKER}=r1`]);
    expect(env).toContain("STRIPE_API_KEY_SOURCE=kept");
  });

  it("starts one session for the owner, kept on a second click, and the card offers done, go on with how to attach", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    const attach = `attach owner-${run.id}`;
    const first = await s.post(`${s.p}/cards/${card.id}/by-hand`);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ attach });
    expect(await (await s.post(`${s.p}/cards/${card.id}/by-hand`)).json()).toEqual({ attach });
    const runDir = join(s.dataDir, "runs", run.id);
    expect(s.sessions.started).toEqual([join(runDir, "launch.sh"), join(runDir, "owner.sh")]);
    expect(s.sessions.alive.has(`owner-${run.id}`)).toBe(true);
    for (const f of ["owner.sh", "owner-prompt.txt"]) expect(statSync(join(runDir, f)).mode & 0o777).toBe(0o600);
    const prompt = readFileSync(join(runDir, "owner-prompt.txt"), "utf8");
    expect(prompt).toContain(`#7, "Take payments at checkout" (${ISSUE.url})`);
    expect(prompt).toContain("The agent ended blocked: the payment test needs Stripe's test key, which only the owner has");
    expect(prompt).toContain("It asked for: STRIPE_API_KEY.");
    expect(readFileSync(join(runDir, "owner.sh"), "utf8")).toContain(`cd '${run.workdir}'`);
    expect(s.db.runEvents(run.id).filter((e) => e.type === "owner.session").map((e) => [e.actor, e.summary])).toEqual([["owner", "started a session for the owner in issue-7"]]);
    expect(eventKind("owner.session")).toBe("runs");
    // The card waits on the owner, done first, with the command that attaches to the session.
    const open = s.db.getCard(card.id)!;
    expect(open.status).toBe("open");
    expect(open.choices.map((c) => c.label)).toEqual([DONE_BY_HAND, GRANT, SKIP_SECRET]);
    expect(open.choices[0]!.attach).toBe(attach);
    expect(s.runs.askedOn(open)).toEqual(["STRIPE_API_KEY"]);
    expect(inboxItem({ ...open, run: s.db.getRun(run.id) })).toMatchObject({ needs: "Do the step in your session in the builder's worktree, then: done, go on.", takesText: false });
    // The owner left the session (its pane stays): a click starts it again, under the same name.
    s.sessions.alive.set(`owner-${run.id}`, { dead: true, exitStatus: 0 });
    expect(await (await s.post(`${s.p}/cards/${card.id}/by-hand`)).json()).toEqual({ attach });
    expect(s.sessions.started).toHaveLength(3);
    expect(s.sessions.alive.get(`owner-${run.id}`)?.dead).toBe(false);
  });

  it("done, go on types the text to the run, closes the card and leaves the owner's session open", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    await s.post(`${s.p}/cards/${card.id}/by-hand`);
    expect((await s.post(`${s.p}/cards/${card.id}/answer`, { option: 0 })).status).toBe(200);
    expect(s.db.getCard(card.id)).toMatchObject({ status: "answered", answer: "(done by hand)" });
    expect(s.db.runEvents(run.id).find((e) => e.type === "answer")?.summary).toBe("blocked: (done by hand)");
    expect(s.sessions.sent.at(-1)).toBe(`text:${doneText(["STRIPE_API_KEY"])}`);
    expect(s.db.getRun(run.id)?.status).toBe("working");
    expect(s.sessions.alive.has(`owner-${run.id}`)).toBe(true);
  });

  it("I'll do it by its index does the same; the run's end kills the owner's session before its worktree goes", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    expect(await (await s.post(`${s.p}/cards/${card.id}/answer`, { option: 1 })).json()).toEqual({ ok: true, attach: `attach owner-${run.id}` });
    expect(s.sessions.alive.has(`owner-${run.id}`)).toBe(true);
    // The builder finds nothing to change and ends: its cleanup ends the owner's session first.
    await s.runs.onHook(run.id, "Stop", { last_assistant_message: "DONE: the payments already work in test mode" });
    await vi.waitFor(() => expect(s.db.runEvents(run.id).some((e) => e.type === "cleanup")).toBe(true));
    expect(s.sessions.alive.has(`owner-${run.id}`)).toBe(false);
    const events = s.db.runEvents(run.id);
    const ended = events.find((e) => e.type === "owner.session.end")!;
    expect(ended.summary).toBe("ended the owner's session in issue-7: the run is over");
    expect(ended.id).toBeLessThan(events.find((e) => e.type === "cleanup")!.id);
  });

  it("stopping the run kills the owner's session too", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    await s.post(`${s.p}/cards/${card.id}/by-hand`);
    await s.runs.stop(run.id);
    expect(s.sessions.alive.has(`owner-${run.id}`)).toBe(false);
    expect(s.db.runEvents(run.id).some((e) => e.type === "owner.session.end")).toBe(true);
  });

  it("starts nothing from another machine, without Claude Code, or once the run has ended", async () => {
    const s = setup();
    const { run, card } = await s.blocked();
    const denied = await s.remote(`${s.p}/cards/${card.id}/by-hand`);
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: string }).error).toMatch(/on this machine/);
    expect((await s.remote(`${s.p}/cards/${card.id}/answer`, { option: 1 })).status).toBe(403);
    expect(s.sessions.started).toHaveLength(1);
    expect(s.db.getCard(card.id)?.choices.map((c) => c.label)).toEqual([GRANT, BY_HAND, SKIP_SECRET]);
    const none = setup({ claude: false });
    const other = await none.blocked();
    const refused = await none.post(`${none.p}/cards/${other.card.id}/by-hand`);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^Claude Code is not installed/);
    expect(none.sessions.started).toHaveLength(1);
    s.db.updateRun(run.id, { status: "failed", ended_at: Date.now() });
    expect((await s.post(`${s.p}/cards/${card.id}/by-hand`)).status).toBe(400);
    expect(s.sessions.started).toHaveLength(1);
  });
});

describe("a grant for every run of the project", () => {
  const GRANT_LINE = "'acme/widgets' 'STRIPE_API_KEY')\" || exit 1";
  /** A card granted with the box checked; its run stopped, and the next one started. */
  const standing = async () => {
    const s = setup();
    s.store.setFor(P, "STRIPE_API_KEY", VALUE);
    const { run, card } = await s.blocked();
    expect(await (await s.post(`${s.p}/cards/${card.id}/grant`, { always: true })).json()).toEqual({ ok: true });
    await s.runs.stop(run.id);
    const next = await s.runs.start(ISSUE, "dispatcher");
    return { ...s, run, next };
  };
  const launchOf = (s: { dataDir: string }, run: Run) => readFileSync(join(s.dataDir, "runs", run.id, "launch.sh"), "utf8");
  type Listed = { grants: Array<{ name: string; always: boolean; kept: boolean }> };

  it("makes later runs start with the secret, and writes an event for the run and one for the project", async () => {
    const s = await standing();
    expect(s.runs.standing()).toEqual(["STRIPE_API_KEY"]);
    expect(s.db.setting(`${P}:grants`)).toBe('["STRIPE_API_KEY"]');
    expect(s.db.events(50, P).filter((e) => e.type === "secret.granted").map((e) => e.summary).reverse()).toEqual([`granted STRIPE_API_KEY to run ${s.run.id}`, "granted STRIPE_API_KEY to every run of acme/widgets"]);
    // The new run was granted nothing, and its launch carries the name all the same: never the value.
    expect(s.runs.grantedTo(s.next)).toEqual([]);
    expect(launchOf(s, s.next)).toContain(GRANT_LINE);
    expect(launchOf(s, s.next)).not.toContain(VALUE);
    // Asked for again, the value was wrong: the card asks for a new one.
    await s.runs.onSignal(s.next, { kind: "started", sessionId: "session-2" });
    await s.runs.onHook(s.next.id, "Stop", { last_assistant_message: BLOCKED });
    const again = s.db.openCards(s.next.id)[0]!;
    expect(await (await s.post(`${s.p}/cards/${again.id}/grant`)).json()).toEqual({ ok: false, missing: ["STRIPE_API_KEY"] });
    expect(JSON.stringify(s.db.events(500, P))).not.toContain(VALUE);
  });

  it("is made only with the box checked", async () => {
    const s = setup();
    s.store.setFor(P, "STRIPE_API_KEY", VALUE);
    const { run, card } = await s.blocked();
    await s.post(`${s.p}/cards/${card.id}/grant`);
    expect(s.runs.standing()).toEqual([]);
    expect(((await (await s.get(`${s.p}/grants`)).json()) as Listed).grants).toEqual([{ name: "STRIPE_API_KEY", always: false, kept: true }]);
    await s.runs.stop(run.id);
    expect(launchOf(s, await s.runs.start(ISSUE, "dispatcher"))).not.toContain("STRIPE_API_KEY");
  });

  it("is listed with the kept names, and revoked for later sessions only, from any board", async () => {
    const s = await standing();
    s.store.setFor(P, "SENTRY_TOKEN", "sentry_sample_5d1e9b03");
    expect(((await (await s.get(`${s.p}/grants`)).json()) as Listed).grants).toEqual([{ name: "STRIPE_API_KEY", always: true, kept: true }, { name: "SENTRY_TOKEN", always: false, kept: true }]);
    expect((await s.remote(`${s.p}/grants/SENTRY_TOKEN/revoke`)).status).toBe(404);
    const revoked = await s.remote(`${s.p}/grants/STRIPE_API_KEY/revoke`);
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as Listed).grants.map((g) => g.always)).toEqual([false, false]);
    expect(s.db.events(50, P).find((e) => e.type === "secret.revoked")?.summary).toBe("revoked STRIPE_API_KEY for acme/widgets: later sessions start without it");
    // The live run keeps the launch it has; the next start has no grant. The value stays kept.
    expect(launchOf(s, s.next)).toContain(GRANT_LINE);
    await s.runs.stop(s.next.id);
    expect(launchOf(s, await s.runs.start(ISSUE, "dispatcher"))).not.toContain("STRIPE_API_KEY");
    expect(s.store.getFor(P, "STRIPE_API_KEY")).toBe(VALUE);
  });

  it("is forgotten from this machine only: the value and the standing grant go, and Do it for me asks again", async () => {
    const s = await standing();
    expect((await s.remote(`${s.p}/grants/STRIPE_API_KEY/forget`)).status).toBe(403);
    expect(s.store.getFor(P, "STRIPE_API_KEY")).toBe(VALUE);
    expect(s.runs.standing()).toEqual(["STRIPE_API_KEY"]);
    expect((await s.post(`${s.p}/grants/MAPS_KEY/forget`)).status).toBe(404);
    const forgotten = await s.post(`${s.p}/grants/STRIPE_API_KEY/forget`);
    expect(forgotten.status).toBe(200);
    expect(((await forgotten.json()) as Listed).grants).toEqual([]);
    expect(s.store.getFor(P, "STRIPE_API_KEY")).toBeUndefined();
    expect(s.runs.standing()).toEqual([]);
    expect(s.db.events(50, P).find((e) => e.type === "secret")?.summary).toBe("STRIPE_API_KEY cleared for acme/widgets on the board");
    await s.runs.onSignal(s.next, { kind: "started", sessionId: "session-2" });
    await s.runs.onHook(s.next.id, "Stop", { last_assistant_message: BLOCKED });
    const again = s.db.openCards(s.next.id)[0]!;
    expect(await (await s.post(`${s.p}/cards/${again.id}/grant`)).json()).toEqual({ ok: false, missing: ["STRIPE_API_KEY"] });
    expect(JSON.stringify(s.db.events(500, P))).not.toContain(VALUE);
  });
});
