import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/adapters/exec.ts";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, loadConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { cloneDir, cloneSlug, expandPath, githubSlug, insideHome, originUrl, scanClones, scanRoots } from "../src/repos.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { isStarted } from "../src/setup.ts";

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "shogun-add-")));

/** A clone at `dir` whose origin is `url`. */
function clone(dir: string, url: string): string {
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "config"), `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/someone/else.git\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
  return dir;
}

describe("githubSlug", () => {
  it("reads ssh and https remotes, with or without .git", () => {
    expect(githubSlug("git@github.com:acme/widgets.git")).toBe("acme/widgets");
    expect(githubSlug("git@github.com:acme/widgets")).toBe("acme/widgets");
    expect(githubSlug("https://github.com/acme/widgets.git")).toBe("acme/widgets");
    expect(githubSlug("https://github.com/Acme/my.widgets")).toBe("Acme/my.widgets");
    expect(githubSlug("ssh://git@github.com/acme/widgets.git")).toBe("acme/widgets");
    expect(githubSlug("https://token@github.com/acme/widgets/")).toBe("acme/widgets");
  });

  it("ignores other hosts", () => {
    expect(githubSlug("git@gitlab.com:acme/widgets.git")).toBeNull();
    expect(githubSlug("https://example.com/acme/widgets.git")).toBeNull();
    expect(githubSlug("/srv/git/widgets.git")).toBeNull();
  });

  it("finds the origin among the remotes of a git config", () => {
    expect(originUrl('[remote "upstream"]\n\turl = git@github.com:a/b.git\n[remote "origin"]\n\turl = git@github.com:acme/widgets.git\n')).toBe("git@github.com:acme/widgets.git");
    expect(originUrl('[remote "upstream"]\n\turl = git@github.com:a/b.git\n')).toBeNull();
  });
});

describe("the clone scan", () => {
  it("finds nested clones and skips node_modules, dot folders, worktrees and what is inside a clone", () => {
    const home = tmp();
    const code = join(home, "code");
    clone(join(code, "widgets"), "git@github.com:acme/widgets.git");
    clone(join(code, "acme", "gadgets"), "https://github.com/acme/gadgets");
    clone(join(code, "widgets", "vendor", "inner"), "git@github.com:acme/inner.git");
    clone(join(code, "node_modules", "dep"), "git@github.com:acme/dep.git");
    clone(join(code, ".cache", "hidden"), "git@github.com:acme/hidden.git");
    clone(join(code, "a", "b", "deep"), "git@github.com:acme/deep.git");
    clone(join(code, "a", "b", "c", "too-deep"), "git@github.com:acme/too-deep.git");
    clone(join(code, "elsewhere"), "git@gitlab.com:acme/elsewhere.git");
    mkdirSync(join(code, "wt"), { recursive: true });
    writeFileSync(join(code, "wt", ".git"), "gitdir: /somewhere/.git/worktrees/wt\n");

    const found = scanClones(scanRoots(home));
    expect(Object.fromEntries(found)).toEqual({ "acme/widgets": join(code, "widgets"), "acme/gadgets": join(code, "acme", "gadgets"), "acme/deep": join(code, "a", "b", "deep") });
  });

  it("looks in the parents of listed repositories inside the home directory only, and stops at its cap", () => {
    const home = tmp();
    clone(join(home, "Work2", "widgets"), "git@github.com:acme/widgets.git");
    expect(scanRoots(home, [join(home, "Work2", "widgets"), "/opt/acme/gadgets"])).toContain(join(home, "Work2"));
    expect(scanRoots(home, ["/opt/acme/gadgets"])).not.toContain("/opt/acme");
    expect(scanClones(scanRoots(home, [join(home, "Work2", "widgets")])).get("acme/widgets")).toBe(join(home, "Work2", "widgets"));
    for (let i = 0; i < 5; i++) clone(join(home, "code", `r${i}`), `git@github.com:acme/r${i}.git`);
    expect(scanClones([join(home, "code")], 3, 3).size).toBe(2);
  });

  it("puts a new clone where most clones are, else in ~/code", () => {
    expect(cloneDir(new Map(), "/home/sam")).toBe("/home/sam/code");
    expect(cloneDir(new Map([["a/x", "/home/sam/src/x"], ["a/y", "/home/sam/code/y"], ["a/z", "/home/sam/code/z"]]), "/home/sam")).toBe("/home/sam/code");
    // An owner's own clones decide where its next one goes.
    expect(cloneDir(new Map([["acme/x", "/home/sam/acme/x"], ["other/y", "/home/sam/code/y"], ["other/z", "/home/sam/code/z"]]), "/home/sam", "Acme")).toBe("/home/sam/acme");
  });

  it("takes paths inside the home directory only", () => {
    expect(expandPath("~/code/widgets", "/home/sam")).toBe("/home/sam/code/widgets");
    expect(expandPath("code/widgets", "/home/sam")).toBeNull();
    expect(insideHome("/home/sam/code", "/home/sam")).toBe(true);
    expect(insideHome("/home/sam", "/home/sam")).toBe(false);
    expect(insideHome("/home/sam/../other", "/home/sam")).toBe(false);
    expect(insideHome("/etc", "/home/sam")).toBe(false);
  });
});

const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
const REPOS = [
  { nameWithOwner: "acme/old", description: "", isPrivate: false, isArchived: true, hasIssuesEnabled: true, pushedAt: "2025-01-01T00:00:00Z" },
  { nameWithOwner: "acme/widgets", description: "Widgets", isPrivate: true, isArchived: false, hasIssuesEnabled: true, pushedAt: "2026-09-01T00:00:00Z" },
  { nameWithOwner: "acme/gadgets", description: null, isPrivate: false, isArchived: false, hasIssuesEnabled: false, pushedAt: "2026-10-01T00:00:00Z" },
];

function setup(opts: { loggedIn?: boolean; served?: string[]; labelsFail?: boolean } = {}) {
  const userHome = tmp();
  const shogunHome = join(userHome, ".shogun");
  saveHome({ maxAgents: 3, port: 4700, projects: [] }, shogunHome);
  const db = new Db(":memory:");
  const calls: string[][] = [];
  const gh = async (args: string[]): Promise<ExecResult> => {
    calls.push(args);
    if (opts.loggedIn === false) return { code: 1, stdout: "", stderr: "To get started with GitHub CLI, please run:  gh auth login\n" };
    const [a, b] = args;
    if (a === "api" && b === "user") return ok("alex-example\n");
    if (a === "api" && b === "user/orgs") return ok("acme\nexample-org\n");
    if (a === "repo" && b === "list") return ok(JSON.stringify(REPOS));
    if (a === "repo" && b === "clone") {
      if (args[2] === "acme/missing") return { code: 1, stdout: "", stderr: "GraphQL: Could not resolve to a Repository with the name 'acme/missing'.\nmore\n" };
      clone(args[3]!, `https://github.com/${args[2]}.git`);
      return ok();
    }
    if (a === "label" && b === "list") return opts.labelsFail ? { code: 1, stdout: "", stderr: "HTTP 403: Resource not accessible by integration\n" } : ok("[]");
    if (a === "label" && b === "create") return ok();
    return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` };
  };
  const project = (name: string, repo: string): Served => ({
    project: name,
    repo,
    baseBranch: "main",
    config: ConfigSchema.parse({}),
    tracker: {} as Tracker,
    codeHost: {} as CodeHost,
    runs: {} as RunManager,
    roles: () => [],
    rolesDir: "",
    phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
    plan: null,
  });
  let served: Served[] = (opts.served ?? []).map((s) => project(s, `/src/${s}`));
  let reloads = 0;
  let changes = 0;
  const modes = new Map<string, string>();
  const app = makeApi({
    db,
    sessions: {} as Sessions,
    projects: () => served,
    problems: () => [],
    mode: () => "dry",
    setMode: (p, m) => void modes.set(p, m),
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => loadHome(shogunHome),
    saveHome: (c) => saveHome(c, shogunHome),
    homeDir: shogunHome,
    reserve: async () => {},
    secrets: new SecretStore("/nonexistent/secrets.json", {}),
    dispatch: async () => {},
    // Serves what the list holds, named by each clone's origin, as the daemon names it by GitHub's slug.
    reload: async () => {
      reloads++;
      const listed = loadHome(shogunHome).projects.map((repo) => project(cloneSlug(repo)!, repo));
      served = [...served.filter((s) => !listed.some((l) => l.project === s.project)), ...listed];
    },
    changed: () => void changes++,
    listeners: new Set(),
    gh,
    userHome,
  });
  const host = { host: "127.0.0.1:4700" };
  const get = async (path: string) => {
    const r = await app.request(path, { headers: host });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const add = async (body: unknown) => {
    const r = await app.request("/api/projects/add", { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as { project?: string; warning?: string | null; error?: string; fields?: Record<string, string> } };
  };
  return { db, userHome, shogunHome, calls, get, add, modes, reloads: () => reloads, changes: () => changes };
}

describe("the GitHub endpoints", () => {
  it("lists the logged-in account first, then its organizations, and keeps them", async () => {
    const t = setup();
    const r = await t.get("/api/github/owners");
    expect(r.body).toEqual({ owners: [{ login: "alex-example", kind: "user" }, { login: "acme", kind: "org" }, { login: "example-org", kind: "org" }] });
    await t.get("/api/github/owners");
    expect(t.calls.filter((c) => c[1] === "user").length).toBe(1);
  });

  it("says plainly when gh is not logged in", async () => {
    const t = setup({ loggedIn: false });
    const r = await t.get("/api/github/owners");
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("gh is not logged in. run gh auth login, then retry");
  });

  it("lists an owner's repositories, most recently pushed first, with the local clone and whether it is served", async () => {
    const t = setup({ served: ["acme/gadgets"] });
    clone(join(t.userHome, "code", "widgets"), "git@github.com:Acme/Widgets.git");
    const r = await t.get("/api/github/repos?owner=acme");
    expect(r.status).toBe(200);
    expect(r.body.cloneDir).toBe(join(t.userHome, "code"));
    expect(r.body.repos).toEqual([
      { slug: "acme/gadgets", description: null, private: false, archived: false, hasIssues: false, pushedAt: "2026-10-01T00:00:00Z", local: null, served: true },
      { slug: "acme/widgets", description: "Widgets", private: true, archived: false, hasIssues: true, pushedAt: "2026-09-01T00:00:00Z", local: join(t.userHome, "code", "widgets"), served: false },
      { slug: "acme/old", description: null, private: false, archived: true, hasIssues: true, pushedAt: "2025-01-01T00:00:00Z", local: null, served: false },
    ]);
    expect(t.calls.find((c) => c[1] === "list")).toEqual(["repo", "list", "acme", "--limit", "200", "--json", "nameWithOwner,description,isPrivate,isArchived,hasIssuesEnabled,pushedAt"]);
  });

  it("refuses an owner that is not a GitHub login, without running gh", async () => {
    const t = setup();
    for (const owner of ["acme;rm -rf", "--help", "", "a".repeat(40)]) expect((await t.get(`/api/github/repos?owner=${encodeURIComponent(owner)}`)).status).toBe(400);
    expect(t.calls).toEqual([]);
  });
});

describe("adding a repository", () => {
  it("refuses a path outside the home directory, or relative", async () => {
    const t = setup();
    for (const path of ["/etc/widgets", "code/widgets", `${t.userHome}/../elsewhere`]) {
      const r = await t.add({ slug: "acme/widgets", path });
      expect(r.status).toBe(400);
      expect(r.body.fields?.path).toBeTruthy();
    }
  });

  it("refuses a folder that is not a git repository, or whose origin is another repository", async () => {
    const t = setup();
    mkdirSync(join(t.userHome, "code", "plain"), { recursive: true });
    expect((await t.add({ slug: "acme/widgets", path: "~/code/plain" })).body.fields?.path).toBe("that folder is not a git repository");
    clone(join(t.userHome, "code", "other"), "git@github.com:acme/other.git");
    expect((await t.add({ slug: "acme/widgets", path: join(t.userHome, "code", "other") })).body.fields?.path).toBe("that folder's origin is acme/other, not acme/widgets");
    expect(loadHome(t.shogunHome).projects).toEqual([]);
  });

  it("refuses to clone into a folder that exists, or under one that does not", async () => {
    const t = setup();
    mkdirSync(join(t.userHome, "code", "widgets"), { recursive: true });
    expect((await t.add({ slug: "acme/widgets", path: join(t.userHome, "code", "widgets"), clone: true })).body.fields?.path).toMatch(/exists already/);
    expect((await t.add({ slug: "acme/widgets", path: join(t.userHome, "nowhere", "widgets"), clone: true })).body.fields?.path).toMatch(/does not exist/);
    const r = await t.add({ slug: "acme/missing", path: join(t.userHome, "code", "missing"), clone: true });
    expect(r.body.fields?.path).toBe("gh could not clone acme/missing: GraphQL: Could not resolve to a Repository with the name 'acme/missing'.");
    expect(t.calls.filter((c) => c[1] === "clone").length).toBe(1);
  });

  it("sets an existing clone up, puts it on the list and serves it, not started", async () => {
    const t = setup();
    const repo = clone(join(t.userHome, "code", "widgets"), "git@github.com:acme/widgets.git");
    const r = await t.add({ slug: "acme/widgets", path: "~/code/widgets" });
    expect(r).toEqual({ status: 200, body: { project: "acme/widgets", warning: null } });
    const { config, exists } = loadConfig(repo);
    expect(exists).toBe(true);
    expect(config.agent.permissions).toBeUndefined();
    expect(existsSync(join(repo, ".shogun", ".gitignore"))).toBe(true);
    expect(loadHome(t.shogunHome).projects).toEqual([repo]);
    expect(t.reloads()).toBe(1);
    expect(t.changes()).toBe(1);
    expect(t.modes.get("acme/widgets")).toBe("dry");
    expect(isStarted(t.db, "acme/widgets")).toBe(false);
    expect(t.db.events(10, "acme/widgets").map((e) => [e.type, e.summary])).toEqual([["project.add", `added from the board: ${repo}`]]);
    expect(t.calls.filter((c) => c[0] === "label" && c[1] === "create").length).toBe(5);
  });

  it("clones a repository first, then adds it", async () => {
    const t = setup();
    const path = join(t.userHome, "code", "widgets");
    mkdirSync(dirname(path), { recursive: true });
    const r = await t.add({ slug: "acme/widgets", path, clone: true });
    expect(r).toEqual({ status: 200, body: { project: "acme/widgets", warning: null } });
    expect(t.calls.find((c) => c[1] === "clone")).toEqual(["repo", "clone", "acme/widgets", path]);
    expect(existsSync(join(path, "shogun.config.json"))).toBe(true);
    expect(t.db.events(10, "acme/widgets")[0]!.summary).toBe(`added from the board: ${path} (cloned)`);
  });

  it("refuses a repository already on the list", async () => {
    const t = setup({ served: ["acme/widgets"] });
    clone(join(t.userHome, "code", "widgets"), "git@github.com:acme/widgets.git");
    const r = await t.add({ slug: "acme/widgets", path: "~/code/widgets" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("acme/widgets is already on the list");
    expect(t.reloads()).toBe(0);
  });

  it("keeps a config that is there, and adds it with a warning when the labels cannot be made", async () => {
    const t = setup({ labelsFail: true });
    const repo = clone(join(t.userHome, "code", "gadgets"), "git@github.com:acme/gadgets.git");
    writeFileSync(join(repo, "shogun.config.json"), JSON.stringify({ tracker: { readyLabel: "go" }, agent: { permissions: "auto" } }));
    const r = await t.add({ slug: "acme/gadgets", path: repo });
    expect(r.status).toBe(200);
    expect(r.body.warning).toMatch(/^added, but the labels could not be made: .*HTTP 403/);
    expect(loadConfig(repo).config).toMatchObject({ tracker: { readyLabel: "go" }, agent: { permissions: "auto" } });
    expect(loadHome(t.shogunHome).projects).toEqual([repo]);
    expect(t.db.events(10, "acme/gadgets").map((e) => e.type).sort()).toEqual(["project.add", "settings.warning"]);
  });
});
