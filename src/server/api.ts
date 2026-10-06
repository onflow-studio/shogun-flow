// The API the board talks to, scoped by project: `/api/projects`, then `/api/p/:project/...`
// for one project's state, runs, cards and settings. The inbox, the live updates and the hooks
// span every project. Nothing here reads a run or a card of another project than the one asked for.
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { agentsInUse } from "../adapters/agents.ts";
import { runChecks, type Check } from "../checks.ts";
import { saveConfig, type Config } from "../config.ts";
import type { Db } from "../core/db.ts";
import type { DispatchPlan, Machine, MachineLimits, Mode } from "../core/dispatcher.ts";
import type { Role } from "../core/roles.ts";
import type { RunManager } from "../core/runs.ts";
import { issueRef } from "../core/outcome.ts";
import type { Card, CodeHost, Sessions, Tracker } from "../core/types.ts";
import { WEB_DIR } from "../paths.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".png": "image/png" };

/** One repository the daemon serves. */
export interface Served {
  /** The repository's slug: every run, card and event carries it. */
  project: string;
  repo: string;
  baseBranch: string;
  config: Config;
  tracker: Tracker;
  codeHost: CodeHost;
  runs: RunManager;
  roles(): Role[];
  rolesDir: string;
  ntfyCheck: Check;
  plan: (DispatchPlan & { at: number; error: string | null }) | null;
}

export interface ApiDeps {
  db: Db;
  sessions: Sessions;
  projects(): Served[];
  /** Repositories on the list that could not be served, and why. */
  problems(): Array<{ repo: string; error: string }>;
  mode(project: string): Mode;
  setMode(project: string, mode: Mode): void;
  machine(project: Served): Machine & { limits: MachineLimits };
  /** The cap over every project. */
  maxAgents(): number;
  dispatch(): Promise<void>;
  /** Reads the list of projects again. */
  reload(): Promise<void>;
  changed(): void;
  listeners: Set<() => void>;
  /** The board's origin while it runs from vite. */
  devOrigin?: string;
}

