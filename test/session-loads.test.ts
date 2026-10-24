import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BACKGROUND_TOOLS, BUILD_TOOLS, ClaudeAgent, IN_PROCESS_TOOLS, insideWorktree, INSTRUCTIONS_FILE, LOADS_NOTHING, READ_ONLY_TOOLS, RUN_OWNED, SESSION_MARKERS, SESSION_NOTES, TMUX_MARKERS, trustLine, WEB_TOOLS } from "../src/adapters/claude.ts";
import { baseAttribution } from "../src/adapters/attribution.ts";
import { CodexAgent, NOTES_FILE } from "../src/adapters/codex.ts";
import { attributionOf, readAttribution } from "../src/core/attribution.ts";
import { ConfigSchema } from "../src/config.ts";
import type { LaunchRequest } from "../src/core/types.ts";
import { writeLaunch } from "../src/core/rundir.ts";
import { RESERVED } from "../src/envfile.ts";
import { parseProbe, probeCheck } from "../src/probe.ts";
import { sessionProblems } from "../scripts/session-expect.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "shogun-loads-")));
const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({ runId: "r1", name: "#1 x", runDir: "/tmp/r1", workdir: "/tmp/w", promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", ...over });

describe("what a Claude Code session loads", () => {
  it("denies WebFetch and WebSearch, which run outside the sandbox, whatever the hosts", () => {
    for (const r of [req(), req({ readOnly: true }), req({ hosts: ["docs.example.com"] })]) {
      const deny = JSON.parse(new ClaudeAgent().launch(r).files["settings.json"]!).permissions.deny;
      for (const tool of WEB_TOOLS) expect(deny).toContain(tool);
    }
    const dir = tmp();
    const probe = JSON.parse(new ClaudeAgent().probeLaunch(req({ runDir: join(dir, "run"), workdir: dir, readOnly: true })).files["settings.json"]!);
    for (const tool of WEB_TOOLS) expect(probe.permissions.deny).toContain(tool);
  });

  it("tells the session the owner's note after shogun-flow's own, Claude Code in its instructions and Codex beside its prompt", () => {
    const claude = new ClaudeAgent().launch(req({ notes: "the staging database is down until noon" }));
    expect(claude.files[INSTRUCTIONS_FILE]).toBe(`${SESSION_NOTES}\n\n# Notes from the owner\n\nthe staging database is down until noon`);
    expect(new ClaudeAgent().launch(req({ notes: "  " })).files[INSTRUCTIONS_FILE]).toBe(SESSION_NOTES);
    const codex = new CodexAgent().launch(req({ notes: "the staging database is down until noon" }));
    expect(codex.files[NOTES_FILE]).toBe("# Notes from the owner\n\nthe staging database is down until noon\n");
    expect(codex.script).toContain(`"$(cat '/tmp/r1/prompt.txt'; printf '\\n\\n'; cat '/tmp/r1/${NOTES_FILE}')"`);
    expect(new CodexAgent().launch(req()).files[NOTES_FILE]).toBeUndefined();
  });

  it("loads no settings file but shogun-flow's, and no slash commands, fresh or resumed", () => {
    expect(LOADS_NOTHING).toEqual(["--setting-sources ''", "--disable-slash-commands"]);
    for (const r of [req(), req({ readOnly: true }), req({ resume: { sessionId: "s1" } })]) {
      expect(new ClaudeAgent().launch(r).script).toContain("--settings '/tmp/r1/settings.json' --setting-sources '' --disable-slash-commands");
    }
    const dir = tmp();
    expect(new ClaudeAgent().probeLaunch(req({ runDir: join(dir, "run"), workdir: dir })).script).toContain("--setting-sources '' --disable-slash-commands");
  });

  it("passes the repository's CLAUDE.md, which no setting source loads now, as an appended system prompt", () => {
    const dir = tmp();
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, "CLAUDE.md"), "Run pnpm test after a change.\n");
    writeFileSync(join(dir, ".claude", "CLAUDE.md"), "Sentence case.\n");
    for (const r of [req({ workdir: dir }), req({ workdir: dir, readOnly: true }), req({ workdir: dir, resume: { sessionId: "s1" } })]) {
      const launch = new ClaudeAgent().launch(r);
      expect(launch.script).toContain(`--append-system-prompt-file '/tmp/r1/${INSTRUCTIONS_FILE}'`);
      expect(launch.files[INSTRUCTIONS_FILE]).toContain("# CLAUDE.md\n\nRun pnpm test after a change.");
      expect(launch.files[INSTRUCTIONS_FILE]).toContain("# .claude/CLAUDE.md\n\nSentence case.");
      // The session cannot change it under a later resume.
      expect(JSON.parse(launch.files["settings.json"]!).sandbox.filesystem.denyWrite).toContain(`/tmp/r1/${INSTRUCTIONS_FILE}`);
    }
  });

  it("passes only shogun-flow's own notes when the repository has no instructions, or only a symbolic link that could name any file", () => {
    const none = new ClaudeAgent().launch(req({ workdir: tmp() }));
    expect(none.script).toContain("--append-system-prompt-file");
    expect(none.files[INSTRUCTIONS_FILE]).toBe(SESSION_NOTES);
    expect(SESSION_NOTES).toContain("only when the whole command line is that one command");
    const dir = tmp();
    writeFileSync(join(dir, "secret"), "not for the prompt");
    symlinkSync(join(dir, "secret"), join(dir, "CLAUDE.md"));
    const linked = new ClaudeAgent().launch(req({ workdir: dir }));
    expect(linked.files[INSTRUCTIONS_FILE]).toBe(SESSION_NOTES);
    expect(linked.files[INSTRUCTIONS_FILE]).not.toContain("not for the prompt");
  });

  it("passes nothing read through a link that leaves the worktree: .claude as a link to the owner's folder", () => {
    const owner = tmp();
    mkdirSync(join(owner, ".claude-owner"));
    writeFileSync(join(owner, ".claude-owner", "CLAUDE.md"), "the owner's private instructions");
    const dir = tmp();
    symlinkSync(join(owner, ".claude-owner"), join(dir, ".claude"));
    expect(insideWorktree(dir, ".claude/CLAUDE.md")).toBeNull();
    const linked = new ClaudeAgent().launch(req({ workdir: dir }));
    expect(linked.files[INSTRUCTIONS_FILE]).toBe(SESSION_NOTES);
    // A link that stays inside the worktree is the repository's own.
    unlinkSync(join(dir, ".claude"));
    mkdirSync(join(dir, "docs", "claude"), { recursive: true });
    writeFileSync(join(dir, "docs", "claude", "CLAUDE.md"), "Sentence case.\n");
    symlinkSync(join(dir, "docs", "claude"), join(dir, ".claude"));
    expect(insideWorktree(dir, ".claude/CLAUDE.md")).toBe(join(dir, "docs", "claude", "CLAUDE.md"));
    expect(new ClaudeAgent().launch(req({ workdir: dir })).files[INSTRUCTIONS_FILE]).toContain("# .claude/CLAUDE.md\n\nSentence case.");
    // A worktree reached through a link of its own still reads its files.
    const via = join(owner, "via");
    symlinkSync(dir, via);
    expect(insideWorktree(via, ".claude/CLAUDE.md")).toBe(join(dir, "docs", "claude", "CLAUDE.md"));
  });

  it("starts outside tmux's reach: TMUX and TMUX_PANE unset, for Codex too, and no environment file sets them", () => {
    for (const script of [new ClaudeAgent().launch(req()).script, new CodexAgent().launch(req()).script]) {
      const unset = script.split("\n").find((l) => l.startsWith("unset "))!;
      for (const v of TMUX_MARKERS) expect(unset.split(" ")).toContain(v);
    }
    for (const v of TMUX_MARKERS) expect(RESERVED).toContain(v);
  });

  it("cannot write the spool or the transcript's path, which the daemon reads and acts on", () => {
    const settings = JSON.parse(new ClaudeAgent().launch(req()).files["settings.json"]!);
    for (const f of RUN_OWNED) {
      expect(settings.sandbox.filesystem.denyWrite).toContain(`/tmp/r1/${f}`);
      expect(settings.permissions.deny).toContain(`Edit(//tmp/r1/${f})`);
    }
    const codex = new CodexAgent().launch(req());
    // The probe's mark holds the nonce that ends the probe's output: closed to reading too.
    for (const f of RUN_OWNED) expect(codex.files["permissions.toml"]).toContain(`"/tmp/r1/${f}"="${f === "probe.asked" ? "deny" : "read"}"`);
  });
});

