// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MergedPr, RoleCard } from "../src/web/api.ts";
import { SUCCESS, TOKENS, TOUCH } from "../src/web/define.ts";
import { mergedDetail, MergedRow } from "../src/web/Done.tsx";
import { EndedHeader } from "../src/web/History.tsx";
import { Card } from "../src/web/Team.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const role = (over: Partial<RoleCard> = {}): RoleCard => ({
  name: "ci-fixer", title: "CI fixer", description: "", index: 2, when: "when checks turn red", on: "red", off: false, error: null, source: "built-in",
  version: "v1", prompt: "", placeholders: [], placeholderWarnings: [], agent: "claude", model: "default", live: 0, runs: 4, finished: 4, success: 0.75, touchesPerRun: 0.5, ...over,
});

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

describe("every number explained", () => {
  it("says how many shogun-flow merged on its own", () => {
    expect(mergedDetail(22, 20)).toBe("22 pull requests · 20 on its own");
    expect(mergedDetail(1, 0)).toBe("1 pull request · 0 on its own");
    expect(mergedDetail(0, 0)).toBe("0 pull requests");
  });

  it("names History's columns, each touch and token column with its definition", () => {
    const html = renderToStaticMarkup(h(EndedHeader, { compact: false }));
    for (const name of ["issue", "title · runs", "state", "touches", "tokens", "pr", "when"]) expect(html).toContain(`>${name}</span>`);
    expect(html).toContain(attr(TOUCH));
    expect(html).toContain(attr(TOKENS));
  });

  it("explains a merged pull request's touches, tokens and auto-merge in popovers, with no native title", () => {
    const item: MergedPr = { project: "acme/widgets", issue: "7", title: "fix the widget", url: "https://example.com/7", pr: 41, merged_at: 0, run_id: "r1", touches: 2, input: 10, output: 2000, cacheRead: 90_000, cacheWrite: 5000, auto: true, reverts: null, reverted_by: null };
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(h(MergedRow, { item, now: 1000 })), "text/html");
    const chip = (name: string) => doc.querySelector(`[data-chip="${name}"]`)!;
    expect(["touches", "tokens", "auto-merge"].map((c) => chip(c).getAttribute("data-explain"))).toEqual(["touches", "tokens", "merged:auto"]);
    for (const c of ["touches", "tokens", "auto-merge"]) expect(chip(c).getAttribute("title"), c).toBeNull();
    const described = (el: Element) => doc.getElementById(el.getAttribute("aria-describedby")!)!.textContent;
    expect(described(chip("touches"))).toContain("stepped in");
    expect(described(chip("tokens"))).toContain("cache 90k read · 5k written");
    expect(described(chip("auto-merge"))).toContain("on its own");
  });

  it("defines a role's success and links its run count to History filtered by it", () => {
    const html = renderToStaticMarkup(h(Card, { role: role(), open: false }));
    expect(html).toContain(`title="${attr(SUCCESS)}"`);
    expect(html).toContain('data-href="#/history?role=ci-fixer"');
  });

  it("goes to History filtered by the role on a click of the run count, not to the role", () => {
    const el = document.createElement("div");
    document.body.append(el);
    act(() => createRoot(el).render(h(Card, { role: role(), open: false })));
    act(() => (el.querySelector("[data-href]") as HTMLElement).click());
    expect(location.hash).toBe("#/history?role=ci-fixer");
  });
});
