import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectRow, StageSummary } from "../src/web/api.ts";
import { Headline, StoppedRow, Strip } from "../src/web/Home.tsx";
import { loadBar, STAGE_HUES, stageHue } from "../src/web/hues.ts";
import { Live } from "../src/web/ui.tsx";

const css = readFileSync(new URL("../src/web/index.css", import.meta.url), "utf8");
const token = (name: string) => css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1]?.toLowerCase();

describe("stage hues", () => {
  it("names each stage's token", () => {
    expect(stageHue("waiting")).toBe("var(--color-stage-waiting)");
    expect(stageHue("merged")).toBe("var(--color-stage-merged)");
  });

  it("matches the tokens in index.css", () => {
    for (const [key, hex] of Object.entries(STAGE_HUES)) expect(token(`stage-${key}`), key).toBe(hex.toLowerCase());
  });

  it("are distinct from each other and from the signal, the warning and the danger", () => {
    const hues = Object.values(STAGE_HUES).map((x) => x.toLowerCase());
    expect(new Set(hues).size).toBe(hues.length);
    for (const other of ["signal", "warning", "danger"]) expect(hues).not.toContain(token(other));
    expect(STAGE_HUES.building.toLowerCase()).toBe(token("accent"));
    expect(STAGE_HUES.reviewing.toLowerCase()).toBe(token("info"));
  });
});

describe("motion", () => {
  it("every utility exists, and every loop is 3 to 10 s", () => {
    for (const cls of ["flow-text", "flow-edge", "flow-edge-top", "flow-border", "glow", "glow-merged", "glow-signal", "afterglow-merged"]) expect(css).toContain(`.${cls}`);
    const loops = [...css.matchAll(/animation:\s*[\w-]+\s+(\d+)(m?s)[^;]*infinite/g)].filter((m) => !m[0].includes("blink"));
    expect(loops.length).toBeGreaterThan(0);
    for (const m of loops) {
      const s = m[2] === "ms" ? Number(m[1]) / 1000 : Number(m[1]);
      expect(s, m[0]).toBeGreaterThanOrEqual(3);
      expect(s, m[0]).toBeLessThanOrEqual(10);
    }
  });

  it("stops everything, edges included, under reduced motion", () => {
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toMatch(/\*,\s*\*::before,\s*\*::after\s*\{[^}]*animation:\s*none !important/);
  });
});

describe("Live", () => {
  it("gives a working thing its hue's edge, glow and orb", () => {
    const html = renderToStaticMarkup(h(Live, { hue: stageHue("building"), orb: "working", children: "issue 7" }));
    expect(html).toContain("flow-edge");
    expect(html).toContain("glow");
    expect(html).toContain("--hue:var(--color-stage-building)");
    expect(html).toContain('data-live="true"');
    expect(html).toContain("issue 7");
  });

  it("leaves a thing at rest plain", () => {
    const html = renderToStaticMarkup(h(Live, { hue: stageHue("building"), orb: null, children: "issue 7" }));
    expect(html).not.toContain("flow-edge");
    expect(html).not.toContain("glow");
    expect(html).not.toContain("data-live");
  });
});

describe("the stage strip", () => {
  const stages: StageSummary[] = [
    { key: "waiting", count: 0, detail: "nothing waits", state: "empty" },
    { key: "building", count: 2, detail: "2 at work", state: "moving" },
    { key: "ready", count: 1, detail: "red ci", state: "held" },
  ];
  const html = renderToStaticMarkup(h(Strip, { stages }));
  const pane = (key: string) => renderToStaticMarkup(h(Strip, { stages: stages.filter((s) => s.key === key) }));

  it("marks each stage with its hue", () => {
    for (const s of stages) expect(pane(s.key)).toContain(`background:var(--color-stage-${s.key})`);
  });

  it("lights a moving stage with its hue's edge and count, and only that one", () => {
    expect(pane("building")).toContain("flow-edge");
    expect(pane("building")).toContain("color:var(--color-stage-building)");
    expect(html.match(/flow-edge-top/g)).toHaveLength(1);
    expect(pane("ready")).toContain("color:var(--color-warning)");
    expect(pane("waiting")).toContain("color:var(--color-muted)");
  });
});

