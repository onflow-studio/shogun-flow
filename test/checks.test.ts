import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cachedModels, CodexAgent, codexModels } from "../src/adapters/codex.ts";
import { platformCheck, protectionCheck, runChecks, signingCheck, withBedrockNote } from "../src/checks.ts";
import { ConfigSchema } from "../src/config.ts";
import { parseRole } from "../src/core/roles.ts";

describe("platform", () => {
  it("passes on macOS and Linux", () => {
    expect(platformCheck("darwin")).toBeNull();
    expect(platformCheck("linux")).toBeNull();
  });

  it("checks what Claude Code's sandbox needs on Linux, and says how to install it", async () => {
    const run = async (cmd: string, args: string[]) => ({ code: cmd === "sh" && args[1] === "command -v socat" ? 1 : 0, stdout: "1.0\n", stderr: "" });
    const checks = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "linux", run);
    expect(checks.find((c) => c.name === "claude sandbox")).toMatchObject({ ok: false, detail: "socat not installed: claude's sandbox cannot run", fix: expect.stringContaining("apt install bubblewrap socat") });
    const mac = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "darwin", run);
    expect(mac.find((c) => c.name === "claude sandbox")).toBeUndefined();
  });

  it("says Windows is not supported and to use WSL, instead of failing on tmux", async () => {
    const checks = await runChecks(tmpdir(), ["claude"], undefined, { get: () => undefined } as never, "win32");
    expect(checks.map((c) => c.name)).toEqual(["node", "platform"]);
    expect(checks[1]).toMatchObject({ ok: false, detail: "Windows is not supported, use WSL" });
  });
});

describe("branch protection", () => {
  type Answers = Record<string, { code: number; stdout?: string; stderr?: string }>;
  const fake = (answers: Answers) => async (_cmd: string, args: string[]) => ({ code: 1, stdout: "", stderr: "", ...answers[args[1] ?? ""] });
  const RULES = "repos/acme/widgets/rules/branches/main";
  const CLASSIC = "repos/acme/widgets/branches/main/protection";

  it("passes when a ruleset requires a pull request and blocks force pushes", async () => {
    const check = await protectionCheck("acme/widgets", "main", fake({ [RULES]: { code: 0, stdout: JSON.stringify([{ type: "pull_request" }, { type: "non_fast_forward" }]) } }));
    expect(check).toEqual({ name: "branch protection", ok: true, detail: "main requires a pull request and refuses force pushes" });
  });

  it("passes on classic protection that requires a review and leaves force pushes off", async () => {
    const check = await protectionCheck("acme/widgets", "main", fake({ [RULES]: { code: 0, stdout: "[]" }, [CLASSIC]: { code: 0, stdout: JSON.stringify({ required_pull_request_reviews: {}, allow_force_pushes: { enabled: false } }) } }));
    expect(check.warn).toBeUndefined();
  });

  it("warns, without blocking, on an unprotected base with the rules to set and the settings link", async () => {
    const check = await protectionCheck("acme/widgets", "main", fake({ [RULES]: { code: 0, stdout: "[]" }, [CLASSIC]: { code: 1, stderr: "gh: Branch not protected (HTTP 404)" } }));
    expect(check).toEqual({
      name: "branch protection",
      ok: true,
      warn: true,
      detail: "main isn't protected: an agent that got past the guard could push to it",
      fix: "on main, require a pull request before merging and block force pushes: https://github.com/acme/widgets/settings/branches",
    });
  });

  it("names only the missing rule, and says why it could not read the rules", async () => {
    const partial = await protectionCheck("acme/widgets", "main", fake({ [RULES]: { code: 0, stdout: JSON.stringify([{ type: "pull_request" }]) }, [CLASSIC]: { code: 1, stderr: "gh: Branch not protected (HTTP 404)" } }));
    expect(partial.fix).toBe("on main, block force pushes: https://github.com/acme/widgets/settings/branches");
    const denied = "gh: Resource not accessible by integration (HTTP 403)";
    const unread = await protectionCheck("acme/widgets", "main", fake({ [RULES]: { code: 1, stderr: denied }, [CLASSIC]: { code: 1, stderr: denied } }));
    expect(unread).toMatchObject({ ok: true, warn: true, detail: "main isn't protected (could not read its rules: Resource not accessible by integration): an agent that got past the guard could push to it" });
  });

  it("says plainly when the plan does not offer branch protection, with no settings link", async () => {
    const plan = "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)";
    for (const rules of [{ code: 1, stderr: plan }, { code: 0, stdout: "[]" }]) {
      const check = await protectionCheck("acme/widgets", "main", fake({ [RULES]: rules, [CLASSIC]: { code: 1, stderr: plan } }));
      expect(check).toEqual({
        name: "branch protection",
        ok: true,
        warn: true,
        detail: "branch protection isn't available for a private repository on this GitHub plan: the sandbox and the guard are the boundary; to add one, make the repository public or upgrade",
      });
    }
  });
});

