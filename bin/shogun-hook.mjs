#!/usr/bin/env node
// shogun-hook <event>: forwards an agent's hook payload (stdin) to the daemon. It never blocks
// or fails the agent: 2 s timeout, always exit 0. A payload the daemon did not take is kept in the
// run's spool (`$SHOGUN_RUN_DIR/spool.jsonl`), which the daemon reads, in order, when it is back.
// The run's secret is read from its folder (`$SHOGUN_RUN_DIR/secret`, 600), never from the environment.
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const run = process.env.SHOGUN_RUN_ID;
const event = process.argv[2];
const account = process.env.SHOGUN_ACCOUNT ?? "";
if (run && event) {
  // Sent with the payload and kept in the spool, so the daemon never applies one twice.
  const id = randomBytes(8).toString("hex");
  let body = "{}";
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    body = Buffer.concat(chunks).toString("utf8") || "{}";
    const { port } = JSON.parse(readFileSync(process.env.SHOGUN_PORT_FILE, "utf8"));
    // A session started before the secret had its file still carries it in its environment.
    let secret = process.env.SHOGUN_HOOK_SECRET ?? "";
    try {
      secret = readFileSync(join(process.env.SHOGUN_RUN_DIR ?? "", "secret"), "utf8").trim();
    } catch {
      /* no file: the environment's, if any */
    }
    const res = await fetch(`http://127.0.0.1:${port}/api/hooks/${run}/${event}`, {
      method: "POST",
      // The run's own secret: the daemon takes it on this run's hooks only.
      // The account the session runs on (empty: the owner's own login), so its tokens are charged to it after the run moved.
      headers: { "content-type": "application/json", "x-shogun-signal": id, "x-shogun-token": secret, "x-shogun-account": account },
      body,
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new Error(`the daemon answered ${res.status}`);
  } catch {
    // The daemon is down or restarting: the session goes on, the daemon reads the spool when it is back.
    try {
      let payload = {};
      try {
        payload = JSON.parse(body);
      } catch {
        /* not JSON: kept empty, as the daemon would read it */
      }
      if (process.env.SHOGUN_RUN_DIR) appendFileSync(join(process.env.SHOGUN_RUN_DIR, "spool.jsonl"), `${JSON.stringify({ id, event, payload, account, at: Date.now() })}\n`, { mode: 0o600 });
    } catch {
      /* nowhere to keep it: the monitor catches up from the transcript */
    }
  }
}
process.exit(0);
