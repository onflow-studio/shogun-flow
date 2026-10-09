// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../src/core/types.ts";
import { elapsed, type RunDetail } from "../src/web/api.ts";
import { RunPanel, screenFont } from "../src/web/RunPanel.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.now();
const run = (over: Partial<Run> = {}): Run => ({
  id: "r1",
  project: "acme/widgets",
  issue: "42",
  title: "issue 42",
  url: "https://example.com/acme/widgets/issues/42",
  role: "reviewer",
  role_version: "v1",
  agent: "claude",
  status: "working",
  stage: null,
  pr: null,
  branch: "shogun/42",
  workdir: "/tmp/x",
  session: "s1",
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: NOW - 125_000,
  ended_at: null,
  last_event_at: NOW,
  cleaned_at: null,
  merged_at: null,
  pr_closed_at: null,
  head: null,
  tokens_in: 1200,
  tokens_out: 300,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  model: null,
  ...over,
});

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function open(r: Run, base: string): Promise<HTMLElement> {
  const detail: RunDetail = { run: r, events: [], cards: [], screen: "x".repeat(200), attach: "tmux attach -t s1" };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(detail), { headers: { "content-type": "application/json" } })));
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root!.render(h(RunPanel, { project: "acme/widgets", base, id: r.id, tick: 0, roleIndex: () => 0, onError: () => {} })));
  await act(async () => {});
  return el;
}

describe("a run's page", () => {
  it("puts stop in the header, apart from the keys, with the time and tokens of a live run", async () => {
    const el = await open(run(), "development");
    const header = el.firstElementChild!.firstElementChild!;
    const buttons = (scope: Element) => [...scope.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons(header)).toContain("stop");
    const keys = [...el.querySelectorAll("button")].filter((b) => b.textContent === "enter")[0]!.parentElement!;
    expect(buttons(keys)).not.toContain("stop");
    expect(header.textContent).toContain("2m 05s");
    expect(header.textContent).toContain("1.5k tokens");
    expect(el.querySelector("pre.screen")!.className).toContain("screen-fit");
  });

  it("renders a finished run's summary as markdown", async () => {
    const el = await open(run({ status: "done", ended_at: NOW, last_message: "**REVIEW OK**\n\n- uses `foo`\n- tests pass" }), "history");
    const summary = el.querySelector(".md")!;
    expect(summary.querySelector("strong")!.textContent).toBe("REVIEW OK");
    expect(summary.querySelector("code")!.textContent).toBe("foo");
    expect(summary.querySelectorAll("li")).toHaveLength(2);
    expect(summary.textContent).not.toContain("**");
    expect([...el.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("stop");
  });
});

describe("the screen's font", () => {
  it("shrinks to fit the pane's width, never below 10px", () => {
    expect(screenFont(1440, "x".repeat(200))).toBe(12);
    expect(screenFont(1320, "x".repeat(200))).toBe(11);
    expect(screenFont(700, "x".repeat(200))).toBe(10);
    expect(screenFont(700, "short\nlines")).toBe(12);
  });
});

describe("elapsed", () => {
  it("counts to the second", () => {
    expect(elapsed(45_000)).toBe("45s");
    expect(elapsed(125_000)).toBe("2m 05s");
    expect(elapsed(3_725_000)).toBe("1h 02m 05s");
  });
});
