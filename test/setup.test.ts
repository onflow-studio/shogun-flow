import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import type { Check } from "../src/checks.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { Mode } from "../src/core/dispatcher.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Run, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { setupView, type SetupInput, type SetupView } from "../src/setup.ts";

const KEY = "lin_api_sample_5e1a7c39";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-setup-"));
const issue = (id: string): Issue => ({ id, title: `issue ${id}`, body: "", url: `https://example.com/acme/widgets/issues/${id}`, labels: ["ready"] });
const ok = (name: string): Check => ({ name, ok: true, detail: "fine" });
const CHECKS = [ok("node"), ok("git repository"), ok("gh"), ok("gh login"), ok("github repository"), ok("tmux"), ok("claude"), ok("claude login")];
const PHONE_OFF: Check = { name: "phone (ntfy)", ok: true, detail: "off: to turn it on, set SHOGUN_NTFY_TOPIC" };

function input(over: Partial<SetupInput> & { configIn?: unknown } = {}): SetupInput {
  const { configIn, ...rest } = over;
  return { config: ConfigSchema.parse(configIn ?? {}), mode: "dry", plan: null, runs: 0, merged: false, dismissed: false, checks: CHECKS, phone: PHONE_OFF, linearKey: { set: false, error: null }, ...rest };
}
const step = (v: SetupView, key: string) => v.steps.find((s) => s.key === key)!;

describe("the getting-started list", () => {
  it("lists every step in order, for a fresh project", () => {
    const v = setupView(input());
    expect(v.steps.map((s) => s.key)).toEqual(["checks", "permissions", "tracker", "issue", "dry-run", "live", "phone"]);
    expect(v).toMatchObject({ dismissed: false, done: false });
    expect(step(v, "checks")).toMatchObject({ state: "done", detail: "git, gh, tmux and claude are ready", href: "/settings/checks" });
    expect(step(v, "permissions")).toMatchObject({ state: "todo", detail: "choose how agents may act; nothing starts until you do" });
    expect(step(v, "tracker")).toMatchObject({ state: "done", detail: "issues come from github: an issue labelled ready joins the queue" });
    expect(step(v, "issue")).toMatchObject({ state: "todo", detail: "label an issue ready, or shogun:plan for a rough one" });
    expect(step(v, "dry-run")).toMatchObject({ state: "todo", detail: "once an issue is ready, the queue shows what would start" });
    expect(step(v, "live")).toMatchObject({ state: "todo", detail: "choose how agents may act first" });
    expect(v.steps.filter((s) => s.optional).map((s) => s.key)).toEqual(["phone"]);
  });

  it("names the issues going live would start, in a dry run with a queue", () => {
    const plan = { start: [issue("3"), issue("7"), issue("9")], waiting: [{ issue: issue("12"), reason: "the cap of 3 is reached" }, { issue: issue("2"), reason: "already has a run" }], planning: ["9"], error: null };
    const v = setupView(input({ configIn: { agent: { permissions: "auto" } }, plan }));
    expect(step(v, "permissions")).toMatchObject({ state: "done", detail: "prompts off: agents act on their own behind the guard" });
    expect(step(v, "issue")).toMatchObject({ state: "done", detail: "4 in the queue" });
    expect(step(v, "dry-run")).toMatchObject({ state: "todo", detail: "the queue shows what would start: #3 and #7 would start now, #9 would be planned" });
    expect(step(v, "live")).toMatchObject({ state: "todo", detail: "going live starts #3, #7 and #9 at once; 1 more waits (see the queue)" });
  });

  it("says going live starts nothing on an empty queue", () => {
    const v = setupView(input({ configIn: { agent: { permissions: "ask" } }, plan: { start: [], waiting: [], planning: [], error: null } }));
    expect(step(v, "permissions").detail).toBe("prompts on: every command they want to run is a card");
    expect(step(v, "live").detail).toBe("going live starts nothing yet: the queue is empty");
  });

  it("ticks the runs off once live, and counts the runs so far", () => {
    const v = setupView(input({ configIn: { agent: { permissions: "auto" } }, mode: "live", runs: 2, plan: { start: [], waiting: [], planning: [], error: null } }));
    expect(step(v, "issue")).toMatchObject({ state: "done", detail: "2 runs so far" });
    expect(step(v, "dry-run").state).toBe("done");
    expect(step(v, "live")).toMatchObject({ state: "done", detail: "live: ready issues start as places free up" });
  });

  it("shows the first failing check with its fix", () => {
    const checks = [...CHECKS.slice(0, 5), { name: "tmux", ok: false, detail: "tmux is not installed", fix: "install it (macOS: brew install tmux)" }, { name: "claude", ok: false, detail: "claude is not installed" }];
    expect(step(setupView(input({ checks })), "checks")).toMatchObject({ state: "failing", detail: "tmux: install it (macOS: brew install tmux)" });
  });

  it("says what Linear is missing, and fails on a tracker it cannot read", () => {
    const linear = { tracker: { kind: "linear", team: "WID" } };
    expect(step(setupView(input({ configIn: linear })), "tracker")).toMatchObject({ state: "todo", detail: "set linear's key: issues come from linear" });
    expect(step(setupView(input({ configIn: linear, linearKey: { set: true, error: null } })), "tracker")).toMatchObject({ state: "done", detail: "issues come from linear: an issue in WID labelled ready joins the queue" });
    expect(step(setupView(input({ configIn: linear, linearKey: { set: false, error: "secrets.json can be read by others" } })), "tracker")).toMatchObject({ state: "failing", detail: "secrets.json can be read by others" });
    const plan = { start: [], waiting: [], planning: [], error: "gh: could not resolve host" };
    expect(step(setupView(input({ plan })), "tracker")).toMatchObject({ state: "failing", detail: "could not read the issues: gh: could not resolve host" });
  });

  it("keeps the phone optional, and done only when it would notify", () => {
    expect(step(setupView(input()), "phone")).toMatchObject({ state: "todo", optional: true, detail: "a push to your phone when a card blocks a run: set a topic and send a test" });
    const on = { name: "phone (ntfy)", ok: true, detail: "on, through https://ntfy.sh" };
    expect(step(setupView(input({ phone: on })), "phone").state).toBe("done");
    expect(step(setupView(input({ phone: on, configIn: { notify: { ntfy: { enabled: false } } } })), "phone").state).toBe("todo");
  });

  it("is done after a merged pull request", () => {
    expect(setupView(input({ merged: true })).done).toBe(true);
  });
});

