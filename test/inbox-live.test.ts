import { Window } from "happy-dom";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MergeItem, MergeQueue } from "../src/web/api.ts";
import { Inbox } from "../src/web/Inbox.tsx";

const win = new Window({ url: "http://localhost/" });
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in globalThis || key === "undefined") continue;
  Object.defineProperty(globalThis, key, { configurable: true, get: () => (win as unknown as Record<string, unknown>)[key] });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 9, 9, 12);
const run = {
  id: "r1",
  project: "acme/widgets",
  issue: "52",
  title: "Add a health endpoint",
  url: "https://example.com/acme/widgets/issues/52",
  role: "builder",
  role_version: "v1",
  agent: "claude",
  status: "done" as const,
  stage: null,
  pr: 218,
  branch: "shogun/52",
  workdir: "/home/alex/widgets/.shogun/worktrees/issue-52",
  session: "s1",
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: NOW - 600_000,
  ended_at: NOW - 1000,
  last_event_at: NOW,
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
const card = {
  id: 1,
  project: "acme/widgets",
  run_id: "r1",
  issue: null,
  ts: NOW - 1000,
  kind: "report" as const,
  question: "#52 Add a health endpoint: pull request #218 is ready, reviewed, nothing must change",
  detail: "https://example.com/acme/widgets/pull/218",
  choices: [],
  recommended: null,
  status: "open" as const,
  answer: null,
  answered_at: null,
  triage: null,
  before: null,
  run,
};
const pr = (over: Partial<MergeItem>): MergeItem => ({
  issue: "52",
  title: "Add a health endpoint",
  url: run.url,
  run: "r1",
  role: "builder",
  pr: 218,
  prUrl: "https://example.com/acme/widgets/pull/218",
  review: { verdict: "ok", reason: null },
  checks: null,
  mergeable: true,
  held: false,
  reverts: null,
  auto: "",
  refused: null,
  doing: null,
  queued: false,
  files: 2,
  at: NOW,
  ...over,
});
const queue = (item: MergeItem): MergeQueue => ({ autoMerge: false, method: "squash", holdLabel: "hold", line: [], pullRequests: [item] });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the inbox, live", () => {
  it("reads the merge facts again, so a pull request whose checks turn green merges without a reload, and leaves Enter to a focused button", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let answer = queue(pr({ refused: "the checks are still running" }));
    const fetch = vi.fn(async () => new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el as unknown as Element);
    await act(async () => {
      root.render(h(Inbox, { cards: [card], projects: ["acme/widgets"], filter: null, runs: [], merged: null, dry: false, roleIndex: () => 0, onError: () => {} }));
    });
    const mergeButton = () => [...el.querySelectorAll("[data-actions] button")].find((b) => b.textContent?.startsWith("merge")) as unknown as HTMLButtonElement | undefined;
    expect(mergeButton()?.disabled).toBe(true);

    answer = queue(pr({}));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetch.mock.calls.length).toBeGreaterThan(1);
    expect(mergeButton()?.disabled).toBe(false);

    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    mergeButton()!.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    act(() => root.unmount());
  });

  it("opens a sample card from the empty inbox, marked as an example, that sends nothing", async () => {
    const fetch = vi.fn(async () => new Response("{}", { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el as unknown as Element);
    await act(async () => {
      root.render(h(Inbox, { cards: [], projects: ["acme/widgets"], filter: null, runs: [], merged: null, dry: false, stopped: null, roleIndex: () => 0, onError: () => {} }));
    });
    await act(async () => (el.querySelector("[data-sample-open]") as unknown as HTMLButtonElement).click());
    const sample = el.querySelector("[data-sample-card]")!;
    expect(sample.textContent).toContain("example");
    expect(sample.textContent).toContain("needs you");
    await act(async () => ([...sample.querySelectorAll("button")].find((b) => b.textContent?.includes("appearance")) as unknown as HTMLButtonElement).click());
    expect(el.querySelector("[role=status]")?.textContent).toContain("nothing was sent");
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => ([...sample.querySelectorAll("button")].find((b) => b.textContent === "close the example") as unknown as HTMLButtonElement).click());
    expect(el.querySelector("[data-inbox-empty]")).not.toBeNull();
    act(() => root.unmount());
  });
});
