// @vitest-environment happy-dom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { combinePipelines, type ProjectPipeline, type StageSummary } from "../src/attention.ts";
import type { ProjectRow } from "../src/web/api.ts";

// The board names a project in its links once it serves more than one; here it always does.
vi.mock("../src/web/api.ts", async (original) => ({ ...(await original<typeof import("../src/web/api.ts")>()), link: (path: string, project?: string) => (project ? `#/p/${project}${path}` : `#${path}`) }));
const { DigestFold, MachineBar, Overview, StageGrid, Status } = await import("../src/web/Overview.tsx");
const { HomeChart } = await import("../src/web/Chart.tsx");

const stage = (key: StageSummary["key"], count: number, state: StageSummary["state"] = count ? "moving" : "empty", detail = ""): StageSummary => ({ key, count, state, detail });
const stages = (over: Partial<Record<StageSummary["key"], StageSummary>>): StageSummary[] =>
  (["waiting", "planning", "building", "reviewing", "ready", "merged"] as const).map((k) => over[k] ?? stage(k, 0, "empty", "nothing"));

const pipeline = (s: StageSummary[]): ProjectPipeline => ({ needs: 0, stopped: 0, held: 0, first: null, stoppedItems: [], stages: s, next: { line: "", items: [] }, recent: [] });
const row = (project: string, s: StageSummary[], over: Partial<ProjectRow> = {}): ProjectRow => ({
  project,
  hue: 0,
  team: null,
  mode: "live",
  permissions: "auto",
  maxAgents: 2,
  runs: 0,
  queue: 0,
  held: null,
  touches: { days: 30, merged: 0, touches: 0 },
  tokensToday: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  started: true,
  pipeline: pipeline(s),
  pulse: { doing: "nothing queued", lastActivity: null, sentence: { kind: "stalled", text: "Stalled: no issues ready" } },
  floor: { agents: [], stages: [], hours: new Array(24).fill(0), quiet: true },
  roles: [],
  ...over,
});

const projects = [
  row("acme/widgets", stages({ building: stage("building", 2, "moving", "2 builders at work"), ready: stage("ready", 1, "moving", "1 kept for you"), merged: stage("merged", 96, "moving", "96 merged") })),
  row("acme/gadgets", stages({ waiting: stage("waiting", 1, "held", "1 held: off until the project is live") }), { mode: "dry" }),
  row("acme/sprockets", stages({ waiting: stage("waiting", 1, "moving", "1 next"), planning: stage("planning", 1, "moving", "1 planner at work") })),
  row("acme/gizmos", stages({}), { started: false }),
];
const top = combinePipelines(projects.map((r) => r.pipeline)).stages;
const html = renderToStaticMarkup(h(StageGrid, { stages: top, projects, inInbox: (p: string) => (p === "acme/widgets" ? 2 : 0), needs: 3, stopped: 1 }));
const doc = new DOMParser().parseFromString(html, "text/html");
const cell = (project: string, key: string) => doc.querySelector(`[data-grid-row="${project}"] [data-cell="${key}"]`) as HTMLAnchorElement;
/** What a cell shows, without the description its popover gives screen readers. */
const shown = (el: Element) => [...el.childNodes].filter((n) => !(n instanceof Element && n.hasAttribute("hidden"))).map((n) => n.textContent).join("");
/** What a cell's popover says, as screen readers read it. */
const described = (el: Element) => doc.getElementById(el.getAttribute("aria-describedby")!)!.textContent;

