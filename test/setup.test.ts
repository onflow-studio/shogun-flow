import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { runChecks, type Check } from "../src/checks.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { Mode } from "../src/core/dispatcher.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { isStarted, setupView, type SetupInput, type SetupView } from "../src/setup.ts";

// The checks shell out to git, gh and tmux: answered here, so the tests see what they set.
vi.mock("../src/checks.ts", () => ({ runChecks: vi.fn() }));

const KEY = "lin_api_sample_5e1a7c39";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-setup-"));
const issue = (id: string): Issue => ({ id, title: `issue ${id}`, body: "", url: `https://example.com/acme/widgets/issues/${id}`, labels: ["ready"] });
const ok = (name: string): Check => ({ name, ok: true, detail: "fine" });
const CHECKS = [ok("node"), ok("git repository"), ok("gh"), ok("gh login"), ok("github repository"), ok("tmux"), ok("claude"), ok("claude login")];
const PHONE_OFF: Check = { name: "phone (ntfy)", ok: true, detail: "off: to turn it on, set SHOGUN_NTFY_TOPIC" };

function input(over: Partial<SetupInput> & { configIn?: unknown } = {}): SetupInput {
  const { configIn, ...rest } = over;
  return { config: ConfigSchema.parse(configIn ?? {}), plan: null, checks: CHECKS, phone: PHONE_OFF, linearKey: { set: false, error: null }, started: false, ...rest };
}
const section = (v: SetupView, key: string) => v.sections.find((s) => s.key === key)!;

describe("the setup page", () => {
  it("lists every section in order, and blocks a fresh project on how agents may act", () => {
    const v = setupView(input());
    expect(v.sections.map((s) => s.key)).toEqual(["checks", "tracker", "agent", "issues", "phone"]);
    expect(v.started).toBe(false);
    expect(section(v, "checks")).toMatchObject({ state: "done", optional: false, detail: "git, gh, tmux and claude are ready" });
    expect(section(v, "tracker")).toMatchObject({ state: "done", detail: "issues come from github: an issue labelled ready joins the queue" });
    expect(section(v, "agent")).toMatchObject({ state: "todo", detail: "choose how agents may act" });
    expect(v.sections.filter((s) => s.optional).map((s) => s.key)).toEqual(["issues", "phone"]);
    expect(v.blockers).toEqual([{ section: "agent", detail: "choose how agents may act" }]);
    expect(v.preview).toEqual({ builds: [], plans: [], waiting: 0, error: null });
  });

  it("names the agent, its model and the prompts", () => {
    expect(section(setupView(input({ configIn: { agent: { permissions: "auto" } } })), "agent")).toMatchObject({ state: "done", detail: "claude code, prompts off" });
    expect(section(setupView(input({ configIn: { agent: { permissions: "auto", model: "opus" } } })), "agent").detail).toBe("claude code on opus, prompts off");
    expect(section(setupView(input({ configIn: { agent: { kind: "codex", permissions: "ask" } } })), "agent").detail).toBe("codex, prompts on");
    expect(setupView(input({ configIn: { agent: { permissions: "ask" } } })).blockers).toEqual([]);
  });

  it("shows the first failing check with its fix, as a blocker", () => {
    const checks = [...CHECKS.slice(0, 5), { name: "tmux", ok: false, detail: "tmux is not installed", fix: "install it (macOS: brew install tmux)" }, { name: "claude", ok: false, detail: "claude is not installed" }];
    const v = setupView(input({ checks, configIn: { agent: { permissions: "auto" } } }));
    expect(section(v, "checks")).toMatchObject({ state: "failing", detail: "tmux: install it (macOS: brew install tmux)" });
    expect(v.blockers).toEqual([{ section: "checks", detail: "tmux: install it (macOS: brew install tmux)" }]);
  });

  it("says what Linear is missing, and fails on a store it cannot read or a tracker it cannot read", () => {
    const linear = { tracker: { kind: "linear", team: "WID" } };
    expect(section(setupView(input({ configIn: linear })), "tracker")).toMatchObject({ state: "todo", detail: "set linear's key: issues come from linear" });
    expect(section(setupView(input({ configIn: linear, linearKey: { set: true, error: null } })), "tracker")).toMatchObject({ state: "done", detail: "issues come from linear: an issue in WID labelled ready joins the queue" });
    expect(section(setupView(input({ configIn: { tracker: { kind: "linear", team: "WID", readyState: "Todo" } }, linearKey: { set: true, error: null } })), "tracker").detail).toBe("issues come from linear: an issue in WID moved to Todo joins the queue");
    const refused = setupView(input({ configIn: linear, linearKey: { set: false, error: "secrets.json can be read by others" } }));
    expect(section(refused, "tracker")).toMatchObject({ state: "failing", detail: "secrets.json can be read by others" });
    expect(refused.blockers.map((b) => b.section)).toEqual(["tracker", "agent"]);
    const plan = { start: [], waiting: [], planning: [], error: "gh: could not resolve host" };
    const unread = setupView(input({ plan }));
    expect(section(unread, "tracker")).toMatchObject({ state: "failing", detail: "could not read the issues: gh: could not resolve host" });
    expect(unread.preview.error).toBe("gh: could not resolve host");
  });

  it("keeps the phone optional, and done only when it would notify", () => {
    expect(section(setupView(input()), "phone")).toMatchObject({ state: "todo", optional: true, detail: "a push to your phone when a card blocks a run" });
    const on = { name: "phone (ntfy)", ok: true, detail: "on, through https://ntfy.sh" };
    expect(section(setupView(input({ phone: on })), "phone")).toMatchObject({ state: "done", detail: "on, through https://ntfy.sh" });
    expect(section(setupView(input({ phone: on, configIn: { notify: { ntfy: { enabled: false } } } })), "phone").state).toBe("todo");
    const broken = setupView(input({ phone: { name: "phone (ntfy)", ok: false, detail: "the topic is too short" }, configIn: { agent: { permissions: "auto" } } }));
    expect(section(broken, "phone")).toMatchObject({ state: "failing", detail: "the topic is too short" });
    expect(broken.blockers).toEqual([]);
  });

  it("previews what starting would do, leaving out issues that already have a run or carry a skip label", () => {
    const plan = { start: [issue("3"), issue("7"), issue("9")], waiting: [{ issue: issue("12"), reason: "the cap of 3 is reached" }, { issue: issue("2"), reason: "already has a run" }, { issue: issue("4"), reason: "labelled blocked" }], planning: ["9"], error: null };
    expect(setupView(input({ plan })).preview).toEqual({ builds: ["3", "7"], plans: ["9"], waiting: 1, error: null });
  });

  it("counts what is queued from the latest plan and the live runs, and never blocks on the issues", () => {
    const empty = setupView(input({ configIn: { agent: { permissions: "auto" } } }));
    expect(section(empty, "issues")).toEqual({ key: "issues", state: "todo", optional: true, detail: "nothing queued yet: pick a first batch" });
    expect(empty.blockers).toEqual([]);
    const skippedOnly = { start: [], waiting: [{ issue: issue("4"), reason: "labelled blocked" }, { issue: issue("2"), reason: "already has a run" }], planning: [], error: null };
    expect(section(setupView(input({ plan: skippedOnly })), "issues").state).toBe("todo");
    const plan = { start: [issue("3"), issue("9")], waiting: [{ issue: issue("12"), reason: "the cap of 3 is reached" }, { issue: issue("13"), reason: "waits for #12" }], planning: ["9"], error: null };
    expect(section(setupView(input({ plan })), "issues")).toMatchObject({ state: "done", detail: "3 queued to build, 1 to plan" });
    expect(section(setupView(input({ plan: { ...plan, planning: ["3", "9", "12", "13"] } })), "issues").detail).toBe("4 queued to plan");
    expect(section(setupView(input({ working: 2 })), "issues")).toMatchObject({ state: "done", detail: "2 at work" });
  });
});

