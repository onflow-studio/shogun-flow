import type { AgentLimit } from "./limit.ts";

/** Claude Code's own Bedrock error at the end of a turn or screen, never arbitrary command output. */
export function readBedrockThrottle(text: string, now: number): AgentLimit | null {
  const tail = text.split("\n").map((line) => line.trim()).filter(Boolean).slice(-12);
  return tail.some((line) => /^API Error:.*(?:ThrottlingException|TooManyRequestsException|too many requests|rate exceeded)/i.test(line))
    ? { what: "Bedrock throttled requests", resetsAt: now + 5 * 60_000 }
    : null;
}

/** Estimated USD for Bedrock's standard global Claude inference profiles, per million tokens. */
const RATES = {
  haiku: { input: 1, output: 5 },
  sonnet: { input: 3, output: 15 },
  opus: { input: 5, output: 25 },
  /** Opus 4 and 4.1, and the rate a model not named here is charged at: the highest, so the credit left is never overstated. */
  top: { input: 15, output: 75 },
} as const;

/** The rate a model's tokens are charged at; `estimated` for a model this table does not know, or none recorded. */
export function bedrockRate(model: string | null): { input: number; output: number; estimated: boolean } {
  const m = model?.toLowerCase() ?? "";
  if (m.includes("haiku")) return { ...RATES.haiku, estimated: false };
  if (m.includes("sonnet")) return { ...RATES.sonnet, estimated: false };
  if (m === "opus" || /opus-4-[5-7]/.test(m)) return { ...RATES.opus, estimated: false };
  // Opus 5.x: Opus's rate until the table names it; flagged, so the board says the spend is estimated.
  if (/opus-5/.test(m)) return { ...RATES.opus, estimated: true };
  if (/opus-4-1|opus-4-2025|opus-4-v|opus-4@/.test(m)) return { ...RATES.top, estimated: false };
  return { ...RATES.top, estimated: true };
}

export interface BedrockTokens {
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  at: number;
}

/** Estimated USD for one usage row: nothing without tokens, whatever its model; a model the table does not know at the highest rate. */
export function bedrockCost(tokens: BedrockTokens): number {
  if (tokens.input === 0 && tokens.output === 0 && tokens.cacheRead === 0 && tokens.cacheWrite === 0) return 0;
  const rate = bedrockRate(tokens.model);
  return (tokens.input * rate.input + tokens.output * rate.output + tokens.cacheRead * rate.input * 0.1 + tokens.cacheWrite * rate.input * 1.25) / 1_000_000;
}

/** The account's spend and burn per day; `unknown` when some of it was charged at the highest rate for want of its model's own. */
export function bedrockSpend(rows: BedrockTokens[], now: number): { spent: number; burnPerDay: number; unknown: boolean } {
  let spent = 0;
  let recent = 0;
  let unknown = false;
  for (const row of rows) {
    const cost = bedrockCost(row);
    if (cost > 0 && bedrockRate(row.model).estimated) unknown = true;
    spent += cost;
    if (row.at >= now - 7 * 86_400_000) recent += cost;
  }
  const first = Math.min(now, ...rows.map((r) => r.at));
  const days = Math.max(1, Math.min(7, (now - first) / 86_400_000));
  return { spent, burnPerDay: recent / days, unknown };
}
