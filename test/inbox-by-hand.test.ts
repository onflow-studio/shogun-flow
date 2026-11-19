// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { byHandChoices, grantChoices } from "../src/core/grants.ts";
import type { Run } from "../src/core/types.ts";
import { resetAnswering } from "../src/web/answering.ts";
import type { BoardCard, Overview } from "../src/web/api.ts";
import { InboxView } from "../src/web/InboxView.tsx";
import type { BoardViewProps } from "../src/web/Shell.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  resetAnswering();
  document.body.replaceChildren();
});

it("I'll do it shows how to attach to the owner's session, selectable whole, then offers done, go on", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const attach = "tmux -L shogun attach -t owner-r1";
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => Response.json(String(path).includes("/by-hand") ? { attach } : { ok: true }));
  vi.stubGlobal("fetch", fetch);
  const run = { id: "r1", project: "acme/widgets", issue: "7", title: "Take payments at checkout", role: "builder", status: "idle", pr: null, ended_at: null } as Run;
  const card = { id: 7, project: "acme/widgets", run_id: "r1", issue: null, ts: Date.now(), kind: "blocked", question: "the payment test needs Stripe's test key", detail: "NEEDS SECRET: STRIPE_API_KEY", choices: grantChoices(["STRIPE_API_KEY"]), recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run } as BoardCard;
  const props = (c: BoardCard): BoardViewProps => ({ project: null, projects: ["acme/widgets"], overview: { cards: [c], snoozed: [] } as unknown as Overview, state: null, id: String(c.id), search: { query: "", onQuery: () => {}, project: null }, tick: 0, roleIndex: () => 0, onError: () => {} });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(h(InboxView, props(card))));
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  const calls = (part: string) => fetch.mock.calls.filter(([path]) => String(path).includes(part));

  expect(el.querySelector("[data-attach]")).toBeNull();
  await act(async () => button("I'll do it")!.click());
  expect(calls("/cards/7/by-hand")).toHaveLength(1);
  expect(calls("/cards/7/answer")).toHaveLength(0);
  const line = el.querySelector("[data-attach] .select-all");
  expect(line?.textContent).toBe(attach);

  // The card's new choices, once the board reads it again: the command stays, and done, go on answers the card.
  await act(async () => root.render(h(InboxView, props({ ...card, choices: byHandChoices(["STRIPE_API_KEY"], attach) }))));
  expect(el.querySelector("[data-attach] .select-all")?.textContent).toBe(attach);
  expect(button("I'll do it")).toBeUndefined();
  await act(async () => button("done, go on")!.click());
  expect(calls("/cards/7/answer")).toHaveLength(1);
  expect(calls("/cards/7/answer")[0]![1]).toMatchObject({ body: JSON.stringify({ option: 0 }) });
  await act(async () => root.unmount());
});
