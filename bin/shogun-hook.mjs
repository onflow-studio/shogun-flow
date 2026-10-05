#!/usr/bin/env node
// shogun-hook <event>: forwards an agent's hook payload (stdin) to the daemon. It never blocks
// or fails the agent: 2 s timeout, always exit 0.
import { readFileSync } from "node:fs";

const run = process.env.SHOGUN_RUN_ID;
const event = process.argv[2];
if (run && event) {
  try {
    const { port } = JSON.parse(readFileSync(process.env.SHOGUN_DAEMON_FILE, "utf8"));
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    await fetch(`http://127.0.0.1:${port}/api/hooks/${run}/${event}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.concat(chunks).toString("utf8") || "{}",
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    /* the daemon is down: the session goes on, the monitor catches up */
  }
}
process.exit(0);