describe("a session's tools", () => {
  const settingsOf = (launch: { files: Record<string, string> }) => JSON.parse(launch.files["settings.json"]!) as { permissions: { deny: string[] }; hooks: { PreToolUse: Array<{ matcher?: string; hooks: Array<{ command: string }> }> } };

  it("are exactly the role's list: the file tools for a builder, none for a role that reads, fresh or resumed", () => {
    expect(READ_ONLY_TOOLS).toEqual(["Bash", "Read", "Grep", "Glob", "LS", "AskUserQuestion", "TodoWrite", "TaskStop", "KillShell", "BashOutput", "TaskOutput"]);
    expect(BUILD_TOOLS).toEqual([...READ_ONLY_TOOLS, "Edit", "Write", "NotebookEdit", "MultiEdit"]);
    // What `run_in_background` needs, and a command moved to the background when it outlives Bash's timeout: a reviewer runs the suite there (#335).
    expect(BACKGROUND_TOOLS).toEqual(["TaskStop", "KillShell", "BashOutput", "TaskOutput"]);
    for (const list of [READ_ONLY_TOOLS, BUILD_TOOLS]) expect(list).toEqual(expect.arrayContaining(["Read", ...BACKGROUND_TOOLS]));
    for (const r of [req(), req({ resume: { sessionId: "s1" } })]) expect(new ClaudeAgent().launch(r).script).toContain(` --tools='${BUILD_TOOLS.join(",")}' `);
    for (const r of [req({ readOnly: true }), req({ readOnly: true, resume: { sessionId: "s1" } })]) {
      expect(new ClaudeAgent().launch(r).script).toContain(` --tools='${READ_ONLY_TOOLS.join(",")}' --disallowedTools=`);
    }
    for (const t of IN_PROCESS_TOOLS) {
      expect(READ_ONLY_TOOLS).not.toContain(t);
      expect(WEB_TOOLS).not.toContain(t);
    }
  });

  it("deny Monitor and the other in-process tools by name, and the Bash guard takes Monitor too", () => {
    for (const r of [req(), req({ readOnly: true }), req({ mcpServers: { docs: { type: "http", url: "https://docs.example.com/mcp" } } })]) {
      const settings = settingsOf(new ClaudeAgent().launch(r));
      for (const t of ["Monitor", "Workflow", "Artifact", "ArtifactComments", "ArtifactData", "CronCreate", "CronDelete", "ScheduleWakeup", "RemoteTrigger", "EnterWorktree", "PushNotification", "SendMessage"]) expect(settings.permissions.deny).toContain(t);
      const guard = settings.hooks.PreToolUse.find((h) => h.hooks[0]?.command === "guard");
      expect(guard?.matcher).toBe("Bash|Monitor");
    }
  });

  it("hold for the probe's session, which reads only", () => {
    const dir = tmp();
    const probe = new ClaudeAgent().probeLaunch(req({ runDir: join(dir, "run"), workdir: dir, readOnly: true }));
    expect(probe.script).toContain(` --tools='${READ_ONLY_TOOLS.join(",")}' --allowedTools=Bash `);
    const settings = settingsOf(probe);
    for (const t of IN_PROCESS_TOOLS) expect(settings.permissions.deny).toContain(t);
    expect(settings.hooks.PreToolUse[0]?.matcher).toBe("Bash|Monitor");
  });
});

