import { Window } from "happy-dom";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { loadRoles } from "../src/core/roles.ts";
import type { MergeItem, RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { App } from "../src/web/App.tsx";
import { Button } from "../src/web/ui.tsx";

// The pages are rendered against the real API, whose database needs node: happy-dom's window is put in place by hand.
const win = new Window({ url: "http://127.0.0.1:4700/" });
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in globalThis || key === "undefined") continue;
  Object.defineProperty(globalThis, key, { configurable: true, get: () => (win as unknown as Record<string, unknown>)[key] });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync(new URL("../src/web/index.css", import.meta.url), "utf8");
const token = (name: string): string => css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, "i"))![1]!;

/** WCAG 2 contrast ratio of two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const hidden = (el: Element): boolean => !!el.closest('[aria-hidden="true"], [hidden]');

/** A control's accessible name, as the tree computes it: labelledby, label, content (hidden parts left out), then title. */
function accessibleName(el: Element): string {
  const by = el.getAttribute("aria-labelledby");
  if (by) return by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" ").trim();
  const label = el.getAttribute("aria-label");
  if (label?.trim()) return label.trim();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const labels = [...(el.id ? el.ownerDocument.querySelectorAll(`label[for="${el.id}"]`) : []), el.closest("label")].filter(Boolean) as Element[];
    const text = labels.map((l) => content(l)).join(" ").trim();
    return text || el.getAttribute("placeholder")?.trim() || el.getAttribute("title")?.trim() || "";
  }
  return content(el).trim() || el.getAttribute("title")?.trim() || "";
}

function content(el: Node): string {
  if (el.nodeType === 3) return el.textContent ?? "";
  if (!(el instanceof Element) || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("hidden")) return "";
  if (el.getAttribute("role") === "img") return el.getAttribute("aria-label") ?? "";
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return "";
  return [...el.childNodes].map(content).join(" ");
}

const CONTROLS = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="switch"], [role="tab"], [role="menuitem"], [role="button"], [role="link"]';

/** Every control on the page without a name. */
function unnamed(root: Element): string[] {
  return [...root.querySelectorAll(CONTROLS)].filter((el) => !hidden(el) && !accessibleName(el)).map((el) => el.outerHTML.slice(0, 160));
}

/** Text that carries meaning set in the dim token: only decoration (hidden) and disabled controls may be. */
function dimText(root: Element): string[] {
  const out: string[] = [];
  for (const el of root.querySelectorAll("*")) {
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join("").trim();
    if (!own || hidden(el) || el.closest(":disabled, [aria-disabled='true']")) continue;
    // The color an element's text takes is the nearest one set: a class or an inline style.
    let at: Element | null = el;
    let dim = false;
    while (at) {
      const style = at.getAttribute("style") ?? "";
      const color = style.match(/(?:^|;)\s*color:\s*([^;]+)/)?.[1];
      const cls = at.getAttribute("class")?.split(/\s+/) ?? [];
      const text = cls.find((c) => /^text-(dim|muted|text|accent|info|signal|warning|danger|bg|stage-[a-z]+)$/.test(c) || /^text-\[/.test(c));
      if (color) {
        dim = color.includes("--color-dim");
        break;
      }
      if (text) {
        dim = text === "text-dim";
        break;
      }
      at = at.parentElement;
    }
    if (dim) out.push(`${own.slice(0, 40)} in ${el.outerHTML.slice(0, 120)}`);
  }
  return out;
}

describe("contrast of the text tokens", () => {
  const grounds = ["bg", "surface", "status", "raised", "header"];
  it("reads at AA (4.5:1) for text and muted text on every ground", () => {
    for (const fg of ["text", "muted"]) for (const bg of grounds) expect(contrast(token(fg), token(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps dim below AA, so it is never used for text that carries meaning", () => {
    expect(contrast(token("dim"), token("bg"))).toBeLessThan(4.5);
    // In the stylesheet, a rule that sets the text in dim is for decoration, a placeholder or a disabled control only.
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /(^|[;\s])color:\s*var\(--color-dim\)/.test(body!)).map(([, sel]) => sel!.trim());
    for (const sel of rules) expect(sel, sel).toMatch(/disabled|::marker|::placeholder/);
  });
});

describe("focus", () => {
  it("stays visible wherever a rule drops the outline", () => {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /outline:\s*none/.test(body!));
    expect(rules.length).toBeGreaterThan(0);
    for (const [, sel, body] of rules) expect(body, sel!.trim()).toMatch(/border-color|box-shadow|background/);
    expect(css).toMatch(/\.btn-primary:focus-visible[^{]*\{[^}]*outline:\s*1px solid var\(--color-accent\)/);
  });
});

describe("a button", () => {
  it("is named by its label, never by its shortcut, which it declares", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(Button, { shortcut: "s" }, "save ", h("span", null, "settings"))));
    const button = el.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("save settings");
    expect(button.getAttribute("aria-keyshortcuts")).toBe("s");
    expect(accessibleName(button)).toBe("save settings");
    act(() => root.unmount());
  });
});