export function makeApi(d: ApiDeps): Hono {
  const { db } = d;
  const app = new Hono();

  // Agents run with their prompts off, so nothing but this machine's own board may talk to the
  // daemon: local Host only (DNS rebinding), same origin, JSON bodies only (no form posts).
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return c.text("forbidden", 403);
    if (c.req.method !== "GET") {
      const origin = c.req.header("origin");
      if (origin && origin !== `http://${host}` && origin !== d.devOrigin) return c.text("forbidden", 403);
      if (!(c.req.header("content-type") ?? "").includes("application/json")) return c.text("JSON only", 415);
    }
    await next();
  });

  const served = (c: Context): Served => {
    const name = c.req.param("project");
    const p = d.projects().find((x) => x.project === name);
    if (!p) throw new NotFound(`no project ${name}`);
    return p;
  };
  /** A run or a card of another project is as good as missing. */
  const runOf = (p: Served, id: string) => {
    const run = db.getRun(id);
    if (!run || run.project !== p.project) throw new NotFound("not found");
    return run;
  };
  const cardOf = (p: Served, id: string): Card => {
    const card = db.getCard(Number(id));
    if (!card || card.project !== p.project) throw new NotFound("not found");
    return card;
  };
  app.onError((e, c) => {
    if (e instanceof NotFound) return c.json({ error: e.message }, 404);
    return c.json({ error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : e.message }, 400);
  });

  const settingsView = (config: Config) => ({ maxAgents: config.dispatch.maxAgents, readyLabel: config.tracker.readyLabel, model: config.agent.model, permissions: config.agent.permissions ?? null, comment: config.tracker.comment, holdLabel: config.tracker.holdLabel, autoMerge: config.merge.auto, mergeMethod: config.merge.method });

  // ---- every project ----

  app.get("/api/projects", (c) =>
    c.json({
      maxAgents: d.maxAgents(),
      live: db.liveRuns().length,
      projects: d.projects().map((p) => ({ project: p.project, repo: p.repo, baseBranch: p.baseBranch, mode: d.mode(p.project), runs: db.liveRuns(p.project).length, cards: db.openCards(undefined, p.project).length })),
      problems: d.problems(),
    }),
  );

  app.post("/api/projects/reload", async (c) => {
    await d.reload();
    d.changed();
    return c.json({ projects: d.projects().map((p) => p.project), problems: d.problems() });
  });

  /** Every served project's open cards, oldest first. */
  const inbox = () => {
    const names = new Set(d.projects().map((p) => p.project));
    return db.openCards().filter((card) => names.has(card.project)).map((card) => ({ ...card, run: db.getRun(card.run_id) }));
  };
  app.get("/api/inbox", (c) => c.json({ cards: inbox() }));

  /** The board's first page with more than one project: each project in a row, the machine, today's tokens, every card. */
  app.get("/api/overview", (c) => {
    const now = Date.now();
    const today = new Date(now).setHours(0, 0, 0, 0);
    const projects = d.projects();
    const tokens = new Map(projects.map((p) => [p.project, db.tokensSince(today, p.project)]));
    // `live` counts every run on the machine, served or not, as the cap does; the tokens add up the rows.
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const u of tokens.values()) for (const k of Object.keys(total) as Array<keyof typeof total>) total[k] += u[k];
    return c.json({
      maxAgents: d.maxAgents(),
      live: db.liveRuns().length,
      machine: projects[0] ? d.machine(projects[0]) : null,
      tokensToday: total,
      projects: projects.map((p) => ({
        project: p.project,
        mode: d.mode(p.project),
        permissions: p.config.agent.permissions ?? null,
        maxAgents: p.config.dispatch.maxAgents,
        runs: db.liveRuns(p.project).length,
        queue: p.plan ? p.plan.start.length + p.plan.waiting.length : 0,
        held: p.plan?.held ?? null,
        touches: db.touchStats(30, now, p.project),
        tokensToday: tokens.get(p.project),
      })),
      problems: d.problems(),
      cards: inbox(),
    });
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let wake: (() => void) | null = null;
      const listener = () => wake?.();
      d.listeners.add(listener);
      stream.onAbort(() => {
        d.listeners.delete(listener);
        wake?.();
      });
      await stream.writeSSE({ event: "changed", data: "" });
      while (!stream.aborted) {
        // A ping every 25 s keeps the connection open through idle proxies and sleeping tabs.
        const pinged = await new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(true), 25_000);
          wake = () => {
            clearTimeout(t);
            resolve(false);
          };
        });
        if (stream.aborted) break;
        await stream.writeSSE({ event: pinged ? "ping" : "changed", data: "" });
      }
    }),
  );

  // A session knows its run, not its project: the run says which project's manager hears it.
  app.post("/api/hooks/:runId/:event", async (c) => {
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const run = db.getRun(c.req.param("runId"));
    const p = run && d.projects().find((x) => x.project === run.project);
    if (p) await p.runs.onHook(run.id, c.req.param("event"), payload);
    return c.json({ ok: true });
  });

  // ---- one project ----

  app.get("/api/p/:project/state", (c) => {
    const p = served(c);
    const live = db.liveRuns(p.project);
    const recent = db.recentRuns(30, p.project);
    const byId = new Map([...live, ...recent].map((r) => [r.id, r]));
    return c.json({
      project: p.project,
      baseBranch: p.baseBranch,
      mode: d.mode(p.project),
      settings: settingsView(p.config),
      machine: d.machine(p),
      plan: p.plan,
      runs: live,
      recent,
      touches: [7, 30].map((days) => db.touchStats(days, Date.now(), p.project)),
      tokens: [7, 30].map((days) => db.tokenStats(days, Date.now(), p.project)),
      cards: db.openCards(undefined, p.project).map((card) => ({ ...card, run: byId.get(card.run_id) ?? db.getRun(card.run_id) })),
    });
  });

  app.get("/api/p/:project/runs/:id", async (c) => {
    const run = runOf(served(c), c.req.param("id"));
    return c.json({ run, events: db.runEvents(run.id), cards: db.openCards(run.id), screen: await d.sessions.capture(run.session, 200), attach: d.sessions.attachCommand(run.session) });
  });

  app.post("/api/p/:project/runs", async (c) => {
    const p = served(c);
    // GitHub's issues are numbers, Linear's are keys (`ENG-123`).
    const { issue } = z.object({ issue: z.union([z.number().int().positive().transform(String), z.string().regex(/^[\w-]{1,64}$/)]) }).parse(await c.req.json());
    if (!p.config.agent.permissions) throw new Error("choose how agents may act first (settings)");
    const found = await p.tracker.issue(issue);
    if (!found) throw new Error(`${issueRef(issue)} was not found`);
    return c.json({ run: await p.runs.start(found, "owner") });
  });

  app.post("/api/p/:project/runs/:id/reply", async (c) => {
    const p = served(c);
    const run = runOf(p, c.req.param("id"));
    const { text } = z.object({ text: z.string().min(1).max(20_000) }).parse(await c.req.json());
    await p.runs.reply(run.id, text);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/runs/:id/keys", async (c) => {
    const p = served(c);
    const run = runOf(p, c.req.param("id"));
    const { keys } = z.object({ keys: z.array(z.string().regex(/^[\w-]{1,12}$/)).min(1).max(20) }).parse(await c.req.json());
    await p.runs.keys(run.id, keys);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/runs/:id/stop", async (c) => {
    const p = served(c);
    await p.runs.stop(runOf(p, c.req.param("id")).id);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/cards/:id/answer", async (c) => {
    const p = served(c);
    const card = cardOf(p, c.req.param("id"));
    const body = z.object({ option: z.number().int().min(0).optional(), text: z.string().min(1).max(20_000).optional() }).parse(await c.req.json());
    await p.runs.answer(card.id, body);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/cards/:id/dismiss", (c) => {
    const p = served(c);
    p.runs.dismiss(cardOf(p, c.req.param("id")).id);
    return c.json({ ok: true });
  });

  app.post("/api/p/:project/mode", async (c) => {
    const p = served(c);
    const { mode: next } = z.object({ mode: z.enum(["dry", "live"]) }).parse(await c.req.json());
    if (next === "live" && !p.config.agent.permissions) throw new Error("choose how agents may act first (settings)");
    d.setMode(p.project, next);
    db.addEvent(p.project, null, "owner", "mode", next === "live" ? "went live" : "back to a dry run");
    void d.dispatch();
    d.changed();
    return c.json({ mode: next });
  });

  app.post("/api/p/:project/dispatch", async (c) => {
    const p = served(c);
    await d.dispatch();
    return c.json({ plan: p.plan });
  });

  app.post("/api/p/:project/settings", async (c) => {
    const p = served(c);
    const { config } = p;
    const body = z
      .object({ maxAgents: z.number().int().min(1).max(20), readyLabel: z.string().min(1).max(50), model: z.string().max(100).nullable(), permissions: z.enum(["auto", "ask"]), comment: z.boolean(), autoMerge: z.boolean(), mergeMethod: z.enum(["squash", "merge", "rebase"]) })
      .partial()
      .parse(await c.req.json());
    if (body.maxAgents !== undefined) config.dispatch.maxAgents = body.maxAgents;
    if (body.model !== undefined) config.agent.model = body.model?.trim() || null;
    if (body.permissions !== undefined) config.agent.permissions = body.permissions;
    if (body.comment !== undefined) config.tracker.comment = body.comment;
    const autoMergeOn = body.autoMerge === true && !config.merge.auto;
    if (body.autoMerge !== undefined) config.merge.auto = body.autoMerge;
    if (body.mergeMethod !== undefined) config.merge.method = body.mergeMethod;
    const relabelled = body.readyLabel !== undefined && body.readyLabel !== config.tracker.readyLabel;
    if (body.readyLabel !== undefined) config.tracker.readyLabel = body.readyLabel;
    saveConfig(p.repo, config);
    db.addEvent(p.project, null, "owner", "settings", Object.entries(body).map(([k, v]) => `${k}=${String(v)}`).join(" "));
    // Turning auto-merge on makes sure the hold label exists to be put on a pull request.
    if (relabelled) await p.tracker.setup();
    if (autoMergeOn) await p.codeHost.setup();
    void d.dispatch();
    d.changed();
    return c.json({ settings: settingsView(config) });
  });

  app.get("/api/p/:project/roles", (c) => {
    const p = served(c);
    return c.json({ roles: p.roles(), dir: p.rolesDir });
  });
  app.get("/api/p/:project/activity", (c) => c.json({ events: db.events(200, served(c).project) }));
  app.get("/api/p/:project/checks", async (c) => {
    const p = served(c);
    return c.json({ checks: [...(await runChecks(p.repo, agentsInUse(p.config.agent.kind, p.roles()), p.config)), p.ntfyCheck] });
  });

  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: "not found" }, 404);
    const rel = normalize(c.req.path).replace(/^(\.\.[/\\])+/, "");
    const file = join(WEB_DIR, rel);
    const target = file.startsWith(WEB_DIR) && extname(file) && existsSync(file) ? file : join(WEB_DIR, "index.html");
    if (!existsSync(target)) return c.text("the board is not built: run pnpm build", 503);
    return c.body(readFileSync(target), 200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream" });
  });

  return app;
}

class NotFound extends Error {}
