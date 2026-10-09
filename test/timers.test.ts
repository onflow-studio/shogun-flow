// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../src/core/types.ts";
import { type RunDetail, useBoard } from "../src/web/api.ts";
import { RunPanel } from "../src/web/RunPanel.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run: Run = {
  id: "r1",
  project: "acme/widgets",
  issue: "7",
  title: "Add a health endpoint",
  url: "https://example.com/acme/widgets/issues/7",
  role: "builder",
  role_version: "v1",
  agent: "claude",
  status: "working",
  stage: null,
  pr: null,
  branch: "shogun/7",
  workdir: "/tmp/x",
  session: "s1",
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: 0,
  ended_at: null,
  last_event_at: 0,
  cleaned_at: null,
  merged_at: null,
  pr_closed_at: null,
  head: null,
  tokens_in: 0,
  tokens_out: 0,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  model: null,
};
const detail: RunDetail = { run, events: [], cards: [], screen: "working", attach: "tmux attach -t s1" };
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

let root: ReturnType<typeof createRoot> | null = null;
const mount = async (node: ReturnType<typeof h>) => {
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root!.render(node));
};
const unmount = () => {
  act(() => root?.unmount());
  root = null;
};
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

afterEach(() => {
  unmount();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the run panel", () => {
  it("reads a live run's screen on a timer, and stops every timer when it goes", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => json(detail));
    vi.stubGlobal("fetch", fetch);
    location.hash = "#/development/r1";
    await mount(h(RunPanel, { project: "acme/widgets", base: "development", id: "r1", tick: 0, roleIndex: () => 0, onError: () => {} }));
    await tick(0);
    const first = fetch.mock.calls.length;
    await tick(4100);
    expect(fetch.mock.calls.length).toBeGreaterThan(first);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    const after = fetch.mock.calls.length;
    await tick(10_000);
    expect(fetch.mock.calls.length).toBe(after);
  });

  it("never starts a read while the last one is still out", async () => {
    vi.useFakeTimers();
    let pending = 0;
    let most = 0;
    // The first read answers at once, every later one takes 7 s: longer than three turns of the timer.
    const fetch = vi.fn(async () => {
      most = Math.max(most, ++pending);
      if (fetch.mock.calls.length > 1) await new Promise((r) => setTimeout(r, 7000));
      pending--;
      return json(detail);
    });
    vi.stubGlobal("fetch", fetch);
    await mount(h(RunPanel, { project: "acme/widgets", base: "development", id: "r1", tick: 0, roleIndex: () => 0, onError: () => {} }));
    await tick(0);
    await tick(20_000);
    expect(most).toBe(1);
  });
});

describe("the board's stream", () => {
  class FakeSource {
    static last: FakeSource | null = null;
    listeners: Array<() => void> = [];
    closed = false;
    onerror: (() => void) | null = null;
    onopen: (() => void) | null = null;
    constructor() {
      FakeSource.last = this;
    }
    addEventListener(_: string, fn: () => void) {
      this.listeners.push(fn);
    }
    emit() {
      for (const fn of this.listeners) fn();
    }
    close() {
      this.closed = true;
    }
  }
  const state = { project: "acme/widgets" };

  it("reads the board once more after a burst of changes, not once per change, and closes the stream when it goes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => {
        asked.push(path);
        await new Promise((r) => setTimeout(r, 100));
        return json(path === "/api/projects" ? { build: null, projects: [state] } : state);
      }),
    );
    const Board = () => {
      useBoard(null);
      return null;
    };
    await mount(h(Board));
    const source = FakeSource.last!;
    act(() => {
      for (let i = 0; i < 20; i++) source.emit();
    });
    await tick(2000);
    expect(asked.filter((p) => p === "/api/projects").length).toBe(2);

    unmount();
    expect(source.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
