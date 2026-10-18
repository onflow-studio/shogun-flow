#!/usr/bin/env node
// shogun-status: Claude Code's status line in a shogun-flow session. Claude Code pipes its status
// JSON to it after each turn; the script prints one line for the screen (`5h 42% · 7d 18% · Opus`)
// and forwards the account's windows (`rate_limits.five_hour`, `rate_limits.seven_day`) and the
// model to the daemon through the run's own hook endpoint (`/api/hooks/<run>/Status`), tagged with
// the account the session was launched on. Like the hook forwarder, it never blocks or fails the
// session: a short timeout, always exit 0, and what the daemon did not take waits in the run's
// spool (`$SHOGUN_RUN_DIR/spool.jsonl`). It reads two files and nothing else: the port file and the
// run's secret. Never the account's folder, a credential or a token: the numbers come from Claude
// Code's own words on stdin.
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** One window as the line says it: `5h 42%`, or nothing when the status has none. */
const share = (label, w) => (w && typeof w === "object" && typeof w.used_percentage === "number" ? `${label} ${Math.round(w.used_percentage)}%` : null);

let body = "";
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  body = Buffer.concat(chunks).toString("utf8");
} catch {
  /* nothing on stdin: nothing to say */
}
let status = null;
try {
  status = JSON.parse(body);
} catch {
  /* not JSON */
}
if (status && typeof status === "object") {
  const limits = status.rate_limits && typeof status.rate_limits === "object" ? status.rate_limits : null;
  const model = status.model && typeof status.model === "object" ? status.model.display_name || status.model.id || null : null;
  const parts = [share("5h", limits?.five_hour), share("7d", limits?.seven_day), model].filter(Boolean);
  // The line first: the screen never waits on the daemon.
  process.stdout.write(`${parts.length ? parts.join(" · ") : "shogun-flow"}\n`);

  const run = process.env.SHOGUN_RUN_ID;
  if (run && limits) {
    const id = randomBytes(8).toString("hex");
    // Only what the daemon reads: the windows, the model, the account. Never the rest of the status (paths, cost, context).
    const payload = { hook_event_name: "Status", rate_limits: limits, model: status.model ?? null, account: process.env.SHOGUN_ACCOUNT || null };
    const text = JSON.stringify(payload);
    try {
      const { port } = JSON.parse(readFileSync(process.env.SHOGUN_PORT_FILE, "utf8"));
      // The run's secret, from its folder alone (never the environment, never another file).
      const secret = readFileSync(join(process.env.SHOGUN_RUN_DIR ?? "", "secret"), "utf8").trim();
      const res = await fetch(`http://127.0.0.1:${port}/api/hooks/${run}/Status`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-shogun-signal": id, "x-shogun-token": secret },
        body: text,
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) throw new Error(`the daemon answered ${res.status}`);
    } catch {
      // The daemon is down or restarting: the daemon reads the spool when it is back.
      try {
        if (process.env.SHOGUN_RUN_DIR) appendFileSync(join(process.env.SHOGUN_RUN_DIR, "spool.jsonl"), `${JSON.stringify({ id, event: "Status", payload, at: Date.now() })}\n`, { mode: 0o600 });
      } catch {
        /* nowhere to keep it: the next turn reports again */
      }
    }
  }
}
process.exit(0);
