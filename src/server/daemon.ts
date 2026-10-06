// Wiring: the adapters, the run manager, the two loops (dispatch and monitor) and the API the
// board talks to. Bound to 127.0.0.1 only.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { agentsInUse, makeAgents } from "../adapters/agents.ts";
import { shq } from "../adapters/exec.ts";
import { GithubTracker } from "../adapters/github.ts";
import { machineGauge } from "../adapters/machine.ts";
import { ntfySetup } from "../adapters/ntfy.ts";
import { Tmux } from "../adapters/tmux.ts";
import { WorktreeWorkspace } from "../adapters/worktree.ts";
import { runChecks } from "../checks.ts";
import { ensureDataDir, saveConfig, type Config } from "../config.ts";
import { Db } from "../core/db.ts";
import { heldReason, planDispatch, type DispatchPlan, type Mode } from "../core/dispatcher.ts";
import { loadRoles } from "../core/roles.ts";
import { RunManager } from "../core/runs.ts";
import { BUILT_IN_ROLES, GUARD_BIN, HOOK_BIN, repoPaths, WEB_DIR } from "../paths.ts";

const MONITOR_SEC = 15;
/** How often the machine is measured between dispatches. */
const MEASURE_SEC = 10;
/** The tmux socket sessions live on; tests point it elsewhere. */
const TMUX_SOCKET = process.env.SHOGUN_TMUX_SOCKET || "shogun";
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".png": "image/png" };

export interface Daemon {
  url: string;
  /** "live" once the owner went live; a new repository starts as a dry run. */
  mode: Mode;
  stop(): Promise<void>;
}

/** The daemon already serving this repository, when its process is alive. */
export function runningDaemon(repo: string): { port: number; pid: number } | null {
  const file = repoPaths(repo).daemon;
  if (!existsSync(file)) return null;
  try {
    const d = JSON.parse(readFileSync(file, "utf8")) as { port: number; pid: number };
    process.kill(d.pid, 0);
    return d;
  } catch {
    return null;
  }
}

