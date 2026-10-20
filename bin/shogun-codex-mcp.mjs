#!/usr/bin/env node
// shogun-codex-mcp <servers.json> -- <codex flags…>: prints the `mcp_servers` value a Codex session
// starts with, for its launch script. Codex merges `-c mcp_servers={…}` into the lower layers' table,
// so the owner's servers (`~/.codex/config.toml`, the system's) would still start: every server
// `codex <flags> mcp list --json` names that the project does not allow goes in turned off
// (`{enabled=false}`), beside the project's own (`agent.mcpServers`, the JSON file). Run with the
// session's environment (its CODEX_HOME) in its worktree. Fails, with Codex's last line, when Codex
// cannot list them: the session would not start either.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** A string as TOML reads it: a basic string's escapes are JSON's. */
const toml = (s) => JSON.stringify(s);

/** The names `codex mcp list --json` printed. */
export function listedServers(out) {
  const list = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error("codex mcp list printed no list");
  return list.map((s) => s?.name).filter((n) => typeof n === "string");
}

/** The `mcp_servers` value: the project's servers, and every other listed one off. */
export function mcpValue(own = {}, listed = []) {
  const entry = (s) => ("url" in s ? `{url=${toml(s.url)}}` : `{command=${toml(s.command)},args=[${(s.args ?? []).map(toml).join(",")}]}`);
  const off = [...new Set(listed)].filter((n) => !(n in own));
  return `mcp_servers={${[...Object.entries(own).map(([n, s]) => `${toml(n)}=${entry(s)}`), ...off.map((n) => `${toml(n)}={enabled=false}`)].join(",")}}`;
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const [file, sep, ...flags] = process.argv.slice(2);
  try {
    if (sep !== "--") throw new Error("usage: shogun-codex-mcp <servers.json> -- <codex flags…>");
    const own = JSON.parse(readFileSync(file, "utf8"));
    const out = execFileSync("codex", [...flags, "mcp", "list", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
    process.stdout.write(`${mcpValue(own, listedServers(out))}\n`);
  } catch (e) {
    const why = String(e?.stderr ?? e?.message ?? e)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !/^WARNING:/i.test(l))
      .at(-1);
    console.error(`shogun-flow could not list codex's MCP servers to turn them off: ${why ?? "codex failed"}`);
    process.exit(1);
  }
}
