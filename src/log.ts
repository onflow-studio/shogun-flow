// The daemon's log, `~/.shogun/daemon.log`: one timestamped line for what each pass decided, so "why
// did nothing start in the last hour" is answered without the database. The daemon writes it itself,
// however it was started; the service points the process's own output at the same file, so a crash
// lands there too. Never a secret: no token, topic or environment value is ever passed in.
import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { generation, lastGeneration, LOG_KEEP, LOG_MAX_BYTES, logSize, rotateLog, tailBytes } from "./log-rotate.ts";
import { placesWords, type DispatchPlan } from "./core/dispatcher.ts";
import { issueRef } from "./core/outcome.ts";

export interface Log {
  /** One line, timestamped. A newline inside is kept as an indented line under it, as an error's stack is. */
  line(text: string): void;
  /** A caught error: where it was caught, its message, and its stack indented under the line. */
  error(where: string, e: unknown): void;
}

/** A log that keeps nothing: tests, and a daemon with no home to write to. */
export const noLog: Log = { line: () => {}, error: () => {} };

/**
 * Marks an error as one to expect (a host out of reach, a rate limit): the log keeps one line of it,
 * no stack, and not the same line again within `SAME_ERROR_MS`. `quiet`: what it says was said once
 * already (a pause that began), so the log keeps nothing of it.
 */
export function expected<E extends Error>(e: E, quiet = false): E {
  return Object.assign(e, { expected: true, ...(quiet ? { quiet: true } : {}) });
}

export const isExpected = (e: unknown): boolean => e instanceof Error && (e as { expected?: unknown }).expected === true;
export const isQuiet = (e: unknown): boolean => e instanceof Error && (e as { quiet?: unknown }).quiet === true;

/** How long the same expected error from the same place is not written again. */
export const SAME_ERROR_MS = 3_600_000;

/** An error's message, and its stack frames (without the message line) when it has one; the message alone for an expected one. */
export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  if (isExpected(e)) return e.message;
  const stack = (e.stack ?? "").split("\n").slice(1).map((l) => l.trim()).filter(Boolean);
  return [e.message, ...stack].join("\n");
}

/** The log's lines for one entry: the first timestamped, the rest indented under it. */
export function formatEntry(at: Date, text: string): string {
  const [first = "", ...rest] = text.split("\n");
  return [`${at.toISOString()} ${first}`, ...rest.map((l) => `    ${l}`)].join("\n") + "\n";
}

/** The log's size is read from the disk again after this many lines: the service's own output lands in the file too, uncounted. */
const SIZE_EVERY = 200;

export class FileLog implements Log {
  /** The log's size as far as this writer knows: read at the first line, counted after, read again every `SIZE_EVERY` lines. */
  private size: number | null = null;
  private lines = 0;

  constructor(
    readonly path: string,
    private readonly now: () => Date = () => new Date(),
    /** When the log is rotated and how many generations stay (`src/log-rotate.ts`); `maxBytes: 0` never rotates. */
    private readonly keep: { maxBytes?: number; keep?: number } = {},
  ) {}

  line(text: string): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const entry = formatEntry(this.now(), text);
      appendFileSync(this.path, entry);
      this.grew(Buffer.byteLength(entry));
    } catch {
      /* a log that cannot be written never stops the daemon */
    }
  }

  /** Rotates the log once it is large enough, and says so in the new one. */
  private grew(bytes: number): void {
    const max = this.keep.maxBytes ?? LOG_MAX_BYTES;
    if (max <= 0) return;
    if (this.size === null || ++this.lines % SIZE_EVERY === 0) this.size = logSize(this.path);
    else this.size += bytes;
    if (this.size < max) return;
    const keep = this.keep.keep ?? LOG_KEEP;
    try {
      if (rotateLog(this.path, { maxBytes: max, keep })) appendFileSync(this.path, formatEntry(this.now(), `log: rotated at ${Math.round(max / 1024 / 1024) || "under 1"} MB; the earlier lines are in ${basename(generation(this.path, 1))}, ${keep} such files are kept`));
    } catch {
      /* a log that cannot be rotated grows: the next line tries again */
    }
    this.size = logSize(this.path);
  }

  /** The last expected error written from each place, and when. */
  private said = new Map<string, { text: string; at: number }>();

  error(where: string, e: unknown): void {
    if (isQuiet(e)) return;
    const text = errorText(e);
    if (isExpected(e)) {
      const at = this.now().getTime();
      const last = this.said.get(where);
      if (last && last.text === text && at - last.at < SAME_ERROR_MS) return;
      this.said.set(where, { text, at });
    } else {
      this.said.delete(where);
    }
    this.line(`error: ${where}: ${text}`);
  }
}

