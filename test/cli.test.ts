import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/checks.ts", () => ({ runChecks: vi.fn(), printChecks: vi.fn(), repoRoot: vi.fn() }));

import { printChecks, repoRoot, runChecks } from "../src/checks.ts";
import { main } from "../src/main.ts";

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
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  it("shows a config that does not parse as a failed check, and prints the rest", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const repo = mkdtempSync(join(tmpdir(), "shogun-doctor-"));
    writeFileSync(join(repo, "shogun.config.json"), "{ not json");
    vi.mocked(runChecks).mockResolvedValue([{ name: "node", ok: true, detail: "v22.13.0" }]);
    vi.mocked(repoRoot).mockResolvedValue(repo);
    await main(["doctor"]);
    const printed = vi.mocked(printChecks).mock.calls.at(-1)![0];
    expect(printed.map((c) => [c.name, c.ok])).toEqual([
      ["node", true],
      ["config", false],
    ]);
    expect(printed[1]!.detail).toContain("shogun.config.json is not valid JSON");
    expect(process.exitCode).toBe(1);
  });
});
