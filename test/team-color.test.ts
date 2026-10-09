// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FeedRun, HrView, RoleCard } from "../src/web/api.ts";
import { Hr } from "../src/web/Hr.tsx";
import { kindClass } from "../src/web/team.ts";
import { Card, FeedGroup } from "../src/web/Team.tsx";
import { HUES, roleOrb, runOrb } from "../src/web/ui.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (over: Partial<RoleCard> = {}): RoleCard => ({
  name: "reviewer", title: "Reviewer", description: "", index: 2, when: "after the builder", on: "after-build", off: false, error: null, source: "built-in",
  version: "v1", prompt: "", placeholders: [], placeholderWarnings: [], agent: "claude", model: null, live: 0, runs: 3, finished: 3, success: 1, touchesPerRun: 0, ...over,
});

const entry = (over: Partial<FeedRun["run"]> = {}): FeedRun =>
  ({ run: { id: "r1", project: "acme/widgets", issue: "7", title: "fix the widget", role: "builder", status: "working", ended_at: null, ...over }, items: [] }) as unknown as FeedRun;

describe("role cards", () => {
  it("carry their hue on the top edge, and stay calm with nothing live", () => {
    const html = renderToStaticMarkup(h(Card, { role: card(), open: false }));
    expect(html).toContain("team-card-hue");
    expect(html).toContain(`--hue:${HUES[2]}`);
    expect(html).not.toContain("flow-border");
    expect(html).not.toContain("glow");
    expect(html).not.toContain("thinking");
  });

  it("glow and move in their hue with their own orb beside N live", () => {
    const html = renderToStaticMarkup(h(Card, { role: card({ live: 2 }), open: false }));
    // The ring sits outside the card (1px padding), so the opaque card never covers it.
    expect(html).toMatch(/class="[^"]*flow-border glow p-px[^"]*"[^>]*><a /);
    expect(html).toContain("data-live");
    expect(html).toContain("2 live");
    expect(html).toContain("Reviewer at work");
    expect(roleOrb("reviewer")).toBe("searching");
    expect(roleOrb("builder")).toBe("working");
  });
});

describe("the feed", () => {
  it("gives a working run a moving edge in its role's hue", () => {
    const html = renderToStaticMarkup(h(FeedGroup, { entry: entry(), hue: 1, now: Date.now() }));
    expect(html).toContain("flow-edge");
    expect(html).toContain(`--hue:${HUES[1]}`);
  });

  it("gives an ended run a still edge in its hue", () => {
    const html = renderToStaticMarkup(h(FeedGroup, { entry: entry({ status: "done", ended_at: 1 }), hue: 1, now: Date.now() }));
    expect(html).not.toContain("flow-edge");
    expect(html).toContain("edge-hue");
    expect(runOrb({ status: "done", role: "builder" })).toBeNull();
  });

  it("colors merged green, sent back in info and passed in accent", () => {
    expect(kindClass("merged")).toBe("text-stage-merged");
    expect(kindClass("sent back")).toBe("text-info");
    expect(kindClass("passed")).toBe("text-accent");
    expect(kindClass("asked")).toBe("text-signal");
  });
});

describe("HR's colors", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  const show = async (view: HrView) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(view), { headers: { "content-type": "application/json" } })));
    const el = document.createElement("div");
    document.body.append(el);
    root = createRoot(el);
    await act(async () => root!.render(h(Hr, { project: "acme/widgets", tick: 0 })));
    return el;
  };
  const messages: HrView["messages"] = [
    { id: 1, project: "acme/widgets", ts: 0, who: "owner", text: "add a reviewer", choices: [], status: null },
    { id: 2, project: "acme/widgets", ts: 0, who: "hr", text: "on it", choices: [], status: null },
  ];

  it("shows a moving edge in its bar while it thinks, and edges each side of the chat", async () => {
    const el = await show({ status: "working", messages, attach: null, quietSince: null });
    const bar = el.querySelector("aside > div")!;
    expect(bar.className).toContain("flow-edge flow-edge-top");
    const lines = el.querySelectorAll("ol > li");
    expect(lines[0]!.className).toContain("edge-owner");
    expect(lines[1]!.className).toContain("edge-hr");
    expect(el.querySelector("button.flow-bar")?.textContent).toBe("send");
  });

  it("holds its bar still while it listens", async () => {
    const el = await show({ status: "idle", messages, attach: null, quietSince: null });
    expect(el.querySelector("aside > div")!.className).not.toContain("flow-edge");
  });
});
