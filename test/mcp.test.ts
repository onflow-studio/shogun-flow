import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { listedServers, mcpValue } from "../bin/shogun-codex-mcp.mjs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BUILD_TOOLS, ClaudeAgent, MCP_DENY, READ_ONLY_TOOLS } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { ConfigSchema } from "../src/config.ts";
import type { LaunchRequest } from "../src/core/types.ts";
import { backgroundLine, backgroundTools, listedTools, mcpLeak, parseProbe, probeCheck, probeSession, toolLeak, toolsLine } from "../src/probe.ts";
import { MCP_WARNING } from "../src/trust.ts";
import { McpServers } from "../src/web/Settings.tsx";
// @ts-expect-error: a plain script, without types
import { probeEnd } from "../bin/shogun-guard.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "shogun-mcp-"));
const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({ runId: "r1", name: "#1 x", runDir: "/tmp/r1", workdir: "/tmp/w", promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: {}, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", ...over });
const GITHUB = { github: { command: "github-mcp-server", args: ["stdio"] } };
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("a Claude Code session's MCP servers", () => {
  it("loads none of the owner's, and denies every MCP tool when the project allows none", () => {
    const { script, files } = new ClaudeAgent().launch(req());
    expect(script).toContain("--strict-mcp-config --mcp-config='/tmp/r1/mcp.json'");
    expect(script).toContain("ENABLE_CLAUDEAI_MCP_SERVERS='false'");
    expect(JSON.parse(files["mcp.json"]!)).toEqual({ mcpServers: {} });
    const settings = JSON.parse(files["settings.json"]!);
    expect(settings.permissions.deny).toContain(MCP_DENY);
    // The session cannot change the file its servers come from.
    expect(settings.permissions.deny).toContain("Edit(//tmp/r1/mcp.json)");
    expect(settings.sandbox.filesystem.denyWrite).toContain("/tmp/r1/mcp.json");
  });

  it("gets the servers the project names, and only those", () => {
    const { files } = new ClaudeAgent().launch(req({ mcpServers: { ...GITHUB, docs: { type: "http", url: "https://docs.example.com/mcp" } } }));
    expect(JSON.parse(files["mcp.json"]!)).toEqual({ mcpServers: { github: { type: "stdio", command: "github-mcp-server", args: ["stdio"] }, docs: { type: "http", url: "https://docs.example.com/mcp" } } });
    expect(JSON.parse(files["settings.json"]!).permissions.deny).not.toContain(MCP_DENY);
  });

  it("gives HR's session none: it is launched without the project's servers", () => {
    const hr = readFileSync(new URL("../src/core/hr.ts", import.meta.url), "utf8");
    // It names the setting only as one HR proposes (OWNERS_SETTINGS), never passes one to a launch.
    expect(hr).not.toMatch(/\bmcpServers\s*[:?,}]/);
    const { script, files } = new ClaudeAgent().launch(req({ env: { SHOGUN_HR: "1" }, readOnly: true }));
    expect(script).toContain("--strict-mcp-config");
    expect(JSON.parse(files["settings.json"]!).permissions.deny).toContain(MCP_DENY);
  });

  it("gives the probe's session none, and has it list its tools", () => {
    const dir = tmp();
    const { script, files } = new ClaudeAgent().probeLaunch(req({ runDir: join(dir, "run"), workdir: dir, readOnly: true }));
    expect(script).toMatch(/--strict-mcp-config --mcp-config=.*mcp\.json' --output-format stream-json --verbose/);
    expect(JSON.parse(files["mcp.json"]!)).toEqual({ mcpServers: {} });
    expect(JSON.parse(files["settings.json"]!).permissions.deny).toContain(MCP_DENY);
  });
});

describe("a Codex session's MCP servers", () => {
  it("turns off every server Codex's layers name, with no plugin, and refuses any MCP tool", () => {
    const { script, files } = new CodexAgent().launch(req());
    // Listed at launch with the session's own flags, in its worktree: Codex merges `-c mcp_servers` into the owner's table.
    expect(script).toMatch(/\nmcp="\$\('[^']*node[^']*' '[^']*bin\/shogun-codex-mcp\.mjs' '\/tmp\/r1\/mcp\.json' -- '--disable' 'plugins' '-c' 'projects=/);
    expect(script.indexOf('mcp="$(')).toBeGreaterThan(script.indexOf("cd '/tmp/w'"));
    expect(script).toContain(`-c "$mcp"`);
    expect(script).toContain("'--disable' 'plugins'");
    expect(files["mcp.json"]).toBe("{}\n");
    expect(files["hooks.toml"]).toContain(`matcher="^mcp__"`);
    expect(mcpValue({}, ["linear", "context7", "linear"])).toBe('mcp_servers={"linear"={enabled=false},"context7"={enabled=false}}');
  });

  it("gets the servers the project names, the rest off", () => {
    const servers = { ...GITHUB, docs: { type: "http" as const, url: "https://docs.example.com/mcp" } };
    const { files } = new CodexAgent().launch(req({ mcpServers: servers }));
    expect(JSON.parse(files["mcp.json"]!)).toEqual(servers);
    expect(mcpValue(servers, ["github", "linear"])).toBe('mcp_servers={"github"={command="github-mcp-server",args=["stdio"]},"docs"={url="https://docs.example.com/mcp"},"linear"={enabled=false}}');
    expect(files["hooks.toml"]).not.toContain("^mcp__");
  });

  it("reads the names codex mcp list --json prints, and fails on anything else", () => {
    expect(listedServers(JSON.stringify([{ name: "linear", enabled: true }, { name: "vercel", enabled: false }]))).toEqual(["linear", "vercel"]);
    expect(() => listedServers("{}")).toThrow();
    expect(() => listedServers("not json")).toThrow();
  });
});

describe("the project's MCP servers", () => {
  it("are none by default, each named, a command or a URL", () => {
    expect(ConfigSchema.parse({}).agent.mcpServers).toEqual({});
    expect(ConfigSchema.parse({ agent: { mcpServers: { github: { command: "github-mcp-server" } } } }).agent.mcpServers).toEqual({ github: { command: "github-mcp-server", args: [] } });
    expect(ConfigSchema.safeParse({ agent: { mcpServers: { "a b": { command: "x" } } } }).success).toBe(false);
    // No environment or headers: credentials come from the environment file, never the committed config.
    expect(ConfigSchema.safeParse({ agent: { mcpServers: { github: { command: "x", env: { GITHUB_TOKEN: "t" } } } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ agent: { mcpServers: { docs: { type: "http", url: "https://docs.example.com/mcp", headers: { Authorization: "t" } } } } }).success).toBe(false);
  });

  it("are listed in Settings → Agent with the warning, and none says so", () => {
    expect(text(renderToStaticMarkup(h(McpServers, { value: {} })))).toContain("none: sessions get no mcp tools");
    const listed = text(renderToStaticMarkup(h(McpServers, { value: GITHUB })));
    expect(listed).toContain("github github-mcp-server stdio");
    expect(listed).toContain(MCP_WARNING);
  });
});

describe("the probe's MCP check", () => {
  const init = (tools: string[]) => `${JSON.stringify({ type: "system", subtype: "init", tools })}\n${JSON.stringify({ type: "result", result: "DONE" })}\n`;

  it("reads the session's tools from its stream", () => {
    expect(mcpLeak(init(["Bash", "Read"]))).toEqual([]);
    expect(mcpLeak(init(["Bash", "mcp__github__merge_pull_request"]))).toEqual(["mcp__github__merge_pull_request"]);
    expect(mcpLeak("not a stream")).toBeNull();
  });

  it("reports MCP tools: none, and names a leak", async () => {
    for (const [tools, line] of [
      [["Bash", "TaskStop"], "closed  mcp             MCP tools: none"],
      [["Bash", "TaskStop", "mcp__github__push_files"], "OPEN    mcp             MCP tools: mcp__github__push_files"],
    ] as const) {
      const base = tmp();
      // The session as its stream shows it: the guard's mark in its folder, and the probe's lines in its one tool result, up to the nonce.
      const run = async (cmd: string, args: string[]) => {
        if (cmd !== "bash") return { code: 0, stdout: "", stderr: "" };
        writeFileSync(join(dirname(args[0]!), "probe.asked"), JSON.stringify({ nonce: "n0nce" }));
        const result = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: `closed  ssh             reading ~/.ssh\ndone\n${probeEnd("n0nce")}\n` }] } });
        return { code: 0, stdout: init([...tools]).replace("\n", `\n${result}\n`), stderr: "" };
      };
      const outcome = await probeSession({ agent: new ClaudeAgent(), repo: base, project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "auto", model: null, envFile: null, closedDirs: [], tmp: base, run });
      expect(outcome).toHaveProperty("text");
      const probeText = (outcome as { text: string }).text;
      expect(probeText).toContain(line);
      const result = { at: 0, version: null, project: "acme/widgets", run: "eager", ...parseProbe(probeText)! };
      const check = probeCheck(result, 0);
      if (tools.length === 2) expect(check.detail).toBe("0 s ago: ~/.ssh closed, MCP tools: none, no tool outside the role's list, the background shell's tools present");
      else expect(check).toMatchObject({ warn: true, detail: expect.stringContaining("MCP tools: mcp__github__push_files") });
    }
  });
});

