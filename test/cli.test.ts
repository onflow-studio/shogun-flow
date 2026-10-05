import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/checks.ts", () => ({ runChecks: vi.fn(), printChecks: vi.fn(), repoRoot: vi.fn() }));

import { repoRoot, runChecks } from "../src/checks.ts";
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
