// The interfaces the core works through. The core never names a tracker, a code host, an agent
// or a vendor: everything that differs between setups sits behind one of these.
import type { UsageReport } from "./accounts.ts";
import type { Attribution } from "./attribution.ts";
import type { AgentLimit } from "./limit.ts";

export interface Issue {
  /** The tracker's identifier, as text: GitHub's number ("42"), Linear's key ("ENG-123"). */
  id: string;
  title: string;
  body: string;
  url: string;
  labels: string[];
  /** Open issues that block this one, by id; left out when the tracker does not say. */
  blockedBy?: string[];
  /** Its open sub-issues, by id; left out when the tracker does not say. */
  openChildren?: string[];
  /** The tracker's workflow state, by name (`Backlog`, `In Progress`); left out where the tracker has none (GitHub). */
  state?: string;
  /** True when the issue is closed; left out when the tracker does not say. */
  closed?: boolean;
  /** When it closed, in milliseconds; null while it is open, left out when the tracker does not say. */
  closedAt?: number | null;
  /** The tracker's estimate in points (Linear's), read as a tier (`src/core/tiers.ts`); left out where the tracker has none, or none is set. */
  estimate?: number | null;
}

export type Checks = "green" | "red" | "pending" | "none";

export interface PrState {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  checks: Checks;
  /** When it merged, if the code host says. */
  mergedAt?: number | null;
  /** The branch it comes from. */
  branch: string;
  /** The commit at the tip of that branch. */
  head: string;
  /** When the head commit was made; null when the code host cannot say. */
  headAt?: number | null;
  /** Whether it merges into its base without conflicts; null while the code host does not know. */
  mergeable: boolean | null;
  /** The owner marked it to stay unmerged until they say so. */
  held: boolean;
  /** Still a draft, which the code host will not merge; left out when the code host has no drafts. */
  draft?: boolean;
  /** The paths its diff changes; null when the code host could not list them all. */
  files: string[] | null;
  /** The names of its checks that fail; left out when the code host does not name them. */
  failed?: string[];
  /** The names of its checks that have not finished; left out when the code host does not name them. */
  pending?: string[];
  /** Its commits, oldest first, when the code host lists them (the last hundred at most). */
  commits?: PrCommit[];
}

/** One commit of a pull request. */
export interface PrCommit {
  sha: string;
  /** When it was made; null when the code host cannot say. */
  at: number | null;
  /** Its message's first line. */
  subject: string;
}

/** One comment on a pull request: a conversation comment or a review's own text. */
export interface PrComment {
  by: string;
  at: number | null;
  text: string;
}

/** The base branch's checks at its head: what a red pull request is compared with. */
/** One deploy on the base branch, as the code host lists it: a run of the deploy workflow, or a commit's deploy status. */
export interface DeployRun {
  id: number;
  name: string;
  status: "queued" | "in_progress" | "completed";
  /** Null until it completed. */
  conclusion: "success" | "failure" | "cancelled" | "skipped" | "timed_out" | "neutral" | null;
  head: string;
  startedAt: number;
  finishedAt: number | null;
  url: string;
  /** On a red workflow run whose deploy job passed: the later jobs that failed (`failedAfterDeploy`); the release is live. */
  afterDeploy?: string[] | null;
}

/** One job of a workflow run: its name and, once it completed, its conclusion in lower case. */
export interface DeployJob {
  name: string;
  conclusion: string | null;
}

export interface BaseChecks {
  /** The commit at the tip of the base branch. */
  head: string;
  checks: Checks;
  /** The names of the checks that fail there. */
  failed: string[];
  /** The names of the checks that finished there, whatever their verdict; unset when the code host cannot say. */
  done?: string[];
  /** The commit's address, for the fixer's prompt. */
  url: string;
}

export type MergeMethod = "squash" | "merge" | "rebase";

