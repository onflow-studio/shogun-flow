// Who may call the daemon's API: the board, with the daemon's token (in a cookie its page sets), the CLI,
// which reads it from the daemon file, and a session's hook forwarder, with its run's own secret,
// good for that run's hooks only. The token never reaches a session's environment.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The header every caller of the API sends its token or its run's secret in. */
export const TOKEN_HEADER = "x-shogun-token";

/**
 * The cookie the board's page sets (HttpOnly, SameSite=Strict, Path=/api), which the board's requests
 * carry the token in. A cookie is the host's whatever the port, so its name holds the port: two daemons
 * on one machine keep their own.
 */
export function tokenCookie(host: string): string {
  return `shogun_token_${host.match(/:(\d+)$/)?.[1] ?? "80"}`;
}

/** The daemon's token, made once and kept (mode 600), so a board left open and every session's secret outlive a restart. */
export function daemonToken(file: string): string {
  if (existsSync(file)) {
    const kept = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(kept)) {
      chmodSync(file, 0o600);
      return kept;
    }
  }
  mkdirSync(dirname(file), { recursive: true });
  const token = randomBytes(32).toString("hex");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

/** A run's (or an HR session's) own secret: what its hook forwarder sends, good for its own hooks only. */
export function runSecret(token: string, runId: string): string {
  return createHmac("sha256", token).update(`run:${runId}`).digest("hex");
}

/** How long a run's (or an HR session's) secret is still taken once it ended: a last hook may come in just after. */
export const ENDED_GRACE_MS = 30_000;

/** Whether two secrets are the same, in a time that does not say how much of them matched. */
export function same(given: string | undefined, secret: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
