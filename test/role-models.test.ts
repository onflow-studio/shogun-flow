import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { modelFromWords, modelOf, roleModelsCheck, unknownRoles } from "../src/core/role-models.ts";
import { loadRoles } from "../src/core/roles.ts";
import { HomeConfigSchema } from "../src/home.ts";
import { teamView } from "../src/team.ts";

const BUILT_IN = join(import.meta.dirname, "..", "roles");
const builtInModel = (name: string) => /^model:\s*(\S+)/m.exec(readFileSync(join(BUILT_IN, `${name}.md`), "utf8"))?.[1] ?? null;
const repoRoles = (files: Record<string, string> = {}) => {
  const dir = join(mkdtempSync(join(tmpdir(), "shogun-models-")), "roles");
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};
const triage = (dir: string, sets?: Parameters<typeof loadRoles>[2]) => loadRoles(BUILT_IN, dir, sets).find((r) => r.name === "triage")!;
const OWN = "---\nname: triage\ntitle: Triage\ndescription: reads cards\non: card\nmodel: model-from-the-file\n---\nRead the card.\n";
const OWN_NO_MODEL = OWN.replace("model: model-from-the-file\n", "");

describe("a role's model, set without copying its file", () => {
  it("changes no default: with nothing set, a role runs the model its built-in file names", () => {
    const shipped = builtInModel("triage");
    expect(shipped).toBeTruthy();
    expect(triage(repoRoles()).model).toBe(shipped);
    expect(triage(repoRoles(), {})).toMatchObject({ model: shipped, modelFrom: "built-in role file" });
    expect(HomeConfigSchema.parse({}).roles).toBeUndefined();
    expect(ConfigSchema.parse({}).roles.overrides).toBeUndefined();
  });

  it("the machine's config sets it for every project", () => {
    const machine = HomeConfigSchema.parse({ roles: { triage: { model: "model-of-the-machine" } } }).roles;
    expect(triage(repoRoles(), { machine })).toMatchObject({ model: "model-of-the-machine", modelFrom: "machine config" });
    // Only the role named: the others keep their own.
    const reviewer = loadRoles(BUILT_IN, repoRoles(), { machine }).find((r) => r.name === "reviewer")!;
    expect(reviewer.model).toBe(builtInModel("reviewer"));
  });

  it("the project's config wins over the machine's, and the repository's own role file over both", () => {
    const machine = { triage: { model: "model-of-the-machine" } };
    const project = ConfigSchema.parse({ roles: { overrides: { triage: { model: "model-of-the-project" } } } }).roles.overrides;
    expect(triage(repoRoles(), { project, machine })).toMatchObject({ model: "model-of-the-project", modelFrom: "project config" });
    expect(triage(repoRoles({ "triage.md": OWN }), { project, machine })).toMatchObject({ model: "model-from-the-file", modelFrom: "role file" });
    // A repository file that names no model leaves it to the configs.
    expect(triage(repoRoles({ "triage.md": OWN_NO_MODEL }), { project, machine })).toMatchObject({ model: "model-of-the-project", modelFrom: "project config" });
    expect(triage(repoRoles({ "triage.md": OWN_NO_MODEL }), { machine })).toMatchObject({ model: "model-of-the-machine", modelFrom: "machine config" });
    expect(modelOf({ name: "triage", model: null, source: "repository" }, {})).toEqual({ model: null, from: null });
  });

  it("refuses a setting it does not know, in either config", () => {
    expect(HomeConfigSchema.safeParse({ roles: { triage: { modle: "x" } } }).success).toBe(false);
    expect(HomeConfigSchema.safeParse({ roles: { triage: { model: "" } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ roles: { overrides: { triage: { model: "x", agent: "codex" } } } }).success).toBe(false);
  });

  it("says where the model comes from on the role's page", () => {
    expect(modelFromWords({ name: "triage", modelFrom: "machine config" })).toBe("~/.shogun/config.json (roles.triage.model), for every project");
    expect(modelFromWords({ name: "triage", modelFrom: "project config" })).toBe("shogun.config.json (roles.overrides.triage.model)");
    expect(modelFromWords({ name: "triage", modelFrom: "role file" })).toBe("this repository's role file");
    expect(modelFromWords({ name: "triage", modelFrom: null })).toBeNull();
    const roles = loadRoles(BUILT_IN, repoRoles(), { machine: { triage: { model: "model-of-the-machine" } } });
    const view = teamView({ roles, off: [], config: ConfigSchema.parse({}), stats: [] });
    const card = view.groups.flatMap((g) => g.roles).find((r) => r.name === "triage")!;
    expect(card).toMatchObject({ model: "model-of-the-machine", modelFrom: "~/.shogun/config.json (roles.triage.model), for every project" });
  });

  it("doctor lists what the configs set, and warns of a name no role has or a setting a role file hides", () => {
    const machine = { triage: { model: "model-of-the-machine" } };
    const roles = loadRoles(BUILT_IN, repoRoles(), { machine });
    expect(roleModelsCheck(roles, { machine })).toEqual({ name: "role models", ok: true, detail: "triage: model-of-the-machine (machine config)" });
    expect(roleModelsCheck(loadRoles(BUILT_IN, repoRoles(), {}), {})).toEqual({ name: "role models", ok: true, detail: "none set in a config: each role runs the model its file names" });
    const typo = { triage: { model: "model-of-the-machine" }, triag: { model: "x" } };
    expect(unknownRoles(roles, { machine: typo })).toEqual(["triag"]);
    expect(roleModelsCheck(loadRoles(BUILT_IN, repoRoles(), { machine: typo }), { machine: typo })).toMatchObject({ warn: true, detail: "triage: model-of-the-machine (machine config) · no role is named triag" });
    const own = repoRoles({ "triage.md": OWN });
    expect(roleModelsCheck(loadRoles(BUILT_IN, own, { machine }), { machine })).toMatchObject({ warn: true, detail: "none set in a config: each role runs the model its file names · triage: the repository's role file names its own model, which wins" });
  });
});
