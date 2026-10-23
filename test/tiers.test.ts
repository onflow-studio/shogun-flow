import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { parseRole } from "../src/core/roles.ts";
import { bedrockLaunchModel, burnOf, claudeModelMatches, DEFAULT_TIERS, estimateTier, labelTier, namedModels, offersModel, planTier, stepUp, tierLaunch, tierOf, TIERS, unknownModels } from "../src/core/tiers.ts";
import type { Issue } from "../src/core/types.ts";

const LANES = [{ name: "db", paths: ["packages/db/migrations/*"] }];
const issue = (over: Partial<Issue> = {}): Issue => ({ id: "7", title: "Add a health endpoint", body: "", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"], ...over });

describe("Claude's reported model", () => {
  it("matches aliases by family and explicit IDs exactly, including Bedrock profiles", () => {
    expect(claudeModelMatches("sonnet", "claude-sonnet-5-5-20261001")).toBe(true);
    expect(claudeModelMatches("sonnet", "claude-opus-5-5-20261001")).toBe(false);
    expect(claudeModelMatches("claude-sonnet-5-5-20261001", "claude-sonnet-5-5-20261001")).toBe(true);
    expect(claudeModelMatches("claude-sonnet-5-5-20261001", "claude-sonnet-5-5-20261002")).toBe(false);
    expect(claudeModelMatches("claude-sonnet-4-5", "claude-sonnet-4-5-20250929")).toBe(true);
    expect(claudeModelMatches("claude-sonnet-4-5", "claude-sonnet-4-5-20250929-extra")).toBe(false);
    expect(claudeModelMatches("global.anthropic.claude-sonnet-5-5", "claude-sonnet-5-5")).toBe(true);
    expect(claudeModelMatches("global.anthropic.claude-sonnet-5-5", "claude-sonnet-5-5-20261001")).toBe(true);
    expect(claudeModelMatches("global.anthropic.claude-sonnet-5-5", "claude-opus-5-5")).toBe(false);
    expect(claudeModelMatches("opusplan", "claude-opus-5-5-20261001")).toBe(true);
    expect(claudeModelMatches("opusplan", "claude-sonnet-5-5-20261001")).toBe(true);
    expect(claudeModelMatches("opusplan", "claude-haiku-5-5-20261001")).toBe(false);
  });
});

describe("an issue's tier", () => {
  it("comes from the plan's Effort line, whatever its case or markup, the last one winning", () => {
    expect(planTier("## What to do\n\nEffort: low\n")).toBe("low");
    expect(planTier("- **Effort:** `xhigh`")).toBe("xhigh");
    expect(planTier("effort: HIGH")).toBe("high");
    expect(planTier("Effort: low\n\nEffort: high")).toBe("high");
    expect(planTier("the effort: low is inline")).toBeNull();
    expect(planTier("Effort: huge")).toBeNull();
    expect(tierOf({ issue: issue({ body: "Effort: low" }) })).toMatchObject({ tier: "low", source: "plan", why: "low, from the plan" });
  });

  it("else from the tracker's estimate: size labels on GitHub, points on Linear", () => {
    expect(estimateTier({ labels: ["size:XS"] })).toBe("low");
    expect(estimateTier({ labels: ["size: S"] })).toBe("medium");
    expect(estimateTier({ labels: ["size/M"] })).toBe("medium");
    expect(estimateTier({ labels: ["Size:L"] })).toBe("high");
    expect(estimateTier({ labels: ["size:XL"] })).toBe("high");
    expect(estimateTier({ labels: ["size:3"] })).toBe("medium");
    expect(estimateTier({ labels: ["ready"], estimate: 1 })).toBe("low");
    expect(estimateTier({ labels: [], estimate: 2 })).toBe("medium");
    expect(estimateTier({ labels: [], estimate: 3 })).toBe("medium");
    expect(estimateTier({ labels: [], estimate: 5 })).toBe("high");
    expect(estimateTier({ labels: [], estimate: 8 })).toBe("high");
    expect(estimateTier({ labels: [], estimate: null })).toBeNull();
    expect(estimateTier({ labels: ["sized"] })).toBeNull();
    expect(tierOf({ issue: issue({ labels: ["ready", "size:L"] }) })).toMatchObject({ tier: "high", source: "estimate" });
    // The plan's word comes before the estimate's.
    expect(tierOf({ issue: issue({ body: "Effort: low", labels: ["size:XL"] }) })).toMatchObject({ tier: "low", source: "plan" });
  });

  it("is medium with neither plan nor estimate", () => {
    expect(tierOf({ issue: issue() })).toMatchObject({ tier: "medium", source: "default", floored: false, steppedFrom: null, why: "medium, by default" });
  });

  it("is raised to at least high in a serial lane: a plan naming one, or a pull request touching one's paths", () => {
    expect(tierOf({ issue: issue({ body: "Effort: low\nlane: db" }), lanes: LANES })).toMatchObject({ tier: "high", source: "plan", floored: true, why: "high, raised for a serial lane (from the plan: low)" });
    expect(tierOf({ issue: issue({ body: "Effort: xhigh\nlane: db" }), lanes: LANES })).toMatchObject({ tier: "xhigh", floored: false });
    expect(tierOf({ issue: issue(), lanes: LANES, files: ["packages/db/migrations/0042.sql"] })).toMatchObject({ tier: "high", floored: true });
    expect(tierOf({ issue: issue(), lanes: LANES, files: ["src/a.ts"] })).toMatchObject({ tier: "medium", floored: false });
    // A lane the project does not have, or no lanes at all, raises nothing.
    expect(tierOf({ issue: issue({ body: "lane: db" }) })).toMatchObject({ tier: "medium", floored: false });
  });

  it("is overridden by a role's pin, and the issue's tier label overrides everything", () => {
    const role = parseRole("builder.md", "---\nname: builder\ntier: High\n---\nx", "repository");
    expect(role.tier).toBe("high");
    expect(role.error).toBeNull();
    expect(tierOf({ issue: issue({ body: "Effort: low" }), role })).toMatchObject({ tier: "high", source: "role", why: "high, pinned by the role" });
    expect(tierOf({ issue: issue({ body: "Effort: low", labels: ["tier:xhigh"] }), role })).toMatchObject({ tier: "xhigh", source: "label", why: "xhigh, from the tier:xhigh label" });
    expect(labelTier(["Tier: low"])).toBe("low");
    expect(labelTier(["tier/medium"])).toBe("medium");
    expect(labelTier(["tier:huge", "tiered"])).toBeNull();
    // A pin never moves: not for a lane, not on a retry.
    expect(tierOf({ issue: issue({ labels: ["tier:low"], body: "lane: db" }), lanes: LANES, previous: { tier: "low", ending: "blocked" } })).toMatchObject({ tier: "low", floored: false, steppedFrom: null });
    expect(tierOf({ issue: issue(), role, previous: { tier: "high", ending: "failed" } })).toMatchObject({ tier: "high", steppedFrom: null });
    // A tier the role file cannot have is refused.
    const bad = parseRole("builder.md", "---\nname: builder\ntier: huge\n---\nx", "repository");
    expect(bad.tier).toBeNull();
    expect(bad.error).toBe("builder.md: tier: huge: a tier is one of low, medium, high, xhigh");
  });

  it("goes one up on a retry of a builder that ended blocked or failed, and xhigh stays xhigh", () => {
    expect(stepUp("low")).toBe("medium");
    expect(stepUp("high")).toBe("xhigh");
    expect(stepUp("xhigh")).toBe("xhigh");
    expect(tierOf({ issue: issue(), previous: { tier: "medium", ending: "blocked" } })).toMatchObject({ tier: "high", steppedFrom: "medium", why: "high, one up from medium: the last builder run ended blocked" });
    expect(tierOf({ issue: issue({ body: "Effort: low" }), previous: { tier: "low", ending: "failed" } })).toMatchObject({ tier: "medium", steppedFrom: "low" });
    expect(tierOf({ issue: issue(), previous: { tier: "xhigh", ending: "blocked" } })).toMatchObject({ tier: "xhigh", steppedFrom: "xhigh" });
    // The step is from the last run's tier, which an older build never knew: then from what the issue says now.
    expect(tierOf({ issue: issue(), previous: { tier: null, ending: "blocked" } })).toMatchObject({ tier: "high", steppedFrom: "medium" });
    // A builder after one that was handed over, stopped or lost starts where the issue says.
    expect(tierOf({ issue: issue(), previous: { tier: "medium", ending: "handed over" } })).toMatchObject({ tier: "medium", steppedFrom: null });
    expect(tierOf({ issue: issue(), previous: { tier: "medium", ending: "stopped" } })).toMatchObject({ tier: "medium", steppedFrom: null });
    // Raised for a lane and stepped up: the higher of the two.
    expect(tierOf({ issue: issue({ body: "lane: db" }), lanes: LANES, previous: { tier: "low", ending: "failed" } })).toMatchObject({ tier: "high", floored: true, steppedFrom: "low" });
  });

  it("picks the model and effort for an agent from the table, and nothing without one", () => {
    expect(tierLaunch(DEFAULT_TIERS, "claude", "low")).toEqual({ model: "sonnet", effort: "low" });
    expect(tierLaunch(DEFAULT_TIERS, "claude", "xhigh")).toEqual({ model: "opus", effort: "xhigh" });
    // No Codex model by default: Codex starts on its own, never on a fixed name that goes stale.
    expect(TIERS.map((t) => DEFAULT_TIERS[t].codex.model)).toEqual([null, null, null, null]);
    expect(tierLaunch(DEFAULT_TIERS, "codex", "high")).toEqual({ model: null, effort: "high" });
    expect(tierLaunch(DEFAULT_TIERS, "other", "high")).toBeNull();
    expect(tierLaunch(null, "claude", "high")).toBeNull();
    expect(tierLaunch(DEFAULT_TIERS, "claude", null)).toBeNull();
    expect(TIERS.map((t) => burnOf(DEFAULT_TIERS, t))).toEqual([6, 10, 18, 25]);
    expect(burnOf(null, null)).toBe(10);
  });
});

describe("the tier table in shogun.config.json", () => {
  it("is off without one: runs start on agent.model as before", () => {
    expect(ConfigSchema.parse({}).tiers).toBeNull();
    expect(ConfigSchema.parse({ tiers: null }).tiers).toBeNull();
  });

  it("fills what a table leaves out with the defaults, so one field can be changed alone", () => {
    const { tiers } = ConfigSchema.parse({ tiers: { high: { claude: { effort: "max" }, burn: 20 } } });
    expect(tiers).toEqual({ ...DEFAULT_TIERS, high: { claude: { ...DEFAULT_TIERS.high.claude, effort: "max" }, codex: DEFAULT_TIERS.high.codex, burn: 20 } });
    expect(ConfigSchema.parse({ tiers: {} }).tiers).toEqual(DEFAULT_TIERS);
    expect(ConfigSchema.parse({ tiers: { low: { claude: { model: "claude-haiku-4-5" } } } }).tiers!.low.claude).toEqual({ ...DEFAULT_TIERS.low.claude, model: "claude-haiku-4-5" });
    expect(tierLaunch(DEFAULT_TIERS, "claude", "high", true)?.model).toBe("global.anthropic.claude-opus-5-5");
  });

  it("keeps a Codex model the table names, and none when it says null", () => {
    expect(ConfigSchema.parse({ tiers: { high: { codex: { model: "gpt-6-sol" } } } }).tiers!.high.codex).toEqual({ model: "gpt-6-sol", effort: "high" });
    expect(ConfigSchema.parse({ tiers: { high: { codex: { model: null } } } }).tiers!.high.codex).toEqual({ model: null, effort: "high" });
    // Written back by the config endpoint and read again, the table stays the same.
    const table = ConfigSchema.parse({ tiers: {} }).tiers;
    expect(ConfigSchema.parse(JSON.parse(JSON.stringify({ tiers: table }))).tiers).toEqual(table);
  });

  it("refuses a bad model name, effort or tier, naming the key", () => {
    expect(() => ConfigSchema.parse({ tiers: { high: { claude: { model: "opus; rm -rf /" } } } })).toThrow(/tiers\.high\.claude\.model|model's name/);
    const bad = ConfigSchema.safeParse({ tiers: { high: { claude: { model: "op us" } } } });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.path.join(".")).toBe("tiers.high.claude.model");
    expect(ConfigSchema.safeParse({ tiers: { low: { codex: { effort: "max" } } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ tiers: { low: { claude: { effort: "minimal" } } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ tiers: { huge: {} } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ tiers: { low: { burn: 150 } } }).success).toBe(false);
  });

  it("gives a Bedrock session one model: the role's, the table's Bedrock id, agent.model when Claude's, else the tier's default", () => {
    const sonnet = DEFAULT_TIERS.medium.claude.bedrockModel;
    expect(bedrockLaunchModel({ tier: "medium" })).toBe(sonnet);
    expect(bedrockLaunchModel({ tier: "high" })).toBe(DEFAULT_TIERS.high.claude.bedrockModel);
    expect(bedrockLaunchModel({ tier: "medium", base: "opus" })).toBe(DEFAULT_TIERS.high.claude.bedrockModel);
    expect(bedrockLaunchModel({ role: "sonnet", tier: "high", base: "opus" })).toBe(sonnet);
    // An Anthropic API name Bedrock does not know maps to its family's profile.
    expect(bedrockLaunchModel({ tier: "medium", base: "claude-opus-5-5" })).toBe(DEFAULT_TIERS.high.claude.bedrockModel);
    expect(bedrockLaunchModel({ role: "claude-sonnet-5-5", tier: "high" })).toBe(sonnet);
    const table = ConfigSchema.parse({ tiers: { medium: { claude: { bedrockModel: "us.anthropic.claude-haiku-4-5-20251001-v1:0" } } } }).tiers;
    expect(bedrockLaunchModel({ table, tier: "medium", base: "opus" })).toBe("us.anthropic.claude-haiku-4-5-20251001-v1:0");
  });
});

describe("the models the setup names", () => {
  const table = ConfigSchema.parse({ tiers: { high: { codex: { model: "gpt-6-sol" } }, low: { codex: { model: "gpt-5.1-codex-mini" } } } }).tiers;
  const roles = [
    { name: "builder", model: null, kinds: ["claude", "codex"] },
    { name: "reviewer", model: "gpt-5.3-codex", kinds: ["codex"] },
    { name: "gardener", model: "haiku", kinds: ["claude"] },
  ];

  it("lists the tier table's and the roles', for the agents in use only", () => {
    expect(namedModels(table, roles, ["codex"])).toEqual([
      { agent: "codex", model: "gpt-5.1-codex-mini", where: "tiers.low.codex.model" },
      { agent: "codex", model: "gpt-6-sol", where: "tiers.high.codex.model" },
      { agent: "codex", model: "gpt-5.3-codex", where: "role reviewer" },
    ]);
    expect(namedModels(null, roles, ["claude"])).toEqual([{ agent: "claude", model: "haiku", where: "role gardener" }]);
    expect(namedModels(table, [], ["claude"]).map((n) => n.where)).toEqual(TIERS.map((t) => `tiers.${t}.claude.model`));
  });

  it("catches the ones the agent does not offer, and none when it cannot say", () => {
    const named = namedModels(table, roles, ["claude", "codex"]);
    const offered = (agent: string) => (agent === "codex" ? ["gpt-6-sol", "gpt-6-sol-mini"] : null);
    expect(unknownModels(named, offered).map((n) => `${n.model} (${n.where})`)).toEqual(["gpt-5.1-codex-mini (tiers.low.codex.model)", "gpt-5.3-codex (role reviewer)"]);
    expect(unknownModels(named, () => null)).toEqual([]);
    expect(offersModel(null, "anything")).toBe(true);
    expect(offersModel(["gpt-6-sol"], "gpt-6-sol")).toBe(true);
    expect(offersModel(["gpt-6-sol"], "gpt-5.3-codex")).toBe(false);
  });
});
