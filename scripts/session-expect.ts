// What a Claude Code session's files must say, as one list of problems: empty when every expectation
// holds. The same list is asked of files made from code (test/session-loads.test.ts) and of the files
// a real run writes (scripts/session-check.ts), so what the tests prove is proven of what runs.
import { BUILD_TOOLS, GUARDED, IN_PROCESS_TOOLS, INSTRUCTIONS_FILE, ISSUE_UNSANDBOXED, LOADS_NOTHING, LOOPBACK, MCP_DENY, MCP_FILE, READ_ONLY_TOOLS, READ_TOOLS, RUN_OWNED, SESSION_MARKERS, TMUX_MARKERS, UNSANDBOXED, WEB_TOOLS } from "../src/adapters/claude.ts";
import { SECRET_FILE } from "../src/core/rundir.ts";

/** A run's files and what they were made for. */
export interface SessionFiles {
  /** `launch.sh`. */
  script: string;
  /** `settings.json`, as written. */
  settings: string;
  runDir: string;
  workdir: string;
  readOnly: boolean;
  /** The repository has a CLAUDE.md, so the run's `instructions.md` carries it after shogun-flow's own notes (every run has the file). */
  instructions: boolean;
  /** Every run's folder (`closedDirs`), closed to the session. */
  closedDirs?: string[];
  /** The run's secret, which no file but `secret` may hold. */
  secret?: string;
  /** A word every hook command carries: the forwarder's script. */
  hook?: string;
  /** A word the status line's command carries: the script that reports the account's windows. Without it, no status line is expected. */
  status?: string;
  /** The run has `shogun-issue`: its wrapper in the run's `bin/`, first on the session's PATH, and run outside the sandbox. */
  issues?: boolean;
  /** The run has the project's local stack: its shell may bind and reach local ports, and still nothing on this machine through the proxy. */
  localStack?: boolean;
}

type Hook = { matcher?: string; hooks: Array<{ command: string }> };
type Settings = {
  permissions?: { deny?: string[] };
  statusLine?: { type?: string; command?: string };
  sandbox?: { enabled?: boolean; failIfUnavailable?: boolean; allowUnsandboxedCommands?: boolean; excludedCommands?: string[]; filesystem?: { allowWrite?: string[]; denyWrite?: string[]; denyRead?: string[] }; network?: { deniedDomains?: string[]; strictAllowlist?: boolean; allowLocalBinding?: boolean } };
  hooks?: Record<string, Hook[]>;
};

/** The hook events a run's session reports through. */
export const REPORTED_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"];

