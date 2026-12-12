import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import { checkRole } from "../src/core/hr.ts";
import { loadRoles, parseRole, placeholderWarnings } from "../src/core/roles.ts";
import type { Sessions } from "../src/core/types.ts";
import { addExample, listExamples } from "../src/examples.ts";
import { BUILT_IN_ROLES, EXAMPLE_ROLES } from "../src/paths.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi } from "../src/server/api.ts";

const FORBIDDEN = /\b(skilland|paperclip|aws|vercel|sentry|telegram|slack|amazon|google|openai|anthropic|linear\.app|example\.org)\b/i;

describe("the built-in reviewers that ship off", () => {
  const roles = loadRoles(BUILT_IN_ROLES, join(tmpdir(), "no-such-roles"));
  for (const name of ["security-reviewer", "ux-reviewer"]) {
    it(`${name} is a valid after-build role, off until turned on, and uses only placeholders its place fills`, () => {
      const text = readFileSync(join(BUILT_IN_ROLES, `${name}.md`), "utf8");
      const r = checkRole(name, text, roles.filter((x) => x.name !== name), ["claude", "codex"]);
      expect("role" in r ? null : r.error).toBeNull();
      const role = parseRole(`${name}.md`, text, "built-in");
      expect(role).toMatchObject({ trigger: { kind: "place", place: "after-build" }, defaultOff: true, error: null });
      expect(placeholderWarnings(role.prompt, role.trigger)).toEqual([]);
      expect(role.prompt).toContain("REVIEW OK");
      expect(role.prompt).toContain("REVIEW CHANGES:");
      expect(text).not.toMatch(FORBIDDEN);
    });
  }
  it("the UX reviewer reads only interface files", () => {
    expect(roles.find((r) => r.name === "ux-reviewer")!.paths).toContain("**/*.tsx");
    expect(roles.find((r) => r.name === "security-reviewer")!.paths).toBeNull();
  });
});

describe("the example roles", () => {
  it("lists the three the package ships, each a valid role with no placeholder warnings and nothing named", () => {
    const examples = listExamples(EXAMPLE_ROLES);
    expect(examples.map((e) => e.name)).toEqual(["on-call", "release-notes", "uat"]);
    expect(examples.map((e) => e.when)).toEqual(["every 3h", "at 16:00 fri", "on deploy.live"]);
    const roles = loadRoles(BUILT_IN_ROLES, join(tmpdir(), "no-such-roles"));
    for (const e of examples) {
      const text = readFileSync(join(EXAMPLE_ROLES, `${e.name}.md`), "utf8");
      const r = checkRole(e.name, text, roles, ["claude", "codex"]);
      expect("role" in r ? null : r.error, e.name).toBeNull();
      const role = parseRole(`${e.name}.md`, text, "repository");
      expect(placeholderWarnings(role.prompt, role.trigger), e.name).toEqual([]);
      expect(text, e.name).not.toMatch(FORBIDDEN);
      expect(text, e.name).toContain("## Setup (fill this in");
    }
    expect(listExamples(join(tmpdir(), "no-such-examples"))).toEqual([]);
  });

  it("copies one into the repository's roles folder once, and refuses what it does not have", () => {
    const rolesDir = join(mkdtempSync(join(tmpdir(), "shogun-examples-")), ".shogun", "roles");
    const file = addExample(EXAMPLE_ROLES, "uat", rolesDir);
    expect(file).toBe(join(rolesDir, "uat.md"));
    expect(readFileSync(file, "utf8")).toBe(readFileSync(join(EXAMPLE_ROLES, "uat.md"), "utf8"));
    expect(() => addExample(EXAMPLE_ROLES, "uat", rolesDir)).toThrow(".shogun/roles/uat.md exists already");
    expect(() => addExample(EXAMPLE_ROLES, "nightly", rolesDir)).toThrow("there is no example role nightly: the examples are on-call, release-notes, uat");
    expect(() => addExample(EXAMPLE_ROLES, "../uat", rolesDir)).toThrow("is not a role name");
    // Once copied it is the repository's own role, loaded with the rest.
    expect(loadRoles(BUILT_IN_ROLES, rolesDir).find((r) => r.name === "uat")).toMatchObject({ source: "repository", trigger: { kind: "event", type: "deploy.live" } });
  });

  it("the API lists them and adds one to a project, with an event", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-examples-api-"));
    const examples = join(dir, "examples");
    const rolesDir = join(dir, "roles");
    mkdirSync(examples);
    writeFileSync(join(examples, "watch.md"), "---\nname: watch\non: every 3h\ntitle: Watch\ndescription: Watches.\n---\nWatch {{repo}}");
    const db = new Db(join(dir, "shogun.db"));
    const project = "acme/widgets";
    const app = makeApi({
      token: "test-token",
      db,
      sessions: {} as Sessions,
      projects: () => [{ project, repo: dir, baseBranch: "main", rolesDir, roles: () => loadRoles(BUILT_IN_ROLES, rolesDir), tracker: {}, codeHost: {} } as never],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => ({ maxAgents: 3, port: 4700, projects: [dir], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
      saveHome: () => {},
      reserve: async () => {},
      secrets: new SecretStore("/nonexistent/secrets.json", {}),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
      examplesDir: examples,
    });
    const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" };
    const listed = await (await app.request("/api/roles/examples", { headers })).json();
    expect(listed).toEqual({ examples: [{ name: "watch", title: "Watch", description: "Watches.", when: "every 3h" }] });
    const added = await app.request(`/api/p/${encodeURIComponent(project)}/roles/add`, { method: "POST", headers, body: JSON.stringify({ name: "watch" }) });
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ file: join(rolesDir, "watch.md"), roles: expect.arrayContaining([{ name: "watch", title: "Watch", when: "every 3h" }]) });
    expect(existsSync(join(rolesDir, "watch.md"))).toBe(true);
    expect(db.activity([project], { kind: "settings" }).events.map((e) => [e.type, e.summary])).toEqual([["role.add", "added the watch example role · .shogun/roles/watch.md, left uncommitted: fill in its setup section"]]);
    const again = await app.request(`/api/p/${encodeURIComponent(project)}/roles/add`, { method: "POST", headers, body: JSON.stringify({ name: "watch" }) });
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: ".shogun/roles/watch.md exists already: edit it, or remove it first" });
    expect(readdirSync(rolesDir)).toEqual(["watch.md"]);
  });
});