/** Where work comes from and where its status goes. Issues are named by their `id`. */
export interface Tracker {
  readonly kind: string;
  /** A sign of activity on the project (a run at work, the owner on its page, a hook): a tracker that reads a quiet project less often reads this one at its usual pace again. */
  active?(): void;
  /** Makes what the tracker needs (labels); returns what it created. */
  setup(): Promise<string[]>;
  /** Issues marked ready, oldest first, each with what it waits for (`blockedBy`, `openChildren`) when the tracker knows. */
  ready(): Promise<Issue[]>;
  /** Issues marked to be planned, oldest first. */
  toPlan(): Promise<Issue[]>;
  /** The "next" list: issues the owner lined up to be pulled into the queue as it empties, in the tracker's own order. */
  next(): Promise<Issue[]>;
  issue(id: string): Promise<Issue | null>;
  /** A run took the issue: it leaves the ready queue and the plan queue. */
  claim(issue: string, note: string): Promise<void>;
  /** The owner chose to build a plan: the issue joins the ready queue. */
  markReady(issue: string, note: string): Promise<void>;
  /** Every open issue, oldest first, with its labels, its description and what it waits for (`blockedBy`, `openChildren`) when the tracker knows. */
  open(): Promise<Issue[]>;
  /** The owner queued the issue from the board: to be built (it joins the ready queue), to be planned first, or off both queues; `later` and `wont-do` are the product manager's accepted moves, off every queue and the next list. */
  mark(issue: string, as: "ready" | "plan" | "off" | "waiting" | "next" | "later" | "wont-do", note: string): Promise<void>;
  /** Files a new issue with the owner's title and description, on no queue; the issue as filed. Left out, the tracker cannot file one from the board. */
  create?(title: string, body: string): Promise<Issue>;
  /** Closes the issue with the note as a comment: a duplicate of `of` when given (the product manager's accepted move), else dropped (the board's drop). Left out, duplicates are only commented. */
  close?(issue: string, note: string, of?: string): Promise<void>;
  /** Closes the issue as done, the note always its comment: the owner did their own task. Left out, a task card offers no Done. */
  complete?(issue: string, note: string): Promise<void>;
  /** Puts one label on the issue (made first where the tracker needs it), the note always its comment. Left out, a builder's follow-up stays a report card. */
  label?(issue: string, label: string, note: string): Promise<void>;
  /** Takes one label off the issue, commenting when issue comments are on. Left out, a task card offers no Not mine. */
  unlabel?(issue: string, label: string, note: string): Promise<void>;
  /** The run ended on a pull request for the owner to review. */
  handOver(issue: string, pr: number, note: string): Promise<void>;
  /** The run ended without one; the issue does not go back to ready on its own. */
  release(issue: string, note: string): Promise<void>;
  /** The run's pull request was merged: nothing is left for the owner on the issue. */
  merged(issue: string, pr: number, note: string): Promise<void>;
  /** The owner reverted the issue's merged pull request: the issue is open again, off both queues, with the note as a comment. */
  reopen(issue: string, note: string): Promise<void>;
  /** Open issues marked as worked on by an agent, by id: a daemon going live reads them to find another daemon on the project. Left out, it cannot tell. */
  working?(): Promise<string[]>;
  /**
   * Replaces the issue's description: the planner's plan, for a tracker its session cannot reach.
   * Left out, the planner writes the plan into the issue itself (GitHub, through `gh`).
   */
  describe?(issue: string, body: string): Promise<void>;
  /** The issue's comments, oldest first, as plain text (author, date, body), cut to a few: for a planner that cannot read them itself, and a run's `shogun-issue view`. */
  comments?(issue: string): Promise<string>;
  /** Comments on any issue of the project's tracker (a run's `shogun-issue comment`), always: whatever `tracker.comment` says. Left out, a run cannot comment through it. */
  comment?(issue: string, body: string): Promise<void>;
  /** Issues in any state whose title matches the words, newest first, at most `limit` (a run's `shogun-issue list --search`). Left out, a run cannot search. */
  search?(words: string, limit: number): Promise<Issue[]>;
  /** The issues in the parking states the config names (Linear's later, won't-do and waiting states), whatever type the tracker gives those states. Left out where a parked issue is open, and in `open()` already (GitHub). */
  parked?(): Promise<Issue[]>;
  /**
   * The planner ended: `planned` on `PLAN READY`, `blocked` on `PLAN BLOCKED`. `ready` when the
   * issue was moved to the ready queue (nothing more to ask), `moved` when it moved elsewhere,
   * `none` when the tracker moves nothing on a plan's end.
   */
  planEnded?(issue: string, as: "planned" | "blocked", note: string): Promise<"ready" | "moved" | "none">;
}