const FILE_TOOLS = BUILD_TOOLS.filter((t) => !READ_ONLY_TOOLS.includes(t));
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Why a session's files fall short of what the tests say of them; none when they do not. */
export function sessionProblems(f: SessionFiles): string[] {
  const problems: string[] = [];
  const must = (ok: boolean, what: string) => {
    if (!ok) problems.push(what);
  };
  const rule = (p: string) => (p.startsWith("/") ? `/${p}` : p);

  // The launch script.
  const script = f.script;
  const exec = script.split("\n").find((l) => l.startsWith("exec claude ")) ?? "";
  must(exec !== "", "launch.sh has no exec claude line");
  must(exec.includes(`--settings ${shq(`${f.runDir}/settings.json`)} ${LOADS_NOTHING.join(" ")}`), `launch.sh does not pass the run's settings.json with ${LOADS_NOTHING.join(" ")}`);
  must(exec.includes(` --tools=${shq((f.readOnly ? READ_ONLY_TOOLS : BUILD_TOOLS).join(","))} `), `launch.sh does not give exactly the ${f.readOnly ? "reading" : "building"} role's tools`);
  must(!f.readOnly || exec.includes(`--disallowedTools=${shq(FILE_TOOLS.join(","))}`), "launch.sh of a reading role does not disallow the file tools");
  must(exec.includes(`--strict-mcp-config --mcp-config=${shq(`${f.runDir}/${MCP_FILE}`)}`), "launch.sh does not pin the MCP servers to the run's own file");
  must(/--permission-mode (bypassPermissions|acceptEdits)/.test(exec), "launch.sh names no permission mode");
  must(exec.includes(`--append-system-prompt-file ${shq(`${f.runDir}/${INSTRUCTIONS_FILE}`)}`), "launch.sh does not append the run's instructions (shogun-flow's notes and the repository's)");
  const unset = script.split("\n").find((l) => l.startsWith("unset "))?.split(" ") ?? [];
  for (const v of [...SESSION_MARKERS, ...TMUX_MARKERS]) must(unset.includes(v), `launch.sh does not unset ${v}`);
  must(script.includes(`cd ${shq(f.workdir)} ||`), "launch.sh does not go into the worktree before the session starts");
  must(!script.includes("SHOGUN_HOOK_SECRET") && (!f.secret || !script.includes(f.secret)), "launch.sh carries the run's secret");
  must(!f.secret || !f.settings.includes(f.secret), "settings.json carries the run's secret");

  // The settings.
  let s: Settings;
  try {
    s = JSON.parse(f.settings) as Settings;
  } catch {
    return [...problems, "settings.json is not JSON"];
  }
  const deny = s.permissions?.deny ?? [];
  for (const t of [...WEB_TOOLS, ...IN_PROCESS_TOOLS, MCP_DENY, ...(f.readOnly ? FILE_TOOLS : [])]) must(deny.includes(t), `settings.json does not deny ${t}`);
  must(deny.includes(`Read(${rule(`${f.runDir}/${SECRET_FILE}`)})`), "settings.json lets Read open the run's secret");
  // An Edit rule covers every tool that edits a file; Claude Code matches no Write(path) rule, so one would only mislead.
  for (const own of [...RUN_OWNED, "settings.json", "launch.sh"]) must(deny.includes(`Edit(${rule(`${f.runDir}/${own}`)})`), `settings.json lets Edit change the run's ${own}`);
  must(!deny.some((d) => d.startsWith("Write(")), "settings.json denies a Write(path), which Claude Code never matches");
  must(new Set(deny).size === deny.length, "settings.json denies something twice");

  const sb = s.sandbox ?? {};
  must(sb.enabled === true && sb.failIfUnavailable === true && sb.allowUnsandboxedCommands === false, "settings.json does not keep the shell in the sandbox, or lets it leave");
  const outside = [...UNSANDBOXED, ...(f.issues ? ISSUE_UNSANDBOXED : [])];
  must(JSON.stringify(sb.excludedCommands) === JSON.stringify(outside), `settings.json runs something else outside the sandbox than ${outside.join(", ")}`);
  must(!f.issues || script.includes(`PATH='${f.runDir}/bin:`), "launch.sh does not put the run's own bin folder, where shogun-issue is, first on PATH");
  const fs = sb.filesystem ?? {};
  const allow = fs.allowWrite ?? [];
  must(!allow.includes(f.runDir), "settings.json allows writes in the run's folder, which its deny closes anyway");
  for (const d of f.closedDirs ?? []) {
    must(!allow.some((p) => p === d || p.startsWith(`${d}/`)), `settings.json allows writes under ${d}`);
    must((fs.denyWrite ?? []).includes(`${d}/**`) && (fs.denyRead ?? []).includes(`${d}/**`), `settings.json leaves ${d} open`);
  }
  for (const own of [...RUN_OWNED, "settings.json", "launch.sh", SECRET_FILE]) must((fs.denyWrite ?? []).includes(`${f.runDir}/${own}`), `settings.json leaves the run's ${own} writable`);
  for (const p of [`${f.runDir}/${SECRET_FILE}`, "~/.ssh/**", "~/.config/gh/**", "~/.shogun/**"]) must((fs.denyRead ?? []).includes(p), `settings.json leaves ${p} readable`);
  const net = sb.network ?? {};
  for (const h of LOOPBACK) must((net.deniedDomains ?? []).includes(h), `settings.json lets the shell reach ${h}`);
  must(net.strictAllowlist === true, "settings.json leaves the network open");
  must(net.allowLocalBinding === !!f.localStack, f.localStack ? "settings.json keeps the local stack's ports closed" : "settings.json lets the shell listen without the local stack");

  // The hooks: every event to the forwarder, the guard on Bash and Monitor, the file guards.
  const hooks = s.hooks ?? {};
  for (const e of REPORTED_EVENTS) {
    const commands = (hooks[e] ?? []).flatMap((h) => h.hooks.map((x) => x.command));
    must(commands.length > 0 && (!f.hook || commands.some((c) => c.includes(f.hook!))), `settings.json has no ${e} hook to the forwarder`);
  }
  const pre = hooks.PreToolUse ?? [];
  must(pre.some((h) => h.matcher === GUARDED), `settings.json has no guard on ${GUARDED}`);
  must(pre.some((h) => h.matcher === READ_TOOLS.join("|") && h.hooks[0]?.command.includes("--secrets")), "settings.json has no guard on the tools that read");
  must(f.readOnly || pre.some((h) => h.matcher === FILE_TOOLS.join("|") && h.hooks[0]?.command.includes("--files")), "settings.json has no guard on the file tools");
  // The status line: the account's windows reported after each turn.
  if (f.status) must(s.statusLine?.type === "command" && !!s.statusLine.command?.includes(f.status), "settings.json has no status line to the usage script");
  return problems;
}
