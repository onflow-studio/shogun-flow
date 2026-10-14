import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, shipped as written
import { refusal } from "../bin/shogun-guard.mjs";
import { parseEnv, readEnvFile } from "../bin/shogun-env.mjs";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { Phone } from "../src/adapters/ntfy.ts";
import { runChecks } from "../src/checks.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { envFileLaunch, envFilePath, envFileView, tildePath } from "../src/envfile.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import type { EnvChange } from "../src/web/api.ts";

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
    expect(readEnvFile(file, ["CLAUDECODE"])).toEqual({ vars: { AWS_PROFILE: "widgets-agent" }, ignored: ["SHOGUN_PROJECT", "CLAUDECODE"], logins: [] });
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
    expect(view).toEqual({ path: file, file, names: ["AWS_PROFILE", "TOKEN"], ignored: ["SHOGUN_RUN_ID"], logins: [], error: null });
    expect(JSON.stringify(view)).not.toContain("sample-secret-value");
  });
});

describe("a GitHub login in the environment file", () => {
  const LOGIN_FILE = "AWS_PROFILE=widgets-agent\nGH_TOKEN=sample-gh-token\nGITHUB_TOKEN=sample-github-token\nGIT_SSH_COMMAND=ssh -i ~/.ssh/sample\n";

  it("is never taken from it, and is named, never shown", () => {
    const file = envFile(LOGIN_FILE);
    expect(readEnvFile(file)).toEqual({ vars: { AWS_PROFILE: "widgets-agent" }, ignored: [], logins: ["GH_TOKEN", "GITHUB_TOKEN", "GIT_SSH_COMMAND"] });
    const view = envFileView(file, tmp());
    expect(view).toMatchObject({ names: ["AWS_PROFILE"], logins: ["GH_TOKEN", "GITHUB_TOKEN", "GIT_SSH_COMMAND"], error: null });
    expect(JSON.stringify(view)).not.toMatch(/sample-gh-token|sample-github-token/);
  });

  it("warns on setup's checks and doctor", async () => {
    const file = envFile(LOGIN_FILE);
    const config = ConfigSchema.parse({ agent: { permissions: "auto", envFile: file } });
    const run = async () => ({ code: 1, stdout: "", stderr: "" });
    const checks = await runChecks(tmp(), ["claude"], config, { get: () => undefined } as never, "darwin", run);
    const check = checks.find((c) => c.name === "environment file");
    expect(check).toMatchObject({ ok: true, warn: true, detail: "GH_TOKEN, GITHUB_TOKEN, GIT_SSH_COMMAND in the environment file would give agents your GitHub login inside the sandbox; they're not passed to sessions" });
    expect(JSON.stringify(checks)).not.toMatch(/sample-gh-token|sample-github-token/);
  });

  it("does not reach a session, and the run's events say so", async () => {
    const p = project("acme/widgets", envFile(LOGIN_FILE));
    await p.runs.start(ISSUE, "owner");
    const env = sessionEnv(p.scripts[0]!);
    expect(env.AWS_PROFILE).toBe("widgets-agent");
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GIT_SSH_COMMAND"]) expect(env[name], name).toBeUndefined();
    const events = p.db.events(100, "acme/widgets");
    expect(events.find((e) => e.type === "env.logins-dropped")?.summary).toBe("not passed to the session: GH_TOKEN, GITHUB_TOKEN, GIT_SSH_COMMAND, a GitHub login inside the sandbox");
    expect(JSON.stringify(events)).not.toMatch(/sample-gh-token|sample-github-token/);
  });
});