/** Where the code and its pull requests live. */
export interface CodeHost {
  readonly kind: string;
  /** A sign of activity (an agent's hook, the owner's click): what a pass just read of a pull request is read again. */
  active?(): void;
  repoInfo(): Promise<{ slug: string; baseBranch: string }>;
  /** Makes what the code host needs (the hold label); returns what it created. */
  setup(): Promise<string[]>;
  prForBranch(branch: string): Promise<number | null>;
  /** Null only when the pull request does not exist; throw when the code host could not answer. */
  pr(number: number): Promise<PrState | null>;
  /** Merges the pull request if `head` is still its head commit; throws with the reason when the code host refuses. */
  merge(pr: number, method: MergeMethod, head: string): Promise<void>;
  /** Takes the pull request out of draft, which a merge needs; throws with the reason when the code host refuses. Left out, the code host has no drafts. */
  readyForReview?(pr: number): Promise<void>;
  /**
   * Brings the base branch into the pull request's branch with a merge commit, if `head` is still
   * its head; never a rebase or a force-push. The code host may make the commit a moment later.
   * Throws with the reason when it refuses (a conflict, nothing to update).
   */
  updateBranch(pr: number, head: string): Promise<void>;
  /** The pull request's last comments and reviews' own words, oldest first, `limit` at most; one read. Left out, nobody reads them for a session. */
  prComments?(pr: number, limit: number): Promise<PrComment[]>;
  /** Whether the base branch has commits that `head`, the pull request's head, does not: what passed its checks was not tested against the base as it is now. */
  behind(pr: number, head: string): Promise<boolean>;
  /** The files of the pull request's own diff that the commits from `from` to `to` change. */
  touched(pr: number, from: string, to: string): Promise<string[]>;
  /**
   * Opens a pull request that reverts a merged one, titled `Revert #N: <its title>`, on a branch of
   * its own from the base. Throws with the reason when the code host refuses (a revert that conflicts
   * is never forced).
   */
  revert(pr: number): Promise<{ number: number; url: string; branch: string }>;
  /**
   * Whether the repository's pull requests get checks: a workflow that runs on pull requests, or
   * checks on its recent pull requests. Checks not reported yet are then late, not missing. Throws
   * when it cannot be told; a code host without it runs no checks.
   */
  checksExpected?(): Promise<boolean>;
  /**
   * The base branch's checks at its head, with the names of the failing ones. A code host without it never
   * finds the base red. Checks that do not test the code are left out: the jobs of the deploy workflow
   * (`deployWorkflow`, the deploy card's) and a job that failed in a setup step, before any test ran.
   */
  baseChecks?(base: string, deployWorkflow?: string | null): Promise<BaseChecks>;
  /** Runs the pull request's failing checks again at its head, for one whose base went green without moving. Throws with the reason when it cannot. */
  rerunChecks?(pr: number): Promise<void>;
  /** For a parked issue's probe: the state of an issue in any repository the login can read; null when it cannot be read. */
  issueState?(repo: string, number: number): Promise<"open" | "closed" | null>;
  /** For a parked issue's probe: the state of a pull request in any repository the login can read; null when it cannot be read. */
  prState?(repo: string, number: number): Promise<"open" | "closed" | "merged" | null>;
  /** The runs of the deploy workflow (its file name or name) on the base branch started since `since`, newest first. */
  deploys?(workflow: string, base: string, since: number): Promise<DeployRun[]>;
  /** The base branch's commits since `since` that carry the commit status `context`, one deploy each (`codeHost.deployStatus`); newest first. */
  deployStatuses?(context: string, base: string, since: number): Promise<DeployRun[]>;
  /** The jobs of a workflow run (a failed deploy), each with its conclusion. */
  deployJobs?(runId: number): Promise<DeployJob[]>;
  /** Starts a workflow run again (a failed deploy), or only its failed jobs; throws with the reason when the code host refuses. */
  rerunWorkflow?(runId: number, failedOnly?: boolean): Promise<void>;
  /** Opens a pull request from a branch on the remote into `base` (a merge train's); throws with the reason when the code host refuses. Left out, no train runs. */
  openPr?(o: { branch: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }>;
  /** Closes a pull request without merging it, with a comment saying why (one whose commits reached the base on a merge train). */
  closePr?(pr: number, comment: string): Promise<void>;
}

/** Where a run happens. */
export interface Workspace {
  readonly kind: string;
  /**
   * The run's checkout on its branch, made on first use and reused after. A read-only run gets a
   * checkout of its own, at the branch's pushed tip, apart from the one the branch is worked on in.
   */
  prepare(issue: string, branch: string, readOnly?: boolean, runId?: string): Promise<string>;
  /** Checks out what the checkout's repository declares under it; one line per path checked out or not. */
  submodules?(dir: string): Promise<string[]>;
  /** The paths of the submodules the base branch declares at its tip; throws when they cannot be read. */
  submodulePaths?(): Promise<string[]>;
  /** The commit a checkout is at; null when it cannot be told. */
  head(dir: string): Promise<string | null>;
  /** Drops the checkout once the run is over; one holding uncommitted work stays. */
  release(issue: string, readOnly?: boolean, runId?: string): Promise<string>;
  /**
   * Lends a read-only checkout the dependencies the issue's own checkout installed, where their
   * lockfiles match; the package folders lent to (`.` for the root). Nothing when that checkout is gone.
   */
  lendDeps?(issue: string, dir: string): Promise<string[]>;
  /** The read-only checkouts that hold dependencies lent from this one: it stays while they are there. */
  lentTo?(dir: string): Promise<string[]>;
  /** The checkouts under its root, whatever made them: for the sweep and the Machine page. */
  list?(): Promise<Array<{ name: string; dir: string }>>;
  /** Drops a checkout by its name, whatever it holds; the note says what happened. */
  remove?(name: string): Promise<string>;
  /**
   * A shared checkout to read from, never a run's: one per `name` (`cto`, `triage`), detached, moved
   * to `want` before each use: the commit when the repository has it, else the branch's tip on
   * origin, else the base branch's. A fetch that fails falls back to what the repository has. Null
   * when no checkout could be made; `wanted` is false when it is not at what was asked.
   */
  reading?(name: string, want: { sha?: string | null; branch?: string | null; pr?: number | null }): Promise<ReadingCheckout | null>;
  /** Drops the reading checkouts, which are made again on their next use; the notes say what happened. */
  dropReading?(): Promise<string[]>;
}

/** A shared reading checkout as it stands (`Workspace.reading`). */
export interface ReadingCheckout {
  dir: string;
  /** The commit it is at; null when it cannot be told. */
  at: string | null;
  /** Whether it is at the commit or branch asked for; false on the base branch's tip or on what it held before. */
  wanted: boolean;
}

export interface AskQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: Array<{ label: string; description?: string }>;
}

