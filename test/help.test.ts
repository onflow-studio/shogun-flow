import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Help } from "../src/web/Help.tsx";
import { docs, helpShortcuts, statusShortcuts } from "../src/web/help.ts";
import type { View } from "../src/web/route.ts";

const VIEWS: View[] = ["overview", "home", "inbox", "planning", "development", "merge", "done", "history", "team", "settings", "setup", "add"];
const noop = () => {};

describe("help", () => {
  it("says how to stop the daemon, and that runs carry on in tmux", () => {
    const html = renderToStaticMarkup(h(Help, { many: false, ready: "ready", hold: "hold", onClose: noop }));
    expect(html).toContain("shogun-flow stop");
    expect(html).toMatch(/go on in tmux/);
  });

  it("lists every shortcut the status bar shows, on every page", () => {
    for (const many of [false, true])
      for (const view of VIEWS)
        for (const needs of [0, 2]) {
          const help = helpShortcuts(many).map((s) => s.keys);
          for (const s of statusShortcuts(view, needs, many)) expect(help).toContain(s.keys);
        }
  });

  it("shows the inbox's keys in the status bar only while the inbox has cards", () => {
    expect(statusShortcuts("inbox", 2, false).map((s) => s.keys)).toContain("j k");
    expect(statusShortcuts("inbox", 0, false).map((s) => s.keys)).not.toContain("j k");
    expect(statusShortcuts("home", 2, false).map((s) => s.keys)).not.toContain("a b c");
  });

  it("names the overview's key only with more than one project", () => {
    expect(helpShortcuts(false).map((s) => s.keys)).not.toContain("g a");
    expect(helpShortcuts(true).map((s) => s.keys)).toContain("g a");
  });

  it("every `g` key the board acts on is in the help", () => {
    const app = readFileSync(new URL("../src/web/App.tsx", import.meta.url), "utf8");
    const keys = [...app.matchAll(/key: "([a-z])"/g)].map((m) => `g ${m[1]}`);
    expect(keys.length).toBeGreaterThan(8);
    for (const k of keys) expect(helpShortcuts(true).map((s) => s.keys)).toContain(k);
  });

  it("shows the shortcuts, the labels by their names, the cards, the outcomes, the guard and the owner's decisions", () => {
    const html = renderToStaticMarkup(h(Help, { many: false, ready: "go", hold: "keep", onClose: noop }));
    for (const text of ["keyboard", "g h", "j k", "esc", "go", "keep", "shogun:plan", "prompt on screen", "plan ready", "READY PR", "REVIEW CHANGES", "gh pr merge", "only the owner decides", "secrets"]) expect(html).toContain(text);
    expect(html).toContain('role="dialog"');
  });

  it("links the README's sections on GitHub", () => {
    expect(docs("the-board")).toBe("https://github.com/onflow-studio/shogun-flow#the-board");
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const s of ["the-board", "what-it-does", "roles", "merging-from-the-board", "several-repositories"]) {
      const heading = readme.split("\n").some((l) => /^#+ /.test(l) && l.replace(/^#+ /, "").toLowerCase().replace(/ /g, "-") === s);
      expect(heading, s).toBe(true);
    }
  });
});
