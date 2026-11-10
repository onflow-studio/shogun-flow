import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homePaths } from "../src/home.ts";
import { installService, LABEL, launchdPlist, serviceLine, serviceStatus, systemdUnit, uninstallService, utf8Lang, type ServiceEnv, type ServiceRun } from "../src/service.ts";

function env(platform: NodeJS.Platform, extra: Partial<ServiceEnv> = {}): ServiceEnv {
  const userHome = mkdtempSync(join(tmpdir(), "shogun-user-"));
  const cli = join(userHome, "pkg", "dist", "cli.js");
  mkdirSync(join(cli, ".."), { recursive: true });
  writeFileSync(cli, "");
  return { platform, userHome, shogunHome: join(userHome, ".shogun"), uid: 501, node: "/opt/node/bin/node", cli, path: "/opt/node/bin:/usr/bin:/bin", ...extra };
}

/** launchctl or systemctl as a fake: records the calls, and knows what was loaded. */
function fake(): { exec: ServiceRun; calls: string[] } {
  const calls: string[] = [];
  let loaded = false;
  const exec: ServiceRun = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (args[0] === "bootstrap" || args.includes("enable")) loaded = true;
    if (args[0] === "bootout" || args.includes("disable")) loaded = false;
    if (args[0] === "print") return { code: loaded ? 0 : 113, out: "" };
    if (args.includes("is-enabled")) return { code: loaded ? 0 : 1, out: loaded ? "enabled" : "disabled" };
    return { code: 0, out: "" };
  };
  return { exec, calls };
}

describe("the launchd agent", () => {
  it("runs start --no-open at login, again after a crash only, with the shell's PATH and the log in the home", () => {
    const e = env("darwin", { shogunHomeEnv: "/tmp/a&b" });
    const plist = launchdPlist(e);
    expect(plist).toContain(`<string>${LABEL}</string>`);
    expect(plist).toMatch(/<string>\/opt\/node\/bin\/node<\/string>\s*<string>.*cli\.js<\/string>\s*<string>start<\/string>\s*<string>--no-open<\/string>/);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(plist).toContain("<string>/opt/node/bin:/usr/bin:/bin</string>");
    expect(plist).toContain("<string>/tmp/a&amp;b</string>");
    expect(plist).toContain(`<string>${join(e.shogunHome, "daemon.log")}</string>`);
    // The one log: the file the daemon writes itself (`homePaths().log`), which the service's output goes to as well.
    expect(join(e.shogunHome, "daemon.log")).toBe(homePaths(e.shogunHome).log);
    expect(plist).toMatch(/<key>SHOGUN_SERVICE<\/key>\s*<string>1<\/string>/);
    // A login agent has no locale, and tmux without a UTF-8 one prints a tab as `_`.
    expect(plist).toMatch(/<key>LANG<\/key>\s*<string>en_US\.UTF-8<\/string>/);
    expect(systemdUnit(env("linux", { lang: "es_ES.UTF-8" }))).toContain('Environment="LANG=es_ES.UTF-8"');
    expect(utf8Lang({ LANG: "C" })).toBe("en_US.UTF-8");
    expect(utf8Lang({ LANG: "es_ES.UTF-8" })).toBe("es_ES.UTF-8");
    expect(utf8Lang({ LANG: "C", LC_ALL: "fr_FR.utf8" })).toBe("fr_FR.utf8");
    expect(systemdUnit(env("linux"))).toContain('Environment="SHOGUN_SERVICE=1"');
  });

  it("installs, says so, and uninstalls", async () => {
    const e = env("darwin");
    const { exec, calls } = fake();
    expect(serviceLine(await serviceStatus(e, exec))).toContain("not kept running: shogun-flow install");
    let between = "";
    const status = await installService(e, exec, async () => {
      between = calls.at(-1)!;
    });
    const file = join(e.userHome, "Library", "LaunchAgents", `${LABEL}.plist`);
    expect(status).toMatchObject({ kind: "launchd", file, installed: true, loaded: true });
    expect(existsSync(file)).toBe(true);
    expect(between).toBe(`launchctl bootout gui/501/${LABEL}`);
    expect(calls).toContain(`launchctl bootstrap gui/501 ${file}`);
    expect(serviceLine(status)).toContain("kept running by launchd");
    expect(await uninstallService(e, exec)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(await serviceStatus(e, exec)).toMatchObject({ installed: false, loaded: false });
    expect(await uninstallService(e, exec)).toBe(false);
  });

  it("refuses a CLI that is not built, and says when the file is there but not loaded", async () => {
    const e = env("darwin", { cli: "/nowhere/cli.js" });
    await expect(installService(e, fake().exec)).rejects.toThrow("pnpm build");
    const file = join(e.userHome, "Library", "LaunchAgents", `${LABEL}.plist`);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "");
    expect(serviceLine(await serviceStatus(e, fake().exec))).toContain("installed but not loaded");
  });

  it("fails loudly when launchctl refuses", async () => {
    const e = env("darwin");
    const exec: ServiceRun = async (_cmd, args) => (args[0] === "bootstrap" ? { code: 5, out: "Bootstrap failed: 5: Input/output error" } : { code: 0, out: "" });
    await expect(installService(e, exec)).rejects.toThrow("Input/output error");
  });
});

