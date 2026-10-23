// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { inboxItem } from "../src/inbox.ts";
import type { BoardCard } from "../src/web/api.ts";
import { ItemDetail } from "../src/web/Inbox.tsx";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("sends an inbox reply on Enter and leaves Shift+Enter for a new line", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const card = { id: 1, project: "acme/widgets", run_id: null, issue: "52", ts: Date.now(), kind: "ask", question: "Which port should the service use?", detail: null, choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: null } as BoardCard;
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(h(ItemDetail, { item: inboxItem(card), merge: undefined, roleIndex: () => 0, onBack: () => {}, onError: () => {}, mergeArmed: false, setMergeArmed: () => {}, choiceArmed: null, setChoiceArmed: () => {} })));
  const field = el.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Use 8081");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const newline = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => field.dispatchEvent(newline));
  expect(newline.defaultPrevented).toBe(false);
  expect(fetch.mock.calls.some(([path]) => String(path).includes("/answer"))).toBe(false);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => field.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(true);
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/cards/1/answer"), expect.objectContaining({ body: JSON.stringify({ text: "Use 8081" }) }));
  await act(async () => root.unmount());
});
