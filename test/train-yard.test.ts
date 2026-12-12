import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { GitTrainYard, trainBranches } from "../src/adapters/train-yard.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Alex Rivera", "-c", "user.email=alex@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let origin: string;
let repo: string;
let yard: GitTrainYard;
let dir: string;

/** A branch from main with one file written, pushed; its head. */
function branch(name: string, file: string, text: string): string {
  git(repo, "checkout", "--quiet", "-b", name, "main");
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "--quiet", "-m", `${name}: ${file}`);
  git(repo, "push", "--quiet", "origin", name);
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "--quiet", "main");
  return head;
}

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shogun-yard-")));
  origin = join(root, "origin.git");
  repo = join(root, "repo");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  execFileSync("git", ["clone", "--quiet", origin, repo], { stdio: "ignore" });
  git(repo, "config", "user.name", "Alex Rivera");
  git(repo, "config", "user.email", "alex@example.com");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "checkout", "--quiet", "-b", "main");
  writeFileSync(join(repo, "app.txt"), "one\n");
  git(repo, "add", "app.txt");
  git(repo, "commit", "--quiet", "-m", "start");
  git(repo, "push", "--quiet", "origin", "main");
  dir = join(repo, ".shogun", "train");
  yard = new GitTrainYard(repo, dir);
});

describe("the train's yard", () => {
  it("builds the train's branch from the base's tip with each rider merged in order, and pushes it", async () => {
    const a = branch("shogun/7-a", "a.txt", "a\n");
    const b = branch("shogun/8-b", "b.txt", "b\n");
    const base = git(repo, "rev-parse", "origin/main");
    const built = await yard.build({ branch: "shogun/train-1", base: "main", n: 1, riders: [{ pr: 41, head: a, branch: "shogun/7-a", title: "Add a" }, { pr: 42, head: b, branch: "shogun/8-b", title: "Add b" }] });
    expect(built).toMatchObject({ base, taken: [41, 42], left: [] });
    expect(git(origin, "rev-parse", "refs/heads/shogun/train-1")).toBe(built.head);
    // Each rider's own commits are the train's, so the code host sees each merged once the train is.
    for (const head of [a, b, base]) expect(() => git(origin, "merge-base", "--is-ancestor", head, built.head)).not.toThrow();
    expect(git(origin, "log", "--format=%s", "--merges", built.head).split("\n")).toEqual(["Train 1: merge pull request #42", "Train 1: merge pull request #41"]);
    // Built in the yard's own checkout: the repository's own stays where it was.
    expect(existsSync(join(dir, "a.txt"))).toBe(true);
    expect(existsSync(join(repo, "a.txt"))).toBe(false);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("leaves out a rider that conflicts with the train, or whose branch moved, and goes on with the rest", async () => {
    const a = branch("shogun/7-a", "app.txt", "a's line\n");
    const b = branch("shogun/8-b", "app.txt", "b's line\n");
    const c = branch("shogun/9-c", "c.txt", "c\n");
    const built = await yard.build({
      branch: "shogun/train-2",
      base: "main",
      n: 2,
      riders: [{ pr: 41, head: a, branch: "shogun/7-a", title: "" }, { pr: 42, head: b, branch: "shogun/8-b", title: "" }, { pr: 43, head: "0000000000000000000000000000000000000000", branch: "shogun/9-c", title: "" }, { pr: 44, head: c, branch: "shogun/9-c", title: "" }],
    });
    expect(built.taken).toEqual([41, 44]);
    expect(built.left).toEqual([
      { pr: 42, why: "it conflicts with #41 ahead of it" },
      { pr: 43, why: "its branch moved since the review" },
    ]);
    expect(git(origin, "show", `${built.head}:app.txt`)).toBe("a's line");
    // A second build starts clean from the base again.
    const again = await yard.build({ branch: "shogun/train-3", base: "main", n: 3, riders: [{ pr: 42, head: b, branch: "shogun/8-b", title: "" }] });
    expect(again.taken).toEqual([42]);
    expect(git(origin, "show", `${again.head}:app.txt`)).toBe("b's line");
  });

  it("pushes nothing when nobody could board", async () => {
    const built = await yard.build({ branch: "shogun/train-4", base: "main", n: 4, riders: [{ pr: 41, head: "1111111111111111111111111111111111111111", branch: "shogun/gone", title: "" }] });
    expect(built).toMatchObject({ taken: [], left: [{ pr: 41, why: "its branch could not be fetched" }] });
    expect(await yard.branches()).toEqual([]);
  });

  it("lists and deletes train branches, and never another branch", async () => {
    const a = branch("shogun/7-a", "a.txt", "a\n");
    await yard.build({ branch: "shogun/train-5", base: "main", n: 5, riders: [{ pr: 41, head: a, branch: "shogun/7-a", title: "" }] });
    expect(await yard.branches()).toEqual(["shogun/train-5"]);
    await yard.drop("shogun/train-5");
    expect(await yard.branches()).toEqual([]);
    // One already gone is fine.
    await yard.drop("shogun/train-5");
    await expect(yard.drop("main")).rejects.toThrow("not a train's branch");
    await expect(yard.drop("shogun/7-a")).rejects.toThrow("not a train's branch");
    await expect(yard.build({ branch: "main", base: "main", n: 1, riders: [] })).rejects.toThrow("not a train's branch");
    expect(git(origin, "rev-parse", "refs/heads/shogun/7-a")).toBe(a);
  });

  it("removes its checkout, and makes it again on the next build", async () => {
    const a = branch("shogun/7-a", "a.txt", "a\n");
    await yard.build({ branch: "shogun/train-6", base: "main", n: 6, riders: [{ pr: 41, head: a, branch: "shogun/7-a", title: "" }] });
    await yard.clean();
    expect(existsSync(dir)).toBe(false);
    const built = await yard.build({ branch: "shogun/train-7", base: "main", n: 7, riders: [{ pr: 41, head: a, branch: "shogun/7-a", title: "" }] });
    expect(built.taken).toEqual([41]);
  });
});

describe("what git says", () => {
  it("names the train branches of an ls-remote answer", () => {
    expect(trainBranches("abc\trefs/heads/shogun/train-3\ndef\trefs/heads/shogun/train-12\n123\trefs/heads/shogun/train-x\n")).toEqual(["shogun/train-3", "shogun/train-12"]);
    expect(trainBranches("")).toEqual([]);
  });
});
