import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { heartbeatText, span } from "../src/web/heartbeat.ts";

const NOW = Date.UTC(2026, 9, 9, 12);

describe("the heartbeat's words", () => {
  it("says each span in its largest unit", () => {
    expect([0, 12_000, 59_400, 60_000, 5 * 60_000, 2 * 3_600_000 + 5 * 60_000, 3 * 86_400_000].map(span)).toEqual(["0 s", "12 s", "59 s", "1 min", "5 min", "2 h", "3 d"]);
  });

  it("says when it looked, when it looks next and how long it has run", () => {
    expect(heartbeatText({ startedAt: NOW - 2 * 3_600_000, lookedAt: NOW - 12_000, nextAt: NOW + 48_000 }, NOW)).toBe("looked 12 s ago · next in 48 s · up 2 h");
    expect(heartbeatText({ startedAt: NOW - 5_000, lookedAt: NOW - 61_000, nextAt: NOW - 1_000 }, NOW)).toBe("looked 1 min ago · looking now · up 5 s");
    expect(heartbeatText({ startedAt: NOW - 5_000, lookedAt: null, nextAt: null }, NOW)).toBe("not looked yet · up 5 s");
    expect(heartbeatText({ startedAt: NOW - 90_000 }, NOW)).toBe("up 1 min");
  });

  it("says the machine slept, briefly after a wake, instead of a look hours old", () => {
    const beat = { startedAt: NOW - 2 * 86_400_000, lookedAt: NOW - 6 * 3_600_000, nextAt: NOW - 6 * 3_600_000 + 60_000, woke: { at: NOW - 10_000, ms: 6 * 3_600_000 } };
    expect(heartbeatText(beat, NOW)).toBe("slept 6 h · looking now · up 2 d");
    expect(heartbeatText({ ...beat, lookedAt: NOW + 170_000, nextAt: NOW + 230_000 }, NOW + 180_000)).toBe("looked 10 s ago · next in 50 s · up 2 d");
  });

  it("says the agent's usage limit in front while sessions are stopped on it", () => {
    const limit = "Claude's usage limit, resumes ~11:00";
    expect(heartbeatText({ startedAt: NOW - 2 * 3_600_000, lookedAt: NOW - 12_000, nextAt: NOW + 48_000, limit }, NOW)).toBe("stalled: Claude's usage limit, resumes ~11:00 · looked 12 s ago · next in 48 s · up 2 h");
    expect(heartbeatText({ startedAt: NOW - 90_000, limit }, NOW)).toBe("stalled: Claude's usage limit, resumes ~11:00 · up 1 min");
    expect(heartbeatText({ startedAt: NOW - 90_000, limit: null }, NOW)).toBe("up 1 min");
  });
});

describe("the daemon's heartbeat", () => {
  function api() {
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ dispatch: { intervalSec: 60 } });
    const store = secretStore({}, mkdtempSync(join(tmpdir(), "shogun-beat-")));
    const project: Served = {
      project: "acme/widgets",
      repo: "/tmp/acme-widgets",
      baseBranch: "main",
      config,
      tracker: {} as Tracker,
      codeHost: {} as CodeHost,
      runs: { parks: () => [] } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    let looks = 0;
    const app = makeApi({
      token: "test-token",
      db,
      sessions: {} as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => "live",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
      saveHome: () => {},
      reserve: async () => {},
      secrets: store,
      dispatch: async () => {
        looks++;
        project.plan = { mode: "live", start: [], planning: [], waiting: [], free: 3, held: null, at: NOW, error: null };
      },
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
      startedAt: NOW - 3_600_000,
    });
    const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" };
    const path = `/api/p/${encodeURIComponent("acme/widgets")}`;
    return { db, app, headers, path, looks: () => looks };
  }

  it("names when it started, when it last looked and when it looks next", async () => {
    const { app, headers, path } = api();
    const before = (await (await app.request(`${path}/state`, { headers })).json()) as { heartbeat: unknown };
    expect(before.heartbeat).toEqual({ startedAt: NOW - 3_600_000, lookedAt: null, nextAt: null, woke: null, limit: null });
    await app.request(`${path}/dispatch`, { method: "POST", headers, body: "{}" });
    const after = (await (await app.request(`${path}/state`, { headers })).json()) as { heartbeat: unknown };
    expect(after.heartbeat).toEqual({ startedAt: NOW - 3_600_000, lookedAt: NOW, nextAt: NOW + 60_000, woke: null, limit: null });
  });

  it("looks now when asked, and writes it down", async () => {
    const { db, app, headers, path, looks } = api();
    const r = await app.request(`${path}/dispatch`, { method: "POST", headers, body: "{}" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { heartbeat: { lookedAt: number } }).heartbeat.lookedAt).toBe(NOW);
    expect(looks()).toBe(1);
    expect(db.activity(["acme/widgets"], { kind: null, q: null, before: null }).events.map((e) => [e.actor, e.type])).toContainEqual(["owner", "dispatch.look"]);
  });
});
