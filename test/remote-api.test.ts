import { describe, expect, it } from "vitest";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import type { HomeConfig } from "../src/home.ts";
import { REMOTE_HEADER, REMOTE_LAST } from "../src/remote.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

/** The API over one project with remote access as given; `saved` keeps what the routes wrote to the home config. */
function setup(remote: HomeConfig["remote"]) {
  const db = new Db(":memory:");
  let home: HomeConfig = { maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } };
  const project: Served = {
    project: "acme/widgets",
    repo: "/src/widgets",
    baseBranch: "main",
    config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
    tracker: {} as Tracker,
    codeHost: {} as CodeHost,
    runs: { mergeQueue: async () => [], mergeLineView: () => [], parks: () => [] } as unknown as RunManager,
    roles: () => [],
    rolesDir: "",
    phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
    plan: null,
  };
  const app = makeApi({
    token: "test-token",
    db,
    sessions: {} as Sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => home,
    saveHome: (next) => void (home = next),
    reserve: async () => {},
    secrets: new SecretStore("/nonexistent/secrets.json", {}),
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
  const get = (path: string, headers: Record<string, string>) => app.request(path, { headers: { "x-shogun-token": "test-token", ...headers } });
  const post = (path: string, body: unknown, headers: Record<string, string>) => app.request(path, { method: "POST", headers: { "x-shogun-token": "test-token", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { db, app, get, post, home: () => home };
}

const proxied = "board.example-net.ts.net";

describe("the API guard through a proxy", () => {
  it("answers a local Host as always and refuses the proxy's host while remote access is off", async () => {
    const { get } = setup({ on: false, hosts: [proxied], header: REMOTE_HEADER, allow: ["owner@example.com"] });
    expect((await get("/api/projects", { host: "127.0.0.1:4700" })).status).toBe(200);
    expect((await get("/api/projects", { host: proxied, [REMOTE_HEADER]: "owner@example.com" })).status).toBe(403);
  });

  it("with remote access on, takes a listed host with an allowed identity in the proxy's header, nothing else, and keeps the token rule", async () => {
    const { db, get, app } = setup({ on: true, hosts: [proxied], header: REMOTE_HEADER, allow: ["owner@example.com"] });
    expect((await get("/api/projects", { host: proxied, [REMOTE_HEADER]: "owner@example.com" })).status).toBe(200);
    expect((await get("/api/projects", { host: proxied })).status).toBe(403);
    expect((await get("/api/projects", { host: proxied, [REMOTE_HEADER]: "stranger@example.com" })).status).toBe(403);
    expect((await get("/api/projects", { host: "other.example-net.ts.net", [REMOTE_HEADER]: "owner@example.com" })).status).toBe(403);
    // The token is still wanted: an allowed identity without it is refused like anyone else.
    expect((await app.request("/api/projects", { headers: { host: proxied, [REMOTE_HEADER]: "owner@example.com" } })).status).toBe(403);
    // An https origin through the proxy is same-origin.
    expect((await get("/api/projects", { host: proxied, [REMOTE_HEADER]: "owner@example.com", origin: `https://${proxied}` })).status).toBe(200);
    expect((await get("/api/projects", { host: proxied, [REMOTE_HEADER]: "owner@example.com", origin: "https://example.com" })).status).toBe(403);
    // The last use is kept: who and when, nothing more.
    expect(JSON.parse(db.setting(REMOTE_LAST)!)).toMatchObject({ identity: "owner@example.com" });
  });

  it("sets no cookie through the proxy for a browser's navigation headers alone, even with an allowed identity, and keeps the secrets local only", async () => {
    const { app, get } = setup({ on: true, hosts: [proxied], header: REMOTE_HEADER, allow: ["owner@example.com"] });
    const page = await app.request("/", { headers: { host: proxied, [REMOTE_HEADER]: "owner@example.com", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" } });
    // Without a built board the page is a 503, but the guard let it through (not a 403), and handed out nothing.
    expect(page.status).not.toBe(403);
    expect(page.headers.get("set-cookie")).toBeNull();
    expect((await get("/api/secrets", { host: proxied, [REMOTE_HEADER]: "owner@example.com" })).status).toBe(403);
    expect((await get("/api/secrets", { host: "127.0.0.1:4700" })).status).toBe(200);
  });

  it("lets a device in through the proxy once, with a key a browser already let in minted, its link on each host on the list", async () => {
    const { db, app, post } = setup({ on: true, hosts: [proxied], header: REMOTE_HEADER, allow: ["owner@example.com"] });
    const minted = await post("/api/board/key", {}, { host: "127.0.0.1:4712" });
    expect(minted.status).toBe(200);
    const { key, links } = (await minted.json()) as { key: string; links: Array<{ where: string; url: string }> };
    expect(links).toEqual([
      { where: "this machine", url: `http://127.0.0.1:4712/?key=${key}` },
      { where: proxied, url: `https://${proxied}/?key=${key}` },
    ]);
    const through = { host: proxied, [REMOTE_HEADER]: "owner@example.com" };
    const page = await app.request(`/?key=${key}`, { headers: through });
    expect(page.status).toBe(303);
    expect(page.headers.get("location")).toBe("/");
    const cookie = page.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^shogun_token_80=test-token; Max-Age=31536000; Path=\/api; HttpOnly; SameSite=Strict$/);
    // The cookie lets it in through the proxy; the key does not work twice.
    expect((await app.request("/api/projects", { headers: { ...through, cookie: cookie.split(";")[0]! } })).status).toBe(200);
    expect((await app.request(`/?key=${key}`, { headers: through })).headers.get("set-cookie")).toBeNull();
    // A stranger with a key never reaches the swap: the proxy's guard comes first.
    const second = (await (await post("/api/board/key", {}, { host: "127.0.0.1:4700" })).json()) as { key: string };
    expect((await app.request(`/?key=${second.key}`, { headers: { host: proxied, [REMOTE_HEADER]: "stranger@example.com" } })).status).toBe(403);
    const said = db.activity(["acme/widgets"], { kind: "settings", q: null, before: null }).events.filter((e) => e.type === "board.linked");
    expect(said.map((e) => e.summary)).toEqual(["a browser was let in, through the proxy"]);
    expect(JSON.stringify(said)).not.toMatch(/owner@example\.com|[0-9a-f]{64}/);
  });

  it("is switched and listed from a local request only, with events that count and never name an identity", async () => {
    const { db, get, post, home } = setup({ on: false, hosts: [], header: REMOTE_HEADER, allow: [] });
    const local = { host: "127.0.0.1:4700" };
    const r = await post("/api/machine/remote", { on: true, hosts: [` ${proxied} `, ""], allow: ["owner@example.com"] }, local);
    expect(r.status).toBe(200);
    const view = (await r.json()) as { remote: { on: boolean; hosts: string[]; allow: string[]; line: string; instructions: Array<{ kind: string }> } };
    expect(view.remote).toMatchObject({ on: true, hosts: [proxied], allow: ["owner@example.com"] });
    expect(view.remote.line).toContain("remote access is on");
    expect(view.remote.instructions.map((i) => i.kind)).toEqual(["mesh", "ssh"]);
    expect(home().remote).toEqual({ on: true, hosts: [proxied], header: REMOTE_HEADER, allow: ["owner@example.com"] });
    // Now that it is on, the proxy may read the machine but not change the door.
    expect((await get("/api/machine", { host: proxied, [REMOTE_HEADER]: "owner@example.com" })).status).toBe(200);
    expect((await post("/api/machine/remote", { allow: ["owner@example.com", "stranger@example.com"] }, { host: proxied, [REMOTE_HEADER]: "owner@example.com" })).status).toBe(403);
    expect(home().remote.allow).toEqual(["owner@example.com"]);
    const events = db.activity(["acme/widgets"], { kind: "settings", q: null, before: null }).events.map((e) => [e.type, e.summary]);
    expect(events).toEqual([["remote.on", "remote access on, 1 host on the list, 1 identity allowed (the daemon still listens on 127.0.0.1 only)"]]);
    expect(JSON.stringify(events)).not.toContain("owner@example.com");
    expect((await post("/api/machine/remote", { header: "not a header" }, local)).status).toBe(400);
  });
});