/** What an agent reports, in the core's terms. */
export type AgentSignal =
  | { kind: "started"; sessionId: string | null }
  | { kind: "prompt"; text: string }
  | { kind: "ask"; questions: AskQuestion[] }
  | { kind: "ask-answered" }
  | { kind: "tool"; summary: string }
  /** What a shell command of the session printed, as its hook carried it out: the sandbox probe's result travels in it (`SandboxProbe.offer`). */
  | { kind: "output"; text: string; toolUseId: string | null; command?: string; errors?: string }
  | { kind: "permission"; message: string }
  /** A git commit the guard made outside the sandbox for the session (a Codex session's lone `git commit`): its exit status and its first line; `dir`, the submodule of the worktree it was made in. */
  | { kind: "guard-commit"; verb: "commit" | "push"; exit: number; line: string; dir?: string }
  | { kind: "progress"; stage: string }
  | { kind: "pr"; number: number }
  | { kind: "turn-end"; message: string }
  /** The account's windows as the agent's own status line reports them after a turn; `account` is the one the session was launched on, when the pool names one. */
  | { kind: "usage"; report: UsageReport; account: string | null }
  | { kind: "ended"; reason: string };

export type Permissions = "auto" | "ask";

/** Tokens a session used: input apart from what was read from or written to the prompt cache. */
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** A session's usage so far, from one source the agent keeps (a transcript), and the model it last used. */
export interface SessionUsage extends Usage {
  /** Which conversation the totals are for: a run whose session is replaced by a fresh one has several. */
  source: string;
  model: string | null;
}

/** An MCP server a session may use: a command it starts, or a URL it reaches. Its tools run outside the sandbox and the guard. */
export type McpServer = { command: string; args: string[] } | { type: "http" | "sse"; url: string };

export interface LaunchRequest {
  runId: string;
  /** The session's display name. */
  name: string;
  runDir: string;
  workdir: string;
  promptFile: string;
  permissions: Permissions;
  model: string | null;
  /** The effort the session runs at, in the agent's own words (Claude Code's `--effort`, Codex's `model_reasoning_effort`); null or left out, the agent's default. */
  effort?: string | null;
  env: Record<string, string>;
  /** Variables the session starts with only where its environment does not set them already (`defaultLines`): the cap on its test runners' workers. */
  envDefaults?: Record<string, string>;
  /** The shell command that forwards one of the agent's events to the daemon. */
  hookCommand(event: string): string;
  /** The shell command that vets a shell command before the agent runs it. */
  guardCommand: string;
  /** The shell command the agent's status line runs after each turn, when it has one: it reports the account's windows to the daemon and prints one line. */
  statusCommand?: string;
  /** The shell command that prints a secret set on the board for sessions (`OPENAI_API_KEY`), or nothing. */
  secretCommand?(name: string): string;
  /**
   * The project's environment file: `command` prints its variables as `export` lines and fails
   * when the file cannot be read. They go first, so the run's own variables win over them.
   */
  envFile?: { path: string; command: string };
  /**
   * The secrets the owner granted to this run (`Grants`): `command` prints them as `export` lines,
   * read at launch after the environment file's, so no value is written into the script.
   */
  grants?: { command: string };
  /** The run reads and reports only: the session gets no tool that changes files. */
  readOnly?: boolean;
  /**
   * The account the session runs on, when the owner keeps several: where its login lives (a config
   * folder for Claude Code, a home for Codex). The session may read that one and no other account's.
   */
  account?: { name: string; configDir?: string; home?: string };
  /** The owner's standing notes for the project (`<project>:notes`): told to the session after shogun-flow's own notes. */
  notes?: string;
  /** Files no tool of the session may read, beyond the secret store and the environment file. */
  unreadable?: string[];
  /** Hosts the session's shell may reach beyond GitHub and the package registries (`agent.hosts`). */
  hosts?: string[];
  /**
   * The project's local stack, open to this session (`agent.localStack`, turned on on this machine):
   * its shell may bind and reach local ports, and starts the app on `ports` (`42010-42019`). Left out,
   * nothing on this machine is reachable. Only a run's session gets it.
   */
  localStack?: { ports: string };
  /**
   * The MCP servers the session may use, by name (`agent.mcpServers`); left out, none. No other
   * server reaches it: not the owner's, the repository's or a plugin's.
   */
  mcpServers?: Record<string, McpServer>;
  /** What commits and pull requests say about the agent (`src/core/attribution.ts`); left out, the agent's own default. */
  attribution?: Attribution;
  /** Folders no tool of the session may read or change: every run's folder, the session's own among them. */
  closedDirs?: string[];
  /**
   * Set when the run's session died and a new one takes over. An agent that can pick its own
   * conversation up again does so from `sessionId`; otherwise it starts from `promptFile`, which
   * then says that work is already in progress. `sessionId` is null when there is no conversation
   * or the last try to pick it up died at once.
   */
  resume?: { sessionId: string | null; note?: string };
}

