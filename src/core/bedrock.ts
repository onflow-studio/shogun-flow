/** Estimated USD for Bedrock's standard global Claude inference profiles, per million tokens. */
const RATES = {
  sonnet: { input: 3, output: 15 },
  opus: { input: 5, output: 25 },
} as const;

export interface BedrockTokens {
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  at: number;
}

/** Unknown model identifiers return null so credit cannot silently be understated. */
export function bedrockCost(tokens: BedrockTokens): number | null {
  const model = tokens.model?.toLowerCase() ?? "";
  const rate = model.includes("sonnet-4-5") ? RATES.sonnet : model.includes("opus-4-5") ? RATES.opus : null;
  if (!rate) return null;
  return (tokens.input * rate.input + tokens.output * rate.output + tokens.cacheRead * rate.input * 0.1 + tokens.cacheWrite * rate.input * 1.25) / 1_000_000;
}

export function bedrockSpend(rows: BedrockTokens[], now: number): { spent: number; burnPerDay: number; unknown: boolean } {
  let spent = 0;
  let recent = 0;
  let unknown = false;
  for (const row of rows) {
    const cost = bedrockCost(row);
    if (cost == null) { unknown = true; continue; }
    spent += cost;
    if (row.at >= now - 7 * 86_400_000) recent += cost;
  }
  const first = Math.min(now, ...rows.map((r) => r.at));
  const days = Math.max(1, Math.min(7, (now - first) / 86_400_000));
  return { spent, burnPerDay: recent / days, unknown };
}