describe("every page of the board", () => {
  const P = "acme/widgets";
  let request: (path: string, init?: RequestInit) => Promise<Response>;
  beforeAll(() => {
    const tmp = () => mkdtempSync(join(tmpdir(), "sf-a11y-"));
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
    const store = secretStore({}, home);
    const tracker = { kind: "github", open: async () => [], setup: async () => {} } as unknown as Tracker;
    const project: Served = {
      project: P,
      repo,
      baseBranch: "main",
      config,
      tracker,
      codeHost: {} as CodeHost,
      runs: { parks: () => [], mergeQueue: async () => [merging], mergeLineView: () => [{ place: 1, issue: "9", title: "issue 9", url: "https://example.com/acme/widgets/issues/9", run: "aaaa0003", role: "reviewer", pr: 4, state: "checks", text: "waiting for checks" }] } as unknown as RunManager,
      roles: () => roles,
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    // A second project, never started: the overview, the switcher and its setup's steps.
    const repo2 = tmp();
    saveConfig(repo2, config);
    const other: Served = { ...project, project: "acme/gadgets", repo: repo2 };
    const now = Date.now();
    const roles = loadRoles(new URL("../roles", import.meta.url).pathname, repo);
    const merging: MergeItem = { issue: "8", title: "issue 8", url: "https://example.com/acme/widgets/issues/8", run: "aaaa0002", role: "builder", pr: 3, prUrl: "https://example.com/acme/widgets/pull/3", review: { verdict: "ok", reason: null }, checks: "green", mergeable: true, held: false, reverts: null, auto: "auto-merge is off", refused: null, doing: null, queued: false, files: 2, at: now };
    const run = { id: "aaaa0001", project: P, issue: "7", title: "issue 7", url: "https://example.com/acme/widgets/issues/7", role: "builder", role_version: "v1", agent: "claude", status: "working" as const, stage: null, pr: null, branch: "b", workdir: "/tmp/w", session: "s", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now, ended_at: null, last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null };
    db.insertRun(run);
    db.insertRun({ ...run, id: "aaaa0002", issue: "8", title: "issue 8", status: "done", outcome: "READY PR 3", pr: 3, ended_at: now });
    db.openCard({ project: P, run_id: "aaaa0001", kind: "ask", question: "which port?", choices: [{ label: "3000" }, { label: "4000", description: "the usual one" }], recommended: 1 });
    db.setSetting(`${P}:started`, "yes");
    const app = makeApi({
      token: "test-token",
      db,
      sessions: { capture: async () => "", attachCommand: () => "" } as unknown as Sessions,
      projects: () => [project, other],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => loadHome(home).maxAgents,
      home: () => loadHome(home),
      saveHome: (c) => saveHome(c, home),
      reserve: async () => {},
      secrets: store,
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    request = async (path, init = {}) => {
      try {
        return await app.request(path, { ...init, headers: { ...(init.headers as Record<string, string>), host: "127.0.0.1:4700", cookie: "shogun_token_4700=test-token" } });
      } catch {
        return new Response(JSON.stringify({ error: "not here" }), { status: 500 });
      }
    };
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => request(String(url), init));
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener() {}
        close() {}
        onerror = null;
        onopen = null;
      },
    );
  });
  afterAll(() => vi.unstubAllGlobals());

  const PAGES = [
    "#/",
    "#/inbox",
    `#/inbox?project=${P}`,
    ...["timeline", "timeline/8", "next", "planning", "development", "development/aaaa0001", "merge", "done", "history", "history/aaaa0002", "activity", "team", "team/builder"].map((x) => `#/p/${P}/${x}`),
    ...["", "/tracker", "/agent", "/dispatch", "/labels", "/roles", "/phone", "/notes", "/checks"].map((x) => `#/p/${P}/settings${x}`),
    ...[1, 2, 3, 4, 5, 6].map((n) => `#/p/acme/gadgets/setup/step-${n}`),
    "#/add",
  ];
  it("names every control and sets no meaningful text in dim, page after page", async () => {
    const settle = async () => {
      for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    };
    location.hash = `#/p/${P}/timeline`;
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(h(App)));
    const found: Record<string, { unnamed: string[]; dim: string[] }> = {};
    for (const page of PAGES) {
      location.hash = page;
      await settle();
      expect(el.querySelector("header"), `${page}: ${el.innerHTML.slice(0, 300)}`).not.toBeNull();
      // The controls the tree used to read without a name carry one of their own.
      const labelled = [...el.querySelectorAll("button.btn, a.subnav-row")].filter((x) => !x.getAttribute("aria-label")).map((x) => x.outerHTML.slice(0, 160));
      const problems = { unnamed: [...unnamed(el), ...labelled], dim: dimText(el) };
      if (problems.unnamed.length || problems.dim.length) found[page] = problems;
    }
    // The project selector's list, open.
    await act(async () => el.querySelector<HTMLButtonElement>("button.selector")!.click());
    await settle();
    expect(el.querySelector('[role="dialog"][aria-label="projects"]')).not.toBeNull();
    const selector = { unnamed: unnamed(el), dim: dimText(el) };
    if (selector.unnamed.length || selector.dim.length) found.selector = selector;
    await act(async () => el.querySelector<HTMLButtonElement>("button.selector")!.click());
    // The help, over the last page.
    await act(async () => (el.querySelector('button[aria-label="help"]') as HTMLButtonElement).click());
    await settle();
    expect(el.textContent).toContain("a second layer, for what a push or a gh call means");
    const help = { unnamed: unnamed(el), dim: dimText(el) };
    if (help.unnamed.length || help.dim.length) found.help = help;
    expect(found).toEqual({});
    act(() => root.unmount());
  }, 20_000);
});
