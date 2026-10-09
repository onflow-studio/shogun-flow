import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, shipped as written
import { hrRefusal } from "../bin/shogun-guard.mjs";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { checkRole, HR_IDLE_END_MS, HrChat, settingPatch, type HrView } from "../src/core/hr.ts";
import { loadRoles, parseRole, rolesAt } from "../src/core/roles.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { homePaths, loadHome, saveHome } from "../src/home.ts";
import { BUILT_IN_ROLES, HR_PROMPT, repoPaths } from "../src/paths.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const P = "acme/widgets";
const KEY = "lin_api_sample_9f3c2e71";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-hr-"));

const SECURITY = `---
name: security-reviewer
on: after-build
title: Security reviewer
description: Reads a green pull request for security problems.
---

Read pull request #{{pr}} of {{repo}} for security problems. End with REVIEW OK or REVIEW CHANGES: <one sentence>.
`;

describe("HR's guard", () => {
  it("lets shogun-hr through, alone, with plain arguments or a quoted heredoc", () => {
    for (const ok of ["shogun-hr settings", "shogun-hr set agent.model opus", `shogun-hr set tracker.skipLabels '["on hold","wip"]'`, "shogun-hr set agent.model null", `shogun-hr role security-reviewer <<'EOF'\n---\nname: x\n---\nnothing $(here) runs\nEOF`]) {
      expect(hrRefusal(ok)).toBeNull();
    }
  });

  it("refuses anything else", () => {
    for (const bad of [
      "ls",
      "cat shogun.config.json",
      "shogun-hr settings; ls",
      "shogun-hr settings && cat .env",
      "shogun-hr settings | cat",
      "shogun-hr settings\nls",
      "shogun-hr set a $(id)",
      'shogun-hr set a "$HOME"',
      "shogun-hr role x <<EOF\n$(id)\nEOF",
      "shogun-hr role x <<'EOF'\nhi\nEOF\nrm -rf .\nEOF",
      "env shogun-hr settings",
    ]) {
      expect(hrRefusal(bad), bad).toMatch(/shogun-hr and nothing else/);
    }
  });
});

