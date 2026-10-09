import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { platformCheck, runChecks } from "../src/checks.ts";

describe("platform", () => {
  it("passes on macOS and Linux", () => {
    expect(platformCheck("darwin")).toBeNull();
    expect(platformCheck("linux")).toBeNull();
  });

  it("checks what Claude Code's sandbox needs on Linux, and says how to install it", async () => {
    const run = async (cmd: string, args: string[]) => ({ code: cmd === "sh" && args[1] === "command -v socat" ? 1 : 0, stdout: "1.0\n", stderr: "" });
    const checks = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "linux", run);
    expect(checks.find((c) => c.name === "claude sandbox")).toMatchObject({ ok: false, detail: "socat not installed: claude's sandbox cannot run", fix: expect.stringContaining("apt install bubblewrap socat") });
    const mac = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "darwin", run);
    expect(mac.find((c) => c.name === "claude sandbox")).toBeUndefined();
  });

  it("says Windows is not supported and to use WSL, instead of failing on tmux", async () => {
    const checks = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "win32");
    expect(checks.map((c) => c.name)).toEqual(["node", "platform"]);
    expect(checks[1]).toMatchObject({ ok: false, detail: "Windows is not supported, use WSL" });
  });
});
