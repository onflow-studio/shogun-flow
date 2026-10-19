// The status line of a Claude Code session (`bin/shogun-status.mjs`): what it prints, what it sends
// the daemon, where it keeps a report the daemon did not take, and which files it opens: the port
// file and the run's secret, never anything under the account's folder.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codexRateLimits, codexReady } from "../src/adapters/codex.ts";

const STATUS = join(import.meta.dirname, "..", "bin", "shogun-status.mjs");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "shogun-status-")));

/** A status as Claude Code pipes it, with the account's windows and more the script must not pass on. */
const status = (over: Record<string, unknown> = {}) => ({
  hook_event_name: "Status",
  session_id: "abc",
  transcript_path: "/home/sample/.claude/projects/x/abc.jsonl",
  cwd: "/home/sample/work",
  model: { id: "claude-opus-5-5", display_name: "Opus" },
  cost: { total_cost_usd: 1.25 },
  rate_limits: { five_hour: { used_percentage: 42, resets_at: 1_760_000_000 }, seven_day: { used_percentage: 18, resets_at: 1_760_400_000 } },
  ...over,
});

/**
 * A preload that notes every path the script opens, through `node:fs` (the named imports read the
 * patched functions once `syncBuiltinESMExports` ran). The list lands in `TRACE_FILE`.
 */
const tracer = (dir: string): string => {
  const file = join(dir, "trace.mjs");
  writeFileSync(
    file,
    `import fs from "node:fs";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const out = process.env.TRACE_FILE;
for (const name of ["readFileSync", "openSync", "statSync", "existsSync", "readdirSync", "accessSync", "createReadStream", "readFile", "open", "stat", "access"]) {
  const orig = fs[name];
  if (typeof orig !== "function") continue;
  fs[name] = function (...args) {
    const path = args[0];
    if (typeof path === "string" && path !== out) fs.appendFileSync(out, path + "\\n");
    return orig.apply(this, args);
  };
}
syncBuiltinESMExports();
`,
  );
  return file;
};

/** Runs the script as Claude Code would, with a run's environment, and answers what it printed. */
const run = (input: string, env: Record<string, string>, nodeArgs: string[] = []) => execFileSync(process.execPath, [...nodeArgs, STATUS], { input, env: { ...process.env, ...env }, encoding: "utf8" });

