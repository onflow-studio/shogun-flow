import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, shipped as written
import { refusal } from "../bin/shogun-guard.mjs";
import { parseEnv, readEnvFile } from "../bin/shogun-env.mjs";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { envFileLaunch, envFilePath, envFileView } from "../src/envfile.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "shogun-env-"));

/** A private environment file, outside any repository. */
function envFile(text: string, mode = 0o600): string {
  const file = join(tmp(), "agent.env");
  writeFileSync(file, text);
  chmodSync(file, mode);
  return file;
}

describe("an environment file", () => {
  it("reads KEY=value lines, comments and quotes", () => {
    const { vars, errors } = parseEnv(
      ["# the agent's own profile", "AWS_PROFILE=widgets-agent", "export REGION = eu-west-1 # where", `GREETING="two words # kept"`, "SINGLE='no $expansion\\n'", 'ESCAPED="a\\nb"', "EMPTY=", ""].join("\n"),
    );
    expect(errors).toEqual([]);
    expect(Object.fromEntries(vars)).toEqual({ AWS_PROFILE: "widgets-agent", REGION: "eu-west-1", GREETING: "two words # kept", SINGLE: "no $expansion\\n", ESCAPED: "a\nb", EMPTY: "" });
  });

  it("says which lines it cannot read, never their values", () => {
    const { errors } = parseEnv('OK=1\nnot a line\n9LIVES=x\nTOKEN="sample-secret-value\n');
    expect(errors).toEqual(["line 2: not a KEY=value line", 'line 3: "9LIVES" is not a variable name', "line 4: the quote around TOKEN's value is not closed"]);
    expect(errors.join(" ")).not.toContain("sample-secret-value");
  });

  it("is refused when others can read it, or when it is missing", () => {
    const file = envFile("TOKEN=sample-secret-value\n", 0o644);
    expect(() => readEnvFile(file)).toThrow(`can be read by others (mode 644): run chmod 600 ${file}, then retry`);
    expect(() => readEnvFile(join(tmp(), "none.env"))).toThrow("does not exist");
  });

  it("never sets shogun-flow's own variables or a session marker", () => {
    const file = envFile("SHOGUN_PROJECT=other/repo\nCLAUDECODE=1\nAWS_PROFILE=widgets-agent\n");
    expect(readEnvFile(file, ["CLAUDECODE"])).toEqual({ vars: { AWS_PROFILE: "widgets-agent" }, ignored: ["SHOGUN_PROJECT", "CLAUDECODE"] });
  });

  it("takes ~ as the home directory and must stay outside the repository", () => {
    expect(envFilePath("~/.config/acme/widgets.env", "/repo", "/home/sample")).toBe("/home/sample/.config/acme/widgets.env");
    const repo = tmp();
    writeFileSync(join(repo, "agent.env"), "A=1\n", { mode: 0o600 });
    expect(envFileView("agent.env", repo)?.error).toMatch(/is inside the repository/);
  });

  it("is shown by its path and names only", () => {
    const repo = tmp();
    const file = envFile("AWS_PROFILE=widgets-agent\nTOKEN=sample-secret-value\nSHOGUN_RUN_ID=x\n");
    const view = envFileView(file, repo);
    expect(view).toEqual({ path: file, file, names: ["AWS_PROFILE", "TOKEN"], ignored: ["SHOGUN_RUN_ID"], error: null });
    expect(JSON.stringify(view)).not.toContain("sample-secret-value");
  });
});

describe("the guard", () => {
  it("refuses commands that name the environment file", () => {
    const file = join(tmpdir(), "acme", "widgets.env");
    for (const cmd of [`cat ${file}`, "cd /somewhere && cat widgets.env", `source '${file}'`, "node bin/shogun-env.mjs x"]) expect(refusal(cmd, "main", false, file), cmd).toMatch(/refused/);
    for (const cmd of ["cat widgets.env.example", "pnpm test"]) expect(refusal(cmd, "main", false, file), cmd).toBeNull();
  });
});

const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };

/** A project's run manager whose sessions are started by running their launch script for real, against a fake agent CLI. */
function project(slug: string, envFilePath: string | null) {
  const repo = tmp();
  const db = new Db(":memory:");
  const scripts: string[] = [];
  const tracker = { kind: "fake", claim: async () => {}, release: async () => {} } as unknown as Tracker & CodeHost;
  const workspace = { kind: "fake", prepare: async () => repo, head: async () => null, release: async () => "removed" } as unknown as Workspace;
  const sessions = { start: async (_: string, __: string, script: string) => void scripts.push(script), list: async () => new Map(), kill: async () => {} } as unknown as Sessions;
  const runs = new RunManager({
    db,
    project: slug,
    baseBranch: "main",
    dataDir: tmp(),
    tracker,
    codeHost: tracker,
    workspace,
    agent: new ClaudeAgent(),
    agents: { codex: new CodexAgent() },
    sessions,
    notifiers: [],
    roles: () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}", "built-in")],
    settings: () => ({ permissions: "auto", model: null, review: false, ciFixer: false, merge: { auto: false, method: "squash" } }),
    mayStart: () => true,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    envFile: () => envFileLaunch(envFilePath, repo),
    env: (id) => ({ SHOGUN_RUN_ID: id, SHOGUN_PROJECT: slug }),
    changed: () => {},
    cleanupDelayMs: 60_000,
  });
  return { db, runs, scripts };
}

