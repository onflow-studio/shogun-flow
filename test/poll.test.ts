// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "../src/web/api.ts";
import { BACKOFF_MAX, poll } from "../src/web/poll.ts";
import { RunPanel } from "../src/web/RunPanel.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = (ms: number) => vi.advanceTimersByTimeAsync(ms);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("poll", () => {
  it("reads on its timer, timed from the end of the last read, one at a time", async () => {
    vi.useFakeTimers();
    let out = 0;
    let most = 0;
    const read = vi.fn(async () => {
      most = Math.max(most, ++out);
      await new Promise((r) => setTimeout(r, 1500));
      out--;
      return 1;
    });
    const p = poll(read, { every: () => 1000, onValue: () => {} });
    p.now();
    p.now();
    p.now();
    await flush(10_000);
    // each turn is 1.5 s of reading and 1 s of waiting, plus one more read for the asks made while the first was out
    expect(read.mock.calls.length).toBe(5);
    expect(most).toBe(1);
    p.stop();
  });

  it("backs off after a failure, doubling up to 30 s, and asking meanwhile changes nothing", async () => {
    vi.useFakeTimers();
    const at: number[] = [];
    const errors: string[] = [];
    const read = vi.fn(async () => {
      at.push(Date.now());
      throw new Error("daemon away");
    });
    const start = Date.now();
    const p = poll(read, { every: () => 2000, onValue: () => {}, onError: (e) => errors.push(e.message) });
    p.now();
    for (let i = 0; i < 20; i++) {
      await flush(500);
      p.now();
    }
    await flush(120_000);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(at[0]).toBe(start);
    expect(gaps.slice(0, 5)).toEqual([2000, 4000, 8000, 16_000, BACKOFF_MAX]);
    expect(Math.max(...gaps)).toBe(BACKOFF_MAX);
    expect(errors[0]).toBe("daemon away");
    p.stop();
  });

  it("counts an answer in a shape it does not know as a failure, and starts over after a good read", async () => {
    vi.useFakeTimers();
    const answers: unknown[] = [{ other: true }, { other: true }, { runs: [] }, { runs: [] }];
    const at: number[] = [];
    const values: unknown[] = [];
    const read = vi.fn(async () => (at.push(Date.now()), answers.shift() ?? { runs: [] }));
    const p = poll(read, { every: () => 1000, ok: (v) => Array.isArray((v as { runs?: unknown }).runs), onValue: (v) => values.push(v) });
    p.now();
    await flush(7000 + 1000);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps.slice(0, 3)).toEqual([2000, 4000, 1000]);
    expect(values[0]).toEqual({ runs: [] });
    p.stop();
  });

  it("stops: no read after, and the one out is cancelled", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null = null;
    const onValue = vi.fn();
    const p = poll(
      (s) => {
        signal = s;
        return new Promise((r) => setTimeout(() => r(1), 1000));
      },
      { every: () => 1000, onValue },
    );
    p.now();
    p.stop();
    await flush(5000);
    expect(signal!.aborted).toBe(true);
    expect(onValue).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("get", () => {
  it("gives up on a read the daemon leaves hanging", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))));
    const read = get("/api/projects").catch((e: Error) => e.message);
    await flush(15_000);
    expect(await read).toBe("the daemon did not answer in time");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the run panel during a restart", () => {
  it("backs off while the daemon is away or answers in another shape, then shows the run", async () => {
    vi.useFakeTimers();
    let away = true;
    const run = { id: "r1", ended_at: 1, started_at: 0, last_message: "done", role: "builder", issue: "7", title: "Add a health endpoint", url: "https://example.com/acme/widgets/issues/7", branch: "shogun/7", tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, status: "done" };
    const fetch = vi.fn(async () => {
      if (away) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ run, events: [], cards: [], screen: "", attach: "" }));
    });
    vi.stubGlobal("fetch", fetch);
    location.hash = "#/history/r1";
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(RunPanel, { project: "acme/widgets", base: "history", id: "r1", tick: 0, roleIndex: () => 0, onError: () => {} })));
    // 10 s away: reads at 0, 2, 6 s, never once per render or per second
    await act(async () => void (await flush(10_000)));
    expect(fetch.mock.calls.length).toBe(3);
    away = false;
    await act(async () => void (await flush(8000)));
    expect(fetch.mock.calls.length).toBe(4);
    expect(el.textContent).toContain("Add a health endpoint");
    // an ended run is not read again on a timer
    await act(async () => void (await flush(60_000)));
    expect(fetch.mock.calls.length).toBe(4);
    act(() => root.unmount());
    el.remove();
  });
});
