// An issue's tier (`low`, `medium`, `high`, `xhigh`) picks the model and the effort a run starts on,
// and the usage the account scorer expects it to spend (`burn`). Pure: the run manager brings the
// issue, the role, the lanes and the last builder run on the issue; the config brings the table.
import { type Lane, lanesOf, lanesTouched } from "./lanes.ts";
import type { Issue } from "./types.ts";

export const TIERS = ["low", "medium", "high", "xhigh"] as const;
export type Tier = (typeof TIERS)[number];

/** The effort levels Claude Code takes (`--effort`). */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** The effort levels Codex takes (`model_reasoning_effort`). */
export const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"] as const;

/**
 * One tier's row of the table: the model and effort per agent, and the burn guess (the share of the
 * five-hour window one run spends per hour). Codex's model is null unless the table names one: Codex
 * then starts on its own default, since the names an account offers change under any fixed one.
 */
export interface TierSpec {
  claude: { model: string; bedrockModel: string; effort: (typeof CLAUDE_EFFORTS)[number] };
  codex: { model: string | null; effort: (typeof CODEX_EFFORTS)[number] };
  burn: number;
}

export type TierTable = Record<Tier, TierSpec>;

/** The table as it ships (`tiers` in `shogun.config.json` changes any field of it). */
export const DEFAULT_TIERS: TierTable = {
  low: { claude: { model: "sonnet", bedrockModel: "global.anthropic.claude-sonnet-5-5", effort: "low" }, codex: { model: null, effort: "low" }, burn: 6 },
  medium: { claude: { model: "sonnet", bedrockModel: "global.anthropic.claude-sonnet-5-5", effort: "medium" }, codex: { model: null, effort: "medium" }, burn: 10 },
  high: { claude: { model: "opus", bedrockModel: "global.anthropic.claude-opus-5-5", effort: "high" }, codex: { model: null, effort: "high" }, burn: 18 },
  xhigh: { claude: { model: "opus", bedrockModel: "global.anthropic.claude-opus-5-5", effort: "xhigh" }, codex: { model: null, effort: "xhigh" }, burn: 25 },
};

/** Where a tier came from, for the run's event and the board. */
export type TierSource = "label" | "role" | "plan" | "estimate" | "default";

export interface TierPick {
  tier: Tier;
  /** What set it before the floor and the step: the label, the role's pin, the plan, the tracker's estimate, or nothing. */
  source: TierSource;
  /** Raised to `high` by a lane: the plan names one, or the pull request touches one's paths on a retry. */
  floored: boolean;
  /** One up from the last builder run on the issue, which ended blocked or failed; null when this is not such a retry. */
  steppedFrom: Tier | null;
  /** The pick in words: `high, from the plan`, `high, one up from medium: the last builder run ended blocked`. */
  why: string;
}

export interface TierInput {
  issue: Pick<Issue, "body" | "labels" | "estimate">;
  /** The role's own `tier:` pin, when it has one. */
  role?: { tier: Tier | null } | null;
  /** The project's serial lanes (`dispatch.lanes`). */
  lanes?: Lane[];
  /** The files of the pull request the run picks up (a retry's, a reviewer's, a ci-fixer's); null or absent when there is none. */
  files?: string[] | null;
  /** The last builder run on the issue, when this run is a builder after it: its tier and how it ended (`endingOf`). */
  previous?: { tier: Tier | null; ending: "blocked" | "failed" | string } | null;
}

export function isTier(x: unknown): x is Tier {
  return typeof x === "string" && (TIERS as readonly string[]).includes(x);
}

/** The tier one up: `xhigh` stays `xhigh`. */
export function stepUp(tier: Tier): Tier {
  return TIERS[Math.min(TIERS.indexOf(tier) + 1, TIERS.length - 1)]!;
}

/** The higher of two tiers. */
export function maxTier(a: Tier, b: Tier): Tier {
  return TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b;
}

/** The issue's `tier:<name>` label (`tier:high`, `tier: High`), which overrides everything; null without one. */
export function labelTier(labels: string[]): Tier | null {
  for (const l of labels) {
    const m = l.trim().toLowerCase().match(/^tier\s*[:/]\s*(low|medium|high|xhigh)$/);
    if (m) return m[1] as Tier;
  }
  return null;
}

