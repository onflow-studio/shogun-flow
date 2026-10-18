// How a planner reads its issue, writes its plan and splits the work, in the words of the tracker
// the issue lives in (pure): the planner's prompt names none (`{{reading}}`, `{{writing}}`,
// `{{splitting}}`). On GitHub the session does it all through `gh`. Linear is out of a session's
// reach, so the daemon hands it the issue's comments, writes the description it gives back
// (`planDescription`) and leaves the parts for the owner to file.
import { END_PLAN_DESCRIPTION, PLAN_DESCRIPTION } from "./outcome.ts";

export interface PlanWords {
  /** How to read the issue: one or more sentences ending on reading the code it touches. */
  reading: string;
  /** How to write the new description into the issue, after "keeping what the owner wrote at the top". */
  writing: string;
  /** How to split work too big for one pull request, after "split it rather than writing one long plan". */
  splitting: string;
}

/** Indented under a numbered step, so the text stays inside it. */
const indent = (text: string) => text.split("\n").map((l) => (l.trim() ? `   ${l}` : "")).join("\n");

/**
 * The words for a tracker kind, on the issue `id`. `comments` is the issue's comments as the
 * tracker gave them, for a tracker the session cannot read (Linear); left out, only the description is named.
 */
export function planWords(tracker: string, id: string, comments?: string): PlanWords {
  if (tracker === "linear") {
    return {
      reading: comments === undefined
        ? "Read the issue: its description is above. Then read the code it touches."
        : `Read the issue: its description is above, and its comments follow, oldest first. You cannot reach Linear from here, so this is all of it.\n\n${indent(comments.trim() || "(no comments)")}\n\n   Then read the code it touches.`,
      writing: `You cannot reach Linear from here: put the issue's whole new description (what the owner wrote kept at the top, then the three parts below) in your last message, between a line \`${PLAN_DESCRIPTION}\` and a line \`${END_PLAN_DESCRIPTION}\`, before the closing \`PLAN READY\` line. Shogun Flow writes it into the issue.`,
      splitting: "You cannot file issues from here, so file nothing: list the parts in a `## Parts` section of the plan, in the order they must be built, each with a title and what it covers, for the owner to file as sub-issues of this one. Shogun Flow builds no issue while an issue blocking it is open, and no parent while its sub-issues are open, so once filed and linked the parts are built in order. Do not queue them: the owner decides what is built.",
    };
  }
  return {
    reading: `Read the issue (\`gh issue view ${id} --comments\`), then the code it touches.`,
    writing: `Write the new description to a file outside the worktree (for example with a heredoc into \`$TMPDIR\`), then \`gh issue edit ${id} --body-file <file>\`.`,
    splitting: `File each part as its own issue (\`gh issue create\`), written up as above, and attach it to this one as a sub-issue: \`gh api -X POST repos/{owner}/{repo}/issues/${id}/sub_issues -F sub_issue_id=<id>\`, where \`<id>\` is the new issue's id, not its number (\`gh api repos/{owner}/{repo}/issues/<n> --jq .id\`). When one part must land before another, link them: \`gh api -X POST repos/{owner}/{repo}/issues/<later>/dependencies/blocked_by -F issue_id=<id of the earlier one>\`. Shogun Flow builds no issue while an issue blocking it is open, and no parent while its sub-issues are open, so the parts are built in order. Do not label them: the owner decides what is built. Say in this issue's plan which parts you filed.`,
  };
}