describe("a role HR writes", () => {
  const roles = loadRoles(BUILT_IN_ROLES, "/nowhere");

  it("is taken when it is valid, and runs where it says", () => {
    const r = checkRole("security-reviewer", SECURITY, roles, ["claude", "codex"]);
    expect("role" in r && r.role.trigger).toEqual({ kind: "place", place: "after-build" });
  });

  it("is refused with why when it is not", () => {
    const err = (name: string, content: string) => {
      const r = checkRole(name, content, roles, ["claude", "codex"]);
      return "error" in r ? r.error : null;
    };
    expect(err("Security", SECURITY)).toMatch(/not a role name/);
    expect(err("security-reviewer", "no frontmatter")).toMatch(/frontmatter/);
    expect(err("other", SECURITY)).toMatch(/must agree/);
    expect(err("security-reviewer", SECURITY.replace("after-build", "after-lunch"))).toMatch(/not a trigger/);
    expect(err("security-reviewer", SECURITY.replace("on: after-build\n", ""))).toMatch(/says when the role runs/);
    expect(err("security-reviewer", SECURITY.replace("on: after-build", "on: build"))).toMatch(/builder's place/);
    expect(err("security-reviewer", SECURITY.replace("on: after-build", "on: after-build\nagent: gemini"))).toMatch(/not an agent/);
    // Replacing the builder keeps its place.
    expect(err("builder", SECURITY.replace("security-reviewer", "builder").replace("after-build", "build"))).toBeNull();
  });

  it("makes a setting's patch from its dotted key", () => {
    expect(settingPatch("agent.model", "haiku")).toEqual({ agent: { model: "haiku" } });
    expect(() => settingPatch("agent..model", 1)).toThrow(/not a setting/);
  });
});

class FakeSessions implements Sessions {
  alive = new Map<string, { dead: boolean; exitStatus: number | null }>();
  sent: string[] = [];
  started: Array<{ name: string; cwd: string; script: string }> = [];
  start = async (name: string, cwd: string, script: string) => {
    this.started.push({ name, cwd, script });
    this.alive.set(name, { dead: false, exitStatus: null });
  };
  list = async () => this.alive;
  capture = async () => "";
  sendText = async (_: string, text: string) => void this.sent.push(`text:${text}`);
  sendKeys = async (_: string, keys: string[]) => void this.sent.push(`keys:${keys.join(",")}`);
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

function setup() {
  const home = tmp();
  const repo = tmp();
  const db = new Db(":memory:");
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  saveConfig(repo, config);
  saveHome({ maxAgents: 3, port: 4700, projects: [repo] }, home);
  const store = secretStore({}, home);
  store.set("LINEAR_API_KEY", KEY);
  const sessions = new FakeSessions();
  const paths = repoPaths(repo);
  const roles = () => loadRoles(BUILT_IN_ROLES, paths.roles);
  const hr = new HrChat({
    db,
    project: P,
    repo,
    dataDir: paths.data,
    agent: () => new ClaudeAgent(),
    model: () => config.agent.model,
    sessions,
    prompt: () => readFileSync(HR_PROMPT, "utf8"),
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    hrCommand: "node shogun-hr.mjs",
    env: (id) => ({ SHOGUN_RUN_ID: id, SHOGUN_PORT_FILE: homePaths(home).port }),
    unreadable: () => ["/secret/env-file"],
    changed: () => {},
  });
  const project: Served = {
    project: P,
    repo,
    baseBranch: "main",
    config,
    tracker: { kind: "github", setup: async () => [] } as unknown as Tracker,
    codeHost: { setup: async () => [] } as unknown as CodeHost,
    runs: {} as RunManager,
    roles,
    rolesDir: paths.roles,
    phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
    plan: null,
    hr,
  };
  const app = makeApi({
    token: "test-token",
    db,
    sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "dry",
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
  const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
  const get = (path: string) => app.request(path, { headers: host });
  const post = (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) });
  const p = `/api/p/${encodeURIComponent(P)}`;
  const hrId = () => JSON.parse(db.setting(`${P}:hr`)!).id as string;
  return { repo, db, sessions, project, get, post, p, hrId, paths };
}

describe("the HR chat", () => {
  it("starts a session on the repository that only reads and runs nothing but shogun-hr", async () => {
    const { post, p, sessions, repo, hrId, paths } = setup();
    const r = await post(`${p}/hr`, { text: "add a security reviewer after the builder" });
    expect(r.status).toBe(200);
    expect(sessions.started).toHaveLength(1);
    expect(sessions.started[0]!.cwd).toBe(repo);
    const dir = join(paths.data, "hr", hrId());
    const script = readFileSync(join(dir, "launch.sh"), "utf8");
    expect(script).toContain("SHOGUN_HR='1'");
    expect(script).toContain("--disallowedTools=");
    expect(script).not.toContain(KEY);
    const settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as { permissions: { deny: string[] } };
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Edit", "Write", "Read(//secret/env-file)"]));
    expect(readFileSync(join(dir, "prompt.txt"), "utf8")).toMatch(/You are HR for acme\/widgets[\s\S]*add a security reviewer after the builder\n$/);
    expect(readFileSync(join(dir, "bin", "shogun-hr"), "utf8")).toContain("node shogun-hr.mjs");
    // A second message goes to the same session as text.
    await post(`${p}/hr`, { text: "and make it quick" });
    expect(sessions.started).toHaveLength(1);
    expect(sessions.sent).toEqual(["text:and make it quick"]);
  });

  it("shows HR's questions in the chat and answers them there, not in the inbox", async () => {
    const { post, get, p, sessions, hrId, db } = setup();
    await post(`${p}/hr`, { text: "run the planner every hour" });
    const id = hrId();
    await post(`/api/hooks/${id}/PreToolUse`, { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "replace the planner or add a second one?", options: [{ label: "replace it (Recommended)" }, { label: "add one" }] }] } });
    let view = (await (await get(`${p}/hr`)).json()) as HrView;
    expect(view.status).toBe("waiting");
    const ask = view.messages.find((m) => m.who === "ask")!;
    expect(ask).toMatchObject({ status: "open", choices: [{ label: "replace it (Recommended)" }, { label: "add one" }] });
    expect(db.openCards(undefined, P)).toEqual([]);
    view = (await (await post(`${p}/hr/answer`, { message: ask.id, option: 1 })).json()) as HrView;
    expect(sessions.sent).toEqual(["keys:Down,Enter"]);
    expect(view.messages.at(-1)).toMatchObject({ who: "owner", text: "add one" });
    await post(`/api/hooks/${id}/Stop`, { last_assistant_message: "Added a planner that runs every hour." });
    view = (await (await get(`${p}/hr`)).json()) as HrView;
    expect(view.status).toBe("idle");
    expect(view.messages.at(-1)).toMatchObject({ who: "hr", text: "Added a planner that runs every hour." });
  });

  it("writes a valid after-build role that the team shows and that runs on the next green pull request", async () => {
    const { post, get, p, hrId, db, project, paths } = setup();
    await post(`${p}/hr`, { text: "add a security reviewer after the builder" });
    const bad = await post(`/api/hr/${hrId()}/roles/security-reviewer`, { content: SECURITY.replace("after-build", "after-lunch") });
    expect(bad.status).toBe(400);
    expect(existsSync(join(paths.roles, "security-reviewer.md"))).toBe(false);
    const r = await post(`/api/hr/${hrId()}/roles/security-reviewer`, { content: SECURITY });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { message: string }).message).toMatch(/added \.shogun\/roles\/security-reviewer\.md.*uncommitted/);
    expect(readFileSync(join(paths.roles, "security-reviewer.md"), "utf8")).toBe(SECURITY);
    expect(rolesAt(project.roles(), "after-build").map((x) => x.name)).toEqual(["reviewer", "security-reviewer"]);
    const team = (await (await get(`${p}/team`)).json()) as { groups: Array<{ roles: Array<{ name: string }> }> };
    expect(team.groups.flatMap((g) => g.roles.map((x) => x.name))).toContain("security-reviewer");
    expect(db.events(10, P).map((e) => [e.actor, e.summary])).toContainEqual(["hr", "HR added role security-reviewer (after-build) · .shogun/roles/security-reviewer.md, left uncommitted"]);
    const view = (await (await get(`${p}/hr`)).json()) as HrView;
    expect(view.messages.at(-1)).toMatchObject({ who: "change" });
    // Taken off again, it is gone from the team.
    expect((await post(`/api/hr/${hrId()}/roles/security-reviewer/remove`)).status).toBe(200);
    expect(project.roles().some((x) => x.name === "security-reviewer")).toBe(false);
    expect((await post(`/api/hr/${hrId()}/roles/builder/remove`)).status).toBe(400);
  });

  it("changes a setting through the board's checks: the config file and the settings agree", async () => {
    const { post, get, p, hrId, repo, db } = setup();
    await post(`${p}/hr`, { text: "use a cheaper model" });
    const r = await post(`/api/hr/${hrId()}/settings`, { key: "agent.model", value: "haiku" });
    expect(r.status).toBe(200);
    expect(JSON.parse(readFileSync(join(repo, "shogun.config.json"), "utf8")).agent.model).toBe("haiku");
    expect(((await (await get(`${p}/config`)).json()) as { config: { agent: { model: string } } }).config.agent.model).toBe("haiku");
    expect(db.events(10, P).map((e) => [e.actor, e.summary])).toContainEqual(["hr", 'HR changed agent.model="haiku"']);
    const refused = await post(`/api/hr/${hrId()}/settings`, { key: "dispatch.maxAgents", value: 99 });
    expect(refused.status).toBe(400);
    expect(JSON.parse(readFileSync(join(repo, "shogun.config.json"), "utf8")).dispatch.maxAgents).toBe(3);
  });

  it("never gives HR a secret's value, and answers only its own session", async () => {
    const { post, get, p, hrId } = setup();
    await post(`${p}/hr`, { text: "what is the Linear key?" });
    const r = await get(`/api/hr/${hrId()}/settings`);
    const text = await r.text();
    expect(r.status).toBe(200);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(KEY.slice(-4));
    expect(JSON.parse(text).secrets).toContainEqual(expect.objectContaining({ name: "LINEAR_API_KEY", set: true }));
    expect((await get("/api/hr/hr-000000000000/settings")).status).toBe(404);
    // The prompt tells HR to refuse.
    expect(readFileSync(HR_PROMPT, "utf8")).toMatch(/Never reveal a secret's value/);
  });

  it("ends the conversation, and the next message starts a new session told what was said", async () => {
    const { post, p, sessions, hrId, paths } = setup();
    await post(`${p}/hr`, { text: "add a security reviewer" });
    const first = hrId();
    await post(`/api/hooks/${first}/Stop`, { last_assistant_message: "Done." });
    await post(`${p}/hr/end`);
    expect(sessions.alive.size).toBe(0);
    await post(`${p}/hr`, { text: "now run it on codex" });
    expect(hrId()).not.toBe(first);
    expect(readFileSync(join(paths.data, "hr", hrId(), "prompt.txt"), "utf8")).toMatch(/owner: add a security reviewer\n\nhr: Done\.[\s\S]*now run it on codex/);
    // The old session's hooks are not heard any more.
    await post(`/api/hooks/${first}/Stop`, { last_assistant_message: "late" });
  });

  it("ends a session idle for an hour on its own; the conversation stays and a new message starts again", async () => {
    const { post, get, p, sessions, hrId, db, project } = setup();
    await post(`${p}/hr`, { text: "add a security reviewer" });
    const first = hrId();
    expect(((await (await get(`${p}/hr`)).json()) as HrView).quietSince).toBeNull();
    await post(`/api/hooks/${first}/Stop`, { last_assistant_message: "Done." });
    const view = (await (await get(`${p}/hr`)).json()) as HrView;
    expect(view.status).toBe("idle");
    const since = view.quietSince!;
    expect(since).toBeGreaterThan(0);
    expect(await project.hr!.endIfIdle(since + HR_IDLE_END_MS - 1)).toBe(false);
    expect(sessions.alive.size).toBe(1);
    expect(await project.hr!.endIfIdle(since + HR_IDLE_END_MS)).toBe(true);
    expect(sessions.alive.size).toBe(0);
    const after = (await (await get(`${p}/hr`)).json()) as HrView;
    expect(after.status).toBe("ended");
    expect(after.quietSince).toBeNull();
    expect(after.messages.map((m) => m.text)).toContain("Done.");
    expect(db.activity([P]).events.map((e) => e.type)).toContain("hr.idle-end");
    await post(`${p}/hr`, { text: "now run it on codex" });
    expect(hrId()).not.toBe(first);
  });

  it("never ends a session at work", async () => {
    const { post, p, sessions, project } = setup();
    await post(`${p}/hr`, { text: "add a security reviewer" });
    expect(await project.hr!.endIfIdle(Date.now() + 10 * HR_IDLE_END_MS)).toBe(false);
    expect(sessions.alive.size).toBe(1);
  });
});

it("parses the built-in roles' file of the same kind HR writes", () => {
  expect(parseRole("security-reviewer.md", SECURITY, "repository").error).toBeNull();
});
