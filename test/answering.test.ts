// @vitest-environment happy-dom
// Answering a card feels instant: the card leaves at the click and comes back, with its error and what was typed, if
// the request fails; a read of the board that lands while the answer is out does not bring it back for a moment.
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../src/core/types.ts";
import { answering, isLeaving, resetAnswering, SETTLE_MS, settle, useAnswered, useAnswering, withoutLeaving } from "../src/web/answering.ts";
import type { BoardCard, Overview } from "../src/web/api.ts";
import { InboxView } from "../src/web/InboxView.tsx";
import type { BoardViewProps } from "../src/web/Shell.tsx";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetAnswering();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetAnswering();
  document.body.replaceChildren();
});

/** A request the test settles itself. */
function deferred() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

describe("the store of cards that left", () => {
  it("hides a card at once and keeps it hidden until a read no longer lists it", async () => {
    const d = deferred();
    const sent = answering(1, () => d.promise);
    expect(isLeaving(1)).toBe(true);
    // A read that lists it while the request is out changes nothing.
    settle([1, 2]);
    expect(isLeaving(1)).toBe(true);
    d.resolve({});
    expect(await sent).toBe("sent");
    // The answer went through but a read that started before it still lists the card: still hidden, no flicker.
    settle([1, 2]);
    expect(isLeaving(1)).toBe(true);
    // The first read that no longer lists it ends the hold.
    settle([2]);
    expect(isLeaving(1)).toBe(false);
  });

  it("believes the daemon after a while when a read still lists an answered card", async () => {
    vi.useFakeTimers();
    expect(await answering(1, async () => ({}))).toBe("sent");
    settle([1]);
    expect(isLeaving(1)).toBe(true);
    vi.advanceTimersByTime(SETTLE_MS + 1);
    expect(isLeaving(1)).toBe(false);
  });

  it("does nothing on a second click while the answer is out", async () => {
    const d = deferred();
    const run = vi.fn(() => d.promise);
    const first = answering(1, run);
    expect(await answering(1, run)).toBe("ignored");
    expect(run).toHaveBeenCalledTimes(1);
    d.resolve({});
    await first;
    // Even answered, before a read agrees, it is still the same answer.
    expect(await answering(1, run)).toBe("ignored");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("brings a card back with its error and what was typed when the request fails, and forgets both on the next try", async () => {
    const seen: Array<{ leaving: number[]; failure: unknown }> = [];
    function Watch() {
      const { leaving, failures } = useAnswering();
      seen.push({ leaving: [...leaving], failure: failures.get(3) });
      return null;
    }
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(h(Watch)));
    await act(async () => void (await answering(3, async () => Promise.reject(new Error("the code host refused the merge: conflicts")), { draft: "go ahead" })));
    expect(isLeaving(3)).toBe(false);
    expect(seen.at(-1)).toEqual({ leaving: [], failure: { error: "the code host refused the merge: conflicts", text: "go ahead" } });
    // Started over: the old error goes with the new attempt.
    const d = deferred();
    const again = answering(3, () => d.promise);
    await act(async () => {});
    expect(seen.at(-1)).toEqual({ leaving: [3], failure: undefined });
    d.resolve({});
    await again;
    await act(async () => root.unmount());
  });

  it("takes the cards that left out of an overview and keeps the same object when none did", () => {
    const o = { cards: [{ id: 1 }, { id: 2 }], snoozed: [] };
    expect(withoutLeaving(o, new Set([2]))?.cards).toEqual([{ id: 1 }]);
    expect(withoutLeaving(o, new Set([9]))).toBe(o);
    expect(withoutLeaving(null, new Set([1]))).toBeNull();
  });
});

describe("the Inbox when a card is answered", () => {
  const run = (over: Partial<Run> = {}): Run => ({ id: "r1", project: "acme/widgets", issue: "52", title: "Add a health endpoint", role: "builder", status: "waiting", pr: null, ended_at: null, ...over }) as Run;
  const ask = (id: number, question: string, over: Partial<BoardCard> = {}): BoardCard =>
    ({ id, project: "acme/widgets", run_id: `r${id}`, issue: null, ts: Date.now() - id * 60_000, kind: "ask", question, detail: null, choices: [{ label: "3000" }, { label: "8081" }], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: run({ id: `r${id}`, issue: String(50 + id), title: `Work ${id}` }), ...over }) as BoardCard;
  const a = ask(1, "Which port should it listen on?");
  const b = ask(2, "Which log level should it use?");
  const c = ask(3, "Which region should it deploy to?");

  /** The board as App wires it: the overview read, then what has left taken out, then the view. */
  function Board({ overview, onError = () => {} }: { overview: Overview; onError?(e: string): void }) {
    const shown = useAnswered(overview, null);
    const props: BoardViewProps = { project: null, projects: ["acme/widgets"], overview: shown.overview, state: null, id: null, search: { query: "", onQuery: () => {}, project: null }, tick: 0, roleIndex: () => 0, onError };
    return h(InboxView, props);
  }
  const overviewOf = (...cards: BoardCard[]) => ({ cards, snoozed: [] }) as unknown as Overview;

  async function mount(overview: Overview, fetch: (path: string, init?: RequestInit) => Promise<Response>) {
    vi.stubGlobal("fetch", vi.fn(fetch));
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    await act(async () => root.render(h(Board, { overview })));
    return { el, root, rerender: (o: Overview) => act(async () => root.render(h(Board, { overview: o }))) };
  }
  const rows = (el: HTMLElement) => [...el.querySelectorAll("[data-card]")].map((r) => r.getAttribute("data-card"));
  const open = (el: HTMLElement) => el.querySelector("[data-open-card]")?.getAttribute("data-open-card");
  const button = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((x) => x.textContent?.trim() === text)!;
  const key = (k: string) => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
  const unmount = (root: Root) => act(async () => root.unmount());

  it("takes the card off the list at the click and opens the next one, before the daemon has answered", async () => {
    const d = deferred();
    const { el, root } = await mount(overviewOf(a, b, c), () => d.promise as Promise<Response>);
    expect(rows(el)).toEqual(["1", "2", "3"]);
    expect(open(el)).toBe("1");
    await act(async () => button(el, "3000").click());
    // The request has not come back, and the card is gone with focus on the one below it.
    expect(rows(el)).toEqual(["2", "3"]);
    expect(open(el)).toBe("2");
    expect(el.querySelector(".ix-count")?.textContent).toBe("2");
    d.resolve(Response.json({ ok: true }));
    await act(async () => {});
    expect(rows(el)).toEqual(["2", "3"]);
    await unmount(root);
  });

  it("does the same by keyboard, and focuses the card above when it was the last", async () => {
    const d = deferred();
    const { el, root } = await mount(overviewOf(a, b), () => d.promise as Promise<Response>);
    await key("j");
    expect(open(el)).toBe("2");
    await key("a");
    expect(rows(el)).toEqual(["1"]);
    expect(open(el)).toBe("1");
    d.resolve(Response.json({ ok: true }));
    await act(async () => {});
    await unmount(root);
  });

  it("brings the card back in its place with the daemon's reason on it, and no toast", async () => {
    const errors: string[] = [];
    const d = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await d.promise;
        return new Response(JSON.stringify({ error: "the run ended before it could take an answer" }), { status: 409, headers: { "content-type": "application/json" } });
      }),
    );
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    await act(async () => root.render(h(Board, { overview: overviewOf(a, b), onError: (e: string) => errors.push(e) })));
    await act(async () => button(el, "3000").click());
    expect(rows(el)).toEqual(["2"]);
    d.resolve(null);
    // Reading a response's body takes more than a microtask.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(rows(el)).toEqual(["1", "2"]);
    expect(open(el)).toBe("1");
    expect(el.querySelector("[data-failure]")?.textContent).toContain("the run ended before it could take an answer");
    expect(el.querySelector('[data-card="1"] [data-failed-mark]')).not.toBeNull();
    // The reason is on the card; nothing went to the toast that disappears.
    expect(errors).toEqual([]);
    await unmount(root);
  });

  it("gives back what was typed on a reply that did not go through, and leaves a card the owner has moved on from alone", async () => {
    const first = deferred();
    const { el, root } = await mount(overviewOf(a, b, c), () => first.promise as Promise<Response>);
    const field = el.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "use 9090 and tell me");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void field.form!.requestSubmit());
    expect(rows(el)).toEqual(["2", "3"]);
    // The owner goes on to the next card before the first one's answer fails.
    await key("j");
    expect(open(el)).toBe("3");
    first.reject(new Error("the session is gone"));
    await act(async () => {});
    expect(rows(el)).toEqual(["1", "2", "3"]);
    // Still on the card they moved to; the failed one says so in its row.
    expect(open(el)).toBe("3");
    expect(el.querySelector('[data-card="1"][data-failed]')).not.toBeNull();
    await act(async () => el.querySelector<HTMLButtonElement>('[data-card="1"]')!.click());
    expect(open(el)).toBe("1");
    expect(el.querySelector("[data-failure]")?.textContent).toContain("the session is gone");
    expect(el.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("use 9090 and tell me");
    await unmount(root);
  });

  it("does not bring the card back for a moment when a read lands while the answer is out, or just after it went through", async () => {
    const d = deferred();
    const { el, root, rerender } = await mount(overviewOf(a, b), () => d.promise as Promise<Response>);
    await act(async () => button(el, "3000").click());
    expect(rows(el)).toEqual(["2"]);
    // A read that started before the click lands, listing both: the card stays out.
    await rerender(overviewOf(a, b));
    expect(rows(el)).toEqual(["2"]);
    d.resolve(Response.json({ ok: true }));
    await act(async () => {});
    await rerender(overviewOf(a, b));
    expect(rows(el)).toEqual(["2"]);
    // The read that agrees ends the hold; nothing changes on screen.
    await rerender(overviewOf(b));
    expect(rows(el)).toEqual(["2"]);
    expect(isLeaving(1)).toBe(false);
    await unmount(root);
  });

  it("counts the card out at the click for everything that reads the board", async () => {
    const d = deferred();
    vi.stubGlobal("fetch", vi.fn(() => d.promise));
    let counted = -1;
    function Count({ overview }: { overview: Overview }) {
      const shown = useAnswered(overview, null);
      counted = shown.overview?.cards.length ?? -1;
      return h(InboxView, { project: null, projects: ["acme/widgets"], overview: shown.overview, state: null, id: null, search: { query: "", onQuery: () => {}, project: null }, tick: 0, roleIndex: () => 0, onError: () => {} });
    }
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    await act(async () => root.render(h(Count, { overview: overviewOf(a, b) })));
    expect(counted).toBe(2);
    await act(async () => button(el, "3000").click());
    expect(counted).toBe(1);
    d.reject(new Error("no"));
    await act(async () => {});
    expect(counted).toBe(2);
    await unmount(root);
  });
});
