#!/usr/bin/env node
// shogun-grant <store> <project> <name>…: prints the secrets the owner granted a run as `export`
// lines a launch script evals, so the session starts with them without a value being written to
// disk. Only the project's own entries in the store the board writes (`<project>:<NAME>`): never
// another project's, never one of shogun-flow's machine-wide secrets, never a GitHub login
// (`LOGINS`) nor `SHOGUN_*`. A store others can read is refused, as the daemon refuses it; a name
// the store does not keep is said on stderr, and the session starts without it. Errors name the
// store and the names, never a value.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LOGINS } from "./shogun-env.mjs";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The `export` lines for the names the store keeps for the project, and the names it could not give.
 * Throws, with what to do, when the store is readable by others or does not parse. No store keeps nothing.
 */
export function grantLines(file, project, names) {
  let mode;
  try {
    mode = statSync(file).mode & 0o777;
  } catch (e) {
    if (e?.code === "ENOENT") return { lines: "", missing: [...names] };
    throw new Error(`${file} cannot be read: ${e?.code ?? "unknown error"}`);
  }
  if (mode & 0o077) throw new Error(`${file} can be read by others (mode ${mode.toString(8)}): run chmod 600 ${file}, then retry`);
  let store;
  try {
    store = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file} is not valid JSON: fix it or remove it, then set the secrets again`);
  }
  let lines = "";
  const missing = [];
  for (const name of new Set(names)) {
    const value = NAME.test(name) && !name.startsWith("SHOGUN_") && !LOGINS.includes(name) && store && typeof store === "object" ? store[`${project}:${name}`] : undefined;
    if (typeof value === "string" && value) lines += `export ${name}=${shq(value)}\n`;
    else missing.push(name);
  }
  return { lines, missing };
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const [file, project, ...names] = process.argv.slice(2);
  try {
    if (!file || !project) throw new Error("usage: shogun-grant <store> <project> <name>…");
    const { lines, missing } = grantLines(file, project, names);
    if (missing.length) console.error(`shogun-flow: not kept for ${project}, the session starts without ${missing.length === 1 ? "it" : "them"}: ${missing.join(", ")}`);
    process.stdout.write(lines);
  } catch (e) {
    console.error(`shogun-flow: ${e.message}`);
    process.exit(1);
  }
}
