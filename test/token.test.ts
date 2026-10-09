import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, without types
import { refusal } from "../bin/shogun-guard.mjs";
import { Db } from "../src/core/db.ts";
import type { Sessions } from "../src/core/types.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi } from "../src/server/api.ts";
import { daemonToken, runSecret, TOKEN_HEADER } from "../src/token.ts";

const TOKEN = "a".repeat(64);
const HOST = "127.0.0.1:4700";

function api() {
  const dir = mkdtempSync(join(tmpdir(), "sf-token-"));
  const web = join(dir, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "index.html"), `<html><head><title>x</title></head><body></body></html>`);
  const app = makeApi({
    token: TOKEN,
    db: new Db(join(dir, "shogun.db")),
    sessions: {} as Sessions,
    projects: () => [],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {} }),
    saveHome: () => {},
    reserve: async () => {},
    secrets: new SecretStore("/nonexistent/secrets.json", {}),
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
    webDir: web,
  });
  const call = (method: string, path: string, headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { host: HOST, origin: `http://${HOST}`, "content-type": "application/json", ...headers }, ...(method === "GET" ? {} : { body: "{}" }) });
  return { app, call };
}

/** A route's path with its parameters filled in. */
const filled = (path: string) => path.replace(/:project/g, encodeURIComponent("acme/widgets")).replace(/:runId|:id/g, "r1").replace(/:[a-zA-Z]+/g, "1");

describe("the daemon's token", () => {
  it("refuses every route of the API without it, reads included, whatever the origin", async () => {
    const { app, call } = api();
    const routes = app.routes.filter((r) => r.path.startsWith("/api/") && r.method !== "ALL");
    expect(routes.length).toBeGreaterThan(50);
    for (const r of routes) {
      const res = await call(r.method, filled(r.path));
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      const wrong = await call(r.method, filled(r.path), { [TOKEN_HEADER]: "b".repeat(64) });
      expect(wrong.status, `${r.method} ${r.path}`).toBe(403);
    }
  });

  it("lets the board in with it", async () => {
    const { call } = api();
    expect((await call("GET", "/api/projects", { [TOKEN_HEADER]: TOKEN })).status).toBe(200);
    expect((await call("POST", "/api/projects/reload", { [TOKEN_HEADER]: TOKEN })).status).toBe(200);
  });

  it("is carried by the page the daemon serves, and only that page is open without it", async () => {
    const { call } = api();
    for (const path of ["/", "/index.html", "/some/route"]) {
      const page = await call("GET", path);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain(`<meta name="shogun-token" content="${TOKEN}" /></head>`);
    }
  });

  it("may come in the query on the live updates only, which an EventSource sends no header to", async () => {
    const { call } = api();
    const events = await call("GET", `/api/events?token=${TOKEN}`);
    expect(events.status).toBe(200);
    await events.body?.cancel();
    expect((await call("GET", `/api/projects?token=${TOKEN}`)).status).toBe(403);
  });

  it("is made once, kept in a file only its owner reads, and the same after a restart", () => {
    const file = join(mkdtempSync(join(tmpdir(), "sf-token-")), "token");
    const first = daemonToken(file);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(daemonToken(file)).toBe(first);
    expect(readFileSync(file, "utf8").trim()).toBe(first);
  });
});

describe("a run's own secret", () => {
  const secret = runSecret(TOKEN, "r1");

  it("is good on that run's hooks", async () => {
    const { call } = api();
    expect((await call("POST", "/api/hooks/r1/Stop", { [TOKEN_HEADER]: secret })).status).toBe(200);
  });

  it("is refused on another run's hooks", async () => {
    const { call } = api();
    expect((await call("POST", "/api/hooks/r2/Stop", { [TOKEN_HEADER]: secret })).status).toBe(403);
  });

  it("is refused everywhere else: merging, the config, the mode, the cards", async () => {
    const { call } = api();
    const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
    for (const [method, path] of [
      ["POST", `${p}/merge/7`],
      ["POST", `${p}/config`],
      ["POST", `${p}/mode`],
      ["POST", `${p}/cards/1/answer`],
      ["POST", `${p}/cards/1/dismiss`],
      ["POST", `${p}/setup/auto-merge`],
      ["GET", `${p}/state`],
      ["GET", "/api/secrets"],
      ["POST", "/api/hr/r1/settings"],
    ]) {
      expect((await call(method!, path!, { [TOKEN_HEADER]: secret })).status, `${method} ${path}`).toBe(403);
    }
  });

  it("lets an HR session through to its own shogun-hr calls, and no other's", async () => {
    const { call } = api();
    const hr = runSecret(TOKEN, "hr-abc");
    // Past the guard: no HR session of that id is open here, so it is not found.
    expect((await call("GET", "/api/hr/hr-abc/settings", { [TOKEN_HEADER]: hr })).status).toBe(404);
    expect((await call("GET", "/api/hr/hr-def/settings", { [TOKEN_HEADER]: hr })).status).toBe(403);
    expect((await call("POST", "/api/hooks/hr-abc/Stop", { [TOKEN_HEADER]: hr })).status).toBe(200);
  });
});

describe("the guard", () => {
  it("refuses a command that reads the daemon's file or its token", () => {
    expect(refusal("cat ~/.shogun/daemon.json")).toMatch(/secrets is refused/);
    expect(refusal("cat $HOME/.shogun/token")).toMatch(/secrets is refused/);
    expect(refusal("cat ~/.shogun/port.json")).toMatch(/reaching shogun-flow itself/);
  });
});
