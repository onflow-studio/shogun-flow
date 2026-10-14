import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import type { HomeConfig } from "../src/home.ts";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { SANDBOX_ASK } from "../src/setup.ts";

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

const setupView = (over: Record<string, unknown> = {}) => ({ started: false, sections: [], blockers: [], sharedAutoMerge: false, unprotected: null, phone: { machine: true, on: true, project: true }, probe: { proven: true, failed: false, running: false, detail: "closed" }, preview: { builds: ["12", "14"], plans: ["15"], waiting: 1, error: null }, ...over });

/** A board answering from memory, recording every request. */
function board(opts: { setup?: Record<string, unknown>; start?: (body: unknown) => unknown; repos?: unknown } = {}) {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, body });
      if (path === "/api/projects") return { maxAgents: 3, projects: [{ project: "acme/widgets", mode: "live", runs: 2, cards: 1 }, { project: "acme/gadgets", mode: "dry", runs: 0, cards: 0 }], problems: [] } as T;
      if (method === "GET" && path.endsWith("/setup")) return setupView(opts.setup) as T;
      if (method === "POST" && path.endsWith("/setup/start")) return (opts.start ?? (() => setupView({ started: true })))(body) as T;
      if (method === "POST" && path.endsWith("/setup/probe")) return setupView({ probe: { proven: false, failed: false, running: true, detail: "" } }) as T;
      if (path.startsWith("/api/github/repos")) return (opts.repos ?? { repos: [], exact: null }) as T;
      if (method === "POST" && path === "/api/projects/add") return { project: "acme/sprockets", warning: null } as T;
      throw new Error(`unexpected ${method} ${path}`);
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method !== "GET") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/)![1]!;