/**
 * The secrets a project's owner grants to one blocked run (`src/grants.ts` on the machine). Names
 * cross it; values only for the scrub (`values`), which the run manager keeps in memory alone.
 */
export interface Grants {
  /** Why a name is never granted (a GitHub login, shogun-flow's own, a session marker), or null. */
  refusal(name: string): string | null;
  /** Whether the project keeps a value for the name: its own entry in the store, or its environment file. */
  kept(name: string): boolean;
  /** The command a launch script reads the names' values from as `export` lines; null for none. */
  command(names: string[]): string | null;
  /** The values kept for the names, for the scrub. */
  values(names: string[]): Array<{ name: string; value: string }>;
}

/** Who does the work and how it reports. */
export interface Agent {
  readonly kind: string;
  /** Hosts its sandbox permits without project settings. */
  readonly allowedHosts?: readonly string[];
  /** The CLI the agent needs on PATH. */
  readonly bin: string;
  /** How to install the CLI, the arguments that exit 0 only when it is logged in, and how to log in. */
  readonly setup: { install: string; status: string[]; login: string };
  /**
   * What the agent's sandbox needs on a platform, beyond the CLI: the programs it runs and how to
   * install them. Without them the agent will not start a session.
   */
  readonly sandboxNeeds?: Partial<Record<NodeJS.Platform, { bins: string[]; install: string }>>;
  /** How a role's prompt tells this agent to ask the owner a question (its `{{ask}}`): one clause, lowercase. */
  readonly ask: string;
  /** Questions end the turn as text with lettered options (`textQuestion`), and an answer is typed back, not picked on screen. */
  readonly asksInText?: boolean;
  /** How it works differently from Claude Code, said up front where it is chosen: setup's agent step and `doctor`. */
  readonly differences?: string[];
  /** Files to write into the run's directory and the script that starts the session. */
  launch(req: LaunchRequest): { files: Record<string, string>; script: string };
  /** Turns one of the agent's own events into signals. */
  signals(event: string, payload: Record<string, unknown>): AgentSignal[];
  /** Keys that pick option `index` in a list the agent shows on screen. */
  selectKeys(index: number): string[];
  /** Keys that close such a list without choosing. */
  cancelKeys(): string[];
  /** Whether the screen shows the agent working, as opposed to waiting for input. */
  busy(screen: string): boolean;
  /** The agent's own background work the screen shows running (`1 shell, 1 monitor`); null when none runs. */
  background?(screen: string): string | null;
  /**
   * The agent's own warning about the mode a session with prompts off was launched in, which it goes
   * past on its own: the index of the choice that goes on; null for any other screen.
   */
  consent?(screen: string): number | null;
  /** The error a turn stopped on when the agent could not reach its model's API (a message or a screen); null otherwise. */
  apiError(text: string): string | null;
  /** The usage limit a session stopped on (a message or a screen), with the reset time when one is given; null otherwise. */
  limit?(text: string, now: number): AgentLimit | null;
  /** Whether the agent's API answers again from this machine. */
  reachable(): Promise<boolean>;
  /**
   * The tokens the session has used so far, when this event's payload says where to read them;
   * null otherwise. Reading again gives the same totals: nothing is counted twice.
   */
  usage?(payload: Record<string, unknown>): SessionUsage | null;
  /** The last thing the agent said, read from its transcript (a hook payload's `transcript_path`); "" when there is none. */
  lastMessage?(transcriptPath: string): string;
  /**
   * A headless one-shot session that reads and answers (triage): the run's sandbox and guard, no
   * tool that writes, no hooks to the daemon, its stream on stdout; it ends on its own. An agent
   * without it runs no triage.
   */
  oneShotLaunch?(req: LaunchRequest, o: { maxTurns: number; comment: string }): { files: Record<string, string>; script: string };
  /**
   * The account's usage windows, asked of the agent's own CLI without a session (Codex's app-server);
   * null when it cannot say. An agent without it is measured from its sessions' status lines alone.
   */
  rateLimits?(account: { configDir?: string; home?: string }): Promise<UsageReport | null>;
  /**
   * The models the agent offers on the account (the owner's own login when null), as its CLI takes
   * them; null when it cannot say. A model the setup names outside the list is warned of by the
   * checks and dropped at launch for the agent's default (`unknownModels`). An agent without it is
   * taken to offer any.
   */
  models?(account: { configDir?: string; home?: string } | null): string[] | null;
  /**
   * Why the agent cannot work in this checkout, in a few words; null when it can. Codex: its config
   * does not load there (`codex mcp list --json` with the account's home), or a commit made the way a
   * session makes one fails (`codexCommitReady`: signing that needs a closed path, a commit hook
   * that writes outside the worktree). Asked before an `auto` builder lands on the agent
   * (`src/core/auto.ts`), and the run goes on the base agent instead. An agent without it is taken to be ready.
   */
  ready?(workdir: string, account: { configDir?: string; home?: string; provider?: "bedrock"; aws?: { profile: string; region: string } } | null, o?: { mcpServers?: Record<string, McpServer>; model?: string }): Promise<string | null>;
  /** How text typed into a session is submitted, when Enter after the text is not enough (`Sessions.sendText`). */
  readonly typing?: Typing;
}

