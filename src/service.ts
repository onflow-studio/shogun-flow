// Keeping the daemon running: a launchd agent (macOS) or a systemd user unit (Linux) that runs
// `shogun-flow start --no-open` at login and again after a crash. Its output goes to the daemon's own
// log, `~/.shogun/daemon.log` (`homePaths().log`, the one file every path names), so a crash lands
// next to what the daemon wrote. A clean exit (`shogun-flow stop`) stays stopped until the next
// login. Agent sessions live in tmux outside the daemon, so stopping or restarting the service never
// stops a run.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { homeDir, homePaths } from "./home.ts";
import { PKG_ROOT } from "./paths.ts";

export const LABEL = "studio.onflow.shogun-flow";
export const UNIT = "shogun-flow.service";

export type ServiceKind = "launchd" | "systemd";

/** Runs a command; resolves with its exit code and output, never rejects on a failing one. */
export type ServiceRun = (cmd: string, args: string[]) => Promise<{ code: number; out: string }>;

export const run: ServiceRun = (cmd, args) =>
  new Promise((done) => {
    execFile(cmd, args, { timeout: 15_000 }, (e, stdout, stderr) => {
      const code = e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : 127) : 0;
      done({ code, out: `${stdout}${stderr}`.trim() });
    });
  });

export interface ServiceEnv {
  platform: NodeJS.Platform;
  /** The user's home directory. */
  userHome: string;
  /** shogun-flow's home, `~/.shogun/` or `$SHOGUN_HOME`. */
  shogunHome: string;
  /** Set when `$SHOGUN_HOME` is, so the service serves the same home. */
  shogunHomeEnv?: string;
  xdgConfigHome?: string;
  uid: number;
  /** The node that runs the daemon, and the CLI it runs. */
  node: string;
  cli: string;
  /** The PATH the daemon gets: login agents start with a bare one, and runs need git, gh, tmux and the agent's CLI. */
  path: string;
  /** The daemon's locale: a login agent starts with none, and tmux without a UTF-8 one mangles what it prints (`_` for a tab, for any non-ASCII letter). */
  lang?: string;
}

export function serviceEnv(env: NodeJS.ProcessEnv = process.env): ServiceEnv {
  const built = join(PKG_ROOT, "dist", "cli.js");
  return {
    platform: process.platform,
    userHome: homedir(),
    shogunHome: homeDir(env),
    shogunHomeEnv: env.SHOGUN_HOME || undefined,
    xdgConfigHome: env.XDG_CONFIG_HOME || undefined,
    uid: process.getuid?.() ?? 0,
    node: process.execPath,
    cli: existsSync(built) ? realpathSync(built) : built,
    path: env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    lang: utf8Lang(env),
  };
}

/** The shell's locale when it is a UTF-8 one, else `en_US.UTF-8`. */
export function utf8Lang(env: NodeJS.ProcessEnv): string {
  const lang = env.LC_ALL || env.LC_CTYPE || env.LANG;
  return lang && /utf-?8/i.test(lang) ? lang : "en_US.UTF-8";
}

export function serviceKind(platform: NodeJS.Platform): ServiceKind | null {
  return platform === "darwin" ? "launchd" : platform === "linux" ? "systemd" : null;
}

export function serviceFile(e: ServiceEnv): string | null {
  const kind = serviceKind(e.platform);
  if (kind === "launchd") return join(e.userHome, "Library", "LaunchAgents", `${LABEL}.plist`);
  if (kind === "systemd") return join(e.xdgConfigHome ?? join(e.userHome, ".config"), "systemd", "user", UNIT);
  return null;
}

/** The daemon's log: the file the daemon writes, which the service's output is pointed at too. */
export function logFile(e: ServiceEnv): string {
  return homePaths(e.shogunHome).log;
}

/** Set in a daemon the service starts: its start line goes to the log alone, not to the output that lands in the same file. */
export const SERVICE_ENV = "SHOGUN_SERVICE";

