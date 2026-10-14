import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import type { Sessions } from "../src/core/types.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi } from "../src/server/api.ts";

function board() {
  const dir = mkdtempSync(join(tmpdir(), "sf-board-"));
  const web = join(dir, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), `<script src="/assets/index-aaaa.js"></script>`);
  writeFileSync(join(web, "assets", "index-aaaa.js"), "console.log(1)");
  const app = makeApi({
    token: "test-token",
    db: new Db(join(dir, "shogun.db")),
    sessions: {} as Sessions,
    projects: () => [],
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
  const get = (path: string) => app.request(path, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
  return { web, get };
}

describe("the built board", () => {
  it("asks for the page again each time and keeps the hashed files for good", async () => {
    const { get } = board();
    for (const path of ["/", "/index.html", "/some/route"]) {
      const r = await get(path);
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-cache");
    }
    const asset = await get("/assets/index-aaaa.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("names the build it serves, and a new one once the page changes", async () => {
    const { web, get } = board();
    const build = async () => ((await (await get("/api/projects")).json()) as { build: string | null }).build;
    const first = await build();
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(await build()).toBe(first);
    writeFileSync(join(web, "index.html"), `<script src="/assets/index-bbbb.js"></script>`);
    utimesSync(join(web, "index.html"), new Date(), new Date(Date.now() + 5000));
    const second = await build();
    expect(second).toMatch(/^[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
  });
});
