import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LIVE, type Card, type CardKind, type Choice, type EventRow, type Run } from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project TEXT NOT NULL, issue INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
  role TEXT NOT NULL, role_version TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, stage TEXT, pr INTEGER,
  branch TEXT NOT NULL, workdir TEXT NOT NULL, session TEXT NOT NULL, session_id TEXT, resumes INTEGER NOT NULL DEFAULT 0, last_message TEXT, outcome TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER, last_event_at INTEGER NOT NULL, cleaned_at INTEGER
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
    if (!columns.includes("cleaned_at")) this.db.exec("ALTER TABLE runs ADD COLUMN cleaned_at INTEGER");
    if (!columns.includes("resumes")) this.db.exec("ALTER TABLE runs ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0");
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

  recentRuns(limit = 30): Run[] {
    return this.db.prepare(`SELECT * FROM runs WHERE status NOT IN (${LIVE.map(() => "?").join(",")}) ORDER BY ended_at DESC LIMIT ?`).all(...LIVE, limit) as unknown as Run[];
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