describe("the status line", () => {
  it("prints the windows and the model in one line, and says shogun-flow when the status has none", () => {
    const dir = tmp();
    expect(run(JSON.stringify(status()), { SHOGUN_RUN_DIR: dir })).toBe("5h 42% · 7d 18% · Opus\n");
    expect(run(JSON.stringify(status({ rate_limits: { seven_day: { used_percentage: 7.6 } } })), { SHOGUN_RUN_DIR: dir })).toBe("7d 8% · Opus\n");
    expect(run(JSON.stringify(status({ rate_limits: undefined, model: undefined })), { SHOGUN_RUN_DIR: dir })).toBe("shogun-flow\n");
    // Not JSON, or nothing: nothing printed, exit 0.
    expect(run("not json", { SHOGUN_RUN_DIR: dir })).toBe("");
    expect(run("", { SHOGUN_RUN_DIR: dir })).toBe("");
  });

  it("sends the daemon the windows, the model and the account under the run's secret, nothing else of the status", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "secret"), "secret-of-r1\n", { mode: 0o600 });
    const got = new Promise<{ body: Record<string, unknown>; token: string | undefined; url: string | undefined }>((resolve) => {
      const server = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          res.end("{}");
          server.close();
          resolve({ body: JSON.parse(body), token: req.headers["x-shogun-token"] as string | undefined, url: req.url });
        });
      }).listen(0, "127.0.0.1", () => {
        const portFile = join(dir, "port.json");
        writeFileSync(portFile, JSON.stringify({ port: (server.address() as AddressInfo).port }));
        execFile(process.execPath, [STATUS], { env: { ...process.env, SHOGUN_RUN_ID: "r1", SHOGUN_PORT_FILE: portFile, SHOGUN_RUN_DIR: dir, SHOGUN_ACCOUNT: "main" } }).stdin?.end(JSON.stringify(status()));
      });
    });
    const { body, token, url } = await got;
    expect(url).toBe("/api/hooks/r1/Status");
    expect(token).toBe("secret-of-r1");
    expect(body).toEqual({ hook_event_name: "Status", rate_limits: status().rate_limits, model: { id: "claude-opus-5-5", display_name: "Opus" }, account: "main" });
    expect(JSON.stringify(body)).not.toMatch(/cost|cwd|transcript|session_id/);
    expect(existsSync(join(dir, "spool.jsonl"))).toBe(false);
  });

  it("keeps the report in the run's spool when the daemon is away, and sends nothing without rate limits or a run", () => {
    const dir = tmp();
    writeFileSync(join(dir, "secret"), "secret-of-r1\n", { mode: 0o600 });
    const portFile = join(dir, "port.json");
    writeFileSync(portFile, JSON.stringify({ port: 9 }));
    const env = { SHOGUN_RUN_ID: "r1", SHOGUN_PORT_FILE: portFile, SHOGUN_RUN_DIR: dir, SHOGUN_ACCOUNT: "main" };
    expect(run(JSON.stringify(status()), env)).toBe("5h 42% · 7d 18% · Opus\n");
    const spooled = readFileSync(join(dir, "spool.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(spooled).toHaveLength(1);
    expect(spooled[0]).toMatchObject({ event: "Status", payload: { rate_limits: status().rate_limits, account: "main" } });
    expect(spooled[0].id).toMatch(/^[0-9a-f]{16}$/);
    // Without rate limits there is nothing to report; without a run id there is nobody to report to.
    run(JSON.stringify(status({ rate_limits: undefined })), env);
    run(JSON.stringify(status()), { ...env, SHOGUN_RUN_ID: "" });
    expect(readFileSync(join(dir, "spool.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("opens the port file and the run's secret and nothing else: never a file under the account's folder", () => {
    const dir = tmp();
    const account = join(dir, "account");
    mkdirSync(account);
    writeFileSync(join(account, ".credentials.json"), JSON.stringify({ token: "not-for-anyone" }));
    writeFileSync(join(account, "settings.json"), "{}");
    const runDir = join(dir, "run");
    mkdirSync(runDir);
    writeFileSync(join(runDir, "secret"), "secret-of-r1\n", { mode: 0o600 });
    const portFile = join(dir, "port.json");
    writeFileSync(portFile, JSON.stringify({ port: 9 }));
    const trace = join(dir, "opened.txt");
    writeFileSync(trace, "");
    run(JSON.stringify(status()), { SHOGUN_RUN_ID: "r1", SHOGUN_PORT_FILE: portFile, SHOGUN_RUN_DIR: runDir, SHOGUN_ACCOUNT: "main", CLAUDE_CONFIG_DIR: account, HOME: dir, TRACE_FILE: trace }, ["--import", tracer(dir)]);
    const opened = readFileSync(trace, "utf8").trim().split("\n").filter(Boolean);
    expect(opened).toContain(portFile);
    expect(opened).toContain(join(runDir, "secret"));
    expect(opened.filter((p) => p.startsWith(account))).toEqual([]);
    // Only those two are read; the spool is appended to (the daemon was away).
    expect(new Set(opened)).toEqual(new Set([portFile, join(runDir, "secret"), join(runDir, "spool.jsonl")]));
    // The script's own text names no credential, token or account folder either.
    const source = readFileSync(STATUS, "utf8");
    expect(source).not.toMatch(/CLAUDE_CONFIG_DIR|CODEX_HOME|credentials|homedir|Authorization/);
  });
});

describe("Codex's rate limits through its app-server", () => {
  /** A stand-in for `codex app-server`: the handshake, then the rate limits it is given, over stdio as the real one. */
  const fakeCodex = (dir: string, result: unknown, o: { slow?: boolean; error?: boolean } = {}): string => {
    const bin = join(dir, "codex");
    writeFileSync(
      bin,
      `#!/usr/bin/env node
if (process.argv[2] !== "app-server") process.exit(2);
const fs = require("node:fs");
fs.writeFileSync(process.env.SEEN_FILE, JSON.stringify({ home: process.env.CODEX_HOME ?? null }));
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  const lines = buf.split("\\n"); buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    fs.appendFileSync(process.env.SEEN_FILE + ".lines", line + "\\n");
    if (m.method === "initialize") process.stdout.write(JSON.stringify({ id: m.id, result: { userAgent: "codex", codexHome: process.env.CODEX_HOME ?? "" } }) + "\\n");
    if (m.method === "account/rateLimits/read") {
      ${o.slow ? "return;" : ""}
      process.stdout.write(JSON.stringify(${o.error ? `{ id: m.id, error: { code: -32000, message: "not logged in" } }` : `{ id: m.id, result: ${JSON.stringify(result)} }`}) + "\\n");
    }
  }
});
`,
      { mode: 0o755 },
    );
    return bin;
  };

  it("does the handshake, asks once with the account's home, reads the windows and ends the process", async () => {
    const dir = tmp();
    const seen = join(dir, "seen.json");
    const bin = fakeCodex(dir, { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: 1_760_000_000 }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1_760_400_000 }, planType: "plus" } });
    const report = await codexRateLimits("/home/sample/.shogun/accounts/c1", { bin, env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 5_000 });
    expect(report).toEqual({ fiveHour: { used: 0.35, resetsAt: 1_760_000_000_000 }, sevenDay: { used: 0.12, resetsAt: 1_760_400_000_000 }, has5h: true });
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual({ home: "/home/sample/.shogun/accounts/c1" });
    const lines = readFileSync(`${seen}.lines`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.method)).toEqual(["initialize", "initialized", "account/rateLimits/read"]);
    expect(lines[0]).toEqual({ id: 1, method: "initialize", params: { clientInfo: { name: "shogun-flow", title: "Shogun Flow", version: "0" }, capabilities: null } });
    expect(lines[0]).not.toHaveProperty("jsonrpc");
    // The owner's own login: no CODEX_HOME set, Codex reads its default.
    const own = await codexRateLimits(undefined, { bin, env: { ...process.env, SEEN_FILE: seen, CODEX_HOME: "" }, timeoutMs: 5_000 });
    expect(own).not.toBeNull();
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual({ home: "" });
  });

  it("answers null when Codex errs, does not answer in time, or is not there", async () => {
    const dir = tmp();
    const seen = join(dir, "seen.json");
    expect(await codexRateLimits("/x", { bin: fakeCodex(dir, null, { error: true }), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 5_000 })).toBeNull();
    expect(await codexRateLimits("/x", { bin: fakeCodex(dir, {}, { slow: true }), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 300 })).toBeNull();
    expect(await codexRateLimits("/x", { bin: join(dir, "no-such-codex"), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 2_000 })).toBeNull();
  });
});