describe("commit signing", () => {
  const fake = (config: Record<string, string>) => async (_cmd: string, args: string[]) => {
    const value = config[args.at(-1) ?? ""];
    return value === undefined ? { code: 1, stdout: "", stderr: "" } : { code: 0, stdout: `${value}\n`, stderr: "" };
  };

  it("notes that runs keep the owner's signing and commit through git commit", async () => {
    const check = await signingCheck("/repo", fake({ "commit.gpgsign": "true", "gpg.format": "ssh" }));
    expect(check).toMatchObject({ name: "commit signing", ok: true, warn: true });
    expect(check?.detail).toBe("commits are signed with ssh: runs keep it and commit through git commit, which runs outside the sandbox where the key is");
    expect(check?.fix).toContain("git merge --no-commit");
  });

  it("says nothing when commits are not signed", async () => {
    expect(await signingCheck("/repo", fake({}))).toBeNull();
    expect(await signingCheck("/repo", fake({ "commit.gpgsign": "false" }))).toBeNull();
  });
});

describe("a Bedrock account", () => {
  it("never turns a failing Claude login into a passing one", () => {
    const login = { name: "claude login", ok: false, detail: "not logged in", fix: "run claude" };
    const bedrock = [{ provider: "bedrock" }];
    expect(withBedrockNote([login], bedrock)).toEqual([{ ...login, detail: "not logged in; runs use Bedrock while it has credit" }]);
    expect(withBedrockNote([{ ...login, ok: true, detail: "logged in" }], bedrock)[0]).toMatchObject({ ok: true, detail: "logged in" });
    expect(withBedrockNote([login], [{}])).toEqual([login]);
  });
});

describe("the models the setup names", () => {
  const ok = async () => ({ code: 0, stdout: "1.0\n", stderr: "" });
  const config = ConfigSchema.parse({ agent: { kind: "auto" }, tiers: { high: { codex: { model: "gpt-6-sol" } }, low: { codex: { model: "gpt-5.1-codex-mini" } } } });
  const roles = [parseRole("builder.md", "---\nname: builder\n---\nWork", "built-in"), parseRole("reviewer.md", "---\nname: reviewer\nagent: codex\nmodel: gpt-5.3-codex\non: after-build\n---\nReview", "repository")];
  const offered = (agent: { kind: string }) => (agent.kind === "codex" ? ["gpt-6-sol", "gpt-6-sol-mini"] : null);

  it("warns of a model in the tiers or on a role the agent does not offer, and says what it offers", async () => {
    const checks = await runChecks(tmpdir(), ["claude", "codex"], config, { get: () => undefined } as never, "darwin", ok, { roles, models: offered });
    expect(checks.find((c) => c.name === "codex models")).toEqual({
      name: "codex models",
      ok: true,
      warn: true,
      detail: "codex does not offer gpt-5.1-codex-mini (tiers.low.codex.model); gpt-5.3-codex (role reviewer): runs on it start on codex's default model instead",
      fix: "name a model codex offers (gpt-6-sol, gpt-6-sol-mini), or leave it out to use codex's default",
    });
    // Claude cannot list its models, but the effective tier and fallback choices are still visible.
    expect(checks.find((c) => c.name === "claude models")?.detail).toBe("low: sonnet, medium: sonnet, high: opus, xhigh: opus; fallback: sonnet");
  });

  it("passes when every model named is offered, and says nothing when the agent cannot tell", async () => {
    const fine = ConfigSchema.parse({ agent: { kind: "codex" }, tiers: { high: { codex: { model: "gpt-6-sol" } } } });
    const checks = await runChecks(tmpdir(), ["codex"], fine, { get: () => undefined } as never, "darwin", ok, { models: offered });
    expect(checks.find((c) => c.name === "codex models")).toEqual({ name: "codex models", ok: true, detail: "gpt-6-sol offered" });
    const unknown = await runChecks(tmpdir(), ["codex"], config, { get: () => undefined } as never, "darwin", ok, { roles, models: () => null });
    expect(unknown.find((c) => c.name === "codex models")).toBeUndefined();
    // The default table names no Codex model: nothing to go stale.
    const defaults = await runChecks(tmpdir(), ["codex"], ConfigSchema.parse({ agent: { kind: "codex" }, tiers: {} }), { get: () => undefined } as never, "darwin", ok, { models: offered });
    expect(defaults.find((c) => c.name === "codex models")).toBeUndefined();
  });

  it("shows the built-in fallback when Claude has no model or tiers configured", async () => {
    const defaults = ConfigSchema.parse({ agent: { kind: "claude" } });
    const checks = await runChecks(tmpdir(), ["claude"], defaults, { get: () => undefined } as never, "darwin", ok);
    expect(checks.find((c) => c.name === "claude models")?.detail).toBe("low: sonnet, medium: sonnet, high: sonnet, xhigh: sonnet; fallback: sonnet");
  });

  it("reads what Codex offers from the models cache in its home", () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-codex-"));
    expect(codexModels(home)).toBeNull();
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ fetched_at: "2026-10-20T08:00:00Z", etag: "x", models: [{ slug: "gpt-6-sol", visibility: "list" }, { slug: "gpt-6-sol-mini", visibility: "hide" }, { display_name: "no slug" }] }));
    expect(codexModels(home)).toEqual(["gpt-6-sol", "gpt-6-sol-mini"]);
    expect(new CodexAgent({ home }).models(null)).toEqual(["gpt-6-sol", "gpt-6-sol-mini"]);
    expect(new CodexAgent().models({ home })).toEqual(["gpt-6-sol", "gpt-6-sol-mini"]);
    expect(cachedModels("not json")).toBeNull();
    expect(cachedModels(JSON.stringify({ models: [] }))).toBeNull();
    expect(cachedModels(JSON.stringify({ other: 1 }))).toBeNull();
  });
});
