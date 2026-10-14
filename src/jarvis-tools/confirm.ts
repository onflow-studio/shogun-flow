// The spoken yes: an acting tool's first call reads the action back and gives the agent a token; the
// action runs only when the same tool is called again with that token and the same arguments,
// within `CONFIRM_MS`. The prompt tells the agent to pass the token only after the owner said yes.
import { randomBytes } from "node:crypto";
import type { ToolArgs } from "./types.ts";

/** How long a readback waits for the owner's yes. */
export const CONFIRM_MS = 3 * 60_000;

interface Pending {
  tool: string;
  args: string;
  at: number;
}

const same = (args: ToolArgs) =>
  JSON.stringify(
    Object.keys(args)
      .filter((k) => k !== "confirm")
      .sort()
      .map((k) => [k, args[k]]),
  );

export class Confirmations {
  private pending = new Map<string, Pending>();

  /** A token for this action, to be given back with the owner's yes. */
  ask(tool: string, args: ToolArgs, now: number): string {
    for (const [k, p] of this.pending) if (now - p.at > CONFIRM_MS) this.pending.delete(k);
    const token = randomBytes(3).toString("hex");
    this.pending.set(token, { tool, args: same(args), at: now });
    return token;
  }

  /** Whether the token stands for this very action and is fresh; it is used up either way. */
  take(token: string, tool: string, args: ToolArgs, now: number): boolean {
    const p = this.pending.get(token);
    this.pending.delete(token);
    return !!p && p.tool === tool && p.args === same(args) && now - p.at <= CONFIRM_MS;
  }
}