describe("the guard", () => {
  it("refuses commands that name the environment file", () => {
    const file = join(tmpdir(), "acme", "widgets.env");
    for (const cmd of [`cat ${file}`, "cd /somewhere && cat widgets.env", `source '${file}'`, "node bin/shogun-env.mjs x"]) expect(refusal(cmd, { baseBranch: "main", envFile: file }), cmd).toMatch(/refused/);
    for (const cmd of ["cat widgets.env.example", "pnpm test"]) expect(refusal(cmd, { baseBranch: "main", envFile: file }), cmd).toBeNull();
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
    settings: () => ({ permissions: "auto", model: null, off: ["reviewer", "ci-fixer"], merge: { auto: false, method: "squash" } }),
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

/** The API over one project, `acme/widgets`, with its own repository and daemon home. */
function board() {
  const home = tmp();
  const repo = tmp();
  mkdirSync(join(repo, ".shogun"), { recursive: true });
  const db = new Db(":memory:");
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  saveConfig(repo, config);
  saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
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
  let changes = 0;
  const app = makeApi({
    token: "test-token",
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
    homeDir: home,
    reserve: async () => {},
    secrets: store,
    dispatch: async () => {},
    reload: async () => {},
    changed: () => void changes++,
    listeners: new Set(),
  });
  const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" };
  const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
  const env = async (change: EnvChange) => {
    const r = await app.request(`${p}/env`, { method: "POST", headers, body: JSON.stringify(change) });
    return { status: r.status, text: await r.text() };
  };
  return { app, db, home, repo, config, headers, p, env, changes: () => changes };
}

const TRICKY = { SPACED: "two words here", HASH: "a#b # c", QUOTES: `say "hi" and 'bye'`, BACKSLASH: "C:\\path\\n\\", DOLLAR: "$HOME and ${PATH}", EQUALS: "a=b==c", LEADING: "  padded  ", TAB: "a\tb", EMPTY: "", PLAIN: "eu-west-1" };

describe("the board", () => {
  it("shows the file's path and names, never a value, and saves the path", async () => {
    const { app, repo, headers, p } = board();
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

  it("makes the file in the daemon's home when there is none, private, and points the config at it", async () => {
    const { db, home, repo, config, env, changes } = board();
    const r = await env({ set: { AWS_PROFILE: "widgets-agent", TOKEN: "sample-secret-value" } });
    expect(r.status).toBe(200);
    const file = join(home, "env", "acme__widgets.env");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "env")).mode & 0o777).toBe(0o700);
    expect(readEnvFile(file).vars).toEqual({ AWS_PROFILE: "widgets-agent", TOKEN: "sample-secret-value" });
    // A temporary home is outside the user's: the path is kept absolute.
    expect(config.agent.envFile).toBe(file);
    expect(JSON.parse(readFileSync(join(repo, "shogun.config.json"), "utf8")).agent.envFile).toBe(file);
    expect(JSON.parse(r.text).envFile).toMatchObject({ path: file, file, names: ["AWS_PROFILE", "TOKEN"], error: null });
    const events = db.events(10, "acme/widgets").map((e) => [e.type, e.summary]);
    expect(events).toContainEqual(["settings", `agent.envFile=${file}`]);
    expect(events).toContainEqual(["env", "set AWS_PROFILE, TOKEN"]);
    expect(changes()).toBe(1);
    expect(JSON.stringify([r.text, db.events(100, "acme/widgets")])).not.toContain("sample-secret-value");
  });

  it("writes a path under the user's home with ~/", () => {
    expect(tildePath("/home/sample/.shogun/env/acme__widgets.env", "/home/sample")).toBe("~/.shogun/env/acme__widgets.env");
    expect(tildePath("/srv/shogun/env/acme__widgets.env", "/home/sample")).toBe("/srv/shogun/env/acme__widgets.env");
    expect(tildePath("/home/sampler/x.env", "/home/sample")).toBe("/home/sampler/x.env");
  });

  it("edits an existing file in place: comments and order kept, lines replaced, removed and appended", async () => {
    const { db, config, env } = board();
    const file = envFile(["# the agent's own profile", "AWS_PROFILE=widgets-agent", "", "export REGION = eu-west-1 # where", "TOKEN=sample-secret-value", "# the end"].join("\n") + "\n");
    config.agent.envFile = file;
    const r = await env({ set: { REGION: "us-east-1", NEW_ONE: "fresh" }, remove: ["TOKEN"] });
    expect(r.status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(["# the agent's own profile", "AWS_PROFILE=widgets-agent", "", "REGION=us-east-1", "# the end", "NEW_ONE=fresh", ""].join("\n"));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(config.agent.envFile).toBe(file);
    expect(db.events(10, "acme/widgets").map((e) => [e.type, e.summary])).toEqual([["env", "set REGION, NEW_ONE; removed TOKEN"]]);
    expect(JSON.parse(r.text).envFile.names).toEqual(["AWS_PROFILE", "REGION", "NEW_ONE"]);
  });

  it("writes tricky values that read back the same", async () => {
    const { config, env } = board();
    const file = envFile("# kept\n");
    config.agent.envFile = file;
    expect((await env({ set: TRICKY })).status).toBe(200);
    expect(readEnvFile(file).vars).toEqual(TRICKY);
    // And again over the lines it wrote.
    const again = Object.fromEntries(Object.entries(TRICKY).map(([k, v]) => [k, `${v}\\"#`]));
    expect((await env({ set: again })).status).toBe(200);
    expect(readEnvFile(file).vars).toEqual(again);
    expect(readFileSync(file, "utf8").startsWith("# kept\n")).toBe(true);
  });

  it("refuses names and values it cannot write, writes nothing, and never echoes a value", async () => {
    const { db, config, env } = board();
    const text = "AWS_PROFILE=widgets-agent\n";
    const file = envFile(text);
    config.agent.envFile = file;
    const cases: Array<[EnvChange, Record<string, string>]> = [
      [{ set: { "9LIVES": "sample-secret-value" } }, { "env.new": '"9LIVES" is not a variable name' }],
      [{ set: { SHOGUN_PROJECT: "sample-secret-value" } }, { "env.SHOGUN_PROJECT": expect.stringMatching(/shogun-flow's own/) as unknown as string }],
      [{ remove: ["CLAUDECODE"] }, { "env.CLAUDECODE": expect.stringMatching(/running inside another/) as unknown as string }],
      [{ set: { TOKEN: "sample-secret-value" }, remove: ["TOKEN"] }, { "env.TOKEN": "TOKEN is both set and removed" }],
      [{ set: { OK: "fine", TOKEN: "sample-secret-value\nEVIL=1" } }, { "env.TOKEN": expect.stringMatching(/line break/) as unknown as string }],
      [{ set: { TOKEN: "sample-secret-value\0" } }, { "env.TOKEN": expect.stringMatching(/NUL/) as unknown as string }],
      [{ set: { TOKEN: "x".repeat(4097) } }, { "env.TOKEN": expect.stringMatching(/4096/) as unknown as string }],
    ];
    for (const [change, fields] of cases) {
      const r = await env(change);
      expect(r.status, JSON.stringify(change).slice(0, 80)).toBe(400);
      expect(JSON.parse(r.text)).toEqual({ error: "check the variables marked", fields });
      expect(r.text).not.toContain("sample-secret-value");
    }
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(db.events(100, "acme/widgets")).toEqual([]);
  });

  it("refuses a file others can read, or one inside the repository", async () => {
    const { db, repo, config, env } = board();
    const file = envFile("TOKEN=sample-secret-value\n", 0o644);
    config.agent.envFile = file;
    const r = await env({ set: { TOKEN: "other-sample-value" } });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.text).error).toBe(`${file} can be read by others (mode 644): run chmod 600 ${file}, then retry`);
    expect(readFileSync(file, "utf8")).toBe("TOKEN=sample-secret-value\n");
    config.agent.envFile = "agent.env";
    const inside = await env({ set: { TOKEN: "other-sample-value" } });
    expect(inside.status).toBe(400);
    expect(JSON.parse(inside.text).error).toMatch(/is inside the repository/);
    expect(existsSync(join(repo, "agent.env"))).toBe(false);
    expect(JSON.stringify([r.text, inside.text, db.events(100, "acme/widgets")])).not.toMatch(/sample-secret-value|other-sample-value/);
  });
});
