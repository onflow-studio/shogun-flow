import { Window } from "happy-dom";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, reorderProjects, saveHome } from "../src/home.ts";
import { freeHue, slugHash } from "../src/hues.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { tokenCookie } from "../src/token.ts";
import { App } from "../src/web/App.tsx";
import { inOrder } from "../src/web/api.ts";
import { dropIndex, moveBy, movedText, moveTo } from "../src/web/rail.ts";

// The board is rendered against the real API, whose database needs node: happy-dom's window is put in place by hand.
const win = new Window({ url: "http://127.0.0.1:4700/" });
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in globalThis || key === "undefined") continue;
  Object.defineProperty(globalThis, key, { configurable: true, get: () => (win as unknown as Record<string, unknown>)[key] });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the order of the project groups", () => {
  it("moves a group to a place, or one up or down, and says where it went", () => {
    const list = ["acme/widgets", "acme/gadgets", "acme/tools"];
    expect(moveTo(list, "acme/tools", 0)).toEqual(["acme/tools", "acme/widgets", "acme/gadgets"]);
    expect(moveTo(list, "acme/widgets", 9)).toEqual(["acme/gadgets", "acme/tools", "acme/widgets"]);
    expect(moveBy(list, "acme/gadgets", -1)).toEqual(["acme/gadgets", "acme/widgets", "acme/tools"]);
    expect(moveBy(list, "acme/widgets", -1)).toBeNull();
    expect(moveBy(list, "acme/tools", 1)).toBeNull();
    expect(movedText("widgets", ["acme/gadgets", "acme/widgets", "acme/tools"], "acme/widgets")).toBe("moved widgets to 2 of 3");
  });

  it("lands a dragged group after every group whose middle is above the pointer", () => {
    const others = [
      { top: 0, height: 40 },
      { top: 40, height: 120 },
    ];
    expect(dropIndex(10, others)).toBe(0);
    expect(dropIndex(30, others)).toBe(1);
    expect(dropIndex(90, others)).toBe(1);
    expect(dropIndex(110, others)).toBe(2);
  });

  it("keeps a repository that could not be served in its place on the list, and refuses a stranger or a twin", () => {
    expect(reorderProjects(["/a", "/broken", "/b", "/c"], ["/c", "/a", "/b"])).toEqual(["/c", "/broken", "/a", "/b"]);
    expect(reorderProjects(["/a", "/b"], ["/b", "/x"])).toBeNull();
    expect(reorderProjects(["/a", "/b"], ["/a", "/a"])).toBeNull();
  });

  it("sorts the board's rows by an order, those it leaves out last", () => {
    expect(inOrder(["a", "b", "c"], ["c", "a"], (x) => x)).toEqual(["c", "a", "b"]);
  });
});

describe("a project's hue", () => {
  it("is the one it asks for when free, otherwise the first free one, otherwise the least used", () => {
    expect(freeHue([], 11)).toBe(3);
    expect(freeHue([3], 11)).toBe(0);
    expect(freeHue([0, 1, 3], 3)).toBe(2);
    expect(freeHue([0, 1, 2, 3, 4, 5, 6, 7, 0, 2], 0)).toBe(1);
  });
});

