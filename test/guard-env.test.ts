import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");

/** Runs the guard as a session does: the command on stdin, the run's environment as the daemon sets it. */
function guard(command: string, env: Record<string, string>): number {
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_input: { command } }), env: { PATH: process.env.PATH ?? "", ...env } });
  return r.status ?? -1;
}

describe("the guard with a session's own environment", () => {
  it("reads the daemon's port from SHOGUN_PORT_FILE and refuses reaching it", () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-guard-"));
    const portFile = join(home, "port.json");
    writeFileSync(portFile, JSON.stringify({ port: 4711 }));
    const env = { SHOGUN_PORT_FILE: portFile, SHOGUN_BASE_BRANCH: "main", SHOGUN_BRANCH: "shogun/1-x" };
    expect(guard("curl -s http://127.0.0.1:4711/api/projects", env)).toBe(2);
    expect(guard("curl -s localhost:4711/", env)).toBe(2);
    expect(guard(`cat ${join(home, "token")}`, env)).toBe(2);
    expect(guard("pnpm test", env)).toBe(0);
  });
});

describe("the guard on a command that runs outside the sandbox", () => {
  it("lets git name only the repository's own remotes, read from where the session runs", () => {
    const repo = mkdtempSync(join(tmpdir(), "shogun-guard-repo-"));
    spawnSync("git", ["init", "-q"], { cwd: repo });
    spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/widgets.git"], { cwd: repo });
    spawnSync("git", ["init", "-q", "other"], { cwd: repo });
    const run = (command: string) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ cwd: repo, tool_input: { command } }), env: { PATH: process.env.PATH ?? "" } }).status;
    expect(run("git fetch origin")).toBe(0);
    expect(run("git fetch other")).toBe(2);
    expect(run("git pull other main")).toBe(2);
  });
});