/** How text typed into an agent's input is submitted. */
export interface Typing {
  /**
   * A space after the text, so a completion list its last word opens (Codex's `@` files, `$` skills)
   * is closed before Enter, which would otherwise pick from it and leave the text unsent.
   */
  trailingSpace?: boolean;
  /** Whether the screen still shows the text in the agent's input, unsent: Enter is then sent once more. */
  unsent?(screen: string, text: string): boolean;
}

/** Where sessions live, so they outlive the daemon. */
export interface Sessions {
  start(name: string, cwd: string, script: string): Promise<void>;
  list(): Promise<Map<string, { dead: boolean; exitStatus: number | null }>>;
  capture(name: string, lines?: number): Promise<string>;
  /** Types `text` into the session and submits it, the way the session's agent takes input (`typing`). */
  sendText(name: string, text: string, typing?: Typing): Promise<void>;
  sendKeys(name: string, keys: string[]): Promise<void>;
  kill(name: string): Promise<void>;
  attachCommand(name: string): string;
}

export type RunStatus =
  | "starting"
  | "working"
  | "waiting" // a card is open and the session is held on it
  | "idle" // the turn ended without an outcome
  | "checking" // a pull request is open, its checks are running
  | "done"
  | "failed"
  | "stopped";

/** The line a run shows while it waits on its own background work (a shell, a monitor, a subagent). */
export const ON_BACKGROUND = "waiting on its background job";
/** The line a run shows while its session is stopped on the agent's usage limit: it resumes on its own. */
export const ON_LIMIT = "stopped on the usage limit";
/** How long a pull request waits for checks that have not started, in a repository whose pull requests get them; and how long the code host may not answer before Home calls it a stall. */
export const NO_CHECKS_MS = 15 * 60_000;
/** The `checks.wait` line of a run whose pull request the code host could not be asked about. */
export const noAnswer = (pr: number | null) => `pull request #${pr}: the code host did not answer`;

/** Why `Workspace.release` keeps an issue's checkout: a read-only checkout holds dependencies lent from it (`lendDeps`). */
export const DEPS_LENT = "a read-only checkout uses its node_modules";

export const LIVE: RunStatus[] =["starting", "working", "waiting", "idle", "checking"];

export interface Run {
  id: string;
  project: string;
  /** The issue's id in the tracker. */
  issue: string;
  title: string;
  url: string;
  role: string;
  role_version: string;
  agent: string;
  status: RunStatus;
  stage: string | null;
  pr: number | null;
  branch: string;
  workdir: string;
  session: string;
  session_id: string | null;
  /** Times a new session took over after the run's session died. */
  resumes: number;
  /** When a session picking the run's conversation up again was last started; null after a fresh start. */
  resumed_at: number | null;
  last_message: string | null;
  outcome: string | null;
  started_at: number;
  ended_at: number | null;
  last_event_at: number;
  /** When a finished run's session and workspace were let go. */
  cleaned_at: number | null;
  /** When the run's pull request merged. */
  merged_at: number | null;
  /** When the run's pull request was closed without merging. */
  pr_closed_at: number | null;
  /** The commit a reviewer's checkout was at when its run started: the commit it read. */
  head: string | null;
  /** Tokens the run's sessions used, summed over them. */
  tokens_in: number;
  tokens_out: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  /** The model the run's session last used, as the agent names it. */
  model: string | null;
  /** The account the run's session is on (`src/core/accounts.ts`); null on the owner's own login. */
  account: string | null;
  /** On the owner's revert: the merged pull request its pull request reverts. Never merged on its own. */
  reverts?: number | null;
  /** The issue's tier the run started on (`src/core/tiers.ts`): what picked its model and effort; null on a run with no issue of its own. */
  tier?: "low" | "medium" | "high" | "xhigh" | null;
  /** The ports the run's local stack may use (`42010-42019`, `src/core/ports.ts`), kept across its sessions; null when the stack is off for it. */
  ports?: string | null;
}

/** A finished run with how often the owner stepped in on it. */
export type FinishedRun = Run & { touches: number };

/** Touches per merged pull request over the last `days`. */
export interface TouchStats {
  days: number;
  merged: number;
  touches: number;
}

/** A merged pull request with the owner's touches and the tokens over the runs that led to it, as the stats count them. */
/** Where a merged pull request's deploy stands, as the `shipped` table keeps it. */
export interface ShippedRow {
  project: string;
  pr: number;
  merged_at: number;
  state: "live" | "deploying" | "failed" | "waiting";
  live_at: number | null;
  deploy_run: number | null;
  deploy_url: string | null;
  updated_at: number;
}

/** A merged pull request's deploy on Done: its state in words, when it went live, the deploy's address. */
export interface Deploy {
  state: ShippedRow["state"];
  words: string;
  liveAt: number | null;
  url: string | null;
}

