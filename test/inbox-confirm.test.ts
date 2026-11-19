// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REPORT_CHOICES } from "../src/core/report-answer.ts";
import { taskChoices, taskText } from "../src/core/tasks.ts";
import type { Run } from "../src/core/types.ts";
import { resetAnswering } from "../src/web/answering.ts";
import type { BoardCard, Overview } from "../src/web/api.ts";
import { pressChoice } from "../src/web/arm.ts";
import { InboxView } from "../src/web/InboxView.tsx";
import type { BoardViewProps } from "../src/web/Shell.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  resetAnswering();
  document.body.replaceChildren();
});

describe("a choice that asks a second press", () => {
  it("arms on the first press and acts on the same press again; a choice without the flag acts at once", () => {
    expect(REPORT_CHOICES.every((c) => c.confirm)).toBe(true);
    expect(pressChoice(null, REPORT_CHOICES, 2)).toEqual({ act: false, armed: 2 });
    expect(pressChoice(2, REPORT_CHOICES, 2)).toEqual({ act: true, armed: null });
    expect(pressChoice(2, REPORT_CHOICES, 0)).toEqual({ act: false, armed: 0 });
    expect(pressChoice(null, [{ label: "3000" }, { label: "8081" }], 1)).toEqual({ act: true, armed: null });
  });
});

it("never merges, starts a builder or starts readers from a report card on one key press or one click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => Response.json(String(path).includes("/merge") ? { pullRequests: [], method: "squash", holdLabel: null } : { ok: true }));
  vi.stubGlobal("fetch", fetch);
  const run = { id: "r1", project: "acme/widgets", issue: "52", title: "Add a health endpoint", role: "builder", status: "done", pr: 218, ended_at: Date.now() } as Run;
  const card = { id: 7, project: "acme/widgets", run_id: "r1", issue: null, ts: Date.now(), kind: "report", question: "PR #218 is ready, reviewed, nothing must change", detail: null, choices: REPORT_CHOICES, recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run } as BoardCard;
  const props: BoardViewProps = { project: null, projects: ["acme/widgets"], overview: { cards: [card], snoozed: [] } as unknown as Overview, state: null, id: String(card.id), search: { query: "", onQuery: () => {}, project: null }, tick: 0, roleIndex: () => 0, onError: () => {} };
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(h(InboxView, props)));
  const answers = () => fetch.mock.calls.filter(([path]) => String(path).includes("/cards/7/answer"));
  const key = (k: string) => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

  // "c" is "merge once green": the first press arms it, and nothing is posted.
  await key("c");
  expect(answers()).toHaveLength(0);
  expect(button("Yes, merge once green")).toBeTruthy();
  // Another letter moves the arm, and still posts nothing.
  await key("a");
  await key("b");
  expect(answers()).toHaveLength(0);
  expect(button("Yes, read it again")).toBeTruthy();
  expect(button("Yes, merge once green")).toBeUndefined();
  // "Not yet" disarms.
  await act(async () => button("Not yet")!.click());
  expect(button("Yes, read it again")).toBeUndefined();
  // One click on a button arms it; the second acts.
  await act(async () => button("send it back to a builder")!.click());
  expect(answers()).toHaveLength(0);
  await act(async () => button("Yes, send it back to a builder")!.click());
  expect(answers()).toHaveLength(1);
  expect(answers()[0]![1]).toMatchObject({ body: JSON.stringify({ option: 0 }) });
  // The same letter twice acts. (This view is given a fixed overview, so the card the first answer took off the board is
  // listed again; the store that holds it back is the board's, and starts over here.)
  resetAnswering();
  await key("c");
  await key("c");
  expect(answers()).toHaveLength(2);
  expect(answers()[1]![1]).toMatchObject({ body: JSON.stringify({ option: 2 }) });
  await act(async () => root.unmount());
});

it("shows the owner's task as their own, with the issue's description, and closes it only on Done's second press", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The card endpoint has not answered: the card alone says it is a task.
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const issue = { id: "120", title: "Rotate the staging keys", body: "Goal. New keys in staging. Done when. The deploy passes.", url: "https://github.com/acme/widgets/issues/120", labels: ["human task"] };
  const card = { id: 9, project: "acme/widgets", run_id: null, issue: "120", ts: Date.now(), kind: "task", ...taskText(issue), choices: taskChoices(issue, { complete: true, unlabel: true }), recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: null } as BoardCard;
  const props: BoardViewProps = { project: null, projects: ["acme/widgets"], overview: { cards: [card], snoozed: [] } as unknown as Overview, state: null, id: String(card.id), search: { query: "", onQuery: () => {}, project: null }, tick: 0, roleIndex: () => 0, onError: () => {} };
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(h(InboxView, { ...props, only: "tasks" })));
  const detail = el.querySelector("[data-open-card]")!;
  expect(detail.querySelector(".ix-kind")!.textContent).toBe("Your task");
  expect(detail.querySelector(".ix-kind")!.getAttribute("data-task")).toBe("true");
  expect(el.querySelector(".ix-item .ix-kind")!.textContent).toBe("Your task");
  expect(detail.querySelector(".ix-h")!.textContent).toBe("Rotate the staging keys");
  const text = detail.querySelector("[data-issue-text]")!;
  expect(text.querySelector("h3")!.textContent).toBe("The issue");
  expect(text.textContent).toContain("New keys in staging.");
  expect(text.querySelector("strong")!.textContent).toBe("Goal.");
  expect(text.querySelector("a.ix-src")!.getAttribute("href")).toBe(issue.url);
  expect(detail.querySelector("[data-agent-note]")).toBeNull();
  expect(detail.querySelector("textarea")).toBeNull();
  const buttons = () => [...detail.querySelectorAll("[data-actions] button")].map((b) => b.textContent?.trim());
  expect(buttons()).toEqual(["Done", "Not mine", "Snooze 4 h"]);
  const answers = () => fetch.mock.calls.filter(([path]) => String(path).includes("/cards/9/answer"));
  const button = (label: string) => [...detail.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
  await act(async () => button("Done").click());
  expect(answers()).toHaveLength(0);
  await act(async () => button("Yes, Done").click());
  expect(answers()).toHaveLength(1);
  expect(answers()[0]![1]).toMatchObject({ body: JSON.stringify({ option: 0 }) });
  await act(async () => root.unmount());
});