describe("the getting-started list through the API", () => {
  // The checks ask Linear about the key: answered here, so nothing leaves the machine.
  afterEach(() => vi.unstubAllGlobals());
  function setup() {
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ tracker: { kind: "linear", team: "WID" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo] }, home);
    const store = secretStore({}, home);
    const mode: Mode = "dry";
    const project: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker: { kind: "linear" } as unknown as Tracker,
      codeHost: {} as CodeHost,
      runs: {} as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    const app = makeApi({
      db,
      sessions: {} as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => mode,
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => loadHome(home).maxAgents,
      home: () => loadHome(home),
      saveHome: (c) => saveHome(c, home),
      reserve: async () => {},
      secrets: store,
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    const host = { host: "127.0.0.1:4700" };
    const get = (path: string) => app.request(path, { headers: host });
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) });
    const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
    return { db, store, get, post, p };
  }

  it("answers the list, hides it, shows it again, and never says a secret", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ data: { viewer: { id: "u-1" }, teams: { nodes: [{ id: "t", key: "WID", name: "Widgets", states: { nodes: [{ id: "s1", name: "In Progress" }, { id: "s2", name: "In Review" }] } }] } } }));
    const { db, store, get, post, p } = setup();
    store.set("LINEAR_API_KEY", KEY);
    const answers: string[] = [];
    const view = async (r: Response) => {
      const text = await r.text();
      answers.push(text);
      expect(r.status).toBe(200);
      return JSON.parse(text) as SetupView;
    };
    const first = await view(await get(`${p}/setup`));
    expect(first).toMatchObject({ dismissed: false, done: false });
    expect(first.steps.map((s) => s.key)).toEqual(["checks", "permissions", "tracker", "issue", "dry-run", "live", "phone"]);
    expect(first.steps.find((s) => s.key === "tracker")).toMatchObject({ state: "done" });

    expect((await view(await post(`${p}/setup`, { dismissed: true }))).dismissed).toBe(true);
    expect((await view(await get(`${p}/setup`))).dismissed).toBe(true);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("hid the getting-started list");
    expect((await view(await post(`${p}/setup`, { dismissed: false }))).dismissed).toBe(false);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("showed the getting-started list again");
    expect((await post(`${p}/setup`, { dismissed: "yes" })).status).toBe(400);

    db.insertRun({ id: "bbbb0001", project: "acme/widgets", issue: "WID-4", title: "issue 4", url: "", role: "builder", role_version: "v1", agent: "claude", status: "done", stage: null, pr: 12, branch: "b", workdir: "/tmp/w", session: "s", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: "ready", started_at: Date.now(), ended_at: Date.now(), last_event_at: Date.now(), cleaned_at: null, merged_at: Date.now(), pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null } as Run);
    const after = await view(await get(`${p}/setup`));
    expect(after.done).toBe(true);
    expect(after.steps.find((s) => s.key === "issue")).toMatchObject({ state: "done", detail: "1 run so far" });
    for (const a of answers) expect(a).not.toContain(KEY);
  }, 30_000);
});