function environment(e: ServiceEnv): Array<[string, string]> {
  return [["PATH", e.path], ["LANG", e.lang ?? "en_US.UTF-8"], [SERVICE_ENV, "1"], ...(e.shogunHomeEnv ? ([["SHOGUN_HOME", e.shogunHomeEnv]] as Array<[string, string]>) : [])];
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The launchd agent: at load (login), and again after an exit that was not clean. */
export function launchdPlist(e: ServiceEnv): string {
  const str = (s: string) => `<string>${xml(s)}</string>`;
  const log = logFile(e);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${[e.node, e.cli, "start", "--no-open"].map(str).join("\n    ")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environment(e)
  .map(([k, v]) => `    <key>${xml(k)}</key>\n    ${str(v)}`)
  .join("\n")}
  </dict>
  <key>WorkingDirectory</key>
  ${str(e.userHome)}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  ${str(log)}
  <key>StandardErrorPath</key>
  ${str(log)}
</dict>
</plist>
`;
}

/** systemd takes `%` as a specifier and `"`, `\` inside quotes as escapes. */
const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;

/** The systemd user unit. `KillMode=process`: tmux, which the daemon may have started, is left alone on a stop. */
export function systemdUnit(e: ServiceEnv): string {
  const log = logFile(e).replace(/%/g, "%%");
  return `[Unit]
Description=Shogun Flow, the daemon that serves the board
After=network-online.target

[Service]
ExecStart=${[e.node, e.cli, "start", "--no-open"].map(quoted).join(" ")}
WorkingDirectory=${quoted(e.userHome)}
${environment(e)
  .map(([k, v]) => `Environment=${quoted(`${k}=${v}`)}`)
  .join("\n")}
Restart=on-failure
RestartSec=10
KillMode=process
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;
}

export interface ServiceStatus {
  kind: ServiceKind | null;
  /** The agent's or unit's file, when this platform has one. */
  file: string | null;
  /** The file is there. */
  installed: boolean;
  /** launchd or systemd has it: it starts at login. */
  loaded: boolean;
  log: string;
}

export async function serviceStatus(e: ServiceEnv = serviceEnv(), exec: ServiceRun = run): Promise<ServiceStatus> {
  const kind = serviceKind(e.platform);
  const file = serviceFile(e);
  const installed = !!file && existsSync(file);
  let loaded = false;
  if (installed && kind === "launchd") loaded = (await exec("launchctl", ["print", `gui/${e.uid}/${LABEL}`])).code === 0;
  if (installed && kind === "systemd") loaded = (await exec("systemctl", ["--user", "is-enabled", UNIT])).out.split("\n")[0] === "enabled";
  return { kind, file, installed, loaded, log: logFile(e) };
}

/** One line on whether the daemon is kept running, with the command that changes it: `status` and the board say the same. */
export function serviceLine(s: ServiceStatus): string {
  if (!s.kind) return "not kept running: that needs launchd (macOS) or systemd (Linux); run shogun-flow start in a terminal";
  if (!s.installed) return "not kept running: shogun-flow install starts it at login and again after a crash";
  if (!s.loaded) return `installed but not loaded (${s.file}): shogun-flow install loads it again`;
  return `kept running by ${s.kind}: it starts at login and again after a crash; its log is ${s.log}. shogun-flow uninstall removes it`;
}

async function must(exec: ServiceRun, cmd: string, args: string[]): Promise<void> {
  const r = await exec(cmd, args);
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(" ")} failed${r.out ? `: ${r.out}` : ""}`);
}

/**
 * Writes the agent or unit and loads it, which starts the daemon. `beforeStart` runs once the old one
 * is unloaded and before the new one starts: the caller stops a daemon that runs from a terminal there.
 */
export async function installService(e: ServiceEnv = serviceEnv(), exec: ServiceRun = run, beforeStart: () => Promise<void> = async () => {}): Promise<ServiceStatus> {
  const kind = serviceKind(e.platform);
  const file = serviceFile(e);
  if (!kind || !file) throw new Error(serviceLine({ kind, file, installed: false, loaded: false, log: logFile(e) }));
  if (!existsSync(e.cli)) throw new Error(`${e.cli} is not there: build it first (pnpm build)`);
  mkdirSync(join(file, ".."), { recursive: true });
  mkdirSync(e.shogunHome, { recursive: true });
  if (kind === "launchd") {
    // A reinstall: unload the old one first. It fails when there is none, which is fine.
    await exec("launchctl", ["bootout", `gui/${e.uid}/${LABEL}`]);
    writeFileSync(file, launchdPlist(e));
    await beforeStart();
    await must(exec, "launchctl", ["bootstrap", `gui/${e.uid}`, file]);
  } else {
    writeFileSync(file, systemdUnit(e));
    await must(exec, "systemctl", ["--user", "daemon-reload"]);
    await exec("systemctl", ["--user", "stop", UNIT]);
    await beforeStart();
    await must(exec, "systemctl", ["--user", "enable", "--now", UNIT]);
  }
  return serviceStatus(e, exec);
}

/** Unloads the agent or unit, which stops the daemon (runs go on in tmux), and removes its file. False when there was none. */
export async function uninstallService(e: ServiceEnv = serviceEnv(), exec: ServiceRun = run): Promise<boolean> {
  const kind = serviceKind(e.platform);
  const file = serviceFile(e);
  if (!kind || !file || !existsSync(file)) return false;
  if (kind === "launchd") await exec("launchctl", ["bootout", `gui/${e.uid}/${LABEL}`]);
  else await exec("systemctl", ["--user", "disable", "--now", UNIT]);
  rmSync(file, { force: true });
  if (kind === "systemd") await exec("systemctl", ["--user", "daemon-reload"]);
  return true;
}
