import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ActivityKind, type ActivityRow, KIND_TYPES, PLUMBING, searchedNumber } from "../activity.ts";
import { sampleMinute, type UsageSample } from "./accounts.ts";
import type { BedrockTokens } from "./bedrock.ts";
import { type Sample, thin } from "./metrics.ts";
import { HELD, LIVE, MERGE_QUEUED, OWNER_WAITS, type Card, type CardKind, type Choice, type CtoRecord, type VerifyRecord, type EventRow, type ChatKind, type HrMessage, type FinishedRun, type MergedPr, type ReportState, type RoleStats, type Run, type SessionUsage, type ShippedRow, type TokenStats, type TouchStats, type TriageRule, type TriageVerdict, type Usage } from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, issue TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
  role TEXT NOT NULL, role_version TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, stage TEXT, pr INTEGER,
  branch TEXT NOT NULL, workdir TEXT NOT NULL, session TEXT NOT NULL, session_id TEXT, resumes INTEGER NOT NULL DEFAULT 0, last_message TEXT, outcome TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER, last_event_at INTEGER NOT NULL, cleaned_at INTEGER,
  merged_at INTEGER, pr_closed_at INTEGER, resumed_at INTEGER, head TEXT, reverts INTEGER,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0, tokens_cache_write INTEGER NOT NULL DEFAULT 0, model TEXT
);
CREATE TABLE IF NOT EXISTS run_usage (
  run_id TEXT NOT NULL, source TEXT NOT NULL, model TEXT, ts INTEGER NOT NULL,
  input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, account TEXT,
  PRIMARY KEY (run_id, source)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, run_id TEXT, ts INTEGER NOT NULL,
  actor TEXT NOT NULL, type TEXT NOT NULL, summary TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_run ON events (run_id, id);
CREATE INDEX IF NOT EXISTS runs_project_issue ON runs (project, issue);
CREATE INDEX IF NOT EXISTS events_project ON events (project, id);
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, run_id TEXT, issue TEXT, ts INTEGER NOT NULL,
  kind TEXT NOT NULL, question TEXT NOT NULL, detail TEXT, choices TEXT NOT NULL, recommended INTEGER,
  status TEXT NOT NULL, answer TEXT, answered_at INTEGER, snoozed_until INTEGER
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hr_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, ts INTEGER NOT NULL, who TEXT NOT NULL,
  text TEXT NOT NULL, choices TEXT NOT NULL DEFAULT '[]', status TEXT
);
CREATE INDEX IF NOT EXISTS hr_messages_project ON hr_messages (project, id);
CREATE TABLE IF NOT EXISTS triage_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, kind TEXT NOT NULL, pattern TEXT NOT NULL, answer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'counting', applied INTEGER NOT NULL DEFAULT 0, cards TEXT NOT NULL DEFAULT '[]',
  overrides INTEGER NOT NULL DEFAULT 0, proposal INTEGER, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS triage_rules_project ON triage_rules (project, id);