export interface MergedPr extends Usage {
  /** Its deploy, when the project follows deploys (`codeHost.deployWorkflow` or `codeHost.deployStatus`); absent otherwise. */
  deploy?: Deploy;
  project: string;
  issue: string;
  title: string;
  /** The issue's address. */
  url: string;
  pr: number;
  merged_at: number;
  /** The run that handed it over. */
  run_id: string;
  touches: number;
  /** Merged by the daemon on its own (auto-merge), not by the owner. */
  auto: boolean;
  /** The pull request it reverts, when it is a revert. */
  reverts: number | null;
  /** The revert pull request opened for it and not closed, when the owner reverted it. */
  reverted_by: number | null;
}

/** Tokens per merged pull request over the last `days`: the sums over the runs that led to them. */
export interface TokenStats extends Usage {
  days: number;
  merged: number;
}

/**
 * `proposal`: a change HR made that only the owner applies; its run is HR's session. `stuck`: a
 * ready issue waits for an issue nobody queued (the dispatcher's, on no run), or a run moved
 * between accounts twice within an hour and hit its usage limit again (on that run). `task`: an
 * open issue labelled human task, the owner's own to do and no agent's (on no run; `src/core/tasks.ts`).
 */
export type CardKind = "ask" | "permission" | "screen" | "idle" | "blocked" | "report" | "plan" | "failed" | "proposal" | "suggestion" | "stuck" | "task";

/** The cards a run stands still on until the owner answers: with one open, a run not at work holds no place under a cap (`Db.waitingRuns`). */
export const OWNER_WAITS: CardKind[] = ["ask", "permission", "screen", "idle", "blocked", "plan", "stuck"];

/**
 * What triage made of a card: `handled` (answered on the owner's behalf), `question` (rewritten as
 * one plain question), `note` (closed, a line on the board), `waits` (closed, the issue parked on the
 * project's own work it waits for), `failed` (it went through as written).
 */
export type TriageVerdict = "handled" | "question" | "note" | "waits" | "failed";

export type ReportState = Pick<PrState, "head" | "checks" | "mergeable">;

export interface Choice {
  label: string;
  description?: string;
  /** Names requested by this secret card, independent of later answers on the same run. */
  secretNames?: string[];
  /** The command that attaches a terminal to the owner's own session this choice is about (`RunManager.byHand`): the inbox shows it under the buttons. */
  attach?: string;
  /** The owner types the answer rather than clicking it: the inbox shows the text field with the choice's description as its hint. */
  takesText?: boolean;
  /** It starts a run or merges, so the inbox asks for a second press of its key or button before it acts (`pressChoice`). */
  confirm?: boolean;
}

export interface Card {
  id: number;
  project: string;
  /** The run it is about; null for the dispatcher's own (`stuck`) and the owner's tasks (`task`), which are about an issue. */
  run_id: string | null;
  /** The issue a card without a run is about. */
  issue: string | null;
  ts: number;
  kind: CardKind;
  /** On a card without a run, the first line names the issue (`#204 Fix the widget`) and the rest is the question. */
  question: string;
  detail: string | null;
  choices: Choice[];
  /** Index of the choice the agent recommends. */
  recommended: number | null;
  /** `pending`: triage reads it; it reaches neither the inbox nor the phone until it has. */
  status: "open" | "pending" | "answered" | "dismissed";
  answer: string | null;
  answered_at: number | null;
  /** What triage made of it; null when triage never read it. */
  triage: TriageVerdict | null;
  /** The card as the agent wrote it, kept when triage rewrote it, so the owner can still read the agent's note. */
  before: { question: string; detail: string | null; choices: Choice[] } | null;
  /** Pull request state when this report's words were written. */
  report_state?: ReportState | null;
  /** Heads whose changed state triage has already read again. */
  reread_heads?: string[];
  /** The situation in triage's few words, on a card it handled or asked about: what a rule is made of. */
  pattern?: string | null;
  /** The owner snoozed it: out of the inbox, the counts and the phone until then, back as new after. Null otherwise. */
  snoozed_until?: number | null;
  /** What the CTO made of it (`src/core/cto.ts`); null when the CTO never read it. */
  cto?: CtoRecord | null;
  /** What the verifier made of the checks a merge left (`src/core/verifier.ts`); null when it never took the card. */
  verify?: VerifyRecord | null;
}

/** One check a merge left, as the verifier classified it and the gate (`checkVerify`) let it stand. */
export interface VerifiedCheck {
  /** The check as the builder wrote it. */
  check: string;
  /** `done`: it ran and passed, with the evidence; `failed`: it ran and did not, with what was seen; `yours`: only a person can do it. */
  status: "done" | "failed" | "yours";
  /** The command it ran, for `done` and `failed`; for `yours`, the one behind the part of the check it could make (a read of the code or of GitHub). */
  command?: string;
  /** The lines of its output that prove it. */
  lines?: string[];
  /** What it saw, for `failed`; for `yours`, what the part it could make showed. */
  saw?: string;
  /** Why it is the owner's, for `yours`. */
  why?: string;
  /** For `yours`: exactly what was missing to run it here (the tool, the access, the person's eye). */
  missing?: string;
}

