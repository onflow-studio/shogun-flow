# Merging

[← README](../README.md)

## Auto-merge

Off by default, and setup does not ask. It is honoured only on a machine where it was turned on, or confirmed: a committed `merge.auto: true` on a fresh machine stays off there until the setup page's "turn it on here" or the switch in settings. Set `merge.auto` to `true` (or turn it on in the board's settings) and Shogun Flow merges a pull request itself, with `merge.method` (`squash`, `merge` or `rebase`), once all of this holds:

- it comes from a run (its branch starts with `shogun/`);
- the reviewer ended on `REVIEW OK`, so `roles.review` must be on;
- nothing was pushed to it since the review: the merge names the commit the reviewer's checkout was at;
- its checks are green (a pull request with no checks is left to you);
- it merges cleanly;
- it does not carry the label `shogun:hold`. Put that label on a pull request to keep it for yourself;
- it does not change the agents' own setup: `.shogun/`, `shogun.config.json`, `.github/workflows/`, `.claude/`, `.codex/` or `.gitmodules` (the submodules runs check out, and where they push), whatever the reviewer says. An agent could otherwise pass its own reviewer or loosen its own checks; the Merge page names the files, and the reviewer calls them out;
- unless the project lets it: `merge.allowSetup` lists the setup a pull request may change and still merge on its own, as path patterns in the syntax of the serial lanes (`*` within a segment, `**` across), say `[".claude/learnings/**", ".claude/rules/**"]` for a repository whose builders add a learnings note and edit a rule in most pull requests. Empty, the default, keeps every setup change for you. A floor stays held whatever a pattern matches: `shogun.config.json`, `.shogun/`, `.github/workflows/`, `.claude/settings*.json`, `.claude/commands/`, `.claude/agents/`, `.claude/hooks/`, `.codex/*.toml`, `.gitmodules` and any hook script (a `hooks`, `githooks` or `.husky` folder, or a script or config file whose name holds `hook`). It is set in `shogun.config.json` only, which itself is never merged on its own, so an agent cannot widen it;
- it does not move a submodule's gitlink (a path the base branch's `.gitmodules` declares): the submodule's own pull request merges first, and merging the superproject first could point it at a commit that merge drops;
- a change to a `CLAUDE.md` or `AGENTS.md` only describes the code: the reviewer reads those files and adds `SETUP DOCS ONLY` after its verdict when the change keeps a description in step (a layout table, a page's description), or `SETUP CHANGES: <what>` when it changes what agents are told to do (a rule, a step, a permission). Without `SETUP DOCS ONLY` the pull request is left to you, and its card says what changes.

A pull request already handed to you is taken back when all of this holds on its current head: the last review passed it (`REVIEW OK`, and none is being read again), its checks are green, the code host says it merges cleanly, and nothing above keeps it for you. The daemon then merges it on its next look at the pull request (every few minutes) and closes its cards as on any merge; its event says that auto-merge took it back. This is how a pull request comes back to the line after a hold label is lifted, `merge.allowSetup` is widened, auto-merge is turned on, or a ci-fixer's push is read and passed. With auto-merge on, a ci-fixer's push over a passed review is read by the reviewers again, since the review has to cover the head that merges. Three things stay with you until a review passes it: a pull request handed over with changes still asked (the review rounds ran out) or never reviewed (a ci-fixer's push on it is not read; ask for a new review with "read it again" on its card), the base branch's own fix (no reviewer reads it, so merging it is your click), and a revert. To keep one for yourself, put `shogun:hold` on it: that is the pin, and the Merge page says `it carries the hold label`. The Merge page says what is still missing for each one (`auto-merge merges it once its checks pass`, `auto-merge leaves it to you: …`).

### A release whose check failed

Where deploys are followed through a workflow (`codeHost.deployWorkflow`), auto-merge does not pile merges on a broken production. When the latest release went live and a job after the deploy job then failed (a smoke check), the failed deploy's card opens, and while it is open:

- reviewed pull requests keep their place in the merge line and wait. Activity says why once per pull request (`merge.wait`: `the last deploy went live and smoke failed after it: auto-merge waits until a deploy passes or the owner answers its card`), and the Merge page says the same on each line;
- a pull request already handed to you is not taken back, and a merge train that is green waits with its riders aboard (`train.held`);
- your own merge click still merges: the hold is on what the daemon does by itself.

It ends with the card: a later deploy passes (the card closes on its own), or you answer or dismiss it (rerun the failed jobs, or give the base to a ci-fixer). If the same check fails again after that, a new card opens and merges wait again. A deploy whose deploy job itself failed left production as it was, so it asks its question and holds nothing.

`merge.holdOnFailedDeploy` is on by default and acts only where `merge.auto` is on; set it to `false` in `shogun.config.json` to let merges go on over a failed check.

The daemon merges, never an agent: the guard keeps refusing `gh pr merge` in every session. It opens no card in your inbox, since nothing is asked of you: the merge goes into the activity feed and onto the Done page, and the issue is updated. When something keeps it from merging (red checks, the hold label), or the merge fails, the pull request is handed to you as usual and its card says why.

Pull requests built in parallel often trip over each other: the first to merge moves the base under the rest. Reviewed pull requests merge one at a time, each waiting in line on its reviewer's run, which keeps its issue's place:

- A branch behind its base is never merged as it is, whether the base branch's protection asks for it or not: the daemon updates the branch through the code host (a merge commit, never a force-push), waits for the checks on the update and merges only when they pass, so what merges was tested against the base as it is now. Red on the update goes to a ci-fixer, then a reviewer, never to the owner. The owner's merge button does the same: the Merge page's line says `updating to main · checks running` until it merges. That still counts as unchanged since the review when no file the pull request changes moved; otherwise a reviewer reads it again, and its configured rounds of changes are still counted.
- When it conflicts, a ci-fixer resolves it at once, in the place its issue holds, ahead of new builds and whatever ran on it today; a reviewer reads what it pushed before it merges. Only a ci-fixer that ends on `BLOCKED` brings it to you, with what it could not resolve.

The Merge page shows the line while it moves: each pull request in it with its place and what it waits for (`next`, `updating its branch`, `waiting for checks`, `merging`), then the ones out of line for now (`conflict: the ci-fixer is at work`, `read again before it merges`), which come back at the end. Home's ready-to-merge stage counts them (`2 in line`), and Activity names each step in plain words.

## The merge train

For a repository whose full checks are slow and whose pull requests are many and small. Off by default, and it acts only where auto-merge does (`merge.auto` on on this machine, the project live): the train changes how a pull request reaches the merge, never who may merge or what auto-merge refuses.

```json
"merge": { "auto": true, "train": { "on": true, "max": 5, "waitMinutes": 3, "slow": ["E2E (*)"], "reruns": 1 } }
```

With `merge.train.on`:

- A pull request is read on its fast checks. `slow` names the checks the train owns (the whole name, any case, `*` for any run of characters): a pull request neither waits for them nor is red on them, so it goes to the reviewer, and into the merge line, as soon as the others are green. Any check not named is fast, so a check added to the workflows is asked of every pull request until you give it to the train. Where the slow checks do not run on ordinary pull requests at all, `slow` only has to name the ones that still show as expected.
- A reviewed pull request is not merged alone. Everything auto-merge asks still holds (passed by the reviewer, unchanged since, no conflict with the base, no hold label, no change to the agents' setup, no submodule move): what it keeps for you never rides a train, and is handed to you as before. One it finds nothing against waits for a train.
- The daemon builds the train in a checkout of its own (`.shogun/train`, never a run's worktree): the base branch's tip, then each waiting pull request merged in the line's order with a merge commit, pushed as `shogun/train-<n>`. One whose branch moved since the review, or that conflicts with the ones ahead of it, is left out and takes the next train; once the train it conflicted with is in the base it conflicts with the base, and a ci-fixer resolves it as today.
- A train carries `max` pull requests (5). It leaves at once when it is full or when no reviewer is still reading another pull request; else it waits `waitMinutes` (3) for more. One train is out at a time.
- The train gets the full checks once, on a pull request of its own from `shogun/train-<n>` into the base, opened right after the push and titled `Train 7: #41, #42`.
- Green, and the base did not move meanwhile: the train's pull request is merged with a merge commit, one merge for all. Each rider's commits are then in the base, so the code host marks each rider's pull request merged and closes its issue as on any merge; the daemon finishes each in order as a merge it made itself (the `pr.merged` event, the tracker, Done, the roles after a merge). A rider the code host has not marked merged two minutes later is closed with a comment naming the train's pull request, and its issue closed as done. A base that moved while the train was checked forms the train again on the base as it is: what merges was tested against what it merges into.
- Red: the failed checks are run again once (`reruns`, for a flaky one). Red again, the train is split in two, the order kept, and each half is checked as a train of its own, the first half first; a green half merges, a red one is split again. A train of one names its pull request: it goes to a ci-fixer, told which checks failed and on which pull request to read them, then to a reviewer, then onto the next train. Red alone a second time, it is handed to you.
- A check that fails on the base branch too is not the train's: nobody is blamed and nothing is split. The base gets its ci-fixer as any red base does, and the train forms again once the base no longer fails those checks.
- A rider that leaves the line while its train is out (the hold label, a push to its branch, closed) takes the train apart, and it forms again without it.

The Merge page says where each one stands: `on train 7 with #41, #43: the full checks run once for all (#90)`, `waits for the next train (train 7 is being checked)`, `left out of train 7 (it conflicts with #41 ahead of it): it takes the next one`, `its train was red and split in two: its half is checked next`. Activity and the daemon's log name each step: `train.formed`, `train.green`, `train.merged`, `train.red`, `train.rerun`, `train.split`, `train.left`, `train.held` (the base is red), `train.stale` (formed again), `train.stuck`.

You get one card, and only when the rules above cannot go on: the train's branch could not be built or pushed, its pull request could not be opened, got no checks in ten minutes, or is green and could not be merged (a base branch that refuses merge commits, or asks for an approval). Nothing moves on a train until you answer: `try again`, or `merge them one at a time`, which sets the train aside until the merge line is empty, each pull request then waiting for its own full checks as without a train.

The train's state is in the database, so a restart goes on with the train that is out. On a start, a build that was cut short goes back to the line, train branches left behind on the remote are deleted, and the train's checkout is removed. Train branches are the daemon's own: it replaces and deletes them, and never pushes to the base branch.

What the repository's workflows must do:

- Run the full suite on a pull request whose head branch is `shogun/train-*`. A workflow that runs on every pull request already does. Running it on a push to `shogun/train-*` as well is fine: the train's pull request is opened right after the push.
- To save the runners, skip the slow jobs on other pull requests, for instance `if: startsWith(github.head_ref, 'shogun/train-')`. A skipped job passes; a required check that never reports on an ordinary pull request is named in `slow`. Without this the train still spares the base branch its run per merge, but every pull request still pays for the full suite.
- Let the train's pull request be merged with a merge commit by the login the daemon uses, with no approval asked of it. Required checks are those of any pull request into the base.
- Expect one push to the base per train, a merge commit whose tree is the train's head.

Two things stay as they were. A pull request handed to you is merged by your click on its own checks, so one whose slow checks never ran needs them asked for by hand first (a label or a manual run, whatever the workflows offer). And a handed-over pull request auto-merge takes back still merges alone, on all of its checks.

## Merging from the board

The Merge page lists the pull requests handed to you: each with its issue, the reviewer's verdict, its checks, conflicts, the hold label and what auto-merge does with it. Press merge and the daemon merges it through the code host, with `merge.method`, when its checks are green and it has no conflicts. One whose checks still run, that is behind its base or that conflicts is queued instead: it merges as soon as it's up to date and green. Red checks, or none, and the button says why it cannot.

A pull request waiting for you is kept up to date meanwhile, as one in the merge line is: when its base moves, its branch is updated (a merge, no force-push), and a reviewer reads it again when the update touched its files; when it conflicts, a ci-fixer resolves it at once and a reviewer reads what it pushed. Its card stays, with what is being done (`updating to main`, `conflict: the ci-fixer is at work`). A dry run leaves it alone. Unlike auto-merge, your click also merges a pull request that was not reviewed, changed after the review or carries the hold label. The merge goes into the activity feed and closes the run's cards, as an auto-merge does.

A merge that was wrong has a way back: `revert` on a row of Done, or on the merged run's page, asks once more, then the daemon opens a revert pull request through the code host (GitHub's own revert, titled `Revert #N: …`) and opens the issue again, off both queues, with a comment. The revert lands on Merge marked `revert of #N`; auto-merge never takes it and no ci-fixer pushes to it, so it waits for your click. A revert that conflicts is not forced: the board says so and links the pull request to revert by hand.
