import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { platformCheck, protectionCheck, runChecks, signingCheck, withBedrockNote } from "../src/checks.ts";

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
