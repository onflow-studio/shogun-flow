import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClaudeAgent, secretsGuard } from "../src/adapters/claude.ts";
import { ConfigSchema } from "../src/config.ts";
import { ignoredSecrets, INSTALLED, looksSecret, SECRET_NAMES, TOOLCHAINS, trackedSecrets } from "../src/secretfiles.ts";
import { secretFilesLine, setupView } from "../src/setup.ts";
// @ts-expect-error: a plain script, without types
import { secretRefusal } from "../bin/shogun-guard.mjs";

const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");

// A home folder with the run's repository and a sibling one, each with secrets beside the code.
const home = realpathSync(mkdtempSync(join(tmpdir(), "sf-secrets-")));
const repo = join(home, "code", "widgets");
const sibling = join(home, "code", "gadgets");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Alex", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });

beforeAll(() => {
  for (const d of [repo, sibling, join(repo, "certs"), join(repo, "node_modules", "certifi"), join(home, ".pyenv", "certifi")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(repo, ".gitignore"), ".env\n*.key\nnode_modules/\n");
  writeFileSync(join(repo, ".env.example"), "API_KEY=\n");
  writeFileSync(join(repo, ".env"), "API_KEY=real\n");
  writeFileSync(join(repo, "certs", "dev.key"), "key\n");
  writeFileSync(join(repo, "node_modules", "certifi", "cacert.pem"), "ca\n");
  writeFileSync(join(repo, "README.md"), "widgets\n");
  writeFileSync(join(sibling, ".env"), "TOKEN=real\n");
  writeFileSync(join(home, ".pyenv", "certifi", "cacert.pem"), "ca\n");
  git("init", "-q", "-b", "main");
  git("add", ".gitignore", ".env.example", "README.md");
  git("commit", "-q", "-m", "start");
  symlinkSync(join(sibling, ".env"), join(repo, "notes.txt"));
});

describe("files named like secrets", () => {
  it("are told by their name", () => {
    for (const f of [".env", ".env.local", "a/b/.env.production", "server.pem", "tls.key", "/home/x/.ssh/id_ed25519", "id_rsa.pub"]) expect(looksSecret(f), f).toBe(true);
    for (const f of ["env.ts", "src/id_generator.ts", "keys.json", "README.md", "monkey.ts"]) expect(looksSecret(f), f).toBe(false);
  });

  it("are listed for setup when git ignores them, never what an install put there", async () => {
    expect(await ignoredSecrets(repo)).toEqual([".env", "certs/dev.key"]);
    expect(trackedSecrets(repo)).toEqual([".env.example"]);
  });

  it("are said on the setup page's checks", () => {
    expect(secretFilesLine([".env"])).toBe("sessions can't read the ignored file here that looks like secrets: .env");
    expect(secretFilesLine([".env", "certs/dev.key"])).toBe("sessions can't read the 2 ignored files here that look like secrets: .env and certs/dev.key");
    expect(secretFilesLine(["a", "b", "c", "d", "e", "f"])).toMatch(/: a, b, c, d and 2 more$/);
    const ok = (name: string) => ({ name, ok: true, detail: "fine" });
    const view = setupView({ config: ConfigSchema.parse({}), permissions: "auto", autoMerge: false, plan: null, checks: [ok("git repository")], phone: { name: "phone (ntfy)", ok: true, detail: "off" }, machinePhone: { set: false, on: true, server: "https://ntfy.sh" }, linearKey: { set: false, error: null }, started: false, secretFiles: [".env"] });
    expect(view.sections.find((s) => s.key === "checks")!.lines).toEqual([secretFilesLine([".env"])]);
  });
});

describe("a Claude Code session's sandbox", () => {
  it("closes the usual logins and every file named like a secret in the home folder, but those the worktree tracks", () => {
    const launch = new ClaudeAgent().launch({ runId: "r1", name: "#1 x", runDir: "/tmp/r1", workdir: repo, promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: (e) => e, guardCommand: "guard" });
    const settings = JSON.parse(launch.files["settings.json"]!);
    const fs = settings.sandbox.filesystem;
    for (const p of ["~/.netrc", "~/.git-credentials", "~/.npmrc", "~/.docker/config.json", "~/.kube/**", "~/.config/gcloud/**", "~/.azure/**", "~/.config/op/**", "~/.config/doctl/**", "~/.fly/**", "~/.config/netlify/**", "~/Library/Application Support/com.vercel.cli/**"]) {
      expect(fs.denyRead, p).toContain(p);
      expect(settings.permissions.deny, p).toContain(`Read(${p})`);
    }
    for (const n of SECRET_NAMES) expect(fs.denyRead).toContain(`~/**/${n}`);
    expect(fs.allowRead).toContain(join(repo, ".env.example"));
    expect(fs.allowRead).not.toContain(join(repo, ".env"));
    expect(fs.allowRead).toEqual(expect.arrayContaining([`${repo}/node_modules/**`, "~/.pyenv/**"]));
    // The file tools that read go through the guard's --secrets.
    const hooks = settings.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher === "Read|Grep").hooks;
    expect(hooks[0].command).toBe(secretsGuard({ guardCommand: "guard" } as never));
    expect(hooks[0].command).toMatch(/^guard --secrets '/);
  });
});

describe("the guard on Read and Grep", () => {
  const rules = { worktree: repo, names: SECRET_NAMES, installed: INSTALLED, toolchains: TOOLCHAINS, home, tracked: (rel: string) => rel === ".env.example" };
  const read = (file_path: string) => secretRefusal("Read", { file_path }, rules);
  const grep = (input: Record<string, string>) => secretRefusal("Grep", { pattern: "x", ...input }, rules);

  it("refuses a sibling repository's .env and the worktree's untracked one", () => {
    expect(read(join(sibling, ".env"))).toMatch(/looks like a secret/);
    expect(read(join(repo, ".env"))).toMatch(/looks like a secret/);
    expect(read("certs/dev.key")).toMatch(/looks like a secret/);
    expect(read("~/.ssh/id_ed25519")).toMatch(/looks like a secret/);
  });

  it("refuses a link that leads to one", () => {
    expect(read(join(repo, "notes.txt"))).toMatch(/looks like a secret/);
  });

  it("lets the tracked ones, what installs put there and the rest be read", () => {
    expect(read(join(repo, ".env.example"))).toBeNull();
    expect(read(join(repo, "node_modules", "certifi", "cacert.pem"))).toBeNull();
    expect(read(join(home, ".pyenv", "certifi", "cacert.pem"))).toBeNull();
    expect(read(join(repo, "README.md"))).toBeNull();
    expect(read("/etc/ssl/cert.pem")).toBeNull();
  });

  it("keeps Grep in the worktree inside the home folder, and off the secrets in it", () => {
    expect(grep({ path: sibling })).toMatch(/outside the worktree/);
    expect(grep({ path: home })).toMatch(/outside the worktree/);
    expect(grep({ path: join(repo, ".env") })).toMatch(/looks like a secret/);
    expect(grep({ glob: ".env*" })).toMatch(/named like secrets/);
    expect(grep({})).toBeNull();
    expect(grep({ path: join(repo, "node_modules") })).toBeNull();
    expect(grep({ path: "/usr/include" })).toBeNull();
  });

  it("refuses as Claude Code runs it, with the rules the launch hands it", () => {
    const command = secretsGuard({ guardCommand: "x" } as never).replace(/^x --secrets /, "");
    const rulesJson = JSON.parse(command.slice(1, -1).replace(/'\\''/g, "'"));
    const run = (input: object) => spawnSync(process.execPath, [GUARD, "--secrets", JSON.stringify(rulesJson)], { input: JSON.stringify({ tool_name: "Read", tool_input: input, cwd: repo }), env: { PATH: process.env.PATH ?? "", HOME: home, SHOGUN_WORKTREE: repo } });
    const refused = run({ file_path: join(sibling, ".env") });
    expect(refused.status).toBe(2);
    expect(refused.stderr.toString()).toMatch(/looks like a secret/);
    expect(run({ file_path: join(repo, ".env.example") }).status).toBe(0);
    expect(run({ file_path: join(repo, ".env") }).status).toBe(2);
  });
});
