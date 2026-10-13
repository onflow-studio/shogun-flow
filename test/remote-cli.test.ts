import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadHome } from "../src/home.ts";
import { main } from "../src/main.ts";

describe("shogun-flow remote", () => {
  const before = process.env.SHOGUN_HOME;
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
    if (before === undefined) delete process.env.SHOGUN_HOME;
    else process.env.SHOGUN_HOME = before;
  });

  it("turns remote access on and off in the home config and prints what to run, naming no host", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-remote-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await main(["remote", "on"]);
    expect(loadHome().remote.on).toBe(true);
    const said = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(said).toContain("the daemon still listens on 127.0.0.1:4700 only");
    expect(said).toContain("ssh -N -L 4700:127.0.0.1:4700 <machine>");
    expect(said).toContain("set them on the board's Machine page");
    expect(said).not.toMatch(/tailscale|\.ts\.net|example\.com/);
    log.mockClear();
    await main(["remote", "status"]);
    expect(String(log.mock.calls[0]?.[0])).toBe("remote access is on: no host on the list yet, nobody allowed yet, not used yet");
    log.mockClear();
    await main(["remote", "off"]);
    expect(loadHome().remote.on).toBe(false);
    expect(String(log.mock.calls[0]?.[0])).toContain("remote access is off");
    await expect(main(["remote", "sideways"])).rejects.toThrow("usage: shogun-flow remote on | off | status");
  });

  it("checks whether the proxy answers at an address, and says so when it does not", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-remote-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED"));
    await main(["remote", "status", "--check", "https://board.example-net.invalid"]);
    expect(String(log.mock.calls[1]?.[0])).toContain("does not answer: connect ECONNREFUSED");
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 403 }));
    log.mockClear();
    await main(["remote", "status", "--check", "https://board.example-net.invalid"]);
    expect(String(log.mock.calls[1]?.[0])).toContain("answers (403): the proxy is up; the guard refused it");
  });
});
