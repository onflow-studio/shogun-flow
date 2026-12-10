import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/checks.ts", () => ({ runChecks: vi.fn(), printChecks: vi.fn(), repoRoot: vi.fn(), withBedrockNote: (checks: unknown) => checks, ctoCheck: () => ({ name: "cto", ok: true, detail: "off" }) }));

import { printChecks, repoRoot, runChecks } from "../src/checks.ts";
import { Db } from "../src/core/db.ts";
import { loadHome } from "../src/home.ts";
import { main } from "../src/main.ts";
import { PROBE_SETTING } from "../src/probe.ts";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

describe("--version", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["--version", "-v"])("%s prints the package version and checks nothing", async (option) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await main([option]);
    expect(log.mock.calls).toEqual([[pkg.version]]);
    expect(runChecks).not.toHaveBeenCalled();
    expect(repoRoot).not.toHaveBeenCalled();
  });

  it("is listed in the help", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await main(["--help"]);
    expect(String(log.mock.calls[0]?.[0])).toContain("-v, --version");
  });
});

describe("doctor", () => {
  const before = process.env.SHOGUN_HOME;
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
    if (before === undefined) delete process.env.SHOGUN_HOME;
    else process.env.SHOGUN_HOME = before;
  });

  it("shows a config that does not parse as a failed check, and prints the rest", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-doctor-home-"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const repo = mkdtempSync(join(tmpdir(), "shogun-doctor-"));
    writeFileSync(join(repo, "shogun.config.json"), "{ not json");
    vi.mocked(runChecks).mockResolvedValue([{ name: "node", ok: true, detail: "v22.13.0" }]);
    vi.mocked(repoRoot).mockResolvedValue(repo);
    await main(["doctor"]);
    const printed = vi.mocked(printChecks).mock.calls.at(-1)![0];
    expect(printed.map((c) => [c.name, c.ok])).toEqual([
      ["node", true],
      ["cto", true],
      ["daemon log", true],
      ["config", false],
    ]);
    expect(printed[3]!.detail).toContain("shogun.config.json is not valid JSON");
    expect(process.exitCode).toBe(1);
  });

  it("says what the last sandbox probe found, a warning naming what leaked", async () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-doctor-home-"));
    process.env.SHOGUN_HOME = home;
    const db = new Db(join(home, "shogun.db"));
    const at = Date.now() - 2 * 3_600_000;
    db.setSetting(PROBE_SETTING, JSON.stringify({ at, version: null, project: "acme/widgets", run: "aaaa0001", unsandboxed: false, checks: [{ key: "keychain", what: "gh's token in the keychain", open: true }, { key: "write", what: "writing in the home folder", open: false }] }));
    db.close();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(runChecks).mockResolvedValue([{ name: "node", ok: true, detail: "v22.13.0" }]);
    vi.mocked(repoRoot).mockResolvedValue(null);
    await main(["doctor"]);
    const probe = vi.mocked(printChecks).mock.calls.at(-1)![0].find((c) => c.name === "sandbox probe");
    expect(probe).toMatchObject({ ok: true, warn: true, detail: "2 h ago: open in the sandbox: gh's token in the keychain" });
  });
});

describe("add, remove and list", () => {
  const before = process.env.SHOGUN_HOME;
  afterEach(() => {
    vi.restoreAllMocks();
    if (before === undefined) delete process.env.SHOGUN_HOME;
    else process.env.SHOGUN_HOME = before;
  });

  function repo(setUp: boolean): string {
    const dir = mkdtempSync(join(tmpdir(), "shogun-repo-"));
    if (setUp) writeFileSync(join(dir, "shogun.config.json"), JSON.stringify({ agent: { permissions: "auto" } }));
    return dir;
  }

  it("keeps the list of repositories in the user's home", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-home-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const [widgets, gadgets] = [repo(true), repo(true)];
    vi.mocked(repoRoot).mockImplementation(async (path: string) => path);
    await main(["add", widgets]);
    await main(["add", gadgets]);
    await main(["add", widgets]);
    expect(loadHome().projects).toEqual([widgets, gadgets]);
    expect(log.mock.calls.map((c) => String(c[0]))).toContain(`${widgets} is on the list already`);
    await main(["remove", widgets]);
    expect(loadHome().projects).toEqual([gadgets]);
    log.mockClear();
    await main(["list"]);
    expect(log.mock.calls).toEqual([[gadgets]]);
    await expect(main(["remove", widgets])).rejects.toThrow("is not on the list");
  });

  it("refuses a repository that is not set up, or outside git", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-home-"));
    const bare = repo(false);
    vi.mocked(repoRoot).mockImplementation(async (path: string) => (path === bare ? bare : null));
    await expect(main(["add", bare])).rejects.toThrow("run shogun-flow init in it");
    await expect(main(["add", "/nowhere"])).rejects.toThrow("is not inside a git repository");
    await expect(main(["add"])).rejects.toThrow("usage: shogun-flow add <path>");
    expect(loadHome().projects).toEqual([]);
  });

  it("tells a repository still served by an older daemon how to move", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-home-"));
    const old = repo(true);
    mkdirSync(join(old, ".shogun"));
    writeFileSync(join(old, ".shogun", "daemon.json"), JSON.stringify({ port: 4701, pid: process.pid }));
    vi.mocked(repoRoot).mockImplementation(async (path: string) => path);
    await expect(main(["add", old])).rejects.toThrow(/an older shogun-flow still serves .* stop that one .* then run shogun-flow start/);
    expect(loadHome().projects).toEqual([]);
  });
});
