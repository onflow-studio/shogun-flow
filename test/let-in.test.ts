import { Window } from "happy-dom";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { NOT_LET_IN } from "../src/remote.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { App } from "../src/web/App.tsx";

// The board is rendered against the real API, whose database needs node: happy-dom's window is put in place by hand.
const win = new Window({ url: "http://127.0.0.1:4700/" });
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in globalThis || key === "undefined") continue;
  Object.defineProperty(globalThis, key, { configurable: true, get: () => (win as unknown as Record<string, unknown>)[key] });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST = "127.0.0.1:4700";

describe("a browser that is not let in", () => {
  const db = new Db(":memory:");
  const repo = mkdtempSync(join(tmpdir(), "sf-let-in-"));
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  saveConfig(repo, config);
  db.setSetting("acme/widgets:started", "yes");
  const project: Served = { project: "acme/widgets", repo, baseBranch: "main", config, tracker: { kind: "github", open: async () => [] } as unknown as Tracker, codeHost: {} as CodeHost, runs: { mergeQueue: async () => [], mergeLineView: () => [], parks: () => [] } as unknown as RunManager, roles: () => [], rolesDir: "", phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Served["phone"], plan: null };
  const app = makeApi({
    token: "test-token",
    db,
    sessions: { capture: async () => "", attachCommand: () => "" } as unknown as Sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => ({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
    saveHome: () => {},
    reserve: async () => {},
    secrets: new SecretStore("/nonexistent/secrets.json", {}),
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
  // The browser's cookie jar: empty until a key is swapped.
  let cookie: string | null = null;
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => app.request(String(url), { ...init, headers: { ...(init.headers as Record<string, string>), host: HOST, ...(cookie ? { cookie } : {}) } }));
  // As a browser's stream does: refused without the cookie (closed, an error), else open with the daemon's first change.
  vi.stubGlobal(
    "EventSource",
    class {
      static CLOSED = 2;
      readyState = 0;
      onerror: (() => void) | null = null;
      onopen: (() => void) | null = null;
      private changed: Array<() => void> = [];
      constructor() {
        setTimeout(() => {
          if (!cookie) {
            this.readyState = 2;
            return this.onerror?.();
          }
          this.readyState = 1;
          this.onopen?.();
          for (const fn of this.changed) fn();
        }, 0);
      }
      addEventListener(type: string, fn: () => void) {
        if (type === "changed") this.changed.push(fn);
      }
      close() {}
    },
  );
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const settle = async () => {
    for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  };

  it("shows one line in place of the board, and the board once the browser is let in", async () => {
    // The board opens its refused stream again every 5 s: that clock is the test's.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(App)));
    await settle();
    expect(el.querySelector("[data-locked]")?.textContent).toBe(NOT_LET_IN);
    expect(el.textContent).not.toMatch(/not answering|loading/);

    // Let in from a terminal: a key minted with the daemon's token, swapped for the cookie.
    const minted = await app.request("/api/board/key", { method: "POST", headers: { host: HOST, "x-shogun-token": "test-token", "content-type": "application/json" }, body: "{}" });
    const { key } = (await minted.json()) as { key: string };
    cookie = (await app.request(`/?key=${key}`, { headers: { host: HOST } })).headers.get("set-cookie")!.split(";")[0]!;
    // The stream, opened again, now carries the cookie: its first change reads the board.
    await act(async () => void vi.advanceTimersByTime(5_000));
    await settle();
    expect(el.querySelector("[data-locked]")).toBeNull();
    expect(el.querySelector("nav[aria-label=menu]")).not.toBeNull();
    act(() => root.unmount());
  });
});
