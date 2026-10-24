import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { runChecks, type Check } from "../src/checks.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { planDispatch, type Mode } from "../src/core/dispatcher.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { CODEX_BOUNDARY } from "../src/trust.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { PROBE_SETTING } from "../src/probe.ts";
import { autoMergeHere, configHere, isStarted, localStackHere, permissionsHere, SANDBOX_ASK, setupView, type SetupInput, type SetupView } from "../src/setup.ts";

// The checks shell out to git, gh and tmux: answered here, so the tests see what they set.
vi.mock("../src/checks.ts", () => ({ runChecks: vi.fn() }));

const KEY = "lin_api_sample_5e1a7c39";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-setup-"));
const issue = (id: string): Issue => ({ id, title: `issue ${id}`, body: "", url: `https://example.com/acme/widgets/issues/${id}`, labels: ["ready"] });
const ok = (name: string): Check => ({ name, ok: true, detail: "fine" });
const CHECKS = [ok("node"), ok("git repository"), ok("gh"), ok("gh login"), ok("github repository"), ok("tmux"), ok("claude"), ok("claude login")];
const PHONE_OFF: Check = { name: "phone (ntfy)", ok: true, detail: "off: to turn it on, set SHOGUN_NTFY_TOPIC" };
const NO_PHONE = { set: false, on: true, server: "https://ntfy.sh" };
const PHONE_SET = { ...NO_PHONE, set: true };

