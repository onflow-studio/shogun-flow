// A long cycling run of the built board in headless Chromium: every page of both fixture projects
// and the board's own, the project selector, `[` `]` and a chip's popover, for `--minutes`, with a
// long-task observer on. It fails when the main thread is held longer than `--limit` ms on `--repeats`
// separate visits to one page (one by default: any task over the limit), when the page stops answering,
// or when requestAnimationFrame keeps running on a page with no orb on it. A busy machine stalls every
// page once at random; a slow page is slow each time it is opened.
//
// No port is opened: Chromium talks over a pipe (`--remote-debugging-pipe`) and every request the page
// makes is answered in this process by the real API over fixture data (`board-fixture.ts`).
//
//   pnpm build && pnpm cycle --minutes 20
//
// `--single-process` runs it as one process, as inside a sandbox that refuses its helpers. `--no-sandbox` keeps
// its processes but drops Chromium's own sandbox, for a container that cannot give it one (with `/dev/shm` left alone,
// as Docker's is small).
// The browser: `$CHROME`, else Playwright's headless shell, else Chrome or Chromium where they install.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fixtureApi, HOST, PROJECTS, TOKEN } from "./board-fixture.ts";

const { values: args } = parseArgs({ options: { minutes: { type: "string", default: "20" }, limit: { type: "string", default: "200" }, repeats: { type: "string", default: "1" }, step: { type: "string", default: "1500" }, chrome: { type: "string" }, "single-process": { type: "boolean", default: false }, "no-sandbox": { type: "boolean", default: false } } });
const MINUTES = Number(args.minutes);
const LIMIT = Number(args.limit);
const REPEATS = Math.max(1, Number(args.repeats));
const STEP_MS = Number(args.step);
const ORIGIN = `http://${HOST}`;

function findChrome(): string {
  if (args.chrome) return args.chrome;
  if (process.env.CHROME) return process.env.CHROME;
  const cache = process.platform === "darwin" ? join(homedir(), "Library/Caches/ms-playwright") : join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) {
    const shells = readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse();
    for (const d of shells) {
      for (const sub of readdirSync(join(cache, d))) {
        // `chrome-headless-shell` on macOS and newer builds, `headless_shell` on Linux in older ones.
        for (const name of ["chrome-headless-shell", "headless_shell"]) {
          const bin = join(cache, d, sub, name);
          if (existsSync(bin)) return bin;
        }
      }
    }
  }
  const known = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  const found = known.find((p) => existsSync(p));
  if (!found) throw new Error("no Chromium found: set CHROME to its binary");
  return found;
}

// ---- the DevTools protocol over the pipe ----

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string }; sessionId?: string };

class Cdp {
  private next = 1;
  private waiting = new Map<number, { ok(v: Record<string, unknown>): void; fail(e: Error): void }>();
  private handlers = new Map<string, (params: Record<string, unknown>, sessionId?: string) => void>();
  private buffer = "";
  constructor(private out: NodeJS.WritableStream, input: NodeJS.ReadableStream) {
    input.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      let end: number;
      while ((end = this.buffer.indexOf("\0")) >= 0) {
        const m = JSON.parse(this.buffer.slice(0, end)) as Message;
        this.buffer = this.buffer.slice(end + 1);
        if (m.id !== undefined) {
          const w = this.waiting.get(m.id);
          this.waiting.delete(m.id);
          if (m.error) w?.fail(new Error(m.error.message));
          else w?.ok(m.result ?? {});
        } else if (m.method) this.handlers.get(m.method)?.(m.params ?? {}, m.sessionId);
      }
    });
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = this.next++;
    this.out.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    return new Promise((ok, fail) => this.waiting.set(id, { ok: ok as (v: Record<string, unknown>) => void, fail }));
  }
  on(method: string, handler: (params: Record<string, unknown>, sessionId?: string) => void): void {
    this.handlers.set(method, handler);
  }
}

// ---- what runs in the page ----

/** The long-task observer, and a count of animation frames asked for, kept on `window.__cycle`. */
const OBSERVER = `(() => {
  const c = (window.__cycle = { long: [], frames: 0, who: {} });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    const w = (new Error().stack || "").split("\\n").slice(2, 5).map((l) => l.trim().replace(location.origin, "")).join(" < ");
    c.who[w] = (c.who[w] || 0) + 1;
    return raf((t) => { c.frames++; cb(t); });
  };
  const types = PerformanceObserver.supportedEntryTypes || [];
  const type = types.includes("long-animation-frame") ? "long-animation-frame" : "longtask";
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.duration < 100) continue;
      const scripts = (e.scripts || []).filter((s) => s.duration >= 10).map((s) => (s.invoker || "") + " " + (s.sourceFunctionName || "(anonymous)") + " " + (s.sourceURL || "").replace(location.origin, "") + ":" + s.sourceCharPosition + " " + Math.round(s.duration) + "ms");
      c.long.push({ ms: Math.round(e.duration), at: location.hash, scripts });
    }
  }).observe({ type, buffered: true });
})();`;