describe("reordering on the board", () => {
  const tmp = () => mkdtempSync(join(tmpdir(), "sf-order-"));
  const home = tmp();
  const db = new Db(":memory:");
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  const serve = (project: string): Served => {
    const repo = tmp();
    saveConfig(repo, config);
    return { project, repo, baseBranch: "main", config, tracker: { kind: "github", open: async () => [] } as unknown as Tracker, codeHost: {} as CodeHost, runs: { mergeQueue: async () => [], mergeLineView: () => [] } as unknown as RunManager, roles: () => [], rolesDir: "", phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Served["phone"], plan: null };
  };
  const served = [serve("acme/widgets"), serve("acme/gadgets"), serve("acme/tools")];
  saveHome({ maxAgents: 3, port: 4700, projects: served.map((p) => p.repo), hues: { [served[0]!.repo]: 5, [served[1]!.repo]: 2, [served[2]!.repo]: 7 }, phone: { on: true, server: "https://ntfy.sh" } }, home);
  for (const p of served) db.setSetting(`${p.project}:started`, "yes");
  // As the daemon does: the served projects in the order of the list.
  const projects = () => {
    const list = loadHome(home).projects;
    return [...served].sort((a, b) => list.indexOf(a.repo) - list.indexOf(b.repo));
  };
  const app = makeApi({
    token: "test-token",
    db,
    sessions: { capture: async () => "", attachCommand: () => "" } as unknown as Sessions,
    projects,
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => loadHome(home),
    saveHome: (c) => saveHome(c, home),
    reserve: async () => {},
    secrets: secretStore({}, home),
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
  // The board's requests carry the token in the cookie its page sets.
  const request = async (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...(init.headers as Record<string, string>), host: "127.0.0.1:4700", cookie: `${tokenCookie("127.0.0.1:4700")}=test-token` } });
  beforeAll(() => {
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => request(String(url), init));
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener() {}
        close() {}
        onerror = null;
        onopen = null;
      },
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  const post = (body: unknown) => request("/api/projects/order", { method: "POST", headers: { "content-type": "application/json", "x-shogun-token": "test-token" }, body: JSON.stringify(body) });

  it("keeps the order on the list, with an event for each project that moved, and refuses one that leaves a project out", async () => {
    expect((await post({ projects: ["acme/gadgets", "acme/widgets"] })).status).toBe(400);
    expect((await post({ projects: ["acme/gadgets", "acme/widgets", "acme/tools"] })).status).toBe(200);
    expect(loadHome(home).projects).toEqual([served[1]!.repo, served[0]!.repo, served[2]!.repo]);
    const moved = db.activity(["acme/widgets", "acme/gadgets", "acme/tools"], { kind: "settings", q: null, before: null }).events.map((e) => `${e.project} ${e.summary}`);
    expect(moved.sort()).toEqual(["acme/gadgets moved to 1 of 3 in the menu", "acme/widgets moved to 2 of 3 in the menu"]);
    const list = (await (await request("/api/projects", { headers: { "x-shogun-token": "test-token" } })).json()) as { projects: Array<{ project: string; hue: number }> };
    expect(list.projects.map((p) => [p.project, p.hue])).toEqual([
      ["acme/gadgets", 2],
      ["acme/widgets", 5],
      ["acme/tools", 7],
    ]);
    await post({ projects: ["acme/widgets", "acme/gadgets", "acme/tools"] });
  });

  it("moves a group with Alt+arrows, keeps its hue and its focus, and says where it went", async () => {
    const settle = async () => {
      for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    };
    location.hash = "#/p/acme/gadgets/home";
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(App)));
    await settle();
    await settle();
    const rail = () => [...el.querySelectorAll<HTMLElement>("nav[aria-label=projects] [data-group]")].map((g) => g.dataset.group);
    const head = (p: string) => el.querySelector<HTMLButtonElement>(`[data-group="${p}"] .rail-head`)!;
    const square = (p: string) => (head(p).querySelector(".inline-block.size-2") as HTMLElement).style.background;
    expect(rail()).toEqual(["acme/widgets", "acme/gadgets", "acme/tools"]);
    const hue = square("acme/widgets");
    head("acme/widgets").focus();
    await act(async () => void head("acme/widgets").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true })));
    await settle();
    expect(rail()).toEqual(["acme/gadgets", "acme/widgets", "acme/tools"]);
    expect(loadHome(home).projects).toEqual([served[1]!.repo, served[0]!.repo, served[2]!.repo]);
    expect(el.querySelector("nav[aria-label=projects] [aria-live]")!.textContent).toBe("moved widgets to 2 of 3");
    expect(document.activeElement).toBe(head("acme/widgets"));
    expect(square("acme/widgets")).toBe(hue);
    // The switcher follows the rail.
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    expect([...el.querySelectorAll('[role="menu"] .verbatim')].map((x) => x.textContent)).toEqual(["acme/gadgets", "acme/widgets", "acme/tools"]);
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());

    // A drag by the mouse: the group lifts once the pointer moves, the groups move under it, and the drop is kept.
    const pointer = (type: string, y: number) => new PointerEvent(type, { pointerId: 1, pointerType: "mouse", button: 0, clientY: y, bubbles: true });
    const tools = head("acme/tools");
    await act(async () => void tools.dispatchEvent(pointer("pointerdown", 100)));
    await act(async () => void tools.dispatchEvent(pointer("pointermove", 90)));
    await act(async () => void tools.dispatchEvent(pointer("pointermove", -10)));
    expect(el.querySelector("[data-moving]")?.getAttribute("data-group")).toBe("acme/tools");
    expect(rail()).toEqual(["acme/tools", "acme/gadgets", "acme/widgets"]);
    await act(async () => void tools.dispatchEvent(pointer("pointerup", -10)));
    await act(async () => tools.click());
    await settle();
    expect(el.querySelector("[data-moving]")).toBeNull();
    expect(rail()).toEqual(["acme/tools", "acme/gadgets", "acme/widgets"]);
    expect(loadHome(home).projects).toEqual([served[2]!.repo, served[1]!.repo, served[0]!.repo]);
    // The click that ends a drag does not open or close the group.
    expect(tools.getAttribute("aria-expanded")).toBe("false");
    act(() => root.unmount());
  });
});
