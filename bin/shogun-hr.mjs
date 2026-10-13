#!/usr/bin/env node
// shogun-hr: the one command HR's session runs. It asks the daemon, which checks and makes every
// change: the settings through the same checks as the board's, the role files in `.shogun/roles/`.
// It never prints a secret's value or the environment file's: the daemon never answers with one.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const USAGE = `usage:
  shogun-hr settings                the settings, the roles, the secrets and the environment file's variables by name
  shogun-hr role-show <name>        a role's file as it is now
  shogun-hr set <key> <value>       changes one setting: JSON, or plain text for a string; null for the default
  shogun-hr role <name> <<'EOF'     writes .shogun/roles/<name>.md from standard input
  shogun-hr role-remove <name>      removes .shogun/roles/<name>.md
  shogun-hr note "<text>"           sets the owner's note to every agent: typed into every live session, told to every new one
  shogun-hr note --clear            clears it`;

const fail = (message) => {
  console.error(`shogun-hr: ${message}`);
  process.exit(1);
};

/** A value as given: JSON when it reads as JSON, else the text itself. */
function parseValue(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function call(method, path, body) {
  const id = process.env.SHOGUN_RUN_ID;
  if (!id || !process.env.SHOGUN_PORT_FILE || !process.env.SHOGUN_RUN_DIR) fail("this runs inside HR's session only");
  const { port } = JSON.parse(readFileSync(process.env.SHOGUN_PORT_FILE, "utf8"));
  // The session's secret is a file in its folder, never in its environment.
  const secret = readFileSync(join(process.env.SHOGUN_RUN_DIR, "secret"), "utf8").trim();
  const res = await fetch(`http://127.0.0.1:${port}/api/hr/${encodeURIComponent(id)}${path}`, {
    method,
    // The session's own secret: the daemon takes it on this session's calls only.
    headers: { "content-type": "application/json", "x-shogun-token": secret },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  const answer = await res.json().catch(() => ({ error: `the daemon answered ${res.status}` }));
  if (!res.ok) fail(answer.error ?? `the daemon answered ${res.status}`);
  return answer;
}

async function main(args) {
  const [command, ...rest] = args;
  const name = rest[0];
  switch (command) {
    case "settings":
      return console.log(JSON.stringify(await call("GET", "/settings"), null, 2));
    case "role-show":
      if (!name) fail("which role?");
      return console.log((await call("GET", `/roles/${encodeURIComponent(name)}`)).content);
    case "set": {
      if (rest.length !== 2) fail("set takes a key and a value: shogun-hr set agent.model opus");
      const answer = await call("POST", "/settings", { key: rest[0], value: parseValue(rest[1]) });
      return console.log(answer.message);
    }
    case "role": {
      if (!name || rest.length !== 1) fail("role takes a name, and the file on standard input");
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      const content = Buffer.concat(chunks).toString("utf8");
      if (!content.trim()) fail("the role's file comes on standard input, as a quoted heredoc");
      return console.log((await call("POST", `/roles/${encodeURIComponent(name)}`, { content })).message);
    }
    case "role-remove":
      if (!name) fail("which role?");
      return console.log((await call("POST", `/roles/${encodeURIComponent(name)}/remove`, {})).message);
    case "note": {
      if (name === "--clear") return console.log((await call("POST", "/note", { clear: true })).message);
      const text = rest.join(" ").trim();
      if (!text) fail('note takes the text, quoted: shogun-hr note "the staging database is down until noon"');
      return console.log((await call("POST", "/note", { text })).message);
    }
    default:
      console.error(USAGE);
      process.exit(command ? 1 : 0);
  }
}

await main(process.argv.slice(2));