const PAGES = ["timeline", "planning", "development", "merge", "done", "history", "activity", "team", "settings", "settings/agent", "settings/roles"];
const ROUTES = [
  "#/",
  "#/status",
  "#/inbox",
  "#/activity",
  "#/machine",
  "#/next",
  `#/plan?project=${PROJECTS[0]}`,
  `#/plan?project=${PROJECTS[0]}&mode=triage`,
  ...PROJECTS.flatMap((p) => PAGES.map((v) => `#/p/${p}/${v}`)),
];

/** One step of the cycle, as page script: a route, the selector opened and closed, a chip hovered, a key. */
function stepScript(i: number): { kind: string; js?: string; key?: string } {
  if (i % 7 === 3) return { kind: "selector", js: `document.querySelector('[aria-haspopup="dialog"]')?.click(); setTimeout(() => document.querySelector('[aria-haspopup="dialog"]')?.click(), 400)` };
  if (i % 11 === 5) return { kind: "key", key: i % 2 ? "]" : "[" };
  if (i % 5 === 1) return { kind: "chip", js: `(() => { const el = document.querySelector("[data-explain]"); el?.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" })); setTimeout(() => el?.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" })), 600); })()` };
  // A timeline line opened and closed, and a `more` unfolded and folded, so the depths are driven too.
  if (i % 13 === 7) return { kind: "line", js: `(() => { const el = document.querySelector("[data-issue][aria-expanded]"); el?.click(); setTimeout(() => el?.click(), 600); })()` };
  if (i % 17 === 9) return { kind: "more", js: `(() => { const el = document.querySelector("[data-fold] > button"); el?.click(); setTimeout(() => el?.click(), 700); })()` };
  // The first project's timeline often, as the tab that froze was on its home.
  const route = i % 3 === 0 ? `#/p/${PROJECTS[0]}/timeline` : ROUTES[i % ROUTES.length]!;
  return { kind: route, js: `location.hash = ${JSON.stringify(route)}` };
}

// ---- the run ----