/** The plan's `Effort: <tier>` line (on a line of its own, a list item or bold allowed); null without one. The last one wins. */
export function planTier(body: string): Tier | null {
  let found: Tier | null = null;
  for (const m of body.matchAll(/^\s*(?:[-*]\s*)?(?:\*\*)?effort(?:\*\*)?\s*:\s*(?:\*\*)?\s*`?(low|medium|high|xhigh)`?\s*(?:\*\*)?\s*$/gim)) found = m[1]!.toLowerCase() as Tier;
  return found;
}

/**
 * The tracker's estimate as a tier: GitHub's `size:*` labels (XS → low, S and M → medium, L and XL
 * → high) or Linear's estimate (1 → low, 2 and 3 → medium, 5 and up → high); null without one.
 */
export function estimateTier(issue: Pick<Issue, "labels" | "estimate">): Tier | null {
  for (const l of issue.labels) {
    const m = l.trim().toLowerCase().match(/^size\s*[:/]\s*(xs|s|m|l|xl|xxl|\d+)$/);
    if (m) return sizeTier(m[1]!);
  }
  if (typeof issue.estimate === "number" && issue.estimate > 0) return pointsTier(issue.estimate);
  return null;
}

function sizeTier(size: string): Tier {
  if (/^\d+$/.test(size)) return pointsTier(Number(size));
  return size === "xs" ? "low" : size === "s" || size === "m" ? "medium" : "high";
}

function pointsTier(points: number): Tier {
  return points <= 1 ? "low" : points <= 3 ? "medium" : "high";
}

/**
 * The tier a run starts on. The issue's `tier:` label wins over everything; then the role's pin;
 * then the plan's `Effort:` line, the tracker's estimate, or `medium`, raised to at least `high` by
 * a lane (the plan names one, or the run's pull request touches one's paths). A builder after one
 * that ended blocked or failed (the owner's retry, the issue queued again) goes one up from that
 * run's tier; a pinned tier (label or role) never moves.
 */
export function tierOf(i: TierInput): TierPick {
  const lanes = i.lanes ?? [];
  const pinned = labelTier(i.issue.labels);
  if (pinned) return { tier: pinned, source: "label", floored: false, steppedFrom: null, why: `${pinned}, from the tier:${pinned} label` };
  if (i.role?.tier) return { tier: i.role.tier, source: "role", floored: false, steppedFrom: null, why: `${i.role.tier}, pinned by the role` };
  const plan = planTier(i.issue.body);
  const estimate = plan ? null : estimateTier(i.issue);
  let tier: Tier = plan ?? estimate ?? "medium";
  const source: TierSource = plan ? "plan" : estimate ? "estimate" : "default";
  const inLane = lanesOf(i.issue, lanes).length > 0 || lanesTouched(i.files ?? null, lanes).length > 0;
  const floored = inLane && TIERS.indexOf(tier) < TIERS.indexOf("high");
  if (floored) tier = "high";
  const retried = i.previous && (i.previous.ending === "blocked" || i.previous.ending === "failed") ? i.previous : null;
  const from = retried ? (retried.tier ?? tier) : null;
  if (from) tier = maxTier(tier, stepUp(from));
  const origin = source === "plan" ? "from the plan" : source === "estimate" ? "from the tracker's estimate" : "by default";
  const why = from ? `${tier}, one up from ${from}: the last builder run ended ${retried!.ending}` : floored ? `${tier}, raised for a serial lane (${origin}: ${plan ?? estimate ?? "medium"})` : `${tier}, ${origin}`;
  return { tier, source, floored, steppedFrom: from, why };
}

/** The model and effort a tier gives an agent, from the table (a null model: the agent's own default); null without a table (`agent.model` applies as before). */
export function tierLaunch(table: TierTable | null | undefined, agent: string, tier: Tier | null | undefined, bedrock = false): { model: string | null; effort: string } | null {
  if (!table || !tier) return null;
  const spec = table[tier];
  if (agent === "claude") return { model: bedrock ? spec.claude.bedrockModel : spec.claude.model, effort: spec.claude.effort };
  if (agent === "codex") return { ...spec.codex };
  return null;
}

/** Claude always gets a model, even without a tier table or project model. */
export function claudeLaunchModel(o: { role?: string | null; table?: TierTable | null; tier?: Tier | null; base?: string | null }): string {
  return o.role ?? tierLaunch(o.table, "claude", o.tier)?.model ?? o.base ?? DEFAULT_TIERS.medium.claude.model;
}

