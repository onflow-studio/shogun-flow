// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrView } from "../src/core/hr.ts";
import type { HrMessage } from "../src/core/types.ts";
import { aboutPrefix, aboutRefOf, type PlanCard, type PlanView as PlanData, planModeOf, threadAbout, withPlanMode } from "../src/plan.ts";
import { PlanView } from "../src/web/PlanView.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = "acme/widgets";
const line = (id: number, who: HrMessage["who"], text: string): HrMessage => ({ id, project: P, ts: Date.now() - 60_000 + id, who, text, choices: [], status: null });
const card = (id: string, title: string, over: Partial<PlanCard> = {}): PlanCard => ({ id, ref: `#${id}`, title, url: `https://example.com/acme/widgets/issues/${id}`, labels: [], flags: [], body: "a body", rec: "build", why: "small and self-contained — safe to build now", card: null, fromPm: false, ...over });
const chat = (messages: HrMessage[], status: HrView["status"] = "idle"): HrView => ({ status, messages, attach: null, quietSince: null });
const plan = (cards: PlanCard[]): PlanData => ({ goal: "Ship the export", role: { exists: true, on: true }, briefing: { text: "Clear the merge line, then sort the rest.", ts: Date.now() - 60_000 }, goalSuggestion: null, pipeline: { building: 1, reviewing: 0, ready: 0, queued: 2 }, cards, waiting: cards.length, chat: chat([]), error: null });

describe("the Plan page's modes and messages (pure)", () => {
  it("reads and writes the mode in the address, keeping the rest of it", () => {
    expect(planModeOf(`#/plan?project=${P}`)).toBe("talk");
    expect(planModeOf(`#/plan?project=${P}&mode=triage`)).toBe("triage");
    expect(withPlanMode(`#/plan?project=${P}`, "triage")).toBe(`#/plan?project=${P}&mode=triage`);
    expect(withPlanMode(`#/plan?project=${P}&mode=triage`, "talk")).toBe(`#/plan?project=${P}`);
    expect(withPlanMode("#/plan", "triage")).toBe("#/plan?mode=triage");
    expect(withPlanMode("#/plan?mode=triage", "talk")).toBe("#/plan");
  });

  it("names the issue a message is about, and gathers the lines about one issue", () => {
    const about = aboutPrefix(card("58", "Fix the total"));
    expect(about).toBe("About #58 [Fix the total]: ");
    expect(aboutRefOf(`${about}why build it?`)).toBe("#58");
    expect(aboutRefOf("what next?")).toBeNull();
    const lines = [line(1, "owner", "what next?"), line(2, "pm", "The export."), line(3, "owner", `${about}why build it?`), line(4, "pm", "It is small."), line(5, "owner", "About #59 [Other]: and this?"), line(6, "pm", "Plan it.")];
    expect(threadAbout(lines, "#58").map((m) => m.id)).toEqual([3, 4]);
    expect(threadAbout(lines, "#59").map((m) => m.id)).toEqual([5, 6]);
  });
});

