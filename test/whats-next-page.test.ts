// @vitest-environment happy-dom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HrView } from "../src/core/hr.ts";
import { WhatsNextBlocks } from "../src/web/WhatsNext.tsx";
import type { WhatsNextView } from "../src/whatsnext.ts";

const P = "acme/widgets";

describe("the What's next page", () => {
  const chat: HrView = { status: "none", messages: [], attach: null, quietSince: null };
  const render = (view: WhatsNextView) => {
    const html = renderToStaticMarkup(h(WhatsNextBlocks, { project: P, view, busy: null, onAnswer: () => {}, onError: () => {} }));
    return new DOMParser().parseFromString(html, "text/html");
  };
  const empty: WhatsNextView = { goal: "", role: { exists: true, on: false }, suggestions: [], linedUp: { build: [], plan: [], next: [] }, error: null, chat };

  it("shows three calm blocks: the goal, the suggestions, what is lined up; each empty in one line", () => {
    const doc = render(empty);
    expect([...doc.querySelectorAll(".label-caps")].map((x) => x.textContent)).toEqual(["goal", "suggestions", "lined up"]);
    expect(doc.querySelector("[data-whats-next-goal]")!.textContent).toContain("no goal yet: write one so the product manager reads the backlog against it");
    const none = doc.querySelector("[data-no-suggestions]")!;
    expect(none.textContent).toContain("no suggestions. ask the product manager in the chat, or it reads the backlog every 6 hours when it is on.");
    expect(none.querySelector("[data-pm-off]")!.textContent).toContain("it is off in this project.");
    expect(none.querySelector("[data-pm-off] button")!.textContent).toBe("turn on");
    expect(none.querySelector("a")!.getAttribute("href")).toMatch(/team\/product-manager$/);
    expect(doc.body.textContent).toContain("nothing lined up: accept a suggestion, or queue issues on Planning.");
    // With the role on, no hint to turn it on.
    expect(render({ ...empty, role: { exists: true, on: true } }).querySelector("[data-no-suggestions]")!.textContent).not.toContain("turn on");
  });

  it("gives each suggestion one row: the title verbatim, the move in plain words, why under it, accept and reject", () => {
    const doc = render({
      ...empty,
      goal: "ship the checkout",
      suggestions: [{ card: 7, issue: "12", title: "Fix the <checkout> total", url: "https://example.com/acme/widgets/issues/12", move: "build", line: "build it now", what: "queue #12 to build", why: "it blocks the goal", ts: Date.now() - 60_000, autoAt: null }],
      linedUp: { build: [], plan: [], next: [{ id: "13", title: "Dark mode", url: "https://example.com/acme/widgets/issues/13" }, { id: "14", title: "Export", url: "https://example.com/acme/widgets/issues/14" }] },
    });
    expect([...doc.querySelectorAll(".label-caps")].map((x) => x.textContent)).toEqual(["goal", "suggestions · 1", "lined up"]);
    const row = doc.querySelector('[data-suggestion="7"]')!;
    expect(row.querySelector("a.verbatim")!.textContent).toBe("Fix the <checkout> total");
    expect(row.querySelector("[data-move]")!.textContent).toBe("build it now");
    expect(row.textContent).toContain("it blocks the goal");
    expect([...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["accept", "reject"]);
    expect([...doc.querySelectorAll('[data-lined-up="next"]')].map((x) => x.textContent)).toEqual(["next 1#13Dark mode", "next 2#14Export"]);
  });

  it("says when the issues could not be read", () => {
    const doc = render({ ...empty, linedUp: null, error: "could not read the issues: gh is not logged in" });
    expect(doc.body.textContent).toContain("could not read the issues: gh is not logged in");
  });
});
