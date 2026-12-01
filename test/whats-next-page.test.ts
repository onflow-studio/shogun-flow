// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { HrView } from "../src/core/hr.ts";
import { TalkOnPlan, WhatsNext, WhatsNextBlocks } from "../src/web/WhatsNext.tsx";
import type { LinedUpIssue, NowItem, WhatsNextView } from "../src/whatsnext.ts";

const P = "acme/widgets";
const MIN = 60_000;
const lined = (id: string, title: string, waits: string | null = null): LinedUpIssue => ({ id, title, url: `https://example.com/acme/widgets/issues/${id}`, waits });
const now = (issue: string, over: Partial<NowItem> = {}): NowItem => ({ issue, title: `Issue ${issue}`, url: `https://example.com/acme/widgets/issues/${issue}`, run: `r${issue}`, role: "builder", stage: "building", word: "building", place: null, since: Date.now() - 25 * MIN, held: null, ...over });

describe("the What's next page", () => {
  const chat: HrView = { status: "none", messages: [], attach: null, quietSince: null };
  const render = (view: WhatsNextView) => {
    const html = renderToStaticMarkup(h(WhatsNextBlocks, { project: P, view, busy: null, onAnswer: () => {}, onError: () => {} }));
    return new DOMParser().parseFromString(html, "text/html");
  };
  const titles = (doc: Document) => [...doc.querySelectorAll(".label-caps")].map((x) => x.textContent);
  const empty: WhatsNextView = { goal: "", role: { exists: true, on: false }, suggestions: [], now: [], linedUp: { build: [], plan: [], next: [] }, error: null, chat };

  it("shows calm blocks: the goal, the suggestions, now; with nothing in motion and nothing lined up, one line says both", () => {
    const doc = render(empty);
    expect(titles(doc)).toEqual(["goal", "suggestions", "now"]);
    expect(doc.querySelector("[data-whats-next-goal]")!.textContent).toContain("no goal yet: write one so the product manager reads the backlog against it");
    const none = doc.querySelector("[data-no-suggestions]")!;
    expect(none.textContent).toContain("no suggestions. ask the product manager on Backlog, or it reads the backlog every 6 hours when it is on.");
    expect(none.querySelector("[data-pm-off]")!.textContent).toContain("it is off in this project.");
    expect(none.querySelector("[data-pm-off] button")!.textContent).toBe("turn on");
    expect(none.querySelector("a")!.getAttribute("href")).toMatch(/team\/product-manager$/);
    expect(doc.querySelector("[data-nothing-now]")!.textContent).toBe("nothing in motion and nothing lined up: accept a suggestion, or queue issues on Planning.");
    // With the role on, no hint to turn it on.
    expect(render({ ...empty, role: { exists: true, on: true } }).querySelector("[data-no-suggestions]")!.textContent).not.toContain("turn on");
  });

  it("gives each suggestion one row: the title verbatim, the move in plain words, why under it, accept and reject", () => {
    const doc = render({
      ...empty,
      goal: "ship the checkout",
      suggestions: [{ card: 7, issue: "12", title: "Fix the <checkout> total", url: "https://example.com/acme/widgets/issues/12", move: "build", line: "build it now", what: "queue #12 to build", why: "it blocks the goal", body: null, ts: Date.now() - 60_000, autoAt: null, refused: null }],
      linedUp: { build: [], plan: [], next: [lined("13", "Dark mode"), lined("14", "Export")] },
    });
    expect(titles(doc)).toEqual(["goal", "suggestions · 1", "now", "lined up"]);
    const row = doc.querySelector('[data-suggestion="7"]')!;
    expect(row.querySelector("a.verbatim")!.textContent).toBe("Fix the <checkout> total");
    expect(row.querySelector("[data-move]")!.textContent).toBe("build it now");
    expect(row.textContent).toContain("it blocks the goal");
    expect([...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["accept", "reject"]);
    // Nothing in motion, something lined up: the now block says so in two words and the rows follow.
    expect(doc.querySelector("[data-nothing-now]")!.textContent).toBe("nothing in motion.");
    expect([...doc.querySelectorAll('[data-lined-up="next"]')].map((x) => x.textContent)).toEqual(["next 1#13Dark mode", "next 2#14Export"]);
  });

  it("gives a proposed new issue a row with no ref, its title and first lines, and the reason when it cannot be filed as written", () => {
    const base = { card: 8, issue: "", url: null, move: "file" as const, line: "file it and build it", what: "file and build a new issue: Export the cart", why: "The owner wants the cart in a spreadsheet.", body: "The owner wants the cart in a spreadsheet.", ts: Date.now() - 60_000, autoAt: null };
    const doc = render({ ...empty, suggestions: [{ ...base, title: "Export the cart", refused: null }, { ...base, card: 9, title: "Too long", refused: "a title of at most 250 characters (this one has 300)" }] });
    const row = doc.querySelector('[data-suggestion="8"]')!;
    expect(row.textContent).toContain("new issue");
    expect(row.textContent).not.toContain("#");
    expect(row.querySelector("span.verbatim.text-text")!.textContent).toBe("Export the cart");
    expect(row.querySelector("[data-move]")!.textContent).toBe("file it and build it");
    expect(row.textContent).toContain("The owner wants the cart in a spreadsheet.");
    expect(row.querySelector("[data-refused]")).toBeNull();
    expect([...row.querySelectorAll("button")].map((b) => b.hasAttribute("disabled"))).toEqual([false, false]);
    const refused = doc.querySelector('[data-suggestion="9"]')!;
    expect(refused.querySelector("[data-refused]")!.textContent).toBe("cannot be filed as written: a title of at most 250 characters (this one has 300)");
    expect([...refused.querySelectorAll("button")].map((b) => b.hasAttribute("disabled"))).toEqual([true, false]);
  });

  it("lists what is being worked on now with its stage and time, each a link to its run, and what each lined-up issue waits for", () => {
    const doc = render({
      ...empty,
      now: [now("20"), now("21", { since: Date.now() - 3 * MIN }), now("22", { role: "reviewer", stage: "line", word: "in the merge line at place 1", place: 1 }), now("23", { role: "ci-fixer", stage: "fixing", word: "fixing checks", held: "waits for you: which port?" })],
      linedUp: { build: [lined("31", "Faster totals", "waits for #21"), lined("30", "Dark mode", "waits for #20"), lined("32", "Export", "waits for #22"), lined("33", "Smaller fonts", "next free place")], plan: [], next: [] },
    });
    expect(titles(doc)).toEqual(["goal", "suggestions", "now · 4", "lined up"]);
    const rows = [...doc.querySelectorAll("[data-now]")];
    expect(rows.map((r) => r.getAttribute("data-now-stage"))).toEqual(["building", "building", "line", "fixing"]);
    // The stage word at the left is the pipeline's, a chip that explains the finer state (its first text is the word, the popover's words follow it in the markup); the finer state reads at the right when it says more.
    expect(rows.map((r) => r.querySelector("[data-explain]")!.firstChild!.textContent)).toEqual(["building", "building", "ready", "reviewing"]);
    expect(rows.map((r) => r.querySelector("[data-explain]")!.getAttribute("data-explain"))).toEqual(["now:building", "now:building", "now:line", "now:fixing"]);
    expect(rows.map((r) => r.querySelector("[data-now-word]")?.textContent ?? null)).toEqual([null, null, "in the merge line at place 1", "fixing checks"]);
    expect(rows.map((r) => r.querySelector("a")!.getAttribute("href"))).toEqual(["#/development/r20", "#/development/r21", "#/development/r22", "#/development/r23"]);
    expect(rows[0]!.querySelector("a")!.textContent).toBe("Issue 20");
    expect(rows[0]!.querySelector("[data-elapsed]")!.textContent).toMatch(/^25m \d\ds$/);
    expect(rows[1]!.querySelector("[data-elapsed]")!.textContent).toMatch(/^3m \d\ds$/);
    // The role only when it is not the builder; a run held on the owner says so in two words, linking to the inbox, the question itself one hover away.
    expect(rows[0]!.querySelector("[data-role]")).toBeNull();
    expect(rows[2]!.querySelector("[data-role]")!.textContent).toBe("reviewer");
    expect(rows[0]!.querySelector("[data-held]")).toBeNull();
    const held = rows[3]!.querySelector("[data-held]")!;
    expect(held.textContent).toBe("waits for you");
    expect(held.getAttribute("href")).toBe("#/inbox");
    expect(held.getAttribute("title")).toBe("waits for you: which port?");
    // The lined-up rows in the order given (the dispatcher's), each with its wait.
    expect([...doc.querySelectorAll('[data-lined-up="build"]')].map((x) => [x.querySelector("a")!.textContent, x.querySelector("[data-waits]")!.textContent])).toEqual([
      ["Faster totals", "waits for #21"],
      ["Dark mode", "waits for #20"],
      ["Export", "waits for #22"],
      ["Smaller fonts", "next free place"],
    ]);
  });

  it("says nothing lined up after these while work is in motion", () => {
    const doc = render({ ...empty, now: [now("20")] });
    expect(titles(doc)).toEqual(["goal", "suggestions", "now · 1", "lined up"]);
    expect(doc.body.textContent).toContain("nothing lined up after these.");
  });

  it("says when the issues could not be read", () => {
    const doc = render({ ...empty, linedUp: null, error: "could not read the issues: gh is not logged in" });
    expect(titles(doc)).toEqual(["goal", "suggestions", "now", "lined up"]);
    expect(doc.body.textContent).toContain("could not read the issues: gh is not logged in");
  });
});

describe("What's next without a chat", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const chat: HrView = { status: "idle", messages: [{ id: 1, project: P, ts: Date.now(), who: "pm", text: "Build the export first.", choices: [], status: null }], attach: null, quietSince: null };
  const view: WhatsNextView = { goal: "", role: { exists: true, on: true }, suggestions: [], now: [], linedUp: { build: [], plan: [], next: [] }, error: null, chat };

  it("renders no product manager chat, only a link to the Backlog page", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (asked.push(String(url)), new Response(JSON.stringify(view), { headers: { "content-type": "application/json" } }))));
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(WhatsNext, { project: P, tick: 0, onError: () => {} })));
    await act(async () => {});
    expect(el.querySelector("[data-whats-next-goal]")).toBeTruthy();
    expect(el.querySelector("textarea")).toBeNull();
    expect(el.querySelector('[aria-label="product manager"]')).toBeNull();
    expect(el.textContent).not.toContain("Build the export first.");
    expect(asked.some((u) => /\/pm(\?|$)/.test(u))).toBe(false);
    const talk = el.querySelector("[data-talk-on-plan]")!;
    expect(talk.textContent).toBe("Sort the backlog, or talk to your product manager →");
    expect(talk.getAttribute("href")).toBe(`#/plan?project=${P}`);
    act(() => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  });

  it("links to Plan with every project picked too", () => {
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(h(TalkOnPlan, { project: null })), "text/html");
    expect(doc.querySelector("a")!.getAttribute("href")).toBe("#/plan");
  });
});