export async function startDaemon(repo: string, config: Config): Promise<Daemon> {
  const paths = repoPaths(repo);
  ensureDataDir(repo);
  const db = new Db(paths.db);
  const sessions = new Tmux(TMUX_SOCKET);
  const agents = makeAgents();
  const roles = () => loadRoles(BUILT_IN_ROLES, paths.roles);
  const tracker = new GithubTracker(
    repo,
    () => ({ ready: config.tracker.readyLabel, plan: config.tracker.planLabel, working: config.tracker.workingLabel, review: config.tracker.reviewLabel, hold: config.tracker.holdLabel }),
    () => config.tracker.comment,
  );
  const info = await tracker.repoInfo();
  const project = info.slug;
  const baseBranch = config.workspace.baseBranch ?? info.baseBranch;
  const workspace = new WorktreeWorkspace(repo, baseBranch, paths.worktrees);

  // ---- live updates ----
  const listeners = new Set<() => void>();
  let pending: NodeJS.Timeout | null = null;
  const changed = () => {
    pending ??= setTimeout(() => {
      pending = null;
      for (const l of listeners) l();
    }, 100);
  };

  const ntfy = ntfySetup(config.notify.ntfy, process.env);
  const node = shq(process.execPath);
  const runs = new RunManager({
    db,
    project,
    baseBranch,
    dataDir: paths.data,
    tracker,
    workspace,
    agent: agents[config.agent.kind],
    agents,
    sessions,
    notifiers: ntfy.notifier ? [ntfy.notifier] : [],
    roles,
    settings: () => ({ permissions: config.agent.permissions ?? "ask", model: config.agent.model, review: config.roles.review, ciFixer: config.roles.ciFixer, merge: config.merge }),
    // A run the monitor starts is a new start like the dispatcher's: same mode, same cap, same machine
    // guard. It waits while a dispatch runs, and a start still preparing its workspace holds a place.
    mayStart: (): boolean => !dispatching && mode() === "live" && new Set(db.liveRuns().map((r) => r.issue)).size + runs.startsInProgress() < config.dispatch.maxAgents && heldReason(gauge.last(), limits()) === null,
    hookCommand: (event) => `${node} ${shq(HOOK_BIN)} ${event}`,
    guardCommand: `${node} ${shq(GUARD_BIN)}`,
    env: (runId) => ({ SHOGUN_RUN_ID: runId, SHOGUN_DAEMON_FILE: paths.daemon, SHOGUN_BASE_BRANCH: baseBranch, SHOGUN_PROJECT: project }),
    changed,
  });

  // ---- loops ----
  const mode = (): Mode => (db.setting("mode") === "live" ? "live" : "dry");
  let plan: (DispatchPlan & { at: number; error: string | null }) | null = null;
  let dispatching = false;
  let wasHolding = false;
  const gauge = await machineGauge();
  const limits = () => ({ maxLoadPerCore: config.dispatch.maxLoadPerCore, minFreeMemory: config.dispatch.minFreeMemory });

  async function dispatch(): Promise<void> {
    if (dispatching) return;
    dispatching = true;
    try {
      const ready = await tracker.ready();
      const toPlan = config.roles.plan ? await tracker.toPlan() : [];
      const next = planDispatch({ mode: mode(), cap: config.dispatch.maxAgents, ready, toPlan, live: db.liveRuns().map((r) => r.issue), starting: runs.startsInProgress(), machine: await gauge.refresh(), limits: limits() });
      plan = { ...next, at: Date.now(), error: null };
      // Only new starts are held: nothing here touches a session that already runs.
      const holding = next.mode === "live" && next.held !== null && next.waiting.some((w) => w.reason === next.held);
      if (holding && !wasHolding) db.addEvent(project, null, "dispatcher", "dispatch.held", next.held!);
      if (!holding && wasHolding) db.addEvent(project, null, "dispatcher", "dispatch.resumed", "the machine has room again");
      wasHolding = holding;
      if (next.mode === "live") {
        for (const issue of next.start) {
          await (next.planning.includes(issue.number) ? runs.plan(issue, "dispatcher") : runs.start(issue, "dispatcher")).catch((e) => db.addEvent(project, null, "dispatcher", "start.error", `#${issue.number}: ${(e as Error).message}`));
        }
      }
    } catch (e) {
      plan = { mode: mode(), start: [], planning: [], waiting: [], free: 0, held: null, at: Date.now(), error: (e as Error).message };
    } finally {
      dispatching = false;
      changed();
    }
  }

  const timers = [
    setInterval(() => void dispatch(), config.dispatch.intervalSec * 1000),
    setInterval(() => void runs.monitor().catch((e) => db.addEvent(project, null, "monitor", "monitor.error", (e as Error).message)), MONITOR_SEC * 1000),
    setInterval(() => void gauge.refresh().catch(() => {}), MEASURE_SEC * 1000),
  ];
  void dispatch();
  void runs.monitor().catch(() => {});

  // ---- API ----
  const app = new Hono();
  const devOrigin = process.env.SHOGUN_DEV_ORIGIN;

  // Agents run with their prompts off, so nothing but this machine's own board may talk to the
  // daemon: local Host only (DNS rebinding), same origin, JSON bodies only (no form posts).
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return c.text("forbidden", 403);
    if (c.req.method !== "GET") {
      const origin = c.req.header("origin");
      if (origin && origin !== `http://${host}` && origin !== devOrigin) return c.text("forbidden", 403);
      if (!(c.req.header("content-type") ?? "").includes("application/json")) return c.text("JSON only", 415);
    }
    await next();
  });
  app.onError((e, c) => c.json({ error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : e.message }, 400));

  const settingsView = () => ({ maxAgents: config.dispatch.maxAgents, readyLabel: config.tracker.readyLabel, model: config.agent.model, permissions: config.agent.permissions ?? null, comment: config.tracker.comment, holdLabel: config.tracker.holdLabel, autoMerge: config.merge.auto, mergeMethod: config.merge.method });

  app.get("/api/state", (c) => {
    const live = db.liveRuns();
    const recent = db.recentRuns();
    const byId = new Map([...live, ...recent].map((r) => [r.id, r]));
    return c.json({
      project,
      baseBranch,
      mode: mode(),
      settings: settingsView(),
      machine: { ...gauge.last(), limits: limits() },
      plan,
      runs: live,
      recent,
      touches: [7, 30].map((days) => db.touchStats(days)),
      tokens: [7, 30].map((days) => db.tokenStats(days)),
      cards: db.openCards().map((card) => ({ ...card, run: byId.get(card.run_id) ?? db.getRun(card.run_id) })),
    });
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let wake: (() => void) | null = null;
      const listener = () => wake?.();
      listeners.add(listener);
      stream.onAbort(() => {
        listeners.delete(listener);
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

  app.post("/api/hooks/:runId/:event", async (c) => {
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    await runs.onHook(c.req.param("runId"), c.req.param("event"), payload);
    return c.json({ ok: true });
  });

  app.get("/api/runs/:id", async (c) => {
    const run = db.getRun(c.req.param("id"));
    if (!run) return c.json({ error: "not found" }, 404);
    return c.json({ run, events: db.runEvents(run.id), cards: db.openCards(run.id), screen: await sessions.capture(run.session, 200), attach: sessions.attachCommand(run.session) });
  });

  app.post("/api/runs", async (c) => {
    const { issue } = z.object({ issue: z.number().int().positive() }).parse(await c.req.json());
    if (!config.agent.permissions) throw new Error("choose how agents may act first (settings)");
    const found = await tracker.issue(issue);
    if (!found) throw new Error(`#${issue} was not found`);
    return c.json({ run: await runs.start(found, "owner") });
  });

  app.post("/api/runs/:id/reply", async (c) => {
    const { text } = z.object({ text: z.string().min(1).max(20_000) }).parse(await c.req.json());
    await runs.reply(c.req.param("id"), text);
    return c.json({ ok: true });
  });

  app.post("/api/runs/:id/keys", async (c) => {
    const { keys } = z.object({ keys: z.array(z.string().regex(/^[\w-]{1,12}$/)).min(1).max(20) }).parse(await c.req.json());
    await runs.keys(c.req.param("id"), keys);
    return c.json({ ok: true });
  });

  app.post("/api/runs/:id/stop", async (c) => {
    await runs.stop(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/cards/:id/answer", async (c) => {
    const body = z.object({ option: z.number().int().min(0).optional(), text: z.string().min(1).max(20_000).optional() }).parse(await c.req.json());
    await runs.answer(Number(c.req.param("id")), body);
    return c.json({ ok: true });
  });

  app.post("/api/cards/:id/dismiss", (c) => {
    runs.dismiss(Number(c.req.param("id")));
    return c.json({ ok: true });
  });

  app.post("/api/mode", async (c) => {
    const { mode: next } = z.object({ mode: z.enum(["dry", "live"]) }).parse(await c.req.json());
    if (next === "live" && !config.agent.permissions) throw new Error("choose how agents may act first (settings)");
    db.setSetting("mode", next);
    db.addEvent(project, null, "owner", "mode", next === "live" ? "went live" : "back to a dry run");
    void dispatch();
    changed();
    return c.json({ mode: next });
  });

  app.post("/api/dispatch", async (c) => {
    await dispatch();
    return c.json({ plan });
  });

  app.post("/api/settings", async (c) => {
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
    saveConfig(repo, config);
    db.addEvent(project, null, "owner", "settings", Object.entries(body).map(([k, v]) => `${k}=${String(v)}`).join(" "));
    // Turning auto-merge on makes sure the hold label exists to be put on a pull request.
    if (relabelled || autoMergeOn) await tracker.setup();
    void dispatch();
    changed();
    return c.json({ settings: settingsView() });
  });

  app.get("/api/roles", (c) => c.json({ roles: roles(), dir: paths.roles }));
  app.get("/api/activity", (c) => c.json({ events: db.events(200) }));
  app.get("/api/checks", async (c) => c.json({ checks: [...(await runChecks(repo, agentsInUse(config.agent.kind, roles()))), ntfy.check] }));

  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: "not found" }, 404);
    const rel = normalize(c.req.path).replace(/^(\.\.[/\\])+/, "");
    const file = join(WEB_DIR, rel);
    const target = file.startsWith(WEB_DIR) && extname(file) && existsSync(file) ? file : join(WEB_DIR, "index.html");
    if (!existsSync(target)) return c.text("the board is not built: run pnpm build", 503);
    return c.body(readFileSync(target), 200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream" });
  });

  // ---- serve ----
  const { server, port } = await listen(app, config.port);
  writeFileSync(paths.daemon, JSON.stringify({ port, pid: process.pid }));
  db.addEvent(project, null, "shogun", "daemon.start", `serving ${project} on port ${port}`);

  return {
    url: `http://127.0.0.1:${port}`,
    mode: mode(),
    stop: async () => {
      for (const t of timers) clearInterval(t);
      rmSync(paths.daemon, { force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Listens on 127.0.0.1, taking the next free port when the configured one is in use. */
async function listen(app: Hono, first: number): Promise<{ server: ReturnType<typeof serve>; port: number }> {
  for (let port = first; port < first + 20; port++) {
    const server = await new Promise<ReturnType<typeof serve> | null>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
      s.once("listening", () => resolve(s));
      s.once("error", (e: NodeJS.ErrnoException) => (e.code === "EADDRINUSE" ? resolve(null) : reject(e)));
    });
    if (server) return { server, port };
  }
  throw new Error(`no free port between ${first} and ${first + 19}`);
}
