// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { MOVES } from "../src/core/proposals.ts";
import { join } from "node:path";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ENDINGS } from "../src/core/outcome.ts";
import { CHIPS, type ChipKind, checksKind, conflictsKind, reviewFacts, reviewKind } from "../src/web/chips.ts";
import { OPEN_DELAY, placePopover } from "../src/web/Explain.tsx";
import { ISSUE_STATES } from "../src/web/history.ts";
import { VERB_HUES } from "../src/web/Inbox.tsx";
import { FLAG, STATE } from "../src/web/Issues.tsx";
import { CHECKS, LINE } from "../src/web/Merge.tsx";
import { STAGES } from "../src/web/route.ts";
import { NextRow, StagePane } from "../src/web/Home.tsx";
import { DOT, Pill } from "../src/web/ui.tsx";
import { PULSES } from "../src/web/ProjectsStrip.tsx";
import { VERDICTS } from "../src/web/Accounts.tsx";
import { NOW_WORDS } from "../src/whatsnext.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SECTIONS = ["what-it-does", "the-board", "roles", "merging-from-the-board", "how-agents-may-act", "several-repositories"];

/** Every chip kind the board can render, read from the definitions the chips are drawn from. */
function rendered(): ChipKind[] {
  const reviews = [
    { verdict: "ok" as const },
    { verdict: "changes" as const },
    { verdict: "none" as const },
    { verdict: "ok" as const, reread: true },
    { verdict: "ok" as const, updated: "main" },
    { verdict: "ok" as const, changed: "a new commit" },
  ];
  return [
    ...Object.keys(CHECKS).map(checksKind),
    checksKind(null),
    ...reviews.map(reviewKind),
    ...[true, false, null].map(conflictsKind),
    ...(["files", "hold-label", "draft", "held", "doing", "paused", "revert", "example", "held-by-you", "auto-merge", "merged:auto", "live", "touches", "tokens", "trigger-label"] as const),
    ...Object.keys(LINE).map((s) => `line:${s}` as ChipKind),
    ...ENDINGS.map((e) => `ending:${e}` as const),
    ...ISSUE_STATES.map((s) => `state:${s}` as const),
    ...Object.keys(VERB_HUES).map((v) => `verb:${v}` as ChipKind),
    ...Object.keys(STAGES).map((s) => `stage:${s}` as ChipKind),
    // What's next's "now" block: a live run's stage in the pipeline's words.
    ...Object.keys(NOW_WORDS).map((s) => `now:${s}` as ChipKind),
    ...Object.keys(DOT).map((s) => `status:${s}` as ChipKind),
    ...Object.keys(FLAG).map((f) => `flag:${f}` as ChipKind),
    ...Object.entries(STATE)
      .filter(([, v]) => v)
      .map(([s]) => `audit:${s}` as ChipKind),
    ...PULSES.map((p) => `pulse:${p}` as ChipKind),
    ...MOVES.map((m) => `proposal:${m}` as ChipKind),
    // The Machine page's accounts: each verdict, the two windows, and the pace, score, weight, pin and live runs beside them.
    ...Object.keys(VERDICTS).map((v) => `verdict:${v}` as ChipKind),
    ...(["window:5h", "window:7d", "pace", "score", "weight", "pinned", "live-runs"] as const),
  ];
}

