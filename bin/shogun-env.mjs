#!/usr/bin/env node
// shogun-env <file> [name…]: prints a project's environment file as `export` lines a launch script
// evals, so a session starts with its variables without the values being written to disk. The file
// is dotenv: `KEY=value` lines, `#` comments, optional quotes. A file others can read is refused, as
// the secret store is. Shogun's own variables (`SHOGUN_*`), the names given after the file and a
// GitHub login (`LOGINS`) are never taken from it. Errors name lines and variables, never values.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * What would give gh or git a login inside the sandbox, which has none on purpose: a token, another
 * gh config, an ssh agent, key or command, an askpass helper. Never passed to a session.
 */
export const LOGINS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_CONFIG_DIR", "GIT_SSH", "GIT_SSH_COMMAND", "SSH_AUTH_SOCK", "GIT_ASKPASS", "SSH_ASKPASS"];
const ESCAPES = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\", $: "$" };

/** The variables in a dotenv text, in order, and what could not be read, by line. */
export function parseEnv(text) {
  const vars = [];
  const errors = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const m = /^(?:export\s+)?([^=\s]+)\s*=\s*(.*)$/.exec(line);
    if (!m) return errors.push(`line ${i + 1}: not a KEY=value line`);
    const [, key, rest] = m;
    if (!NAME.test(key)) return errors.push(`line ${i + 1}: ${JSON.stringify(key.slice(0, 40))} is not a variable name`);
    let value;
    const q = rest[0];
    if (q === '"' || q === "'") {
      let end = 1;
      let out = "";
      for (; end < rest.length && rest[end] !== q; end++) {
        if (q === '"' && rest[end] === "\\" && end + 1 < rest.length) out += ESCAPES[rest[++end]] ?? `\\${rest[end]}`;
        else out += rest[end];
      }
      if (end >= rest.length) return errors.push(`line ${i + 1}: the quote around ${key}'s value is not closed`);
      const after = rest.slice(end + 1).trim();
      if (after && !after.startsWith("#")) return errors.push(`line ${i + 1}: text after ${key}'s closing quote`);
      value = out;
    } else value = rest.replace(/\s+#.*$/, "").trim();
    vars.push([key, value]);
  });
  return { vars, errors };
}

/** Why a file others can read is refused, with what to do, or null when it is private. Throws when it is missing. */
export function modeRefusal(file) {
  const mode = statSync(file).mode & 0o777;
  return mode & 0o077 ? `${file} can be read by others (mode ${mode.toString(8)}): run chmod 600 ${file}, then retry` : null;
}

/**
 * Reads an environment file for sessions. Throws, with what to do, when it is missing, readable by
 * others or does not parse. `reserved`: names besides `SHOGUN_*` it may not set; they are ignored.
 * `logins`: the names in `LOGINS` it sets, dropped too.
 */
export function readEnvFile(file, reserved = []) {
  let refusal;
  try {
    refusal = modeRefusal(file);
  } catch {
    throw new Error(`${file} does not exist: create it, or clear agent.envFile`);
  }
  if (refusal) throw new Error(refusal);
  const { vars, errors } = parseEnv(readFileSync(file, "utf8"));
  if (errors.length) throw new Error(`${file}: ${errors.join("; ")}`);
  const out = {};
  const ignored = [];
  const logins = [];
  for (const [k, v] of vars) {
    if (k.startsWith("SHOGUN_") || reserved.includes(k)) ignored.push(k);
    else if (LOGINS.includes(k)) logins.push(k);
    else out[k] = v;
  }
  return { vars: out, ignored: [...new Set(ignored)], logins: [...new Set(logins)] };
}

const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const [file, ...reserved] = process.argv.slice(2);
  try {
    const { vars } = readEnvFile(file ?? "", reserved);
    process.stdout.write(Object.entries(vars).map(([k, v]) => `export ${k}=${shq(v)}\n`).join(""));
  } catch (e) {
    console.error(`shogun-flow: ${e.message}`);
    process.exit(1);
  }
}