/**
 * The last `n` entries of the log (an entry's indented lines go with it); none when there is no file yet.
 * Only the log's end is read, never the whole file, and a log just rotated is read with the newest
 * generation before it, so the tail is whole on both sides of a rotation.
 */
export function tailLog(path: string, n = 20): string[] {
  const last = (text: string): { lines: string[]; entries: number } => {
    const lines = text.trimEnd().split("\n").filter((l) => l !== "");
    let start = lines.length;
    let entries = 0;
    for (; start > 0 && entries < n; start--) if (!lines[start - 1]!.startsWith("    ")) entries++;
    return { lines: lines.slice(start), entries };
  };
  const now = last(tailBytes(path));
  if (now.entries >= n) return now.lines;
  const before = lastGeneration(path);
  return before ? last(`${before.trimEnd()}\n${now.lines.join("\n")}`).lines : now.lines;
}

/** Events the agent's session reports as it works, left out of the log: what the daemon decided is what it keeps. */
const CHATTER = new Set(["prompt", "tool", "note", "background", "spool.read", "project.serve"]);

/**
 * The log's line for an event, or null for one the log leaves out: the daemon's decisions (a run's
 * start and end, a review, a merge, a ci-fixer, a hand-over, the sweep, the machine sleeping), the
 * owner's and the code host's, and what the agent's turn ended on; not each tool call.
 */
export function eventLine(project: string, runId: string | null, actor: string, type: string, summary: string): string | null {
  if (CHATTER.has(type)) return null;
  return `${project}${runId ? ` run ${runId.slice(0, 8)}` : ""} ${actor} ${type}: ${summary.replace(/\s*\n\s*/g, " · ")}`;
}

export interface DispatchSeen {
  project: string;
  plan: DispatchPlan;
  /** Places the project holds, and its own cap. */
  live: number;
  cap: number;
  /** Its issues whose runs wait for the owner: they hold no place. */
  waiting?: number;
  /** Why the tracker could not be asked, when it could not. */
  error?: string | null;
}

/**
 * One pass of the dispatcher in a line, every project in it: what starts, why each waiting issue waits,
 * the places held, or that nothing is ready. The same line as the last pass's means nothing changed,
 * and the caller writes nothing.
 */
export function dispatchLine(seen: DispatchSeen[]): string {
  if (!seen.length) return "dispatch: no project served";
  const parts = seen.map((p) => {
    const bits: string[] = [];
    if (p.error) bits.push(`could not read its issues: ${p.error}`);
    if (p.plan.mode !== "live") bits.push(p.plan.start.length ? `off, would start ${p.plan.start.map((i) => issueRef(i.id)).join(", ")}` : "off");
    else if (p.plan.start.length) bits.push(`starts ${p.plan.start.map((i) => `${issueRef(i.id)}${p.plan.planning.includes(i.id) ? " (plan)" : ""}`).join(", ")}`);
    for (const w of p.plan.waiting) bits.push(`${issueRef(w.issue.id)} ${w.reason}`);
    if (p.live || p.waiting) bits.push(placesWords(p.live, p.cap, p.waiting));
    if (!bits.length) bits.push("nothing ready");
    return `${p.project} ${bits.join(" · ")}`;
  });
  return `dispatch: ${parts.join(" · ")}`;
}