CREATE TABLE IF NOT EXISTS shipped (
  project TEXT NOT NULL, pr INTEGER NOT NULL, merged_at INTEGER NOT NULL, state TEXT NOT NULL,
  live_at INTEGER, deploy_run INTEGER, deploy_url TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (project, pr)
);
CREATE TABLE IF NOT EXISTS metrics (
  ts INTEGER PRIMARY KEY, agents INTEGER NOT NULL, merges INTEGER NOT NULL, opened INTEGER NOT NULL, answered INTEGER NOT NULL,
  load REAL NOT NULL, memory REAL NOT NULL, headroom TEXT NOT NULL DEFAULT '{}', cpu REAL, projects TEXT
);
CREATE TABLE IF NOT EXISTS account_usage (
  account TEXT NOT NULL, at INTEGER NOT NULL, five_hour REAL, seven_day REAL,
  PRIMARY KEY (account, at)
);
`;

/**
 * What the board reads on every load, found by an index instead of a walk over every run, card or event. Made
 * after the migrations, since some name columns an older table gets there. A run's row is large (its last message),
 * so a walk over the runs costs far more than their count suggests.
 */
const INDEXES = `
CREATE INDEX IF NOT EXISTS runs_status ON runs (status, project);
CREATE INDEX IF NOT EXISTS runs_merged ON runs (merged_at);
CREATE INDEX IF NOT EXISTS runs_project_pr ON runs (project, pr);
CREATE INDEX IF NOT EXISTS runs_project_role ON runs (project, role, started_at, status);
CREATE INDEX IF NOT EXISTS runs_followed ON runs (ended_at) WHERE outcome = 'ready' AND merged_at IS NULL AND pr_closed_at IS NULL;
CREATE INDEX IF NOT EXISTS events_project_ts ON events (project, ts);
CREATE INDEX IF NOT EXISTS events_project_type ON events (project, type, id);
CREATE INDEX IF NOT EXISTS cards_status ON cards (status, project);
CREATE INDEX IF NOT EXISTS cards_run ON cards (run_id);
`;

type Row = Record<string, unknown>;

/** The event types a touch can be: the sweep keeps them, since touches are counted from them alone. */
export const TOUCH_TYPES = ["answer", "card.dismissed", "reply", "keys", "run.stop"];
/** A touch: the owner stepped in on a run. Acknowledging the hand-over report is not one. */
const TOUCH = `e.actor = 'owner' AND e.type IN (${TOUCH_TYPES.map((t) => `'${t}'`).join(", ")}) AND NOT (e.type = 'answer' AND e.summary LIKE 'report:%')`;
/** The daemon's own merge (auto-merge): the owner's carries the actor `owner`, one seen on the code host `code-host`. */
const MERGED_ON_ITS_OWN = "e.type = 'pr.merged' AND e.actor = 'shogun'";

/** A run as stored. A database from before issues had keys keeps them in an INTEGER column: they come back as text all the same. */
function run(r: Row): Run {
  return { ...(r as unknown as Run), issue: String(r.issue) };
}

function card(r: Row): Card {
  return { ...(r as unknown as Card), choices: JSON.parse(String(r.choices)) as Choice[], triage: (r.triage as TriageVerdict | null) ?? null, before: r.before ? (JSON.parse(String(r.before)) as Card["before"]) : null, pattern: (r.pattern as string | null) ?? null, snoozed_until: (r.snoozed_until as number | null) ?? null, report_state: r.report_state ? JSON.parse(String(r.report_state)) as ReportState : null, reread_heads: r.reread_heads ? JSON.parse(String(r.reread_heads)) as string[] : [], cto: r.cto ? (JSON.parse(String(r.cto)) as CtoRecord) : null, verify: r.verify ? (JSON.parse(String(r.verify)) as VerifyRecord) : null };
}

function triageRule(r: Row): TriageRule {
  return { ...(r as unknown as TriageRule), cards: JSON.parse(String(r.cards)) as number[] };
}

export { HELD, MERGE_QUEUED };

export class Db {
  private db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(SCHEMA);
    const columns = (this.db.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>).map((c) => c.name);
    for (const column of ["cleaned_at", "merged_at", "pr_closed_at", "resumed_at", "reverts"]) if (!columns.includes(column)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${column} INTEGER`);
    if (!columns.includes("head")) this.db.exec("ALTER TABLE runs ADD COLUMN head TEXT");
    if (!columns.includes("resumes")) this.db.exec("ALTER TABLE runs ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0");
    for (const column of ["tokens_in", "tokens_out", "tokens_cache_read", "tokens_cache_write"]) if (!columns.includes(column)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    if (!columns.includes("model")) this.db.exec("ALTER TABLE runs ADD COLUMN model TEXT");
    if (!columns.includes("account")) this.db.exec("ALTER TABLE runs ADD COLUMN account TEXT");
    if (!columns.includes("tier")) this.db.exec("ALTER TABLE runs ADD COLUMN tier TEXT");
    if (!columns.includes("ports")) this.db.exec("ALTER TABLE runs ADD COLUMN ports TEXT");
    this.migrateCards();
    const cardColumns = (this.db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string }>).map((c) => c.name);
    for (const column of ["triage", "before", "pattern", "cto", "verify"]) if (!cardColumns.includes(column)) this.db.exec(`ALTER TABLE cards ADD COLUMN ${column} TEXT`);
    if (!cardColumns.includes("snoozed_until")) this.db.exec("ALTER TABLE cards ADD COLUMN snoozed_until INTEGER");
    if (!cardColumns.includes("report_state")) this.db.exec("ALTER TABLE cards ADD COLUMN report_state TEXT");
    if (!cardColumns.includes("reread_heads")) this.db.exec("ALTER TABLE cards ADD COLUMN reread_heads TEXT");
    // The product manager's open proposals were inbox cards (`proposal`); they are What's next's suggestions now.
    this.db.exec(`UPDATE cards SET kind = 'suggestion' WHERE kind = 'proposal' AND status IN ('open', 'pending') AND EXISTS (SELECT 1 FROM settings s WHERE s.key = cards.project || ':hr.proposal:' || cards.id AND s.value LIKE '{"kind":"issue"%')`);
    // Each transcript is charged to the account its session ran on; an older row takes its run's account, the best known.
    const usageColumns = (this.db.prepare("PRAGMA table_info(run_usage)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!usageColumns.includes("account")) {
      this.db.exec("ALTER TABLE run_usage ADD COLUMN account TEXT");
      this.db.exec("UPDATE run_usage SET account = (SELECT account FROM runs WHERE runs.id = run_usage.run_id)");
    }
    const chatColumns = (this.db.prepare("PRAGMA table_info(hr_messages)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!chatColumns.includes("chat")) this.db.exec("ALTER TABLE hr_messages ADD COLUMN chat TEXT NOT NULL DEFAULT 'hr'");
    // The CPU's busy share beside the load average: null on the samples from before it was measured.
    const metricColumns = (this.db.prepare("PRAGMA table_info(metrics)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!metricColumns.includes("cpu")) this.db.exec("ALTER TABLE metrics ADD COLUMN cpu REAL");
    // The places each project held beside the machine's count: null on the samples from before they were kept.
    if (!metricColumns.includes("projects")) this.db.exec("ALTER TABLE metrics ADD COLUMN projects TEXT");
    // One at a time: a table from long ago that lacks a column an index names goes without that index.
    for (const sql of INDEXES.split("\n").filter(Boolean)) {
      try {
        this.db.exec(sql);
        this.followed ||= sql.includes(" runs_followed ");
      } catch {
        // the reads fall back to a walk
      }
    }
  }

  /** Whether the index over the handed-over pull requests was made: `followedRuns` names it, since the planner prefers a far larger one. */
  private followed = false;

  /**
   * Cards once belonged to a run (`run_id NOT NULL`); the dispatcher's own are about an issue.
   * SQLite cannot drop the constraint, so an older table is rebuilt once, its rows and ids kept.
   */
  private migrateCards(): void {
    const cards = this.db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string; notnull: number }>;
    if (!cards.find((c) => c.name === "run_id")?.notnull && cards.some((c) => c.name === "issue")) return;
    this.db.exec("BEGIN");
    try {
      if (!cards.some((c) => c.name === "issue")) this.db.exec("ALTER TABLE cards ADD COLUMN issue TEXT");
      this.db.exec(`CREATE TABLE cards_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, run_id TEXT, issue TEXT, ts INTEGER NOT NULL,
        kind TEXT NOT NULL, question TEXT NOT NULL, detail TEXT, choices TEXT NOT NULL, recommended INTEGER,
        status TEXT NOT NULL, answer TEXT, answered_at INTEGER
      )`);
      const names = "id, project, run_id, issue, ts, kind, question, detail, choices, recommended, status, answer, answered_at";
      this.db.exec(`INSERT INTO cards_new (${names}) SELECT ${names} FROM cards`);
      this.db.exec("DROP TABLE cards");
      this.db.exec("ALTER TABLE cards_new RENAME TO cards");
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  close(): void {
    this.db.close();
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
    const r = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Row | undefined;
    return r ? run(r) : null;
  }

  /** Live runs, of one project or of every one. */
  liveRuns(project?: string): Run[] {
    return (this.db.prepare(`SELECT * FROM runs WHERE status IN (${LIVE.map(() => "?").join(",")}) AND (? IS NULL OR project = ?) ORDER BY started_at, rowid`).all(...LIVE, project ?? null, project ?? null) as Row[]).map(run);
  }

  /**
   * The live runs that wait for the owner: the agent is not at work (`idle`, or `waiting` on its card) and a card that
   * only the owner's answer closes is open on the run (`OWNER_WAITS`), snoozed or not; one triage still reads is not
   * the owner's yet. They take no place under a cap: the answer puts the run back to work, and it counts again.
   */
  waitingRuns(project?: string): Run[] {
    return (this.db
      .prepare(`SELECT * FROM runs WHERE status IN ('idle', 'waiting') AND (? IS NULL OR project = ?) AND EXISTS (SELECT 1 FROM cards WHERE cards.run_id = runs.id AND cards.status = 'open' AND cards.kind IN (${OWNER_WAITS.map(() => "?").join(",")})) ORDER BY started_at, rowid`)
      .all(project ?? null, project ?? null, ...OWNER_WAITS) as Row[]).map(run);
  }

  /** Every run on a pull request, oldest first. */
  prRuns(project: string, pr: number): Run[] {
    return (this.db.prepare("SELECT * FROM runs WHERE project = ? AND pr = ? ORDER BY started_at, rowid").all(project, pr) as Row[]).map(run);
  }

  /** Every run on an issue, oldest first. */
  issueRuns(project: string, issue: string): Run[] {
    return (this.db.prepare("SELECT * FROM runs WHERE project = ? AND issue = ? ORDER BY started_at").all(project, issue) as Row[]).map(run);
  }

  recentRuns(limit = 30, project?: string): FinishedRun[] {
    return (this.db
      .prepare(`SELECT r.*, (SELECT COUNT(*) FROM events e WHERE e.run_id = r.id AND ${TOUCH}) AS touches FROM runs r WHERE r.status NOT IN (${LIVE.map(() => "?").join(",")}) AND (? IS NULL OR r.project = ?) ORDER BY r.ended_at DESC LIMIT ?`)
      .all(...LIVE, project ?? null, project ?? null, limit) as Row[]).map((r) => ({ ...run(r), touches: Number(r.touches) }) as FinishedRun);
  }

  /**
   * A page of History: the issues with an ended run, newest first by when they got there (merged, else their last
   * run's end), each with every run on it, ended and live. `q` keeps the issues whose number or a run's title holds
   * it (`#12` that issue alone); `before` is the `next` of the page above, so pages never overlap or skip an issue.
   */
  historyPage(project: string, o: { q?: string | null; before?: string | null; limit?: number } = {}): { runs: FinishedRun[]; live: Run[]; more: boolean; next: string | null } {
    const limit = o.limit ?? 50;
    const having: string[] = [];
    const args: Array<string | number> = [project, ...LIVE];
    const q = o.q?.trim().toLowerCase();
    if (q?.startsWith("#") && q.length > 1) {
      having.push("LOWER(issue) = ?");
      args.push(q.slice(1));
    } else if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      having.push("SUM(LOWER(issue) LIKE ? ESCAPE '\\' OR LOWER(title) LIKE ? ESCAPE '\\') > 0");
      args.push(like, like);
    }
    const cut = o.before?.match(/^(\d+):(.+)$/);
    if (cut) {
      // Ties break on the issue as text, on purpose: it matches `ORDER BY issue DESC`, so paging never skips or repeats.
      having.push("(at < ? OR (at = ? AND issue < ?))");
      args.push(Number(cut[1]), Number(cut[1]), cut[2]!);
    }
    const issues = this.db
      .prepare(
        `SELECT issue, MAX(COALESCE(merged_at, ended_at)) AS at FROM runs WHERE project = ? AND status NOT IN (${LIVE.map(() => "?").join(",")})
         GROUP BY issue ${having.length ? `HAVING ${having.join(" AND ")}` : ""} ORDER BY at DESC, issue DESC LIMIT ?`,
      )
      .all(...args, limit + 1) as Array<{ issue: string; at: number }>;
    const page = issues.slice(0, limit);
    const more = issues.length > limit;
    if (!page.length) return { runs: [], live: [], more: false, next: null };
    const all = (this.db
      .prepare(`SELECT r.*, (SELECT COUNT(*) FROM events e WHERE e.run_id = r.id AND ${TOUCH}) AS touches FROM runs r WHERE r.project = ? AND r.issue IN (${page.map(() => "?").join(",")}) ORDER BY r.started_at`)
      .all(project, ...page.map((i) => i.issue)) as Row[]).map((r) => ({ ...run(r), touches: Number(r.touches) }) as FinishedRun);
    const live = new Set<string>(LIVE);
    const last = page.at(-1)!;
    return { runs: all.filter((r) => !live.has(r.status)), live: all.filter((r) => live.has(r.status)), more, next: more ? `${last.at}:${last.issue}` : null };
  }

  /** Each role's runs in a project: how many, live now, done, failed or stopped, and the owner's touches on them. */
  roleStats(project: string): RoleStats[] {
    // Three small reads instead of one over every run's whole row: the counts come off the index alone, the touches
    // from the project's few touch events, and each role's model from its newest run that reported one.
    const counts = this.db
      .prepare(
        `SELECT r.role, COUNT(*) AS runs, SUM(r.status IN (${LIVE.map(() => "?").join(",")})) AS live,
           SUM(r.status = 'done') AS done, SUM(r.status = 'failed') AS failed, SUM(r.status = 'stopped') AS stopped
         FROM runs r WHERE r.project = ? GROUP BY r.role ORDER BY r.role`,
      )
      .all(...LIVE, project) as Row[];
    const touches = new Map(
      (this.db.prepare(`SELECT r.role, COUNT(*) AS touches FROM events e JOIN runs r ON r.id = e.run_id WHERE e.project = ? AND r.project = ? AND ${TOUCH} GROUP BY r.role`).all(project, project) as Row[]).map((r) => [String(r.role), Number(r.touches)]),
    );
    const model = this.db.prepare("SELECT model FROM runs WHERE project = ? AND role = ? AND model IS NOT NULL ORDER BY started_at DESC LIMIT 1");
    return counts.map((r) => ({ role: String(r.role), runs: Number(r.runs), live: Number(r.live), done: Number(r.done), failed: Number(r.failed), stopped: Number(r.stopped), touches: touches.get(String(r.role)) ?? 0, model: ((model.get(project, String(r.role)) as { model: string } | undefined)?.model ?? null) }));
  }

  /** The runs live now or ended since `since`, newest first, each with its latest events of these types, newest first. */
  runFeed(project: string, since: number, types: string[], perRun = 8, runs = 20): Array<{ run: Run; events: EventRow[] }> {
    const recent = (this.db
      .prepare(`SELECT * FROM runs WHERE project = ? AND (status IN (${LIVE.map(() => "?").join(",")}) OR ended_at >= ?) ORDER BY last_event_at DESC LIMIT ?`)
      .all(project, ...LIVE, since, runs) as Row[]).map(run);
    const latest = this.db.prepare(`SELECT * FROM events WHERE run_id = ? AND type IN (${types.map(() => "?").join(",")}) ORDER BY id DESC LIMIT ?`);
    return recent.map((r) => ({ run: r, events: latest.all(r.id, ...types, perRun) as unknown as EventRow[] }));
  }

  /** Whether the project ever went live, from its events. */
  /** When the project started: its first event or run, null before either. */
  since(project: string): number | null {
    const r = this.db.prepare("SELECT MIN(ts) AS ts FROM (SELECT MIN(ts) AS ts FROM events WHERE project = ? UNION ALL SELECT MIN(started_at) FROM runs WHERE project = ?)").get(project, project) as { ts: number | null };
    return r.ts ?? null;
  }

  everLive(project: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM events WHERE project = ? AND type = 'mode' AND summary = 'went live' LIMIT 1").get(project);
  }

  /** Runs that handed a ready pull request over which is neither merged nor closed yet. */
  followedRuns(project?: string): Run[] {
    return (this.db.prepare(`SELECT * FROM runs ${this.followed ? "INDEXED BY runs_followed" : ""} WHERE outcome = 'ready' AND pr IS NOT NULL AND merged_at IS NULL AND pr_closed_at IS NULL AND (? IS NULL OR project = ?) ORDER BY ended_at, rowid`).all(project ?? null, project ?? null) as Row[]).map(run);
  }

  /** Ended runs that did not hand their pull request over (stopped, changes, review), on a pull request no run saw merged or closed. */
  unsettledRuns(project?: string): Run[] {
    return (this.db.prepare("SELECT * FROM runs r WHERE outcome IS NOT 'ready' AND ended_at IS NOT NULL AND pr IS NOT NULL AND merged_at IS NULL AND pr_closed_at IS NULL AND (? IS NULL OR project = ?) AND NOT EXISTS (SELECT 1 FROM runs s WHERE s.project = r.project AND s.pr = r.pr AND (s.merged_at IS NOT NULL OR s.pr_closed_at IS NOT NULL)) ORDER BY ended_at, r.rowid").all(project ?? null, project ?? null) as Row[]).map(run);
  }

  /** The revert pull request opened for a merged one and not closed; null when there is none. */
  revertOf(project: string, pr: number): number | null {
    const r = this.db.prepare("SELECT pr FROM runs WHERE project = ? AND reverts = ? AND pr_closed_at IS NULL ORDER BY started_at DESC LIMIT 1").get(project, pr) as { pr: number } | undefined;
    return r?.pr ?? null;
  }

  /** Where a merged pull request's deploy stands, kept per project and pull request (`shippedView` writes it). */
  shipped(project: string): ShippedRow[] {
    return this.db.prepare("SELECT * FROM shipped WHERE project = ? ORDER BY merged_at DESC").all(project) as unknown as ShippedRow[];
  }

  /** Writes a merge's deploy state; the same state again changes nothing but the time. */
  setShipped(row: Omit<ShippedRow, "updated_at">, at = Date.now()): void {
    this.db
      .prepare("INSERT INTO shipped (project, pr, merged_at, state, live_at, deploy_run, deploy_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project, pr) DO UPDATE SET merged_at = excluded.merged_at, state = excluded.state, live_at = excluded.live_at, deploy_run = excluded.deploy_run, deploy_url = excluded.deploy_url, updated_at = excluded.updated_at")
      .run(row.project, row.pr, row.merged_at, row.state, row.live_at, row.deploy_run, row.deploy_url, at);
  }

  /** Runs whose pull request merged since `since`, oldest first. */
  mergedRuns(since: number, project?: string): Run[] {
    return (this.db.prepare("SELECT * FROM runs WHERE merged_at >= ? AND pr IS NOT NULL AND (? IS NULL OR project = ?) ORDER BY started_at, rowid").all(since, project ?? null, project ?? null) as Row[]).map(run);
  }

  /** A run's latest events of these types, newest first: enough for its newest feed line to be summed up. */
  runEventsOf(runId: string, types: string[], limit: number): EventRow[] {
    return this.db.prepare(`SELECT * FROM events WHERE run_id = ? AND type IN (${types.map(() => "?").join(",")}) ORDER BY id DESC LIMIT ?`).all(runId, ...types, limit) as unknown as EventRow[];
  }

  /** The project's events per hour from `since`, but the plumbing: `hour` is the bin from `since` (0 the first), a row only for the hours that had any. */
  eventsByHour(project: string, since: number, hourMs: number): Array<{ hour: number; count: number }> {
    const plumbing = PLUMBING.types.map(() => "?").join(",");
    const rows = this.db.prepare(`SELECT CAST((ts - ?) / ? AS INTEGER) AS hour, COUNT(*) AS count FROM events WHERE project = ? AND ts >= ? AND type NOT IN (${plumbing}) GROUP BY hour`).all(since, hourMs, project, since, ...PLUMBING.types) as Array<{ hour: number; count: number }>;
    return rows.map((r) => ({ hour: Number(r.hour), count: Number(r.count) }));
  }

  /** The project's last sign of work: a run's last event, end or merge, whichever is latest; null when no run ever was. */
  lastActivity(project: string): number | null {
    const r = this.db.prepare("SELECT MAX(MAX(last_event_at, COALESCE(ended_at, 0), COALESCE(merged_at, 0))) AS at FROM runs WHERE project = ?").get(project) as { at: number | null };
    return r.at ?? null;
  }

  /** The pull requests the daemon merged on its own since `since` (auto-merge, not the owner). */
  autoMergedPrs(since: number, project?: string): number[] {
    // An event carries its run's project: asked for one project, only that project's events since then are read.
    if (project) return (this.db.prepare(`SELECT DISTINCT p.pr FROM events e JOIN runs p ON p.id = e.run_id WHERE e.project = ? AND e.ts >= ? AND p.pr IS NOT NULL AND ${MERGED_ON_ITS_OWN} AND p.project = ?`).all(project, since, project) as Array<{ pr: number }>).map((r) => r.pr);
    return (this.db.prepare(`SELECT DISTINCT p.pr FROM events e JOIN runs p ON p.id = e.run_id WHERE e.ts >= ? AND p.pr IS NOT NULL AND ${MERGED_ON_ITS_OWN} AND (? IS NULL OR p.project = ?)`).all(since, project ?? null, project ?? null) as Array<{ pr: number }>).map((r) => r.pr);
  }

  /**
   * Pull requests merged since `since` and the owner's touches on them. A pull request's touches
   * are those on its run and on the earlier runs of the same issue that led to it (a retry is a new run).
   */
  touchStats(days: number, now = Date.now(), project?: string): TouchStats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS merged, COALESCE(SUM(t), 0) AS touches FROM (
           SELECT (SELECT COUNT(*) FROM events e JOIN runs p ON p.id = e.run_id
                   WHERE p.project = r.project AND p.issue = r.issue AND p.started_at <= r.started_at
                     AND (p.id = r.id OR p.merged_at IS NULL OR p.pr = r.pr) AND ${TOUCH}) AS t
           FROM runs r
           WHERE r.merged_at >= ? AND (? IS NULL OR r.project = ?)
             AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.project = r.project AND n.pr = r.pr AND n.merged_at IS NOT NULL AND n.started_at > r.started_at)
         )`,
      )
      .get(now - days * 86_400_000, project ?? null, project ?? null) as { merged: number; touches: number };
    return { days, merged: r.merged, touches: r.touches };
  }

  /** Pull requests merged since `since` that shogun-flow merged on its own (auto-merge), not the owner. */
  autoMerged(days: number, now = Date.now(), project?: string): number {
    const r = this.db
      .prepare(
        `SELECT COUNT(DISTINCT r.project || '#' || r.pr) AS n FROM runs r JOIN events e ON e.run_id = r.id
         WHERE r.merged_at >= ? AND r.pr IS NOT NULL AND (? IS NULL OR r.project = ?) AND e.type = 'pr.merged' AND e.actor = 'shogun'`,
      )
      .get(now - days * 86_400_000, project ?? null, project ?? null) as { n: number };
    return r.n;
  }

  /**
   * A session's usage so far replaces what was kept for the same source, and the run's totals
   * become the sum over its sources: reading a transcript again never counts it twice. A source is
   * one session's transcript, so one account's: `account` (null: the owner's own login) is the one
   * its session ran on, else the run's at the first reading; a later reading never moves it, so a run
   * that moved between accounts charges each transcript to its own.
   */
  recordUsage(runId: string, u: SessionUsage, account?: string | null): void {
    this.db
      .prepare(
        `INSERT INTO run_usage (run_id, source, model, ts, input, output, cache_read, cache_write, account)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN ? ELSE (SELECT account FROM runs WHERE id = ?) END)
         ON CONFLICT (run_id, source) DO UPDATE SET model = COALESCE(excluded.model, model), ts = excluded.ts, input = excluded.input, output = excluded.output, cache_read = excluded.cache_read, cache_write = excluded.cache_write`,
      )
      .run(runId, u.source, u.model, Date.now(), u.input, u.output, u.cacheRead, u.cacheWrite, account !== undefined ? 1 : 0, account ?? null, runId);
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

  /** Token readings for every transcript charged to one pool account, across projects: each by the account its session ran on (`recordUsage`), never the run's account now. */
  bedrockTokens(account: string): BedrockTokens[] {
    return (this.db.prepare(`SELECT COALESCE(u.model, r.model) AS model, u.input, u.output, u.cache_read AS cacheRead, u.cache_write AS cacheWrite, u.ts AS at
      FROM run_usage u JOIN runs r ON r.id = u.run_id WHERE u.account = ?`).all(account) as unknown as BedrockTokens[]);
  }

  /** Tokens over the pull requests merged since `since`, counted over the same runs as their touches. */
  tokenStats(days: number, now = Date.now(), project?: string): TokenStats {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS merged, COALESCE(SUM(i), 0) AS input, COALESCE(SUM(o), 0) AS output, COALESCE(SUM(cr), 0) AS cacheRead, COALESCE(SUM(cw), 0) AS cacheWrite FROM (
           SELECT SUM(p.tokens_in) AS i, SUM(p.tokens_out) AS o, SUM(p.tokens_cache_read) AS cr, SUM(p.tokens_cache_write) AS cw
           FROM runs r JOIN runs p ON p.project = r.project AND p.issue = r.issue AND p.started_at <= r.started_at AND (p.id = r.id OR p.merged_at IS NULL OR p.pr = r.pr)
           WHERE r.merged_at >= ? AND (? IS NULL OR r.project = ?)
             AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.project = r.project AND n.pr = r.pr AND n.merged_at IS NOT NULL AND n.started_at > r.started_at)
           GROUP BY r.id
         )`,
      )
      .get(now - days * 86_400_000, project ?? null, project ?? null) as Omit<TokenStats, "days">;
    return { days, merged: r.merged, input: r.input, output: r.output, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite };
  }

  /** The merged pull requests, newest first, each with its touches and tokens counted over the same runs as `touchStats` and `tokenStats`. */
  mergedPrs(limit = 200, project?: string): MergedPr[] {
    return (this.db
      .prepare(
        `SELECT r.project, r.issue, r.title, r.url, r.pr, r.merged_at, r.id AS run_id, r.reverts,
           (SELECT v.pr FROM runs v WHERE v.project = r.project AND v.reverts = r.pr AND v.pr_closed_at IS NULL ORDER BY v.started_at DESC LIMIT 1) AS reverted_by,
           EXISTS (SELECT 1 FROM events e JOIN runs m ON m.id = e.run_id WHERE m.project = r.project AND m.pr = r.pr AND ${MERGED_ON_ITS_OWN}) AS auto,
           (SELECT COUNT(*) FROM events e JOIN runs p ON p.id = e.run_id
            WHERE p.project = r.project AND p.issue = r.issue AND p.started_at <= r.started_at
              AND (p.id = r.id OR p.merged_at IS NULL OR p.pr = r.pr) AND ${TOUCH}) AS touches,
           COALESCE(SUM(p.tokens_in), 0) AS input, COALESCE(SUM(p.tokens_out), 0) AS output, COALESCE(SUM(p.tokens_cache_read), 0) AS cacheRead, COALESCE(SUM(p.tokens_cache_write), 0) AS cacheWrite
         FROM runs r JOIN runs p ON p.project = r.project AND p.issue = r.issue AND p.started_at <= r.started_at AND (p.id = r.id OR p.merged_at IS NULL OR p.pr = r.pr)
         WHERE r.merged_at IS NOT NULL AND r.pr IS NOT NULL AND (? IS NULL OR r.project = ?)
           AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.project = r.project AND n.pr = r.pr AND n.merged_at IS NOT NULL AND n.started_at > r.started_at)
         GROUP BY r.id ORDER BY r.merged_at DESC LIMIT ?`,
      )
      .all(project ?? null, project ?? null, limit) as Row[]).map((r) => ({ ...(r as unknown as MergedPr), issue: String(r.issue), auto: !!r.auto, reverts: (r.reverts as number | null) ?? null, reverted_by: (r.reverted_by as number | null) ?? null }));
  }

  /** Tokens of the runs started since `since`, live or finished. */
  tokensSince(since: number, project?: string): Usage {
    return this.db
      .prepare(
        `SELECT COALESCE(SUM(tokens_in), 0) AS input, COALESCE(SUM(tokens_out), 0) AS output, COALESCE(SUM(tokens_cache_read), 0) AS cacheRead, COALESCE(SUM(tokens_cache_write), 0) AS cacheWrite
         FROM runs WHERE started_at >= ? AND (? IS NULL OR project = ?)`,
      )
      .get(since, project ?? null, project ?? null) as unknown as Usage;
  }

  /** Tokens of the runs started since `since`, by project, in one read: the overview's row per project. */
  tokensSinceBy(since: number): Map<string, Usage> {
    const rows = this.db
      .prepare(
        `SELECT project, COALESCE(SUM(tokens_in), 0) AS input, COALESCE(SUM(tokens_out), 0) AS output, COALESCE(SUM(tokens_cache_read), 0) AS cacheRead, COALESCE(SUM(tokens_cache_write), 0) AS cacheWrite
         FROM runs WHERE started_at >= ? GROUP BY project`,
      )
      .all(since) as unknown as Array<Usage & { project: string }>;
    return new Map(rows.map(({ project, ...u }) => [project, u]));
  }

  /** When the project's latest ended run ended; null when none has. */
  lastEnded(project: string): number | null {
    const r = this.db.prepare(`SELECT MAX(ended_at) AS at FROM runs WHERE project = ? AND status NOT IN (${LIVE.map(() => "?").join(",")})`).get(project, ...LIVE) as { at: number | null };
    return r.at ?? null;
  }

  /** Finished runs whose session and workspace have not been let go yet. */
  /** The runs that worked in any of these folders, newest first: what a worktree left behind belongs to. */
  runsIn(project: string, workdirs: string[]): Run[] {
    if (!workdirs.length) return [];
    return (this.db.prepare(`SELECT * FROM runs WHERE project = ? AND workdir IN (${workdirs.map(() => "?").join(",")}) ORDER BY started_at DESC`).all(project, ...workdirs) as Row[]).map(run);
  }

  uncleanedRuns(project?: string): Run[] {
    return (this.db.prepare(`SELECT * FROM runs WHERE status NOT IN (${LIVE.map(() => "?").join(",")}) AND cleaned_at IS NULL AND (? IS NULL OR project = ?) ORDER BY ended_at`).all(...LIVE, project ?? null, project ?? null) as Row[]).map(run);
  }

  /** This project's finished runs that ended before `before`, oldest first. */
  endedBefore(project: string, before: number): Run[] {
    return (this.db.prepare(`SELECT * FROM runs WHERE project = ? AND status NOT IN (${LIVE.map(() => "?").join(",")}) AND ended_at < ? ORDER BY ended_at, rowid`).all(project, ...LIVE, before) as Row[]).map(run);
  }

  // ---- events ----

  /** Told of every event written, after it is: the daemon's log hangs here (`log.ts`), so every decision is one line there too. */
  onEvent: ((project: string, runId: string | null, actor: string, type: string, summary: string) => void) | null = null;

  addEvent(project: string, runId: string | null, actor: string, type: string, summary: string, at = Date.now()): void {
    this.db.prepare("INSERT INTO events (project, run_id, ts, actor, type, summary) VALUES (?, ?, ?, ?, ?, ?)").run(project, runId, at, actor, type, summary.slice(0, 500));
    this.onEvent?.(project, runId, actor, type, summary.slice(0, 500));
  }

  // ---- the machine's samples (`src/core/metrics.ts`) ----

  /** Keeps one sample; a second at the same instant replaces it. */
  sample(s: Sample): void {
    this.db
      .prepare("INSERT OR REPLACE INTO metrics (ts, agents, merges, opened, answered, load, cpu, memory, headroom, projects) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(s.ts, s.agents, s.merges, s.opened, s.answered, s.load, s.cpu ?? null, s.memory, JSON.stringify(s.headroom), s.projects ? JSON.stringify(s.projects) : null);
  }

  /** The samples between `since` and `until`, thinned to `points` at most, oldest first. */
  metrics(since: number, until: number, points?: number): Sample[] {
    const rows = this.db.prepare("SELECT * FROM metrics WHERE ts >= ? AND ts <= ? ORDER BY ts").all(since, until) as Array<Row & { headroom: string; projects: string | null }>;
    const samples = rows.map((r) => ({ ts: Number(r.ts), agents: Number(r.agents), merges: Number(r.merges), opened: Number(r.opened), answered: Number(r.answered), load: Number(r.load), cpu: r.cpu == null ? null : Number(r.cpu), memory: Number(r.memory), headroom: JSON.parse(r.headroom || "{}") as Record<string, number>, projects: r.projects ? (JSON.parse(r.projects) as Record<string, number>) : null }));
    return thin(samples, since, until, points);
  }

  /** Drops the samples older than `before`; answers how many went. The sweep calls it. */
  pruneMetrics(before: number): number {
    return Number(this.db.prepare("DELETE FROM metrics WHERE ts < ?").run(before).changes);
  }

  // ---- the accounts' windows over time (`src/core/accounts.ts`) ----

  /** Keeps one reading of an account's windows (shares used, 0 to 1, or null when not said); one per account and minute, the latest wins. */
  usageSample(account: string, at: number, fiveHour: number | null, sevenDay: number | null): void {
    this.db.prepare("INSERT OR REPLACE INTO account_usage (account, at, five_hour, seven_day) VALUES (?, ?, ?, ?)").run(account, sampleMinute(at), fiveHour, sevenDay);
  }

  /** An account's readings since `since`, oldest first. */
  usageSamples(account: string, since: number): UsageSample[] {
    return (this.db.prepare("SELECT account, at, five_hour, seven_day FROM account_usage WHERE account = ? AND at >= ? ORDER BY at").all(account, since) as Array<{ account: string; at: number; five_hour: number | null; seven_day: number | null }>).map((r) => ({ account: r.account, at: Number(r.at), fiveHour: r.five_hour == null ? null : Number(r.five_hour), sevenDay: r.seven_day == null ? null : Number(r.seven_day) }));
  }

  /** Drops the readings older than `before`, every account's; answers how many went. The sweep calls it. */
  pruneUsageSamples(before: number): number {
    return Number(this.db.prepare("DELETE FROM account_usage WHERE at < ?").run(before).changes);
  }

  /** Forgets an account's readings, when it leaves the list. */
  deleteUsageSamples(account: string): void {
    this.db.prepare("DELETE FROM account_usage WHERE account = ?").run(account);
  }

  /** What the sampler counts off the events: merges, cards opened, cards answered or dismissed, in `[since, until]`, over every project. */
  countsSince(since: number, until: number): { merges: number; opened: number; answered: number } {
    const n = (sql: string) => Number((this.db.prepare(sql).get(since, until) as { n: number }).n);
    return {
      merges: n("SELECT COUNT(*) AS n FROM events WHERE type = 'pr.merged' AND ts >= ? AND ts <= ?"),
      opened: n("SELECT COUNT(*) AS n FROM cards WHERE ts >= ? AND ts <= ?"),
      answered: n("SELECT COUNT(*) AS n FROM cards WHERE answered_at IS NOT NULL AND answered_at >= ? AND answered_at <= ?"),
    };
  }

  // ---- the scorecard's reads (`src/core/scorecard.ts`) ----

  /** The cards opened or closed since `since`, each with its run's end and pull request: of these projects. */
  scoreCards(projects: string[], since: number): Row[] {
    if (!projects.length) return [];
    return this.db
      .prepare(`SELECT c.project, c.kind, c.ts, c.status, c.answer, c.answered_at, c.triage, c.pattern, c.cto, c.run_id, r.ended_at AS run_ended_at, r.pr AS run_pr FROM cards c LEFT JOIN runs r ON r.id = c.run_id WHERE c.project IN (${projects.map(() => "?").join(",")}) AND (c.ts >= ? OR c.answered_at >= ?) ORDER BY c.id`)
      .all(...projects, since, since) as Row[];
  }

  /** The runs started or ended since `since`: of these projects. */
  scoreRuns(projects: string[], since: number): Array<Pick<Run, "project" | "role" | "status" | "started_at" | "ended_at">> {
    if (!projects.length) return [];
    return this.db.prepare(`SELECT project, role, status, started_at, ended_at FROM runs WHERE project IN (${projects.map(() => "?").join(",")}) AND (started_at >= ? OR ended_at >= ?)`).all(...projects, since, since) as unknown as Array<Pick<Run, "project" | "role" | "status" | "started_at" | "ended_at">>;
  }

  /** These projects' events of these types since `since`, oldest first. */
  eventsOfTypes(projects: string[], types: string[], since: number): EventRow[] {
    if (!projects.length || !types.length) return [];
    return this.db.prepare(`SELECT * FROM events WHERE project IN (${projects.map(() => "?").join(",")}) AND type IN (${types.map(() => "?").join(",")}) AND ts >= ? ORDER BY id ASC`).all(...projects, ...types, since) as unknown as EventRow[];
  }

  /** Deletes this project's events older than `before`, but those of the types kept (named, or by prefix); answers how many went. */
  pruneEvents(project: string, before: number, keep: { types: string[]; prefixes: string[] }): number {
    const kept = [`type IN (${keep.types.map(() => "?").join(",")})`, ...keep.prefixes.map(() => "type LIKE ?")].join(" OR ");
    const r = this.db.prepare(`DELETE FROM events WHERE project = ? AND ts < ? AND NOT (${kept})`).run(project, before, ...keep.types, ...keep.prefixes.map((x) => `${x}%`));
    return Number(r.changes);
  }

  runEvents(runId: string, limit = 200): EventRow[] {
    return this.db.prepare("SELECT * FROM events WHERE run_id = ? ORDER BY id DESC LIMIT ?").all(runId, limit) as unknown as EventRow[];
  }

  /** The run's latest event of one of these types, or null. */
  latestEvent(runId: string, types: string[]): EventRow | null {
    return (this.db.prepare(`SELECT * FROM events WHERE run_id = ? AND type IN (${types.map(() => "?").join(",")}) ORDER BY id DESC LIMIT 1`).get(runId, ...types) as unknown as EventRow | undefined) ?? null;
  }

  /** The issues the pull queued since `since`, each with when: the `issues.pull` events name them first (`pulled #12 to plan: …`). */
  pulledIssues(project: string, since: number): Map<string, number> {
    const rows = this.db.prepare("SELECT ts, summary FROM events WHERE project = ? AND type = 'issues.pull' AND ts >= ? ORDER BY ts").all(project, since) as Array<{ ts: number; summary: string }>;
    const out = new Map<string, number>();
    for (const r of rows) {
      const m = /^pulled (\S+) /.exec(r.summary);
      if (m) out.set(m[1]!.replace(/^#/, ""), r.ts);
    }
    return out;
  }

  /** These projects' events in a window (`since` excluded, `until` included), oldest first; for the digest. */
  eventsBetween(projects: string[], since: number, until: number, limit = 5000): EventRow[] {
    if (!projects.length) return [];
    return this.db.prepare(`SELECT * FROM events WHERE project IN (${projects.map(() => "?").join(",")}) AND ts > ? AND ts <= ? ORDER BY id ASC LIMIT ?`).all(...projects, since, until, limit) as unknown as EventRow[];
  }

  /** The latest event of one type in any of these projects, or null: the latest digest. */
  latestOfType(projects: string[], type: string): EventRow | null {
    if (!projects.length) return null;
    return (this.db.prepare(`SELECT * FROM events WHERE project IN (${projects.map(() => "?").join(",")}) AND type = ? ORDER BY id DESC LIMIT 1`).get(...projects, type) as unknown as EventRow | undefined) ?? null;
  }

  /** A project's events of one type since `since`, oldest first: the runs re-homed this week, for the timeline. */
  eventsOfType(project: string, type: string, since: number, limit = 500): EventRow[] {
    return this.db.prepare("SELECT * FROM events WHERE project = ? AND type = ? AND ts >= ? ORDER BY id ASC LIMIT ?").all(project, type, since, limit) as unknown as EventRow[];
  }

  events(limit = 100, project?: string): EventRow[] {
    return this.db.prepare("SELECT * FROM events WHERE (? IS NULL OR project = ?) ORDER BY id DESC LIMIT ?").all(project ?? null, project ?? null, limit) as unknown as EventRow[];
  }

  /**
   * The Activity page: the events of these projects, newest first, each with its run's issue, title and role.
   * `kind` keeps one kind (see `activity.ts`), and without one everything but the daemon's plumbing; `q` keeps the rows whose summary, type, actor, role, issue or title
   * holds it, and a number (`#125`) keeps its issue's and its pull request's rows; `before` (an event id) reads on past the rows already shown. One more row than `limit` says there are more.
   */
  activity(projects: string[], o: { kind?: ActivityKind | null; q?: string | null; before?: number | null; limit?: number } = {}): { events: ActivityRow[]; more: boolean } {
    if (!projects.length) return { events: [], more: false };
    const limit = o.limit ?? 100;
    const where = [`e.project IN (${projects.map(() => "?").join(",")})`];
    const args: Array<string | number> = [...projects];
    if (o.before != null) where.push("e.id < ?"), args.push(o.before);
    const of = ({ types, prefixes }: { types: string[]; prefixes: string[] }) => {
      args.push(...types, ...prefixes.map((x) => `${x}%`));
      return `(e.type IN (${types.map(() => "?").join(",")})${prefixes.map(() => " OR e.type LIKE ?").join("")})`;
    };
    if (!o.kind) where.push(`NOT ${of(PLUMBING)}`);
    else if (o.kind === "runs") where.push(`NOT (${Object.values(KIND_TYPES).map(of).join(" OR ")})`);
    else where.push(of(KIND_TYPES[o.kind]));
    const q = o.q?.trim().toLowerCase();
    const n = q ? searchedNumber(q) : null;
    if (n) {
      // A number is an issue's or a pull request's, whole: its run's, or named in the summary (#125, issue-125, /pull/125).
      const named = ["#", "issue-", "/pull/"].flatMap((p) => [`*${p}${n}`, `*${p}${n}[^0-9]*`]);
      where.push(`(r.issue = ? OR r.pr = ?${named.map(() => " OR e.summary GLOB ?").join("")})`);
      args.push(n, Number(n), ...named);
    } else if (q) {
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(`(${["e.summary", "e.type", "e.actor", "r.role", "r.title", "'#' || r.issue"].map((c) => `LOWER(${c}) LIKE ? ESCAPE '\\'`).join(" OR ")})`);
      args.push(...Array(6).fill(like));
    }
    const rows = this.db
      .prepare(`SELECT e.*, r.issue AS issue, r.title AS title, r.role AS role FROM events e LEFT JOIN runs r ON r.id = e.run_id WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT ?`)
      .all(...args, limit + 1) as unknown as ActivityRow[];
    return { events: rows.slice(0, limit), more: rows.length > limit };
  }

  // ---- cards ----

  /**
   * Opens a card on a run or, with `run_id` null, on an issue; an open one of the kind on the same
   * run or issue is replaced, so nothing stacks duplicates, unless `replace` is false. `pending`
   * while triage reads it: open to nobody yet.
   */
  openCard(c: { project: string; run_id: string | null; issue?: string | null; kind: CardKind; question: string; detail?: string | null; choices?: Choice[]; recommended?: number | null; replace?: boolean; status?: "open" | "pending"; report_state?: ReportState | null }): Card {
    const issue = c.issue ?? null;
    if (c.replace !== false) {
      if (c.run_id) this.db.prepare("UPDATE cards SET status = 'dismissed', answer = 'replaced', answered_at = ? WHERE run_id = ? AND kind = ? AND status IN ('open', 'pending')").run(Date.now(), c.run_id, c.kind);
      else this.db.prepare("UPDATE cards SET status = 'dismissed', answer = 'replaced', answered_at = ? WHERE run_id IS NULL AND project = ? AND issue IS ? AND kind = ? AND status IN ('open', 'pending')").run(Date.now(), c.project, issue, c.kind);
    }
    const r = this.db
      .prepare("INSERT INTO cards (project, run_id, issue, ts, kind, question, detail, choices, recommended, status, report_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(c.project, c.run_id, issue, Date.now(), c.kind, c.question, c.detail ?? null, JSON.stringify(c.choices ?? []), c.recommended ?? null, c.status ?? "open", c.report_state ? JSON.stringify(c.report_state) : null);
    return this.getCard(Number(r.lastInsertRowid))!;
  }

  getCard(id: number): Card | null {
    const r = this.db.prepare("SELECT * FROM cards WHERE id = ?").get(id) as Row | undefined;
    return r ? card(r) : null;
  }

  /** Report cards still in play, including ones folded under a hold or a queued merge. */
  reportCards(runIds: string[]): Card[] {
    return runIds.flatMap((id) => (this.db.prepare("SELECT * FROM cards WHERE run_id = ? AND kind = 'report' AND status IN ('open', 'pending')").all(id) as Row[]).map(card));
  }

  setReportState(id: number, state: ReportState, reread = false): void {
    const heads = this.getCard(id)?.reread_heads ?? [];
    this.db.prepare("UPDATE cards SET report_state = ?, reread_heads = ? WHERE id = ?").run(JSON.stringify(state), JSON.stringify(reread ? [...heads, state.head] : heads), id);
  }

  noteStaleReport(id: number, head: string): boolean {
    const c = this.getCard(id);
    if (!c || c.status !== "open") return false;
    const note = `This card's text is older than the current head ${head.slice(0, 9)}.`;
    if (c.detail?.includes(note)) return false;
    this.db.prepare("UPDATE cards SET detail = ? WHERE id = ?").run(`${c.detail ?? ""}\n\n${note}`.trim(), id);
    return true;
  }

  /**
   * Open cards: of one run, of one project, or every one; with `pending`, those triage still reads too. A snoozed one is
   * left out until its time, and the product manager's suggestions always: they are What's next's, never the inbox's.
   */
  openCards(runId?: string, project?: string, pending = false, now = Date.now()): Card[] {
    const rows = this.db
      .prepare("SELECT * FROM cards WHERE kind != 'suggestion' AND status IN ('open', ?) AND (snoozed_until IS NULL OR snoozed_until <= ?) AND (? IS NULL OR run_id = ?) AND (? IS NULL OR project = ?) ORDER BY id")
      .all(pending ? "pending" : "open", now, runId ?? null, runId ?? null, project ?? null, project ?? null);
    return (rows as Row[]).map(card);
  }

  /** The product manager's open suggestions in a project, oldest first: What's next shows them, nothing counts them. */
  suggestionCards(project: string): Card[] {
    return (this.db.prepare("SELECT * FROM cards WHERE kind = 'suggestion' AND status = 'open' AND project = ? ORDER BY id").all(project) as Row[]).map(card);
  }

  /** Whether the owner rejected a suggestion of these very words in the project: it is not made again. */
  suggestionRejected(project: string, question: string): boolean {
    return this.db.prepare("SELECT 1 FROM cards WHERE kind = 'suggestion' AND status = 'dismissed' AND answer = 'reject' AND project = ? AND question = ? LIMIT 1").get(project, question) !== undefined;
  }

  /** The owner's open tasks in a project, snoozed ones too, oldest first: what the sync with the tracker's open issues reads. */
  taskCards(project: string): Card[] {
    return (this.db.prepare("SELECT * FROM cards WHERE kind = 'task' AND status = 'open' AND project = ? ORDER BY id").all(project) as Row[]).map(card);
  }

  /** A project's stuck cards on no run that still wait for the owner, oldest first: snoozed ones and those still being read too, so what follows a failure finds its card whatever the inbox shows. */
  stuckCards(project: string): Card[] {
    return (this.db.prepare("SELECT * FROM cards WHERE kind = 'stuck' AND run_id IS NULL AND status IN ('open', 'pending') AND project = ? ORDER BY id").all(project) as Row[]).map(card);
  }

  /** The open cards the owner snoozed and whose time has not come, soonest back first: of one project, or every one. */
  snoozedCards(project?: string, now = Date.now()): Card[] {
    const rows = this.db.prepare("SELECT * FROM cards WHERE status = 'open' AND snoozed_until > ? AND (? IS NULL OR project = ?) ORDER BY snoozed_until, id").all(now, project ?? null, project ?? null);
    return (rows as Row[]).map(card);
  }

  /**
   * Sets the open report cards of these runs aside while their pull request is being brought up to date or its checks
   * run (`hold`), or brings them back (`!hold`); a card set aside is out of every count like a snoozed one, but no
   * clock wakes it (`HELD`), and it comes back without telling the notifiers again. True when any card changed.
   */
  holdReports(runIds: string[], hold: boolean): boolean {
    let changed = 0;
    for (const id of runIds) {
      const sql = hold
        ? "UPDATE cards SET snoozed_until = ? WHERE run_id = ? AND kind = 'report' AND status = 'open' AND snoozed_until IS NULL"
        : "UPDATE cards SET snoozed_until = NULL WHERE snoozed_until = ? AND run_id = ? AND kind = 'report'";
      changed += Number(this.db.prepare(sql).run(HELD, id).changes);
    }
    return changed > 0;
  }

  /**
   * Folds the open report cards of these runs while the owner's merge of their pull request is queued until it is up
   * to date and green (`queued`), over a hold or a snooze; or brings them back once it is not (`!queued`). A queued
   * card is out of every count as a held one is. The cards that changed.
   */
  queueReports(runIds: string[], queued: boolean): Card[] {
    const changed: Card[] = [];
    for (const id of runIds) {
      const rows = queued
        ? this.db.prepare("SELECT * FROM cards WHERE run_id = ? AND kind = 'report' AND status = 'open' AND (snoozed_until IS NULL OR snoozed_until != ?)").all(id, MERGE_QUEUED)
        : this.db.prepare("SELECT * FROM cards WHERE run_id = ? AND kind = 'report' AND snoozed_until = ?").all(id, MERGE_QUEUED);
      for (const c of (rows as Row[]).map(card)) {
        this.db.prepare("UPDATE cards SET snoozed_until = ? WHERE id = ?").run(queued ? MERGE_QUEUED : null, c.id);
        changed.push({ ...c, snoozed_until: queued ? MERGE_QUEUED : null });
      }
    }
    return changed;
  }

  /** Snoozes an open card until `until`; false when it is not open. */
  snoozeCard(id: number, until: number): boolean {
    return this.db.prepare("UPDATE cards SET snoozed_until = ? WHERE id = ? AND status = 'open'").run(until, id).changes > 0;
  }

  /** The snoozed cards whose time has come, woken (their snooze cleared) and returned, oldest first: of one project, or every one. */
  wakeSnoozed(project?: string, now = Date.now()): Card[] {
    const due = (this.db.prepare("SELECT * FROM cards WHERE status = 'open' AND snoozed_until IS NOT NULL AND snoozed_until <= ? AND (? IS NULL OR project = ?) ORDER BY id").all(now, project ?? null, project ?? null) as Row[]).map(card);
    for (const c of due) this.db.prepare("UPDATE cards SET snoozed_until = NULL WHERE id = ?").run(c.id);
    return due.map((c) => ({ ...c, snoozed_until: null }));
  }

  /**
   * Triage's verdict on a pending card, which opens it: rewritten (`question`), as written
   * (`failed`), or to be closed at once (`handled`, `note`). Null when it was no longer pending.
   */
  /**
   * An open card the role on cards never read goes back to pending for it; with `again`, one it read already too, its
   * own text, detail and choices put back as the agent wrote them (`before`), so it is read as it first came. False
   * when it is not open, or was read and `again` is not given.
   */
  pendCard(id: number, again = false): boolean {
    if (!again) return this.db.prepare("UPDATE cards SET status = 'pending' WHERE id = ? AND status = 'open' AND triage IS NULL").run(id).changes > 0;
    const card = this.getCard(id);
    if (!card || card.status !== "open") return false;
    const b = card.before;
    this.db
      .prepare("UPDATE cards SET status = 'pending', triage = NULL, before = NULL, question = ?, detail = ?, choices = ? WHERE id = ? AND status = 'open'")
      .run(b?.question ?? card.question, b ? b.detail : card.detail, JSON.stringify(b?.choices ?? card.choices), id);
    return true;
  }

  /** Triage's verdict written on a pending card, which opens; with `hold` it stays pending, for the CTO to read. Null when the card is no longer pending. */
  triageCard(id: number, t: { triage: TriageVerdict; question?: string; choices?: Choice[]; before?: Card["before"]; pattern?: string | null }, hold = false): Card | null {
    const r = this.db
      .prepare(`UPDATE cards SET status = '${hold ? "pending" : "open"}', triage = ?, question = COALESCE(?, question), choices = COALESCE(?, choices), before = ?, pattern = ? WHERE id = ? AND status = 'pending'`)
      .run(t.triage, t.question ?? null, t.choices ? JSON.stringify(t.choices) : null, t.before ? JSON.stringify(t.before) : null, t.pattern || null, id);
    return Number(r.changes) ? this.getCard(id) : null;
  }

  /** The owner's last answers to cards of this kind on the project, newest first, each with its card's id: what they decided before, for triage. Never triage's own. */
  pastAnswers(project: string, kind: CardKind, limit = 20): Array<{ id: number; question: string; answer: string; ts: number }> {
    return (this.db
      .prepare("SELECT id, COALESCE(json_extract(before, '$.question'), question) AS question, answer, answered_at AS ts FROM cards WHERE project = ? AND kind = ? AND status = 'answered' AND answer IS NOT NULL AND answer NOT LIKE '(%' AND answer <> 'replaced' AND triage IS NOT 'handled' AND (cto IS NULL OR json_extract(cto, '$.verdict') NOT IN ('decided', 'waits', 'note') OR json_extract(cto, '$.overruled') IS NOT NULL) ORDER BY answered_at DESC, id DESC LIMIT ?")
      .all(project, kind, limit) as Row[]).map((r) => ({ id: Number(r.id), question: String(r.question), answer: String(r.answer), ts: Number(r.ts) }));
  }

  /** A card as a precedent: one of this project and kind the owner answered in their own words (never triage's). Null otherwise. */
  precedent(project: string, kind: CardKind, id: number): Card | null {
    const c = this.getCard(id);
    return c && c.project === project && c.kind === kind && c.status === "answered" && c.answer && c.triage !== "handled" && !c.answer.startsWith("(") && c.answer !== "replaced" && (!c.cto || !["decided", "waits", "note"].includes(c.cto.verdict) || c.cto.overruled) ? c : null;
  }

  // ---- what the CTO decided ----

  /**
   * The CTO's reading written on a pending card: with `open` the card opens (an escalation, or a
   * decision about to be applied through the owner's own answer), with its question and choices
   * rewritten when given. Null when the card is no longer pending.
   */
  ctoCard(id: number, record: CtoRecord, t: { open: boolean; question?: string; choices?: Choice[]; before?: Card["before"]; pattern?: string | null } = { open: true }): Card | null {
    const r = this.db
      .prepare(`UPDATE cards SET status = '${t.open ? "open" : "pending"}', cto = ?, question = COALESCE(?, question), choices = COALESCE(?, choices), before = COALESCE(before, ?), pattern = COALESCE(pattern, ?) WHERE id = ? AND status = 'pending'`)
      .run(JSON.stringify(record), t.question ?? null, t.choices ? JSON.stringify(t.choices) : null, t.before ? JSON.stringify(t.before) : null, t.pattern || null, id);
    return Number(r.changes) ? this.getCard(id) : null;
  }

  /** An open card the CTO never read, nor was offered, goes back to pending for it. False when it is not open or carries a record. */
  pendForCto(id: number): boolean {
    return this.db.prepare("UPDATE cards SET status = 'pending' WHERE id = ? AND status = 'open' AND cto IS NULL").run(id).changes > 0;
  }

  /**
   * An open card the verifier never held goes back to pending for it. False when it is not open or carries a record
   * of the verifier's; with `again`, the record is no bar: a card whose session a daemon restart cut short.
   */
  pendForVerify(id: number, again = false): boolean {
    return this.db.prepare("UPDATE cards SET status = 'pending' WHERE id = ? AND status = 'open' AND (verify IS NULL OR ?)").run(id, again ? 1 : 0).changes > 0;
  }

  /** A pending card nobody reads any more opens as it is, for the owner. */
  openPending(id: number): Card | null {
    const r = this.db.prepare("UPDATE cards SET status = 'open' WHERE id = ? AND status = 'pending'").run(id);
    return Number(r.changes) ? this.getCard(id) : null;
  }

  /** The record on a card rewritten, whatever its status: a decision that could not be applied, an overrule. */
  setCto(id: number, record: CtoRecord): void {
    this.db.prepare("UPDATE cards SET cto = ? WHERE id = ?").run(JSON.stringify(record), id);
  }

  /** The owner overruled a decision: the card's answer is the owner's from now on, a precedent as any answer of theirs. */
  overruleCard(id: number, answer: string, record: CtoRecord): void {
    this.db.prepare("UPDATE cards SET status = 'answered', answer = ?, cto = ? WHERE id = ?").run(answer, JSON.stringify(record), id);
  }

  /** The cards the CTO decided (decided, waits, note), newest first: of these projects, of one kind when given, since a time when given. */
  decisions(projects: string[], o: { kind?: CardKind; since?: number; limit?: number } = {}): Card[] {
    if (!projects.length) return [];
    return (this.db
      .prepare(`SELECT * FROM cards WHERE cto IS NOT NULL AND json_extract(cto, '$.verdict') IN ('decided', 'waits', 'note') AND project IN (${projects.map(() => "?").join(",")}) AND (? IS NULL OR kind = ?) AND json_extract(cto, '$.at') > ? ORDER BY json_extract(cto, '$.at') DESC, id DESC LIMIT ?`)
      .all(...projects, o.kind ?? null, o.kind ?? null, o.since ?? 0, o.limit ?? 100) as Row[]).map(card);
  }

  /**
   * The verifier's record written on a card, with its text rewritten when given (only while it is
   * still pending: a card closed or opened meanwhile keeps its words). False when the card is gone.
   */
  setVerify(id: number, record: VerifyRecord, text?: { question: string; detail: string }): boolean {
    if (!text) return Number(this.db.prepare("UPDATE cards SET verify = ? WHERE id = ?").run(JSON.stringify(record), id).changes) > 0;
    return Number(this.db.prepare("UPDATE cards SET verify = ?, question = ?, detail = ? WHERE id = ? AND status = 'pending'").run(JSON.stringify(record), text.question, text.detail, id).changes) > 0;
  }

  /** The cards still pending, of one project: triage, the CTO or the verifier reads each, or a restart left it there. */
  pendingCards(project: string): Card[] {
    return (this.db.prepare("SELECT * FROM cards WHERE status = 'pending' AND project = ? ORDER BY id").all(project) as Row[]).map(card);
  }

  // ---- what triage learns ----

  /** The project's rules, oldest first. */
  triageRules(project: string): TriageRule[] {
    return (this.db.prepare("SELECT * FROM triage_rules WHERE project = ? ORDER BY id").all(project) as Row[]).map(triageRule);
  }

  getTriageRule(id: number): TriageRule | null {
    const r = this.db.prepare("SELECT * FROM triage_rules WHERE id = ?").get(id) as Row | undefined;
    return r ? triageRule(r) : null;
  }

  addTriageRule(r: Pick<TriageRule, "project" | "kind" | "pattern" | "answer">): TriageRule {
    const row = this.db.prepare("INSERT INTO triage_rules (project, kind, pattern, answer, updated_at) VALUES (?, ?, ?, ?, ?)").run(r.project, r.kind, r.pattern, r.answer, Date.now());
    return this.getTriageRule(Number(row.lastInsertRowid))!;
  }

  updateTriageRule(id: number, patch: Partial<Pick<TriageRule, "pattern" | "status" | "applied" | "cards" | "overrides" | "proposal">>): TriageRule {
    const now = this.getTriageRule(id);
    if (!now) throw new Error(`no triage rule ${id}`);
    const next = { ...now, ...patch };
    this.db
      .prepare("UPDATE triage_rules SET pattern = ?, status = ?, applied = ?, cards = ?, overrides = ?, proposal = ?, updated_at = ? WHERE id = ?")
      .run(next.pattern, next.status, next.applied, JSON.stringify(next.cards), next.overrides, next.proposal, Date.now(), id);
    return this.getTriageRule(id)!;
  }

  /** An open card's detail, written again. */
  updateCardDetail(id: number, detail: string): void {
    this.db.prepare("UPDATE cards SET detail = ? WHERE id = ? AND status = 'open'").run(detail, id);
  }

  /** An open card's question and detail, written again (an edited issue's task). */
  setCardText(id: number, question: string, detail: string | null): void {
    this.db.prepare("UPDATE cards SET question = ?, detail = ? WHERE id = ? AND status = 'open'").run(question, detail, id);
  }

  /** An open suggestion written again in place when its proposal changed: new words and a new time, so its wait before it is accepted on its own, and before it lapses, starts again. */
  rewriteSuggestion(id: number, question: string, detail: string | null, at = Date.now()): void {
    this.db.prepare("UPDATE cards SET question = ?, detail = ?, ts = ? WHERE id = ? AND kind = 'suggestion' AND status = 'open'").run(question, detail, at, id);
  }

  /** An open card's choices, written again (a secret card once the owner's session is open). */
  setCardChoices(id: number, choices: Choice[]): void {
    this.db.prepare("UPDATE cards SET choices = ? WHERE id = ? AND status = 'open'").run(JSON.stringify(choices), id);
  }

  closeCard(id: number, status: "answered" | "dismissed", answer: string | null): void {
    this.db.prepare("UPDATE cards SET status = ?, answer = ?, answered_at = ? WHERE id = ? AND status IN ('open', 'pending')").run(status, answer, Date.now(), id);
  }

  // ---- settings ----

  setting(key: string): string | null {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** The settings whose key starts with `prefix`. */
  settingsLike(prefix: string): Array<{ key: string; value: string }> {
    return this.db.prepare("SELECT key, value FROM settings WHERE substr(key, 1, ?) = ? ORDER BY key").all(prefix.length, prefix) as Array<{ key: string; value: string }>;
  }

  deleteSetting(key: string): void {
    this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  }

  // ---- the chats: HR's on Team, the product manager's on Plan ----

  addHrMessage(m: { project: string; who: HrMessage["who"]; text: string; choices?: Choice[]; status?: HrMessage["status"]; chat?: ChatKind }): HrMessage {
    const chat = m.chat ?? "hr";
    const r = this.db.prepare("INSERT INTO hr_messages (project, chat, ts, who, text, choices, status) VALUES (?, ?, ?, ?, ?, ?, ?)").run(m.project, chat, Date.now(), m.who, m.text.slice(0, 20_000), JSON.stringify(m.choices ?? []), m.status ?? null);
    return this.hrMessages(m.project, 1, Number(r.lastInsertRowid), chat)[0]!;
  }

  /** A project's chat (HR's unless said), oldest first: the latest `limit` messages, or the one with `id`. */
  hrMessages(project: string, limit = 200, id?: number, chat: ChatKind = "hr"): HrMessage[] {
    const rows = this.db.prepare("SELECT * FROM hr_messages WHERE project = ? AND chat = ? AND (? IS NULL OR id = ?) ORDER BY id DESC LIMIT ?").all(project, chat, id ?? null, id ?? null, limit) as Row[];
    return rows.reverse().map(({ chat: _, ...r }) => ({ ...(r as unknown as HrMessage), choices: JSON.parse(String(r.choices)) as Choice[] }));
  }

  /** What the chats' agents said (`hr`, `pm`, `ask`) in any of these projects after `since` and up to `until`, oldest first: Jarvis's alerts. */
  chatLinesBetween(projects: string[], since: number, until: number, limit = 500): Array<{ id: number; project: string; chat: ChatKind; ts: number; who: "hr" | "pm" | "ask" }> {
    if (!projects.length) return [];
    return this.db
      .prepare(`SELECT id, project, chat, ts, who FROM hr_messages WHERE project IN (${projects.map(() => "?").join(",")}) AND who IN ('hr', 'pm', 'ask') AND ts > ? AND ts <= ? ORDER BY id ASC LIMIT ?`)
      .all(...projects, since, until, limit) as unknown as Array<{ id: number; project: string; chat: ChatKind; ts: number; who: "hr" | "pm" | "ask" }>;
  }

  /** Forgets every line of a project's chat (HR's unless said); how many there were. */
  clearHrMessages(project: string, chat: ChatKind = "hr"): number {
    return Number(this.db.prepare("DELETE FROM hr_messages WHERE project = ? AND chat = ?").run(project, chat).changes);
  }

  /** Closes the open questions of a project's chat (HR's unless said). */
  closeHrQuestions(project: string, status: "answered" | "dismissed", chat: ChatKind = "hr"): void {
    this.db.prepare("UPDATE hr_messages SET status = ? WHERE project = ? AND chat = ? AND who = 'ask' AND status = 'open'").run(status, project, chat);
  }

  // ---- moving from a repository's own database ----

  /**
   * Copies a repository's own database in, once: its runs (with their tokens), cards and events,
   * and its settings, which become the project's (`<project>:<key>`). The file itself is left as it is.
   * Returns null when it was imported before.
   */
  importFrom(file: string, project: string): { runs: number; cards: number; events: number } | null {
    const done = `imported:${file}`;
    if (this.setting(done)) return null;
    const src = new DatabaseSync(file, { readOnly: true });
    const counts = { runs: 0, cards: 0, events: 0 };
    try {
      const has = (table: string) => !!src.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      const copy = (table: string, rows: Row[], skip: string[] = [], conflict = "") => {
        let n = 0;
        for (const row of rows) {
          const keys = Object.keys(row).filter((k) => !skip.includes(k));
          const r = this.db.prepare(`INSERT ${conflict} INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(keys.map((k) => row[k]) as never[]));
          n += Number(r.changes);
        }
        return n;
      };
      this.db.exec("BEGIN");
      try {
        // Ids that are counters here are given new ones; a run keeps its id, so its events and cards follow it.
        if (has("runs")) counts.runs = copy("runs", src.prepare("SELECT * FROM runs").all() as Row[], [], "OR IGNORE");
        if (has("run_usage")) copy("run_usage", src.prepare("SELECT * FROM run_usage").all() as Row[], [], "OR IGNORE");
        if (has("cards")) counts.cards = copy("cards", src.prepare("SELECT * FROM cards ORDER BY id").all() as Row[], ["id"]);
        if (has("events")) counts.events = copy("events", src.prepare("SELECT * FROM events ORDER BY id").all() as Row[], ["id"]);
        if (has("settings")) for (const s of src.prepare("SELECT key, value FROM settings").all() as Array<{ key: string; value: string }>) this.setSetting(`${project}:${s.key}`, s.value);
        this.setSetting(done, String(Date.now()));
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    } finally {
      src.close();
    }
    return counts;
  }
}