describe("the Plan page", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  let el: HTMLDivElement;
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let data: PlanData;
  let talk: HrView;

  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  beforeEach(() => {
    posts = [];
    talk = chat([line(1, "owner", "what should come next?"), line(2, "pm", "The export: it serves the goal.")]);
    data = plan([card("58", "Fix the total"), card("59", "Name the empty state", { rec: "plan", flags: ["no-done-when"] })]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          posts.push({ url: u, body });
          if (u.endsWith("/plan/decide")) return json((data = { ...data, cards: data.cards.filter((c) => c.id !== body.issue), waiting: data.waiting - 1 }));
          if (u.endsWith("/pm")) return json((talk = chat([...talk.messages, line(10, "owner", String(body.text)), line(11, "pm", "It is small: build it.")])));
        }
        if (u.endsWith("/plan")) return json(data);
        if (u.endsWith("/pm")) return json(talk);
        return json({});
      }),
    );
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    location.hash = "";
  });

  const mount = async (hash: string) => {
    location.hash = hash;
    el = document.createElement("div");
    document.body.append(el);
    root = createRoot(el);
    const props = { project: P, projects: [P], overview: null, state: null, id: null, search: { query: "", onQuery: () => {}, project: P }, tick: 0, roleIndex: () => 0, onError: () => {} };
    await act(async () => root!.render(h(PlanView, props)));
    await act(async () => {});
  };
  const click = async (b: Element | null) => {
    expect(b).toBeTruthy();
    await act(async () => (b as HTMLElement).click());
    await act(async () => {});
  };
  const button = (words: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.includes(words)) ?? null;
  const say = async (words: string) => {
    const input = el.querySelector<HTMLInputElement>(".plan-composer input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, words);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    await act(async () => {});
  };

  it("opens on Talk: the briefing, the chat and Sort the backlog (N), no triage card", async () => {
    await mount(`#/plan?project=${P}`);
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("talk");
    expect(el.querySelector("[data-briefing]")!.textContent).toContain("Clear the merge line");
    expect(el.querySelector("[data-plan-card]")).toBeNull();
    expect(el.querySelector('[aria-label="current issue"]')).toBeNull();
    expect(el.textContent).toContain("The export: it serves the goal.");
    expect(button("Sort the backlog")!.textContent).toBe("Sort the backlog (2)");
    expect(el.querySelector<HTMLInputElement>(".plan-composer input")!.placeholder).toBe("ask your product manager…");
  });

  it("says nothing waits when every issue is queued", async () => {
    data = plan([]);
    await mount(`#/plan?project=${P}`);
    expect(button("Sort the backlog")).toBeNull();
    expect(el.querySelector("[data-sort-none]")!.textContent).toContain("Nothing's waiting to be sorted");
  });

  it("starts a session from the button: the card in focus, the progress, and the mode in the address", async () => {
    await mount(`#/plan?project=${P}`);
    await click(button("Sort the backlog"));
    expect(location.hash).toBe(`#/plan?project=${P}&mode=triage`);
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("triage");
    expect(el.querySelector("[data-current] [data-plan-card='58']")).toBeTruthy();
    expect(el.querySelector('[aria-label="current issue"]')!.textContent).toContain("Fix the total");
    expect(el.querySelector(".plan-pile")!.textContent).toContain("2 issues to sort");
    // The general chat stays in Talk; a session shows the card.
    expect(el.textContent).not.toContain("The export: it serves the goal.");
  });

  it("keeps the session across a reload, from the address", async () => {
    await mount(`#/plan?project=${P}&mode=triage`);
    expect(el.querySelector("[data-current] [data-plan-card='58']")).toBeTruthy();
    expect(el.querySelector("[data-sort]")).toBeNull();
  });

  it("sends a message in a session about the issue in focus, and shows the answer under its card", async () => {
    await mount(`#/plan?project=${P}&mode=triage`);
    expect(el.querySelector("[data-about]")!.textContent).toBe("about #58");
    expect(el.querySelector<HTMLInputElement>(".plan-composer input")!.placeholder).toBe("ask about #58…");
    await say("why build it now?");
    expect(posts.find((p) => p.url.endsWith("/pm"))!.body).toEqual({ text: "About #58 [Fix the total]: why build it now?" });
    const inline = el.querySelector("[data-current] [data-inline='#58']")!;
    expect(inline.querySelector("[data-chat-line=owner]")!.textContent).toBe("why build it now?");
    expect(inline.textContent).toContain("It is small: build it.");
  });

  it("sends a message in Talk as it was written", async () => {
    await mount(`#/plan?project=${P}`);
    await say("what can we drop?");
    expect(posts.find((p) => p.url.endsWith("/pm"))!.body).toEqual({ text: "what can we drop?" });
  });

  it("ends the session back on Talk, with the tally", async () => {
    await mount(`#/plan?project=${P}&mode=triage`);
    await click(el.querySelector("[data-plan-card='58'] .plan-act.rec"));
    expect(posts.find((p) => p.url.endsWith("/plan/decide"))!.body).toEqual({ issue: "58", move: "build" });
    await click(el.querySelector("[data-end-session]"));
    expect(location.hash).toBe(`#/plan?project=${P}`);
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("talk");
    expect(el.querySelector("[data-plan-card]")).toBeNull();
    const ended = el.querySelector("[data-summary='ended']")!;
    expect(ended.textContent).toContain("Session ended");
    expect(ended.textContent).toContain("into building now");
    expect(button("Sort the backlog")!.textContent).toBe("Sort the backlog (1)");
  });

  it("goes back to Talk from the summary at the end of the backlog", async () => {
    data = plan([card("58", "Fix the total")]);
    await mount(`#/plan?project=${P}&mode=triage`);
    await click(el.querySelector("[data-plan-card='58'] .plan-act.rec"));
    await click(button("See the summary"));
    expect(el.querySelector("[data-summary='end']")!.textContent).toContain("That is the backlog");
    await click(button("Back to talk"));
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("talk");
    expect(el.querySelector("[data-summary='ended']")).toBeTruthy();
  });

  it("starts a session with t and ends it with Esc, never while typing", async () => {
    await mount(`#/plan?project=${P}`);
    const input = el.querySelector<HTMLInputElement>(".plan-composer input")!;
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true })));
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("talk");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" })));
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("triage");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(el.querySelector("[data-plan-mode]")!.getAttribute("data-plan-mode")).toBe("talk");
  });
});
