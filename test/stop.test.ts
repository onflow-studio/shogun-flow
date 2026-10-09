import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { canListen } from "./listen.ts";

const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return ok();
};

// Run from a folder outside the repository, so tsx is named by its full path.
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

describe.skipIf(!canListen)("shogun-flow start", () => {
  it.each(["SIGTERM", "SIGINT"] as const)("exits on %s while the board is open", async (signal) => {
    const home = mkdtempSync(join(tmpdir(), "shogun-stop-"));
    const cwd = mkdtempSync(join(tmpdir(), "shogun-stop-cwd-"));
    const cli = new URL("../src/cli.ts", import.meta.url).pathname;
    const child = spawn(process.execPath, ["--import", tsx, cli, "start", "--no-open", "--port", "47911"], {
      cwd,
      env: { ...process.env, SHOGUN_HOME: home },
      stdio: "ignore",
    });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    const daemonFile = join(home, "daemon.json");
    expect(await until(() => existsSync(daemonFile), 20_000)).toBe(true);
    const { port, token } = JSON.parse(readFileSync(daemonFile, "utf8")) as { port: number; token: string };

    // The board's live updates hold a connection open, as an open tab does.
    const events = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { origin: `http://127.0.0.1:${port}`, "x-shogun-token": token } });
    expect(events.status).toBe(200);
    const reader = events.body!.getReader();
    await reader.read();

    const sent = Date.now();
    child.kill(signal);
    const code = await Promise.race([exited, new Promise<"alive">((r) => setTimeout(() => r("alive"), 5_000))]);
    if (code === "alive") child.kill("SIGKILL");
    expect(code).toBe(0);
    // Well before the 3 s fallback: the stop itself finishes.
    expect(Date.now() - sent).toBeLessThan(2_000);
    expect(existsSync(daemonFile)).toBe(false);
    await reader.cancel().catch(() => {});
  }, 40_000);
});

describe.skipIf(!canListen)("shogun-flow stop and status", () => {
  it("stops a running daemon through its file and says so; status says whether it runs", async () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-stop-cmd-"));
    const cwd = mkdtempSync(join(tmpdir(), "shogun-stop-cmd-cwd-"));
    const cli = new URL("../src/cli.ts", import.meta.url).pathname;
    const env = { ...process.env, SHOGUN_HOME: home };
    const run = (cmd: string) => spawnSync(process.execPath, ["--import", tsx, cli, cmd], { cwd, env, encoding: "utf8" });
    const child = spawn(process.execPath, ["--import", tsx, cli, "start", "--no-open", "--port", "47931"], { cwd, env, stdio: "ignore" });
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    const daemonFile = join(home, "daemon.json");
    expect(await until(() => existsSync(daemonFile), 20_000)).toBe(true);
    const { port } = JSON.parse(readFileSync(daemonFile, "utf8")) as { port: number };

    const status = run("status");
    expect(status.status).toBe(0);
    expect(status.stdout).toContain(`shogun-flow is running: http://127.0.0.1:${port} (pid ${child.pid})`);

    const stop = run("stop");
    expect(stop.status).toBe(0);
    expect(stop.stdout).toContain(`stopped shogun-flow (pid ${child.pid}`);
    expect(stop.stdout).toContain("go on in tmux");
    const code = await Promise.race([exited, new Promise<"alive">((r) => setTimeout(() => r("alive"), 5_000))]);
    if (code === "alive") child.kill("SIGKILL");
    expect(code).toBe(0);
    expect(existsSync(daemonFile)).toBe(false);

    expect(run("stop").stdout).toContain("shogun-flow is not running");
    const after = run("status");
    expect(after.status).toBe(1);
    expect(after.stdout).toContain("shogun-flow is not running");
  }, 60_000);
});
