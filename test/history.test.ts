// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../src/core/types.ts";
import { History, type HistoryPage } from "../src/web/History.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = "acme/widgets";
const base: Run = {
  id: "r1", project: P, issue: "1", title: "Issue 1", url: "https://example.com/acme/widgets/issues/1", role: "builder", role_version: "v1", agent: "claude",
  status: "done", stage: null, pr: null, branch: "shogun/1", workdir: "/tmp/x", session: "s1", session_id: null, resumes: 0, resumed_at: null,
  last_message: null, outcome: "ready", started_at: 0, ended_at: 0, last_event_at: 0, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null,
  tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null,
};

/** The API's paging over 1,500 fictional issues of two runs each, newest first; issue 1 the oldest. */
function historyPage(q: string | null, before: string | null): HistoryPage {
  let issues = Array.from({ length: 1500 }, (_, i) => 1500 - i);
  if (q) issues = issues.filter((i) => (q.startsWith("#") ? `#${i}` === q : `${i} widget change number ${i}`.includes(q.toLowerCase())));
  const from = before ? issues.indexOf(Number(before)) + 1 : 0;
  const page = issues.slice(from, from + 50);
  const more = from + 50 < issues.length;
  const runs = page.flatMap((i) => [1, 2].map((n) => ({ ...base, id: `${n}-${i}`, issue: String(i), title: `Widget change number ${i}`, role: n === 1 ? "builder" : "reviewer", started_at: i * 10_000 + n, ended_at: i * 10_000 + n + 1, touches: 0 })));
  return { runs, live: [], more, next: more ? String(page.at(-1)) : null };
}

describe("the history page", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));

  it("shows issues collapsed, opens one on click, searches, and reads older pages", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      asked.push(path);
      const u = new URL(path, "http://localhost");
      const body = historyPage(u.searchParams.get("q"), u.searchParams.get("before"));
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    }));
    const el = document.createElement("div");
    document.body.append(el);
    root = createRoot(el);
    await act(async () => root!.render(h(History, { project: P, openId: null, tick: 0, role: null, roleIndex: () => 0, onError: () => {} })));
    for (let i = 0; i < 4; i++) await settle();

    expect(asked.every((p) => !p.includes("before"))).toBe(true);
    expect(el.querySelectorAll("[data-issue-group]")).toHaveLength(50);
    expect(el.querySelectorAll("[data-run]")).toHaveLength(0);

    const row = el.querySelector<HTMLButtonElement>('[data-issue="1499"]')!;
    await act(async () => row.click());
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(el.querySelectorAll("[data-run]")).toHaveLength(2);

    const older = () => [...el.querySelectorAll("button")].find((b) => b.textContent === "older");
    await act(async () => older()!.click());
    for (let i = 0; i < 4; i++) await settle();
    expect(el.querySelectorAll("[data-issue-group]")).toHaveLength(100);
    expect(asked.at(-1)).toContain("before=");

    const box = el.querySelector<HTMLInputElement>('input[aria-label="search history"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(box, "#12");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (let i = 0; i < 4; i++) await settle();
    expect(asked.at(-1)).toContain("q=%2312");
    expect(el.querySelector('[data-issue="12"]')).not.toBeNull();
    expect(el.querySelector('[data-issue="1499"]')).toBeNull();
  });
});
