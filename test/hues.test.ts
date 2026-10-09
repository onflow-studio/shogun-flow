import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StageSummary } from "../src/web/api.ts";
import { Strip } from "../src/web/Home.tsx";
import { STAGE_HUES, stageHue } from "../src/web/hues.ts";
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
  it("every utility exists, and every loop is 6 to 10 s", () => {
    for (const cls of ["flow-text", "flow-edge", "flow-edge-top", "flow-border", "glow", "glow-merged", "glow-signal", "afterglow-merged"]) expect(css).toContain(`.${cls}`);
    const loops = [...css.matchAll(/animation:\s*[\w-]+\s+(\d+)(m?s)[^;]*infinite/g)].filter((m) => !m[0].includes("blink"));
    expect(loops.length).toBeGreaterThan(0);
    for (const m of loops) {
      const s = m[2] === "ms" ? Number(m[1]) / 1000 : Number(m[1]);
      expect(s, m[0]).toBeGreaterThanOrEqual(6);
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
    expect(pane("waiting")).toContain("color:var(--color-dim)");
  });
});