/**
 * The verifier's reading of a follow-up card, kept on it. `waiting`: in the project's line; `running`:
 * its session is at work; `done`: every check passed and the card closed itself; `failed`: a check
 * failed and the card went to the owner rewritten; `yours`: what is left is the owner's alone;
 * `error`: the verifier itself failed and the card went to the owner as written (`why`).
 */
export interface VerifyRecord {
  state: "waiting" | "running" | "done" | "failed" | "yours" | "error";
  by: "verifier";
  at: number;
  /** The commit of the base branch the checks ran at. */
  commit?: string | null;
  checks?: VerifiedCheck[];
  why?: string;
  /** How many sessions were started on the card: one a daemon restart cut short gets one more, two in all (`VERIFY_TRIES`). Missing on a record from before it was counted. */
  tries?: number;
  /** The session's tokens. */
  tokens?: Usage;
}

/**
 * The CTO's reading of a card, kept on it: `decided` (it answered as the owner's click would),
 * `waits` (it parked the issue on other work), `note` (it closed the card with a line), `escalated`
 * (the card went to the owner, with why) or `failed` (no verdict: the card went to the owner as it
 * was). The first three are decisions made for the owner: the board lists them, and `overruled` is
 * the owner's own answer given after.
 */
export interface CtoRecord {
  /** `skipped`: never read, the gate (`decidable`) kept it for the owner; `why` says which rule. */
  verdict: "decided" | "waits" | "note" | "escalated" | "failed" | "skipped";
  by: "cto";
  at: number;
  /** One sentence for the board and the digest. */
  line: string;
  why: string;
  /** What it looked at before deciding. */
  checked: string[];
  confidence?: string;
  /** What was done: the choice picked, the words told to the session, or what it waits for. */
  answer?: string | null;
  /** The line an escalation would not cross. */
  crosses?: string;
  /** A change of scope it proposes to the owner; never applied. */
  scope?: string;
  /** The session's tokens. */
  tokens?: Usage;
  /** The owner's own answer, given after the decision: whether a live run was told, or why it was too late to change anything. */
  overruled?: { answer: string; at: number; sent: boolean; late: string | null };
}

/**
 * What triage learns from the owner's answers: the same answer, applied by triage on three cards
 * of a kind, is proposed as a rule. `counting`: not three yet; `proposed`: a card asks the owner;
 * `confirmed`: in the role file, applied without a precedent; `declined`: never proposed again;
 * `ask`: a question every time. `overrides`: how often the owner answered a confirmed rule's
 * question otherwise; twice withdraws it, back to `counting` from nothing.
 */
export interface TriageRule {
  id: number;
  project: string;
  kind: CardKind;
  pattern: string;
  answer: string;
  status: "counting" | "proposed" | "confirmed" | "declined" | "ask";
  applied: number;
  /** The cards it was applied to. */
  cards: number[];
  overrides: number;
  /** The proposal card, while one is open. */
  proposal: number | null;
  updated_at: number;
}

/**
 * A line of the chat with HR: what the owner said, what HR said, a question HR asks (`ask`, with
 * its choices, `open` until answered), a change HR made, or a note from shogun-flow.
 */
/** The chats with an agent on the board: HR on Team, the product manager on Plan. */
export type ChatKind = "hr" | "pm";

/** A line of a chat: the owner's, the agent's (`hr`, `pm`), its question (`ask`), a change made, a note. */
export interface HrMessage {
  id: number;
  project: string;
  ts: number;
  who: "owner" | "hr" | "pm" | "ask" | "change" | "note";
  text: string;
  choices: Choice[];
  status: "open" | "answered" | "dismissed" | null;
}

/** A role's runs in a project, from the database. */
export interface RoleStats {
  role: string;
  runs: number;
  live: number;
  done: number;
  failed: number;
  stopped: number;
  /** The owner's touches over every run of the role. */
  touches: number;
  /** The model its latest run reported, when one did. */
  model: string | null;
}

export interface EventRow {
  id: number;
  project: string;
  run_id: string | null;
  ts: number;
  actor: string;
  type: string;
  summary: string;
}

/** How the owner is reached beyond the board. */
export interface Notifier {
  readonly kind: string;
  /** A card opened; `run` is null for one on no run (`stuck`). */
  cardOpened(card: Card, run: Run | null): Promise<void>;
  /** The digest (`src/digest.ts`), one message twice a day; a notifier without it never gets one. */
  digest?(text: string): Promise<void>;
}

/** A card set aside while its pull request is updated, checked or fixed (`Db.holdReports`): snoozed with no time to wake. */
export const HELD = 8_640_000_000_000_000;
/**
 * A merge card whose pull request the owner already clicked merge on, queued until it is up to date and green
 * (`Db.queueReports`, the setting `<project>:merge.owner:<pr>`): out of every count like a held one, folded under
 * `queued` in the inbox, back as a question once the queued merge is refused or dropped.
 */
export const MERGE_QUEUED = HELD - 1;
