import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SkipLabels, UncommittedLine } from "../src/web/Settings.tsx";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("the settings' own pieces", () => {
  it("shows each skip label with a way to remove it, and a field to add one", () => {
    const html = renderToStaticMarkup(h(SkipLabels, { value: ["blocked", "on hold"], onChange: () => {} }));
    expect(html).toContain('aria-label="remove blocked"');
    expect(html).toContain('aria-label="remove on hold"');
    expect(html).toContain('aria-label="a label to skip"');
  });

  it("says none when no label is skipped, and keeps the examples in the placeholder", () => {
    const html = renderToStaticMarkup(h(SkipLabels, { value: [], onChange: () => {} }));
    expect(text(html)).toContain("none");
    expect(text(html)).not.toContain("blocked");
    expect(html).toContain('placeholder="e.g. blocked, on hold"');
  });

  it("names the settings and role files that aren't committed, and says nothing when all are", () => {
    expect(renderToStaticMarkup(h(UncommittedLine, { value: null }))).toBe("");
    expect(renderToStaticMarkup(h(UncommittedLine, { value: { keys: [], roles: [] } }))).toBe("");
    const two = text(renderToStaticMarkup(h(UncommittedLine, { value: { keys: ["dispatch.intervalSec", "tracker.skipLabels"], roles: ["audit.md"] } })));
    expect(two).toContain("2 settings aren't committed: commit shogun.config.json to share them. dispatch.intervalSec tracker.skipLabels");
    expect(two).toContain("1 role file isn't committed: commit .shogun/roles/ to share it. audit.md");
  });
});
