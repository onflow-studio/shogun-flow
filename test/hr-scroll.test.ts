// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HrMessage, HrView } from "../src/web/api.ts";
import { Hr } from "../src/web/Chat.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const message = (id: number): HrMessage => ({ id, project: "acme/widgets", ts: 0, who: id % 2 ? "owner" : "hr", text: `line ${id}`, choices: [], status: null });
const view: HrView = { status: "ended", messages: Array.from({ length: 30 }, (_, i) => message(i + 1)), attach: null, quietSince: null };

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("HR's chat", () => {
  it("keeps its newest message in view by scrolling its own list, never the page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(view), { headers: { "content-type": "application/json" } })));
    const intoView = vi.fn();
    Element.prototype.scrollIntoView = intoView;
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
    const el = document.createElement("div");
    document.body.append(el);
    root = createRoot(el);
    await act(async () => root!.render(h(Hr, { project: "acme/widgets", tick: 0 })));
    await act(async () => {});

    const list = el.querySelector("ol")!;
    expect(list.textContent).toContain("line 30");
    expect(list.scrollTop).toBe(900);
    expect(intoView).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
