import { appendFileSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { FileLog, tailLog } from "../src/log.ts";
import { generation, lastGeneration, LOG_KEEP, LOG_MAX_BYTES, logCheck, rotateLog, tailBytes } from "../src/log-rotate.ts";
import { statusLog } from "../src/main.ts";

const fresh = () => join(mkdtempSync(join(tmpdir(), "shogun-rotate-")), "daemon.log");
const unzipped = (path: string) => gunzipSync(readFileSync(path)).toString("utf8");

describe("the daemon's log rotates", () => {
  it("at 10 MB, keeping five compressed files", () => {
    expect(LOG_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(LOG_KEEP).toBe(5);
  });

  it("leaves a small log alone, and a missing one", () => {
    const path = fresh();
    expect(rotateLog(path, { maxBytes: 100 })).toBe(false);
    writeFileSync(path, "short\n");
    expect(rotateLog(path, { maxBytes: 100 })).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("short\n");
    expect(existsSync(generation(path, 1))).toBe(false);
  });

  it("copies the log to a compressed file readable by the owner alone and empties it in place, the same file", () => {
    const path = fresh();
    writeFileSync(path, "a line\n".repeat(50));
    const inode = statSync(path).ino;
    expect(rotateLog(path, { maxBytes: 100 })).toBe(true);
    expect(statSync(path).size).toBe(0);
    expect(statSync(path).ino).toBe(inode);
    expect(unzipped(generation(path, 1))).toBe("a line\n".repeat(50));
    expect(statSync(generation(path, 1)).mode & 0o777).toBe(0o600);
  });

  it("keeps a writer that holds the file open in append mode, as the service's output is, writing into the new log", () => {
    const path = fresh();
    writeFileSync(path, "");
    // What launchd's StandardOutPath and systemd's append: do: one descriptor, opened once, in append mode.
    const held = openSync(path, "a");
    writeSync(held, "before the rotation\n".repeat(20));
    expect(rotateLog(path, { maxBytes: 100 })).toBe(true);
    writeSync(held, "after the rotation\n");
    closeSync(held);
    expect(readFileSync(path, "utf8")).toBe("after the rotation\n");
    expect(unzipped(generation(path, 1))).toContain("before the rotation");
  });

  it("moves the older files up by one and drops the oldest", () => {
    const path = fresh();
    for (let round = 1; round <= 4; round++) {
      writeFileSync(path, `round ${round}\n`.repeat(30));
      expect(rotateLog(path, { maxBytes: 100, keep: 3 })).toBe(true);
    }
    expect(unzipped(generation(path, 1))).toContain("round 4");
    expect(unzipped(generation(path, 2))).toContain("round 3");
    expect(unzipped(generation(path, 3))).toContain("round 2");
    expect(existsSync(generation(path, 4))).toBe(false);
  });

  it("is done by the log's own writer once the file is large enough, which says so in the new log", () => {
    const path = fresh();
    let t = 0;
    const log = new FileLog(path, () => new Date(1_700_000_000_000 + 1000 * t++), { maxBytes: 2000, keep: 2 });
    for (let i = 0; i < 100; i++) log.line(`pass ${i}: nothing ready`);
    expect(statSync(path).size).toBeLessThan(2200);
    expect(existsSync(generation(path, 1))).toBe(true);
    expect(existsSync(generation(path, 3))).toBe(false);
    const all = [2, 1].filter((n) => existsSync(generation(path, n))).map((n) => unzipped(generation(path, n))).join("") + readFileSync(path, "utf8");
    // The latest lines are all there, in order, across the files kept.
    const passes = [...all.matchAll(/pass (\d+):/g)].map((m) => Number(m[1]));
    expect(passes.at(-1)).toBe(99);
    expect(passes).toEqual([...passes].sort((a, b) => a - b));
    expect(new Set(passes).size).toBe(passes.length);
    expect(all).toMatch(/log: rotated at under 1 MB; the earlier lines are in daemon\.log\.1\.gz, 2 such files are kept/);
    // It also counts what the service's own output added to the file.
    const big = fresh();
    const quiet = new FileLog(big, () => new Date(0), { maxBytes: 500 });
    quiet.line("first");
    appendFileSync(big, "x".repeat(600) + "\n");
    for (let i = 0; i < 200; i++) quiet.line("l");
    expect(existsSync(generation(big, 1))).toBe(true);
  });

  it("never rotates with a size of 0, and a log it cannot rotate still takes the line", () => {
    const path = fresh();
    const log = new FileLog(path, () => new Date(0), { maxBytes: 0 });
    for (let i = 0; i < 50; i++) log.line("a line that would be past any small size");
    expect(existsSync(generation(path, 1))).toBe(false);
  });
});

describe("reading the log across a rotation", () => {
  it("reads only the log's end, from a whole line", () => {
    const path = fresh();
    writeFileSync(path, Array.from({ length: 1000 }, (_, i) => `2026-10-08T12:00:00.000Z line ${i}`).join("\n") + "\n");
    const tail = tailBytes(path, 200);
    expect(tail.length).toBeLessThan(200);
    expect(tail.startsWith("2026-10-08")).toBe(true);
    expect(tail.trimEnd().endsWith("line 999")).toBe(true);
    expect(tailBytes(join(path, "missing"))).toBe("");
    expect(tailLog(path, 3)).toEqual(["2026-10-08T12:00:00.000Z line 997", "2026-10-08T12:00:00.000Z line 998", "2026-10-08T12:00:00.000Z line 999"]);
  });

  it("status still shows the last twenty lines right after a rotation: the newest older file fills what the new log lacks", () => {
    const path = fresh();
    writeFileSync(path, Array.from({ length: 40 }, (_, i) => `t old ${i}`).join("\n") + "\n    a stack frame\n");
    rotateLog(path, { maxBytes: 10 });
    expect(lastGeneration(path)).toContain("old 39");
    appendFileSync(path, "t new 0\nt new 1\n");
    const tail = tailLog(path, 5);
    expect(tail).toEqual(["t old 37", "t old 38", "t old 39", "    a stack frame", "t new 0", "t new 1"]);
    expect(statusLog(path, 5)).toContain("the last 5 lines");
    // With the new log long enough, the older file is not read at all.
    for (let i = 2; i < 10; i++) appendFileSync(path, `t new ${i}\n`);
    expect(tailLog(path, 3)).toEqual(["t new 7", "t new 8", "t new 9"]);
    expect(lastGeneration(fresh())).toBe("");
  });

  it("doctor says the log's size and what is kept, and warns of one far past its size", () => {
    const path = fresh();
    expect(logCheck(path, { maxBytes: 1000, keep: 3 })).toMatchObject({ name: "daemon log", ok: true, detail: `${path}: 0 KB, rotated at 1 KB; 0 of 3 older files kept (${path}.N.gz)` });
    writeFileSync(path, "x".repeat(2000));
    expect(logCheck(path, { maxBytes: 1000, keep: 3 })).toMatchObject({ ok: true, warn: true, fix: "restart the daemon: it rotates the log at its first line" });
    rotateLog(path, { maxBytes: 1000, keep: 3 });
    expect(logCheck(path, { maxBytes: 1000, keep: 3 }).detail).toContain("1 of 3 older files kept");
  });
});