describe("the overview's projects × stages grid", () => {
  it("keeps the all-projects strip on top, with its totals", () => {
    const panes = [...doc.querySelectorAll("[data-stage]")].map((x) => [x.getAttribute("data-stage"), x.textContent]);
    expect(panes.map(([k]) => k)).toEqual(["waiting", "planning", "building", "reviewing", "ready", "merged"]);
    expect(panes.find(([k]) => k === "merged")![1]).toContain("96");
  });

  it("gives each project a row in the owner's order, its cells under the strip's columns", () => {
    expect([...doc.querySelectorAll("[data-grid-row]")].map((x) => x.getAttribute("data-grid-row"))).toEqual(projects.map((r) => r.project));
    for (const r of projects) expect([...doc.querySelectorAll(`[data-grid-row="${r.project}"] [data-cell]`)].map((x) => x.getAttribute("data-cell"))).toEqual(top.map((s) => s.key));
  });

  it("shows a count in the stage's hue with its orb, a held one in warning, a dim dot at zero", () => {
    expect(shown(cell("acme/widgets", "building"))).toBe("2");
    expect(cell("acme/widgets", "building").querySelector("[aria-label='Building: at work']")).not.toBeNull();
    expect(cell("acme/sprockets", "planning").querySelector("[aria-label='Planning: at work']")).not.toBeNull();
    expect(cell("acme/widgets", "ready").querySelector("[aria-label]")).toBeNull();
    expect(cell("acme/gadgets", "waiting").getAttribute("data-state")).toBe("held");
    expect(cell("acme/gadgets", "waiting").innerHTML).toContain("var(--color-warning)");
    expect(shown(cell("acme/gizmos", "building"))).toBe("·0");
    expect(cell("acme/gizmos", "building").querySelector("[aria-hidden]")!.textContent).toBe("·");
  });

  it("explains each cell with its line in a popover and opens that project's page for the stage", () => {
    expect(cell("acme/widgets", "ready").title).toBe("");
    expect(cell("acme/widgets", "ready").getAttribute("data-explain")).toBe("stage:ready");
    expect(described(cell("acme/widgets", "ready"))).toContain("Pull requests handed over to you to merge. 1 kept for you");
    expect(cell("acme/widgets", "ready").getAttribute("href")).toBe("#/p/acme/widgets/merge");
    expect(cell("acme/sprockets", "planning").getAttribute("href")).toBe("#/p/acme/sprockets/planning");
    expect(cell("acme/widgets", "building").getAttribute("href")).toBe("#/p/acme/widgets/development");
    expect(cell("acme/widgets", "merged").getAttribute("href")).toBe("#/p/acme/widgets/activity/merges");
    expect(doc.querySelector(`[data-grid-row="acme/gadgets"] a`)!.getAttribute("href")).toBe("#/p/acme/gadgets/timeline");
  });

  it("names each project's status and marks the ones with something in the inbox", () => {
    const status = (p: string) => doc.querySelector(`[data-grid-row="${p}"]`)!.lastElementChild!;
    expect(projects.map((r) => status(r.project).textContent)).toEqual(["live", "off", "live", "setting up"]);
    expect(status("acme/widgets").querySelector("[data-inbox]")).not.toBeNull();
    expect(status("acme/sprockets").querySelector("[data-inbox]")).toBeNull();
  });

  it("is the one table of projects: needs you, stopped and touches per pull request beside the stages, names in full", () => {
    expect([...doc.querySelectorAll("[data-figure]")].map((x) => [x.getAttribute("data-figure"), x.children[1]!.textContent])).toEqual([["needs you", "3"], ["stopped", "1"], ["per pr", "–"]]);
    const col = (p: string, c: string) => doc.querySelector(`[data-grid-row="${p}"] [data-col="${c}"]`)!;
    for (const r of projects) expect(["needs", "stopped", "per-pr"].map((c) => col(r.project, c).textContent)).toEqual(["0", "0", "–"]);
    expect(col("acme/widgets", "needs").getAttribute("href")).toBe("#/inbox?project=acme%2Fwidgets");
    // The short name, never cut.
    const name = doc.querySelector(`[data-grid-row="acme/widgets"] a`)!;
    expect(name.textContent).toBe("widgets");
    expect(html).toContain("grid-template-columns:max-content");
  });

  it("says touches per merged pull request for each project and for all of them", () => {
    const touched = [row("acme/widgets", stages({}), { touches: { days: 30, merged: 4, touches: 2 } }), row("acme/gadgets", stages({}), { touches: { days: 30, merged: 2, touches: 4 } })];
    const d = new DOMParser().parseFromString(renderToStaticMarkup(h(StageGrid, { stages: stages({}), projects: touched, inInbox: () => 0, needs: 0, stopped: 0 })), "text/html");
    expect(d.querySelector("[data-figure='per pr']")!.children[1]!.textContent).toBe("1");
    expect([...d.querySelectorAll("[data-col='per-pr']")].map((x) => x.textContent)).toEqual(["0.5", "2"]);
  });
});

