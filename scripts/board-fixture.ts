// A board to drive without a daemon: the real API (`makeApi`) over an in-memory database filled with
// fictional work in two projects, serving the built board from dist/web. Nothing runs: the tracker,
// the code host, the workspace and the sessions answer empty. `scripts/cycle-board.ts` drives it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Phone } from "../src/adapters/ntfy.ts";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { loadRoles } from "../src/core/roles.ts";
import { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { BUILT_IN_ROLES } from "../src/paths.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

export const TOKEN = "fixture-token";
export const HOST = "127.0.0.1:4700";
/** Three projects, one per sentence Home can say: widgets asks questions, gadgets moves, tools stalled with nothing to do. */
export const PROJECTS = ["acme/widgets", "acme/gadgets", "acme/tools"];

/** Anything asked of it answers empty: a tracker, code host, workspace or sessions with nothing in them. */
function empty<T>(kind: string): T {
  return new Proxy({ kind } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : async () => []) }) as T;
}

const MIN = 60_000;
const ROLES = ["builder", "reviewer", "ci-fixer", "planner"];

function run(project: string, n: number, over: Partial<Run>): Run {
  const now = Date.now();
  return {
    id: `${project.split("/")[1]}-${n}-${over.role ?? "builder"}`, project, issue: String(n), title: `Sample issue ${n}: tidy the widget list`, url: `https://github.com/${project}/issues/${n}`, role: "builder", role_version: "v1", agent: "claude", status: "done", stage: null, pr: null,
    branch: `shogun/${n}`, workdir: "/tmp/fixture", session: `sf-${n}`, session_id: null, resumes: 0, resumed_at: null, last_message: "READY PR 1", outcome: "ready", started_at: now - 90 * MIN, ended_at: now - 60 * MIN,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 120_000, tokens_out: 9_000, tokens_cache_read: 800_000, tokens_cache_write: 40_000, model: "sonnet", ...over,
  };
}

/** Fills a project with `done` finished runs (every third handed over and waiting for the owner, unless `all` merged), `live` working ones, `cards` open cards and ten thousand events. */
function seed(db: Db, project: string, live: number, done: number, cards = 0, all = false): void {
  db.setSetting(`${project}:started`, "yes");
  db.setSetting(`${project}:mode`, "live");
  db.setSetting(`${project}:permissions`, "auto");
  const now = Date.now();
  for (let i = 0; i < done; i++) {
    const n = 100 + i;
    const merged = all || i % 3 !== 0;
    const built = now - (i + 1) * 40 * MIN;
    db.insertRun(run(project, n, { pr: 500 + i, started_at: now - (i + 2) * 40 * MIN, ended_at: built, merged_at: merged ? now - i * 40 * MIN : null }));
    if (i % 2 === 0) db.insertRun(run(project, n, { role: "reviewer", pr: 500 + i, outcome: "ok", last_message: "REVIEW OK", started_at: built + 2 * MIN, ended_at: built + 12 * MIN }));
  }
  for (let i = 0; i < live; i++) {
    const n = 50 + i;
    db.insertRun(run(project, n, { role: ROLES[i % ROLES.length], status: "working", outcome: null, ended_at: null, started_at: now - (i + 1) * 7 * MIN, last_message: null }));
  }
  for (let i = 0; i < cards; i++) db.openCard({ project, run_id: run(project, 50 + i, { role: ROLES[i % ROLES.length] }).id, kind: "ask", question: `Which table should sample issue ${50 + i} use?`, choices: [{ label: "widgets" }, { label: "gadgets" }] as never, recommended: 0 });
  const types = ["run.started", "tool.used", "tool.used", "tool.used", "pr.opened", "pr.green", "merge.done", "card.opened", "card.answered", "tracker"];
  for (let i = 0; i < 10_000 && done; i++) {
    const r = run(project, 100 + (i % done), {});
    db.addEvent(project, r.id, i % 5 ? "builder" : "daemon", types[i % types.length]!, `sample event ${i} on src/widgets/list-${i % 40}.ts`);
  }
}

export function fixtureApi(webDir?: string) {
  const db = new Db(":memory:");
  // widgets: five agents at work, three questions open and pull requests waiting; gadgets: everything merged, the last a moment ago; tools: never ran anything.
  seed(db, PROJECTS[0]!, 5, 200, 3);
  seed(db, PROJECTS[1]!, 0, 25, 0, true);
  seed(db, PROJECTS[2]!, 0, 0);
  const store = secretStore({}, mkdtempSync(join(tmpdir(), "shogun-fixture-")));
  const sessions = empty<Sessions>("tmux");
  const served: Served[] = PROJECTS.map((project) => {
    const config = ConfigSchema.parse({});
    const tracker = empty<Tracker & CodeHost>("github");
    const roles = () => loadRoles(BUILT_IN_ROLES, join(tmpdir(), "shogun-fixture-no-roles"));
    const runs = new RunManager({
      db, project, baseBranch: "main", dataDir: mkdtempSync(join(tmpdir(), "shogun-fixture-")), tracker, codeHost: tracker, workspace: empty<Workspace>("worktree"), agent: new ClaudeAgent(), sessions, notifiers: [], roles,
      settings: () => ({ permissions: "auto", model: null, off: [], merge: { auto: false, method: "squash" } }), mayStart: () => false, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", env: () => ({}), changed: () => {},
    });
    return { project, repo: `/tmp/${project.replace("/", "-")}`, baseBranch: "main", config, tracker, codeHost: tracker, runs, roles, rolesDir: "", phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch), plan: { mode: "live", start: [], planning: [], waiting: [], free: 0, held: null, at: Date.now(), error: null } };
  });
  return makeApi({
    token: TOKEN, db, sessions, projects: () => served, problems: () => [], mode: () => "live", setMode: () => {},
    machine: () => ({ loadPerCore: 0.4, freeMemory: 0.5, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }), maxAgents: () => 4,
    home: () => ({ maxAgents: 4, port: 4700, projects: [], hues: {}, phone: { on: false, server: "https://ntfy.sh" } }), saveHome: () => {},
    reserve: async () => {}, secrets: store, dispatch: async () => {}, reload: async () => {}, changed: () => {}, listeners: new Set(),
    service: async () => ({ installed: false, running: false }) as never, ...(webDir ? { webDir } : {}),
  });
}
