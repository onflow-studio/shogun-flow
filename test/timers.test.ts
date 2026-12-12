// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../src/core/types.ts";
import { type RunDetail, useBoard, useNow } from "../src/web/api.ts";
import { History } from "../src/web/History.tsx";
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
  account: null,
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

  it("is not offline for one slow answer while the daemon answers the rest, and asks for it again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const asked: string[] = [];
    let slow = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string, init?: { signal?: AbortSignal }) => {
        asked.push(path);
        // The overview hangs until the board gives up on it; everything else answers at once.
        if (path === "/api/overview" && slow) return new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(init.signal!.reason)));
        return Promise.resolve(json(path === "/api/projects" ? { build: null, projects: [state] } : path === "/api/overview" ? { projects: [], cards: [], runs: [] } : state));
      }),
    );
    const Board = () => {
      const { offline, state: s, overview } = useBoard(null);
      return h("p", null, `${offline ? "offline" : "there"} ${s ? "state" : "no state"} ${overview ? "overview" : "no overview"}`);
    };
    await mount(h(Board));
    act(() => FakeSource.last!.emit());
    await tick(15_100);
    expect(document.body.textContent).toBe("there state no overview");
    // The read that came back short is asked again on its own, and the overview shows once it answers.
    slow = false;
    await tick(2_100);
    expect(asked.filter((p) => p === "/api/overview").length).toBe(2);
    expect(document.body.textContent).toBe("there state overview");

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says the daemon is not answering when nothing answers", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    const Board = () => h("p", null, useBoard(null).offline ? "offline" : "there");
    await mount(h(Board));
    act(() => FakeSource.last!.emit());
    await tick(0);
    expect(document.body.textContent).toBe("offline");
  });
});

describe("the clock", () => {
  it("is one timer however many components show a time, and none once they go", async () => {
    vi.useFakeTimers();
    const Time = () => h("span", null, String(useNow()));
    await mount(h("div", null, ...Array.from({ length: 50 }, (_, i) => h(Time, { key: i }))));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("history's keys", () => {
  const ended = (id: string, issue: string, at: number) => ({ ...run, id, issue, title: `Issue ${issue}`, status: "done", outcome: "READY PR 1", ended_at: at, started_at: at - 1000, touches: 0 });
  const runs = [ended("a", "1", 3000), ended("b", "2", 2000), ended("c", "3", 1000)];
  const focused = () => document.querySelector("[data-issue].focused")?.getAttribute("data-issue");
  const press = (key: string) => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key })));

  it("listens once for the page's life, and j and k keep working while the clock and the board move", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (path: string) => json(path.endsWith("/history") ? { runs, live: [] } : detail)));
    const added = vi.spyOn(window, "addEventListener");
    const props = { project: "acme/widgets", openId: "c", role: null, roleIndex: () => 0, onError: () => {} };
    await mount(h(History, { ...props, tick: 0 }));
    await tick(0);
    expect(focused()).toBe("3");
    const keydowns = () => added.mock.calls.filter(([type]) => type === "keydown").length;
    const before = keydowns();

    await press("k");
    await press("k");
    expect(focused()).toBe("1");
    await tick(30_000);
    // A change on the board reads the history again; the focus stays where the keys took it.
    await act(async () => root!.render(h(History, { ...props, tick: 1 })));
    await tick(0);
    expect(focused()).toBe("1");
    await press("j");
    expect(focused()).toBe("2");
    expect(keydowns()).toBe(before);
  });

  it("draws a long history a screenful at a time, and j reaches past what is drawn", async () => {
    vi.useFakeTimers();
    const many = Array.from({ length: 60 }, (_, i) => ended(`r${i}`, String(i + 1), 100_000 - i));
    vi.stubGlobal("fetch", vi.fn(async () => json({ runs: many, live: [] })));
    await mount(h(History, { project: "acme/widgets", openId: null, tick: 0, role: null, roleIndex: () => 0, onError: () => {} }));
    await act(async () => void (await vi.advanceTimersToNextTimerAsync()));
    const drawn = () => document.querySelectorAll("[data-issue-group]").length;
    expect(drawn()).toBeGreaterThan(0);
    expect(drawn()).toBeLessThan(60);
    for (let i = 0; i < 55; i++) await press("j");
    expect(focused()).toBe("56");
    await tick(0);
    await tick(0);
    await tick(0);
    expect(drawn()).toBe(60);
  });
});