describe("Codex's config check, before an auto builder lands on it", () => {
  /** A stand-in for `codex mcp list --json`: notes how it was called, warns on stderr as the real one does, then answers or fails. */
  const fakeMcp = (dir: string, o: { fail?: boolean; junk?: boolean } = {}): string => {
    const bin = join(dir, `codex-${o.fail ? "fail" : o.junk ? "junk" : "ok"}`);
    const answer = o.fail
      ? 'process.stderr.write("Error: failed to load bootstrap configuration\\n\\nCaused by:\\n    Failed to read config file /home/sample/.codex/config.toml: Operation not permitted\\n"); process.exit(1);'
      : o.junk
        ? 'process.stdout.write("not json\\n");'
        : 'process.stdout.write(JSON.stringify([{ name: "github" }]) + "\\n");';
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.SEEN_FILE, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), home: process.env.CODEX_HOME ?? null }));
process.stderr.write("WARNING: proceeding, even though we could not create PATH aliases\\n");
${answer}
`,
      { mode: 0o755 },
    );
    return bin;
  };

  it("runs codex mcp list --json in the checkout with the account's home; a failure is its last line, and no JSON or no codex is said so", async () => {
    const dir = tmp();
    const seen = join(dir, "seen.json");
    expect(await codexReady(dir, "/home/sample/.shogun/accounts/c1", { bin: fakeMcp(dir), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 5_000 })).toBeNull();
    expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual({ args: ["mcp", "list", "--json"], cwd: dir, home: "/home/sample/.shogun/accounts/c1" });
    expect(await codexReady(dir, undefined, { bin: fakeMcp(dir, { fail: true }), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 5_000 })).toBe("Failed to read config file /home/sample/.codex/config.toml: Operation not permitted");
    expect(await codexReady(dir, "/x", { bin: fakeMcp(dir, { junk: true }), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 5_000 })).toBe("codex printed no JSON");
    expect(await codexReady(dir, "/x", { bin: join(dir, "no-such-codex"), env: { ...process.env, SEEN_FILE: seen }, timeoutMs: 2_000 })).toMatch(/^codex did not start: /);
  });
});