describe("Home's chart with teams", () => {
  const rows = (teams: Array<string | null>) => ["acme/widgets", "acme/gadgets", "acme/tools"].map((p, i) => row(p, stages({}), { team: teams[i] ?? null }));
  it("groups the columns by team, each under its name with how many agents work there, the projects in no team last", () => {
    const page = renderToStaticMarkup(h(HomeChart, { rows: rows(["Flow", null, "Flow"]), names: new Map(), cards: [], needs: 0 }));
    expect(page).toContain('data-teams="true"');
    expect([...page.matchAll(/data-team="([^"]*)"/g)].map((m) => m[1])).toEqual(["Flow", ""]);
    expect(page).toContain("other projects");
    expect([...page.matchAll(/data-panel="([^"]+)"/g)].map((m) => m[1])).toEqual(["acme/widgets", "acme/tools", "acme/gadgets"]);
    expect(page).toContain("nothing working");
  });
  it("is one bar over every project when no project has a team", () => {
    const page = renderToStaticMarkup(h(HomeChart, { rows: rows([null, null, null]), names: new Map(), cards: [], needs: 0 }));
    expect(page).not.toContain("data-teams");
    expect(page).not.toContain("data-team=");
    expect([...page.matchAll(/data-panel="([^"]+)"/g)].map((m) => m[1])).toEqual(["acme/widgets", "acme/gadgets", "acme/tools"]);
  });
});

describe("the overview's machine bar", () => {
  const machine = { loadPerCore: 2.5, freeMemory: 0.5, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } };
  const bar = (data: { live: number; maxAgents: number; machine: typeof machine | null }) => new DOMParser().parseFromString(renderToStaticMarkup(h(MachineBar, { data })), "text/html");

  it("pins agents, load and memory to the bottom, each with its number, its bar and its limit", () => {
    const d = bar({ live: 1, maxAgents: 4, machine });
    const strip = d.querySelector("[data-machine]")!;
    expect(strip.className).toContain("sticky");
    expect(strip.className).toContain("bottom-0");
    expect([...d.querySelectorAll("[data-gauge]")].map((g) => g.getAttribute("data-gauge"))).toEqual(["agents", "load", "memory"]);
    expect([...d.querySelectorAll("[data-bar]")].map((b) => [b.getAttribute("data-bar"), b.getAttribute("aria-valuenow")])).toEqual([["agents", "25"], ["load", "100"], ["memory", "56"]]);
    expect(d.querySelector("[data-gauge=load]")!.getAttribute("title")).toContain("starts hold above 2");
    expect(d.querySelector("[data-gauge=memory]")!.textContent).toContain("50% free");
    expect(d.querySelector("a[href='#/machine']")).not.toBeNull();
  });

  it("warns past a limit, as before", () => {
    const d = bar({ live: 4, maxAgents: 4, machine: { ...machine, freeMemory: 0.05 } });
    for (const g of ["agents", "load", "memory"]) expect(d.querySelector(`[data-gauge=${g}] .text-warning`), g).not.toBeNull();
    const calm = bar({ live: 1, maxAgents: 4, machine: { ...machine, loadPerCore: 0.5 } });
    expect(calm.querySelector(".text-warning")).toBeNull();
  });

  it("keeps the agents when the machine was not measured", () => {
    expect([...bar({ live: 0, maxAgents: 2, machine: null }).querySelectorAll("[data-gauge]")].map((g) => g.getAttribute("data-gauge"))).toEqual(["agents"]);
  });

  it("shows the sentence and a node per project, nothing else: the tables and the machine are the Status page's, and no tokens", () => {
    const data = { cards: [], machine, live: 0, maxAgents: 2, projects, problems: [], sentence: { kind: "moving", text: "Moving" }, pipeline: { ...combinePipelines(projects.map((r) => r.pipeline)), headline: "all quiet", recent: [] }, tokensToday: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 } };
    const page = renderToStaticMarkup(h(Overview, { data: data as never }));
    expect(page).toContain('data-sentence="moving"');
    expect(page.match(/data-pulse=/g)).toHaveLength(projects.length);
    expect(page).not.toContain("data-grid");
    expect(page).not.toContain("data-machine");
    expect(page).not.toContain("data-fold");
    expect(page).not.toContain("tokens today");
    // The latest digest folds under the sentence, its lines about cards as links to them.
    const at = new Date().setHours(8, 30, 0, 0);
    const digest = { at, lines: [{ text: "Shipped: 1 merge: widgets #41" }, { text: "1 decision waiting on you", href: "#/inbox" }, { text: "widgets: Keep the old name?", href: "#/inbox/12" }] };
    const withDigest = renderToStaticMarkup(h(Overview, { data: { ...data, digest } as never }));
    expect(withDigest).toContain('data-fold="digest"');
    expect(withDigest).toContain("this morning");
    // Closed by default: the lines wait behind the fold; opened, a line about a card links to it.
    expect(withDigest).not.toContain('href="#/inbox/12"');
    const opened = renderToStaticMarkup(h(DigestFold, { digest, open: true }));
    expect(opened).toContain('href="#/inbox/12"');
    expect(opened).toContain("Shipped: 1 merge: widgets #41");
    const status = renderToStaticMarkup(h(Status, { data: data as never }));
    expect(status).toContain("data-grid");
    expect(status).toContain("data-machine");
    expect(status).not.toContain("tokens today");
  });
});
