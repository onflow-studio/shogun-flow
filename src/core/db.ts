import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LIVE, type Card, type CardKind, type Choice, type EventRow, type FinishedRun, type Run, type SessionUsage, type TokenStats, type TouchStats } from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, issue INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
  role TEXT NOT NULL, role_version TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, stage TEXT, pr INTEGER,
  branch TEXT NOT NULL, workdir TEXT NOT NULL, session TEXT NOT NULL, session_id TEXT, resumes INTEGER NOT NULL DEFAULT 0, last_message TEXT, outcome TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER, last_event_at INTEGER NOT NULL, cleaned_at INTEGER,
  merged_at INTEGER, pr_closed_at INTEGER, resumed_at INTEGER, head TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0, tokens_cache_write INTEGER NOT NULL DEFAULT 0, model TEXT
);
CREATE TABLE IF NOT EXISTS run_usage (
  run_id TEXT NOT NULL, source TEXT NOT NULL, model TEXT, ts INTEGER NOT NULL,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL,
  PRIMARY KEY (run_id, source)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, run_id TEXT, ts INTEGER NOT NULL,
  actor TEXT NOT NULL, type TEXT NOT NULL, summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run ON events (run_id, id);
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, run_id TEXT NOT NULL, ts INTEGER NOT NULL,
  kind TEXT NOT NULL, question TEXT NOT NULL, detail TEXT, choices TEXT NOT NULL, recommended INTEGER,
  status TEXT NOT NULL, answer TEXT, answered_at INTEGER
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

type Row = Record<string, unknown>;

/** A touch: the owner stepped in on a run. Acknowledging the hand-over report is not one. */
const TOUCH = "e.actor = 'owner' AND e.type IN ('answer', 'card.dismissed', 'reply', 'keys', 'run.stop') AND NOT (e.type = 'answer' AND e.summary LIKE 'report:%')";

function card(r: Row): Card {
  return { ...(r as unknown as Card), choices: JSON.parse(String(r.choices)) as Choice[] };
}

export class Db {
  private db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(SCHEMA);
    const columns = (this.db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((c) => c.name);
    for (const column of ["cleaned_at", "merged_at", "pr_closed_at", "resumed_at"]) if (!columns.includes(column)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${column} INTEGER`);
    if (!columns.includes("head")) this.db.exec("ALTER TABLE runs ADD COLUMN head TEXT");
    if (!columns.includes("resumes")) this.db.exec("ALTER TABLE runs ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0");
    for (const column of ["tokens_in", "tokens_out", "tokens_cache_read", "tokens_cache_write"]) if (!columns.includes(column)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    if (!columns.includes("model")) this.db.exec("ALTER TABLE runs ADD COLUMN model TEXT");
  }

  // ---- runs ----

  insertRun(run: Run): void {
    const keys = Object.keys(run);
    this.db.prepare(`INSERT INTO runs (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(run) as never[]));
  }

  updateRun(id: string, patch: Partial<Run>): void {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db.prepare(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...(Object.values(patch) as never[]), id);
  }

  getRun(id: string): Run | null {
    return (this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as Run | undefined) ?? null;
  }

  liveRuns(): Run[] {
    return this.db.prepare(`SELECT * FROM runs WHERE status IN (${LIVE.map(() => "?").join(",")}) ORDER BY started_at`).all(...LIVE) as unknown as Run[];
  }

  /** Every run on a pull request, oldest first. */
  prRuns(project: string, pr: number): Run[] {
    return this.db.prepare("SELECT * FROM runs WHERE project = ? AND pr = ? ORDER BY started_at").all(project, pr) as unknown as Run[];
  }

  recentRuns(limit = 30): FinishedRun[] {
    return this.db
      .prepare(`SELECT r.*, (SELECT COUNT(*) FROM events e WHERE e.run_id = r.id AND ${TOUCH}) AS touches FROM runs r WHERE r.status NOT IN (${LIVE.map(() => "?").join(",")}) ORDER BY r.ended_at DESC LIMIT ?`)
      .all(...LIVE, limit) as unknown as FinishedRun[];
  }

  /** Runs that handed a ready pull request over which is neither merged nor closed yet. */
  followedRuns(): Run[] {
    return this.db.prepare("SELECT * FROM runs WHERE outcome = 'ready' AND pr IS NOT NULL AND merged_at IS NULL AND pr_closed_at IS NULL ORDER BY ended_at").all() as unknown as Run[];
  }

  /**
   * Pull requests merged since `since` and the owner's touches on them. A pull request's touches
   * are those on its run and on the earlier runs of the same issue that led to it (a retry is a new run).
   */
  touchStats(days: number, now = Date.now()): TouchStats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS merged, COALESCE(SUM(t), 0) AS touches FROM (
           SELECT (SELECT COUNT(*) FROM events e JOIN runs p ON p.id = e.run_id
                   WHERE p.project = r.project AND p.issue = r.issue AND p.started_at <= r.started_at
                     AND (p.id = r.id OR p.merged_at IS NULL OR p.pr = r.pr) AND ${TOUCH}) AS t
           FROM runs r
           WHERE r.merged_at >= ?
             AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.project = r.project AND n.pr = r.pr AND n.merged_at IS NOT NULL AND n.started_at > r.started_at)
         )`,
      )
      .get(now - days * 86_400_000) as { merged: number; touches: number };
    return { days, merged: r.merged, touches: r.touches };
  }

  /**
   * A session's usage so far replaces what was kept for the same source, and the run's totals
   * become the sum over its sources: reading a transcript again never counts it twice.
   */
  recordUsage(runId: string, u: SessionUsage): void {
    this.db
      .prepare(
        `INSERT INTO run_usage (run_id, source, model, ts, input, output, cache_read, cache_write) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id, source) DO UPDATE SET model = COALESCE(excluded.model, model), ts = excluded.ts, input = excluded.input, output = excluded.output, cache_read = excluded.cache_read, cache_write = excluded.cache_write`,
      )
      .run(runId, u.source, u.model, Date.now(), u.input, u.output, u.cacheRead, u.cacheWrite);
    this.db
      .prepare(
        `UPDATE runs SET
           tokens_in = (SELECT SUM(input) FROM run_usage WHERE run_id = runs.id), tokens_out = (SELECT SUM(output) FROM run_usage WHERE run_id = runs.id),
           tokens_cache_read = (SELECT SUM(cache_read) FROM run_usage WHERE run_id = runs.id), tokens_cache_write = (SELECT SUM(cache_write) FROM run_usage WHERE run_id = runs.id),
           model = COALESCE((SELECT model FROM run_usage WHERE run_id = runs.id AND model IS NOT NULL ORDER BY ts DESC LIMIT 1), model)
         WHERE id = ?`,
      )
      .run(runId);
  }

  /** Tokens over the pull requests merged since `since`, counted over the same runs as their touches. */
  tokenStats(days: number, now = Date.now()): TokenStats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS merged, COALESCE(SUM(i), 0) AS input, COALESCE(SUM(o), 0) AS output, COALESCE(SUM(cr), 0) AS cacheRead, COALESCE(SUM(cw), 0) AS cacheWrite FROM (
           SELECT SUM(p.tokens_in) AS i, SUM(p.tokens_out) AS o, SUM(p.tokens_cache_read) AS cr, SUM(p.tokens_cache_write) AS cw
           FROM runs r JOIN runs p ON p.project = r.project AND p.issue = r.issue AND p.started_at <= r.started_at AND (p.id = r.id OR p.merged_at IS NULL OR p.pr = r.pr)
           WHERE r.merged_at >= ?
             AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.project = r.project AND n.pr = r.pr AND n.merged_at IS NOT NULL AND n.started_at > r.started_at)
           GROUP BY r.id
         )`,
      )
      .get(now - days * 86_400_000) as Omit<TokenStats, "days">;
    return { days, merged: r.merged, input: r.input, output: r.output, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite };
  }

  /** Finished runs whose session and workspace have not been let go yet. */
  uncleanedRuns(): Run[] {
    return this.db.prepare(`SELECT * FROM runs WHERE status NOT IN (${LIVE.map(() => "?").join(",")}) AND cleaned_at IS NULL ORDER BY ended_at`).all(...LIVE) as unknown as Run[];
  }

  // ---- events ----

  addEvent(project: string, runId: string | null, actor: string, type: string, summary: string): void {
    this.db.prepare("INSERT INTO events (project, run_id, ts, actor, type, summary) VALUES (?, ?, ?, ?, ?, ?)").run(project, runId, Date.now(), actor, type, summary.slice(0, 500));
  }

  runEvents(runId: string, limit = 200): EventRow[] {
    return this.db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY id DESC LIMIT ?").all(runId, limit) as unknown as EventRow[];
  }

  events(limit = 100): EventRow[] {
    return this.db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?").all(limit) as unknown as EventRow[];
  }

  // ---- cards ----

  /** Opens a card; an open one of the same kind on the same run is replaced, so a run never stacks duplicates. */
  openCard(c: { project: string; run_id: string; kind: CardKind; question: string; detail?: string | null; choices?: Choice[]; recommended?: number | null }): Card {
    this.db.prepare("UPDATE cards SET status = 'dismissed', answer = 'replaced', answered_at = ? WHERE run_id = ? AND kind = ? AND status = 'open'").run(Date.now(), c.run_id, c.kind);
    const r = this.db
      .prepare("INSERT INTO cards (project, run_id, ts, kind, question, detail, choices, recommended, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')")
      .run(c.project, c.run_id, Date.now(), c.kind, c.question, c.detail ?? null, JSON.stringify(c.choices ?? []), c.recommended ?? null);
    return this.getCard(Number(r.lastInsertRowid))!;
  }

  getCard(id: number): Card | null {
    const r = this.db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as Row | undefined;
    return r ? card(r) : null;
  }

  openCards(runId?: string): Card[] {
    const rows = runId
      ? this.db.prepare("SELECT * FROM cards WHERE status = 'open' AND run_id = ? ORDER BY id").all(runId)
      : this.db.prepare("SELECT * FROM cards WHERE status = 'open' ORDER BY id").all();
    return (rows as Row[]).map(card);
  }

  closeCard(id: number, status: "answered" | "dismissed", answer: string | null): void {
    this.db.prepare("UPDATE cards SET status = ?, answer = ?, answered_at = ? WHERE id = ? AND status = 'open'").run(status, answer, Date.now(), id);
  }

  // ---- settings ----

  setting(key: string): string | null {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}