function input(over: Partial<SetupInput> & { configIn?: unknown } = {}): SetupInput {
  const { configIn, ...rest } = over;
  const config = ConfigSchema.parse(configIn ?? {});
  // Chosen on this machine, as the config says, unless a test says otherwise.
  return { config, permissions: config.agent.permissions ?? null, autoMerge: config.merge.auto, plan: null, checks: CHECKS, phone: PHONE_OFF, machinePhone: NO_PHONE, linearKey: { set: false, error: null }, started: false, ...rest };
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
  });

  it("says up front how codex works differently", () => {
    const notes = section(setupView(input({ configIn: { agent: { kind: "codex" } } })), "agent").notes ?? [];
    expect(notes).toHaveLength(6);
    // Its boundary first, plainly: gh's token is readable from inside its sandbox.
    expect(notes[0]).toBe(CODEX_BOUNDARY);
    expect(notes[0]).toMatch(/gh's token is readable from inside the sandbox/);
    expect(notes.join("\n")).toMatch(/question tool[\s\S]*no live stage[\s\S]*read off the screen[\s\S]*own .codex.*is never loaded[\s\S]*made by shogun-flow.s guard outside codex.s sandbox/);
    expect(section(setupView(input({ configIn: { agent: { kind: "claude" } } })), "agent").notes).toBeUndefined();
    expect(setupView(input({ configIn: { agent: { permissions: "ask" } } })).blockers).toEqual([]);
  });

  it("shows the first failing check with its fix, as a blocker", () => {
    const checks = [...CHECKS.slice(0, 5), { name: "tmux", ok: false, detail: "tmux is not installed", fix: "install it (macOS: brew install tmux)" }, { name: "claude", ok: false, detail: "claude is not installed" }];
    const v = setupView(input({ checks, configIn: { agent: { permissions: "auto" } } }));
    expect(section(v, "checks")).toMatchObject({ state: "failing", detail: "tmux: install it (macOS: brew install tmux)" });
    expect(v.blockers).toEqual([{ section: "checks", detail: "tmux: install it (macOS: brew install tmux)" }]);
  });

  it("shows an unprotected base branch as a warning that blocks nothing", () => {
    const warn: Check = { name: "branch protection", ok: true, warn: true, detail: "main isn't protected: an agent that got past the guard could push to it", fix: "on main, block force pushes: https://github.com/acme/widgets/settings/branches" };
    const v = setupView(input({ checks: [...CHECKS, warn], configIn: { agent: { permissions: "auto" } } }));
    expect(section(v, "checks")).toMatchObject({ state: "done", detail: "git, gh, tmux and claude are ready", warnings: [`${warn.detail}. ${warn.fix}`] });
    expect(v.blockers).toEqual([]);
    expect(section(setupView(input()), "checks").warnings).toBeUndefined();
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
    const fresh = setupView(input());
    expect(section(fresh, "phone")).toMatchObject({ state: "todo", optional: true, detail: "a push to your phone when a card blocks a run: set it up once, for every project" });
    expect(fresh.phone).toEqual({ machine: false, on: true, project: true });
    const on = { name: "phone (ntfy)", ok: true, detail: "on, through https://ntfy.sh" };
    const set = setupView(input({ phone: on, machinePhone: PHONE_SET }));
    expect(section(set, "phone")).toMatchObject({ state: "done", detail: "on, through https://ntfy.sh" });
    expect(set.phone).toEqual({ machine: true, on: true, project: true });
    const projectOff = setupView(input({ phone: on, machinePhone: PHONE_SET, configIn: { notify: { ntfy: { enabled: false } } } }));
    expect(section(projectOff, "phone")).toMatchObject({ state: "todo", detail: "your phone is set up, and this project's cards are turned off" });
    expect(projectOff.phone).toEqual({ machine: true, on: true, project: false });
    const machineOff = setupView(input({ phone: on, machinePhone: { ...PHONE_SET, on: false } }));
    expect(section(machineOff, "phone")).toMatchObject({ state: "todo", detail: "your phone is turned off for every project, on the machine's settings" });
    const broken = setupView(input({ phone: { name: "phone (ntfy)", ok: false, detail: "the topic is too short" }, configIn: { agent: { permissions: "auto" } } }));
    expect(section(broken, "phone")).toMatchObject({ state: "failing", detail: "the topic is too short" });
    expect(broken.blockers).toEqual([]);
  });

  it("previews what starting would do, leaving out issues that already have a run or carry a skip label", () => {
    const plan = { start: [issue("3"), issue("7"), issue("9")], waiting: [{ issue: issue("12"), reason: "the cap of 3 is reached" }, { issue: issue("2"), reason: "already has a run" }, { issue: issue("4"), reason: "labelled blocked" }], planning: ["9"], error: null };
    expect(setupView(input({ plan })).preview).toEqual({ builds: ["3", "7"], plans: ["9"], waiting: 1, error: null });
  });

  it("leaves out a planned issue with a run even when its reason names later blockers", () => {
    const plan = planDispatch({ mode: "live", cap: 1, ready: [], toPlan: [{ ...issue("2"), blockedBy: ["4"] }, issue("3")], live: ["2"] });
    expect(plan.waiting[0]!.reason).toBe("already has a run (then waits for #4)");
    expect(setupView(input({ plan: { ...plan, error: null } })).preview.waiting).toBe(1);
    expect(section(setupView(input({ plan: { ...plan, error: null } })), "issues").detail).toBe("1 queued to plan");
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

describe("what is chosen per machine", () => {
  it("asks how agents may act on a machine that has not chosen, with the shared config's answer as the suggestion", () => {
    const v = setupView(input({ configIn: { agent: { permissions: "auto" } }, permissions: null }));
    expect(section(v, "agent")).toMatchObject({ state: "todo", detail: "the shared config says prompts off: choose how agents may act on this machine" });
    expect(v.blockers).toEqual([{ section: "agent", detail: "the shared config says prompts off: choose how agents may act on this machine" }]);
  });

  it("leaves what runs outside the sandbox to the agent step's trust text, never a line of its own", () => {
    expect(section(setupView(input({ configIn: { agent: { permissions: "auto" } } })), "agent").lines).toBeUndefined();
    expect(section(setupView(input({ configIn: { agent: { permissions: "ask" } } })), "agent").lines).toBeUndefined();
  });

  it("says when the base branch is unprotected, and whether auto-merge was acknowledged here", () => {
    const bare: Check = { name: "branch protection", ok: true, warn: true, detail: "main isn't protected" };
    expect(setupView(input()).unprotected).toBeNull();
    expect(setupView(input({ checks: [...CHECKS, bare] })).unprotected).toEqual({ acknowledged: false });
    expect(setupView(input({ checks: [...CHECKS, bare], unprotectedAcknowledged: true })).unprotected).toEqual({ acknowledged: true });
  });

  it("asks whether to turn auto-merge on here when the shared config has it on", () => {
    expect(setupView(input({ configIn: { agent: { permissions: "auto" }, merge: { auto: true } }, autoMerge: false })).sharedAutoMerge).toBe(true);
    expect(setupView(input({ configIn: { agent: { permissions: "auto" }, merge: { auto: true } }, autoMerge: true })).sharedAutoMerge).toBe(false);
    expect(setupView(input({ configIn: { agent: { permissions: "auto" } } })).sharedAutoMerge).toBe(false);
  });

  it("reads a fresh home's choices as unmade, whatever the committed config says", () => {
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" }, merge: { auto: true } });
    expect(permissionsHere(db, "acme/widgets", config)).toBeNull();
    expect(autoMergeHere(db, "acme/widgets", config)).toBe(false);
    db.setSetting("acme/widgets:permissions", "ask");
    expect(permissionsHere(db, "acme/widgets", config)).toBe("ask");
    db.setSetting("acme/widgets:merge.auto", "on");
    expect(autoMergeHere(db, "acme/widgets", config)).toBe(true);
    // Turned on here, it still follows the shared config turning it off.
    expect(autoMergeHere(db, "acme/widgets", ConfigSchema.parse({ merge: { auto: false } }))).toBe(false);
  });

  it("keeps what the config says for a project that went live here before this was asked per machine", () => {
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" }, merge: { auto: true } });
    db.addEvent("acme/widgets", null, "owner", "mode", "went live");
    expect(permissionsHere(db, "acme/widgets", config)).toBe("auto");
    expect(autoMergeHere(db, "acme/widgets", config)).toBe(true);
    db.setSetting("acme/widgets:merge.auto", "off");
    expect(autoMergeHere(db, "acme/widgets", config)).toBe(false);
  });

  it("opens the local stack only where the config says so and it was turned on here, a project that went live before keeping nothing", () => {
    const db = new Db(":memory:");
    const off = ConfigSchema.parse({ agent: { permissions: "auto" } });
    const on = ConfigSchema.parse({ agent: { permissions: "auto", localStack: true } });
    // The config off: closed, whatever this machine said.
    expect(localStackHere(db, "acme/widgets", off)).toBe(false);
    // The config on, not confirmed here: closed, though the project went live before.
    expect(localStackHere(db, "acme/widgets", on)).toBe(false);
    db.addEvent("acme/widgets", null, "owner", "mode", "went live");
    expect(localStackHere(db, "acme/widgets", on)).toBe(false);
    expect(configHere(db, "acme/widgets", on).agent.localStack).toBe(false);
    // Confirmed here: open, and closed again with the shared config turning it off.
    db.setSetting("acme/widgets:localStack", "on");
    expect(localStackHere(db, "acme/widgets", on)).toBe(true);
    expect(configHere(db, "acme/widgets", on).agent.localStack).toBe(true);
    expect(localStackHere(db, "acme/widgets", off)).toBe(false);
    db.setSetting("acme/widgets:localStack", "off");
    expect(localStackHere(db, "acme/widgets", on)).toBe(false);
  });

  it("asks whether to open the local stack here when the shared config does, and says when it is open", () => {
    const shared = { agent: { permissions: "auto", localStack: true } };
    expect(setupView(input({ configIn: shared })).sharedLocalStack).toBe(true);
    expect(section(setupView(input({ configIn: shared })), "agent").detail).toBe("claude code, prompts off");
    const here = setupView(input({ configIn: shared, localStack: true }));
    expect(here.sharedLocalStack).toBe(false);
    expect(section(here, "agent").detail).toBe("claude code, prompts off, local stack open");
    expect(setupView(input()).sharedLocalStack).toBe(false);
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

  function setup(configIn: unknown = { agent: { permissions: "auto" } }, o: { fresh?: boolean; working?: string[]; probe?: { running(): boolean; now(project: string, force?: boolean): void } } = {}) {
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse(configIn);
    // This machine answered the question, unless it is a fresh home with a committed config.
    if (config.agent.permissions && !o.fresh) db.setSetting("acme/widgets:permissions", config.agent.permissions);
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
    const store = secretStore({}, home);
    let mode: Mode = "dry";
    const dispatched = { n: 0 };
    const opened = { n: 0 };
    const project: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker: { kind: config.tracker.kind, open: async () => void opened.n++, working: async () => o.working ?? [] } as unknown as Tracker,
      codeHost: { setup: async () => [] } as unknown as CodeHost,
      runs: { mergeLineView: () => [], parks: () => [] } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    const app = makeApi({
      token: "test-token",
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
      ...(o.probe ? { probe: o.probe } : {}),
    });
    const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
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

  it("shows the sandbox probe's verdict before Start, and asks first when it found a leak", async () => {
    const { db, get, post, p, mode } = setup({ agent: { permissions: "auto" } });
    expect(((await get(`${p}/setup`)).body as SetupView).probe).toEqual({ proven: false, failed: false, running: false, detail: "sandbox probe, not run yet: it runs at daemon start, in a short sandboxed session" });
    const at = Date.now() - 120_000;
    db.setSetting(PROBE_SETTING, JSON.stringify({ at, version: null, project: "acme/widgets", run: "eager", unsandboxed: false, checks: [{ key: "keychain", what: "gh's token in the keychain", open: true }] }));
    expect(((await get(`${p}/setup`)).body as SetupView).probe).toEqual({ proven: false, failed: true, running: false, detail: "sandbox probe, 2 min ago: open in the sandbox: gh's token in the keychain" });
    const refused = await post(`${p}/setup/start`);
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: `${SANDBOX_ASK} sandbox probe, 2 min ago: open in the sandbox: gh's token in the keychain`, ask: "sandbox" });
    expect(mode()).toBe("dry");
    expect((await post(`${p}/setup/start`, { sandbox: true })).status).toBe(200);
    expect(mode()).toBe("live");
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("started with the sandbox probe failing: sandbox probe, 2 min ago: open in the sandbox: gh's token in the keychain");

    db.setSetting(PROBE_SETTING, JSON.stringify({ at, version: null, project: "acme/widgets", run: "eager", unsandboxed: false, checks: [{ key: "keychain", what: "gh's token in the keychain", open: false }] }));
    expect(((await get(`${p}/setup`)).body as SetupView).probe).toEqual({ proven: true, failed: false, running: false, detail: "sandbox proven 2 min ago: keychain closed" });
  });

  it("probes again when the owner asks, once at a time, and says it runs meanwhile", async () => {
    let running = false;
    const asked: Array<[string, boolean | undefined]> = [];
    const { db, post, p } = setup({ agent: { permissions: "auto" } }, { probe: { running: () => running, now: (project, force) => void (asked.push([project, force]), (running = true)) } });
    const r = await post(`${p}/setup/probe`);
    expect(r.status).toBe(200);
    expect((r.body as SetupView).probe).toMatchObject({ running: true });
    expect(asked).toEqual([["acme/widgets", true]]);
    expect((await post(`${p}/setup/probe`)).status).toBe(200);
    expect(asked).toHaveLength(1);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toEqual(expect.arrayContaining(["asked for the sandbox probe again"]));
  });

  it("refuses to probe a project with no Claude Code session", async () => {
    const { post, p } = setup({ agent: { permissions: "auto", kind: "codex" } }, { probe: { running: () => false, now: () => {} } });
    expect((await post(`${p}/setup/probe`)).status).toBe(400);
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

  it("asks a fresh home how agents may act, though the committed config says, and starts once it is chosen here", async () => {
    const { db, get, post, p, mode } = setup({ agent: { permissions: "auto" } }, { fresh: true });
    const view = (await get(`${p}/setup`)).body as SetupView;
    expect(view.blockers).toEqual([{ section: "agent", detail: "the shared config says prompts off: choose how agents may act on this machine" }]);
    expect((await get(`${p}/state`)).body.settings.permissions).toBeNull();
    const config = (await get(`${p}/config`)).body;
    expect(config.config.agent.permissions).toBeUndefined();
    expect(config.shared).toEqual({ permissions: "auto", autoMerge: false, localStack: false });
    expect((await post(`${p}/setup/start`)).status).toBe(400);
    expect(mode()).toBe("dry");

    // Choosing the suggestion changes nothing in the file, and answers the question on this machine.
    expect((await post(`${p}/config`, { patch: { agent: { permissions: "auto" } } })).status).toBe(200);
    expect(db.setting("acme/widgets:permissions")).toBe("auto");
    expect((await get(`${p}/state`)).body.settings.permissions).toBe("auto");
    expect((await post(`${p}/setup/start`)).status).toBe(200);
    expect(mode()).toBe("live");
  });

  it("does not auto-merge on a fresh home until it is confirmed here", async () => {
    const { db, get, post, p } = setup({ agent: { permissions: "auto" }, merge: { auto: true } });
    expect(((await get(`${p}/setup`)).body as SetupView).sharedAutoMerge).toBe(true);
    expect((await get(`${p}/state`)).body.settings.autoMerge).toBe(false);
    expect((await post(`${p}/setup/start`)).status).toBe(200);
    // Started without confirming: off here, and a later pull of the shared config does not turn it on.
    expect(db.setting("acme/widgets:merge.auto")).toBe("off");
    expect((await get(`${p}/state`)).body.settings.autoMerge).toBe(false);

    const on = await post(`${p}/setup/auto-merge`, { on: true });
    expect(on.status).toBe(200);
    expect((on.body as SetupView).sharedAutoMerge).toBe(false);
    expect((await get(`${p}/state`)).body.settings.autoMerge).toBe(true);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("on this machine: auto-merge on");
  });

  it("does not open the local stack on a fresh home until it is turned on here, and proves the opened sandbox when it is", async () => {
    const asked: string[] = [];
    const { db, get, post, p } = setup({ agent: { permissions: "auto", localStack: true } }, { probe: { running: () => false, now: (project) => void asked.push(project) } });
    expect(((await get(`${p}/setup`)).body as SetupView).sharedLocalStack).toBe(true);
    const view = (await get(`${p}/config`)).body;
    expect(view.config.agent.localStack).toBe(false);
    expect(view.shared.localStack).toBe(true);
    // Started without it: still closed here, nothing is written for it.
    expect((await post(`${p}/setup/start`)).status).toBe(200);
    expect(localStackHere(db, "acme/widgets", ConfigSchema.parse({ agent: { localStack: true } }))).toBe(false);

    const on = await post(`${p}/setup/local-stack`, { on: true });
    expect(on.status).toBe(200);
    expect((on.body as SetupView).sharedLocalStack).toBe(false);
    expect(db.setting("acme/widgets:localStack")).toBe("on");
    expect((await get(`${p}/config`)).body.config.agent.localStack).toBe(true);
    expect(db.events(10, "acme/widgets").map((e) => [e.actor, e.type, e.summary])).toContainEqual(["owner", "settings", "on this machine: local stack on"]);
    expect(asked).toContain("acme/widgets");
  });

  it("opens the local stack from settings on this machine, and closes it, the file following", async () => {
    const { db, get, post, p } = setup();
    // The setup page cannot open what the shared config keeps closed.
    expect((await post(`${p}/setup/local-stack`, { on: true })).status).toBe(400);
    expect(db.setting("acme/widgets:localStack")).toBeNull();
    expect((await post(`${p}/config`, { patch: { agent: { localStack: true } } })).status).toBe(200);
    expect(db.setting("acme/widgets:localStack")).toBe("on");
    expect((await get(`${p}/config`)).body.config.agent.localStack).toBe(true);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toEqual(expect.arrayContaining(["on this machine: local stack on", "agent.localStack=true"]));
    expect((await post(`${p}/config`, { patch: { agent: { localStack: false } } })).status).toBe(200);
    expect(db.setting("acme/widgets:localStack")).toBe("off");
    expect((await get(`${p}/config`)).body.config.agent.localStack).toBe(false);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("on this machine: local stack off");
  });

  it("turns auto-merge on with no branch protection only once the owner says yes", async () => {
    vi.mocked(runChecks).mockResolvedValue([...CHECKS, { name: "branch protection", ok: true, warn: true, detail: "main isn't protected" }]);
    const { db, get, post, p } = setup({ agent: { permissions: "auto" }, merge: { auto: true } });
    const asked = await post(`${p}/setup/auto-merge`, { on: true });
    expect(asked).toEqual({ status: 400, body: { error: "auto-merge with no branch protection: the guard is all that keeps an agent off main. Turn it on anyway?", ask: "unprotected" } });
    expect((await get(`${p}/state`)).body.settings.autoMerge).toBe(false);
    const on = await post(`${p}/setup/auto-merge`, { on: true, unprotected: true });
    expect(on.status).toBe(200);
    expect((on.body as SetupView).unprotected).toEqual({ acknowledged: true });
    expect(db.setting("acme/widgets:merge.unprotected")).toBe("yes");
    expect((await get(`${p}/state`)).body.settings.autoMerge).toBe(true);
    expect((await get(`${p}/config`)).body.unprotectedAcknowledged).toBe(true);
    // Once said, settings asks no more.
    expect((await post(`${p}/config`, { patch: { merge: { auto: false } } })).status).toBe(200);
    expect((await post(`${p}/config`, { patch: { merge: { auto: true } } })).status).toBe(200);
  });

  it("asks in settings too, before anything is written", async () => {
    vi.mocked(runChecks).mockResolvedValue([...CHECKS, { name: "branch protection", ok: true, warn: true, detail: "branch protection isn't available for a private repository on this GitHub plan" }]);
    const { db, get, post, p } = setup({ agent: { permissions: "auto" } });
    const asked = await post(`${p}/config`, { patch: { merge: { auto: true }, agent: { permissions: "ask" } } });
    expect(asked.status).toBe(400);
    expect(asked.body.ask).toBe("unprotected");
    expect(db.setting("acme/widgets:permissions")).toBe("auto");
    expect((await get(`${p}/config`)).body.config.merge.auto).toBe(false);
    expect((await post(`${p}/config`, { patch: { merge: { auto: true } }, unprotected: true })).status).toBe(200);
    expect((await get(`${p}/config`)).body.config.merge.auto).toBe(true);
    expect(db.events(10, "acme/widgets").map((e) => e.summary)).toContain("on this machine: auto-merge with no branch protection, the owner said yes");
  });

  it("lets the owner say yes to auto-merge already on with no branch protection, from before it was asked", async () => {
    vi.mocked(runChecks).mockResolvedValue([...CHECKS, { name: "branch protection", ok: true, warn: true, detail: "main isn't protected" }]);
    const { db, get, post, p } = setup({ agent: { permissions: "auto" }, merge: { auto: true } });
    db.setSetting("acme/widgets:merge.auto", "on");
    expect(((await get(`${p}/setup`)).body as SetupView).unprotected).toEqual({ acknowledged: false });
    expect((await get(`${p}/config`)).body.unprotectedAcknowledged).toBe(false);
    const said = await post(`${p}/setup/unprotected`);
    expect(said.status).toBe(200);
    expect((said.body as SetupView).unprotected).toEqual({ acknowledged: true });
    expect(db.setting("acme/widgets:merge.unprotected")).toBe("yes");
    expect(db.setting("acme/widgets:merge.auto")).toBe("on");
    expect((await get(`${p}/config`)).body.unprotectedAcknowledged).toBe(true);
    // Said once: a second click writes no second event.
    await post(`${p}/setup/unprotected`);
    expect(db.events(20, "acme/widgets").filter((e) => e.summary === "on this machine: auto-merge with no branch protection, the owner said yes")).toHaveLength(1);
  });

  it("asks nothing extra when the base branch is protected", async () => {
    vi.mocked(runChecks).mockResolvedValue([...CHECKS, { name: "branch protection", ok: true, detail: "main requires a pull request and refuses force pushes" }]);
    const { db, post, p } = setup({ agent: { permissions: "auto" } });
    expect((await post(`${p}/config`, { patch: { merge: { auto: true } } })).status).toBe(200);
    expect(db.setting("acme/widgets:merge.unprotected")).toBeNull();
  });

  it("refuses to go live on a project another daemon works", async () => {
    const { db, post, p, mode } = setup(undefined, { working: ["7", "9"] });
    db.insertRun({ id: "aaaa0009", project: "acme/widgets", issue: "9", title: "issue 9", url: "https://example.com/acme/widgets/issues/9", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null, branch: "b", workdir: "/tmp/w", session: "s", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: 1, ended_at: null, last_event_at: 1, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null });
    const refused = await post(`${p}/setup/start`);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("another shogun-flow is working acme/widgets: #7 carries shogun:working and no run on this machine took it. one machine should run a repository: stop the other daemon, or take shogun:working off when it is left over");
    expect(mode()).toBe("dry");
    expect(db.setting("acme/widgets:started")).toBeNull();
    expect(db.events(10, "acme/widgets").map((e) => e.type)).toContain("setup.refused");

    db.setSetting("acme/widgets:started", "yes");
    expect((await post(`${p}/mode`, { mode: "live" })).status).toBe(400);
    expect(mode()).toBe("dry");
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