describe("the chips' dictionary", () => {
  it("has a meaning, what's next and a help section for every chip kind the board can render", () => {
    const kinds = rendered();
    expect(new Set(kinds).size).toBe(Object.keys(CHIPS).length);
    for (const kind of kinds) {
      const c = CHIPS[kind];
      expect(c, kind).toBeDefined();
      expect(c.means, kind).toMatch(/^[A-Za-z].+\.$/);
      expect(c.next, kind).toMatch(/\.$/);
      expect(SECTIONS, kind).toContain(c.help);
    }
  });

  it("says what a review saw and what changed since", () => {
    expect(reviewFacts({ reason: "tests cover it", updated: "main", changed: null })).toEqual(["the reviewer: tests cover it", "updated to main since the review"]);
    expect(reviewFacts({ reason: null })).toEqual([]);
  });

  it("leaves no native title on a chip, and draws every chip through the popover", () => {
    const dir = join(import.meta.dirname, "../src/web");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      const src = readFileSync(join(dir, file), "utf8");
      for (const m of src.matchAll(/<(Pill|Badge|VerbChip|Explain)\b[^>]*>/g)) expect(m[0], `${file}: ${m[0]}`).not.toMatch(/\btitle=/);
      for (const m of src.matchAll(/<\w+\b[^>]*\{\.\.\.\w*\.props\}[^>]*>/g)) expect(m[0], `${file}: ${m[0]}`).not.toMatch(/\btitle=/);
      for (const m of src.matchAll(/<\w+\b[^>]*\bdata-auto-merge\b[^>]*>/g)) expect(m[0], `${file}: ${m[0]}`).toMatch(/\{\.\.\.explain\.props\}/);
      if (file !== "ui.tsx") expect(src, file).not.toMatch(/className=\{?[`"]pill\b/);
      if (file !== "Inbox.tsx") expect(src, file).not.toMatch(/className="verb"/);
    }
  });
});

describe("chips inside a line", () => {
  it("explain the trigger label in Home's next line, and leave no native title on it", () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() => root.render(h(NextRow, { next: { line: "nothing ready: label an issue `ready`", items: [] } })));
    const chip = el.querySelector<HTMLElement>('[data-explain="trigger-label"]')!;
    expect(chip.textContent).toMatch(/^ready/);
    expect(el.querySelector("[title]")).toBeNull();
    act(() => root.unmount());
  });
});

describe("where the popover goes", () => {
  const view = { width: 400, height: 300 };
  it("sits under the chip when there is room", () => {
    expect(placePopover({ left: 20, top: 40, bottom: 60 }, { width: 200, height: 80 }, view)).toEqual({ left: 20, top: 66 });
  });
  it("goes above when there is no room below, and stays on screen at the right edge", () => {
    expect(placePopover({ left: 380, top: 250, bottom: 270 }, { width: 200, height: 80 }, view)).toEqual({ left: 192, top: 164 });
  });
});

describe("a chip's popover", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
  const mount = async () => {
    const el = document.createElement("div");
    document.body.append(el);
    root = createRoot(el);
    await act(async () => root!.render(h(Pill, { hue: "var(--color-info)", moving: true, kind: "checks:pending", facts: ["ci · build: pending"], children: "checks pending" })));
    return el.querySelector<HTMLElement>("[data-explain]")!;
  };
  const tip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
  const pointer = (el: HTMLElement, type: string, pointerType = "mouse") => act(() => void el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType })));

  it("is described for screen readers, with no title", async () => {
    const chip = await mount();
    expect(chip.getAttribute("title")).toBeNull();
    expect(chip.tabIndex).toBe(0);
    const desc = document.getElementById(chip.getAttribute("aria-describedby")!)!;
    expect(desc.textContent).toContain("still running on the code host");
    expect(desc.textContent).toContain("ci · build: pending");
    expect(desc.textContent).toContain("it merges once they're green");
  });

  it("opens after a rest of the mouse, and closes when it leaves", async () => {
    const chip = await mount();
    await pointer(chip, "pointerover");
    expect(tip()).toBeNull();
    await wait(OPEN_DELAY + 50);
    expect(tip()?.textContent).toContain("Auto-merge waits for them to pass.");
    expect(tip()?.textContent).toContain("ci · build: pending");
    expect(tip()?.textContent).toContain("how this works");
    await pointer(chip, "pointerout");
    await wait(250);
    expect(tip()).toBeNull();
  });

  it("opens on keyboard focus and closes on Esc", async () => {
    const chip = await mount();
    await act(() => chip.focus());
    expect(tip()).not.toBeNull();
    await act(() => void chip.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(tip()).toBeNull();
  });

  it("opens on a tap, and a tap elsewhere closes it", async () => {
    const chip = await mount();
    // As a browser that focuses on tap does: pointerdown, then focus, then click.
    await pointer(chip, "pointerdown", "touch");
    await act(() => chip.focus());
    await act(() => void chip.click());
    expect(tip()).not.toBeNull();
    await pointer(document.body, "pointerdown", "touch");
    expect(tip()).toBeNull();
  });

  it("on a label that is a link, the first tap explains and the second follows it", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    root = createRoot(el);
    await act(async () => root!.render(h(StagePane, { s: { key: "building", count: 2, state: "moving", detail: "2 runs" }, href: "#/stage/building" })));
    const pane = el.querySelector<HTMLAnchorElement>("a[data-explain]")!;
    // A click the handler lets through is not cancelled, so the browser follows the link.
    const tap = async () => {
      await pointer(pane, "pointerdown", "touch");
      await act(() => pane.focus());
      let followed = false;
      await act(() => void (followed = pane.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))));
      return followed;
    };
    expect(await tap()).toBe(false);
    expect(tip()).not.toBeNull();
    expect(await tap()).toBe(true);
  });
});
