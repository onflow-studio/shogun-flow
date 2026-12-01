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

describe("the order of the projects", () => {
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
    return { project, repo, baseBranch: "main", config, tracker: { kind: "github", open: async () => [] } as unknown as Tracker, codeHost: {} as CodeHost, runs: { mergeQueue: async () => [], mergeLineView: () => [], parks: () => [] } as unknown as RunManager, roles: () => [], rolesDir: "", phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Served["phone"], plan: null };
  };
  const served = [serve("acme/widgets"), serve("acme/gadgets"), serve("acme/tools")];
  saveHome({ maxAgents: 3, port: 4700, projects: served.map((p) => p.repo), hues: { [served[0]!.repo]: 5, [served[1]!.repo]: 2, [served[2]!.repo]: 7 }, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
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
        // As the daemon does: a change on connecting, which reads the board.
        addEventListener(type: string, fn: () => void) {
          if (type === "changed") setTimeout(fn, 0);
        }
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

  const settle = async () => {
    for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  };
  const key = async (k: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init })));
  const mount = async (hash: string) => {
    location.hash = hash;
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(App)));
    for (let i = 0; i < 4; i++) await settle();
    return { el, done: () => act(() => root.unmount()) };
  };

  it("shows the places and every project, and keeps the page when switching", async () => {
    const { el, done } = await mount("#/p/acme/gadgets/merge");
    const nav = el.querySelector("nav[aria-label=menu]")!;
    // The places: the board views, then Jarvis and Setup at the foot; a project's old page lights Setup.
    expect([...nav.querySelectorAll(".nav-place .label")].map((a) => a.textContent)).toEqual(["Inbox", "Human Inbox", "Backlog", "Next", "Now", "Done", "Jarvis", "Setup"]);
    expect(nav.querySelector("a.nav-place[aria-current=page]")!.getAttribute("href")).toBe("#/p/acme/gadgets/settings");
    // All projects, then every project once, the picked one current; picking another keeps the page.
    const projects = [...nav.querySelectorAll<HTMLAnchorElement>("a.nav-project")];
    expect(projects.map((a) => a.dataset.project)).toEqual(expect.arrayContaining(["", "acme/widgets", "acme/gadgets", "acme/tools"]));
    expect(projects).toHaveLength(4);
    expect(projects[0]!.textContent).toBe("All projects");
    expect(nav.querySelector("a.nav-project[aria-current=true]")!.getAttribute("data-project")).toBe("acme/gadgets");
    expect(nav.querySelector<HTMLAnchorElement>('a.nav-project[data-project="acme/tools"]')!.getAttribute("href")).toBe("#/p/acme/tools/merge");
    expect(nav.querySelector<HTMLAnchorElement>('a.nav-project[data-project=""]')!.getAttribute("href")).toBe("#/");
    // No team headings: only the three groups.
    expect([...nav.querySelectorAll(".nav-group")].map((g) => g.textContent).every((t) => t === "Questions" || t === "Active" || t === "Quiet")).toBe(true);

    // `]` and `[` step through the projects on the same page, going round.
    await key("]");
    await settle();
    expect(location.hash).toBe("#/p/acme/tools/merge");
    await key("]");
    await settle();
    expect(location.hash).toBe("#/p/acme/widgets/merge");
    await key("[");
    await settle();
    expect(location.hash).toBe("#/p/acme/tools/merge");
    done();
  });

  it("sends a project's old inbox address to the Inbox filtered to it, and keeps the dispatch in Setup", async () => {
    const { el, done } = await mount("#/p/acme/gadgets/settings");
    // Setup (a project's Settings) carries its dispatch switch in the page header.
    expect(el.querySelector("header [data-dispatch] [aria-label=mode]")).not.toBeNull();
    location.hash = "#/p/acme/gadgets/inbox";
    await settle();
    expect(location.hash).toBe("#/inbox?project=acme/gadgets");
    expect(el.querySelector("nav[aria-label=menu] a.nav-place[aria-current=page]")!.getAttribute("href")).toBe("#/inbox?project=acme/gadgets");
    expect(el.querySelector("nav[aria-label=menu] a.nav-project[aria-current=true]")!.getAttribute("data-project")).toBe("acme/gadgets");
    // The views carry no dispatch and no status line.
    expect(el.querySelector("header [data-dispatch]")).toBeNull();
    expect(el.querySelector("footer")).toBeNull();
    expect(el.querySelector<HTMLInputElement>("[data-board-search]")!.placeholder).toBe("Search gadgets");
    done();
  });

  it("filters the open view by the project picked, keeps the view, and folds the places to icons", async () => {
    const { el, done } = await mount("#/now");
    const nav = () => el.querySelector("nav[aria-label=menu]")!;
    expect(el.querySelector(".page-header h1")!.textContent).toBe("Now");
    expect(nav().querySelector("a.nav-project[aria-current=true]")!.getAttribute("data-project")).toBe("");
    expect(nav().querySelector<HTMLAnchorElement>('a.nav-project[data-project="acme/widgets"]')!.getAttribute("href")).toBe("#/now?project=acme/widgets");
    location.hash = "#/done?project=acme/widgets";
    await settle();
    expect(el.querySelector(".page-header h1")!.textContent).toBe("Done");
    expect(el.querySelector<HTMLInputElement>("[data-board-search]")!.placeholder).toBe("Search widgets");
    // The places keep the filter: Inbox opens widgets' inbox.
    expect(nav().querySelector<HTMLAnchorElement>('a.nav-place[title="Inbox"]')!.getAttribute("href")).toBe("#/inbox?project=acme/widgets");
    // ⌘K focuses the search box.
    await key("k", { metaKey: true });
    expect(document.activeElement?.hasAttribute("data-board-search")).toBe(true);
    (document.activeElement as HTMLElement).blur();
    // Folding is remembered in this browser.
    await act(async () => nav().querySelector<HTMLButtonElement>(".nav-brand .fold")!.click());
    expect(nav().hasAttribute("data-folded")).toBe(true);
    expect(localStorage.getItem("shogun.nav.folded")).toBe("1");
    await act(async () => nav().querySelector<HTMLButtonElement>(".nav-brand .mark")!.click());
    expect(nav().hasAttribute("data-folded")).toBe(false);
    done();
  });

  it("keeps a project's team on the list, with an event, and reads it back on the projects list and the overview", async () => {
    const team = (body: unknown) => request("/api/projects/team", { method: "POST", headers: { "content-type": "application/json", "x-shogun-token": "test-token" }, body: JSON.stringify(body) });
    expect((await team({ project: "acme/nothing", team: "Flow" })).status).toBe(400);
    expect((await team({ project: "acme/widgets", team: "  Flow  " })).status).toBe(200);
    expect((await team({ project: served[1]!.repo, team: "Flow" })).status).toBe(200);
    expect(loadHome(home).teams).toEqual({ [served[0]!.repo]: "Flow", [served[1]!.repo]: "Flow" });
    const list = (await (await request("/api/projects", { headers: { "x-shogun-token": "test-token" } })).json()) as { projects: Array<{ project: string; team: string | null }> };
    expect(Object.fromEntries(list.projects.map((p) => [p.project, p.team]))).toEqual({ "acme/widgets": "Flow", "acme/gadgets": "Flow", "acme/tools": null });
    // An empty name takes it out; the same team again writes nothing.
    expect((await team({ project: "acme/gadgets", team: "" })).status).toBe(200);
    expect((await team({ project: "acme/widgets", team: "Flow" })).status).toBe(200);
    expect(loadHome(home).teams).toEqual({ [served[0]!.repo]: "Flow" });
    const said = db.activity(["acme/widgets", "acme/gadgets"], { kind: "settings", q: null, before: null }).events.map((e) => `${e.project} ${e.type} ${e.summary}`);
    expect(said.filter((l) => l.includes("project.team")).sort()).toEqual(["acme/gadgets project.team in the team Flow", "acme/gadgets project.team out of the team Flow", "acme/widgets project.team in the team Flow"]);
    const overview = (await (await request("/api/overview", { headers: { "x-shogun-token": "test-token" } })).json()) as { projects: Array<{ project: string; team: string | null }> };
    expect(Object.fromEntries(overview.projects.map((p) => [p.project, p.team]))).toEqual({ "acme/widgets": "Flow", "acme/gadgets": null, "acme/tools": null });
    // Back to no team for what follows.
    await team({ project: "acme/widgets", team: null });
  });
});
