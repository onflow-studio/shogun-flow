import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Empty, Ticks } from "../src/web/ui.tsx";
import { ageText, windows } from "../src/windows.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 9, 12);

describe("honest windows", () => {
  it("keeps every window on a project older than the longest", () => {
    expect(windows([7, 30], NOW - 60 * DAY, NOW)).toEqual([
      { days: 7, label: "last 7 days" },
      { days: 30, label: "last 30 days" },
    ]);
    expect(windows([1, 7], null, NOW).map((w) => w.label)).toEqual(["last 24 hours", "last 7 days"]);
  });

  it("says the first window that holds the project's whole life as such, and leaves the longer ones out", () => {
    expect(windows([7, 30], NOW - 3 * DAY - HOUR, NOW)).toEqual([{ days: 7, label: "since the project started, 3 days" }]);
    expect(windows([1, 7], NOW - 3 * DAY, NOW)).toEqual([
      { days: 1, label: "last 24 hours" },
      { days: 7, label: "since the project started, 3 days" },
    ]);
    expect(windows([1, 7], NOW - 5 * HOUR, NOW)).toEqual([{ days: 1, label: "since the project started, 5 hours" }]);
    expect(windows([7, 30], NOW - 10 * DAY, NOW).map((w) => w.label)).toEqual(["last 7 days", "since the project started, 10 days"]);
  });

  it("says an age in hours under a day, in days after", () => {
    expect(ageText(NOW - 10 * 60_000, NOW)).toBe("1 hour");
    expect(ageText(NOW - DAY, NOW)).toBe("1 day");
  });
});

describe("inline code", () => {
  it("renders backticks as code, in a line and in an empty state", () => {
    expect(renderToStaticMarkup(h(Ticks, { text: "label an issue `ready` to start one" }))).toBe('label an issue <code class="tick">ready</code> to start one');
    expect(renderToStaticMarkup(h(Ticks, { text: "no code here" }))).toBe("no code here");
    const html = renderToStaticMarkup(h(Empty, { title: "the queue is empty", hint: "label an issue `ready` on github" }));
    expect(html).toContain('<code class="tick">ready</code>');
    expect(html).not.toContain("`");
  });
});
