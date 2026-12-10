import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeAgent, INSTRUCTIONS_FILE, READING_NOTES, UNSANDBOXED } from "../src/adapters/claude.ts";
import { prCommentsOf } from "../src/adapters/github.ts";
import type { LaunchRequest } from "../src/core/types.ts";

const req = (): LaunchRequest => {
  const dir = mkdtempSync(join(tmpdir(), "shogun-reading-"));
  return { runId: "cto-r1", name: "cto of r1", runDir: join(dir, "run"), workdir: dir, promptFile: join(dir, "run", "prompt.md"), permissions: "auto", model: null, env: { SHOGUN_READ_ONLY: "1", SHOGUN_PROJECT: "acme/widgets" }, hookCommand: () => "true", guardCommand: "guard", readOnly: true, closedDirs: [] };
};

describe("a headless session that reads a card", () => {
  const launch = new ClaudeAgent().oneShotLaunch(req(), { maxTurns: 40, comment: "cto of r1" });
  const settings = JSON.parse(launch.files["settings.json"]!) as { sandbox: { excludedCommands: string[]; allowUnsandboxedCommands: boolean; filesystem: { denyRead: string[] } }; permissions: { deny: string[] } };

  it("is told how gh reaches its login: alone on its line, never with a pipe or a redirection", () => {
    expect(launch.files[INSTRUCTIONS_FILE]).toBe(READING_NOTES);
    expect(READING_NOTES).toMatch(/only when the whole command line is that one command/);
    expect(READING_NOTES).toMatch(/`2>&1`/);
    expect(READING_NOTES).toMatch(/failed to read configuration/);
    expect(launch.script).toMatch(/--append-system-prompt-file '[^']*\/run\/instructions\.md'/);
  });

  it("gets nothing opened for it: gh's login stays closed inside the sandbox and the commands outside it are a run's", () => {
    expect(settings.sandbox.excludedCommands).toEqual(UNSANDBOXED);
    expect(settings.sandbox.allowUnsandboxedCommands).toBe(false);
    expect(settings.sandbox.filesystem.denyRead).toContain("~/.config/gh/**");
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Edit", "Write"]));
    expect(launch.script).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|GH_CONFIG_DIR/);
  });

  it("reads only on GitHub too: the guard is told to refuse every gh command that writes", () => {
    expect(launch.script).toMatch(/SHOGUN_GH_READS='?1'?/);
    expect(launch.script).toMatch(/SHOGUN_READ_ONLY='?1'?/);
  });
});

describe("a pull request's last comments", () => {
  it("are its comments and the reviews that say something, oldest first, the last few", () => {
    const talk = {
      comments: [
        { author: { login: "alex" }, body: "first", createdAt: "2026-12-10T09:05:00Z" },
        { author: { login: "sam" }, body: "pushed the fix", createdAt: "2026-12-10T09:40:00Z" },
      ],
      reviews: [
        { author: { login: "sam" }, body: "", state: "COMMENTED", submittedAt: "2026-12-10T09:10:00Z" },
        { author: { login: "robin" }, body: "REVIEW CHANGES: no test", state: "CHANGES_REQUESTED", submittedAt: "2026-12-10T09:20:00Z" },
      ],
    };
    expect(prCommentsOf(talk, 2)).toEqual([
      { by: "robin (review, changes requested)", at: Date.parse("2026-12-10T09:20:00Z"), text: "REVIEW CHANGES: no test" },
      { by: "sam", at: Date.parse("2026-12-10T09:40:00Z"), text: "pushed the fix" },
    ]);
    expect(prCommentsOf({ comments: null, reviews: null }, 3)).toEqual([]);
  });
});
