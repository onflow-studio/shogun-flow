// The daemon's log kept small. The daemon writes `daemon.log` itself, by path, and when it runs as
// a service launchd (`StandardOutPath`) or systemd (`append:`) holds the same file open for the
// process's own output, in append mode. So the file is never renamed, which would leave that output
// going to the old one: its lines are copied to a compressed generation beside it and the file is
// emptied in place (copy, then truncate). The daemon does both in one step of its one thread, so
// none of its own lines falls between the two, and an append-mode writer carries on at the new end.
//
// `daemon.log.1.gz` is the newest generation, `daemon.log.<LOG_KEEP>.gz` the oldest; older ones go.
import { chmodSync, closeSync, existsSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";

/** The log is rotated once it is this large: 10 MB, a few days of a busy machine. */
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
/** How many compressed generations are kept. */
export const LOG_KEEP = 5;
/** How much of the log's end `tailBytes` reads: enough for any tail a command asks for, never the whole file. */
export const TAIL_BYTES = 256 * 1024;

/** The path of a generation: `daemon.log.1.gz`. */
export const generation = (path: string, n: number): string => `${path}.${n}.gz`;

/** The log's size, 0 when there is none. */
export function logSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * Rotates the log when it reached `maxBytes`: the generations move up by one (the oldest past `keep`
 * is removed), the log's lines become generation 1, compressed and readable by the owner alone as
 * the log is, and the log itself is emptied in place. True when it rotated. A step that fails leaves
 * the log as it was: it is never emptied before its copy is written.
 */
export function rotateLog(path: string, o: { maxBytes?: number; keep?: number } = {}): boolean {
  const maxBytes = o.maxBytes ?? LOG_MAX_BYTES;
  const keep = Math.max(1, o.keep ?? LOG_KEEP);
  if (logSize(path) < maxBytes) return false;
  const text = readFileSync(path);
  const fresh = `${generation(path, 1)}.tmp`;
  writeFileSync(fresh, gzipSync(text), { mode: 0o600 });
  rmSync(generation(path, keep), { force: true });
  for (let n = keep - 1; n >= 1; n--) if (existsSync(generation(path, n))) renameSync(generation(path, n), generation(path, n + 1));
  renameSync(fresh, generation(path, 1));
  chmodSync(generation(path, 1), 0o600);
  // What another writer appended since the read (the service's own output) is kept: only what was copied is cut.
  const now = readFileSync(path);
  if (now.length > text.length) writeFileSync(path, now.subarray(text.length));
  else truncateSync(path, 0);
  return true;
}

/** The end of a file as text, at most `bytes` of it, from the start of a whole line; empty when there is no file. */
export function tailBytes(path: string, bytes = TAIL_BYTES): string {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return "";
  }
  try {
    const size = statSync(path).size;
    const from = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - from);
    readSync(fd, buffer, 0, buffer.length, from);
    const text = buffer.toString("utf8");
    // Cut mid-line: the first line is a piece of one, left out.
    return from > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    closeSync(fd);
  }
}

const mb = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(bytes ? 1 : 0, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** `doctor`'s line on the log: its size, when it rotates and how many older files are kept; a warning for one far past its size, which a daemon from before the rotation left. */
export function logCheck(path: string, o: { maxBytes?: number; keep?: number } = {}): { name: string; ok: boolean; warn?: boolean; detail: string; fix?: string } {
  const max = o.maxBytes ?? LOG_MAX_BYTES;
  const keep = o.keep ?? LOG_KEEP;
  const size = logSize(path);
  let older = 0;
  for (let n = 1; n <= keep; n++) if (existsSync(generation(path, n))) older++;
  const detail = `${path}: ${mb(size)}, rotated at ${mb(max)}; ${older} of ${keep} older files kept (${path}.N.gz)`;
  return size > max * 1.5 ? { name: "daemon log", ok: true, warn: true, detail, fix: "restart the daemon: it rotates the log at its first line" } : { name: "daemon log", ok: true, detail };
}

/** The newest generation's text, for a tail that reaches past a rotation; empty when there is none or it cannot be read. */
export function lastGeneration(path: string): string {
  try {
    return gunzipSync(readFileSync(generation(path, 1))).toString("utf8");
  } catch {
    return "";
  }
}
