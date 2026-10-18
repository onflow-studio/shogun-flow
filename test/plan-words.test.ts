import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planDescription } from "../src/core/outcome.ts";
import { planWords } from "../src/core/plan-words.ts";
import { fillPrompt, parseRole } from "../src/core/roles.ts";

const planner = parseRole("planner.md", readFileSync(new URL("../roles/planner.md", import.meta.url), "utf8"), "built-in");
const VARS = { ask: "use your question tool", number: "42", issue: "#42", title: "Add a version endpoint", body: "Add GET /version.", url: "https://github.com/acme/widgets/issues/42", repo: "acme/widgets", branch: "main", base: "main", pr: "", lane: "", lanes: "(none)", event: "", issues: "", goal: "(no goal yet)" };
const render = (tracker: string, id: string, comments?: string) => fillPrompt(planner.prompt, { ...VARS, number: id, ...planWords(tracker, id, comments) });

describe("the planner's prompt", () => {
  it("on GitHub says what it said before the tracker's words were placeholders", () => {
    const prompt = render("github", "42");
    expect(prompt).not.toContain("{{");
    // The lines as the prompt wrote them when it named gh itself.
    expect(prompt).toContain("\n2. Read the issue (`gh issue view 42 --comments`), then the code it touches. Find where the change goes, what already exists that it can use, and how the repository tests that kind of change.\n");
    expect(prompt).toContain("\n4. Write the plan into the issue's description, keeping what the owner wrote at the top. Write the new description to a file outside the worktree (for example with a heredoc into `$TMPDIR`), then `gh issue edit 42 --body-file <file>`. The plan has three parts:\n");
    expect(prompt).toContain(
      "\nIf the issue is too big for one pull request, split it rather than writing one long plan. File each part as its own issue (`gh issue create`), written up as above, and attach it to this one as a sub-issue: `gh api -X POST repos/{owner}/{repo}/issues/42/sub_issues -F sub_issue_id=<id>`, where `<id>` is the new issue's id, not its number (`gh api repos/{owner}/{repo}/issues/<n> --jq .id`). When one part must land before another, link them: `gh api -X POST repos/{owner}/{repo}/issues/<later>/dependencies/blocked_by -F issue_id=<id of the earlier one>`. Shogun Flow builds no issue while an issue blocking it is open, and no parent while its sub-issues are open, so the parts are built in order. Do not label them: the owner decides what is built. Say in this issue's plan which parts you filed.\n",
    );
  });

  it("on Linear names no gh command, hands over the comments and asks for the description between its lines", () => {
    const prompt = render("linear", "ENG-42", "Ann, 2026-10-01:\nKeep it to one route.");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toMatch(/gh (issue|api)/);
    expect(prompt).toContain("its comments follow, oldest first");
    expect(prompt).toContain("\n   Ann, 2026-10-01:\n   Keep it to one route.\n\n   Then read the code it touches. Find where the change goes");
    expect(prompt).toContain("between a line `PLAN DESCRIPTION` and a line `END PLAN DESCRIPTION`, before the closing `PLAN READY` line");
    expect(prompt).toContain("list the parts in a `## Parts` section of the plan, in the order they must be built");
    expect(render("linear", "ENG-42", "")).toContain("   (no comments)");
    // Not a planner's run: only the description is named.
    expect(planWords("linear", "ENG-42").reading).toBe("Read the issue: its description is above. Then read the code it touches.");
  });
});

describe("planDescription", () => {
  it("reads the description between its lines, the last block winning", () => {
    expect(planDescription("Summary.\n\nPLAN DESCRIPTION\nAdd it.\n\n## What to do\n\n1. Add the route.\nEND PLAN DESCRIPTION\n\nPLAN READY")).toBe("Add it.\n\n## What to do\n\n1. Add the route.");
    expect(planDescription("PLAN DESCRIPTION\nold\nEND PLAN DESCRIPTION\n**PLAN DESCRIPTION**\n\nnew\n\n`END PLAN DESCRIPTION`\nPLAN READY")).toBe("new");
  });

  it("drops a code fence around the description", () => {
    expect(planDescription("PLAN DESCRIPTION\n```markdown\nAdd it.\n\n## Done when\n\n- it answers\n```\nEND PLAN DESCRIPTION\nPLAN READY")).toBe("Add it.\n\n## Done when\n\n- it answers");
  });

  it("is null without the block, without its end, or when it is empty", () => {
    expect(planDescription("The plan is written.\n\nPLAN READY")).toBeNull();
    expect(planDescription("PLAN DESCRIPTION\nAdd it.\nPLAN READY")).toBeNull();
    expect(planDescription("Add it.\nEND PLAN DESCRIPTION\nPLAN READY")).toBeNull();
    expect(planDescription("PLAN DESCRIPTION\n\n  \nEND PLAN DESCRIPTION\nPLAN READY")).toBeNull();
  });
});