describe("whether a project was started", () => {
  it("reads the setting, and falls back on having gone live before", () => {
    const db = new Db(":memory:");
    expect(isStarted(db, "acme/widgets")).toBe(false);
    db.addEvent("acme/widgets", null, "owner", "mode", "turned off");
    expect(isStarted(db, "acme/widgets")).toBe(false);
    db.addEvent("acme/gadgets", null, "owner", "mode", "went live");
    expect(isStarted(db, "acme/widgets")).toBe(false);
    db.addEvent("acme/widgets", null, "owner", "mode", "went live");
    expect(isStarted(db, "acme/widgets")).toBe(true);
    db.setSetting("acme/widgets:started", "no");
    expect(isStarted(db, "acme/widgets")).toBe(false);
    db.setSetting("acme/gadgets:started", "yes");
    expect(isStarted(db, "acme/gadgets")).toBe(true);
  });
});

describe("the setup page through the API", () => {
  beforeEach(() => vi.mocked(runChecks).mockReset().mockResolvedValue(CHECKS));

  function setup(configIn: unknown = { agent: { permissions: "auto" } }) {
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse(configIn);
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo] }, home);
    const store = secretStore({}, home);
    let mode: Mode = "dry";
    const dispatched = { n: 0 };
    const opened = { n: 0 };
    const project: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker: { kind: config.tracker.kind, open: async () => void opened.n++ } as unknown as Tracker,
      codeHost: {} as CodeHost,
      runs: { mergeLineView: () => [] } as unknown as RunManager,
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
      setMode: (_p, next) => void (mode = next),
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => loadHome(home).maxAgents,
      home: () => loadHome(home),
      saveHome: (c) => saveHome(c, home),
      reserve: async () => {},
      secrets: store,
      dispatch: async () => void dispatched.n++,
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    const host = { host: "127.0.0.1:4700" };
    const answers: string[] = [];
    const answer = async (r: Response) => {
      const text = await r.text();
      answers.push(text);
      return { status: r.status, body: JSON.parse(text) };
    };
    const get = async (path: string) => answer(await app.request(path, { headers: host }));
    const post = async (path: string, body: unknown = {}) => answer(await app.request(path, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) }));
    const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
    return { db, store, get, post, p, mode: () => mode, dispatched, answers, opened };
  }

  it("refuses to start while something blocks it, and stays a dry run", async () => {
    const { db, get, post, p, mode, dispatched } = setup({});
    const first = await get(`${p}/setup`);
    expect(first.status).toBe(200);
    expect((first.body as SetupView).blockers).toEqual([{ section: "agent", detail: "choose how agents may act" }]);
    const refused = await post(`${p}/setup/start`);
    expect(refused).toEqual({ status: 400, body: { error: "finish setup first: choose how agents may act" } });
    expect(mode()).toBe("dry");
    expect(dispatched.n).toBe(0);
    expect(db.setting("acme/widgets:started")).toBeNull();
    expect((await get(`${p}/state`)).body.started).toBe(false);
  });

  it("runs the checks again to start, and refuses on a check that now fails", async () => {
    const { get, post, p, mode } = setup();
    await get(`${p}/setup`);
    expect(vi.mocked(runChecks)).toHaveBeenCalledTimes(1);
    await get(`${p}/setup`);
    expect(vi.mocked(runChecks)).toHaveBeenCalledTimes(1);
    vi.mocked(runChecks).mockResolvedValue([...CHECKS.slice(0, 5), { name: "tmux", ok: false, detail: "tmux is not installed" }]);
    const refused = await post(`${p}/setup/start`);
    expect(refused).toEqual({ status: 400, body: { error: "finish setup first: tmux: tmux is not installed" } });
    expect(mode()).toBe("dry");
  });

  it("starts: the project goes live, and setup can run again", async () => {
    const { db, get, post, p, mode, dispatched } = setup();
    expect((await post(`${p}/mode`, { mode: "live" }))).toEqual({ status: 400, body: { error: "finish setup and press start first" } });
    expect((await post(`${p}/mode`, { mode: "dry" })).status).toBe(200);
    expect((await get("/api/overview")).body.projects[0].started).toBe(false);

    const before = dispatched.n;
    const started = await post(`${p}/setup/start`);
    expect(started.status).toBe(200);
    expect(started.body as SetupView).toMatchObject({ started: true, blockers: [] });
    expect(mode()).toBe("live");
    expect(dispatched.n).toBe(before + 1);
    expect(db.setting("acme/widgets:started")).toBe("yes");
    const summaries = db.events(10, "acme/widgets").map((e) => `${e.type}: ${e.summary}`);
    expect(summaries).toContain("mode: went live");
    expect(summaries).toContain("setup: started: the project went live");
    expect((await get(`${p}/state`)).body.started).toBe(true);
    expect((await get("/api/overview")).body.projects[0].started).toBe(true);
    expect((await post(`${p}/mode`, { mode: "dry" })).status).toBe(200);
    expect((await post(`${p}/mode`, { mode: "live" })).status).toBe(200);

    const again = await post(`${p}/setup/again`);
    expect(again.status).toBe(200);
    expect((again.body as SetupView).started).toBe(false);
    expect(mode()).toBe("dry");
    expect(db.setting("acme/widgets:started")).toBe("no");
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("back to setup: off until started again");
    // Going live before does not count once setup runs again.
    expect((await post(`${p}/mode`, { mode: "live" })).status).toBe(400);
  });

  it("shows the issues step from the latest plan, without reading every open issue", async () => {
    const { get, p, opened } = setup();
    const view = (await get(`${p}/setup`)).body as SetupView;
    expect(view.sections.find((s) => s.key === "issues")).toEqual({ key: "issues", state: "todo", optional: true, detail: "nothing queued yet: pick a first batch" });
    expect(opened.n).toBe(0);
  });

  it("counts a project that went live before the setup page as started", async () => {
    const { db, get, p } = setup();
    db.addEvent("acme/widgets", null, "owner", "mode", "went live");
    expect((await get(`${p}/setup`)).body.started).toBe(true);
    expect((await get(`${p}/state`)).body.started).toBe(true);
  });

  it("never says a secret", async () => {
    const { store, get, post, p, answers } = setup({ tracker: { kind: "linear", team: "WID" }, agent: { permissions: "auto" } });
    store.set("LINEAR_API_KEY", KEY);
    const view = (await get(`${p}/setup`)).body as SetupView;
    expect(section(view, "tracker")).toMatchObject({ state: "done" });
    expect((await post(`${p}/setup/start`)).status).toBe(200);
    await post(`${p}/setup/again`);
    await get(`${p}/state`);
    await get("/api/overview");
    for (const a of answers) expect(a).not.toContain(KEY);
  });
});
