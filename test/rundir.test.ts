import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closeRunDirs, makeRunTmp } from "../src/core/rundir.ts";

/** Every path under `dir` that others may read, as `find dir -perm -o+r` finds them. */
function othersRead(dir: string): string[] {
  const found: string[] = [];
  const walk = (path: string) => {
    const st = statSync(path);
    if (st.mode & 0o004) found.push(path);
    if (st.isDirectory()) for (const name of readdirSync(path)) walk(join(path, name));
  };
  walk(dir);
  return found;
}

/** A run folder as runs made them before they were private: 755 and 644, the secret inline in the launch script. */
function oldRun(data: string, kind: string, id: string): string {
  const dir = join(data, kind, id);
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "prompt.txt"), "build it\n");
  writeFileSync(join(dir, "launch.sh"), `#!/bin/sh\nexport SHOGUN_RUN_ID=${id}\nexport SHOGUN_HOOK_SECRET=abc123\nexec claude\n`);
  writeFileSync(join(dir, "bin", "tool"), "#!/bin/sh\n");
  chmodSync(join(dir, "launch.sh"), 0o755);
  chmodSync(join(dir, "bin", "tool"), 0o755);
  for (const d of [join(data, kind), dir, join(dir, "bin")]) chmodSync(d, 0o755);
  return dir;
}

describe("old run folders", () => {
  it("are made private, and no launch script keeps a secret: an ended run's goes, a live run's loses the line", () => {
    const data = mkdtempSync(join(tmpdir(), "sf-rundir-"));
    const ended = oldRun(data, "runs", "aaaa0001");
    const live = oldRun(data, "runs", "aaaa0002");
    const hr = oldRun(data, "hr", "hr-abc");
    writeFileSync(join(data, "runs", "aaaa0003"), "not a folder");
    chmodSync(join(data, "runs", "aaaa0003"), 0o644);
    expect(othersRead(data).length).toBeGreaterThan(0);

    const changed = closeRunDirs(data, (id) => id === "aaaa0002");
    expect(changed.scripts).toBe(3);
    expect(othersRead(join(data, "runs"))).toEqual([]);
    expect(othersRead(join(data, "hr"))).toEqual([]);
    expect(statSync(join(ended, "prompt.txt")).mode & 0o777).toBe(0o600);
    expect(statSync(join(ended, "bin")).mode & 0o777).toBe(0o700);
    expect(statSync(join(ended, "bin", "tool")).mode & 0o777).toBe(0o700);
    expect(existsSync(join(ended, "launch.sh"))).toBe(false);
    expect(existsSync(join(hr, "launch.sh"))).toBe(false);
    expect(readFileSync(join(live, "launch.sh"), "utf8")).toBe("#!/bin/sh\nexport SHOGUN_RUN_ID=aaaa0002\nexec claude\n");
    expect(statSync(join(live, "launch.sh")).mode & 0o777).toBe(0o700);

    // Once closed, nothing more to do.
    expect(closeRunDirs(data, () => false)).toEqual({ closed: 0, scripts: 0 });
  });

  it("is nothing to do without a runs folder", () => {
    expect(closeRunDirs(mkdtempSync(join(tmpdir(), "sf-rundir-")), () => false)).toEqual({ closed: 0, scripts: 0 });
  });
});

describe("a run's temp folder", () => {
  it("is made 700, kept when it is already the run's own, and refused when it is a link", () => {
    const root = mkdtempSync(join(tmpdir(), "sf-runtmp-"));
    const dir = makeRunTmp("abc", root);
    expect(dir).toBe(join(root, "shogun-abc"));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    writeFileSync(join(dir, "msg.txt"), "x");
    chmodSync(dir, 0o755);
    expect(makeRunTmp("abc", root)).toBe(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(existsSync(join(dir, "msg.txt"))).toBe(true);
    symlinkSync(mkdtempSync(join(tmpdir(), "sf-elsewhere-")), join(root, "shogun-def"));
    expect(() => makeRunTmp("def", root)).toThrow(/not the run's own/);
  });
});