async function main(): Promise<number> {
  const app = fixtureApi();
  const profile = mkdtempSync(join(tmpdir(), "shogun-cycle-"));
  const bin = findChrome();
  const chrome = spawn(bin, ["--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1440,900", `--user-data-dir=${profile}`, ...(args["single-process"] ? ["--single-process", "--no-sandbox"] : args["no-sandbox"] ? ["--no-sandbox", "--disable-dev-shm-usage"] : []), "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let stderr = "";
  chrome.stderr!.on("data", (d: Buffer) => void (stderr = (stderr + d.toString()).slice(-4000)));
  const exited = new Promise<number | null>((done) => chrome.once("exit", (code) => done(code)));
  const cdp = new Cdp(chrome.stdio[3] as NodeJS.WritableStream, chrome.stdio[4] as NodeJS.ReadableStream);
  const failures: string[] = [];
  const note = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

  try {
    const version = await Promise.race([cdp.send<{ product: string }>("Browser.getVersion"), exited.then(() => Promise.reject(new Error(`the browser exited: ${stderr}`)))]);
    note(`${version.product} (${bin})`);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const page = <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) => cdp.send<T>(method, params, sessionId);

    // Every request is answered here: the board's from the API, anything else refused.
    cdp.on("Fetch.requestPaused", (p) => {
      const req = p.request as { url: string; method: string; headers: Record<string, string>; postData?: string };
      const id = p.requestId as string;
      void (async () => {
        if (!req.url.startsWith(ORIGIN)) return page("Fetch.failRequest", { requestId: id, errorReason: "BlockedByClient" });
        const path = req.url.slice(ORIGIN.length);
        if (path.startsWith("/api/events")) {
          // The stream, cut short: one change, then the browser opens it again in 3 s, as a busy daemon would wake the board.
          const body = Buffer.from("retry: 3000\nevent: changed\ndata: \n\n").toString("base64");
          return page("Fetch.fulfillRequest", { requestId: id, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/event-stream" }], body });
        }
        const res = await app.request(path, { method: req.method, headers: { ...req.headers, host: HOST, "x-shogun-token": TOKEN }, ...(req.postData ? { body: req.postData } : {}) });
        const body = Buffer.from(await res.arrayBuffer()).toString("base64");
        const responseHeaders = [...res.headers].map(([name, value]) => ({ name, value }));
        return page("Fetch.fulfillRequest", { requestId: id, responseCode: res.status, responseHeaders, body });
      })().catch((e: Error) => note(`request ${req.url}: ${e.message}`));
    });
    cdp.on("Runtime.exceptionThrown", (p) => note(`page error: ${JSON.stringify((p.exceptionDetails as { exception?: { description?: string } }).exception?.description ?? p).slice(0, 300)}`));

    await page("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await page("Runtime.enable");
    await page("Page.enable");
    await page("Page.addScriptToEvaluateOnNewDocument", { source: OBSERVER });
    await page("Page.navigate", { url: `${ORIGIN}/#/` });

    /** The page's answer, or null when it gives none in `ms`: the main thread is held. */
    const ask = async <T>(expression: string, ms = 5000): Promise<T | null> => {
      const answer = page<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }).then((r) => r.result.value);
      return Promise.race([answer, new Promise<null>((done) => setTimeout(() => done(null), ms))]);
    };
    await new Promise((done) => setTimeout(done, 3000));

    const until = Date.now() + MINUTES * 60_000;
    let seen = 0;
    // Which visit each page is on (a visit starts when the page's address changes), and the visits on
    // which it held the main thread past the limit, with what held it.
    let visit = 0;
    let lastHash = "";
    const visitOf = new Map<string, number>();
    const over = new Map<string, Map<number, string[]>>();
    let firstHeap = 0;
    let firstNodes = 0;
    for (let i = 0; Date.now() < until; i++) {
      const step = stepScript(i);
      const t0 = Date.now();
      if (step.key) {
        await page("Input.dispatchKeyEvent", { type: "keyDown", key: step.key, text: step.key });
        await page("Input.dispatchKeyEvent", { type: "keyUp", key: step.key });
      } else await ask(step.js!);
      await new Promise((done) => setTimeout(done, STEP_MS));
      const pulse = await ask<{ long: Array<{ ms: number; at: string; scripts: string[] }>; orbs: number; hash: string }>(`(() => ({ long: window.__cycle.long, orbs: document.querySelectorAll("canvas").length, hash: location.hash }))()`);
      if (!pulse) {
        const held = Date.now() - t0;
        failures.push(`the page stopped answering after step ${i} (${step.kind}), for over ${Math.round(held / 1000)} s`);
        note(failures.at(-1)!);
        const back = await ask<string>("location.hash", 60_000);
        if (!back) break;
        continue;
      }
      if (pulse.hash !== lastHash) [visit, lastHash] = [visit + 1, pulse.hash];
      visitOf.set(pulse.hash, visit);
      for (const t of pulse.long.slice(seen)) {
        note(`[long-task] ${t.ms}ms on ${t.at} ${t.scripts.join(" | ")}`);
        if (t.ms <= LIMIT) continue;
        const visits = over.get(t.at) ?? new Map<number, string[]>();
        const v = visitOf.get(t.at) ?? visit;
        visits.set(v, [...(visits.get(v) ?? []), `${t.ms} ms on ${t.at}: ${t.scripts.join(" | ") || "no script named"}`]);
        over.set(t.at, visits);
      }
      seen = pulse.long.length;
      // With no orb on the page for a whole second, nothing should ask for frames, beyond a transition or two.
      if (pulse.orbs === 0) {
        const quiet = await ask<{ frames: number; who: string[]; orbs: number }>(
          `new Promise((done) => { const c = window.__cycle; c.frames = 0; c.who = {}; setTimeout(() => done({ frames: c.frames, who: Object.entries(c.who).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w, n]) => n + "x " + w), orbs: document.querySelectorAll("canvas").length }), 1000); })`,
          10_000,
        );
        if (quiet && quiet.orbs === 0 && quiet.frames > 10) {
          failures.push(`${quiet.frames} animation frames in a second on ${pulse.hash}, which shows no orb, asked by ${quiet.who.join(" ; ")}`);
          note(failures.at(-1)!);
        }
      }
      if (i % 40 === 0) {
        const heap = await page<{ usedSize: number }>("Runtime.getHeapUsage");
        const dom = await page<{ nodes: number; jsEventListeners: number }>("Memory.getDOMCounters");
        if (!firstHeap) [firstHeap, firstNodes] = [heap.usedSize, dom.nodes];
        note(`step ${i}: heap ${(heap.usedSize / 1e6).toFixed(1)} MB (first ${(firstHeap / 1e6).toFixed(1)}), ${dom.nodes} nodes (first ${firstNodes}), ${dom.jsEventListeners} listeners, on ${pulse.hash}`);
      }
    }
    for (const [at, visits] of over) {
      if (visits.size >= REPEATS) for (const tasks of visits.values()) failures.push(...tasks);
      else note(`${at} went over ${LIMIT} ms on ${visits.size} visit${visits.size === 1 ? "" : "s"}, under the ${REPEATS} that fail`);
    }
    const passed = REPEATS === 1 ? `no task over ${LIMIT} ms` : `no page over ${LIMIT} ms on ${REPEATS} visits`;
    note(failures.length ? `${failures.length} failures` : `${MINUTES} min: ${passed}`);
  } finally {
    chrome.kill();
    await exited;
    rmSync(profile, { recursive: true, force: true });
  }
  for (const f of failures) console.error(`FAIL ${f}`);
  return failures.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(2);
  },
);