describe("Jarvis's setup tools", () => {
  it("are on the tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["list_projects", "setup_status", "start_project", "start_project_anyway", "probe_sandbox", "add_repository"]));
  });

  it("lists the projects in order, with their mode, agents and cards", async () => {
    const r = await runTool("list_projects", {}, board().ctx, new Confirmations());
    expect(r.text).toBe("2 projects: widgets, live, 2 agents at work, 1 card; gadgets, a dry run, 0 agents at work, 0 cards.");
  });

  it("says what blocks a start, the permissions as the owner's own on the Setup page", async () => {
    const b = board({ setup: { blockers: [{ section: "agent", detail: "choose how agents may act" }] } });
    const r = await runTool("setup_status", { project: "gadgets" }, b.ctx, new Confirmations());
    expect(r.text).toContain("Before it can start: choose how agents may act (how agents may act is only the owner's to choose, on the Setup page, never by voice)");
    const start = await runTool("start_project", { project: "gadgets" }, b.ctx, new Confirmations());
    expect(start.text).toMatch(/^It did not work: gadgets cannot start yet/);
    expect(b.posts()).toEqual([]);
  });

  it("starts a project only after the yes", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("start_project", { project: "gadgets" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Start gadgets? It goes live, and agents start on 2 ready issues now.");
    expect(b.posts()).toEqual([]);
    const done = await runTool("start_project", { project: "gadgets", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.text).toBe("Started: gadgets is live.");
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fgadgets/setup/start", body: {} }]);
  });

  it("asks the sandbox probe's question as a second yes of its own before sending sandbox: true", async () => {
    const failed = { probe: { proven: false, failed: true, running: false, detail: "gh's login is readable." } };
    const b = board({
      setup: failed,
      start: (body) => {
        if (!(body as { sandbox?: boolean }).sandbox) throw new Error(`${SANDBOX_ASK} gh's login is readable.`);
        return setupView({ started: true });
      },
    });
    const c = new Confirmations();
    // Not before start_project was refused on it.
    expect((await runTool("start_project_anyway", { project: "gadgets" }, b.ctx, c)).text).toContain("Call start_project for gadgets first");
    const asked = await runTool("start_project", { project: "gadgets" }, b.ctx, c);
    expect(questionOf(asked.text)).toContain("you will be asked once more");
    const first = await runTool("start_project", { project: "gadgets", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(first.acted).toBe(false);
    expect(first.text).toContain(SANDBOX_ASK);
    expect(first.text).toContain("start_project_anyway");
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fgadgets/setup/start", body: {} }]);
    const again = await runTool("start_project_anyway", { project: "gadgets" }, b.ctx, c);
    expect(questionOf(again.text)).toBe("The sandbox probe failed on this machine: gh's login is readable. A session may reach what the sandbox should keep closed. Start gadgets anyway?");
    expect(b.posts()).toHaveLength(1);
    const done = await runTool("start_project_anyway", { project: "gadgets", confirm: tokenOf(again.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(b.posts().at(-1)).toEqual({ method: "POST", path: "/api/p/acme%2Fgadgets/setup/start", body: { sandbox: true } });
  });

  it("runs the probe again after the yes, and says when there is nothing to probe", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("probe_sandbox", { project: "widgets" }, b.ctx, c);
    await runTool("probe_sandbox", { project: "widgets", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/setup/probe", body: {} }]);
    const none = board({ setup: { probe: null } });
    expect((await runTool("probe_sandbox", { project: "widgets" }, none.ctx, new Confirmations())).text).toContain("no sandbox to probe");
  });

  it("adds a repository after the yes: cloned into the folder the search names, or from its clone here", async () => {
    const repo = { slug: "acme/sprockets", archived: false, local: null, served: false, cloneTo: "/Users/alex/code/acme/sprockets", description: null, private: false, hasIssues: true, pushedAt: null };
    const b = board({ repos: { repos: [repo], exact: "acme/sprockets" } });
    const c = new Confirmations();
    const asked = await runTool("add_repository", { repository: "https://github.com/acme/sprockets" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Add acme/sprockets, cloning it into ~/code/acme/sprockets? It lands on its setup page as a dry run: nothing starts.");
    expect(b.posts()).toEqual([]);
    expect(b.sent[0]!.path).toBe("/api/github/repos?q=https%3A%2F%2Fgithub.com%2Facme%2Fsprockets");
    const done = await runTool("add_repository", { repository: "https://github.com/acme/sprockets", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.text).toContain("Added acme/sprockets");
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/projects/add", body: { slug: "acme/sprockets", path: "/Users/alex/code/acme/sprockets", clone: true } }]);

    const local = board({ repos: { repos: [{ ...repo, local: "/home/alex/src/sprockets" }], exact: null } });
    const c2 = new Confirmations();
    const q = await runTool("add_repository", { repository: "acme/sprockets" }, local.ctx, c2);
    expect(questionOf(q.text)).toContain("from its clone at ~/src/sprockets");
    await runTool("add_repository", { repository: "acme/sprockets", confirm: tokenOf(q.text) }, local.ctx, c2);
    expect(local.posts()).toEqual([{ method: "POST", path: "/api/projects/add", body: { slug: "acme/sprockets", path: "/home/alex/src/sprockets" } }]);
  });

  it("asks which one when several match, and refuses one on the list already", async () => {
    const r = (slug: string, served = false) => ({ slug, archived: false, local: null, served, cloneTo: `/Users/alex/code/${slug}` });
    const many = board({ repos: { repos: [r("acme/sprockets"), r("acme/sprockets-old")], exact: null } });
    expect((await runTool("add_repository", { repository: "sprockets" }, many.ctx, new Confirmations())).text).toContain("Which one: acme/sprockets, acme/sprockets-old?");
    const served = board({ repos: { repos: [r("acme/widgets", true)], exact: "acme/widgets" } });
    expect((await runTool("add_repository", { repository: "acme/widgets" }, served.ctx, new Confirmations())).text).toContain("on the list already");
    expect([...many.posts(), ...served.posts()]).toEqual([]);
  });
});

describe("the daemon log endpoint", () => {
  it("answers the log's last entries, a stack kept under its line, from the daemon's home", async () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-log-"));
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "daemon.log"), ["2026-10-15T09:00:00.000Z start", "2026-10-15T09:01:00.000Z dispatch: nothing ready", "2026-10-15T09:02:00.000Z error: monitor: boom", "    at x (y.js:1:1)", ""].join("\n"));
    const db = new Db(":memory:");
    const homeConfig: HomeConfig = { maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: false, server: "https://ntfy.sh" } };
    const project: Served = {
      project: "acme/widgets",
      repo: "/src/widgets",
      baseBranch: "main",
      config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
      tracker: {} as Tracker,
      codeHost: {} as CodeHost,
      runs: { mergeQueue: async () => [], mergeLineView: () => [], parks: () => [] } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
      plan: null,
    };
    const app = makeApi({
      token: "test-token",
      db,
      sessions: {} as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => homeConfig,
      saveHome: () => {},
      reserve: async () => {},
      secrets: new SecretStore("/nonexistent/secrets.json", {}),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
      homeDir: home,
    });
    const get = async (path: string) => (await app.request(path, { headers: { "x-shogun-token": "test-token", host: "127.0.0.1:4700" } })).json() as Promise<{ lines: string[] }>;
    expect((await get("/api/machine/log?n=2")).lines).toEqual(["2026-10-15T09:01:00.000Z dispatch: nothing ready", "2026-10-15T09:02:00.000Z error: monitor: boom", "    at x (y.js:1:1)"]);
    expect((await get("/api/machine/log")).lines).toHaveLength(4);
    expect((await get("/api/machine/log?n=junk")).lines).toHaveLength(4);
    const refused = await app.request("/api/machine/log", { headers: { host: "127.0.0.1:4700" } });
    expect(refused.status).toBe(403);
  });
});
