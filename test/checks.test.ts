import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { platformCheck, runChecks } from "../src/checks.ts";

describe("platform", () => {
  it("passes on macOS and Linux", () => {
    expect(platformCheck("darwin")).toBeNull();
    expect(platformCheck("linux")).toBeNull();
  });

  it("says Windows is not supported and to use WSL, instead of failing on tmux", async () => {
    const checks = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "win32");
    expect(checks.map((c) => c.name)).toEqual(["node", "platform"]);
    expect(checks[1]).toMatchObject({ ok: false, detail: "Windows is not supported, use WSL" });
  });
});