describe("home's colour", () => {
  const pane = (s: StageSummary) => renderToStaticMarkup(h(Strip, { stages: [s] }));

  it("puts an orb next to a stage agents work in while it moves, and none at rest", () => {
    expect(pane({ key: "building", count: 2, detail: "", state: "moving" })).toContain("<canvas");
    expect(pane({ key: "reviewing", count: 1, detail: "", state: "moving" })).toContain("flow-edge-top");
    expect(pane({ key: "building", count: 0, detail: "", state: "empty" })).not.toMatch(/<svg|<canvas/);
    expect(pane({ key: "ready", count: 3, detail: "", state: "moving" })).not.toMatch(/<svg|<canvas/);
  });

  it("gives every pane a hue edge on top, faint when empty", () => {
    expect(pane({ key: "ready", count: 1, detail: "", state: "held" })).toContain("box-shadow:inset 0 2px 0 var(--color-stage-ready)");
    expect(pane({ key: "waiting", count: 0, detail: "", state: "empty" })).toContain("color-mix(in srgb, var(--color-stage-waiting) 25%, transparent)");
  });

  it("writes the quiet headline in the moving light", () => {
    const html = renderToStaticMarkup(h(Headline, { text: "Nothing needs you, nothing has stopped.", needs: 0, stopped: 0 }));
    expect(html).toContain('class="flow-text"');
  });

  it("lights the needs-you count in the signal, breathing, and the stopped count in warning", () => {
    const html = renderToStaticMarkup(h(Headline, { text: "2 things need you, 1 has stopped.", needs: 2, stopped: 1 }));
    expect(html).toMatch(/<span class="pulse-signal text-signal" data-count="needs">2<\/span>/);
    expect(html).toMatch(/<span class="text-warning" data-count="stopped">1<\/span>/);
    const only = renderToStaticMarkup(h(Headline, { text: "Nothing needs you, 3 things have stopped.", needs: 0, stopped: 3 }));
    expect(only).toMatch(/data-count="stopped">3</);
    expect(only).not.toContain("text-signal");
  });

  it("names the headline's link from its full text, numbers and all", () => {
    const html = renderToStaticMarkup(h(Headline, { text: "Nothing needs you, 1 thing has stopped.", needs: 0, stopped: 1, href: "#/activity" }));
    expect(html).toContain('aria-label="Nothing needs you, 1 thing has stopped."');
  });

  it("gives a stopped row a warning edge, and one that only waits none", () => {
    const item = { kind: "issue" as const, run: null, pr: null, issue: "7", title: "a thing", reason: "cannot start", page: "/planning", since: null, quiet: false };
    expect(renderToStaticMarkup(h(StoppedRow, { item, now: 0 }))).toContain("inset 2px 0 0 color-mix(in srgb, var(--color-warning)");
    expect(renderToStaticMarkup(h(StoppedRow, { item: { ...item, quiet: true }, now: 0 }))).not.toContain("inset 2px 0 0");
  });
});

describe("the machine bars", () => {
  it("fill to the limit and turn from cyan to warning as they near it", () => {
    expect(loadBar(0.2)).toEqual({ width: "20%", color: "color-mix(in srgb, var(--color-warning) 0%, var(--color-accent))" });
    expect(loadBar(0.75).color).toContain("warning) 50%");
    expect(loadBar(3)).toEqual({ width: "100%", color: "color-mix(in srgb, var(--color-warning) 100%, var(--color-accent))" });
    expect(loadBar(Number.NaN).width).toBe("0%");
  });
});

describe("the frame", () => {
  it("gives a project with runs at work a small orb in the selector's list, and one at rest none", async () => {
    const { ProjectOption } = await import("../src/web/ProjectSelector.tsx");
    const row = { project: "acme/widgets", mode: "live", started: true, runs: 2 } as unknown as ProjectRow;
    const props = { project: "acme/widgets", name: "widgets", href: "#/p/acme/widgets/home", current: false };
    const working = renderToStaticMarkup(h(ProjectOption, { ...props, row }));
    expect(working).toContain("rail-orb");
    expect(working).toContain("2<span class=\"sr-only\"> working</span>");
    expect(renderToStaticMarkup(h(ProjectOption, { ...props, row: { ...row, runs: 0 } }))).not.toContain("rail-orb");
  });

  it("moves the light on the rail's current page, the live switch and the reload banner", () => {
    expect(css).toMatch(/\.flow-edge::before,\s*\.rail-row\[aria-current="page"\]::before\s*\{\s*inset: 0 auto 0 0;/);
    expect(css).not.toMatch(/\.rail-row\[aria-current="page"\]::before\s*\{[^}]*var\(--light\)/);
    const app = readFileSync(new URL("../src/web/App.tsx", import.meta.url), "utf8");
    expect(readFileSync(new URL("../src/web/Dispatch.tsx", import.meta.url), "utf8")).toContain('className={live ? "flow-bar" : undefined}');
    expect(app).toContain('<span className="flow-text font-medium">a new version of the board is ready</span>');
  });

  it("underlines the selected settings tab in its hue and lights a switch that is on", () => {
    expect(css).toMatch(/\.subnav-row\[aria-current="page"\]::after\s*\{[^}]*background: var\(--hue, var\(--light-x\)\)/);
    expect(css).toMatch(/\.seg-switch > button\[aria-pressed="true"\]:first-child\s*\{[^}]*color: var\(--color-accent\)/);
  });

  it("keeps setup's moving light on the tokens", () => {
    const light = css.match(/\.flow-bar[^{]*\{\s*background-image:([^;]+);/)?.[1];
    expect(light).toContain("var(--color-stage-planning)");
    expect(light).not.toMatch(/#[0-9a-f]{3,6}/i);
  });
});
