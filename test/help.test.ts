import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CLOSED, CLOSED_WRITE, CREDENTIALS } from "../src/adapters/claude.ts";
import { permissionsPrompt } from "../src/trust.ts";
import { Help } from "../src/web/Help.tsx";
import { docs, type HelpSection, helpShortcuts, TRUST, TRUST_BREAKS } from "../src/web/help.ts";
import { DocsLink } from "../src/web/ui.tsx";

const noop = () => {};

describe("help", () => {
  it("says how to stop the daemon, and that runs carry on in tmux", () => {
    const html = renderToStaticMarkup(h(Help, { many: false, ready: "ready", hold: "hold", onClose: noop }));
    expect(html).toContain("shogun-flow stop");
    expect(html).toMatch(/go on in tmux/);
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

  it("names every path closed to a session's file tools in the help, the README and the setup question", () => {
    const html = renderToStaticMarkup(h(Help, { many: false, ready: "ready", hold: "hold", onClose: noop }));
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const cli = permissionsPrompt().replace(/\s+/g, " ");
    // The usual tools' logins are named one by one in the README, and as a few in the help and the setup question.
    const paths = [...CLOSED, ...CLOSED_WRITE].map((p) => p.replace(/\/\*\*$/, "")).filter((p) => !/^~\/\.(zshrc|zprofile|bashrc|profile|bash_profile)$/.test(p) && p !== "~/.claude.json" && !CREDENTIALS.includes(p) && !CREDENTIALS.includes(`${p}/**`));
    for (const p of CREDENTIALS.map((c) => c.replace(/\/\*\*$/, ""))) expect(readme, p).toContain(`\`${p}\``);
    for (const p of ["~/.netrc", "~/.git-credentials", "~/.npmrc", "~/.docker/config.json", "~/.kube"]) {
      expect(html, p).toContain(p);
      expect(cli, p).toContain(p);
    }
    for (const p of paths) {
      expect(html, p).toContain(p);
      expect(cli, p).toContain(p);
      expect(readme, p).toContain(`\`${p}\``);
    }
    for (const p of [".zshrc", ".zprofile", ".bashrc", ".profile", ".bash_profile"]) expect(readme, p).toContain(`\`~/${p}\``);
    for (const text of [html, cli]) expect(text).toContain("shell profiles");
    expect(readme).not.toMatch(/inside their worktree/);
  });

  it("says what the owner trusts in the same words in the help and the README", () => {
    const html = renderToStaticMarkup(h(Help, { many: false, ready: "ready", hold: "hold", onClose: noop })).replace(/&#x27;/g, "'");
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replace(/`/g, "").toLowerCase();
    for (const text of [TRUST, TRUST_BREAKS]) {
      expect(html).toContain(text);
      expect(readme).toContain(text.toLowerCase());
    }
  });

  it("links the README's sections on GitHub", () => {
    expect(docs("the-board")).toBe("https://github.com/onflow-studio/shogun-flow#the-board");
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const s of ["the-board", "what-it-does", "roles", "merging-from-the-board", "several-repositories"]) {
      const heading = readme.split("\n").some((l) => /^#+ /.test(l) && l.replace(/^#+ /, "").toLowerCase().replace(/ /g, "-") === s);
      expect(heading, s).toBe(true);
    }
  });

  it("has a section for every page's \"how this works\", and opens at it marked", () => {
    const sections: HelpSection[] = ["what-it-does", "the-board", "roles", "merging-from-the-board", "how-agents-may-act", "several-repositories"];
    for (const at of sections) {
      const html = renderToStaticMarkup(h(Help, { many: true, ready: "ready", hold: "hold", at, onClose: noop }));
      expect(html).toContain(`data-help="${at}" data-at="true"`);
      expect(html.match(/data-at=/g)).toHaveLength(1);
      expect(html).toContain(`href="${docs(at)}"`);
    }
  });

  it("opens the help on the board first, the README second", () => {
    const html = renderToStaticMarkup(h(DocsLink, { section: "roles" }));
    expect(html).toMatch(/<button[^>]*>how this works<\/button>/);
    expect(html).toContain(`href="${docs("roles")}"`);
    expect(html.indexOf("how this works")).toBeLessThan(html.indexOf("README"));
  });
});
