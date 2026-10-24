import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, without types
import { closedIn, daemonRefusal, refusal } from "../bin/shogun-guard.mjs";
import { Db } from "../src/core/db.ts";
import type { Run, Sessions } from "../src/core/types.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { BOARD_COOKIE_DAYS, BOARD_KEY_MS, BoardKeys, daemonToken, ENDED_GRACE_MS, runSecret, tokenCookie, TOKEN_HEADER } from "../src/token.ts";

const TOKEN = "a".repeat(64);
const HOST = "127.0.0.1:4700";

function api(db?: Db, projects: () => Served[] = () => [], keys?: BoardKeys) {
  const dir = mkdtempSync(join(tmpdir(), "sf-token-"));
  const web = join(dir, "web");
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "index.html"), `<html><head><title>x</title></head><body></body></html>`);
  const app = makeApi({
    token: TOKEN,
    keys,
    db: db ?? new Db(join(dir, "shogun.db")),
    sessions: {} as Sessions,
    projects,
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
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

/** What a browser sends when it opens the board's page. */
const NAVIGATE = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };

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

  it("is never handed out for a browser's navigation headers alone, nor in the page's text: only the page is open without it", async () => {
    const { call } = api();
    const asked: Record<string, string>[] = [{}, NAVIGATE, { "sec-fetch-dest": "document" }, { "sec-fetch-mode": "navigate" }, { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" }];
    for (const path of ["/", "/index.html", "/some/route"]) {
      for (const headers of asked) {
        const page = await call("GET", path, headers);
        expect(page.status).toBe(200);
        expect(await page.text()).not.toContain(TOKEN);
        expect(page.headers.get("set-cookie"), `${path} ${JSON.stringify(headers)}`).toBeNull();
      }
    }
  });

  it("is handed to a browser for a one-time key, with a year's Max-Age, and the address loses the key", async () => {
    const db = new Db(":memory:");
    const { call } = api(db, () => [{ project: "acme/widgets" } as Served]);
    const minted = await call("POST", "/api/board/key", { [TOKEN_HEADER]: TOKEN });
    expect(minted.status).toBe(200);
    expect(minted.headers.get("cache-control")).toBe("no-store");
    const { key, links } = (await minted.json()) as { key: string; links: Array<{ where: string; url: string }> };
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(links).toEqual([{ where: "this machine", url: `http://127.0.0.1:4700/?key=${key}` }]);
    const page = await call("GET", `/?key=${key}`, NAVIGATE);
    expect(page.status).toBe(303);
    expect(page.headers.get("location")).toBe("/");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("set-cookie")).toBe(`shogun_token_4700=${TOKEN}; Max-Age=${BOARD_COOKIE_DAYS * 86_400}; Path=/api; HttpOnly; SameSite=Strict`);
    // A browser was let in: said once per project, with no key and no identity.
    const events = db.activity(["acme/widgets"], { kind: "settings", q: null, before: null }).events;
    expect(events.map((e) => [e.type, e.summary])).toEqual([["board.linked", "a browser was let in, on this machine"]]);
    expect(JSON.stringify(events)).not.toContain(key);
    // Used once, it is no good again: the page, and no cookie.
    const again = await call("GET", `/?key=${key}`, NAVIGATE);
    expect(again.status).toBe(200);
    expect(again.headers.get("set-cookie")).toBeNull();
    // Nor is a key the daemon never minted, or one that is not a key at all.
    for (const wrong of ["b".repeat(64), "", "x"]) expect((await call("GET", `/?key=${wrong}`)).headers.get("set-cookie"), wrong).toBeNull();
  });

  it("takes a key only within BOARD_KEY_MS, and forgets them all on a restart", async () => {
    let now = 1_000_000;
    const keys = new BoardKeys(() => now);
    const { call } = api(undefined, undefined, keys);
    const mint = async () => ((await (await call("POST", "/api/board/key", { [TOKEN_HEADER]: TOKEN })).json()) as { key: string; expires: number });
    const late = await mint();
    expect(late.expires).toBe(now + BOARD_KEY_MS);
    const fresh = await mint();
    now += BOARD_KEY_MS - 1;
    expect((await call("GET", `/?key=${fresh.key}`)).status).toBe(303);
    now += 1;
    const expired = await call("GET", `/?key=${late.key}`);
    expect(expired.status).toBe(200);
    expect(expired.headers.get("set-cookie")).toBeNull();
    // Another daemon (a restart) has keys of its own: this one's mean nothing there.
    const other = await mint();
    expect((await api().call("GET", `/?key=${other.key}`)).headers.get("set-cookie")).toBeNull();
  });

  it("is minted only for the daemon's token, in the CLI's header or the board's cookie, never for a session's secret", async () => {
    const { call } = api();
    expect((await call("POST", "/api/board/key", { [TOKEN_HEADER]: TOKEN })).status).toBe(200);
    expect((await call("POST", "/api/board/key", { cookie: `shogun_token_4700=${TOKEN}` })).status).toBe(200);
    for (const headers of <Array<Record<string, string>>>[{}, { [TOKEN_HEADER]: runSecret(TOKEN, "r1") }, { [TOKEN_HEADER]: runSecret(TOKEN, "hr-abc") }, { [TOKEN_HEADER]: "b".repeat(64) }, { cookie: `shogun_token_4700=${runSecret(TOKEN, "r1")}` }]) {
      const r = await call("POST", "/api/board/key", headers);
      expect(r.status, JSON.stringify(headers)).toBe(403);
      expect(await r.text()).not.toMatch(/[0-9a-f]{64}/);
    }
  });

  it("renews the board's cookie on each request that carries it, with the full Max-Age, and only then", async () => {
    const { call } = api();
    const renewed = await call("GET", "/api/projects", { cookie: `shogun_token_4700=${TOKEN}` });
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get("set-cookie")).toBe(`shogun_token_4700=${TOKEN}; Max-Age=${BOARD_COOKIE_DAYS * 86_400}; Path=/api; HttpOnly; SameSite=Strict`);
    const events = await call("GET", "/api/events", { cookie: `shogun_token_4700=${TOKEN}` });
    expect(events.headers.get("set-cookie")).toContain(`Max-Age=${BOARD_COOKIE_DAYS * 86_400}`);
    await events.body?.cancel();
    // The CLI's header is not a browser: nothing to renew. A wrong cookie is refused, and set nothing.
    expect((await call("GET", "/api/projects", { [TOKEN_HEADER]: TOKEN })).headers.get("set-cookie")).toBeNull();
    const wrong = await call("GET", "/api/projects", { cookie: `shogun_token_4700=${"b".repeat(64)}` });
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get("set-cookie")).toBeNull();
  });

  it("lets the board in with its cookie, and refuses a fetch of the page then the API without a cookie jar", async () => {
    const { call } = api();
    const { key } = (await (await call("POST", "/api/board/key", { [TOKEN_HEADER]: TOKEN })).json()) as { key: string };
    const cookie = (await call("GET", `/?key=${key}`, NAVIGATE)).headers.get("set-cookie")!.split(";")[0]!;
    expect((await call("GET", "/api/projects", { cookie })).status).toBe(200);
    expect((await call("POST", "/api/projects/reload", { cookie })).status).toBe(200);
    const events = await call("GET", "/api/events", { cookie });
    expect(events.status).toBe(200);
    await events.body?.cancel();
    expect((await call("GET", "/api/projects")).status).toBe(403);
    // Another daemon's cookie, or a wrong token, is no good here.
    expect((await call("GET", "/api/projects", { cookie: `${tokenCookie("127.0.0.1:4701")}=${TOKEN}` })).status).toBe(403);
    expect((await call("GET", "/api/projects", { cookie: `shogun_token_4700=${"b".repeat(64)}` })).status).toBe(403);
  });

  it("is no longer taken from the query", async () => {
    const { call } = api();
    expect((await call("GET", `/api/events?token=${TOKEN}`)).status).toBe(403);
    expect((await call("GET", `/api/projects?token=${TOKEN}`)).status).toBe(403);
  });

  it("refuses a request a browser marks as coming from another site, whatever it carries", async () => {
    const { call } = api();
    for (const site of ["cross-site", "same-site"]) {
      expect((await call("GET", "/api/projects", { cookie: `shogun_token_4700=${TOKEN}`, "sec-fetch-site": site })).status, site).toBe(403);
      expect((await call("POST", "/api/projects/reload", { [TOKEN_HEADER]: TOKEN, "sec-fetch-site": site })).status, site).toBe(403);
    }
    expect((await call("GET", "/api/projects", { cookie: `shogun_token_4700=${TOKEN}`, "sec-fetch-site": "same-origin" })).status).toBe(200);
  });

  it("refuses a foreign origin on every method, token or not", async () => {
    const { call } = api();
    for (const origin of ["http://evil.example.com", "http://127.0.0.1:4701", "null"]) {
      expect((await call("GET", "/api/projects", { [TOKEN_HEADER]: TOKEN, origin })).status, origin).toBe(403);
      expect((await call("GET", "/api/projects", { cookie: `shogun_token_4700=${TOKEN}`, origin })).status, origin).toBe(403);
      expect((await call("POST", "/api/projects/reload", { [TOKEN_HEADER]: TOKEN, origin })).status, origin).toBe(403);
    }
    expect((await call("GET", "/api/projects", { [TOKEN_HEADER]: TOKEN, origin: "http://127.0.0.1:4700" })).status).toBe(200);
  });

  it("keeps the page out of every frame", async () => {
    const { call } = api();
    const page = await call("GET", "/");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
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
      ["POST", `${p}/setup/unprotected`],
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

describe("an ended run's secret", () => {
  function run(id: string, status: Run["status"], ended_at: number | null): Run {
    const now = Date.now();
    return {
      id, project: "acme/widgets", issue: "7", title: "issue 7", url: "https://github.com/acme/widgets/issues/7", role: "builder", role_version: "v1", agent: "claude", status, stage: null, pr: null,
      branch: "shogun/7", workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now - 3_600_000, ended_at,
      last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null,
    };
  }

  it("is refused once the run has ended, but for a last hook just after the end", async () => {
    const db = new Db(":memory:");
    const now = Date.now();
    db.insertRun(run("live", "working", null));
    db.insertRun(run("just", "done", now - 1_000));
    for (const [id, status] of [["done", "done"], ["failed", "failed"], ["stopped", "stopped"]] as const) db.insertRun(run(id, status, now - ENDED_GRACE_MS - 1_000));
    const { call } = api(db);
    const hook = (id: string) => call("POST", `/api/hooks/${id}/Stop`, { [TOKEN_HEADER]: runSecret(TOKEN, id) });
    expect((await hook("live")).status).toBe(200);
    expect((await hook("just")).status).toBe(200);
    for (const id of ["done", "failed", "stopped"]) expect((await hook(id)).status, id).toBe(403);
  });

  it("is refused for an HR session once it has ended, on its hooks and its shogun-hr calls", async () => {
    let endedAt: number | null = null;
    const hr = { owns: (id: string) => id === "hr-abc", endedBefore: (id: string, at: number) => id === "hr-abc" && endedAt !== null && endedAt < at, onHook: () => {} };
    const { call } = api(undefined, () => [{ project: "acme/widgets", hr } as unknown as Served]);
    const secret = { [TOKEN_HEADER]: runSecret(TOKEN, "hr-abc") };
    expect((await call("POST", "/api/hooks/hr-abc/Stop", secret)).status).toBe(200);
    endedAt = Date.now() - 1_000;
    expect((await call("POST", "/api/hooks/hr-abc/Stop", secret)).status).toBe(200);
    endedAt = Date.now() - ENDED_GRACE_MS - 1_000;
    expect((await call("POST", "/api/hooks/hr-abc/Stop", secret)).status).toBe(403);
    expect((await call("GET", "/api/hr/hr-abc/settings", secret)).status).toBe(403);
  });
});

describe("the guard", () => {
  it("refuses a command that reads the daemon's file or its token", () => {
    expect(refusal("cat ~/.shogun/daemon.json")).toMatch(/secrets is refused/);
    expect(refusal("cat $HOME/.shogun/token")).toMatch(/secrets is refused/);
    expect(refusal("cat ~/.shogun/port.json")).toMatch(/reaching shogun-flow itself/);
  });

  it("refuses a command that names the daemon's port, its file or its token wherever SHOGUN_HOME puts them", () => {
    const daemon = { home: "/srv/shogun", port: 4700 };
    for (const command of [
      "curl http://127.0.0.1:4700/",
      "curl -s localhost:4700/api/projects",
      "wget http://0.0.0.0:4700",
      "curl 'http://[::1]:4700/'",
      "cat /srv/shogun/daemon.json",
      "jq -r .token daemon.json",
      "cat /srv/shogun/token",
    ])
      expect(daemonRefusal(command, daemon, "/home/alex"), command).toMatch(/daemon is refused/);
    for (const command of ["curl http://127.0.0.1:47001/", "curl localhost:3000", "grep -rn token src/", "pnpm test"]) expect(daemonRefusal(command, daemon, "/home/alex"), command).toBeNull();
    expect(daemonRefusal("cat ~/.shogun/token", { home: "/home/alex/.shogun" }, "/home/alex")).toMatch(/daemon is refused/);
  });

  it("refuses what Claude Code's file rules close, for a Codex session, as a path, under ~ or $HOME", () => {
    const closed = ["~/.aws/**", "~/.claude/*.json", "/srv/shogun/**", "/home/alex/.config/widgets.env"];
    for (const text of ["cat ~/.aws/credentials", "ls $HOME/.aws", "cat /home/alex/.claude/settings.json", "cat /srv/shogun/secrets.json", "source ~/.config/widgets.env", JSON.stringify({ input: "*** Update File: /home/alex/.aws/config\n" })])
      expect(closedIn(text, closed, "/home/alex"), text).not.toBeNull();
    for (const text of ["cat ~/.awsrc", "cat ~/.claude/projects/x/out.txt", "cat /srv/shogunx/a", "pnpm test"]) expect(closedIn(text, closed, "/home/alex"), text).toBeNull();
  });
});