/** Runs a launch script with a `claude` on PATH that prints the environment it was started with. */
function sessionEnv(script: string): Record<string, string> {
  const bin = tmp();
  writeFileSync(join(bin, "claude"), '#!/bin/sh\nenv\n', { mode: 0o755 });
  const r = spawnSync("bash", [script], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME ?? "", CLAUDECODE: "1" }, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return Object.fromEntries(r.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

describe("sessions of two projects on one daemon", () => {
  it("start with their own project's variables only", async () => {
    const widgets = project("acme/widgets", envFile("AWS_PROFILE=widgets-agent\nCLAUDE_CONFIG_DIR=~/.claude-widgets\nSHOGUN_PROJECT=acme/gadgets\nCLAUDECODE=1\n"));
    const gadgets = project("acme/gadgets", envFile("AWS_PROFILE=gadgets-agent\nGADGETS_ONLY=yes\n"));
    const plain = project("acme/plain", null);
    for (const p of [widgets, gadgets, plain]) await p.runs.start(ISSUE, "owner");

    const w = sessionEnv(widgets.scripts[0]!);
    const g = sessionEnv(gadgets.scripts[0]!);
    const n = sessionEnv(plain.scripts[0]!);
    expect(w).toMatchObject({ AWS_PROFILE: "widgets-agent", CLAUDE_CONFIG_DIR: "~/.claude-widgets", SHOGUN_PROJECT: "acme/widgets" });
    expect(w.GADGETS_ONLY).toBeUndefined();
    expect(w.CLAUDECODE).toBeUndefined();
    expect(g).toMatchObject({ AWS_PROFILE: "gadgets-agent", GADGETS_ONLY: "yes", SHOGUN_PROJECT: "acme/gadgets" });
    expect(n.AWS_PROFILE).toBeUndefined();
    expect(n.SHOGUN_ENV_FILE).toBeUndefined();

    // The values are read when the session starts: none is written into the run's directory.
    const script = readFileSync(widgets.scripts[0]!, "utf8");
    expect(script).not.toContain("widgets-agent");
    expect(script).toContain("SHOGUN_ENV_FILE=");
    const settings = readFileSync(join(widgets.scripts[0]!, "..", "settings.json"), "utf8");
    expect(settings).toContain(`Read(/${w.SHOGUN_ENV_FILE}`);
  });

  it("does not start with a file others can read, and says what to do without a value", async () => {
    const file = envFile("TOKEN=sample-secret-value\n", 0o644);
    const p = project("acme/widgets", file);
    await expect(p.runs.start(ISSUE, "owner")).rejects.toThrow(`run chmod 600 ${file}`);
    const [card] = p.db.openCards();
    expect(card?.question).toMatch(/the session did not start: .* can be read by others/);
    expect(JSON.stringify([p.db.openCards(), p.db.events(100, "acme/widgets")])).not.toContain("sample-secret-value");
  });
});

describe("the board", () => {
  it("shows the file's path and names, never a value, and saves the path", async () => {
    const home = tmp();
    const repo = tmp();
    mkdirSync(join(repo, ".shogun"), { recursive: true });
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo] }, home);
    const store = secretStore({}, home);
    const served: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker: { kind: "github", setup: async () => {} } as unknown as Tracker,
      codeHost: { setup: async () => {} } as unknown as CodeHost,
      runs: {} as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    const app = makeApi({
      db,
      sessions: { capture: async () => "", attachCommand: () => "" } as unknown as Sessions,
      projects: () => [served],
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
    const headers = { host: "127.0.0.1:4700", "content-type": "application/json" };
    const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
    const file = envFile("AWS_PROFILE=widgets-agent\nTOKEN=sample-secret-value\n");

    expect(((await (await app.request(`${p}/config`, { headers })).json()) as { envFile: unknown }).envFile).toBeNull();
    const saved = await app.request(`${p}/config`, { method: "POST", headers, body: JSON.stringify({ patch: { agent: { envFile: file } } }) });
    const body = await saved.text();
    expect(saved.status).toBe(200);
    expect(JSON.parse(body).envFile).toMatchObject({ path: file, names: ["AWS_PROFILE", "TOKEN"], error: null });
    expect(JSON.parse(readFileSync(join(repo, "shogun.config.json"), "utf8")).agent.envFile).toBe(file);
    const answers = [body, await (await app.request(`${p}/config`, { headers })).text(), await (await app.request(`${p}/activity`, { headers })).text()];
    for (const a of answers) expect(a).not.toContain("sample-secret-value");
  });
});