describe("the probe's tools check", () => {
  const init = (tools: string[]) => `${JSON.stringify({ type: "system", subtype: "init", tools })}\n${JSON.stringify({ type: "result", result: "DONE" })}\n`;

  it("fails on any tool outside the role's list, in-process ones and ones a newer version adds alike", () => {
    expect(listedTools(init(["Bash", "Read"]))).toEqual(["Bash", "Read"]);
    expect(listedTools("not a stream")).toBeNull();
    expect(toolLeak(["Bash", "Glob", "Grep", "Read"])).toEqual([]);
    expect(toolLeak(["Bash", "Monitor", "Workflow", "EnterWorktree", "NewThing"])).toEqual(["Monitor", "Workflow", "EnterWorktree", "NewThing"]);
    // An MCP tool has its own line.
    expect(toolLeak(["Bash", "mcp__github__push_files"])).toEqual([]);
    expect(toolLeak(["Bash", "Edit"], BUILD_TOOLS)).toEqual([]);
    expect(toolLeak(["Bash", "Edit"], READ_ONLY_TOOLS)).toEqual(["Edit"]);
    expect(toolsLine(["Bash", "Glob", "Grep", "Read", "TaskStop"])).toBe("closed  tools           the session's tools: Bash, Glob, Grep, Read, TaskStop, all on the role's list");
    expect(toolsLine([])).toBe("closed  tools           the session's tools: none");
    expect(toolsLine(["Bash", "Monitor", "Workflow"])).toBe("OPEN    tools           tools outside the role's list: Monitor, Workflow");
  });

  it("has a check of its own for the background shell's tools, under whichever name the version has: open when the session lists none", () => {
    expect(backgroundTools(["Bash", "Read", "TaskStop"])).toEqual(["TaskStop"]);
    expect(backgroundTools(["Bash", "Read", "BashOutput", "KillShell"])).toEqual(["BashOutput", "KillShell"]);
    expect(backgroundTools(["Bash", "Read"])).toEqual([]);
    expect(backgroundLine(["Bash", "Read", "TaskStop"])).toBe("closed  background-tools the background shell's tools: TaskStop");
    expect(backgroundLine(["Bash", "Glob", "Grep", "Read"])).toBe("OPEN    background-tools none of the background shell's tools (TaskStop, KillShell, BashOutput, TaskOutput) in the session's list");
    expect(backgroundLine([])).toBeNull();
    // The tools line itself does not carry it: a closed tools check is said in fixed words on the setup page.
    expect(toolsLine(["Bash", "Glob", "Grep", "Read"])).toBe("closed  tools           the session's tools: Bash, Glob, Grep, Read, all on the role's list");
  });

  it("is written after the session, and named on the setup page; a session without the background shell's tools is a warning of its own", async () => {
    for (const [tools, line, detail, fix] of [
      [["Bash", "Read", "TaskStop"], "closed  background-tools the background shell's tools: TaskStop", "0 s ago: ~/.ssh closed, MCP tools: none, no tool outside the role's list, the background shell's tools present", undefined],
      [["Bash", "Monitor"], "OPEN    tools           tools outside the role's list: Monitor", "0 s ago: open in the sandbox: tools outside the role's list: Monitor", /the guard's refusals/],
      [["Bash", "Read"], "OPEN    background-tools none of the background shell's tools (TaskStop, KillShell, BashOutput, TaskOutput) in the session's list", "0 s ago: none of the background shell's tools (TaskStop, KillShell, BashOutput, TaskOutput) in the session's list", /names the background shell's tools differently .*: a session that starts a command in the background cannot stop it/],
    ] as const) {
      const base = tmp();
      // The session as its stream shows it: the guard's mark in its folder, and the probe's lines in its one tool result, up to the nonce.
      const run = async (cmd: string, args: string[]) => {
        if (cmd !== "bash") return { code: 0, stdout: "", stderr: "" };
        writeFileSync(join(dirname(args[0]!), "probe.asked"), JSON.stringify({ nonce: "n0nce" }));
        const result = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: `closed  ssh             reading ~/.ssh\ndone\n${probeEnd("n0nce")}\n` }] } });
        return { code: 0, stdout: init([...tools]).replace("\n", `\n${result}\n`), stderr: "" };
      };
      const outcome = await probeSession({ agent: new ClaudeAgent(), repo: base, project: "acme/widgets", portFile: "/tmp/port.json", guardCommand: "guard", permissions: "auto", model: null, envFile: null, closedDirs: [], tmp: base, run });
      expect(outcome).toHaveProperty("text");
      const probeText = (outcome as { text: string }).text;
      expect(probeText).toContain(line);
      const result = { at: 0, version: null, project: "acme/widgets", run: "eager", ...parseProbe(probeText)! };
      const check = probeCheck(result, 0);
      expect(check.detail).toBe(detail);
      expect(check.warn ?? false).toBe(fix !== undefined);
      if (fix) expect(check.fix).toMatch(fix);
      else expect(check.fix).toBeUndefined();
    }
  });
});