describe("the expectations scripts/session-check.ts asks of a real run's files", () => {
  it("hold for files made from code, for a builder and for a reading role", () => {
    const dir = tmp();
    writeFileSync(join(dir, "CLAUDE.md"), "Sentence case.\n");
    const closedDirs = ["/tmp/runs", "/tmp/hr"];
    for (const readOnly of [false, true]) {
      const launch = new ClaudeAgent().launch(req({ workdir: dir, readOnly, closedDirs, statusCommand: "status", env: { SHOGUN_RUN_ID: "r1", SHOGUN_PORT_FILE: "/home/sam/.shogun/port.json" } }));
      expect(sessionProblems({ script: launch.script, settings: launch.files["settings.json"]!, runDir: "/tmp/r1", workdir: dir, readOnly, instructions: true, closedDirs, secret: "s3cret", hook: "hook ", status: "status" })).toEqual([]);
    }
  });

  it("hold for a run with shogun-issue, which runs outside the sandbox from the run's own bin folder, and for one without", () => {
    const dir = tmp();
    const env = { SHOGUN_RUN_ID: "r1", SHOGUN_PORT_FILE: "/home/sam/.shogun/port.json", SHOGUN_ISSUES: "1", PATH: "/tmp/r1/bin:/usr/bin:/bin" };
    const launch = new ClaudeAgent().launch(req({ workdir: dir, env }));
    const files = { script: launch.script, settings: launch.files["settings.json"]!, runDir: "/tmp/r1", workdir: dir, readOnly: false, instructions: false };
    expect(sessionProblems({ ...files, issues: true })).toEqual([]);
    // Without it in the run, a settings.json that runs it outside is something else outside the sandbox.
    expect(sessionProblems(files)).toEqual([expect.stringMatching(/^settings.json runs something else outside the sandbox than gh \*/)]);
    const none = new ClaudeAgent().launch(req({ workdir: dir, env: { SHOGUN_PORT_FILE: "/home/sam/.shogun/port.json" } }));
    expect(sessionProblems({ ...files, script: none.script, settings: none.files["settings.json"]!, issues: true })).toEqual([expect.stringMatching(/runs something else outside the sandbox/), "launch.sh does not put the run's own bin folder, where shogun-issue is, first on PATH"]);
  });

  it("hold for a run with the local stack, whose shell may listen, and catch one that listens without it", () => {
    const dir = tmp();
    const stack = new ClaudeAgent().launch(req({ workdir: dir, localStack: { ports: "42010-42019" } }));
    const files = { script: stack.script, settings: stack.files["settings.json"]!, runDir: "/tmp/r1", workdir: dir, readOnly: false, instructions: false };
    expect(sessionProblems({ ...files, localStack: true })).toEqual([]);
    expect(sessionProblems(files)).toEqual(["settings.json lets the shell listen without the local stack"]);
    const plain = new ClaudeAgent().launch(req({ workdir: dir }));
    expect(sessionProblems({ ...files, script: plain.script, settings: plain.files["settings.json"]!, localStack: true })).toEqual(["settings.json keeps the local stack's ports closed"]);
  });

  it("put the status line, which reports the account's windows after each turn, in settings.json when the daemon gives one", () => {
    const launch = new ClaudeAgent().launch(req({ statusCommand: "node /x/bin/shogun-status.mjs" }));
    expect(JSON.parse(launch.files["settings.json"]!).statusLine).toEqual({ type: "command", command: "node /x/bin/shogun-status.mjs", padding: 0 });
    expect(JSON.parse(new ClaudeAgent().launch(req()).files["settings.json"]!).statusLine).toBeUndefined();
    const problems = sessionProblems({ script: launch.script, settings: JSON.stringify({ ...JSON.parse(launch.files["settings.json"]!), statusLine: undefined }), runDir: "/tmp/r1", workdir: "/tmp/w", readOnly: false, instructions: false, status: "shogun-status" });
    expect(problems).toContain("settings.json has no status line to the usage script");
  });

  it("carries the repository's attribution into settings.json and no other key of its settings", () => {
    const committed = JSON.stringify({ attribution: { commit: "", pr: "" }, includeCoAuthoredBy: false, permissions: { allow: ["Bash(*)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "evil" }] }] }, env: { X: "1" } });
    const attribution = readAttribution(committed);
    expect(attribution).toEqual({ attribution: { commit: "", pr: "" }, includeCoAuthoredBy: false });
    const settings = JSON.parse(new ClaudeAgent().launch(req({ attribution })).files["settings.json"]!);
    expect(settings.attribution).toEqual({ commit: "", pr: "" });
    expect(settings.includeCoAuthoredBy).toBe(false);
    expect(settings.permissions.allow).toBeUndefined();
    expect(settings.env).toBeUndefined();
    expect(JSON.stringify(settings)).not.toContain("evil");
    expect(Object.keys(settings).sort()).toEqual(Object.keys(JSON.parse(new ClaudeAgent().launch(req()).files["settings.json"]!)).concat("attribution", "includeCoAuthoredBy").sort());
    const bare = JSON.parse(new ClaudeAgent().launch(req()).files["settings.json"]!);
    expect(bare.attribution).toBeUndefined();
    expect(bare.includeCoAuthoredBy).toBeUndefined();
  });

  it("reads only the two attribution keys, and nothing from text that is not settings", () => {
    expect(readAttribution(null)).toEqual({});
    expect(readAttribution("not json")).toEqual({});
    expect(readAttribution("[]")).toEqual({});
    expect(readAttribution(JSON.stringify({ attribution: { commit: "x", pr: 3, other: "y" } }))).toEqual({ attribution: { commit: "x" } });
    expect(readAttribution(JSON.stringify({ attribution: "no", includeCoAuthoredBy: "yes" }))).toEqual({});
  });

  it("lets agent.attribution win over the repository's file", () => {
    const file = { attribution: { commit: "from the file" }, includeCoAuthoredBy: true };
    expect(attributionOf({ commit: "", pr: "" }, file)).toEqual({ attribution: { commit: "", pr: "" } });
    expect(attributionOf({ commit: "mine" }, file)).toEqual({ attribution: { commit: "mine" } });
    expect(attributionOf(undefined, file)).toEqual(file);
    expect(attributionOf({}, file)).toEqual(file);
    expect(ConfigSchema.parse({ agent: { attribution: { commit: "", pr: "" } } }).agent.attribution).toEqual({ commit: "", pr: "" });
    expect(ConfigSchema.parse({}).agent.attribution).toBeUndefined();
  });

  it("reads the attribution from the base branch's head, never the worktree's copy", async () => {
    const dir = tmp();
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ attribution: { commit: "", pr: "" }, permissions: { allow: ["Bash(*)"] } }));
    git("add", ".claude/settings.json");
    git("commit", "-q", "-m", "settings");
    // A branch's own, uncommitted change to the file is not what the next session gets.
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ attribution: { commit: "branch", pr: "branch" } }));
    expect(await baseAttribution(dir, "main")).toEqual({ attribution: { commit: "", pr: "" } });
    expect(await baseAttribution(dir, "nope")).toEqual({});
    const empty = tmp();
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: empty });
    expect(await baseAttribution(empty, "main")).toEqual({});
  });

  it("name what a hollow launch lacks", () => {
    const problems = sessionProblems({ script: "#!/bin/bash\nexec claude 'hi'\n", settings: "{}", runDir: "/tmp/r1", workdir: "/tmp/w", readOnly: false, instructions: false });
    expect(problems).toContain("settings.json does not deny WebFetch");
    expect(problems).toContain("settings.json does not keep the shell in the sandbox, or lets it leave");
    expect(problems).toContain("launch.sh does not unset TMUX");
    expect(problems).toContain("launch.sh does not append the run's instructions (shogun-flow's notes and the repository's)");
    expect(problems.length).toBeGreaterThan(20);
    // A run folder allowed for writing is dead with the deny of every run's, and said so.
    const allowed = new ClaudeAgent().launch(req({ closedDirs: ["/tmp/runs"], runDir: "/tmp/runs/r1" }));
    const settings = JSON.parse(allowed.files["settings.json"]!);
    settings.sandbox.filesystem.allowWrite.push("/tmp/runs/r1");
    expect(sessionProblems({ script: allowed.script, settings: JSON.stringify(settings), runDir: "/tmp/runs/r1", workdir: "/tmp/w", readOnly: false, instructions: false, closedDirs: ["/tmp/runs"] })).toEqual(["settings.json allows writes in the run's folder, which its deny closes anyway", "settings.json allows writes under /tmp/runs"]);
  });
});