describe("the systemd user unit", () => {
  it("restarts on failure only and leaves tmux alone on a stop", () => {
    const unit = systemdUnit(env("linux", { path: "/bin:/odd%dir" }));
    expect(unit).toMatch(/^ExecStart="\/opt\/node\/bin\/node" ".*cli\.js" "start" "--no-open"$/m);
    expect(unit).toContain("Restart=on-failure");
    expect(unit).toContain("KillMode=process");
    expect(unit).toContain('Environment="PATH=/bin:/odd%%dir"');
    expect(unit).toContain("WantedBy=default.target");
  });

  it("installs under XDG_CONFIG_HOME and enables it", async () => {
    const e = env("linux");
    e.xdgConfigHome = join(e.userHome, "cfg");
    const { exec, calls } = fake();
    const status = await installService(e, exec);
    expect(status.file).toBe(join(e.userHome, "cfg", "systemd", "user", "shogun-flow.service"));
    expect(readFileSync(status.file!, "utf8")).toContain("[Service]");
    expect(calls).toContain("systemctl --user enable --now shogun-flow.service");
    expect(status.loaded).toBe(true);
    expect(await uninstallService(e, exec)).toBe(true);
    expect(calls).toContain("systemctl --user disable --now shogun-flow.service");
  });
});

it("says where keeping it running is not possible", async () => {
  const e = env("win32");
  expect(serviceLine(await serviceStatus(e, fake().exec))).toContain("needs launchd (macOS) or systemd (Linux)");
  await expect(installService(e, fake().exec)).rejects.toThrow("needs launchd");
});

describe("GET /api/service", () => {
  it("answers the line status prints, for Settings", async () => {
    const { Db } = await import("../src/core/db.ts");
    const { secretStore } = await import("../src/secrets.ts");
    const { makeApi } = await import("../src/server/api.ts");
    const dir = mkdtempSync(join(tmpdir(), "shogun-service-api-"));
    const app = makeApi({
      token: "test-token",
      db: new Db(":memory:"),
      sessions: {} as never,
      projects: () => [],
      problems: () => [],
      mode: () => "live",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
      saveHome: () => {},
      reserve: async () => {},
      secrets: secretStore({}, dir),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
      service: async () => ({ kind: "launchd", file: "/x.plist", installed: true, loaded: true, log: "/h/.shogun/daemon.log" }),
    });
    const res = await app.request("/api/service", { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
    expect(await res.json()).toEqual({ service: { kept: true, line: expect.stringContaining("kept running by launchd") } });
  });
});