/** Aliases name a family; explicit model IDs may gain a date. Bedrock profiles include a region prefix. */
export function claudeModelMatches(launched: string, reported: string): boolean {
  const model = launched.replace(/^(?:global|us|eu|apac)\.anthropic\./, "");
  const actual = reported.replace(/^(?:global|us|eu|apac)\.anthropic\./, "");
  if (["sonnet", "opus", "haiku"].includes(model)) return actual.startsWith(`claude-${model}-`);
  if (model === "opusplan") return actual.startsWith("claude-opus-") || actual.startsWith("claude-sonnet-");
  return actual === model || (model.startsWith("claude-") && !/-\d{8}$/.test(model) && actual.startsWith(`${model}-`) && /^\d{8}$/.test(actual.slice(model.length + 1)));
}

/**
 * Claude's model names as Bedrock inference profiles: an alias or any Anthropic API name (`claude-opus-5-5`, which
 * Bedrock does not know) goes to the default Opus or Sonnet profile; an explicit Bedrock ID (with a dot) passes through.
 */
export function bedrockModel(model: string): string {
  if (model.includes(".")) return model;
  if (model === "opus" || model.startsWith("claude-opus")) return DEFAULT_TIERS.high.claude.bedrockModel;
  if (model === "sonnet" || model === "haiku" || model.startsWith("claude-sonnet") || model.startsWith("claude-haiku")) return DEFAULT_TIERS.medium.claude.bedrockModel;
  return model;
}

/**
 * The model a Claude session on a Bedrock account launches with, the one its readiness check invokes too:
 * the role's own, else the tier table's Bedrock id, else `agent.model` when Claude is the project's agent
 * (`base`: that model, or null), else the tier's default inference profile; aliases mapped by `bedrockModel`.
 */
export function bedrockLaunchModel(o: { role?: string | null; table?: TierTable | null; tier?: Tier | null; base?: string | null }): string {
  return bedrockModel(o.role ?? tierLaunch(o.table, "claude", o.tier, true)?.model ?? o.base ?? DEFAULT_TIERS[o.tier ?? "medium"].claude.bedrockModel);
}

/** The burn guess of a tier: what the account scorer expects one run of it to spend per hour, as a share of the five-hour window. */
export function burnOf(table: TierTable | null | undefined, tier: Tier | null | undefined): number {
  return (table ?? DEFAULT_TIERS)[tier ?? "medium"].burn;
}

/** The tier in a few words for a line or a chip: `tier high`. */
export function tierText(tier: Tier | null | undefined): string {
  return tier ? `tier ${tier}` : "";
}

/** A model the setup names for an agent, and where: `tiers.high.codex.model`, `role reviewer`. */
export interface NamedModel {
  agent: string;
  model: string;
  where: string;
}

/**
 * The models the setup names, for the agents in use (`kinds`): the tier table's, and each role's
 * `model:` for every agent a run of it may take (the role's `kinds`, from `agentKinds`).
 */
export function namedModels(table: TierTable | null | undefined, roles: Array<{ name: string; model: string | null; kinds: string[] }>, kinds: string[]): NamedModel[] {
  const named: NamedModel[] = [];
  for (const t of table ? TIERS : []) {
    if (kinds.includes("claude")) named.push({ agent: "claude", model: table![t].claude.model, where: `tiers.${t}.claude.model` });
    const codex = table![t].codex.model;
    if (codex && kinds.includes("codex")) named.push({ agent: "codex", model: codex, where: `tiers.${t}.codex.model` });
  }
  for (const r of roles) for (const agent of r.model ? r.kinds.filter((k) => kinds.includes(k)) : []) named.push({ agent, model: r.model!, where: `role ${r.name}` });
  return named;
}

/** Whether an agent offers a model: always when it cannot say which it offers (`offered` null). */
export function offersModel(offered: readonly string[] | null | undefined, model: string): boolean {
  return !offered || offered.includes(model);
}

/** The named models their agent does not offer (`offered`: what an agent offers, null when it cannot say). */
export function unknownModels(named: NamedModel[], offered: (agent: string) => readonly string[] | null): NamedModel[] {
  return named.filter((n) => !offersModel(offered(n.agent), n.model));
}

/** The `run.warn` line when a session's model is not one its agent offers: it starts on the agent's default instead. */
export function unknownModelLine(agent: string, model: string): string {
  return `${agent} does not offer the model ${model}: the session starts on ${agent}'s default model instead`;
}
