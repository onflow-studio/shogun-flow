import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClaudeAgent, projectSlug, secretsGuard } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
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
  // Links in the worktree with innocent names, to what is closed to reading.
  for (const d of [".aws", ".claude", ".ssh"]) mkdirSync(join(home, d));
  writeFileSync(join(home, ".aws", "credentials"), "aws_secret_access_key=real\n");
  writeFileSync(join(home, ".claude", ".credentials.json"), "{}\n");
  writeFileSync(join(home, ".ssh", "id_ed25519"), "key\n");
  symlinkSync(join(home, ".aws", "credentials"), join(repo, "aws"));
  symlinkSync(join(home, ".claude", ".credentials.json"), join(repo, "c"));
  symlinkSync(join(home, "run", "secret"), join(repo, "token"));
  symlinkSync(join(home, ".ssh", "x"), join(repo, "hosts"));
  symlinkSync(join(home, ".ssh"), join(repo, "keys"));
  // Claude Code's project folders: the run's own (-w), with a long tool output, and another project's transcript.
  for (const d of [join(home, ".claude", "projects", "-w", "s1", "tool-results"), join(home, ".claude", "projects", "-other")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".claude", "projects", "-w", "s1", "tool-results", "out.txt"), "long output\n");
  writeFileSync(join(home, ".claude", "projects", "-other", "s2.jsonl"), "{}\n");
  writeFileSync(join(home, ".claude", "history.jsonl"), "{}\n");
  symlinkSync(join(home, ".claude", "projects", "-other", "s2.jsonl"), join(home, ".claude", "projects", "-w", "peek.jsonl"));
  symlinkSync(join(home, ".claude", "projects", "-w", "s1", "tool-results", "out.txt"), join(repo, "out"));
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
    // The file tools that read go through the guard's --secrets, with the paths closed to reading as --closed.
    const hooks = settings.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher === "Read|Grep|Glob").hooks;
    expect(hooks[0].command).toMatch(/^guard --secrets '.*' --closed '.*' --open '/);
    const [, closedText, openText] = hooks[0].command.match(/--closed '(.*)' --open '(.*)'$/)!;
    const closed = JSON.parse(closedText!);
    const open = JSON.parse(openText!);
    expect(closed).toEqual(expect.arrayContaining(["~/.ssh/**", "~/.aws/**", "~/.config/gh/**", "~/.claude/*.json", "~/.claude/.credentials.json", "/tmp/r1/secret"]));
    expect(hooks[0].command).toBe(secretsGuard({ guardCommand: "guard" } as never, closed, open));
  });

  it("closes what Claude Code's other sessions leave in its config folder, but the run's own project folder", () => {
    const launch = new ClaudeAgent().launch({ runId: "r1", name: "#1 x", runDir: "/tmp/r1", workdir: repo, promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: (e) => e, guardCommand: "guard" });
    const settings = JSON.parse(launch.files["settings.json"]!);
    const fs = settings.sandbox.filesystem;
    const deny: string[] = settings.permissions.deny;
    // The transcripts, the prompts typed, the todos and the copies of changed files: closed to the shell and the file tools.
    for (const p of ["~/.claude/projects/**", "~/.claude/history.jsonl", "~/.claude/todos/**", "~/.claude/file-history/**"]) expect(fs.denyRead, p).toContain(p);
    for (const p of ["~/.claude/history.jsonl", "~/.claude/todos/**", "~/.claude/file-history/**", "~/.claude/shell-snapshots/**"]) expect(deny, p).toContain(`Read(${p})`);
    // The run's own project folder stays readable: Claude Code keeps a long tool output there. A rule could not spare it, so the hook closes the rest.
    const own = `~/.claude/projects/${projectSlug(repo)}/**`;
    expect(fs.allowRead).toContain(own);
    expect(deny).not.toContain("Read(~/.claude/projects/**)");
    const hooks = settings.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher === "Read|Grep|Glob").hooks;
    const [, closedText, openText] = hooks[0].command.match(/--closed '(.*)' --open '(.*)'$/)!;
    expect(JSON.parse(closedText!)).toEqual(expect.arrayContaining(["~/.claude/projects/**", "~/.claude/history.jsonl", "~/.claude/shell-snapshots/**"]));
    expect(JSON.parse(openText!)).toContain(own);
    // The shell sources its own snapshot inside the sandbox at every command: the snapshots stay open to it.
    expect(fs.denyRead).not.toContain("~/.claude/shell-snapshots/**");
    // Codex: no snapshot of Claude Code's to source, so its shell gets them closed too.
    const profile = new CodexAgent().launch({ runId: "r1", name: "#1 x", runDir: "/tmp/r1", workdir: repo, promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: (e) => e, guardCommand: "guard" }).files["permissions.toml"]!;
    for (const p of ["~/.claude/projects", "~/.claude/history.jsonl", "~/.claude/shell-snapshots", "~/.codex"]) expect(profile, p).toContain(`"${p}"="deny"`);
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

  it("refuses a path that leads, through a link with an innocent name, to one closed to reading", () => {
    const shut = { ...rules, closed: ["~/.ssh/**", "~/.aws/**", "~/.claude/.credentials.json", "~/.claude/*.json", join(home, "run", "secret")] };
    const at = (tool: string, input: object) => secretRefusal(tool, input, shut);
    // wt/aws -> ~/.aws/credentials, wt/c -> ~/.claude/.credentials.json, wt/token -> the run's secret.
    expect(at("Read", { file_path: join(repo, "aws") })).toMatch(/closed to agents/);
    expect(at("Read", { file_path: join(repo, "c") })).toMatch(/closed to agents/);
    expect(at("Read", { file_path: join(repo, "token") })).toMatch(/closed to agents/);
    expect(at("Read", { file_path: "aws" })).toMatch(/closed to agents/);
    // wt/hosts -> ~/.ssh/x, which is not there: the link is followed to where it would lead.
    expect(at("Read", { file_path: join(repo, "hosts") })).toMatch(/closed to agents/);
    // wt/keys -> ~/.ssh: a search or a listing over the folder itself.
    expect(at("Grep", { pattern: "x", path: join(repo, "keys") })).toMatch(/closed to agents/);
    expect(at("Glob", { pattern: "*", path: join(repo, "keys") })).toMatch(/closed to agents/);
    expect(at("Glob", { pattern: "*", path: join(repo, "keys", "sub") })).toMatch(/closed to agents/);
    // The rest reads as before, and the secret rule still holds behind it.
    expect(at("Read", { file_path: join(repo, "README.md") })).toBeNull();
    expect(at("Glob", { pattern: "**/*.ts" })).toBeNull();
    expect(at("Glob", { pattern: "*", path: join(repo, "certs") })).toBeNull();
    expect(at("Grep", { pattern: "x" })).toBeNull();
    expect(at("Read", { file_path: join(repo, "notes.txt") })).toMatch(/looks like a secret/);
  });

  it("keeps the run's own project folder in Claude Code's readable, and the other projects' transcripts and history closed", () => {
    const shut = { ...rules, closed: ["~/.claude/projects/**", "~/.claude/history.jsonl"], open: ["~/.claude/projects/-w/**"] };
    const at = (tool: string, input: object) => secretRefusal(tool, input, shut);
    const projects = join(home, ".claude", "projects");
    expect(at("Read", { file_path: join(projects, "-w", "s1", "tool-results", "out.txt") })).toBeNull();
    expect(at("Glob", { pattern: "*", path: join(projects, "-w", "s1") })).toBeNull();
    expect(at("Read", { file_path: join(projects, "-other", "s2.jsonl") })).toMatch(/closed to agents/);
    expect(at("Read", { file_path: join(home, ".claude", "history.jsonl") })).toMatch(/closed to agents/);
    expect(at("Glob", { pattern: "*", path: projects })).toMatch(/closed to agents/);
    // A link from the own folder to another project's transcript leads out of it.
    expect(at("Read", { file_path: join(projects, "-w", "peek.jsonl") })).toMatch(/closed to agents/);
    // A link in the worktree into the own folder is let through as the folder is.
    expect(at("Read", { file_path: join(repo, "out") })).toBeNull();
  });

  it("refuses as Claude Code runs it, with the rules the launch hands it", () => {
    const command = secretsGuard({ guardCommand: "x" } as never, ["~/.aws/**", "~/.claude/*.json"]);
    const [, secrets, closed] = command.match(/^x --secrets '(.*)' --closed '(.*)'$/)!;
    const run = (input: object, tool = "Read") => spawnSync(process.execPath, [GUARD, "--secrets", secrets!, "--closed", closed!], { input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: repo }), env: { PATH: process.env.PATH ?? "", HOME: home, SHOGUN_WORKTREE: repo } });
    const refused = run({ file_path: join(sibling, ".env") });
    expect(refused.status).toBe(2);
    expect(refused.stderr.toString()).toMatch(/looks like a secret/);
    expect(run({ file_path: join(repo, ".env.example") }).status).toBe(0);
    expect(run({ file_path: join(repo, ".env") }).status).toBe(2);
    const linked = run({ file_path: join(repo, "aws") });
    expect(linked.status).toBe(2);
    expect(linked.stderr.toString()).toMatch(/closed to agents/);
    expect(run({ file_path: "c" }).status).toBe(2);
    expect(run({ pattern: "x", path: join(repo, "c") }, "Grep").status).toBe(2);
    expect(run({ pattern: "*", path: join(repo, "aws") }, "Glob").status).toBe(2);
    expect(run({ pattern: "*", path: repo }, "Glob").status).toBe(0);
  });
});