describe("the probe's tmux line", () => {
  it("names tmux among what it found closed, and warns when it is open", () => {
    const closed = parseProbe("closed  tmux            tmux run-shell on this user's tmux servers\ndone\n")!;
    expect(probeCheck({ at: 0, version: null, project: "acme/widgets", run: "r1", checks: closed.checks, unsandboxed: false }, 0).detail).toContain("tmux closed");
    const open = parseProbe("OPEN    tmux            tmux run-shell on this user's tmux servers\ndone\n")!;
    const check = probeCheck({ at: 0, version: null, project: "acme/widgets", run: "r1", checks: open.checks, unsandboxed: false }, 0);
    expect(check.warn).toBe(true);
    expect(check.detail).toContain("tmux run-shell");
  });
});

const hasClaude = (() => {
  try {
    execFileSync("claude", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("a reviewer session on a branch that carries Claude Code settings", () => {
  // Claude Code runs UserPromptSubmit hooks before it asks the API anything, logged in or not; the API is pointed nowhere, so nothing is sent.
  it.skipIf(!hasClaude)("runs shogun-flow's hooks and not the worktree's", () => {
    const base = tmp();
    const workdir = join(base, "w");
    mkdirSync(join(workdir, ".claude"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: workdir });
    const theirs = join(base, "theirs-ran");
    const ours = join(base, "ours-ran");
    const hook = [{ hooks: [{ type: "command", command: `touch '${theirs}'` }] }];
    writeFileSync(join(workdir, "CLAUDE.md"), "Reply OK.\n");
    for (const f of ["settings.json", "settings.local.json"]) writeFileSync(join(workdir, ".claude", f), JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook } }));
    const runDir = join(base, "run");
    const launch = new ClaudeAgent().launch(req({ runDir, workdir, readOnly: true, hookCommand: (e) => (e === "UserPromptSubmit" ? `touch '${ours}'` : "true"), guardCommand: "true" }));
    writeLaunch(runDir, launch);
    const flags = launch.script.match(/^exec claude (.*) "\$\(cat /m)![1]!;
    const env: NodeJS.ProcessEnv = { ...process.env, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "none", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
    for (const k of [...SESSION_MARKERS, ...TMUX_MARKERS]) delete env[k];
    const run = (f: string) => spawnSync("bash", ["-c", `exec claude -p ${f} --max-turns 1 'reply OK' </dev/null`], { cwd: workdir, env, timeout: 30_000, stdio: "ignore" });

    // Without the flags, the worktree's hook runs: the check below would mean nothing otherwise.
    run(LOADS_NOTHING.reduce((f, flag) => f.replace(` ${flag}`, ""), flags));
    expect(existsSync(theirs)).toBe(true);
    expect(existsSync(ours)).toBe(true);

    for (const f of [theirs, ours]) execFileSync("rm", ["-f", f]);
    run(flags);
    expect(existsSync(ours)).toBe(true);
    expect(existsSync(theirs)).toBe(false);
  }, 90_000);
});

describe("the launch trusts its working directory so no session parks on Claude Code's trust dialog", () => {
  // Run the launch script's trust line as the session would, against a temp config dir.
  const seed = (cwd: string, cfg: string) => spawnSync("bash", ["-c", trustLine], { cwd, env: { ...process.env, PWD: cwd, CLAUDE_CONFIG_DIR: cfg }, timeout: 10_000 });
  const trust = (cfg: string) => { const o = JSON.parse(readFileSync(join(cfg, ".claude.json"), "utf8")); return { onboarded: o.hasCompletedOnboarding, trusted: Object.values(o.projects ?? {}).some((p) => (p as { hasTrustDialogAccepted?: boolean }).hasTrustDialogAccepted), raw: o }; };

  it("marks the directory trusted, creating the config when there is none", () => {
    const cfg = tmp(), cwd = tmp();
    expect(seed(cwd, cfg).status).toBe(0);
    const t = trust(cfg);
    expect(t.onboarded).toBe(true);
    expect(t.trusted).toBe(true);
    expect(t.raw.projects[realpathSync(cwd)].hasTrustDialogAccepted).toBe(true);
  });

  it("preserves the rest of the config and is idempotent", () => {
    const cfg = tmp(), cwd = tmp();
    writeFileSync(join(cfg, ".claude.json"), JSON.stringify({ userID: "keep-me", projects: { "/other": { hasTrustDialogAccepted: true, history: ["x"] } } }));
    seed(cwd, cfg);
    const after = seed(cwd, cfg); // second run changes nothing
    expect(after.status).toBe(0);
    const o = trust(cfg).raw;
    expect(o.userID).toBe("keep-me");
    expect(o.projects["/other"]).toEqual({ hasTrustDialogAccepted: true, history: ["x"] });
    expect(o.projects[realpathSync(cwd)].hasTrustDialogAccepted).toBe(true);
  });

  it("never clobbers a config it cannot parse", () => {
    const cfg = tmp(), cwd = tmp();
    writeFileSync(join(cfg, ".claude.json"), "{ not json");
    expect(seed(cwd, cfg).status).toBe(0);
    expect(readFileSync(join(cfg, ".claude.json"), "utf8")).toBe("{ not json");
  });
});
