// The run lifecycle, the same for every tracker, agent and workspace: start a session on an
// issue, follow what it reports, bring what it needs to the inbox, and end on a green pull
// request that a reviewer has read, handed to the owner. A pull request that turns red while it
// waits for the owner goes to a ci-fixer. Which role runs at each step is the one whose trigger
// names that place; a role on a schedule runs on the project as a whole.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { KIND_TYPES } from "../activity.ts";
import { isQuiet } from "../log.ts";
import { type AuditInput, auditState, parkedAs, type ParkedLabels } from "../audit.ts";
import { standsWords } from "../whatsnext.ts";
import { BASE_FIX, baseCardText, baseIssue, baseVerdict, failsOnBase, latestFailed, RERUN_HELD, saidClears, type SaidHold, short } from "./base.ts";
import { DEPLOY_ITSELF, DEPLOY_WINDOW_MS, deployChanges, type DeployWord, type Episode, episodeDetail, failedAfterDeploy, failedCheck, holdWords, legacyEpisode, passedLast, readEpisode, shippedView, spanWords, withDeploy } from "./deploys.ts";
import { span, WAKE_GRACE_MS } from "./clock.ts";
import { type Db, TOUCH_TYPES } from "./db.ts";
import { type About, blockersCardText, blockersIn, groupBlockers, type Own, type Pairs, pairsOf, queueable, refsText, samePairs, seenBefore, withoutBlockers, withoutIssue } from "./blockers.ts";
import { type Parts, skipLabel, STUCK_PHONE_MS, type Stuck } from "./dispatcher.ts";
import { stackText, type Stack } from "./stack.ts";
import { type Lane, type LaneHold, laneHeld, lanesOf, lanesText, laneText, lanesTouched, matchPath } from "./lanes.ts";
import { TriageLearning } from "./learn.ts";
import { checkCto, CTO_KINDS, READ_ONCE, CTO_TIMEOUT_MS, CTO_TURNS, CTO_WAIT_MAX_MS, type CtoContext, ctoCardText, ctoLine, type CtoLine, ctoRecord, crossesWords, decidable, decisionsText, escalationText, isDecision, overruleText, parseCtoVerdict } from "./cto.ts";
import { takesRecommended } from "./rules.ts";
import { type Account, type AccountPick, type AccountState, type AccountUsage, accountsOf, BALANCE, type Balance, hit as usageHit, KEEP_USAGE_MS, type Kinds, lifted as usageLifted, OPEN, pickAccount, pickLine, readSamples, readUsage, rehomeLine, rehomeMove, reported as usageReported, samplesKey, type UsageReport, usageChanged, usageKey } from "./accounts.ts";
import { AGENT_READY_MS, agentKinds, isAuto, notReadyLine, promptFor } from "./auto.ts";
import { type AgentLimit, limitLine, type LimitState } from "./limit.ts";
import { allowedBy, allowLabel, allowedNote, ANOTHER_SOURCE, anotherSourceText, hostOfChoice, namesHost, refusedHosts } from "./hosts.ts";
import { BY_HAND, byHandChoices, byHandPrompt, DONE_BY_HAND, doneText, GRANT, grantChoices, grantedNote, namesOnCard, namesText, ownerSessionName, scrub, secretsAsked, SKIP_SECRET, skipText } from "./grants.ts";
import { leftAlone, orphansOf, type Proc, staleWorktrees, worktreeStates, type WorktreeState } from "./orphans.ts";
import { branchFor, classifyMessage, classifyPlan, classifyReview, classifySetup, endingOf, firstLine, followUpDetail, followUps, issueOrder, issueRef, leftForOwner, messageTail, PARKED, planDescription, RUN_BRANCH, SCHEDULED, screenChoices, screenExcerpt, textQuestion, transientApiError, trustPrompt, type Plan, type Review, type SetupDocs } from "./outcome.ts";
import { closeRunDirs, makeRunDir, makeRunTmp, runTmp, SPOOL_FILES, writeLaunch, writePrivate } from "./rundir.ts";
import { BUILT_IN_PLACES, CARD_PLACEHOLDERS, fillPrompt, placeOf, readsFiles, readsOnly, roleOnCards, roleOnEscalations, roleOnFollowUps, rolesAt, type Place, type PlaceholderName, type Role } from "./roles.ts";
import { apart, passStep } from "./pass.ts";
import { planWords } from "./plan-words.ts";
import { NO_PORTS, portRange, stackEnv } from "./ports.ts";
import { isLeft, type LeftPr, leftPrsCardText } from "./left-prs.ts";
import { parseReportAnswer, REPORT_CHOICES } from "./report-answer.ts";
import { clearedText, landedText, onWork, overText, overWords, parkStale, parkView, parseWait, probeDue, probeResult, probeText, refsIn, refsLine, waitHead, waitList, waitOf, waitOver, workRef, type Park, type ParkView, type Probe, type ProbeInput, type Watch, type WorkRef, type WorkState } from "./park.ts";
import { dueSlot, heldBy, issuesText, onClock, onlyIssues } from "./schedule.ts";
import { type Tier, type TierPick, type TierTable, bedrockLaunchModel, claudeLaunchModel, claudeModelMatches, offersModel, tierLaunch, tierOf, unknownModelLine } from "./tiers.ts";
import { bedrockSpend, readBedrockThrottle } from "./bedrock.ts";
import { KEEP_METRICS_MS } from "./metrics.ts";
import { alreadyThere, autoAccepts, BODY_MAX, DECIDED_MS, DECIDED_TYPES, decidedText, fileRefusal, type IssueProposal, lapsed, movedOn, sameIssue, sameProposal, SUGGESTION_LAPSE_MS, suggestionsText, parseBriefing, parseGoal, parseProposals, PROPOSAL_CHOICES, proposalCardText, proposalKeyOf, proposalPattern, withRank } from "./proposals.ts";
import { HUMAN_TASK, isHumanTask, taskChoices, taskLeftKey, taskSync, taskText } from "./tasks.ts";
import { type Checkout, COMMENTS_SHOWN, headMoved, type ReviewRead, workText } from "./work-facts.ts";
import { checksText as verifyChecksText, standingText, VERIFY_TIMEOUT_MS, VERIFY_TURNS, verifierPorts, verifierStack } from "./verifier.ts";
import { Verifier, verifierRanges, type VerifyWork } from "./verifying.ts";
import { answersText, cardText, checkVerdict, checksText, feedText, fitted, messageText, parseVerdict, REPORT_RULES, rewritten, TRIAGE_TIMEOUT_MS, TRIAGED, triageSession, type TriageSessionOptions, type TriageSessionResult } from "./triage.ts";
import type { Attribution } from "./attribution.ts";
import { fastView, TRAIN_ONE_BY_ONE, TRAIN_RETRY, type Rider, type TrainConfig, type Waiting } from "./train.ts";
import { Trains, type TrainYard } from "./trains.ts";
import { DEPS_LENT, LIVE, MERGE_QUEUED, NO_CHECKS_MS, noAnswer, ON_BACKGROUND, ON_LIMIT, type Agent, type AgentSignal, type AskQuestion, type Card, type CardKind, type Choice, type CtoRecord, type TriageVerdict, type Checks, type CodeHost, type DeployRun, type Grants, type Issue, type McpServer, type MergeMethod, type Notifier, type Permissions, type PrState, type ReportState, type Run, type RunStatus, type Sessions, type Tracker, type Workspace, type BaseChecks } from "./types.ts";

export interface RunDeps {
  db: Db;
  /** What a parked issue's probe reads with (a URL, the registry); the global fetch when unset. */
  fetch?: typeof globalThis.fetch;
  /** The repository's slug: every run, card and event carries it. */
  project: string;
  baseBranch: string;
  /** Where run directories are written. */
  dataDir: string;
  tracker: Tracker;
  /** Where the run's pull requests live: the tracker is asked about issues, this about pull requests. */
  codeHost: CodeHost;
  workspace: Workspace;
  /** Where a merge train's branch is built (`src/adapters/train-yard.ts`); none, and no train runs. */
  yard?: TrainYard;
  /** The agent a role runs on unless its frontmatter names another; under `agent.kind: auto` the base one (`BASE_AGENT`), and `settings().agent` says `auto`. */
  agent: Agent;
  /** The other agents a role may name, by kind; under `auto` a builder may land on any of them. */
  agents?: Record<string, Agent>;
  sessions: Sessions;
  notifiers: Notifier[];
  roles(): Role[];
  /**
   * `off`: the roles the project turned off, by name: they never run.
   * `merge.auto`: whether a pull request the reviewer passed is merged instead of handed over.
   * `merge.holdOnFailedDeploy`: whether auto-merge waits while the last release went live and a check after it failed (`deployHold`); on unless false.
   * `localStack`: whether the project's local stack is open to its runs on this machine (`localStackHere`); left out, it is not.
   */
  settings(): { permissions: Permissions; model: string | null; off: string[]; merge: { auto: boolean; method: MergeMethod; allowSetup?: string[]; holdOnFailedDeploy?: boolean; train?: Partial<TrainConfig> }; review?: { rounds: number }; hosts?: string[]; mcpServers?: Record<string, McpServer>; lanes?: Lane[]; tiers?: TierTable | null; agent?: string; localStack?: boolean };
  /** The daemon's port, which no run's range of ports may hold (`portRange`); none without it. */
  daemonPort?(): number;
  /**
   * Whether the monitor may start a run of its own now: false in a dry run, when live runs fill
   * the cap, or while the machine is held. Asked before each start.
   */
  mayStart(): boolean;
  /** Whether the project is live, not a dry run, whatever the cap: a pull request waiting for the owner is kept up to date only then. True without it. */
  live?(): boolean;
  /** Whether nothing ready could start now (the dispatcher's plan starts nothing): a role `when idle` runs only then, and while no builder is at work. True without it. */
  idle?(): boolean;
  /** Whether the project left its setup page (`isStarted`): before, the owner's tasks open no card. True without it. */
  started?(): boolean;
  /** The attribution commits and pull requests carry (`agent.attribution`, else the base branch's committed settings); none, and the agent's default applies. */
  attribution?(): Promise<Attribution>;
  hookCommand(event: string): string;
  guardCommand: string;
  /** The shell command that runs `shogun-issue` (`bin/shogun-issue.mjs`), put on every run session's PATH (`launchScript`); none, and no session has it. */
  issueCommand?: string;
  /** The tracker's labels and Linear states that say where an issue stands for `issueList` (`auditState`), its skip labels among them; left out, none is skipped and every issue is not queued. */
  issueLabels?(): IssueLabels;
  /** The agent's status line after each turn, which reports the account's windows (`bin/shogun-status.mjs`); none, and no window is measured from sessions. */
  statusCommand?: string;
  /** Told after each turn of a run: the daemon reads the account's windows from the agent's own CLI when it can (Codex). */
  afterTurn?(run: Pick<Run, "account" | "agent">): void;
  /** Prints a secret set on the board that a session starts with; see `LaunchRequest`. */
  secretCommand?(name: string): string;
  /** The project's environment file, read at each launch; throws, with what to do, when it cannot be used. Null when there is none. */
  envFile?(): { path: string; command: string; logins?: string[] } | null;
  /** The secrets the owner may grant to one blocked run (`src/grants.ts`); none, and a run that asks for one gets an ordinary blocked card. */
  grants?: Grants;
  /**
   * The owner's own session in a blocked run's worktree (`byHand`): whether its program is on PATH,
   * and the script that starts it from the prompt's file. None, and the card's "I'll do it" is refused.
   */
  ownerSession?: { installed(): boolean; script(o: { runId: string; workdir: string; promptFile: string }): string };
  env(runId: string): Record<string, string>;
  /** What a run's session starts with only where nothing set it already: the cap on its test runners' workers (`workerEnv`). */
  envDefaults?(): Record<string, string>;
  /** The run's hook secret, written to its folder for the hook forwarder (`SECRET_FILE`). */
  hookSecret?(runId: string): string;
  /** What a run's first session gets when it is the one to run the sandbox probe (`SandboxProbe.want`); `localStack`: the session's sandbox opens local ports. None without it. */
  probe?(runId: string, agent: string, runDir: string, localStack: boolean): Record<string, string>;
  /** What a shell command of a run's session printed, for the sandbox probe's result (`SandboxProbe.offer`). */
  probeOutput?(runId: string, text: string, toolUseId: string | null): void;
  /** Called after anything the board shows has changed. */
  changed(): void;
  /** How long a finished run's session stays readable before it is cleaned up. */
  cleanupDelayMs?: number;
  /** How often a handed-over pull request is asked about until it is merged or closed. */
  followEveryMs?: number;
  /** How the project's deploys are followed: the workflow whose runs on the base branch, or the commit status on it, say when a merge went live (`deploySource` in `src/config.ts`); null when deploys are not followed. */
  deploySource?(): { kind: "workflow" | "status"; name: string } | null;
  /** How many days a finished run's folder is kept (`dispatch.keepRunsDays`); 30 without it. */
  keepRunsDays?(): number;
  /** Where each run's own temp folder is made (`makeRunTmp`); `/tmp` without it. */
  tmpRoot?: string;
  /** The process table, for the sweep's reaping (`src/adapters/processes.ts`); none, and nothing is reaped. */
  processes?(): Promise<Proc[]>;
  /** Ends a process the sweep found orphaned; true once it is gone. */
  endProcess?(pid: number): Promise<boolean>;
  /** Runs the role on cards over a card (`triageSession`); a test's stand-in. */
  triageSession?(o: TriageSessionOptions): Promise<TriageSessionResult>;
  /** Whether the machine's CTO is on (`cto.on` in `~/.shogun/config.json`): a card that would reach the owner is read once more by the role on escalations. Off without it. */
  cto?(): boolean;
  /** Runs the role on escalations over a card (`triageSession` with more turns); a test's stand-in. */
  ctoSession?(o: TriageSessionOptions): Promise<TriageSessionResult>;
  /** How long the CTO gets; `CTO_TIMEOUT_MS` without it. */
  ctoTimeoutMs?: number;
  /** The machine's line of CTO sessions, one at a time; the process's own without it. */
  ctoLine?: CtoLine;
  /** Runs the role on follow-ups over the checks a merge left (`triageSession` with more time and turns, in a checkout of the base branch); a test's stand-in. */
  verifySession?(o: TriageSessionOptions): Promise<TriageSessionResult>;
  /** How long the verifier gets; `VERIFY_TIMEOUT_MS` without it. */
  verifyTimeoutMs?: number;
  /** How long triage gets to answer before the card goes through as written; `TRIAGE_TIMEOUT_MS` without it. */
  triageTimeoutMs?: number;
  /** The role files: the repository's own (`.shogun/roles/`, where a rule the owner confirmed is written) and the built-in ones. Without them, nothing is confirmed. */
  rolesDirs?: { repo: string; builtIn: string };
  /** The agents' accounts on this machine (`src/core/accounts.ts`); none, or left out: each agent runs on the owner's own login. */
  accounts?(): Account[];
  /** The constants of the pick between accounts (`balance` in the machine's config); left out, the defaults. */
  balance?(): Balance;
}

/** The sweep of old run folders and events runs once in this long. */
const SWEEP_EVERY_MS = 86_400_000;
/** A failed deploy card's first choice when the deploy job passed and only a later job failed. */
const RERUN_FAILED = "rerun the failed jobs";
/** The setting the owner's notes to every agent are kept in, after the project's slug. */
export const NOTES_SETTING = "notes";
/** How long a pull request's files, read for the lanes, are kept before being read again; the submodules the base declares too. */
const LANE_FILES_MS = 60_000;
/** An answer that names another issue to fix first (`fix #616 first`, `fix ENG-12 first`): that issue's id, or null. */
export function fixFirst(answer: string): string | null {
  const m = /^\s*fix\s+#?([A-Za-z]+-\d+|\d+)\s+first\b/i.exec(answer);
  return m ? m[1]! : null;
}

/** How long a snoozed card stays out of the inbox, the counts and the phone. */
export const SNOOZE_MS = 4 * 3_600_000;

/** A time of day as the board says it (`14:20`), in the machine's local time. */
const clockOf = (ts: number) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** A blocked card's choices: the session is told to try again, or stopped. A card the agent opened with none keeps none (so triage may write its own) and the board offers these two. */
export const BLOCKED_CHOICES: Choice[] = [{ label: "try again" }, { label: "stop the run" }];
/** An answer to a blocked card of an ended run that asks for nothing to be done: "stop the run", "leave it", "carry on" (hand the pull request over as it is). */
/** Who a tracker note says decided: the owner, or the CTO standing in for them (`src/core/cto.ts`). */
const deciderOf = (by: string) => (by === "cto" ? "shogun-flow's CTO, deciding for the owner," : "The owner");
const DECLINES = /^\s*(stop|leave|ignore|dismiss|skip|no\b|never ?mind|do nothing|carry on)/i;
/** Events older than this many days are pruned by the sweep, but those in `KEPT_EVENTS`. */
export const KEEP_EVENTS_DAYS = 180;
/** The events the sweep never prunes: merges, reverts, settings changes, and the owner's touches (counted from events alone). */
const KEPT_EVENTS = { types: [...KIND_TYPES.settings.types, "pr.merged", ...TOUCH_TYPES], prefixes: [...KIND_TYPES.settings.prefixes, "pr.revert"] };

/** How the issue of a run on a schedule begins: it works on the project, not on an issue (`src/core/outcome.ts`). */
export { SCHEDULED };

/** What `issueList` reads where an issue stands with: the tracker's labels, the skip labels, Linear's ready and next states when they are states, and where an accepted later or won't do is kept (`ParkedLabels`). */
export type IssueLabels = AuditInput["tracker"] & { readyState?: string; nextState?: string } & ParkedLabels;

/** One issue as a run's `shogun-issue` reads it: the tracker's fields, its ref, and where it stands for shogun-flow in words (`standsWords`: the audit's state, or set aside by an accepted later or won't do; or `closed`). */
export interface IssueItem {
  id: string;
  ref: string;
  title: string;
  url: string;
  labels: string[];
  /** The tracker's state by name (Linear's); null where it has none. */
  state: string | null;
  closed: boolean;
  closedAt: number | null;
  stands: string;
  body: string;
}

/** How many issues a run may file and comment on through `shogun-issue`, together: a runaway session does not flood the tracker. */
export const ISSUE_WRITES_A_RUN = 10;
/** How many issues a search answers with unless asked for fewer or more, and the most a list or a search answers with. */
export const ISSUE_SEARCH_LIMIT = 20;
export const ISSUE_LIST_MAX = 500;
/** How many issues a role on the project may queue to plan a day through its report (`QUEUE TO PLAN: #12, #34`). */
export const QUEUE_A_DAY = 2;

/** The issues a report's `QUEUE TO PLAN:` line names (`#12`, `ENG-12`, `12`), in order, each once; none without the line. */
export function queuedByReport(message: string): string[] {
  const line = message.split("\n").map((l) => l.trim()).reverse().find((l) => /^QUEUE TO PLAN:/i.test(l));
  if (!line) return [];
  const ids = [...line.slice(line.indexOf(":") + 1).matchAll(/#?([A-Za-z]+-\d+|\d+)\b/g)].map((m) => m[1]!);
  return [...new Set(ids)];
}
/** A merged pull request older than this gets no after-merge run: a role added later does not go back through the history. */
const AFTER_MERGE_MS = 86_400_000;
/** The choices on a plan's card: the first one labels the issue ready. */
const PLAN_CHOICES: Choice[] = [{ label: "build it", description: "the issue is labelled ready and a builder takes it" }, { label: "not now", description: "the issue stays as it is" }];
/** A pull request gets one ci-fixer run in this long; red again within it is the owner's. */
const FIX_EVERY_MS = 86_400_000;
/** What an older build kept per stuck issue, `<project>:stuck:<issue>`: folded into the one question once (`foldStuckCards`). */
const STUCK = "stuck:";
/** The dispatcher's one question on the ready issues stuck on blockers nobody queued, `<project>:blockers.asked` (`BlockersState`). */
const ASKED = "blockers.asked";
/** The blockers an issue no longer waits for, `<project>:unblock:<issue>`: the owner skipped the wait. */
const UNBLOCK = "unblock:";
/** A part of a queued issue the run manager queued, or chose not to: `<project>:parts:<id>`. */
const PARTS = "parts:";
/** A parked issue, `<project>:park:<issue>`: what it waits for and since when (`Park`). */
const PARK = "park:";
/** A live builder held on its blocked card, told to carry on once the work its line opened with lands: `<project>:watch:<run>` (`Watch`). */
const WATCH = "watch:";
/** An issue a park shogun-flow made waits for, which the run manager queued, or chose not to: `<project>:blocker:<id>`. */
const BLOCKER = "blocker:";
/** The stuck card's last choice: the owner types what to wait for. */
const WAIT_CHOICE: Choice = { label: "wait for…", description: "type it below: wait until 2026-10-20, or wait for #41, PR #41, https://…, pkg@1.2.3, owner/repo#12, owner/repo PR 34; shogun-flow probes it and queues the issue again when it clears", takesText: true };
/**
 * The project's one question on those issues: the pairs the last pass saw (`seen`), the open card and the
 * pairs it covers (`asked`), whether the phone was told, the blockers whose card the owner dismissed, and
 * `stale` once an answer for one issue left the card's words behind what it covers.
 */
interface BlockersState {
  seen: Pairs;
  card?: number;
  asked?: Pairs;
  phoned?: boolean;
  dismissed?: string[];
  stale?: boolean;
}
/** How the outcome of a run whose session never started begins. */
const NOT_STARTED = "the session did not start";
/** A planner on a tracker its session cannot write that ended `PLAN READY` without the description, or whose description the tracker refused. */
const NO_DESCRIPTION = "the planner said PLAN READY without the new description";
const NOT_DESCRIBED = "the plan could not be written into the issue: the tracker refused it, see the run's events";
/** Why a session is not started: it would start somewhere else. */
const WORKTREE_MISSING = "its worktree is missing";
/** How a package folder lent dependencies is named: `the root` for the worktree's own. */
const depsName = (rel: string) => (rel === "." ? "the root" : rel);
/** What a read-only run's prompt says of the dependencies lent to its checkout (`Workspace.lendDeps`). */
export const depsLine = (deps: string[]) =>
  `The builder's installed dependencies are linked into this worktree where the lockfiles match (node_modules in ${deps.map(depsName).join(", ")}), so you can run the tests without installing them first.`;
/** A session asking whether to trust a folder is never answered: yes could hand the agent a folder outside its worktree. */
const TRUST_STOP = "safety stop: the session asked whether to trust a folder, which shogun-flow never answers";
/** A turn that ended without an outcome becomes a card once the session has stayed quiet this long. */
const IDLE_CARD_MS = 60_000;
/** A session that has reported nothing for this long is checked for a prompt on its screen. */
const START_QUIET_MS = 20_000;
const WORK_QUIET_MS = 90_000;
/** A working session this quiet that is not busy on its screen waits for input nobody gives it. */
const INPUT_QUIET_MS = 180_000;
const WAITING_FOR_INPUT = "the session is waiting for input";
/** A permission card opened this close to an ask card is the same dialog: answering the ask closes it too. */
const ASK_PERMISSION_MS = 10_000;
/** A run waiting on its own background work (a shell, a monitor, a subagent) gets a card only after this long. */
const BACKGROUND_CEILING_MS = 2 * 3_600_000;
/** How many delivered signal ids are remembered, so one read again from the spool is not applied twice. */
const HEARD_MAX = 2000;
/** How much of a run's last message it keeps: enough for a whole plan on the run's page. */
const LAST_MESSAGE_MAX = 20_000;
/** Times a builder is sent back to fix its pull request before the owner is asked. */
const MAX_NUDGES = 2;
/** Times a run whose session died gets a new one before it fails. */
const MAX_RESUMES = 2;
/** A session resumed from a conversation that dies this soon never found it: the next one starts fresh. */
const RESUME_LOST_MS = 30_000;
/** The cards of an ended run that a newer run's card on the same issue supersedes. */
const SUPERSEDED: CardKind[] = ["report", "blocked", "failed"];
/** Sent to a session that stopped on an API error, when the API answers again. */
const CARRY_ON = "The connection to the API is back. Carry on where you left off.";
/** How often a session is carried on from a provider's passing failure before the owner is asked, and the first wait. */
export const CARRY_ON_MAX = 5;
export const CARRY_ON_BACKOFF_MS = 60_000;
/** The wait before the next carry-on: none the first time, then 1, 2, 4, 8 minutes. */
export const carryOnDelay = (tries: number) => (tries === 0 ? 0 : CARRY_ON_BACKOFF_MS * 2 ** (tries - 1));
/** Sent once to an after-build role whose turn ended without its verdict, with nothing running behind it. */
const VERDICT_NUDGE = "Your turn ended without a verdict. Finish the review: if you started a command in the background, read its output file first. Then end with REVIEW OK or REVIEW CHANGES: <one sentence>.";
/** Why a pull request is handed over as it is: an after-build role ended without a verdict, even once nudged. */
const NO_VERDICT = "the turn ended without a verdict";
/** Sent once to a session still stopped on its usage limit this long after the reset time, when the agent did not resume it. */
const LIMIT_GRACE_MS = 5 * 60_000;
const LIMIT_OVER = "Your usage limit has reset. Carry on where you left off; do not repeat work that is already done.";
/** The window within which a run's moves between accounts are counted (`REHOME_MAX`). */
const REHOME_WINDOW_MS = 3_600_000;
/** How many times a run may move within `REHOME_WINDOW_MS`: a hit past them opens one `stuck` card and the run waits for the reset. */
const REHOME_MAX = 2;
/** The choices on the card a run that moved too often opens. */
const WAIT_RESET = "wait for the reset";
const STOP_RUN = "stop the run";
/** Added to the role's prompt when a new session takes a run over. */
/** What a session moved to another account is told first: where the run was. */
const REHOMED = "This session continues a run that stopped on its account's usage limit; it now runs on another account. Work on this branch is already in progress: check `git log`, `git status` and the open pull request, then carry on from there. Do not repeat work that is already done.";

/** The environment an account's session runs with: where its login lives, for the agent that reads it, and the account's name, for the status line's report. */
/**
 * Whether a folder is the owner's own `~/.claude`. Claude Code keeps that login's state in `~/.claude.json`,
 * beside the folder; named in `CLAUDE_CONFIG_DIR`, it reads `~/.claude/.claude.json` instead, a fresh file,
 * and the session stops on the first-run theme screen.
 */
export function ownClaudeDir(dir: string, home = homedir()): boolean {
  return resolve(dir.replace(/^~(?=$|\/)/, home)) === resolve(home, ".claude");
}

function accountEnv(account: Account | null): Record<string, string> {
  if (!account) return {};
  const name = { SHOGUN_ACCOUNT: account.name };
  if (account.provider === "bedrock" && account.aws) return { ...name, CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: account.aws.profile, AWS_REGION: account.aws.region };
  if (account.agent === "claude" && account.configDir && !ownClaudeDir(account.configDir)) return { ...name, CLAUDE_CONFIG_DIR: account.configDir };
  if (account.agent === "codex" && account.home) return { ...name, CODEX_HOME: account.home };
  return name;
}

/** GitHub's issue view also returns pull requests; their address identifies the kind. */
function pullRequestNumber(issue: Issue): number | null {
  const match = /\/pull\/(\d+)(?:\/|[?#]|$)/.exec(issue.url);
  return match ? Number(match[1]) : null;
}

const IN_PROGRESS = "Work on this branch is already in progress: an earlier session on this issue ended unexpectedly. Check `git log` and the open pull request first, then carry on from there.";

/** Why a reviewed pull request is handed over or merged. */
const REVIEWED = "reviewed, nothing must change";
/** The event on a ci-fixer run started on a reviewed pull request that conflicts: what it pushes is read again before it merges. */
const FIX_CONFLICT = "fix.conflict";
/** The event on a ci-fixer run started on a reviewed pull request whose checks failed once it was updated with its base. */
const FIX_UPDATE = "fix.update";
/** The event on a ci-fixer run started on a pull request red on its builder's push: what it pushes is read by a reviewer, as the builder's would have been. */
const FIX_FRESH = "fix.fresh";
/** The event on a run whose pull request waits for its checks: from when the wait for late ones is counted. */
const CHECKS_WAIT = "checks.wait";
/** The setting (`<project>:base.fix`): the base branch's head a ci-fixer was started on, so a red commit gets one fixer. */
const BASE_FIX_SETTING = "base.fix";
/** The setting (`<project>:base.failed`): the checks failing on the base branch by their latest finished run, kept across its head moving and a restart. */
const BASE_FAILED = "base.failed";
/** The setting, per pull request (`<project>:base.said:<pr>`): a ci-fixer said its red is the base's (`SaidHold`), so it waits for the base. */
const BASE_SAID = "base.said:";
/** The setting (`<project>:base.card`): the one card for a red base nobody is fixing, and the pull requests it named. */
const BASE_CARD = "base.card";
/** The setting that keeps the project's one card on the pull requests nobody watches (`leftPrsCard`): the card and the pull requests it named. */
const LEFT_PRS_CARD = "prs.card";
/** The outcome of a ci-fixer that ended on the base's red having pushed nothing: no attempt of the pull request's own. */
const ON_BASE = "base";
/**
 * The setting, per project and pull request (`<project>:merge.owner:<pr>`), that keeps the owner's
 * merge of one that is not up to date and green yet: the head its branch is being updated from,
 * `UPDATED` once that update is made, empty while it waits for checks or for a ci-fixer.
 */
const OWNER_MERGE = "merge.owner:";
/**
 * The setting, per project and pull request (`<project>:merge.owner.reread:<pr>`), set when the owner's
 * merge was queued while readers were still at work on the pull request: that merge goes in only if they pass it.
 * A merge queued after a finished re-read, or after the board's update, is not held by it.
 */
const OWNER_REREAD = "merge.owner.reread:";
/** The owner's merge waits on a branch already updated with its base. */
const UPDATED = "updated";
/** What the owner's merge of a pull request not up to date and green yet does. */
const QUEUED = "it merges as soon as it's up to date and green";
/** What the merge line says of a pull request whose readers read it again. */
const REREAD = "read again before it merges";
/** The setting (`<project>:keep.up:<pr>`) on a pull request waiting for the owner whose branch is being updated with its base: the head it was updated from. */
const KEEP_UP = "keep.up:";
/** The setting (`<project>:keep.fix:<pr>`): the head a ci-fixer was given to resolve a conflict on a pull request waiting for the owner, so it is not given the same again. */
const KEEP_FIX = "keep.fix:";
/** The setting (`<project>:keep.read:<pr>`) on a pull request waiting for the owner that an update touched: its readers start once there is a free place. */
const KEEP_READ = "keep.read:";
/**
 * How long a pull request waiting for the owner waits for a free place to be read again: past it, it
 * starts like a reviewer that follows its builder. Those never wait for a place, so on a busy project
 * they kept the places full and a reading owed to the owner never started.
 */
export const REREAD_WAIT_MS = 30 * 60_000;
/** Why the code host cannot merge a pull request that conflicts with its base. */
const CONFLICTS = "it conflicts with its base branch";
export { NO_CHECKS_MS };
/** Why a reviewed pull request without checks is handed over, when the repository runs none. */
const NO_CHECKS_HERE = "this repository runs no checks";
/** Why one is handed over when the repository runs checks but none started on it. */
const NO_CHECKS_LATE = `no checks started in ${NO_CHECKS_MS / 60_000} minutes`;

/** The role a revert pull request is kept under: the owner's, never an agent's, and never merged on its own. */
export const REVERT_ROLE = "revert";
/** What auto-merge does with a revert, on the Merge page. */
const REVERT_AUTO = "a revert: auto-merge never takes it, it waits for your click";

/** The paths always kept for the owner, whatever a reviewer says: an instruction file among them too. */
function alwaysHeld(f: string): boolean {
  return /^(\.shogun|\.claude|\.codex|\.github\/workflows)\//.test(f) || f === "shogun.config.json" || f === ".gitmodules";
}

/** The instruction files outside the always-held paths: a reviewer says whether a change to one only describes the code (`SETUP DOCS ONLY`). */
function instructionFile(f: string): boolean {
  return /(^|\/)(CLAUDE|AGENTS)\.md$/.test(f) && !alwaysHeld(f);
}

/**
 * The setup no `merge.allowSetup` pattern lets merge on its own: the daemon's own config and roles,
 * the workflows that run the checks, the agents' settings, commands, subagents and hooks, Codex's
 * config, any hook script, and `.gitmodules`, which says where runs may push.
 */
function neverAllowed(f: string): boolean {
  return (
    f === "shogun.config.json" ||
    f === ".gitmodules" ||
    /^(\.shogun|\.github\/workflows|\.claude\/(commands|agents|hooks))\//.test(f) ||
    /^\.claude\/settings[^/]*\.json$/.test(f) ||
    /^\.codex\/[^/]*\.toml$/.test(f) ||
    /(^|\/)(\.?(git)?hooks?|\.husky)(\/|$)/i.test(f) ||
    /(^|\/)[^/]*hook[^/]*\.(sh|bash|zsh|js|mjs|cjs|ts|py|rb|json|toml)$/i.test(f)
  );
}

/** Whether the project lets a change to this setup file merge on its own (`merge.allowSetup`). */
function allowedSetup(f: string, allow: readonly string[]): boolean {
  return allow.length > 0 && !neverAllowed(f) && allow.some((pattern) => matchPath(pattern, f));
}

/**
 * The paths that make up the agents' own setup: their roles and settings, their instructions, the
 * workflows that run the checks, and the submodules runs check out. A pull request that changes one
 * is never merged on its own, but for instruction files a reviewer said only describe the code, and
 * for those the project allows (`allow`, `merge.allowSetup`: patterns as `matchPath` reads them),
 * outside the floor `neverAllowed` keeps.
 */
export function agentSetupFiles(files: string[], allow: readonly string[] = []): string[] {
  return files.filter((f) => (alwaysHeld(f) || instructionFile(f)) && !allowedSetup(f, allow));
}

/**
 * Why a pull request the reviewer passed is left to the owner; null when it may be merged.
 * `reviewed` is the commit the reviewer read, `changed` what changed since (`changedSince`);
 * `setup`, what the reviewers said of the instruction files it touches. One the code host cannot
 * yet say merges cleanly is tried: the code host refuses the merge if it does not. `none`: why one
 * without checks is kept; `allow`, the setup the project lets merge on its own (`merge.allowSetup`);
 * `submodules`, the paths of the submodules the base declares: one that moves a gitlink there waits
 * for the submodule's own pull request, which only the owner can see merged first.
 */
export function keptForOwner(pr: PrState, reviewed: string | null, setup: SetupDocs | null = null, changed: string | null = null, none = "it has no checks", allow: readonly string[] = [], submodules: readonly string[] = []): string | null {
  if (!pr.branch.startsWith(RUN_BRANCH)) return `its branch \`${pr.branch}\` is not a run's`;
  if (!reviewed) return "the commit that was reviewed is not known";
  if (pr.head !== reviewed) return `it changed after the review${changed ? `: ${changed}` : ""}`;
  if (pr.held) return "it carries the hold label";
  if (!pr.files) return "the files it changes are not known";
  const files = agentSetupFiles(pr.files, allow);
  const docs = files.filter(instructionFile);
  const names = (list: string[]) => `${list.slice(0, 5).join(", ")}${list.length > 5 ? ", …" : ""}`;
  const changes = docs.length && setup?.kind === "changes" ? `instructions in ${names(docs)} change: ${setup.reason}` : null;
  if (files.length > docs.length) return `it changes the agents' own setup: ${names(files)}${changes ? `; ${changes}` : ""}`;
  if (changes) return changes;
  if (docs.length && setup?.kind !== "docs") return `it changes the agents' own setup: ${names(docs)}`;
  const moved = submodules.filter((p) => pr.files!.includes(p));
  if (moved.length) return moved.length === 1 ? `it moves the submodule ${moved[0]}: its own pull request merges first` : `it moves the submodules ${names(moved)}: their own pull requests merge first`;
  if (pr.checks !== "green") return pr.checks === "none" ? none : `its checks are ${pr.checks}`;
  if (pr.mergeable === false) return CONFLICTS;
  return null;
}

/**
 * Why the owner's merge button cannot merge a pull request; null when it may. Unlike auto-merge,
 * the owner may merge what was not reviewed, changed after the review or carries the hold label:
 * only red or missing checks and conflicts refuse it. One the code host cannot yet say merges
 * cleanly is tried: the code host refuses the merge if it does not.
 */
export function mergeRefused(pr: PrState, noChecks: string | null = null): string | null {
  if (pr.state !== "open") return `it is ${pr.state}`;
  if (pr.checks !== "green") return pr.checks === "none" ? (noChecks ? null : "it has no checks") : `its checks are ${pr.checks}`;
  if (pr.mergeable === false) return CONFLICTS;
  return null;
}

/** A pull request handed to the owner, as the Merge page shows it. */
export interface MergeItem {
  issue: string;
  title: string;
  /** The issue's address. */
  url: string;
  /** The run that handed it over last: it speaks for the pull request. */
  run: string;
  role: string;
  pr: number;
  /** Null when the code host did not answer. */
  prUrl: string | null;
  /**
   * The last reviewer's verdict; `none` when no reviewer read it. `reread`: an update touched its
   * files, so it is read again (the verdict is the one before). `updated`: the base merged in since
   * the review, which still holds. `changed`: what else changed after the review.
   */
  review: { verdict: "ok" | "changes" | "none"; reason: string | null; reread?: boolean; updated?: string | null; changed?: string | null };
  checks: Checks | null;
  mergeable: boolean | null;
  held: boolean;
  /** Still a draft: it is marked ready when it is merged. */
  draft?: boolean;
  /** The merged pull request it reverts, when it is the owner's revert. */
  reverts: number | null;
  /** What auto-merge does with it, in a line. */
  auto: string;
  /** Why a pull request with no checks may be merged by the owner. */
  noChecks?: string | null;
  /** Why the merge button cannot merge it; null when it can, at once or once it is up to date and green. */
  refused: string | null;
  /** What shogun-flow is doing with it meanwhile (`updating to main`, `conflict: the ci-fixer is at work`); null when nothing. */
  doing: string | null;
  /** The owner pressed merge: it merges as soon as it is up to date and green. */
  queued: boolean;
  /** How many files it changes; null when the code host did not say. */
  files: number | null;
  /** When it was handed over. */
  at: number;
}

/** Where a reviewed pull request stands in the merge line. */
export type LineState = "merging" | "updating" | "checks" | "next" | "waiting" | "conflict" | "red" | "reread";

/** A pull request in the merge line, as the Merge page shows it. */
export interface LineItem {
  /** Its place in line, first is 1; null for one out of line until a ci-fixer or a reviewer is done with it. */
  place: number | null;
  issue: string;
  title: string;
  url: string;
  /** The run that holds it: the deciding reviewer in line, or the ci-fixer or reviewer at work on it. */
  run: string;
  role: string;
  pr: number;
  state: LineState;
  /** Its state in plain words. */
  text: string;
}

/** What a merge.wait says, by why it waits; its summary ends with it. */
const WAITS = { checks: "its checks are running", started: "waiting for checks to start", updating: "its branch is being updated with" } as const;

/** What a run on a schedule works on: the project, named after its role. */
export function scheduledIssue(role: Role): Issue {
  return { id: `${SCHEDULED}${role.name}`, title: role.title, body: role.description || "(no description)", url: "", labels: [] };
}

export class RunManager {
  private lastTool = new Map<string, string>();
  private idleSince = new Map<string, number>();
  /** Runs whose turn ended while their own background work runs: what runs, since when, and the line it replaced. */
  private background = new Map<string, { what: string; since: number; stage: string | null }>();
  private nudges = new Map<string, number>();
  /** The pending cards triage or the CTO reads now: one left pending by a restart is in neither, and is read again or opened (`reconcileCards`). */
  private reading = new Set<number>();
  /** The shared reading checkouts a session stands in now, by name (`cto`, `triage`): one session each at a time. */
  private readingHeld = new Set<string>();
  /** The reading checkouts being dropped by the sweep: a session that wants one waits for it. */
  private droppingReading: Promise<void> | null = null;
  /** Whether the CTO could read on the last pass: turned on since, the project's own open cards it never read are offered to it (`ctoCatchUp`). */
  private ctoWasOn = false;
  /** The owner's replies to a run still `starting`, typed once its session has taken the role's prompt (`reply`, `typeHeldReplies`). */
  private heldReplies = new Map<string, { text: string; by: string }[]>();
  /**
   * The values granted to each live run, for the scrub (`clean`): read the first time they are needed
   * and at a grant, dropped at the run's end, never written anywhere.
   */
  private grantValues = new Map<string, Array<{ name: string; value: string }>>();
  /** Runs whose new session is being started, so two passes of the monitor never resume one twice. */
  private resuming = new Set<string>();

  /** Runs saved but whose session is not started yet: the monitor must not take them for dead. */
  private launching = new Set<string>();
  /** When each pull request waiting to be read again first found no free place (`REREAD_WAIT_MS`). */
  private rereadSince = new Map<number, number>();
  /** The jobs that failed after the deploy job passed, per red deploy run and finish (`failedAfterDeploy`), read once. */
  private afterDeploy = new Map<string, string[] | null>();
  /** Runs whose reviewer is being started, so a second look at the checks never starts two. */
  private reviewing = new Set<string>();
  /** Pull requests whose ci-fixer is being started, so two passes of the monitor never start two. */
  private fixing = new Set<number>();
  /** Set while the base branch's ci-fixer is being started. */
  private fixingBase = false;
  /** The base branch's checks as last read, and when: asked again as often as a handed-over pull request is. */
  private baseAsked: { at: number; value: BaseChecks | null } = { at: 0, value: null };
  /** One lock per issue: a start and the cleanup of an ended run on the same issue never overlap. */
  private issueLocks = new Map<string, Promise<unknown>>();

  /** Runs `fn` once every earlier holder of the issue's lock is done. */
  private async withIssue<T>(issue: string, fn: () => Promise<T>): Promise<T> {
    const turn = (this.issueLocks.get(issue) ?? Promise.resolve()).then(fn);
    const tail = turn.catch(() => {});
    this.issueLocks.set(issue, tail);
    try {
      return await turn;
    } finally {
      if (this.issueLocks.get(issue) === tail) this.issueLocks.delete(issue);
    }
  }
  /** The pull request the merge line is merging now: one at a time. */
  private landing: number | null = null;
  /** Runs on a trigger being started (`role@pr`, `role` for a schedule), so two passes of the monitor never start two. */
  private triggering = new Set<string>();
  /** Runs stopped on an API error: told to carry on once when the API answers, a card if the same error stops them again. */
  private apiErrors = new Map<string, { error: string; carriedOn: boolean; tries: number; at: number }>();
  /** Runs stopped on their agent's usage limit: the limit, since when, and the line it replaced. */
  private limited = new Map<string, { limit: AgentLimit; since: number; stage: string | null }>();
  /** Starts preparing their workspace, not yet saved as live runs. */
  private preparing = 0;
  /** The issues a start or a plan is being launched on, before its run is saved as live. */
  private claims = new Set<string>();
  private followedAt = 0;
  /** The ids of the signals delivered so far, oldest first. */
  private heard = new Set<string>();
  /** Runs whose spool is being read. */
  private spooling = new Set<string>();
  /** Where each run's transcript is, as last written to its directory. */
  private transcripts = new Map<string, string>();
  /** Whether the first monitor pass, the one after a start of the daemon, has run. */
  private caughtUp = false;
  /** When the machine last woke from a sleep: live runs get a grace window from then before any quiet card. */
  private wokeAt = 0;

  constructor(private d: RunDeps) {}

  // ---- the merge train (`src/core/train.ts`, `src/core/trains.ts`) ----

  /** The reviewed pull requests the merge line found nothing against on this pass: who may ride the next train. */
  private aboard = new Map<number, Waiting>();
  private trains?: Trains;
  /** The project's merge train: on only with `merge.train.on`, auto-merge on here, the project live and a yard. */
  get train(): Trains {
    const { db, project } = this.d;
    return (this.trains ??= new Trains({
      project,
      baseBranch: this.d.baseBranch,
      db,
      codeHost: this.d.codeHost,
      yard: this.d.yard,
      config: () => ({ train: this.d.settings().merge.train, auto: this.d.settings().merge.auto, live: this.d.live?.() ?? true }),
      held: () => this.deployHold(),
      branchOf: (run) => db.getRun(run)?.branch ?? null,
      baseFailed: async () => ((await this.baseState()) ? this.baseFailing() : this.d.codeHost.baseChecks ? null : []),
      baseRed: async () => {
        const base = await this.baseState();
        if (base?.failed.length) await this.fixBase(base);
      },
      merged: (rider, train) => this.trainMerged(rider, train),
      red: (rider, train) => this.trainRed(rider, train),
      card: (text) => {
        const made = db.openCard({ project, run_id: null, kind: "stuck", ...text, choices: [{ label: TRAIN_RETRY }, { label: TRAIN_ONE_BY_ONE, description: "as without a train, each on its own full checks, until the merge line is empty" }] });
        this.notifyStuck(made);
        return made.id;
      },
      cardOpen: (id) => ["open", "pending"].includes(db.getCard(id)?.status ?? ""),
      closeCard: (id, why) => db.closeCard(id, "answered", why),
      changed: () => this.d.changed(),
    }));
  }

  /** A pull request's checks as the train's line reads them: without the slow ones the train owns (`merge.train.slow`), while the train is on. */
  private fast(pr: PrState): PrState {
    return fastView(pr, this.train.slow());
  }

  /**
   * With the train on, a reviewed pull request is not merged alone: everything `landNow` asks of
   * one still holds (on its fast checks), and one it finds nothing against waits for a train.
   */
  private async board(run: Run, given?: PrState | null): Promise<void> {
    const pr = run.pr!;
    // Merged with its train: the train finishes it.
    if (this.train.landed(pr)) return;
    const state = given === undefined ? await this.d.codeHost.pr(pr).catch(() => null) : given;
    const riding = this.train.state().car?.riders.find((r) => r.pr === pr);
    // The code host did not answer about a rider: it stays where the train took it.
    if (!state && riding) return void this.aboard.set(pr, riding);
    await this.landNow(run, state && this.fast(state), true);
  }

  /** The monitor's pass with the train on: every reviewed pull request in line is looked at, then the train. */
  private async boardLine(line: Run[]): Promise<void> {
    this.aboard.clear();
    for (const r of line) {
      const run = this.d.db.getRun(r.id);
      if (run?.status === "checking") await this.board(run);
    }
    const here = new Set(line.map((r) => r.pr));
    // Close to ready: the pull requests a reviewer still reads.
    const near = new Set(this.d.db.liveRuns(this.d.project).filter((r) => r.pr != null && !here.has(r.pr) && this.placeOfRun(r) === "after-build").map((r) => r.pr)).size;
    await this.train.pass(line.map((r) => this.aboard.get(r.pr!)).filter((w): w is Waiting => w != null), near);
  }

  /** A rider's pull request reached the base with its train: finished as any merge the daemon made. */
  private async trainMerged(rider: Rider, train: { n: number; pr: number; closed: boolean }): Promise<void> {
    const run = this.d.db.getRun(rider.run);
    if (!run) return;
    const why = `${REVIEWED}; on train ${train.n}, merged as pull request #${train.pr} after the full checks passed once for the train`;
    if (LIVE.includes(run.status)) await this.finishMerged(run, rider.pr, "merge", why);
    else if (!this.mergeKnown(rider.pr)) {
      this.d.db.updateRun(run.id, { merged_at: Date.now() });
      this.event(run, "shogun", "pr.merged", `pull request #${rider.pr} merged (merge): ${why}`);
      await this.trackMerged(run, rider.pr, `Pull request #${rider.pr} was merged by shogun-flow (${why}).`);
    }
    // Closed by the daemon, not merged by the code host: the merge closed no issue, so the tracker is asked to.
    if (train.closed && !run.reverts && !this.onProject(run) && this.d.tracker.complete) {
      await this.track(run, this.d.tracker.complete(run.issue, `Done in pull request #${rider.pr}, merged with train ${train.n} as pull request #${train.pr}.`), `closed ${issueRef(run.issue)} as done: its pull request merged with train ${train.n}`, "closing it failed");
    }
  }

  /** A rider alone on a red train: a ci-fixer takes it as one red on an update, told where it failed; the second time it is the owner's. */
  private async trainRed(rider: Rider, train: { n: number; pr: number; failed: string[] }): Promise<void> {
    const run = this.d.db.getRun(rider.run);
    if (!run || run.status !== "checking") return;
    const state = await this.d.codeHost.pr(rider.pr).catch(() => null);
    if (!state || state.state !== "open") return;
    const names = train.failed.join(", ") || "its checks";
    const before = this.d.db.prRuns(this.d.project, rider.pr).some((r) => this.d.db.latestEvent(r.id, ["train.blamed"]) != null);
    this.event(run, "shogun", "train.blamed", `pull request #${rider.pr} alone on train ${train.n} (pull request #${train.pr}) fails ${names}`);
    if (before) {
      const kept = `alone on a train it fails ${names} a second time (pull request #${train.pr})`;
      this.event(run, "shogun", "merge.held", `pull request #${rider.pr} is left to the owner: ${kept}`);
      return this.finishReady(run, rider.pr, state.url, `${REVIEWED}; not merged on its own: ${kept}`);
    }
    await this.resolve(run, state, "red", train);
  }

  private learning?: TriageLearning;
  /** What triage learns from the owner's answers: the rules, their proposals and the owner's choices on them. */
  get learn(): TriageLearning {
    return (this.learning ??= new TriageLearning({ db: this.d.db, project: this.d.project, rolesDir: this.d.rolesDirs?.repo, builtInDir: this.d.rolesDirs?.builtIn ?? "", roles: this.d.roles, off: () => this.d.settings().off, changed: this.d.changed }));
  }

  /** The agent of that kind; `auto`, or a run started on one that is no longer known, reports through the configured one. */
  private agentOf(kind: string | null): Agent {
    return (kind && kind !== this.d.agent.kind && !isAuto(kind) ? this.d.agents?.[kind] : null) ?? this.d.agent;
  }

  /** The agent kinds the daemon runs, the configured one first: what `auto` spans at the `build` place. */
  private knownKinds(): string[] {
    return [this.d.agent.kind, ...Object.keys(this.d.agents ?? {}).filter((k) => k !== this.d.agent.kind)];
  }

  /** The agent kinds a run of the role may take (`agentKinds`): the role's `agent:`, else the project's; `auto` spans every known kind for a builder, the configured one alone anywhere else. */
  private kindsFor(role: Role): string[] {
    return agentKinds(role.agent ?? this.d.settings().agent ?? this.d.agent.kind, placeOf(role), this.knownKinds());
  }

  // ---- accounts ----

  /** The accounts the owner keeps for an agent, or for the kinds of a mixed pool; none when the agent runs on the owner's own login. */
  private accountsFor(agent: Kinds): Account[] {
    return accountsOf(this.d.accounts?.() ?? [], agent);
  }

  /** What each agent last answered about this project's checkouts (`Agent.ready`), by account, kept `AGENT_READY_MS`. */
  private readiness = new Map<string, { at: number; reason: string | null }>();

  /** Why the account's agent cannot start in `workdir` (`Agent.ready`), asked once per `AGENT_READY_MS` per account; null when it can, or the agent has no check. */
  private async notReady(account: Account, workdir: string, model?: string): Promise<string | null> {
    const agent = this.agentOf(account.agent);
    if (!agent.ready) return null;
    const key = `${account.name}:${model ?? ""}`;
    const kept = this.readiness.get(key);
    const now = Date.now();
    if (kept && now - kept.at < AGENT_READY_MS) return kept.reason;
    const reason = await agent.ready(workdir, account, { mcpServers: this.d.settings().mcpServers, model }).catch((e: Error) => `the check failed: ${e.message}`.slice(0, 200));
    this.readiness.set(key, { at: now, reason });
    return reason;
  }

  /** The agent a run goes on with its account: the pick over the role's kinds (but `avoid`, the account a run just left), and under `auto` the warning when the picked agent cannot start here and the base one took the run. */
  private async pickFor(role: Role, tier: Tier | null, workdir: string, avoid: string[] = []): Promise<{ pick: AccountPick; kind: string; warn: string | null }> {
    const kinds = this.kindsFor(role);
    let pick = this.pickAccountFor(kinds, role, tier, avoid);
    let warn: string | null = null;
    // A mixed pool landed on another agent than the base one: that agent must load its config in this checkout, else the base agent takes the run.
    if (pick.account && (pick.account.provider === "bedrock" || (kinds.length > 1 && pick.account.agent !== this.d.agent.kind))) {
      const selected = pick.account.provider === "bedrock" ? this.bedrockModelFor(role.model, tier) : undefined;
      const reason = await this.notReady(pick.account, workdir, selected);
      if (reason) {
        if (pick.account.provider === "bedrock") {
          warn = `Bedrock account ${pick.account.name} is not ready (${reason}): another account takes the run`;
          pick = this.pickAccountFor(kinds, role, tier, [...avoid, pick.account.name]);
        } else {
          warn = notReadyLine(pick.account.agent, reason);
          pick = this.pickAccountFor(kinds.filter((kind) => kind !== pick.account!.agent), role, tier, avoid);
        }
      }
    }
    return { pick, kind: pick.account?.agent ?? kinds[0]!, warn };
  }

  /** What the daemon knows of an account's window, from the setting it keeps. */
  usageOf(name: string): AccountUsage {
    return readUsage(this.d.db.setting(usageKey(name)));
  }

  private setUsage(name: string, usage: AccountUsage): void {
    this.d.db.setSetting(usageKey(name), JSON.stringify(usage));
  }

  /** The model a session on a Bedrock account launches with, and the one its readiness check invokes: `agent.model` counts only when Claude is the project's agent, as at launch. */
  private bedrockModelFor(roleModel: string | null | undefined, tier: Tier | null): string {
    const settings = this.d.settings();
    return bedrockLaunchModel({ role: roleModel, table: settings.tiers, tier, base: this.agentOf("claude") === this.d.agent ? settings.model : null });
  }

  /** Bedrock throttling belongs to its account; subscription limits belong to the agent. */
  private limitFor(run: Run, text: string, now: number): AgentLimit | null {
    return this.accountOf(run)?.provider === "bedrock"
      ? readBedrockThrottle(text, now)
      : this.agentOf(run.agent).limit?.(text, now) ?? null;
  }

  /** What the score knows of an account: its usage, the live runs on it over every project, its samples. */
  private accountState(name: string): AccountState {
    const account = this.d.accounts?.().find((a) => a.name === name);
    const spend = account?.provider === "bedrock" ? bedrockSpend(this.d.db.bedrockTokens(name), Date.now()) : null;
    return { usage: this.usageOf(name), live: this.d.db.liveRuns().filter((r) => r.account === name).length, samples: readSamples(this.d.db.setting(samplesKey(name))), spent: spend?.spent, burnPerDay: spend?.burnPerDay, unknownSpend: spend?.unknown };
  }

  /**
   * The account a new run of `agent` takes (`pickAccount`): the role's named one while a run may start
   * on it, else the pool's choice by score, with every account ranked and why. The run's tier is the
   * demand the projection adds for it (`balance.burn`); a run with no tier counts as the default one.
   * With no account open, the least bad one that is not held (`taken`): a run that starts anyway stays
   * in the pool. The account is null on the owner's own login, or when every account is held.
   */
  private pickAccountFor(agent: Kinds, role: Pick<Role, "account"> | null, tier: Tier | null, avoid: string[] = []): AccountPick {
    const pool = this.accountsFor(agent);
    if (!pool.length) return { account: null, ranked: [], taken: false };
    const now = Date.now();
    const balance = this.d.balance?.() ?? BALANCE;
    const pick = pickAccount(pool, (n) => this.accountState(n), agent, now, tier ?? undefined, balance, avoid);
    if (role?.account) {
      const named = pool.find((a) => a.name === role.account && !avoid.includes(a.name));
      const score = named ? pick.ranked.find((s) => s.name === named.name) : null;
      if (named && score && OPEN.includes(score.verdict)) return { account: named, ranked: pick.ranked, taken: false };
    }
    return pick;
  }

  /** Why each run went on its account, kept from the pick until its `run.start` event: `saveRun` sets it, `launch` (its one caller) reads and drops it, so nothing stays. */
  private accountWhy = new Map<string, string>();
  /** The runs that wanted the local stack and found no free range of ports, kept the same way until their `run.start` event. */
  private noPorts = new Set<string>();

  /** The account a run is on, as the pool has it now; null on the owner's own login or when it was removed. */
  private accountOf(run: Pick<Run, "account" | "agent">): Account | null {
    return run.account ? (this.accountsFor(this.agentOf(run.agent).kind).find((a) => a.name === run.account) ?? null) : null;
  }

  /**
   * The account's windows as the session's own status line reported them after a turn: the usage kept
   * for the run's account is updated and one sample a minute kept for the burn rate. A report tagged
   * with another account than the run's (a session that stayed up after the run moved) is dropped, and
   * so is one from a run on the owner's own login, which the pool does not list. The board is told
   * only when a whole percent changed.
   */
  windowsReported(run: Pick<Run, "account" | "agent">, report: UsageReport, account: string | null, now: number): boolean {
    if (!run.account || (account && account !== run.account)) return false;
    if (this.accountOf(run)?.provider === "bedrock") return false;
    const before = this.usageOf(run.account);
    const after = usageReported(before, now, report, "statusline");
    this.setUsage(run.account, after);
    this.d.db.usageSample(run.account, now, after.fiveHour.used, after.sevenDay.used);
    if (usageChanged(before, after)) this.d.changed();
    return true;
  }

  /** Whether the run was ever on the account (null: the owner's own login): where it is now, or either side of one of its moves. A session names only an account its run was on. */
  private wasOn(run: Pick<Run, "id" | "account">, account: string | null): boolean {
    if ((run.account ?? null) === account) return true;
    return this.d.db.runEvents(run.id).some((e) => {
      const move = e.type === "run.rehome" ? rehomeMove(e.summary) : null;
      return move != null && (move.from === account || move.to === account);
    });
  }

  /** How many times the run moved between accounts within the last `REHOME_WINDOW_MS`: its `run.rehome` events. */
  private movesWithin(run: Run, now: number): number {
    return this.d.db.runEvents(run.id).filter((e) => e.type === "run.rehome" && now - e.ts < REHOME_WINDOW_MS).length;
  }

  /**
   * A run stopped on its account's usage limit moves to the best account it may use (`pickFor`, over
   * the role's kinds: a builder under `auto` may go on as Codex, a reviewer only on another Claude
   * account): a fresh session on it, in the same worktree, told where it was, with the role's prompt
   * for the agent it lands on (`saveRun` wrote one per kind). False when there is nowhere to go: a
   * full or busy account is not taken (`taken`), the run waits for the reset as it does without a
   * pool, and the monitor tries again while it waits (`checkLimit`). The account it left is the
   * caller's to mark exhausted (`stoppedOnLimit`); here it is only passed over.
   */
  private async rehome(run: Run, limit: AgentLimit, now: number): Promise<boolean> {
    const fromKind = this.agentOf(run.agent).kind;
    const from = run.account;
    const role = this.d.roles().find((r) => r.name === run.role) ?? null;
    const avoid = from ? [from] : [];
    const picked = role ? await this.pickFor(role, run.tier ?? null, run.workdir, avoid) : { pick: this.pickAccountFor(fromKind, null, run.tier ?? null, avoid), kind: fromKind, warn: null };
    const { pick } = picked;
    const next = pick.taken ? null : pick.account;
    if (!next) return false;
    const toKind = next.agent;
    const runDir = join(this.d.dataDir, "runs", run.id);
    this.limited.delete(run.id);
    this.idleSince.delete(run.id);
    this.d.db.updateRun(run.id, { account: next.name, agent: toKind, session_id: null, resumed_at: null, last_event_at: now, stage: null });
    run.account = next.name;
    run.agent = toKind;
    this.event(run, "shogun", "run.rehome", rehomeLine({ fromAgent: fromKind, from, limit: limitLine(limit, now), toAgent: toKind, pick: pickLine(pick) }));
    if (picked.warn) this.event(run, "shogun", "run.warn", picked.warn);
    // The "moved too often" card too: the run is at work on another account, its question is moot, and a later one must open fresh.
    this.closeCards(run, ["idle", "screen", "ask", "permission", "stuck"], "dismissed", "the run moved to another account");
    this.resuming.add(run.id);
    try {
      run = await this.ensureWorkdir(run);
      const promptFile = join(runDir, "rehome.txt");
      writePrivate(promptFile, `${this.rolePrompt(runDir, toKind).trimEnd()}\n\n${REHOMED}\n`);
      const script = await this.launchScript(run, promptFile, { sessionId: null });
      await this.d.sessions.kill(run.session);
      if (!existsSync(run.workdir)) throw new Error(WORKTREE_MISSING);
      await this.d.sessions.start(run.session, run.workdir, script);
    } catch (e) {
      await this.fail(run, `the session did not start on account ${next.name}: ${(e as Error).message}`);
      return true;
    } finally {
      this.resuming.delete(run.id);
    }
    this.setStatus(run, "starting");
    this.d.changed();
    return true;
  }

  /**
   * The run moved `REHOME_MAX` times within the hour and hit its limit again: it moves no more (never
   * a loop between accounts) and waits for the reset where it is, and one `stuck` card asks the owner
   * whether to wait or to stop it (`answerMoved`). No second card while one is open.
   */
  private async movedTooOften(run: Run, limit: AgentLimit, now: number): Promise<void> {
    if (this.d.db.openCards(run.id, undefined, true).some((c) => c.kind === "stuck")) return;
    const where = run.account ? `account ${run.account}` : "its own login";
    const question = `${issueRef(run.issue)} ${run.title}\nmoved between accounts ${REHOME_MAX === 2 ? "twice" : `${REHOME_MAX} times`} within an hour and hit the usage limit again, on ${where} (${limitLine(limit, now)}). It moves no more: wait for the reset, or stop the run?`;
    await this.openCard(run, "stuck", question, {
      choices: [
        { label: WAIT_RESET, description: `the run stays on ${where} and goes on when the limit lifts; it is not moved again this hour` },
        { label: STOP_RUN, description: `the run ends and ${issueRef(run.issue)} is released, to be taken again on whatever account is open` },
      ],
    });
  }

  /** The owner's answer on a run that moved too often: wait (the card closes, the run waits for the reset as it does), or stop the run. */
  private async answerMoved(card: Card, a: { option?: number; text?: string }, by: string): Promise<void> {
    const run = this.d.db.getRun(card.run_id!);
    if (!run) return;
    const label = a.option !== undefined ? (card.choices[a.option]?.label ?? `option ${a.option + 1}`) : (a.text ?? "acknowledged");
    this.d.db.closeCard(card.id, "answered", label);
    this.event(run, by, "answer", `stuck: ${label}`.slice(0, 300));
    this.d.changed();
    if (label === STOP_RUN && LIVE.includes(run.status)) await this.stop(run.id, by);
  }

  // ---- roles ----

  /** The role that runs at a place, unless the project turned it off; the first one listed when there are several. */
  private roleAt(place: Place): Role | null {
    return rolesAt(this.d.roles(), place, this.d.settings().off)[0] ?? null;
  }

  /** Where a run's role runs; a role no longer known keeps the place a built-in one of its name had. */
  private placeOfRun(run: Run): Place | null {
    const role = this.d.roles().find((r) => r.name === run.role);
    if (role) return placeOf(role);
    return BUILT_IN_PLACES[run.role] ?? null;
  }

  private readOnly(roleName: string): boolean {
    return readsOnly(this.d.roles().find((r) => r.name === roleName), roleName);
  }

  /** A run on a schedule works on the project as a whole, and one fixing the base branch on a red commit: no issue in the tracker is theirs. */
  private onProject(run: Run): boolean {
    return run.issue.startsWith(SCHEDULED) || run.issue.startsWith(BASE_FIX);
  }

  // ---- serial lanes ----

  /** The agents' setup the project lets merge on its own (`merge.allowSetup`). */
  private allowSetup(): string[] {
    return this.d.settings().merge.allowSetup ?? [];
  }

  /** The project's serial lanes (`dispatch.lanes`). */
  private lanes(): Lane[] {
    return this.d.settings().lanes ?? [];
  }

  /** The files of each open pull request the project's runs are on, read once a minute at most: what holds a lane. */
  private prFiles = new Map<number, { at: number; files: string[] | null }>();

  /** The open pull requests of the project's runs (live, or handed over) with their files, as the lanes read them. */
  private async lanePrs(): Promise<Array<{ pr: number; issue: string; files: string[] | null }>> {
    const runs = [...this.d.db.liveRuns(this.d.project), ...this.d.db.followedRuns(this.d.project)].filter((r) => r.pr != null);
    const out: Array<{ pr: number; issue: string; files: string[] | null }> = [];
    const seen = new Set<number>();
    for (const run of runs) {
      if (seen.has(run.pr!)) continue;
      seen.add(run.pr!);
      const kept = this.prFiles.get(run.pr!);
      let files = kept && Date.now() - kept.at < LANE_FILES_MS ? kept.files : undefined;
      if (files === undefined) {
        const state = await this.d.codeHost.pr(run.pr!).catch(() => null);
        if (state && state.state !== "open") continue;
        files = state?.files ?? null;
        this.prFiles.set(run.pr!, { at: Date.now(), files });
      }
      out.push({ pr: run.pr!, issue: run.issue, files });
    }
    return out;
  }

  /** The submodules the base declares, last read, or null when they could not be (`submodulePaths`). */
  private subPaths: { at: number; paths: string[] | null } | null = null;

  /**
   * The paths of the submodules the base declares (`Workspace.submodulePaths`), read once a minute at
   * most: a pull request moving one's gitlink is the owner's to merge. [] for a workspace that has
   * none; null when they cannot be read now, which is kept the same minute.
   */
  private async submodulePaths(): Promise<string[] | null> {
    if (!this.d.workspace.submodulePaths) return [];
    if (this.subPaths && Date.now() - this.subPaths.at < LANE_FILES_MS) return this.subPaths.paths;
    const paths = await this.d.workspace.submodulePaths().catch(() => null);
    this.subPaths = { at: Date.now(), paths };
    return paths;
  }

  /** Who holds each lane now: a pull request touching its files, or a builder started on an issue in it (`lane.hold`). */
  async laneHolds(): Promise<LaneHold[]> {
    const lanes = this.lanes();
    if (!lanes.length) return [];
    const building = this.d.db.liveRuns(this.d.project).map((r) => ({ issue: r.issue, lanes: this.d.db.runEvents(r.id).filter((e) => e.type === "lane.hold").map((e) => e.summary) })).filter((b) => b.lanes.length);
    return laneHeld(await this.lanePrs(), lanes, building);
  }

  /** Whether a pull request holds a lane, from the files last read for it: the merge line takes it first. */
  private holdsLane(pr: number | null): boolean {
    if (pr == null || !this.lanes().length) return false;
    return lanesTouched(this.prFiles.get(pr)?.files ?? null, this.lanes()).length > 0;
  }

  // ---- start ----

  /** Starts on a ready issue: its before-build roles first, one after the other, then the builder. */
  async start(issue: Issue, via: string, note?: string): Promise<Run> {
    const role = this.nextBeforeBuild(issue.id) ?? this.roleAt("build");
    if (!role) throw new Error("no role builds: give one role on: build");
    return this.claimed(issue, () => {
      // The plan's question is answered by the start itself.
      this.closeIssueCards(issue.id, ["plan"], "the issue was queued");
      return this.launch(issue, role.name, via, undefined, note);
    });
  }

  /**
   * Starts on an issue no live run holds and no other start is preparing: the claim is taken before the first await, so two
   * starts side by side (two dispatch passes, a pass and the owner's click) never put two runs on one issue.
   */
  private async claimed(issue: Issue, go: () => Promise<Run>): Promise<Run> {
    if (this.claims.has(issue.id) || this.d.db.liveRuns(this.d.project).some((r) => r.issue === issue.id)) throw new Error(`${issueRef(issue.id)} already has a run`);
    this.claims.add(issue.id);
    try {
      return await go();
    } finally {
      this.claims.delete(issue.id);
    }
  }

  /** The next before-build role that has not yet reported on the issue, other than the one reporting now. */
  private nextBeforeBuild(issue: string, reporting?: string): Role | null {
    const done = new Set(this.d.db.issueRuns(this.d.project, issue).filter((r) => r.outcome === "report").map((r) => r.role));
    if (reporting) done.add(reporting);
    return rolesAt(this.d.roles(), "before-build", this.d.settings().off).find((r) => !done.has(r.name)) ?? null;
  }

  /** Starts a planner on a rough issue: it writes the plan into the issue, and the owner decides whether to build it. */
  async plan(issue: Issue, via: string, note?: string): Promise<Run> {
    const role = this.roleAt("plan");
    if (!role) throw new Error("no role plans: give one role on: plan, or turn it on");
    return this.claimed(issue, () => this.launch(issue, role.name, via, undefined, note));
  }

  /** Starts that have not yet become live runs: they hold a place under the cap all the same. */
  startsInProgress(): number {
    return this.preparing;
  }

  /** The issues a start is being launched on: the next dispatch pass counts them as taken. */
  issuesStarting(): string[] {
    return [...this.claims];
  }

  /**
   * Starts a run in a role. `after` is set when it follows another run on the same issue or pull
   * request, or works on what no run claimed (a merged pull request, the project): the issue is not claimed again.
   * `note` goes into the prompt of a run that starts fresh all the same (the owner's answer to the card its last run ended on).
   */
  private async launch(issue: Issue, roleName: string, via: string, after?: { branch?: string; pr?: number; note?: string; vars?: Partial<Record<"event" | "issues", string>> }, note?: string): Promise<Run> {
    const { db, project } = this.d;
    const role = this.d.roles().find((r) => r.name === roleName);
    if (!role) throw new Error(`no ${roleName} role`);
    if (role.agent && role.agent !== this.d.agent.kind && !isAuto(role.agent) && !this.d.agents?.[role.agent]) throw new Error(`the ${roleName} role names the agent ${role.agent}, which shogun-flow does not know`);
    const id = randomBytes(4).toString("hex");
    const readOnly = this.readOnly(roleName);
    // A role that reads an issue before it is built reads the base branch: there is no run branch yet.
    const branch = after?.branch ?? (readOnly ? this.d.baseBranch : branchFor(issue.id, issue.title));
    // Held from the checkout until the run is saved as live, so the cleanup of an ended run on the issue cannot remove it meanwhile.
    this.preparing++;
    const { run, pick, warn, subs, deps } = await this.withIssue(issue.id, async () => {
      let workdir: string;
      let subs: string[];
      let deps: string[] = [];
      // The commit a reviewer reads is the one its checkout is at, whatever the code host says the head is.
      let head: string | null = null;
      let lane = "";
      let comments: string | undefined;
      let tier: TierPick | null = null;
      let picked: Awaited<ReturnType<RunManager["pickFor"]>>;
      try {
        tier = await this.tierFor(issue, role, after);
        // A builder in a serial lane is told what it merges after.
        lane = placeOf(role) === "build" && !after ? laneText(issue, this.lanes(), await this.laneHolds()) : "";
        // A planner whose session cannot reach the tracker (the daemon writes its plan, `describe`) is handed the issue's comments.
        if (placeOf(role) === "plan" && this.d.tracker.describe && this.d.tracker.comments) comments = await this.d.tracker.comments(issue.id).catch((e: Error) => `(the comments could not be read: ${e.message})`);
        workdir = await this.d.workspace.prepare(issue.id, branch, readOnly, id);
        // Before the launch, which closes the git setup of what is checked out by then.
        subs = await this.submodules(workdir);
        if (readOnly) deps = await this.lendDeps(issue.id, workdir);
        if (placeOf(role) === "after-build") head = await this.d.workspace.head(workdir).catch(() => null);
        // The agent and its account, once the checkout exists: an agent that cannot load its config there is passed over.
        picked = await this.pickFor(role, tier?.tier ?? null, workdir);
      } finally {
        this.preparing--;
      }
      const told = note ? { ...after, note: [after?.note, note].filter(Boolean).join("\n\n") } : after;
      return { run: this.saveRun(id, issue, role, branch, workdir, head, picked, told, lane, tier?.tier ?? null, comments, deps), pick: tier, warn: picked.warn, subs, deps };
    });
    const { workdir } = run;
    // A builder in a lane holds it from its start, so the next issue in the lane waits for it before any pull request exists.
    if (placeOf(role) === "build" && !after) for (const name of lanesOf(issue, this.lanes())) this.event(run, "shogun", "lane.hold", name);
    const why = this.accountWhy.get(id);
    this.accountWhy.delete(id);
    // A run on another agent than the configured one says so, after its account.
    const onAgent = run.agent !== this.d.agent.kind ? ` · on ${run.agent}` : "";
    this.event(run, via, "run.start", `${issueRef(issue.id)} ${issue.title} · ${role.name}@${role.version} · ${this.d.settings().permissions === "auto" ? "prompts off" : "prompts on"}${why ? ` · ${why}` : ""}${onAgent}${pick ? ` · tier ${pick.why}` : ""}`);
    // Under `auto` the picked agent could not start in this checkout: the base agent took the run, and the warning says why.
    if (warn) this.event(run, "shogun", "run.warn", warn);
    if (this.noPorts.delete(id)) this.event(run, "shogun", "run.warn", NO_PORTS);
    this.noteSubmodules(run, subs);
    this.noteDeps(run, deps);
    // Each step up is its own event: the last builder on the issue ended blocked or failed, this one gets more.
    if (pick?.steppedFrom) this.event(run, "shogun", "run.tier", `${issueRef(issue.id)}: tier ${pick.why}`);
    // The issue is claimed once: a run that follows another works on what is already taken.
    if (!after) await this.track(run, this.d.tracker.claim(issue.id, `shogun-flow started run ${id} on branch \`${branch}\`.`), `claimed ${issueRef(issue.id)}: in progress`, "claim failed");
    try {
      // Never a session anywhere else: an agent started outside its worktree could reach the whole home directory.
      if (!existsSync(workdir)) throw new Error(WORKTREE_MISSING);
      await this.d.sessions.start(run.session, workdir, await this.launchScript(run, join(this.d.dataDir, "runs", id, "prompt.txt")));
    } catch (e) {
      this.launching.delete(id);
      const reason = `${NOT_STARTED}: ${(e as Error).message}`;
      // The run before it decides what happens to the pull request, so this one ends without a card.
      if (after) {
        this.setStatus(run, "failed", { outcome: reason.slice(0, 200) });
        this.cleanup(run);
      } else await this.fail(run, reason);
      throw e;
    }
    this.launching.delete(id);
    this.d.changed();
    return run;
  }

  /**
   * The tier a run on an issue starts on (`tierOf`); null for a run on the project or the base
   * branch. A builder is read against the last builder run on the issue (one up after a blocked or
   * failed one), and a run with a pull request against its files (a lane raises the floor).
   */
  private async tierFor(issue: Issue, role: Role, after?: { pr?: number }): Promise<TierPick | null> {
    if (this.onProject({ issue: issue.id } as Run)) return null;
    const previous = placeOf(role) === "build" ? (this.d.db.issueRuns(this.d.project, issue.id).filter((r) => r.ended_at !== null && this.placeOfRun(r) === "build").at(-1) ?? null) : null;
    const pr = after?.pr ?? previous?.pr ?? null;
    const files = pr != null && this.lanes().length ? await this.filesOf(pr) : null;
    return tierOf({ issue, role, lanes: this.lanes(), files, previous: previous ? { tier: previous.tier ?? null, ending: endingOf(previous) ?? "stopped" } : null });
  }

  /** The files of a pull request's diff, as last read for the lanes (`prFiles`, kept a minute), else read now; null when the code host cannot list them. */
  private async filesOf(pr: number): Promise<string[] | null> {
    const kept = this.prFiles.get(pr);
    if (kept && Date.now() - kept.at < LANE_FILES_MS) return kept.files;
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    const files = state?.files ?? null;
    this.prFiles.set(pr, { at: Date.now(), files });
    return files;
  }

  /** Writes the run's prompt (the role's Codex section when the run landed on Codex, `promptFor`) and saves it, starting, on the agent and account `picked`. */
  private saveRun(id: string, issue: Issue, role: Role, branch: string, workdir: string, head: string | null, picked: { pick: AccountPick; kind: string }, after?: { branch?: string; pr?: number; note?: string; vars?: Partial<Record<"event" | "issues", string>> }, lane = "", tier: Tier | null = null, comments?: string, deps: string[] = []): Run {
    const { db, project } = this.d;
    const runDir = join(this.d.dataDir, "runs", id);
    makeRunDir(runDir);

    const { pick, kind } = picked;
    // The run's own ports, picked over every project's live runs on this machine before it is saved as one of them.
    const wantsStack = !!this.d.settings().localStack;
    const ports = wantsStack ? portRange(db.liveRuns().flatMap((r) => (r.ports ? [r.ports] : [])), this.d.daemonPort?.() ?? 0) : null;
    if (wantsStack && !ports) this.noPorts.add(id);
    const promptFile = join(runDir, "prompt.txt");
    const vars: Record<Exclude<PlaceholderName, (typeof CARD_PLACEHOLDERS)[number]>, string | number> = { ask: this.agentOf(kind).ask, number: issue.id, issue: issueRef(issue.id), title: issue.title, body: issue.body || "(no description)", url: issue.url, repo: project, branch, base: this.d.baseBranch, pr: after?.pr ?? "", lane, lanes: lanesText(this.lanes()), stack: stackText(this.stack(ports), "session"), event: after?.vars?.event ?? "", issues: after?.vars?.issues ?? "", goal: this.goal() || "(no goal yet)", suggestions: suggestionsText(this.proposals().map((x) => x.proposal)), decided: this.decided(), ...planWords(this.d.tracker.kind, issue.id, comments) };
    const notes = [...(deps.length ? [depsLine(deps)] : []), ...(after?.note ? [after.note] : [])];
    const withNote = (prompt: string) => (notes.length ? `${prompt.trimEnd()}\n\n${notes.join("\n\n")}\n` : prompt);
    writePrivate(promptFile, withNote(fillPrompt(promptFor(role, kind), vars)));
    // The prompt for each other agent the role may take (`kindsFor`, with that agent's way to ask), should the run move there on its limit (`rehome`).
    for (const other of this.kindsFor(role).filter((k) => k !== kind)) writePrivate(join(runDir, `prompt.${other}.txt`), withNote(fillPrompt(promptFor(role, other), { ...vars, ask: this.agentOf(other).ask })));
    const now = Date.now();
    const run: Run = {
      id,
      project,
      issue: issue.id,
      title: issue.title,
      url: issue.url,
      role: role.name,
      role_version: role.version,
      agent: kind,
      status: "starting",
      stage: null,
      pr: after?.pr ?? null,
      branch,
      workdir,
      session: `sf-${id}`,
      session_id: null,
      resumes: 0,
      resumed_at: null,
      last_message: null,
      outcome: null,
      started_at: now,
      ended_at: null,
      last_event_at: now,
      cleaned_at: null,
      merged_at: null,
      pr_closed_at: null,
      head,
      tokens_in: 0,
      tokens_out: 0,
      tokens_cache_read: 0,
      tokens_cache_write: 0,
      model: null,
      account: pick.account?.name ?? null,
      tier,
      ports,
    };
    if (pick.ranked.length) this.accountWhy.set(id, pickLine(pick));
    db.insertRun(run);
    this.launching.add(id);
    return run;
  }

  /**
   * `shogun-issue` in the run's own `bin/`, a folder its session cannot write: a wrapper that runs
   * `issueCommand`. What the session's environment gets: that folder first on PATH, and
   * `SHOGUN_ISSUES` for the agent's sandbox and the guard. Nothing without `issueCommand`.
   */
  private issueBin(runDir: string): Record<string, string> {
    if (!this.d.issueCommand) return {};
    const bin = join(runDir, "bin");
    makeRunDir(bin);
    writePrivate(join(bin, "shogun-issue"), `#!/bin/sh\nexec ${this.d.issueCommand} "$@"\n`, 0o700);
    return { SHOGUN_ISSUES: "1", PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` };
  }

  /** Writes what the agent needs into the run's directory; returns the script that starts its session. */
  private async launchScript(run: Run, promptFile: string, resume?: { sessionId: string | null; note?: string }): Promise<string> {
    const runDir = join(this.d.dataDir, "runs", run.id);
    const settings = this.d.settings();
    const readOnly = this.readOnly(run.role);
    const role = this.d.roles().find((r) => r.name === run.role);
    const agent = this.agentOf(run.agent);
    const account = this.accountOf(run);
    const envFile = this.d.envFile?.() ?? null;
    if (envFile?.logins?.length) this.d.db.addEvent(this.d.project, run.id, "shogun", "env.logins-dropped", `not passed to the session: ${envFile.logins.join(", ")}, a GitHub login inside the sandbox`);
    // The session's temp folder is its own: a file a command outside the sandbox reads is in it or in the worktree.
    const tmp = makeRunTmp(run.id, this.d.tmpRoot);
    const issues = this.issueBin(runDir);
    // The run's own ports while the project's stack is still open here: a resumed or moved session keeps the range it started with.
    const stack = run.ports && settings.localStack ? { ports: run.ports } : null;
    // The run's tier picks the model and the effort when the project has a tier table; a role's own model wins over it.
    const tiered = tierLaunch(settings.tiers, agent.kind, run.tier, account?.provider === "bedrock");
    const baseModel = agent === this.d.agent ? settings.model : null;
    const configuredModel = agent.kind === "claude"
      ? claudeLaunchModel({ role: role?.model, table: settings.tiers, tier: run.tier, base: baseModel })
      : role?.model ?? tiered?.model ?? baseModel;
    let launchModel = account?.provider === "bedrock" ? this.bedrockModelFor(role?.model, run.tier ?? null) : configuredModel;
    // A model the agent does not offer would fail the session.
    if (launchModel && account?.provider !== "bedrock" && !offersModel(agent.models?.(account ?? null), launchModel)) {
      this.event(run, "shogun", "run.warn", agent.kind === "claude"
        ? `claude does not offer the model ${launchModel}: the session starts on ${claudeLaunchModel({})} instead`
        : unknownModelLine(agent.kind, launchModel));
      launchModel = agent.kind === "claude" ? claudeLaunchModel({}) : null;
    }
    if (agent.kind === "claude") writePrivate(join(runDir, "launch-model"), launchModel!);
    // The secrets the owner granted this run, read from the store when the script runs: names here, never a value.
    const granted = this.grantedAll(run);
    this.holdGranted(run, granted);
    const grantCommand = granted.length ? (this.d.grants?.command(granted) ?? null) : null;
    const attribution = await this.d.attribution?.().catch((): Attribution => ({}));
    const launch = agent.launch({
      runId: run.id,
      name: `${issueRef(run.issue)} ${run.title}`.slice(0, 60),
      runDir,
      workdir: run.workdir,
      promptFile,
      permissions: settings.permissions,
      // Claude always gets an explicit model; Codex uses its own default when none is named.
      model: launchModel,
      effort: tiered?.effort ?? null,
      env: { ...this.d.env(run.id), ...(resume ? {} : (this.d.probe?.(run.id, agent.kind, runDir, !!stack) ?? {})), SHOGUN_RUN_DIR: runDir, SHOGUN_WORKTREE: run.workdir, TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp, ...(readOnly ? { SHOGUN_READ_ONLY: "1" } : { SHOGUN_BRANCH: run.branch, ...(run.pr != null ? { SHOGUN_PR: String(run.pr) } : {}) }), ...(envFile ? { SHOGUN_ENV_FILE: envFile.path } : {}), ...issues, ...accountEnv(account), ...(stack ? stackEnv(stack.ports) : {}) },
      ...(account ? { account: { name: account.name, ...(account.configDir ? { configDir: account.configDir } : {}), ...(account.home ? { home: account.home } : {}) } } : {}),
      hookCommand: this.d.hookCommand,
      guardCommand: this.d.guardCommand,
      ...(this.d.statusCommand ? { statusCommand: this.d.statusCommand } : {}),
      ...(this.d.secretCommand ? { secretCommand: this.d.secretCommand } : {}),
      ...(envFile ? { envFile: { path: envFile.path, command: envFile.command } } : {}),
      ...(this.d.envDefaults ? { envDefaults: this.d.envDefaults() } : {}),
      ...(grantCommand ? { grants: { command: grantCommand } } : {}),
      readOnly,
      ...(this.notes() ? { notes: this.notes() } : {}),
      // Every run's folder, this one's among them: what the session needs from its own is passed to it.
      closedDirs: [join(this.d.dataDir, "runs"), join(this.d.dataDir, "hr"), join(this.d.dataDir, "pm")],
      ...(settings.hosts?.length ? { hosts: settings.hosts } : {}),
      ...(stack ? { localStack: stack } : {}),
      ...(Object.keys(settings.mcpServers ?? {}).length ? { mcpServers: settings.mcpServers } : {}),
      ...(attribution && Object.keys(attribution).length ? { attribution } : {}),
      ...(resume ? { resume } : {}),
    });
    return writeLaunch(runDir, launch, this.d.hookSecret?.(run.id));
  }

  /**
   * The run's checkout, made again from its branch when it is gone. A read-only one that is still
   * there is kept as it is: made again, it would move to the branch's newest pushed commit.
   */
  private async ensureWorkdir(run: Run): Promise<Run> {
    const readOnly = this.readOnly(run.role);
    if (readOnly && existsSync(run.workdir)) return run;
    const gone = !existsSync(run.workdir);
    const { workdir, subs, deps } = await this.withIssue(run.issue, async () => {
      const dir = await this.d.workspace.prepare(run.issue, run.branch, readOnly, this.reviewCheckout(run));
      const subs = await this.submodules(dir);
      return { workdir: dir, subs, deps: readOnly ? await this.lendDeps(run.issue, dir) : [] };
    }).catch((e: Error) => {
      throw new Error(`${WORKTREE_MISSING}: ${e.message}`);
    });
    if (gone) this.event(run, "shogun", "run.worktree", `made the worktree again from ${run.branch}`);
    this.noteSubmodules(run, subs);
    this.noteDeps(run, deps);
    if (workdir === run.workdir) return run;
    this.d.db.updateRun(run.id, { workdir });
    return { ...run, workdir };
  }

  /** The submodules a checkout's repository declares, checked out under it (`Workspace.submodules`): what fails there never fails the run. */
  private async submodules(workdir: string): Promise<string[]> {
    return (await this.d.workspace.submodules?.(workdir).catch((e: Error) => [`the submodules could not be checked out: ${e.message}`])) ?? [];
  }

  /** Each submodule checked out is a `run.worktree` event, each one that could not be a `run.warn`. */
  private noteSubmodules(run: Run, lines: string[]): void {
    for (const line of lines) this.event(run, "shogun", line.startsWith("checked out ") ? "run.worktree" : "run.warn", line);
  }

  /** The dependencies the issue's own checkout installed, lent to a read-only one (`Workspace.lendDeps`): what fails there never fails the run. */
  private async lendDeps(issue: string, workdir: string): Promise<string[]> {
    return (await this.d.workspace.lendDeps?.(issue, workdir).catch(() => [])) ?? [];
  }

  /** One `workspace.deps` event naming the package folders lent to. */
  private noteDeps(run: Run, deps: string[]): void {
    if (deps.length) this.event(run, "shogun", "workspace.deps", `linked node_modules from the builder's worktree: ${deps.map(depsName).join(", ")}`);
  }

  /** Older read-only runs used one checkout per issue; keep their saved path on resume and cleanup. */
  private reviewCheckout(run: Run): string | undefined {
    return run.workdir.endsWith(`/issue-${run.issue}-review`) ? undefined : run.id;
  }

  /**
   * The role's prompt for the agent a run's session runs as: `prompt.<kind>.txt` when `saveRun` wrote
   * one for that kind (the run started on another agent and moved, `rehome`), else `prompt.txt`. A
   * resume after a move across agents reads the same one the move did.
   */
  private rolePrompt(runDir: string, kind: string): string {
    const own = join(runDir, `prompt.${kind}.txt`);
    return readFileSync(existsSync(own) ? own : join(runDir, "prompt.txt"), "utf8");
  }

  /** Start the session again in the same workspace and on the same branch, with the prompt of the agent it runs as. */
  private async resume(run: Run, why: string, o: { note?: string; counts?: boolean } = {}): Promise<void> {
    const runDir = join(this.d.dataDir, "runs", run.id);
    const n = run.resumes + (o.counts === false ? 0 : 1);
    const now = Date.now();
    const lost = run.session_id !== null && run.resumed_at !== null && now - run.resumed_at < RESUME_LOST_MS;
    const sessionId = lost ? null : run.session_id;
    const how = sessionId ? `conversation ${sessionId}` : lost ? `fresh start, conversation ${run.session_id} did not resume` : "fresh start, no conversation to resume";
    this.resuming.add(run.id);
    this.d.db.updateRun(run.id, { resumes: n, session_id: sessionId, resumed_at: sessionId ? now : null, last_event_at: now });
    this.event(run, "shogun", "run.resume", `${why}${o.counts === false ? "" : ` · resume ${n} of ${MAX_RESUMES}`} · ${how}`);
    this.closeCards(run, ["idle", "screen", "ask", "permission"], "dismissed", "the session was resumed");
    for (const m of [this.lastTool, this.idleSince, this.background, this.limited]) m.delete(run.id);
    try {
      run = await this.ensureWorkdir(run);
      const promptFile = join(runDir, "resume.txt");
      writePrivate(promptFile, `${this.rolePrompt(runDir, run.agent).trimEnd()}\n\n${IN_PROGRESS}\n${o.note ? `\n${o.note}\n` : ""}`);
      const script = await this.launchScript(run, promptFile, { sessionId, note: o.note });
      await this.d.sessions.kill(run.session);
      if (!existsSync(run.workdir)) throw new Error(WORKTREE_MISSING);
      await this.d.sessions.start(run.session, run.workdir, script);
    } catch (e) {
      return this.fail(run, `the session did not start again: ${(e as Error).message}`);
    } finally {
      this.resuming.delete(run.id);
    }
    this.setStatus(run, "starting");
  }

  // ---- what the agent reports ----

  /**
   * One of the agent's hooks. `signalId` is the forwarder's id for it, the same in the spool, so a
   * signal is applied once. What the spool kept from while the daemon was away goes first. `account`
   * is the one the session runs on, as its forwarder says (`SHOGUN_ACCOUNT`; null: the owner's own
   * login; undefined from a forwarder that does not say), so a session that ends after its run moved
   * still charges its tokens to its own account.
   */
  async onHook(runId: string, event: string, payload: Record<string, unknown>, signalId?: string, spooled = false, account?: string | null): Promise<void> {
    const started = this.d.db.getRun(runId);
    if (!started) return;
    if (signalId) {
      if (this.heard.has(signalId)) return;
      this.heard.add(signalId);
      if (this.heard.size > HEARD_MAX) this.heard.delete(this.heard.values().next().value!);
    }
    if (!spooled) await this.readSpool(runId);
    if (typeof payload.transcript_path === "string" && this.transcripts.get(runId) !== payload.transcript_path) {
      this.transcripts.set(runId, payload.transcript_path);
      try {
        writePrivate(join(this.d.dataDir, "runs", runId, "transcript"), payload.transcript_path);
      } catch {
        /* the run's directory is gone */
      }
    }
    const agent = this.agentOf(started.agent);
    // Kept after the run ends too: the session's last turn and its end still count.
    const usage = agent.usage?.(payload);
    if (usage) {
      this.d.db.recordUsage(runId, usage, account !== undefined && this.wasOn(started, account) ? account : undefined);
      if (agent.kind === "claude" && usage.model) {
        try {
          const launched = readFileSync(join(this.d.dataDir, "runs", runId, "launch-model"), "utf8").trim();
          if (launched && !claudeModelMatches(launched, usage.model) && !this.d.db.runEvents(runId).some((e) => e.type === "run.warn" && e.summary === `requested model ${launched}, transcript reports ${usage.model}`)) {
            this.event(started, "shogun", "run.warn", `requested model ${launched}, transcript reports ${usage.model}`);
          }
        } catch {
          /* the run's directory is gone */
        }
      }
      this.d.changed();
    }
    for (const signal of agent.signals(event, payload)) {
      const run = this.d.db.getRun(runId);
      if (!run || !LIVE.includes(run.status)) return;
      await this.onSignal(run, signal);
    }
  }

  /**
   * The signals the hook forwarder kept while the daemon was down, applied in the order they were
   * sent. The spool is moved aside before it is read, so what is appended meanwhile waits for the
   * next read, and removed before it is applied, so nothing in it is applied twice.
   */
  private async readSpool(runId: string): Promise<void> {
    if (this.spooling.has(runId)) return;
    const dir = join(this.d.dataDir, "runs", runId);
    const [spool, taken] = [join(dir, SPOOL_FILES[0]), join(dir, SPOOL_FILES[1])];
    if (!existsSync(spool) && !existsSync(taken)) return;
    this.spooling.add(runId);
    try {
      const lines: string[] = [];
      // A spool taken by a daemon that stopped before reading it is older than the current one.
      for (const _ of [taken, spool]) {
        try {
          if (!existsSync(taken)) renameSync(spool, taken);
          lines.push(...readFileSync(taken, "utf8").split("\n"));
          unlinkSync(taken);
        } catch {
          /* nothing (more) to read */
        }
      }
      const entries = lines.flatMap((line) => {
        try {
          const e = JSON.parse(line) as { id?: unknown; event?: unknown; payload?: unknown; account?: unknown };
          const account = typeof e.account === "string" ? e.account || null : e.account === null ? null : undefined;
          return typeof e.event === "string" ? [{ id: typeof e.id === "string" ? e.id : undefined, event: e.event, payload: (e.payload ?? {}) as Record<string, unknown>, account }] : [];
        } catch {
          return [];
        }
      });
      if (entries.length) this.d.db.addEvent(this.d.project, runId, "shogun", "spool.read", `${entries.length} signal${entries.length === 1 ? "" : "s"} sent while the daemon was away`);
      for (const e of entries) await this.onHook(runId, e.event, e.payload, e.id, true, e.account);
    } finally {
      this.spooling.delete(runId);
    }
  }

  /**
   * After a start of the daemon: a turn that ended while it was away, with an outcome the run has
   * not heard, is read from the agent's transcript and applied as that turn's end.
   */
  private async catchUp(run: Run): Promise<void> {
    if (!["starting", "working", "idle"].includes(run.status)) return;
    const agent = this.agentOf(run.agent);
    let path: string;
    try {
      path = readFileSync(join(this.d.dataDir, "runs", run.id, "transcript"), "utf8").trim();
    } catch {
      return;
    }
    const message = (path && agent.lastMessage?.(path)) || "";
    if (!message.trim() || this.clean(run, message.slice(-LAST_MESSAGE_MAX)) === run.last_message) return;
    const place = this.placeOfRun(run);
    const outcome = place === "after-build" ? classifyReview(message) : place === "plan" ? classifyPlan(message) : classifyMessage(message).kind === "none" ? null : classifyMessage(message);
    if (!outcome) return;
    this.event(run, "shogun", "turn.recovered", "the turn ended while the daemon was away: its outcome is read from the transcript");
    await this.onSignal(run, { kind: "turn-end", message });
  }

  /**
   * After a start of the daemon: an open plan card shows its plan read again from the planner's
   * transcript, so one written before plans were read whole shows whole.
   */
  private rereadPlans(): void {
    for (const card of this.d.db.openCards(undefined, this.d.project)) {
      if (card.kind !== "plan" || !card.run_id) continue;
      const run = this.d.db.getRun(card.run_id);
      if (!run) continue;
      let path: string;
      try {
        path = readFileSync(join(this.d.dataDir, "runs", run.id, "transcript"), "utf8").trim();
      } catch {
        continue;
      }
      const message = (path && this.agentOf(run.agent).lastMessage?.(path)) || "";
      const detail = `${run.url}\n\n${message}`.trim();
      if (classifyPlan(message)?.kind !== "ready" || detail.length <= (card.detail ?? "").length) continue;
      this.d.db.updateCardDetail(card.id, this.clean(run, detail));
      this.d.db.updateRun(run.id, { last_message: this.clean(run, message.slice(-LAST_MESSAGE_MAX)) });
      this.event(run, "shogun", "plan.reread", "the plan on its card is read again from the transcript, whole");
    }
  }

  async onSignal(run: Run, s: AgentSignal): Promise<void> {
    const { db } = this.d;
    db.updateRun(run.id, { last_event_at: Date.now() });
    // The session has its prompt (or is already past it): the owner's words held while it started go in now.
    if (s.kind !== "started") await this.typeHeldReplies(run.id);
    // A reviewer's verdict is its hand-over: a question or another turn after it is no card, and its session ends.
    if (this.verdictIn(run) && (s.kind === "ask" || s.kind === "permission" || s.kind === "turn-end")) return this.endReading(run);
    switch (s.kind) {
      case "started":
        db.updateRun(run.id, { session_id: s.sessionId });
        this.closeCards(run, ["screen"], "dismissed", "the session started");
        if (run.status === "starting") this.setStatus(run, "working");
        break;

      case "prompt":
        // Claude Code's own messages (a <task-notification> and kin) are not the owner's prompts.
        if (!s.text.trimStart().startsWith("<")) this.event(run, "agent", "prompt", firstLine(s.text));
        this.idleSince.delete(run.id);
        this.endBackground(run);
        // The agent resumes a session stopped on its usage limit by prompting it once the limit lifts.
        this.endLimit(run, "the session works again", Date.now());
        this.closeCards(run, ["idle", "screen"], "dismissed", "the session is working again");
        if (["idle", "waiting", "starting"].includes(run.status)) this.setStatus(run, "working");
        break;

      case "ask":
        await this.asked(run, s.questions);
        break;

      case "ask-answered":
        this.closeCards(run, ["ask", "permission"], "answered", "(answered in the terminal)");
        if (run.status === "waiting") this.setStatus(run, "working");
        break;

      case "tool":
        // A tool call means the agent is at work again, whatever still runs behind it.
        this.endBackground(run);
        // A permission card opens after its tool's own signal, so the next tool means it was answered.
        if (this.closeCards(run, ["permission"], "answered", "(answered in the terminal)") && run.status === "waiting") this.setStatus(run, "working");
        this.lastTool.set(run.id, s.summary);
        // Kept for Team's feed; the board is not told, so a busy session never reloads it on every call.
        this.event(run, "agent", "tool", s.summary);
        break;

      case "output":
        // Read the sandbox probe's result and any network host the command was refused.
        this.d.probeOutput?.(run.id, s.text, s.toolUseId);
        this.noteRefused(run, s);
        break;

      case "guard-commit":
        // The guard ran the session's git commit or push outside the sandbox: said with its exit status and git's first line.
        this.event(run, "guard", s.verb === "push" ? "guard.push" : "guard.commit", `git ${s.verb}${s.dir ? ` in ${s.dir}` : ""} outside the sandbox, exit ${s.exit}${s.line ? `: ${s.line}` : ""}`);
        break;

      case "permission": {
        // The question the agent asked, pending while triage reads it, is the dialog this permission signal is about.
        if (db.openCards(run.id, undefined, true).some((c) => c.kind === "ask" || c.kind === "permission")) break;
        const screen = await this.d.sessions.capture(run.session, 40);
        if (trustPrompt(screen)) return this.safetyStop(run, screen);
        this.setStatus(run, "waiting");
        await this.openCard(run, "permission", `allow: ${this.lastTool.get(run.id) ?? s.message}`, { detail: screenExcerpt(screen), choices: screenChoices(screen) });
        break;
      }

      case "progress":
        db.updateRun(run.id, { stage: this.clean(run, s.stage).slice(0, 200) });
        this.event(run, "agent", "note", s.stage);
        this.d.changed();
        break;

      case "pr":
        // An agent also looks at other pull requests: only the one on the run's own branch is its own.
        if (!run.pr && (await this.d.codeHost.prForBranch(run.branch).catch(() => null)) === s.number) {
          db.updateRun(run.id, { pr: s.number });
          this.event(run, "agent", "pr", `pull request #${s.number}`);
          this.d.changed();
        }
        break;

      case "turn-end":
        this.d.afterTurn?.(run);
        await this.onTurnEnd(run, s.message);
        break;

      case "usage":
        this.windowsReported(run, s.report, s.account, Date.now());
        break;

      case "ended":
        this.event(run, "agent", "session.end", s.reason);
        break;
    }
  }

  private noteRefused(run: Run, s: Extract<AgentSignal, { kind: "output" }>): void {
    const refused = refusedHosts(s.command ?? "", `${s.text}\n${s.errors ?? ""}`);
    if (!refused.length) return;
    const allowed = [...(this.agentOf(run.agent).allowedHosts ?? []), ...(this.d.settings().hosts ?? [])];
    const known = new Set<string>();
    for (const event of this.d.db.runEventsOf(run.id, ["net.refused", "answer"], 1000)) {
      if (event.type === "answer") break;
      const host = /^the sandbox refused ([^:]+):/.exec(event.summary)?.[1];
      if (host) known.add(host);
    }
    for (const host of refused) {
      if (allowedBy(host, allowed) || known.has(host)) continue;
      this.event(run, "sandbox", "net.refused", `the sandbox refused ${host}: not on the project's hosts`);
      known.add(host);
    }
  }

  refusedOn(run: Run): string[] {
    const found: string[] = [];
    const allowed = [...(this.agentOf(run.agent).allowedHosts ?? []), ...(this.d.settings().hosts ?? [])];
    for (const event of this.d.db.runEventsOf(run.id, ["net.refused", "answer"], 1000)) {
      if (event.type === "answer") break;
      const host = /^the sandbox refused ([^:]+):/.exec(event.summary)?.[1];
      if (host && !found.includes(host) && !allowedBy(host, allowed)) found.push(host);
      if (found.length === 2) break;
    }
    return found;
  }

  /** A refusal on this run, even when another card or Settings has since allowed the host. */
  wasRefused(run: Run, host: string): boolean {
    return this.d.db.runEventsOf(run.id, ["net.refused"], 1000).some((e) => e.summary.startsWith(`the sandbox refused ${host}:`));
  }

  async allowHost(cardId: number, host: string, by = "owner"): Promise<void> {
    const card = this.d.db.getCard(cardId);
    const run = card?.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!card || card.status !== "open" || !run || !this.wasRefused(run, host)) return;
    this.d.db.closeCard(card.id, "answered", allowLabel(host));
    this.event(run, by, "answer", `${card.kind}: ${allowLabel(host)}`.slice(0, 300));
    this.event(run, by, "host.allowed", `allowed ${host} for ${run.project}: sessions reach it from now on`);
    this.d.changed();
    if (LIVE.includes(run.status)) await this.resume(run, `the owner allowed ${host}`, { note: allowedNote(host), counts: false });
  }

  // ---- a secret only the owner has, granted to one blocked run ----

  /** The secrets a blocked message names (`NEEDS SECRET:`) that the card may offer: none that is never granted, none the owner skipped on this run. */
  private secretsWanted(run: Run, message: string): string[] {
    const grants = this.d.grants;
    if (!grants) return [];
    const skipped = new Set(this.namesIn(run, "secret.skipped", /^skipped ([A-Z_][A-Z0-9_]*) /));
    return secretsAsked(message).filter((name) => !skipped.has(name) && grants.refusal(name) === null);
  }

  /** The names in the run's events of a type, oldest first, each once; read back from their summaries. */
  private namesIn(run: Pick<Run, "id">, type: string, pattern: RegExp, since?: string): string[] {
    const found: string[] = [];
    for (const event of this.d.db.runEventsOf(run.id, since ? [type, since] : [type], 1000)) {
      if (event.type === since) break;
      const name = pattern.exec(event.summary)?.[1];
      if (name) found.push(name);
    }
    return [...new Set(found.reverse())];
  }

  /** The secrets this card asks for, kept with the card across other answers on the run. */
  askedOn(card: Pick<Card, "kind" | "choices">): string[] {
    return card.kind === "blocked" ? namesOnCard(card.choices) : [];
  }

  /** The secrets the owner granted to this run: its session starts with them (`launchScript`). */
  grantedTo(run: Pick<Run, "id">): string[] {
    return this.namesIn(run, "secret.granted", /^granted ([A-Z_][A-Z0-9_]*) to run /);
  }

  /** The secrets every run of the project starts with: the owner's standing grants, a setting on this machine (`<project>:grants`). */
  standing(): string[] {
    try {
      const names = JSON.parse(this.d.db.setting(`${this.d.project}:grants`) ?? "[]") as unknown;
      return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
    } catch {
      return [];
    }
  }

  private setStanding(names: string[]): void {
    this.d.db.setSetting(`${this.d.project}:grants`, JSON.stringify([...new Set(names)]));
  }

  /** What a session of the run starts with: the secrets granted to it and the standing ones. */
  grantedAll(run: Pick<Run, "id">): string[] {
    return [...new Set([...this.grantedTo(run), ...this.standing()])];
  }

  /** Keeps the values of the names in memory for the scrub while the run is live, besides those held before: a revoked secret stays scrubbed from a session that still has it. */
  private holdGranted(run: Pick<Run, "id" | "status">, names: string[]): void {
    if (!LIVE.includes(run.status) || !names.length) return;
    const values = [...(this.grantValues.get(run.id) ?? []), ...(this.d.grants?.values(names) ?? [])];
    this.grantValues.set(run.id, values.filter((v, i) => values.findIndex((w) => w.value === v.value) === i));
  }

  /** The project's kept names and standing grants, for Settings: names only. `kept`: a value is kept, in the store or the environment file. */
  grantList(keptNames: string[]): Array<{ name: string; always: boolean; kept: boolean }> {
    const always = this.standing();
    return [...new Set([...keptNames, ...always])].map((name) => ({ name, always: always.includes(name), kept: !!this.d.grants?.kept(name) }));
  }

  /** Takes a name off the standing grants: later sessions start without it, a live one keeps what it has. Whether it was standing. */
  revoke(name: string, by = "owner"): boolean {
    const standing = this.standing();
    if (!standing.includes(name)) return false;
    this.setStanding(standing.filter((x) => x !== name));
    this.d.db.addEvent(this.d.project, null, by, "secret.revoked", `revoked ${name} for ${this.d.project}: later sessions start without it`);
    this.d.changed();
    return true;
  }

  /** The value is gone: a name that was standing is not any more. */
  forget(name: string, by = "owner"): void {
    this.setStanding(this.standing().filter((x) => x !== name));
    this.d.db.addEvent(this.d.project, null, by, "secret", `${name} cleared for ${this.d.project} on the board`);
    this.d.changed();
  }

  /**
   * The secrets the run's card asks for that the owner must type first: those the project keeps no
   * value for, and those the run started with (granted to it, or standing) that the agent asks for
   * again (the value was wrong). `typed`: the ones the owner just typed, which are never missing.
   */
  missingSecrets(card: Card, typed: string[] = []): string[] {
    const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!run) return [];
    const granted = this.grantedAll(run);
    return this.askedOn(card).filter((name) => !typed.includes(name) && (!this.d.grants?.kept(name) || granted.includes(name)));
  }

  /**
   * The owner grants the secrets a blocked card asks for to its run, and to it alone: the card closes
   * (its answer in parentheses, so triage never learns from it), each name is a `secret.granted`
   * event, and the session starts again with them in its environment, a resume that does not count.
   * With `always` the names are standing too: every later run of the project starts with them, one
   * `secret.granted` event each. Throws while the card is closed, its run has ended, or a value is
   * not kept yet.
   */
  async grant(cardId: number, by = "owner", options: { always?: boolean } = {}): Promise<void> {
    const card = this.d.db.getCard(cardId);
    const run = card?.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!card || card.status !== "open" || !run) throw new Error("this card is no longer open");
    if (!LIVE.includes(run.status)) throw new Error(`the ${run.role}'s run has ended: there is no session to grant a secret to`);
    const names = this.askedOn(card);
    if (!names.length) throw new Error("this card asks for no secret");
    const missing = names.filter((name) => !this.d.grants?.kept(name));
    if (missing.length) throw new Error(missing.length === 1 ? `type ${missing[0]}'s value first` : `type the values of ${namesText(missing)} first`);
    const as = `(granted ${namesText(names)})`;
    this.d.db.closeCard(card.id, "answered", as);
    this.event(run, by, "answer", `${card.kind}: ${as}`);
    for (const name of names) this.event(run, by, "secret.granted", `granted ${name} to run ${run.id}`);
    if (options.always) {
      this.setStanding([...this.standing(), ...names]);
      for (const name of names) this.event(run, by, "secret.granted", `granted ${name} to every run of ${this.d.project}`);
    }
    // The values to scrub: those granted before stay, so an older one the agent still knows is kept out too.
    this.holdGranted(run, this.grantedAll(run));
    this.idleSince.delete(run.id);
    this.d.changed();
    await this.resume(run, `the owner granted ${namesText(names)}`, { note: grantedNote(names), counts: false });
  }

  /** The owner will not give the secrets the card asks for: the agent is told to go on without them, and they are not offered again on this run. */
  async skipSecret(cardId: number, by = "owner"): Promise<void> {
    const card = this.d.db.getCard(cardId);
    const run = card?.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!card || card.status !== "open" || !run) return;
    const names = this.askedOn(card);
    if (!names.length) {
      this.d.db.closeCard(card.id, "dismissed", "the secret request is no longer available");
      this.d.changed();
      return;
    }
    const as = `(skipped ${namesText(names)})`;
    this.d.db.closeCard(card.id, "answered", as);
    this.event(run, by, "answer", `${card.kind}: ${as}`);
    for (const name of names) this.event(run, by, "secret.skipped", `skipped ${name} on run ${run.id}: the ${run.role} goes on without it`);
    this.d.changed();
    if (!LIVE.includes(run.status)) return;
    await this.d.sessions.sendText(run.session, skipText(names), this.agentOf(run.agent).typing);
    this.idleSince.delete(run.id);
    this.setStatus(run, "working");
  }

  /**
   * "I'll do it": the owner does the step by hand, in a Claude Code session of their own in the run's
   * worktree (`ownerSession`: their login and user settings, prompts on, outside the run's sandbox),
   * started with the card's context, `owner-<run id>` in tmux, once: a session already running is kept.
   * The card stays open with "done, go on" first. Returns the command that attaches to the session.
   * Throws while the card is closed, its run has ended, or Claude Code is not installed.
   */
  async byHand(cardId: number, by = "owner"): Promise<string> {
    const card = this.d.db.getCard(cardId);
    const run = card?.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!card || card.status !== "open" || !run) throw new Error("this card is no longer open");
    const names = this.askedOn(card);
    if (!names.length) throw new Error("this card asks for no secret");
    if (!LIVE.includes(run.status)) throw new Error(`the ${run.role}'s run has ended: there is no worktree to do the step in`);
    const owner = this.d.ownerSession;
    if (!owner?.installed()) throw new Error("Claude Code is not installed: your session runs it");
    const name = ownerSessionName(run.id);
    const pane = (await this.d.sessions.list()).get(name);
    if (!pane || pane.dead) {
      // One the owner left (its pane stays after exit) is started again.
      if (pane) await this.d.sessions.kill(name);
      const runDir = join(this.d.dataDir, "runs", run.id);
      makeRunDir(runDir);
      const promptFile = join(runDir, "owner-prompt.txt");
      const agentSaid = card.before ?? card;
      writePrivate(promptFile, `${byHandPrompt({ issue: { ref: issueRef(run.issue), title: run.title, url: run.url }, run, reason: agentSaid.question, names, tail: agentSaid.detail ?? "" })}\n`);
      const script = join(runDir, "owner.sh");
      writePrivate(script, owner.script({ runId: run.id, workdir: run.workdir, promptFile }));
      await this.d.sessions.start(name, run.workdir, script);
      this.event(run, by, "owner.session", `started a session for the owner in ${basename(run.workdir)}`);
    }
    const attach = this.d.sessions.attachCommand(name);
    this.d.db.setCardChoices(card.id, byHandChoices(names, attach));
    this.d.changed();
    return attach;
  }

  /** "Done, go on": the owner did the step by hand, and the agent tries again from where it stopped. The owner's session stays until they leave it. */
  async doneByHand(cardId: number, by = "owner"): Promise<void> {
    const card = this.d.db.getCard(cardId);
    const run = card?.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!card || card.status !== "open" || !run) return;
    const as = "(done by hand)";
    this.d.db.closeCard(card.id, "answered", as);
    this.event(run, by, "answer", `${card.kind}: ${as}`);
    this.d.changed();
    if (!LIVE.includes(run.status)) return;
    await this.d.sessions.sendText(run.session, doneText(this.askedOn(card)), this.agentOf(run.agent).typing);
    this.idleSince.delete(run.id);
    this.setStatus(run, "working");
  }

  /** The run's end ends the owner's session in its worktree too, before the worktree goes. */
  private async endOwnerSession(run: Run): Promise<void> {
    if (!this.d.db.latestEvent(run.id, ["owner.session"])) return;
    const name = ownerSessionName(run.id);
    const listed = await this.d.sessions.list().catch(() => null);
    if (listed && !listed.has(name)) return;
    await this.d.sessions.kill(name);
    this.event(run, "shogun", "owner.session.end", `ended the owner's session in ${basename(run.workdir)}: the run is over`);
  }

  /**
   * The run's own words without a value granted to it (`scrub`), before they are kept: an event's
   * summary, a card, its last message. The values are read once and kept in memory while it is live.
   */
  private clean(run: Pick<Run, "id" | "status">, text: string): string {
    const grants = this.d.grants;
    if (!grants || !text) return text;
    let values = this.grantValues.get(run.id);
    if (!values) {
      const names = this.grantedAll(run);
      values = names.length ? grants.values(names) : [];
      if (LIVE.includes(run.status)) this.grantValues.set(run.id, values);
    }
    return values.length ? scrub(text, values) : text;
  }

  /** The agent asks the owner: an ask card, its choices when it is one question that takes one answer. */
  private async asked(run: Run, questions: AskQuestion[]): Promise<void> {
    const q = questions.length === 1 && !questions[0]!.multiSelect ? questions[0]! : null;
    const question = questions.map((x) => x.question).join(" / ") || "the agent asks a question";
    const recommended = q ? q.options.findIndex((o) => /\(recommended\)/i.test(o.label)) : -1;
    this.setStatus(run, "waiting");
    await this.openCard(run, "ask", question, {
      detail: q ? null : questions.map((x) => `${x.question}\n${x.options.map((o) => `  - ${o.label}`).join("\n")}`).join("\n\n"),
      choices: [...(q?.options ?? []), ...this.refusedOn(run).map((host) => ({ label: allowLabel(host) }))],
      recommended: recommended >= 0 ? recommended : null,
    });
  }

  private async onTurnEnd(run: Run, message: string): Promise<void> {
    // Each turn's end decides afresh whether the run waits on work landing: a watch describes only the last BLOCKED.
    this.d.db.deleteSetting(`${this.d.project}:${WATCH}${run.id}`);
    // What the agent wrote is kept without a value granted to it, whatever it echoed.
    message = this.clean(run, message);
    this.d.db.updateRun(run.id, { last_message: message.slice(-LAST_MESSAGE_MAX) });
    run.last_message = message.slice(-LAST_MESSAGE_MAX);
    const place = this.placeOfRun(run);
    let outcome = classifyMessage(message);
    const missing = this.d.db.latestEvent(run.id, ["nudge"]);
    if (outcome.kind === "none" && missing?.summary === `pull request #${run.pr} was not found` && run.pr != null && new RegExp(`(?:^|\\D)#?${run.pr}(?!\\d)`).test(message)) outcome = { kind: "ready", pr: run.pr };
    const review = place === "after-build" ? classifyReview(message) : null;
    const plan = place === "plan" ? classifyPlan(message) : null;
    const limit = !review && !plan && outcome.kind === "none" ? this.limitFor(run, message, Date.now()) : null;
    const apiError = !review && !plan && !limit && outcome.kind === "none" ? this.agentOf(run.agent).apiError(message) : null;
    if (!apiError) this.apiErrors.delete(run.id);
    // An agent without a question tool asks by ending its turn on the question and lettered options.
    const asks = !review && !plan && !limit && !apiError && outcome.kind === "none" && this.agentOf(run.agent).asksInText ? textQuestion(message) : null;
    this.event(run, "agent", "turn.end", review ? (review.kind === "ok" ? "REVIEW OK" : `REVIEW CHANGES: ${review.reason}`) : plan ? (plan.kind === "ready" ? "PLAN READY" : `PLAN BLOCKED: ${plan.reason}`) : outcome.kind === "none" ? firstLine(message) : outcome.kind === "ready" ? `READY PR ${outcome.pr}` : outcome.kind === "done" ? `DONE: ${outcome.note}` : `BLOCKED: ${outcome.reason}`);
    // A role that writes is done on a pull request; the planner on a plan; any other role's last message is its report.
    const reports = place !== "plan" && !(place && ["build", "red"].includes(place));
    const secrets = !review && !plan && outcome.kind === "blocked" ? this.secretsWanted(run, message) : [];
    if (review) {
      await this.reviewed(run, review);
    } else if (plan) {
      await this.planned(run, plan, message);
    } else if (outcome.kind === "ready" && !this.readOnly(run.role)) {
      if (place === "build") for (const f of followUps(message)) this.event(run, "agent", "run.followup", `follow-up for the owner: ${f}`);
      await this.verify(run, outcome.pr);
    } else if (outcome.kind === "blocked" && secrets.length) {
      // Blocked on a secret only the owner has: the card asks for it, whether its pull request is open or not, in place of the refused hosts' choices.
      this.setStatus(run, "idle");
      for (const name of secrets) this.event(run, "agent", "secret.asked", `the ${run.role} asked for ${name}`);
      await this.openCard(run, "blocked", outcome.reason, { detail: messageTail(message), choices: grantChoices(secrets) });
    } else if (outcome.kind === "blocked" && place === "red" && !this.onProject(run) && (await this.saidBase(run, message))) {
      // A ci-fixer that found the red to be the base's own: the pull request waits for the base, and the project gets one card, not one per pull request.
    } else if (outcome.kind === "blocked" && place === "build" && !this.onProject(run) && (await this.parkOnWait(run, outcome.reason))) {
      // A builder blocked only until another issue or pull request of the project lands: parked on it, no card. Before its own
      // pull request is read, since that one must not be handed over for a merge while it waits.
    } else if (outcome.kind === "blocked" && place === "build" && !this.onProject(run) && (await this.waitIsOver(run, outcome.reason))) {
      // A builder blocked on work the tracker says is done (or on its own issue's parent): nothing to wait for, so it is told to build, no card.
    } else if (outcome.kind === "blocked" && this.placeOfRun(run) === "build" && (await this.ownPr(run)) !== null) {
      // A builder "blocked" with its pull request open and mergeable: what blocks it is the checks, which shogun-flow reads itself (a red base gets its own fixer, a red branch a ci-fixer). A ci-fixer's blocked is a dead end the owner reads.
      const pr = (await this.ownPr(run))!;
      this.event(run, "shogun", "blocked.pr", `the ${run.role} said blocked (${outcome.reason}), but pull request #${pr} is open: shogun-flow reads it itself`.slice(0, 300));
      await this.verify(run, pr);
    } else if (outcome.kind === "blocked") {
      this.setStatus(run, "idle");
      const refused = this.refusedOn(run);
      // A line that opens with a wait on the project's work but did not park: the card stays, and the session is told to carry on once it lands.
      // Before the card, so a triage verdict that parks the run leaves only a watch on a run no longer live.
      if (place === "build" && !this.onProject(run)) await this.watchWait(run, outcome.reason);
      await this.openCard(run, "blocked", outcome.reason, { detail: messageTail(message), ...(refused.length ? { choices: [...refused.map((host) => ({ label: allowLabel(host) })), { label: ANOTHER_SOURCE }, { label: "stop the run" }] } : {}) });
    } else if (outcome.kind === "done" && place === "build" && !this.onProject(run)) {
      const pr = run.pr ?? (await this.ownPr(run));
      if (pr === null) await this.finishNoPr(run, outcome.note, message);
      else await this.verify(run, pr);
    } else if (limit) {
      await this.stoppedOnLimit(run, limit, Date.now());
    } else if (apiError) {
      await this.stoppedOnApiError(run, apiError, messageTail(message));
    } else if (asks) {
      await this.asked(run, [asks]);
    } else if (reports && place === "after-build") {
      await this.noVerdict(run);
    } else if (reports) {
      await this.reported(run, place);
    } else {
      // A turn can end while the agent's own background work goes on: it waits on it, not on the owner.
      const what = this.agentOf(run.agent).background?.(await this.d.sessions.capture(run.session, 40));
      if (what) return this.waitOnBackground(run, what);
      this.setStatus(run, "idle");
      this.idleSince.set(run.id, Date.now());
    }
  }

  /** The turn ended while the agent's own work runs on: no card, a line saying so, and the quiet clocks held. */
  private waitOnBackground(run: Run, what: string): void {
    what = this.clean(run, what);
    const seen = this.background.get(run.id);
    if (!seen) this.event(run, "agent", "background", `${ON_BACKGROUND}: ${what}`);
    this.background.set(run.id, { what, since: seen?.since ?? Date.now(), stage: seen ? seen.stage : run.stage });
    this.idleSince.delete(run.id);
    const stage = `${ON_BACKGROUND} · ${what}`;
    // Told to the board only when the line changes, not on every monitor pass.
    const current = this.d.db.getRun(run.id);
    if (current?.status === "working" && current.stage === stage) return;
    this.setStatus(run, "working", { stage });
  }

  /** The background wait is over: the line it replaced comes back. */
  private endBackground(run: Run): boolean {
    const seen = this.background.get(run.id);
    if (!seen) return false;
    this.background.delete(run.id);
    if (this.d.db.getRun(run.id)?.stage?.startsWith(ON_BACKGROUND)) {
      this.d.db.updateRun(run.id, { stage: seen.stage });
      run.stage = seen.stage;
      this.d.changed();
    }
    return true;
  }

  /**
   * A run waiting on its background work, looked at again: still running (until the ceiling, then a card
   * saying what it waits on), the agent at work again, or the work over and the turn left idle as any other.
   */
  private async checkBackground(run: Run, now: number): Promise<void> {
    const seen = this.background.get(run.id)!;
    const screen = await this.d.sessions.capture(run.session, 40);
    const agent = this.agentOf(run.agent);
    const what = agent.background?.(screen) ?? null;
    if (agent.busy(screen)) {
      // At work again (a turn the finished work started, with no prompt heard): its own clocks apply.
      this.endBackground(run);
      this.d.db.updateRun(run.id, { last_event_at: now });
    } else if (what && now - seen.since >= BACKGROUND_CEILING_MS) {
      this.endBackground(run);
      this.setStatus(run, "idle");
      await this.openCard(run, "idle", `${ON_BACKGROUND} for ${span(now - seen.since)}: ${what}`, { detail: screenExcerpt(screen) });
    } else if (what) {
      this.waitOnBackground(run, what);
    } else {
      this.endBackground(run);
      this.d.db.updateRun(run.id, { last_event_at: now });
      if (!agent.busy(screen)) {
        this.setStatus(run, "idle");
        this.idleSince.set(run.id, now);
      }
    }
  }

  /** The builder says its pull request is ready: the code host's view of the checks decides. */
  /**
   * The open pull request on the run's own branch: the one the run knows, or the one the code host finds on its branch; null without one,
   * and null while the run's checkout holds a commit the pull request does not (one it could not push): what is open is not its work.
   */
  private async ownPr(run: Run): Promise<number | null> {
    const known = run.pr ?? (await this.d.codeHost.prForBranch(run.branch).catch(() => null));
    if (known == null) return null;
    const pr = await this.d.codeHost.pr(known).catch(() => null);
    if (!(pr && pr.state === "open" && pr.branch === run.branch && pr.mergeable !== false)) return null;
    const local = await this.d.workspace.head(run.workdir).catch(() => null);
    if (local && pr.head && local !== pr.head) {
      this.event(run, "shogun", "blocked.unpushed", `pull request #${pr.number} is at ${pr.head.slice(0, 9)} but the run's checkout is at ${local.slice(0, 9)}: what it did is not pushed, so the pull request is not read as its push`);
      return null;
    }
    return pr.number;
  }

  /**
   * On the first pass after a start, the open cards are read again under the rules of this build:
   * a blocked or idle card on a run whose pull request is open is closed, and the pull request read
   * (`verify`), as the run's end would be today; and a card the role on cards never read (opened
   * before there was one, or while it was off) is read now. So a restart never leaves the owner
   * with a question an older build asked and this one would have answered.
   */
  private async reconcileCards(): Promise<void> {
    const role = roleOnCards(this.d.roles(), this.d.settings().off);
    const triage = role && this.agentOf(role.agent ?? null).oneShotLaunch ? role : null;
    // A card a restart left pending, with nobody reading it: triage reads one it never read, the CTO one it may decide, and any other opens.
    for (const card of this.d.db.pendingCards(this.d.project)) {
      // One the verifier holds is its line's (`Verifier.pass`), which hands it on here when it is done with it.
      if (this.reading.has(card.id) || this.verifier.holds(card)) continue;
      this.readPending(card, triage);
    }
    for (const card of this.d.db.openCards(undefined, this.d.project)) {
      if (!card.run_id) continue;
      const run = this.d.db.getRun(card.run_id);
      if (!run) continue;
      // A report is read once more, its run over or not, when triage failed on it, or read it under older summary rules: its summary is what the owner reads first.
      const again = this.d.db.runEvents(run.id).filter((e) => e.type === "triage.again" && e.summary.includes(`card ${card.id} `));
      const why = card.kind !== "report" ? null : card.ts < REPORT_RULES.since && !again.some((e) => e.summary.includes(REPORT_RULES.tag)) ? `under the ${REPORT_RULES.tag}` : card.triage === "failed" && !again.length ? "triage failed on it before" : null;
      if (triage && why && this.d.db.pendCard(card.id, true)) {
        this.event(run, "triage", "triage.again", `${card.kind}: card ${card.id} read once more, ${why}`);
        this.d.changed();
        void this.triage(this.d.db.getCard(card.id)!, run, triage).catch((e) => this.event(run, "triage", "triage.failed", `${card.kind}: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
        continue;
      }
      if (!LIVE.includes(run.status)) continue;
      // A card asking for a secret stays, its pull request open or not: what blocks the run is the owner's to give.
      if ((card.kind === "blocked" || card.kind === "idle") && this.placeOfRun(run) === "build" && !card.choices.some((c) => c.label === GRANT)) {
        const pr = await this.ownPr(run);
        if (pr !== null) {
          this.d.db.closeCard(card.id, "dismissed", `pull request #${pr} is open: shogun-flow reads it itself`);
          this.event(run, "shogun", "blocked.pr", `${card.kind} card closed: pull request #${pr} is open, shogun-flow reads it itself`);
          this.d.changed();
          await this.verify(run, pr);
          continue;
        }
      }
      if (triage && card.triage === null && TRIAGED.includes(card.kind) && this.d.db.pendCard(card.id)) {
        this.event(run, "triage", "triage.again", `${card.kind}: read now, it was opened before triage could`);
        this.d.changed();
        void this.triage(this.d.db.getCard(card.id)!, run, triage).catch((e) => this.event(run, "triage", "triage.failed", `${card.kind}: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
      }
    }
  }

  /** A pending card nobody reads: triage reads one it never read, the CTO one it may decide, and any other opens for the owner. */
  private readPending(card: Card, triage: Role | null): void {
    const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
    if (run && triage && card.triage === null && TRIAGED.includes(card.kind)) {
      void this.triage(card, run, triage).catch((e) => this.event(run, "triage", "triage.failed", `${card.kind}: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
      return;
    }
    const stuck = card.kind !== "stuck" || card.run_id ? null : this.blockersAsked(card) ? "blockers" : this.baseCardTold()?.card === card.id ? "base" : null;
    const cto = card.run_id && !run ? null : this.ctoTakes(card, run, stuck);
    if (cto) void this.cto(card, run, cto, stuck);
    else {
      const opened = this.d.db.openPending(card.id);
      if (opened && (!card.run_id || run)) this.ctoSkipped(opened, run, stuck);
      this.d.changed();
      if (opened && run) this.notify(opened, run);
      else if (opened) this.notifyStuck(opened);
    }
  }

  private async verify(run: Run, prNumber: number): Promise<void> {
    let pr: PrState | null;
    try {
      pr = await this.d.codeHost.pr(prNumber);
    } catch {
      this.d.db.updateRun(run.id, { pr: prNumber });
      run.pr = prNumber;
      if (run.status !== "checking" || !this.unanswered(run)) this.event(run, "shogun", CHECKS_WAIT, noAnswer(prNumber));
      this.setStatus(run, "checking");
      return;
    }
    if (!pr) {
      this.d.db.updateRun(run.id, { pr: prNumber });
      run.pr = prNumber;
      return this.nudge(run, `Pull request #${prNumber} was not found. Open the pull request, then end with READY PR <number>.`, `pull request #${prNumber} was not found`);
    }
    // Only the pull request on the run's own branch is its own: another branch's is never handed over.
    if (pr.branch !== run.branch) {
      const own = await this.d.codeHost.prForBranch(run.branch).catch(() => null);
      return own != null
        ? this.nudge(run, `Pull request #${prNumber} is not on your branch ${run.branch}; your pull request is #${own}. End with READY PR ${own}.`, `pull request #${prNumber} is not on the run's branch (its own is #${own})`)
        : this.nudge(run, `Pull request #${prNumber} is not on your branch ${run.branch}. Push the branch and open its own pull request against ${this.d.baseBranch}, then end with READY PR <number>.`, `pull request #${prNumber} is not on the run's branch`);
    }
    this.d.db.updateRun(run.id, { pr: pr.number });
    run.pr = pr.number;
    if (pr.state === "merged") return this.finishMergedOutside(run, pr);
    if (pr.state !== "open") return this.finishReady(run, pr.number, pr.url, `it is ${pr.state}`);
    // With the merge train on, the slow checks are the train's: the pull request is read on its fast ones.
    pr = this.fast(pr);
    const fixer = this.placeOfRun(run) === "red";
    if (fixer && pr.mergeable === false) {
      return this.nudge(run, `Pull request #${pr.number} still does not merge cleanly with ${this.d.baseBranch}. Merge origin/${this.d.baseBranch} into the branch, resolve the conflicts, push, wait for green, then end with READY PR ${pr.number}.`, `pull request #${pr.number} still conflicts with ${this.d.baseBranch}`);
    }
    // The agent ends at its push: checks not started yet are waited for, where pull requests get them.
    const late = pr.checks === "none" && this.waitedForFresh(run) < NO_CHECKS_MS && (await this.checksExpected());
    if (pr.checks === "pending" || late) return this.waitForChecks(run, pr);
    if (pr.checks === "green" || pr.checks === "none") {
      const why = pr.checks === "none" ? (this.d.db.latestEvent(run.id, [CHECKS_WAIT]) && !this.unanswered(run) ? NO_CHECKS_LATE : "it has no checks") : "its checks are green";
      // What a ci-fixer brought back was reviewed before it was first handed over, but for a conflict it resolved before an auto-merge, or a pull request red on its builder's push.
      // With auto-merge on, a push over a passed review is read too: the merge is the daemon's, and it takes only what a reviewer passed on the current head.
      const reread = !fixer || this.d.db.latestEvent(run.id, [FIX_CONFLICT, FIX_UPDATE, FIX_FRESH]) != null || (this.d.settings().merge.auto && !this.onProject(run) && this.passedBefore(run));
      return reread && rolesAt(this.d.roles(), "after-build", this.d.settings().off).length ? this.review(run, pr, why) : this.finishReady(run, pr.number, pr.url, why);
    }
    if (!fixer) return this.fixFresh(run, pr);
    // What still fails is the base's: the ci-fixer is not sent back for it, and no attempt is counted.
    if (!this.onProject(run) && (await this.heldByBase(run, pr, false))) return this.waitForChecks(run, pr);
    return this.nudge(run, `Checks are failing on pull request #${pr.number}. Read the failures (gh pr checks ${pr.number}), fix them, push, then end with READY PR ${pr.number}.`, `checks are red on pull request #${pr.number}`);
  }

  /**
   * Whether the after-build roles passed this run's pull request just before it started: the readers
   * directly before it, one saying REVIEW OK and none asking for changes. A pull request handed over with
   * changes still asked, or never reviewed, has no passed review for a ci-fixer's push to be read against.
   */
  private passedBefore(run: Run): boolean {
    const earlier = this.d.db.prRuns(this.d.project, run.pr!).filter((r) => r.started_at < run.started_at && r.id !== run.id);
    const said: Array<ReturnType<typeof classifyReview>> = [];
    for (let i = earlier.length - 1; i >= 0 && this.placeOfRun(earlier[i]!) === "after-build"; i--) said.push(classifyReview(earlier[i]!.last_message ?? ""));
    return said.some((v) => v?.kind === "ok") && !said.some((v) => v?.kind === "changes");
  }

  /** The run waits for its pull request's checks, live in `checking`; the wait for late ones is counted from the first time, or from the code host's first answer after it did not. */
  private waitForChecks(run: Run, pr: PrState): void {
    if (run.status !== "checking" || !this.d.db.latestEvent(run.id, [CHECKS_WAIT]) || this.unanswered(run)) this.event(run, "shogun", CHECKS_WAIT, `pull request #${pr.number}: waiting for its checks${pr.checks === "none" ? " to start" : ""}`);
    this.setStatus(run, "checking");
  }

  /** How long a run in `checking` has waited for its pull request's checks, from when it was last told to wait; none while the code host was not answering. */
  private waitedForFresh(run: Run): number {
    const since = this.d.db.latestEvent(run.id, [CHECKS_WAIT]);
    return since && run.status === "checking" && !this.unanswered(run) ? Date.now() - since.ts : 0;
  }

  /** Whether the run's last wait is the code host not answering about its pull request. */
  private unanswered(run: Run): boolean {
    return this.d.db.latestEvent(run.id, [CHECKS_WAIT])?.summary === noAnswer(run.pr);
  }

  /**
   * The builder's pull request is red on its push: the builder is done, and a ci-fixer takes the
   * pull request at once, in the place its issue holds, with a reviewer after it. Unless the failing
   * checks fail on the base branch too: then it waits for the base, which gets a fixer of its own.
   * Without a ci-fixer, or when none starts, the builder itself is sent back.
   */
  private async fixFresh(run: Run, pr: PrState): Promise<void> {
    if (await this.heldByBase(run, pr, false)) return this.waitForChecks(run, pr);
    const fixerRole = this.roleAt("red");
    const back = () => this.nudge(run, `Checks are failing on pull request #${pr.number}. Read the failures (gh pr checks ${pr.number}), fix them, push, then end with READY PR ${pr.number}.`, `checks are red on pull request #${pr.number}`);
    if (!fixerRole) return back();
    if (this.fixing.has(pr.number)) return;
    this.fixing.add(pr.number);
    try {
      const note = `Pull request #${pr.number} was just opened by a builder and its checks fail. Read the failures (gh pr checks ${pr.number}), fix them, push, then end with READY PR ${pr.number}. A reviewer reads it after you.`;
      const fixer = await this.launch(await this.issueOf(run), fixerRole.name, "shogun", { branch: run.branch, pr: pr.number, note });
      this.event(fixer, "shogun", FIX_FRESH, `pull request #${pr.number} is red on its builder's push: fix it, then a reviewer reads it`);
      this.event(run, "shogun", "fix.start", `pull request #${pr.number} has failing checks · run ${fixer.id}`);
    } catch (e) {
      this.event(run, "shogun", "fix.skipped", `pull request #${pr.number} has failing checks, and no ${fixerRole.name} started: ${(e as Error).message}`);
      return back();
    } finally {
      this.fixing.delete(pr.number);
    }
    this.setStatus(run, "done", { outcome: "fix", pr: pr.number });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.cleanup(run);
  }

  /**
   * Whether a red pull request waits for the base branch: its failing checks fail on the base at
   * its head too, so the pull request is not the problem. The hold is written once (`base.red`),
   * no card is opened, and the base gets its fixer. Once the base no longer explains the red, the
   * hold ends (`base.green`) and the pull request's checks are run again, on an update with the
   * base when there is one: `handed` says whether it waits for the owner, and is updated as one
   * kept up to date is. True while the base is to blame, and on the pass that ends the hold.
   */
  private async heldByBase(run: Run, pr: PrState, handed: boolean): Promise<boolean> {
    const base = await this.baseState();
    const name = this.d.baseBranch;
    const held = this.d.db.latestEvent(run.id, ["base.red", "base.green"])?.type === "base.red";
    if (base && failsOnBase(pr.failed, this.baseFailing())) {
      // Failing at the base's head, or on its last finished run while the checks of a head that just moved still run.
      const atHead = failsOnBase(pr.failed, base.failed);
      if (!held) {
        const names = pr.failed!.join(", ");
        this.event(run, "code-host", "base.red", `pull request #${pr.number} waits for ${name}'s checks: ${atHead ? `${names} fail on ${name} at ${short(base.head)} too` : `${names} failed on ${name}'s last finished run, and have not finished at ${short(base.head)} yet`}`);
      }
      if (atHead) await this.fixBase(base);
      if (!held) await this.baseCard();
      return true;
    }
    if (!held) return false;
    // A base that could not be read ends no hold: the pull requests are not updated on a guess.
    if (!base && this.d.codeHost.baseChecks) return true;
    const said = this.saidOf(pr.number);
    if (said && !saidClears(said, pr.head, base)) return true;
    const why = said && said.head !== pr.head ? "its branch moved" : base?.checks === "red" ? "its failing checks are its own now" : `${name} is green again${base ? ` at ${short(base.head)}` : ""}`;
    await this.unhold(run, pr, handed, why);
    return true;
  }

  /** The hold on the base ends: said once, and the pull request's checks run again. */
  private async unhold(run: Run, pr: PrState, handed: boolean, why: string): Promise<void> {
    this.d.db.deleteSetting(`${this.d.project}:${BASE_SAID}${pr.number}`);
    this.event(run, "code-host", "base.green", `pull request #${pr.number} no longer waits for ${this.d.baseBranch}: ${why}; its checks run again`);
    await this.checksAgain(run, pr, handed);
  }

  /** What a ci-fixer said of a pull request's red being the base's, while the hold on its word stands. */
  private saidOf(pr: number): SaidHold | null {
    try {
      return JSON.parse(this.d.db.setting(`${this.d.project}:${BASE_SAID}${pr}`) ?? "null") as SaidHold | null;
    } catch {
      return null;
    }
  }

  /**
   * A ci-fixer ended `BLOCKED` naming the base's own red (`BASE RED: <checks>`, `baseVerdict`): no
   * card of its own. The pull request waits for the base (`base.red`, the hold kept as `BASE_SAID`
   * until the base moved and is green, `saidClears`), and the project's one card names it. A fixer
   * that pushed nothing on a pull request handed over ends, giving its place back, and is no
   * attempt of the pull request's; any other stays live on the pull request's checks, so what it
   * pushed is read as usual once they pass. False when it said no such thing, the pull request is
   * not open and red, or the base cannot be read: the card opens as written.
   */
  private async saidBase(run: Run, message: string): Promise<boolean> {
    const checks = baseVerdict(message);
    if (!checks || run.pr == null || !this.d.codeHost.baseChecks) return false;
    const pr = await this.d.codeHost.pr(run.pr).catch(() => null);
    if (!pr || pr.state !== "open" || pr.checks !== "red" || pr.mergeable === false) return false;
    const base = await this.baseState();
    if (!base) return false;
    const name = this.d.baseBranch;
    const said: SaidHold = { head: pr.head, base: base.head, checks };
    this.d.db.setSetting(`${this.d.project}:${BASE_SAID}${pr.number}`, JSON.stringify(said));
    const handed = this.d.db.followedRuns(this.d.project).filter((r) => r.pr === pr.number).at(-1);
    const speaks = handed != null && pr.headAt != null && pr.headAt < run.started_at ? handed : run;
    if (this.d.db.latestEvent(speaks.id, ["base.red", "base.green"])?.type !== "base.red") {
      this.event(speaks, "code-host", "base.red", `pull request #${pr.number} waits for ${name}'s checks: the ${run.role} found ${checks.join(", ")} failing on ${name} too`);
    }
    if (speaks !== run) {
      this.setStatus(run, "done", { outcome: ON_BASE, pr: pr.number });
      this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
      this.cleanup(run);
    } else {
      this.waitForChecks(run, pr);
    }
    await this.baseCard();
    return true;
  }

  /** The pull requests waiting for the base branch, each with the run that speaks for it: a live run held in `checking`, or the last run that handed it over. */
  private heldOnBase(): Array<{ run: Run; pr: number }> {
    const speaking = [...this.d.db.liveRuns(this.d.project).filter((r) => r.pr != null), ...[...this.handedOver().values()].map((group) => group.at(-1)!)];
    const out = new Map<number, Run>();
    for (const run of speaking) {
      if (run.issue.startsWith(BASE_FIX) || out.has(run.pr!)) continue;
      if (this.d.db.latestEvent(run.id, ["base.red", "base.green"])?.type === "base.red") out.set(run.pr!, run);
    }
    return [...out].map(([pr, run]) => ({ run, pr }));
  }

  /** The base's card as the setting keeps it: the card and the pull requests it named. */
  private baseCardTold(): { card: number; prs: number[] } | null {
    try {
      return JSON.parse(this.d.db.setting(`${this.d.project}:${BASE_CARD}`) ?? "null") as { card: number; prs: number[] } | null;
    } catch {
      return null;
    }
  }

  /**
   * The one card for a red base nobody is fixing, on no run: the checks and every pull request
   * waiting for them (`baseCardText`), written again as pull requests join or leave, closed once
   * none waits or a ci-fixer has the base (a run on it live or handed over, or a card of its own:
   * that card is the one). One the owner closed is not opened again for the pull requests it named.
   * Its one choice asks for their checks again now (`answerBase`).
   */
  private async baseCard(): Promise<void> {
    const { db, project } = this.d;
    const key = `${project}:${BASE_CARD}`;
    const told = this.baseCardTold();
    const card = told ? db.getCard(told.card) : null;
    // One the CTO still reads counts as the card: closed with it, never opened twice, not written again meanwhile.
    const open = card?.status === "open" || card?.status === "pending" ? card : null;
    const held = this.heldOnBase();
    const onBase = (r: Run | null | undefined) => r?.issue.startsWith(BASE_FIX) ?? false;
    const taken = db.liveRuns(project).some(onBase) || db.followedRuns(project).some(onBase) || db.openCards(undefined, project, true).some((c) => c.run_id != null && onBase(db.getRun(c.run_id)));
    const name = this.d.baseBranch;
    if (!held.length || taken) {
      if (open) {
        const why = held.length ? `a ci-fixer has ${name}` : `no pull request waits for ${name} any more`;
        db.closeCard(open.id, "dismissed", why);
        db.addEvent(project, null, "shogun", "card.closed", `stuck: ${why}`);
        this.d.changed();
      }
      if (told && (open || !held.length)) db.deleteSetting(key);
      return;
    }
    const prs = held.map((h) => h.pr).sort((a, b) => a - b);
    if (told && !open && prs.every((pr) => told.prs.includes(pr))) return;
    const base = await this.baseState();
    const checks = [...new Set([...(base ? this.baseFailing() : []), ...prs.flatMap((pr) => this.saidOf(pr)?.checks ?? [])])];
    const text = baseCardText(name, checks, held.map((h) => ({ pr: h.pr, title: h.run.title })), base?.url ?? null);
    if (open) {
      if (open.status === "open" && (open.question !== text.question || open.detail !== text.detail)) {
        db.setCardText(open.id, text.question, text.detail);
        db.setSetting(key, JSON.stringify({ card: open.id, prs }));
        this.d.changed();
      }
      return;
    }
    const choices = [{ label: RERUN_HELD, description: `each one is updated with ${name}, or its failing checks are run again where it is` }];
    const cto = this.ctoTakes({ kind: "stuck", question: text.question, choices, run_id: null }, null, "base");
    const made = db.openCard({ project, run_id: null, kind: "stuck", question: text.question, detail: text.detail, choices, status: cto ? "pending" : "open" });
    db.setSetting(key, JSON.stringify({ card: made.id, prs }));
    db.addEvent(project, null, "shogun", "card", `stuck: ${text.question.replace("\n", ": ")}`.slice(0, 300));
    this.d.changed();
    if (cto) void this.cto(made, null, cto, "base");
    else {
      this.ctoSkipped(made, null, "base");
      this.notifyStuck(made);
    }
  }

  /**
   * The one card for the pull requests nobody watches (`isLeft`), on no run: an open pull request of a run's
   * branch whose issue the tracker confirms closed, with no live run and no open card on it or its issue. Told
   * once: written again as pull requests join or leave, closed on its own once none is left, and one the owner
   * dismissed is not opened again for the pull requests it named. Nothing is closed for them: the card has no choices.
   * The tracker or the code host not answering leaves everything as it is.
   */
  private async leftPrsCard(issues: () => Promise<Issue[] | null>): Promise<void> {
    const { db, project } = this.d;
    const key = `${project}:${LEFT_PRS_CARD}`;
    const told = JSON.parse(db.setting(key) ?? "null") as { card: number; prs: number[] } | null;
    const card = told ? db.getCard(told.card) : null;
    const open = card?.status === "open" ? card : null;
    const handed = this.handedOver();
    const live = db.liveRuns(project);
    const covered = new Set([...db.openCards(undefined, project, true), ...db.snoozedCards(project)].flatMap((c) => (c.run_id ? [db.getRun(c.run_id)] : [])).flatMap((r) => (r ? [r.issue, ...(r.pr != null ? [`pr ${r.pr}`] : [])] : [])));
    const candidates = [...handed.values(), ...this.offBoard(handed).values()]
      .map((group) => group.at(-1)!)
      .filter((r) => !this.onProject(r) && r.branch.startsWith(RUN_BRANCH) && !live.some((l) => l.issue === r.issue || l.pr === r.pr) && !covered.has(r.issue) && !covered.has(`pr ${r.pr}`));
    if (!candidates.length && !told) return;
    const listed = candidates.length ? await issues() : [];
    if (!listed) return;
    const left: LeftPr[] = [];
    for (const run of candidates) {
      if (listed.some((i) => i.id === run.issue)) continue;
      const issue = await this.d.tracker.issue(run.issue).catch(() => null);
      if (!issue) return;
      const pr = issue.closed ? await this.d.codeHost.pr(run.pr!).catch(() => null) : null;
      if (issue.closed && !pr) return;
      if (pr && isLeft({ open: pr.state === "open", runBranch: true, issueClosed: true, live: false, card: false })) left.push({ pr: pr.number, url: pr.url, issue: run.issue, title: run.title, mergeable: pr.mergeable });
    }
    if (!left.length) {
      if (open) {
        db.closeCard(open.id, "dismissed", "no pull request is left unwatched");
        db.addEvent(project, null, "shogun", "card.closed", "stuck: no pull request is left unwatched any more");
        this.d.changed();
      }
      if (told) db.deleteSetting(key);
      return;
    }
    const prs = left.map((l) => l.pr).sort((a, b) => a - b);
    if (told && !open && prs.every((pr) => told.prs.includes(pr))) return;
    const text = leftPrsCardText(left);
    if (open) {
      if (open.question !== text.question || open.detail !== text.detail) {
        db.setCardText(open.id, text.question, text.detail);
        db.setSetting(key, JSON.stringify({ card: open.id, prs }));
        db.addEvent(project, null, "shogun", "card.updated", `stuck, now: ${text.question.replace("\n", ": ")}`.slice(0, 300));
        this.d.changed();
      }
      return;
    }
    const made = db.openCard({ project, run_id: null, kind: "stuck", question: text.question, detail: text.detail, choices: [] });
    db.setSetting(key, JSON.stringify({ card: made.id, prs }));
    db.addEvent(project, null, "shogun", "card", `stuck: ${text.question.replace("\n", ": ")}`.slice(0, 300));
    this.d.changed();
    this.notifyStuck(made);
  }

  /** The owner's choice on the base's card: every held pull request's checks asked for again now. True when the card was that one. */
  private async answerBase(card: Card, a: { option?: number; text?: string }, by: string): Promise<boolean> {
    const { db, project } = this.d;
    if (this.baseCardTold()?.card !== card.id) return false;
    const choice = a.option !== undefined ? card.choices[a.option] : undefined;
    if (!choice) return true;
    for (const { run, pr } of this.heldOnBase()) {
      const state = await this.d.codeHost.pr(pr).catch(() => null);
      if (state?.state === "open") await this.unhold(run, state, !LIVE.includes(run.status), "the owner asked for its checks again");
    }
    db.closeCard(card.id, "answered", choice.label);
    db.addEvent(project, null, by, "answer", `stuck: ${choice.label}`);
    db.deleteSetting(`${project}:${BASE_CARD}`);
    this.d.changed();
    return true;
  }

  /** The deploy workflow the project follows, when it follows a workflow: its jobs are the deploy card's, not the base's. */
  private deployWorkflow(): string | null {
    const source = this.d.deploySource?.() ?? null;
    return source?.kind === "workflow" ? source.name : null;
  }

  /** The base branch's checks, read again once they are older than a handed-over pull request's follow; null when the code host cannot say. */
  private async baseState(): Promise<BaseChecks | null> {
    if (!this.d.codeHost.baseChecks) return null;
    if (this.baseAsked.at && Date.now() - this.baseAsked.at < (this.d.followEveryMs ?? 180_000)) return this.baseAsked.value;
    const value = await this.d.codeHost.baseChecks(this.d.baseBranch, this.deployWorkflow()).catch(() => null);
    this.baseAsked = { at: Date.now(), value };
    if (value) {
      const before = this.baseFailing();
      const failing = latestFailed(before, value);
      const key = `${this.d.project}:${BASE_FAILED}`;
      if (!failing.length) this.d.db.deleteSetting(key);
      else if (failing.join("\n") !== before.join("\n")) this.d.db.setSetting(key, JSON.stringify(failing));
    }
    return value;
  }

  /** The checks failing on the base branch, each by its latest finished run (`latestFailed`), as of the last read. */
  private baseFailing(): string[] {
    try {
      return JSON.parse(this.d.db.setting(`${this.d.project}:${BASE_FAILED}`) ?? "[]") as string[];
    } catch {
      return [];
    }
  }

  /**
   * The base branch is red: one ci-fixer run on a branch from it, opening a pull request of its
   * own against it, once per red commit, and never while one is live or its pull request is open,
   * nor in a dry run. It starts whatever the cap: the runs held by the base are the ones filling it.
   */
  private async fixBase(base: BaseChecks): Promise<void> {
    const fixerRole = this.roleAt("red");
    const key = `${this.d.project}:${BASE_FIX_SETTING}`;
    if (!fixerRole || !(this.d.live?.() ?? true) || this.fixingBase || this.d.db.setting(key) === base.head) return;
    const onBase = (r: Run) => r.issue.startsWith(BASE_FIX);
    if (this.d.db.liveRuns(this.d.project).some(onBase) || this.d.db.followedRuns(this.d.project).some(onBase)) return;
    const name = this.d.baseBranch;
    const failed = base.failed.join(", ");
    this.fixingBase = true;
    try {
      const issue = baseIssue(name, base.head, base.failed, base.url);
      const note = `There is no pull request yet: ${name} itself is red at ${base.head} (${failed} fail there), and every pull request waits for it. You are on a fresh branch from origin/${name}. Read why those checks fail on ${name}, fix it, run what the repository uses to check itself, commit, push the branch, open a pull request against ${name} with gh pr create, and end with READY PR <number>. Never push to ${name} itself.`;
      const fixer = await this.launch(issue, fixerRole.name, "shogun", { branch: `${RUN_BRANCH}${issue.id}`, note });
      this.d.db.setSetting(key, base.head);
      this.event(fixer, "shogun", "fix.base", `${name} is red at ${short(base.head)} (${failed}): ${fixerRole.name} fixes it on a branch of its own`);
    } catch (e) {
      // Told once per red commit: the held pull requests say on Home what they wait for.
      this.d.db.setSetting(key, base.head);
      this.d.db.addEvent(this.d.project, null, "shogun", "fix.skipped", `${name} is red at ${short(base.head)} (${failed}), and no ${fixerRole.name} started: ${(e as Error).message}`);
    } finally {
      this.fixingBase = false;
    }
    this.d.changed();
  }

  /**
   * The pull request's checks run again now that the base no longer explains them: its branch is
   * updated with the base (a merge, no force-push), as one waiting for the owner is kept up to date;
   * one with nothing to take in gets its failing checks run again at its head.
   */
  private async checksAgain(run: Run, pr: PrState, handed: boolean): Promise<void> {
    if (handed) {
      if (await this.bringUp(run, pr)) return;
    } else {
      try {
        await this.d.codeHost.updateBranch(pr.number, pr.head);
        this.event(run, "shogun", "merge.update", `pull request #${pr.number} is updated with ${this.d.baseBranch}, a merge, no force-push, so its checks run again`);
        return;
      } catch {
        // Nothing to take in, or the code host refused: its checks are asked for again instead.
      }
    }
    try {
      if (!this.d.codeHost.rerunChecks) throw new Error("the code host cannot run checks again");
      await this.d.codeHost.rerunChecks(pr.number);
      this.event(run, "shogun", "checks.rerun", `pull request #${pr.number}: its failing checks are run again`);
    } catch (e) {
      this.event(run, "shogun", "checks.rerun.failed", `pull request #${pr.number}: its checks were not run again: ${(e as Error).message}`);
    }
  }

  /**
   * A network outage is not the owner's to answer: the monitor tells the session to carry on once
   * the API answers again. A provider's passing failure (`transientApiError`: a 503 whose retries ran
   * out) is carried on from again, `CARRY_ON_MAX` times with a wait that doubles (`carryOnDelay`); any
   * other error after a carry-on, or a passing one past them, is a card.
   */
  private async stoppedOnApiError(run: Run, error: string, detail: string): Promise<void> {
    const seen = this.apiErrors.get(run.id);
    const now = Date.now();
    this.setStatus(run, "idle");
    this.idleSince.set(run.id, now);
    const passing = transientApiError(error) && (!seen || transientApiError(seen.error));
    if (seen?.carriedOn && passing && seen.tries < CARRY_ON_MAX) {
      this.apiErrors.set(run.id, { error, carriedOn: false, tries: seen.tries, at: now });
      this.event(run, "agent", "api.error", `${error} · again; it carries on in ${span(carryOnDelay(seen.tries))}`.slice(0, 300));
      return;
    }
    if (seen?.carriedOn && (seen.error === error || passing)) {
      this.apiErrors.delete(run.id);
      await this.openCard(run, "idle", `the session stopped again on: ${error}`, { detail });
      return;
    }
    this.apiErrors.set(run.id, { error, carriedOn: false, tries: 0, at: now });
    this.event(run, "agent", "api.error", `${error} · it carries on once the API answers`);
  }

  /** Tells a session stopped on an API error to carry on, once its wait is over and the API answers. */
  private async carryOn(run: Run): Promise<void> {
    const seen = this.apiErrors.get(run.id)!;
    if (Date.now() - seen.at < carryOnDelay(seen.tries)) return;
    if (!(await this.agentOf(run.agent).reachable())) return;
    seen.carriedOn = true;
    seen.tries++;
    await this.d.sessions.sendText(run.session, CARRY_ON, this.agentOf(run.agent).typing);
    this.event(run, "shogun", "carry.on", `the API answers again after: ${seen.error}`);
    this.idleSince.delete(run.id);
    this.setStatus(run, "working");
  }

  /**
   * The session stopped on the agent's usage limit, known to last: no card, no ping, one event, and the run's
   * line says it. The agent resumes the session on its own once the limit lifts; the monitor keeps watch meanwhile.
   */
  private async stoppedOnLimit(run: Run, limit: AgentLimit, now: number): Promise<void> {
    const seen = this.limited.get(run.id);
    this.idleSince.delete(run.id);
    this.apiErrors.delete(run.id);
    if (!seen && !this.resuming.has(run.id)) {
      // The account is exhausted until its reset: no new run takes it, and the pick passes it over.
      if (run.account && this.accountOf(run)?.provider !== "bedrock") this.setUsage(run.account, usageHit(this.usageOf(run.account), now, limit.resetsAt));
      // A pool with headroom elsewhere, across the role's agents: the run moves instead of waiting, but never a third time within the hour.
      if (this.movesWithin(run, now) >= REHOME_MAX) await this.movedTooOften(run, limit, now);
      else if (await this.rehome(run, limit, now)) return;
    }
    if (seen) {
      // A reset time read later, or a later one, is the one kept.
      if (limit.resetsAt != null && (seen.limit.resetsAt == null || limit.resetsAt > seen.limit.resetsAt)) seen.limit = limit;
    } else {
      this.endBackground(run);
      const stage = this.d.db.getRun(run.id)?.stage ?? run.stage;
      // After a restart of the daemon the run's line says it already: the hit was written then.
      const known = stage?.startsWith(ON_LIMIT) ?? false;
      this.limited.set(run.id, { limit, since: now, stage: known ? null : stage });
      if (!known) this.event(run, "agent", "limit.hit", `${limitLine(limit, now)} · it resumes on its own`);
    }
    const line = `${ON_LIMIT} · ${limitLine(this.limited.get(run.id)!.limit, now)}`;
    const current = this.d.db.getRun(run.id);
    if (current?.status === "idle" && current.stage === line) return;
    this.setStatus(run, "idle", { stage: line });
  }

  /** The limit lifted: one event, the line it replaced back, and the quiet clocks started again. True when the run was on one. */
  private endLimit(run: Run, why: string, now: number): boolean {
    const seen = this.limited.get(run.id);
    if (!seen) return false;
    this.limited.delete(run.id);
    if (run.account) this.setUsage(run.account, usageLifted(this.usageOf(run.account), now));
    this.closeCards(run, ["stuck"], "dismissed", "the limit lifted");
    this.event(run, "shogun", "limit.lifted", `${seen.limit.what} lifted after ${span(now - seen.since)}: ${why}`);
    const patch: Partial<Run> = { last_event_at: now, ...(this.d.db.getRun(run.id)?.stage?.startsWith(ON_LIMIT) ? { stage: seen.stage } : {}) };
    this.d.db.updateRun(run.id, patch);
    Object.assign(run, patch);
    this.d.changed();
    return true;
  }

  /**
   * A run stopped on its usage limit, looked at again: at work (the agent resumed it), the limit still on the
   * screen (with a reset time it names now), or, a while after the reset time with nothing heard, told once
   * that the limit lifted, if the API answers.
   */
  private async checkLimit(run: Run, now: number): Promise<void> {
    const seen = this.limited.get(run.id)!;
    const agent = this.agentOf(run.agent);
    const screen = await this.d.sessions.capture(run.session, 40);
    if (agent.busy(screen)) {
      this.endLimit(run, "the session works again", now);
      this.setStatus(run, "working");
      return;
    }
    const still = agent.limit?.(screen, now) ?? null;
    if (still) await this.stoppedOnLimit(run, still, now);
    // An account the run may use is open again (another of its agent's, or Codex for a builder under `auto`): it goes on there, never a third time within the hour.
    if (this.movesWithin(run, now) < REHOME_MAX && (await this.rehome(run, seen.limit, now))) return;
    const resetsAt = seen.limit.resetsAt;
    if (resetsAt == null || now < resetsAt + LIMIT_GRACE_MS) return;
    if (!(await agent.reachable())) return;
    await this.d.sessions.sendText(run.session, LIMIT_OVER, this.agentOf(run.agent).typing);
    this.endLimit(run, "the reset time passed", now);
    this.setStatus(run, "working");
  }

  /** The usage limits this project's runs are stopped on, one per run, for the dispatcher and the board. */
  limits(): LimitState[] {
    const out: LimitState[] = [];
    for (const [id, seen] of this.limited) {
      const run = this.d.db.getRun(id);
      if (!run || !LIVE.includes(run.status)) continue;
      out.push({ ...seen.limit, agent: this.agentOf(run.agent).kind, account: run.account, since: seen.since, runs: 1 });
    }
    return out;
  }

  private async nudge(run: Run, text: string, why: string): Promise<void> {
    const n = (this.nudges.get(run.id) ?? 0) + 1;
    this.nudges.set(run.id, n);
    if (n > MAX_NUDGES) {
      this.setStatus(run, "idle");
      await this.openCard(run, "blocked", `${why}, after ${MAX_NUDGES} attempts to fix it`, { detail: run.last_message ? messageTail(run.last_message) : null, choices: BLOCKED_CHOICES });
      return;
    }
    this.event(run, "shogun", "nudge", why);
    await this.d.sessions.sendText(run.session, text, this.agentOf(run.agent).typing);
    this.setStatus(run, "working");
  }

  /** The issue a run works on, as the tracker has it now; what the run knows of it when the tracker does not answer. */
  private async issueOf(run: Run): Promise<Issue> {
    return (await this.d.tracker.issue(run.issue).catch(() => null)) ?? { id: run.issue, title: run.title, body: "", url: run.url, labels: [] };
  }

  /**
   * The builder's pull request is green: the after-build roles (the reviewer, and any other) read it
   * together before the owner. Without one that starts, it is handed over as it is.
   */
  private async review(run: Run, pr: PrState, why: string, outcome = "review"): Promise<void> {
    if (this.reviewing.has(run.id)) return;
    this.reviewing.add(run.id);
    try {
      const issue = await this.issueOf(run);
      let started = 0;
      for (const role of rolesAt(this.d.roles(), "after-build", this.d.settings().off)) {
        // A role that reads only pull requests touching its paths passes one touching none without a session.
        if (!readsFiles(role, pr.files, matchPath)) {
          this.event(run, "shogun", "review.pass", `${role.name} reads only ${role.paths!.join(", ")}: no file of pull request #${pr.number} matches, REVIEW OK without a session`);
          continue;
        }
        try {
          const reader = await this.launch(issue, role.name, "shogun", { branch: run.branch, pr: pr.number });
          this.event(run, "shogun", "review.start", `pull request #${pr.number} goes to ${role.name} (${why}) · run ${reader.id}`);
          started++;
        } catch (e) {
          this.event(run, "shogun", "review.skipped", `${role.name} did not start: ${(e as Error).message}`);
        }
      }
      if (!started) return this.finishReady(run, pr.number, pr.url, `${why}; it was not reviewed`);
    } finally {
      this.reviewing.delete(run.id);
    }
    this.setStatus(run, "done", { outcome, pr: pr.number });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.cleanup(run);
  }

  /**
   * The after-build runs on a pull request since the last run that wrote to it, oldest first: the
   * roles reading what it pushed.
   */
  private round(pr: number): Run[] {
    return this.roundOf(pr).readers;
  }

  /** The round and the run that started it: a writer, or a reader whose pull request was updated and read again. */
  private roundOf(pr: number): { readers: Run[]; after: Run | null } {
    const runs = this.d.db.prRuns(this.d.project, pr);
    const waitingForReader = this.rereads().has(pr);
    // A run that wrote to it starts a new round, and so does a reader whose pull request was updated and read again.
    const from = runs.findLastIndex((r, i) => {
      if (this.placeOfRun(r) !== "after-build" && !this.onProject(r) && this.placeOfRun(r) !== "after-merge") return true;
      if (!this.rereadAfter(r)) return false;
      if (waitingForReader) return true;
      // A failed launch left a marker but no new round; keep the previous readers' verdict.
      const since = this.d.db.latestEvent(r.id, ["merge.reread"])!.ts;
      return runs.slice(i + 1).some((next) => this.placeOfRun(next) === "after-build" && next.started_at >= since);
    });
    // A read again starts its round at the reread: the other readers of the round it ended started before it, though after the run carrying it.
    const since = from >= 0 && this.rereadAfter(runs[from]!) ? (this.d.db.latestEvent(runs[from]!.id, ["merge.reread"])?.ts ?? 0) : 0;
    return { readers: runs.slice(from + 1).filter((r) => this.placeOfRun(r) === "after-build" && r.started_at >= since), after: runs[from] ?? null };
  }

  private rereadAfter(r: Run): boolean {
    return this.placeOfRun(r) === "after-build" && this.d.db.latestEvent(r.id, ["merge.reread"]) != null;
  }

  /** The last reviewer's verdict on a pull request, as the Merge page says it; `none` when no reviewer read it. */
  /** The prompt a run's session started with, or null when its folder no longer has it. */
  promptOf(id: string): string | null {
    try {
      return readFileSync(join(this.d.dataDir, "runs", id, "prompt.txt"), "utf8");
    } catch {
      return null;
    }
  }

  reviewOf(pr: number): MergeItem["review"] {
    return this.verdict(pr);
  }

  /** What the after-build roles said of a pull request: changes when one asks for them, ok when one passed it, none otherwise. */
  private verdict(pr: number): MergeItem["review"] {
    const { readers, after } = this.roundOf(pr);
    const said = readers.map((r) => classifyReview(r.last_message ?? ""));
    const changes = said.find((v) => v?.kind === "changes");
    if (changes?.kind === "changes") return { verdict: "changes", reason: changes.reason };
    if (said.some((v) => v?.kind === "ok")) return { verdict: "ok", reason: null };
    // Only a passed review is read again on an update: it holds until the readers say otherwise.
    if (after && this.rereadAfter(after) && readers.every((r) => LIVE.includes(r.status))) return { verdict: "ok", reason: null, reread: true };
    return { verdict: "none", reason: null };
  }

  /**
   * What changed on a pull request after the commit `run` reviewed: new commits, by the run that
   * pushed them when one did; null when nothing did or the commit is not known.
   */
  private changedSince(run: Run, state: PrState): string | null {
    if (!run.head || state.head === run.head) return null;
    const by = this.d.db.prRuns(this.d.project, state.number).filter((r) => r.started_at > run.started_at && !this.onProject(r) && !["after-build", "after-merge"].includes(this.placeOfRun(r) ?? "")).at(-1);
    return by ? `new commits by ${by.role}` : "new commits pushed";
  }

  /** What the after-build roles said of the instruction files a pull request touches: changes when one says they change, docs when one says they only describe the code. */
  private setupSaid(pr: number): SetupDocs | null {
    const said = this.round(pr).map((r) => classifySetup(r.last_message ?? ""));
    return said.find((v) => v?.kind === "changes") ?? said.find((v) => v?.kind === "docs") ?? null;
  }

  /**
   * An after-build role's turn ended without its verdict. Its own background work comes first (a
   * test suite it started: Claude Code wakes it when the shell ends, and the next turn says), then
   * one nudge to finish, and only then is the pull request handed over as it is: never as reviewed.
   */
  private async noVerdict(run: Run): Promise<void> {
    const what = this.agentOf(run.agent).background?.(await this.d.sessions.capture(run.session, 40));
    if (what) return this.waitOnBackground(run, what);
    if (!this.nudges.has(run.id)) return this.nudge(run, VERDICT_NUDGE, NO_VERDICT);
    return this.reviewed(run, null);
  }

  /**
   * An after-build role's verdict; null when it ended without one. The pull request waits for every
   * after-build run on it, then the last one decides. A project's review.rounds limits how many
   * requests for changes go back to a builder before the pull request is handed to the owner.
   */
  private async reviewed(run: Run, review: Review | null): Promise<void> {
    const pr = run.pr!;
    const said = review?.kind ?? "report";
    if (this.d.db.liveRuns(this.d.project).some((r) => r.id !== run.id && r.pr === pr && this.placeOfRun(r) === "after-build")) {
      this.setStatus(run, "done", { outcome: said });
      this.event(run, "shogun", "review.wait", `${run.role} said ${said}; pull request #${pr} waits for the other roles reading it`);
      this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
      return this.cleanup(run);
    }
    // Merged meanwhile (the owner on the code host, before the review ended): the issue is done, nothing goes back or is handed over.
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    if (state?.state === "merged") return this.finishMergedOutside(run, state);
    const round = this.round(pr);
    const roundIds = new Set(round.map((r) => r.id));
    const reasonOf = (r: Run): string => {
      const v = classifyReview(r.last_message ?? "");
      return v?.kind === "changes" ? v.reason : "";
    };
    const asks = round.filter((r) => r.id === run.id ? review?.kind === "changes" : r.outcome === "changes").map((r) => ({ role: r.role, reason: r.id === run.id && review?.kind === "changes" ? review.reason : reasonOf(r), message: r.last_message ?? "" }));
    const prior = this.d.db.prRuns(run.project, pr).filter((r) => !roundIds.has(r.id));
    const earlierFindings = prior.filter((r) => this.placeOfRun(r) === "after-build" && r.outcome === "changes");
    let earlierRounds = 0;
    let asked = false;
    for (const earlier of prior) {
      if (this.placeOfRun(earlier) !== "after-build") {
        if (asked) earlierRounds++;
        asked = false;
      } else if (earlier.outcome === "changes") asked = true;
    }
    if (asked) earlierRounds++;
    const maxRounds = this.d.settings().review?.rounds ?? 1;
    if (asks.length && earlierRounds < maxRounds) {
      const note = [
        ...earlierFindings.map((r) => ({ role: r.role, reason: reasonOf(r), message: r.last_message ?? "" })).concat(asks).map((a) => `The ${a.role} role read pull request #${pr} and asks for changes: ${a.reason}\n\nIts findings:\n\n${a.message.trim()}`),
        `The pull request is already open on this branch, and the full review is on it (\`gh pr view ${pr} --comments\`). Fix what the review asks, push, wait for the checks, then end with READY PR ${pr}.`,
      ].join("\n\n");
      try {
        const builderRole = this.roleAt("build");
        if (!builderRole) throw new Error("no role builds");
        const builder = await this.launch(await this.issueOf(run), builderRole.name, "shogun", { branch: run.branch, pr, note });
        this.event(run, "shogun", "review.changes", `pull request #${pr} goes back to a builder · round ${earlierRounds + 1} of ${maxRounds} · run ${builder.id}`);
        this.setStatus(run, "done", { outcome: "changes" });
        this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
        return this.cleanup(run);
      } catch (e) {
        this.event(run, "shogun", "review.warn", `no builder started on the review's findings: ${(e as Error).message}`);
      }
    }
    const url = state?.url ?? "";
    if (asks.length) {
      const findings = asks.map((a) => `the ${a.role} asks for changes: ${a.reason}`).join("; ");
      const usedUp = earlierRounds >= maxRounds ? `; review rounds used up (${Math.min(earlierRounds, maxRounds)} of ${maxRounds})` : "";
      return this.finishReady(run, pr, url, `${findings}${usedUp}`);
    }
    // Only a role that said REVIEW OK passes it: one that ended without a verdict did not review it, and merging stays the owner's.
    const passed = review?.kind === "ok" || round.some((r) => r.id !== run.id && r.outcome === "ok");
    if (!passed) return this.finishReady(run, pr, url, `no verdict from ${[...new Set(round.map((r) => r.role))].join(", ")}`);
    if (!this.d.settings().merge.auto) return this.finishReady(run, pr, url, REVIEWED);
    if (!state) {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: the code host did not answer`);
      return this.finishReady(run, pr, url, `${REVIEWED}; not merged on its own: the code host did not answer`);
    }
    // Every role read the same commit, or what was read is not known. The run that decided keeps it for the merge line.
    const heads = new Set(round.map((r) => r.head));
    const reviewed = heads.size === 1 ? [...heads][0]! : null;
    this.d.db.updateRun(run.id, { head: reviewed });
    run.head = reviewed;
    await this.land(run, state);
    if (this.d.db.getRun(run.id)?.status === "checking") await this.endReading(run);
  }

  /**
   * A reviewer whose verdict is in and that waits in the merge line: its session ends, so nothing it
   * asks or does afterwards opens a card or holds its pull request; the run keeps its place in the line.
   */
  private async endReading(run: Run): Promise<void> {
    await this.d.sessions.kill(run.session).catch(() => undefined);
    if (!this.d.db.latestEvent(run.id, ["review.end"])) this.event(run, "shogun", "review.end", `${run.role} gave its verdict: its session ends, and the run keeps pull request #${run.pr}'s place in the merge line`);
  }

  /** An after-build run waiting in the merge line has given its verdict: what its session still says is not heard. */
  private verdictIn(run: Run): boolean {
    return run.status === "checking" && this.placeOfRun(run) === "after-build";
  }

  // ---- the merge line ----

  /**
   * The reviewed pull requests waiting to merge, first in line first: each one's deciding reviewer
   * run, kept live (checking) until its pull request merges or goes to someone. It holds its issue's
   * place, so a ci-fixer it calls takes that place ahead of new builds.
   */
  private mergeLine(): Run[] {
    // A pull request holding a lane goes first: the ones waiting on it can only start once it merged.
    return this.d.db
      .liveRuns(this.d.project)
      .filter((r) => r.status === "checking" && this.placeOfRun(r) === "after-build")
      .sort((a, b) => Number(this.holdsLane(b.pr)) - Number(this.holdsLane(a.pr)) || a.started_at - b.started_at);
  }

  /**
   * The monitor's pass over the merge line: the head lands; while it only waits for its checks, the
   * first one behind it that is green and up to date merges ahead of it, one a pass.
   */
  private async landLine(): Promise<void> {
    const line = this.mergeLine();
    // Nothing is asked of a train a project never had.
    if (this.train.used()) await this.train.tidy(line.length);
    if (this.train.on()) return this.boardLine(line);
    if (!line.length) return;
    await this.land(line[0]!);
    for (const r of line.slice(1)) {
      const run = this.d.db.getRun(r.id);
      if (!run || run.status !== "checking") continue;
      if (!this.mayPass(this.mergeLine(), run)) return;
      await this.land(run);
      if (!LIVE.includes(this.d.db.getRun(run.id)?.status ?? "done")) return;
    }
  }

  /** Waits in the merge line, saying why each time it changes. */
  private queue(run: Run, why: string): void {
    const summary = `pull request #${run.pr} waits to merge: ${why}`;
    if (run.status !== "checking" || this.d.db.latestEvent(run.id, ["merge.wait"])?.summary !== summary) {
      this.event(run, "shogun", "merge.wait", summary);
      this.d.changed();
    }
    this.setStatus(run, "checking");
  }

  /**
   * The merge line as the owner reads it: each reviewed pull request in line, first first, with what
   * it waits for; then the ones out of line for now, a conflict a ci-fixer resolves or an update a
   * reviewer reads again, which come back at the end of the line.
   */
  mergeLineView(): LineItem[] {
    const base = this.d.baseBranch;
    const item = (r: Run, place: number | null, state: LineState): LineItem => ({ place, issue: r.issue, title: r.title, url: r.url, run: r.id, role: r.role, pr: r.pr!, state, text: "" });
    const updated = new Set<number>();
    const runs = this.mergeLine();
    // Behind a head that only waits for its checks, a green one up to date merges first.
    const passing = new Set(runs.filter((r) => this.mayPass(runs, r)).map((r) => r.pr!));
    const line = runs.map((r, i) => {
      if (this.landing === r.pr) return item(r, i + 1, "merging");
      const last = this.d.db.latestEvent(r.id, ["merge.wait", "merge.update", "merge.updated"]);
      const state: LineState = last?.type === "merge.update" || (last?.type === "merge.wait" && last.summary.includes(WAITS.updating)) ? "updating" : last?.type === "merge.wait" && (last.summary.endsWith(WAITS.checks) || last.summary.endsWith(WAITS.started)) ? "checks" : "waiting";
      if (this.updatedInLine(r)) updated.add(r.pr!);
      return item(r, i + 1, state);
    });
    // The first one not busy merging goes next; the rest wait behind it.
    const next = line.find((x) => x.state === "waiting");
    if (next) next.state = "next";
    const inLine = new Set(line.map((x) => x.pr));
    const out: LineItem[] = [];
    for (const r of this.d.db.liveRuns(this.d.project).filter((r) => r.pr != null && !inLine.has(r.pr))) {
      if (this.d.db.latestEvent(r.id, [FIX_CONFLICT])) out.push(item(r, null, "conflict"));
      else if (this.d.db.latestEvent(r.id, [FIX_UPDATE])) out.push(item(r, null, "red"));
      else if (this.placeOfRun(r) === "after-build") {
        // What came before this reader and its fellow readers: an update read again, or a resolved conflict.
        const before = this.d.db.prRuns(this.d.project, r.pr!).filter((p) => p.started_at <= r.started_at && p.id !== r.id && !(LIVE.includes(p.status) && this.placeOfRun(p) === "after-build")).at(-1);
        if (before && this.d.db.latestEvent(before.id, ["merge.reread", FIX_CONFLICT, FIX_UPDATE])) out.push(item(r, null, "reread"));
      }
    }
    // The owner's merges waiting to be up to date and green: each merges once its checks pass.
    const handed = this.handedOver();
    const busy = new Set(out.map((x) => x.pr));
    for (const [pr, from] of this.ownerMerges()) {
      const r = handed.get(pr)?.at(-1);
      if (r && !inLine.has(pr) && !busy.has(pr)) {
        if (from) updated.add(pr);
        out.push(item(r, null, "checks"));
      }
    }
    // Pull requests waiting for the owner, their branches being updated with the base.
    const prefix = `${this.d.project}:${KEEP_UP}`;
    for (const { key } of this.d.db.settingsLike(prefix)) {
      const pr = Number(key.slice(prefix.length));
      const r = handed.get(pr)?.at(-1);
      if (r && !inLine.has(pr) && !busy.has(pr)) out.push(item(r, null, "updating"));
    }
    for (const pr of this.rereads()) {
      const r = handed.get(pr)?.at(-1);
      if (r && !inLine.has(pr) && !busy.has(pr)) out.push(item(r, null, "reread"));
    }
    const words: Record<LineState, (x: LineItem) => string> = {
      merging: () => "merging",
      updating: () => `updating to ${base}`,
      checks: (x) => (updated.has(x.pr) ? `updating to ${base} · checks running` : "waiting for checks"),
      next: (x) => (passing.has(x.pr) ? `next if green and up to date, while #${line[0]!.pr}'s checks run` : "next"),
      waiting: (x) => (passing.has(x.pr) ? `merges if green and up to date, while #${line[0]!.pr}'s checks run` : `in line behind #${line[x.place! - 2]!.pr}`),
      conflict: () => `conflict: the ci-fixer is at work`,
      red: () => `red once updated to ${base}: the ci-fixer is at work`,
      reread: () => REREAD,
    };
    for (const x of [...line, ...out]) x.text = words[x.state](x);
    // While auto-merge waits on a failed release, the ones that would merge say so, each in its place.
    const hold = this.deployHold();
    if (hold) for (const x of line) if (x.state === "waiting" || x.state === "next") x.text = hold;
    // With the train on, one that only waits says which train it is on, and with whom.
    if (this.train.on()) for (const x of line) if (x.state === "waiting" || x.state === "next") x.text = this.train.why(x.pr);
    return [...line, ...[...new Map(out.map((x) => [x.pr, x])).values()]];
  }

  /**
   * Merges a reviewed pull request, one at a time per project. A base that moved is brought into
   * the branch by the code host (a merge commit) and the pull request merges once green again; an
   * update that changes a file of its diff, or one that conflicts, goes back through a reviewer or
   * a ci-fixer first. `state` is the code host's view when the caller already has it.
   */
  private async land(run: Run, state?: PrState | null): Promise<void> {
    const pr = run.pr!;
    if (this.train.on() || this.train.landed(pr)) return this.board(run, state);
    const line = this.mergeLine();
    const ahead = line[0];
    if (this.landing !== null && this.landing !== pr) return this.queue(run, `pull request #${this.landing} merges first`);
    const passing = ahead != null && ahead.id !== run.id;
    if (passing && !this.mayPass(line, run)) return this.queue(run, `pull request #${ahead.pr} merges first`);
    if (this.landing === pr) return;
    this.landing = pr;
    try {
      const now = state === undefined ? await this.d.codeHost.pr(pr).catch(() => null) : state;
      // Ahead of one that only waits for its checks, it merges only as it is: green, up to date, no update or fix of its own.
      if (passing && !(await this.readyAsIs(run, now))) return this.queue(run, `pull request #${ahead.pr} merges first`);
      await this.landNow(run, now);
    } finally {
      this.landing = null;
      this.d.changed();
    }
    // Merged or gone to someone: the next in line goes on, so several reviewed together merge one by one.
    const next = this.mergeLine()[0];
    if (next && next.id !== run.id && !LIVE.includes(this.d.db.getRun(run.id)?.status ?? "done")) return this.land(next);
  }

  /**
   * Whether a pull request may merge ahead of the head of the line: only while the head waits for
   * its checks after an update, and never past a pull request holding a lane, which stays first.
   */
  private mayPass(line: Run[], run: Run): boolean {
    const head = line[0];
    if (!head || head.id === run.id || !this.waitsForChecks(head)) return false;
    const at = line.findIndex((r) => r.id === run.id);
    return !(at < 0 ? line : line.slice(0, at)).some((r) => this.holdsLane(r.pr)) && !this.holdsLane(run.pr);
  }

  /** The head of the line only waits for its checks to run on its update: it keeps its place, and is updated again if one merges meanwhile. */
  private waitsForChecks(run: Run): boolean {
    if (run.status !== "checking" || this.landing === run.pr || !this.updatedInLine(run)) return false;
    const last = this.d.db.latestEvent(run.id, ["merge.wait", "merge.update", "merge.updated"]);
    return last?.type === "merge.wait" && (last.summary.endsWith(WAITS.checks) || last.summary.endsWith(WAITS.started));
  }

  /** A pull request that merges as it is now: open, green on the head the review read, no conflict, up to date with its base. */
  private async readyAsIs(run: Run, state: PrState | null): Promise<boolean> {
    if (!state || state.state !== "open" || state.mergeable === false || state.checks !== "green" || state.head !== run.head) return false;
    if (this.d.db.latestEvent(run.id, ["merge.update", "merge.updated"])?.type === "merge.update") return false;
    return (await this.d.codeHost.behind(run.pr!, state.head).catch(() => null)) === false;
  }

  private async landNow(run: Run, state: PrState | null, train = false): Promise<void> {
    const pr = run.pr!;
    const { merge } = this.d.settings();
    if (!merge.auto) return this.finishReady(run, pr, state?.url ?? "", REVIEWED);
    if (!state) {
      // Asked again on the next pass; a first answer missing is the owner's, as before.
      if (run.status === "checking") return;
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: the code host did not answer`);
      return this.finishReady(run, pr, "", `${REVIEWED}; not merged on its own: the code host did not answer`);
    }
    if (state.state !== "open") {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: it is ${state.state}`);
      return this.finishReady(run, pr, state.url, REVIEWED);
    }
    const base = this.d.baseBranch;
    if (run.head && this.d.db.latestEvent(run.id, ["merge.update", "merge.updated"])?.type === "merge.update") {
      // The code host makes the merge commit a moment after it is asked.
      if (state.head === run.head) return this.queue(run, `its branch is being updated with ${base}`);
      const touched = state.mergeable === false ? null : await this.d.codeHost.touched(pr, run.head, state.head).catch(() => null);
      if (touched === null || touched.length) {
        const what = touched === null ? "it could not be told which files it changed" : `it changes ${touched.slice(0, 5).join(", ")}${touched.length > 5 ? ", …" : ""}, which the pull request changes too`;
        this.event(run, "shogun", "merge.reread", `pull request #${pr} was updated with ${base}, and ${what}: it is read again`);
        return this.review(run, state, `updated with ${base}`, "ok");
      }
      this.d.db.updateRun(run.id, { head: state.head });
      run.head = state.head;
      this.event(run, "shogun", "merge.updated", `pull request #${pr} was updated with ${base}; no file it changes moved, so the review still holds`);
    }
    if (state.mergeable === false) return this.resolve(run, state);
    if (state.checks === "pending" && state.head === run.head) return this.queue(run, WAITS.checks);
    // Red on the update: what broke is the meeting of the two, which is the ci-fixer's, not the owner's.
    if (state.checks === "red" && state.head === run.head && this.updatedInLine(run)) {
      // Unless what fails is the base's own: then it waits in line for the base, and no ci-fixer starts on it.
      if (await this.heldByBase(run, state, false)) return this.queue(run, `${base}'s checks fail too`);
      return this.resolve(run, state, "red");
    }
    // A gitlink it moves is the owner's to merge, so what the base declares is known first.
    const submodules = await this.submodulePaths();
    if (submodules === null) return this.queue(run, `the submodules ${base} declares could not be read`);
    const setup = this.setupSaid(pr);
    const changed = this.changedSince(run, state);
    let none: string | undefined;
    // No checks yet is not no checks: where pull requests get them, a runner may take a while to start them.
    if (state.checks === "none" && state.head === run.head && !keptForOwner({ ...state, checks: "green" }, run.head, setup, changed, undefined, this.allowSetup(), submodules)) {
      if (!(await this.checksExpected())) none = NO_CHECKS_HERE;
      else if (this.waitedForChecks(run) < NO_CHECKS_MS) return this.queue(run, WAITS.started);
      else none = NO_CHECKS_LATE;
    }
    const kept = keptForOwner(state, run.head, setup, changed, none, this.allowSetup(), submodules);
    if (kept) {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: ${kept}`);
      return this.finishReady(run, pr, state.url, `${REVIEWED}; not merged on its own: ${kept}`);
    }
    // The last release went live and its check failed: nothing more is merged on top of it. It keeps its place in the line.
    const hold = this.deployHold();
    if (hold && !(train && this.train.state().car?.riders.some((r) => r.pr === pr))) return this.queue(run, hold);
    // With the train on it is not merged alone: it rides the next train, which is checked against the base as it is then.
    if (train) {
      this.aboard.set(pr, { pr, head: state.head, run: run.id, title: run.title });
      return this.queue(run, this.train.why(pr));
    }
    // What passed its checks merges only if they ran against the base as it is now.
    const behind = await this.d.codeHost.behind(pr, state.head).catch(() => null);
    if (behind === null) return this.queue(run, `it could not be told whether it is up to date with ${base}`);
    if (behind) return this.update(run, state, `it is behind ${base}`);
    try {
      await this.undraft(run, state, "shogun");
    } catch (e) {
      const reason = `it is a draft and could not be marked ready: ${(e as Error).message}`;
      this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: ${reason}`);
      return this.finishReady(run, pr, state.url, `${REVIEWED}; merging it failed: ${reason}`);
    }
    try {
      await this.d.codeHost.merge(pr, merge.method, run.head!);
    } catch (e) {
      return this.update(run, state, (e as Error).message);
    }
    return this.finishMerged(run, pr, merge.method, REVIEWED);
  }

  /** A draft pull request is marked ready before it is merged, which the code host refuses on a draft; throws with the reason when it cannot. */
  private async undraft(run: Run, state: PrState, who: "shogun" | "owner"): Promise<void> {
    if (!state.draft || !this.d.codeHost.readyForReview) return;
    await this.d.codeHost.readyForReview(run.pr!);
    this.event(run, who, "pr.ready", `pull request #${run.pr} was a draft: marked ready for review before the merge`);
  }

  /**
   * The branch is behind its base, or the merge was refused: the code host brings the base into the
   * branch, and it merges once its checks pass on the update; a conflict goes to a ci-fixer.
   */
  private async update(run: Run, state: PrState, reason: string): Promise<void> {
    const pr = run.pr!;
    const base = this.d.baseBranch;
    try {
      await this.d.codeHost.updateBranch(pr, run.head!);
    } catch (e) {
      const why = (e as Error).message;
      const now = await this.d.codeHost.pr(pr).catch(() => null);
      if (now?.mergeable === false || /conflict/i.test(why)) return this.resolve(run, now ?? { ...state, mergeable: false });
      this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: ${reason}`);
      return this.finishReady(run, pr, state.url, `${REVIEWED}; merging it failed: ${reason}`);
    }
    this.event(run, "shogun", "merge.update", `pull request #${pr} was not merged (${reason}): its branch is updated with ${base}, a merge, no force-push, and it merges once its checks pass on the update`);
    this.queue(run, `its branch is being updated with ${base}`);
  }

  /** Whether the repository's pull requests get checks; one that cannot be told is waited for, as if they did. */
  private async checksExpected(): Promise<boolean> {
    if (!this.d.codeHost.checksExpected) return false;
    return this.d.codeHost.checksExpected().catch(() => true);
  }

  /** A missing rollup is safe for the owner's click only when CI is absent or the head has waited long enough. */
  private async ownerNoChecks(pr: PrState): Promise<string | null> {
    if (pr.checks !== "none") return null;
    if (!(await this.checksExpected())) return "no checks in this repository";
    return pr.headAt != null && Number.isFinite(pr.headAt) && Date.now() - pr.headAt >= NO_CHECKS_MS ? "no checks ran" : null;
  }

  /** How long a run in the merge line has waited for its checks to start, without a break. */
  private waitedForChecks(run: Run): number {
    const last = this.d.db.latestEvent(run.id, ["merge.wait"]);
    return run.status === "checking" && last?.summary.endsWith(WAITS.started) ? Date.now() - last.ts : 0;
  }

  /** The pull request was updated with its base while in line: by this run, or by the one whose update this run reads again. */
  private updatedInLine(run: Run): boolean {
    if (this.d.db.latestEvent(run.id, ["merge.update", "merge.updated"])) return true;
    const before = this.d.db.prRuns(this.d.project, run.pr!).filter((p) => p.started_at <= run.started_at && p.id !== run.id && !(LIVE.includes(p.status) && this.placeOfRun(p) === "after-build")).at(-1);
    return before != null && this.d.db.latestEvent(before.id, ["merge.reread"]) != null;
  }

  /**
   * A reviewed pull request conflicts with its base, or its checks fail once updated with it: a
   * ci-fixer mends it at once, in the place its issue holds, whatever ran on it today; a reviewer
   * reads what it pushed before it merges. Only a ci-fixer that is blocked brings it to the owner,
   * on its card.
   */
  private async resolve(run: Run, state: PrState, what: "conflict" | "red" = "conflict", train?: { n: number; pr: number; failed: string[] }): Promise<void> {
    const pr = run.pr!;
    const base = this.d.baseBranch;
    const fixerRole = this.roleAt("red");
    const held = (why: string) => {
      this.event(run, "shogun", "merge.held", `pull request #${pr} is left to the owner: ${why}`);
      return this.finishReady(run, pr, state.url, `${REVIEWED}; not merged on its own: ${why}`);
    };
    // Alone on a merge train, the full checks failed on the train's pull request, not on its own.
    const onTrain = train ? `alone on merge train ${train.n} (${base} with this pull request merged in, checked as pull request #${train.pr})` : "";
    const problem = train ? `${onTrain} it fails ${train.failed.join(", ") || "the full checks"}` : what === "conflict" ? "it conflicts with its base branch" : `its checks fail once updated with ${base}`;
    if (!fixerRole) return held(problem);
    try {
      const note = train
        ? `Pull request #${pr} was reviewed and passed and its own checks are green, but ${onTrain} these checks fail: ${train.failed.join(", ") || "see the pull request"}. They are the slow checks that run once per train, not on this pull request. Read the failures on the train's pull request (gh pr checks ${train.pr}; it is closed, its runs remain), merge origin/${base} into the branch, reproduce what fails, fix it, push, wait for green, then end with READY PR ${pr}. A reviewer reads it again and it takes the next train. If it cannot be fixed without the owner, end with BLOCKED: and why.`
        : what === "conflict"
          ? `Pull request #${pr} was reviewed and passed, but it no longer merges cleanly with ${base}: another pull request merged first. Merge origin/${base} into the branch and resolve the conflicts so that both sides keep working, push, wait for green, then end with READY PR ${pr}. A reviewer reads it again before it merges. If a conflict cannot be resolved without the owner, end with BLOCKED: and what you could not resolve.`
          : `Pull request #${pr} was reviewed and passed, but another pull request merged into ${base} first: its branch was updated with ${base}, and its checks now fail. Read the failures (gh pr checks ${pr}), fix them so that both sides keep working, push, wait for green, then end with READY PR ${pr}. A reviewer reads it again before it merges. If it cannot be fixed without the owner, end with BLOCKED: and why.`;
      const fixer = await this.launch(await this.issueOf(run), fixerRole.name, "shogun", { branch: run.branch, pr, note });
      if (what === "conflict") {
        this.event(fixer, "shogun", FIX_CONFLICT, `pull request #${pr} conflicts with ${base} after its review: resolve it, then a reviewer reads it again`);
        this.event(run, "shogun", "merge.conflict", `pull request #${pr} conflicts with ${base}: ${fixerRole.name} resolves it · run ${fixer.id}`);
      } else {
        this.event(fixer, "shogun", FIX_UPDATE, train ? `pull request #${pr}: ${problem}: fix it, then a reviewer reads it again` : `pull request #${pr} is red once updated with ${base}: fix it, then a reviewer reads it again`);
        this.event(run, "shogun", "merge.red", `pull request #${pr} was not merged: ${train ? problem : `its checks fail once updated with ${base}`}; ${fixerRole.name} fixes it · run ${fixer.id}`);
      }
    } catch (e) {
      return held(`${problem}, and no ${fixerRole.name} started: ${(e as Error).message}`);
    }
    this.setStatus(run, "done", { outcome: "ok" });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.cleanup(run);
  }

  /**
   * The planner's verdict. A blocked plan waits on the owner like a blocked builder. A ready one
   * ends the run on a card: nothing is built from a plan until the owner chooses to, unless the
   * tracker's planned state is its ready state (`Tracker.planEnded` says `ready`). On a tracker the
   * session cannot write (`Tracker.describe`), the plan is the description its last message gives,
   * which shogun-flow writes into the issue; without one, the plan is blocked.
   */
  private async planned(run: Run, plan: Plan, message: string): Promise<void> {
    const t = this.d.tracker;
    if (plan.kind === "ready" && t.describe) {
      const body = planDescription(message);
      if (!body) plan = { kind: "blocked", reason: NO_DESCRIPTION };
      else if (!(await this.track(run, t.describe(run.issue, body), `wrote the plan into ${issueRef(run.issue)}`, "writing the plan failed"))) plan = { kind: "blocked", reason: NOT_DESCRIBED };
    }
    if (plan.kind === "blocked") {
      this.setStatus(run, "idle");
      await this.planEnd(run, "blocked", `shogun-flow's planner needs the owner on this issue (run ${run.id}): ${plan.reason}`);
      await this.openCard(run, "blocked", plan.reason, { detail: messageTail(message) });
      return;
    }
    const ended = await this.planEnd(run, "planned", `shogun-flow's planner wrote the plan into this issue (run ${run.id}).`);
    this.setStatus(run, "done", { outcome: "plan" });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    if (ended === "ready") {
      // The planned state is the ready state: the issue is queued to build, and there is nothing to ask.
      this.event(run, "shogun", "plan.queued", `${issueRef(run.issue)} queued to build: the plan is written`);
      this.cleanup(run);
      return;
    }
    if (ended === "none") await this.track(run, t.release(run.issue, `shogun-flow's planner wrote the plan into this issue (run ${run.id}). It is built once the owner says so.`), `released ${issueRef(run.issue)}: the plan is written`, "release failed");
    await this.openCard(run, "plan", `${issueRef(run.issue)} ${run.title}: the plan is written, build it?`, { detail: `${run.url}\n\n${message}`.trim(), choices: PLAN_CHOICES });
    this.cleanup(run);
  }

  /** The tracker's own move at a plan's end (`Tracker.planEnded`), with its event; `none` when it has none or refused. */
  private async planEnd(run: Run, as: "planned" | "blocked", note: string): Promise<"ready" | "moved" | "none"> {
    const t = this.d.tracker;
    if (!t.planEnded) return "none";
    let ended: "ready" | "moved" | "none" = "none";
    const write = t.planEnded(run.issue, as, note).then((r) => void (ended = r));
    const words = as === "planned" ? "the plan is written" : "the planner needs the owner";
    await this.track(run, write, `moved ${issueRef(run.issue)}: ${words}`, "moving the issue failed");
    return ended;
  }

  /**
   * A role that reports ended its turn: its last message is the report, on the run. One that ran
   * before the build hands the issue to the next before-build role, or to the builder, with what it reported.
   */
  private async reported(run: Run, place: Place | null): Promise<void> {
    this.event(run, "shogun", "role.report", `${run.role}: ${firstLine(run.last_message ?? "") || "(nothing said)"}`);
    if (this.onProject(run)) {
      await this.queueFromReport(run);
      await this.proposeFromReport(run);
    }
    if (place === "before-build") {
      const role = (this.nextBeforeBuild(run.issue, run.role) ?? this.roleAt("build"))?.name;
      try {
        if (!role) throw new Error("no role builds");
        const note = `Before you, the ${run.role} role read this issue and reported:\n\n${run.last_message?.trim() ?? ""}`;
        const following = await this.launch(await this.issueOf(run), role, "shogun", { note });
        this.event(run, "shogun", "role.next", `${issueRef(run.issue)} goes to ${role} · run ${following.id}`);
      } catch (e) {
        return this.fail(run, `${run.role} reported, but the next run did not start: ${(e as Error).message}`);
      }
    }
    this.setStatus(run, "done", { outcome: "report" });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.cleanup(run);
  }

  // ---- the product manager's proposals: moves the owner accepts or rejects on What's next ----

  /** The project's goal, as the owner wrote it on Planning (`<project>:goal`); empty without one. */
  goal(): string {
    return (this.d.db.setting(`${this.d.project}:goal`) ?? "").trim();
  }

  /** `{{decided}}`: what was accepted, accepted on its own or declined among the suggestions in the last `DECIDED_MS`, newest first (`decidedText`). */
  decided(now = Date.now()): string {
    return decidedText(this.d.db.eventsOfTypes([this.d.project], [...DECIDED_TYPES], now - DECIDED_MS));
  }

  /** Where an open issue already stands for a proposal on it (`alreadyThere`): its queue as the audit reads it, set aside by an accepted move, the owner's own task. */
  private standsAt(issue: Issue): { queue: string | null; parked: "later" | "wont-do" | null; human: boolean } {
    const labels = this.d.issueLabels?.();
    const named = (state?: string) => (state && issue.state?.toLowerCase() === state.toLowerCase() ? [issue.id] : []);
    const state = labels ? auditState({ tracker: labels, live: [], ready: named(labels.readyState), next: named(labels.nextState) })(issue) : "open";
    return { queue: state === "ready" || state === "plan" || state === "next" ? state : null, parked: labels ? parkedAs(issue, labels) : null, human: isHumanTask(issue.labels) };
  }

  private proposalKey(cardId: number): string {
    return `${this.d.project}:hr.proposal:${cardId}`;
  }

  /** The product manager's proposal a card carries, or null for HR's own or none. */
  proposalOf(card: Pick<Card, "id">): IssueProposal | null {
    const raw = this.d.db.setting(this.proposalKey(card.id));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<IssueProposal>;
    return p.kind === "issue" ? (p as IssueProposal) : null;
  }

  /** The open proposals, each with its card: What's next's suggestions and the Planning page's chips. */
  proposals(): Array<{ card: Card; proposal: IssueProposal }> {
    return this.d.db.suggestionCards(this.d.project).flatMap((card) => {
      const proposal = this.proposalOf(card);
      return proposal ? [{ card, proposal }] : [];
    });
  }

  /** A role on the project ends its report with `PROPOSE …` lines (the product manager): each becomes a suggestion, on its run. */
  private async proposeFromReport(run: Run): Promise<void> {
    await this.propose(run.last_message ?? "", run);
  }

  /**
   * The `PROPOSE …` lines a message ends with, from a role's report (`run`) or the product manager's
   * chat (no run): each is a `suggestion` card the owner accepts or rejects on What's next, kept as
   * HR's proposals are; while a proposal on the same issue (or a new issue of the same title) is open,
   * a new one writes that card again in place (`proposal.updated`), and the same one again adds nothing. A move the
   * issue already stands at (`alreadyThere`: one accepted before, say) and one the owner rejected in the same words
   * make no card, each with a `proposal.skipped` event. A new issue on a tracker that cannot file one is left out, with a `proposal.failed`
   * event. Nothing moves here. Returns the proposals made.
   */
  async propose(message: string, run: Run | null, by = "product-manager"): Promise<IssueProposal[]> {
    // The product manager's strategic opener for the Plan view: kept per project, the latest wins.
    const briefing = parseBriefing(message);
    if (briefing) {
      this.d.db.setSetting(`${this.d.project}:pm.briefing`, JSON.stringify({ text: briefing, ts: Date.now() }));
      if (run) this.event(run, "shogun", "pm.briefing", briefing.slice(0, 200));
      else this.d.db.addEvent(this.d.project, null, by, "pm.briefing", briefing.slice(0, 200));
    }
    // The goal it suggests while the project has none (or a vague one), for the Plan view and Planning to offer: the latest wins.
    const goal = parseGoal(message);
    if (goal) {
      this.d.db.setSetting(`${this.d.project}:pm.goal`, JSON.stringify({ text: goal, ts: Date.now() }));
      if (run) this.event(run, "shogun", "pm.goal", goal.slice(0, 200));
      else this.d.db.addEvent(this.d.project, null, by, "pm.goal", goal.slice(0, 200));
    }
    const parsed = parseProposals(message);
    if (!parsed.length) {
      if (briefing || goal) this.d.changed();
      return [];
    }
    const proposals: IssueProposal[] = [];
    for (const p of parsed) {
      if (p.move === "file" && !this.d.tracker.create) {
        const summary = `${p.what} was not made: the ${this.d.tracker.kind} tracker cannot file an issue from here`.slice(0, 300);
        if (run) this.event(run, "shogun", "proposal.failed", summary);
        else this.d.db.addEvent(this.d.project, null, by, "proposal.failed", summary);
        continue;
      }
      const issue = p.issue ? await this.d.tracker.issue(p.issue).catch(() => null) : null;
      const { question, detail } = proposalCardText(p, issue?.title ?? null);
      // What the owner rejected does not come back in the same words.
      if (this.d.db.suggestionRejected(this.d.project, question)) {
        const summary = `${p.what} was not suggested again: the owner rejected it`.slice(0, 300);
        if (run) this.event(run, "shogun", "proposal.skipped", summary);
        else this.d.db.addEvent(this.d.project, null, by, "proposal.skipped", summary);
        continue;
      }
      // A move the issue already stands at (one accepted before among them) changes nothing: no card, and the owner is not asked twice.
      const there = issue && !issue.closed ? alreadyThere(p, this.standsAt(issue)) : null;
      if (there) {
        const summary = `${p.what} was not suggested again: ${issueRef(p.issue)} is already ${there}`.slice(0, 300);
        if (run) this.event(run, "shogun", "proposal.skipped", summary);
        else this.d.db.addEvent(this.d.project, null, by, "proposal.skipped", summary);
        continue;
      }
      // One open suggestion per issue, and one card for it as long as it is open: the oldest card on the issue is
      // kept (one whose kept proposal was lost too, `sameIssue`), and any other an older build left is closed.
      const [open, ...others] = this.d.db.suggestionCards(this.d.project).filter((c) => {
        const kept = this.proposalOf(c);
        return sameIssue({ issue: c.issue, key: kept ? proposalKeyOf(kept) : null }, p);
      });
      for (const other of others) {
        this.d.db.closeCard(other.id, "dismissed", "replaced");
        this.d.db.deleteSetting(this.proposalKey(other.id));
      }
      if (open) {
        const kept = this.proposalOf(open);
        // Proposed again as it stands: nothing is added, and the card keeps its age.
        if (kept && sameProposal(kept, p)) continue;
        // A new proposal on it: the card is written again in place, and its clocks start again.
        this.d.db.rewriteSuggestion(open.id, question, detail);
        this.d.db.setSetting(this.proposalKey(open.id), JSON.stringify(p));
        const summary = `${run?.role ?? by} now proposes to ${p.what}${kept ? `, where it proposed to ${kept.what}` : ""}: ${p.why}`.slice(0, 300);
        if (run) this.event(run, "shogun", "proposal.updated", summary);
        else this.d.db.addEvent(this.d.project, null, by, "proposal.updated", summary);
        proposals.push(p);
        continue;
      }
      const card = this.d.db.openCard({ project: this.d.project, run_id: run?.id ?? null, issue: p.issue || null, kind: "suggestion", question, detail, choices: PROPOSAL_CHOICES, recommended: 0, replace: false });
      this.d.db.setSetting(this.proposalKey(card.id), JSON.stringify(p));
      const summary = `${run?.role ?? by} proposes to ${p.what}: ${p.why}`.slice(0, 300);
      if (run) this.event(run, "shogun", "proposal", summary);
      else this.d.db.addEvent(this.d.project, null, by, "proposal", summary);
      proposals.push(p);
    }
    this.d.changed();
    return proposals;
  }

  /** A new issue the owner accepted: filed as `fileIssue` files one, then queued to build when the proposal said so. */
  private async fileProposed(p: IssueProposal, by: string, runId: string | null, note: string): Promise<string> {
    const issue = await this.fileIssue(p.title ?? "", p.body ?? "", by, runId);
    if (p.build) {
      await this.d.tracker.mark(issue.id, "ready", note);
      this.d.db.addEvent(this.d.project, runId, by, "issues.mark", `queued ${issueRef(issue.id)} to build: the product manager's proposal`);
    }
    return issue.id;
  }

  /**
   * Files a new issue through the tracker, on no queue and with no label, as `issues/new` does: within
   * `fileRefusal`'s limits, the id noted as seen (so the audit writes no second `issue.opened`), and an
   * `issue.opened` event by `by` on the run. `session`: the run's own session asked (`shogun-issue
   * create`), which `ISSUE_WRITES_A_RUN` holds.
   */
  async fileIssue(title: string, body: string, by: string, runId: string | null, session = false): Promise<Issue> {
    // A run's words go to the tracker, and into the events, without a value granted to it.
    const filer = runId ? this.d.db.getRun(runId) : null;
    if (filer) [title, body] = [this.clean(filer, title), this.clean(filer, body)];
    const refused = fileRefusal({ move: "file", title, body });
    if (refused) throw new Error(refused);
    const t = this.d.tracker;
    if (!t.create) throw new Error(`the ${t.kind} tracker cannot file an issue from here`);
    if (session && runId) this.issueWritesLeft(runId, `file "${title.trim()}"`.slice(0, 120));
    const issue = await t.create(title.trim(), body.trim());
    const key = `${this.d.project}:issues.seen`;
    const raw = this.d.db.setting(key);
    if (raw) this.d.db.setSetting(key, JSON.stringify([...(JSON.parse(raw) as string[]), issue.id].slice(-2000)));
    this.d.db.addEvent(this.d.project, runId, by, "issue.opened", `${issueRef(issue.id)} ${issue.title}`.slice(0, 300));
    this.d.changed();
    return issue;
  }

  /** A run's comment on any issue of the project's tracker (`shogun-issue comment`): an `issue.comment` event names the issue, never the body. */
  async commentIssue(issue: string, body: string, run: Run): Promise<void> {
    const t = this.d.tracker;
    if (!t.comment) throw new Error(`the ${t.kind} tracker cannot comment on an issue from here`);
    const text = this.clean(run, body.trim());
    if (!text) throw new Error("the comment is empty");
    if (text.length > BODY_MAX) throw new Error(`a comment of at most ${BODY_MAX} characters (this one has ${text.length})`);
    this.issueWritesLeft(run.id, `comment on ${issueRef(issue)}`);
    await t.comment(issue, text);
    this.event(run, run.role, "issue.comment", `commented on ${issueRef(issue)}`);
    this.d.changed();
  }

  /** Throws once the run filed and commented `ISSUE_WRITES_A_RUN` times, with an `issues.skipped` event saying what it asked. */
  private issueWritesLeft(runId: string, asked: string): void {
    const used = this.d.db.runEventsOf(runId, ["issue.opened", "issue.comment"], ISSUE_WRITES_A_RUN).length;
    if (used < ISSUE_WRITES_A_RUN) return;
    const run = this.d.db.getRun(runId);
    this.d.db.addEvent(this.d.project, runId, "shogun", "issues.skipped", `${run?.role ?? "the run"} asked to ${asked}, but filed and commented ${ISSUE_WRITES_A_RUN} times already`);
    throw new Error(`this run filed issues and commented ${ISSUE_WRITES_A_RUN} times already, the most one run may: say what is left in your report instead`);
  }

  /**
   * The issues for a run's `shogun-issue list`: with `search`, the tracker's search (in any state,
   * newest first); without, every open issue and the parked ones (`Tracker.parked`), but those a skip
   * label holds, oldest first. Each says where it stands for shogun-flow.
   */
  async issueList(o: { search?: string; limit?: number } = {}): Promise<IssueItem[]> {
    const t = this.d.tracker;
    const search = o.search?.trim();
    const limit = Math.min(Math.max(1, o.limit ?? (search ? ISSUE_SEARCH_LIMIT : ISSUE_LIST_MAX)), ISSUE_LIST_MAX);
    if (search) {
      if (!t.search) throw new Error(`the ${t.kind} tracker cannot search its issues from here: list them without --search`);
      return this.issueItems((await t.search(search, limit)).slice(0, limit));
    }
    const [open, parked] = await Promise.all([t.open(), t.parked ? t.parked() : Promise.resolve([])]);
    const byId = new Map([...open, ...parked].map((i) => [i.id, i]));
    const skip = this.d.issueLabels?.().skipLabels ?? [];
    const issues = [...byId.values()].filter((i) => !skipLabel(i, skip)).sort((a, b) => issueOrder(a.id, b.id));
    return this.issueItems(issues.slice(0, limit));
  }

  /** One issue for a run's `shogun-issue view`, with its comments where the tracker reads them; null when there is no such issue. */
  async issueView(id: string): Promise<{ issue: IssueItem; comments: string | null } | null> {
    const issue = await this.d.tracker.issue(id);
    if (!issue) return null;
    const comments = this.d.tracker.comments ? await this.d.tracker.comments(id).catch((e: Error) => `(the comments could not be read: ${e.message})`) : null;
    return { issue: this.issueItems([issue])[0]!, comments };
  }

  /** The issues as `shogun-issue` shows them: where each stands as the audit says it (Linear's ready and next states by name), `closed` for a closed one. */
  private issueItems(issues: Issue[]): IssueItem[] {
    const labels = this.d.issueLabels?.();
    const inState = (name?: string) => (name ? issues.filter((i) => i.state?.toLowerCase() === name.toLowerCase()).map((i) => i.id) : []);
    const state = labels ? auditState({ tracker: labels, live: this.d.db.liveRuns(this.d.project).map((r) => r.issue), ready: inState(labels.readyState), next: inState(labels.nextState) }) : () => "open" as const;
    return issues.map((i) => ({
      id: i.id,
      ref: issueRef(i.id),
      title: i.title,
      url: i.url,
      labels: i.labels,
      state: i.state ?? null,
      closed: i.closed === true,
      closedAt: i.closed ? (i.closedAt ?? null) : null,
      stands: i.closed ? "closed" : standsWords(state(i), labels ? parkedAs(i, labels) : null),
      body: i.body,
    }));
  }

  /** The owner's (or, after the wait, shogun-flow's) accept: the move is written through the tracker, with an event. */
  async acceptProposal(cardId: number, by = "owner"): Promise<void> {
    const card = this.d.db.getCard(cardId);
    const p = card ? this.proposalOf(card) : null;
    if (!card || !p || card.status !== "open") return;
    const note = `${by === "owner" ? "The owner accepted" : "shogun-flow accepted, after two hours without a word from the owner,"} the product manager's proposal to ${p.what}: ${p.why}`;
    const t = this.d.tracker;
    let filed: string | null = null;
    if (p.move === "file") {
      filed = await this.fileProposed(p, by, card.run_id, note);
    } else if (p.move === "build" || p.move === "plan") {
      await t.mark(p.issue, p.move === "build" ? "ready" : "plan", note);
      this.d.db.addEvent(this.d.project, card.run_id, by, "issues.mark", `queued ${issueRef(p.issue)} to ${p.move}: the product manager's proposal`);
    } else if (p.move === "next") {
      await t.mark(p.issue, "next", note);
      const key = `${this.d.project}:next.rank`;
      const rank = JSON.parse(this.d.db.setting(key) ?? "[]") as string[];
      this.d.db.setSetting(key, JSON.stringify(withRank(rank, p.issue, p.rank)));
    } else if (p.move === "later" || p.move === "wont-do") {
      await t.mark(p.issue, p.move, note);
    } else if (p.move === "human") {
      if (!t.label) throw new Error(`the ${t.kind} tracker cannot label an issue from the board: label ${issueRef(p.issue)} "${HUMAN_TASK}" there`);
      await t.label(p.issue, HUMAN_TASK, note);
      this.d.db.addEvent(this.d.project, card.run_id, by, "issues.task", `${issueRef(p.issue)} is yours: the product manager's proposal`);
    } else if (p.move === "done") {
      if (!t.complete) throw new Error(`the ${t.kind} tracker cannot close an issue as done from the board: close ${issueRef(p.issue)} there`);
      await t.complete(p.issue, note);
      this.d.db.addEvent(this.d.project, card.run_id, by, "issues.done", `closed ${issueRef(p.issue)} as done: the product manager's proposal`);
    } else if (p.move === "duplicate") {
      if (t.close) await t.close(p.issue, `${note}\n\nDuplicate of ${issueRef(p.of ?? "")}.`, p.of ?? undefined);
      else await t.mark(p.issue, "off", `${note}\n\nDuplicate of ${issueRef(p.of ?? "")}: this tracker cannot close it from here.`);
    } else {
      await t.mark(p.issue, "off", `${note}\n\nPieces:\n${p.titles.map((x) => `- ${x}`).join("\n")}`);
    }
    this.d.db.closeCard(card.id, "answered", "accept");
    this.d.db.deleteSetting(this.proposalKey(card.id));
    this.d.db.addEvent(this.d.project, card.run_id, by, by === "owner" ? "proposal.accepted" : "proposal.auto", `${by === "owner" ? "the owner accepted" : "accepted after two hours"}: ${p.what}${filed ? `, filed as ${issueRef(filed)}${p.build ? " and queued to build" : ""}` : ""}`.slice(0, 300));
    // A line in the chat so the owner sees the outcome, with the new issue's ref as a link (the chat renders refs); a filed issue names it, any other move says what it did.
    const done = filed ? `Filed ${issueRef(filed)}${p.build ? " and queued it to build" : ""}.` : `Accepted: ${p.what}.`;
    // A move accepted on its own after the wait is the activity's, not the conversation's: the chat keeps what the owner did and any issue filed.
    if (by === "owner" || filed) this.d.db.addHrMessage({ project: this.d.project, who: "change", text: done, chat: "pm" });
    this.d.changed();
  }

  /** The owner's reject: the card closes, nothing moves. */
  rejectProposal(cardId: number, by = "owner"): void {
    const card = this.d.db.getCard(cardId);
    const p = card ? this.proposalOf(card) : null;
    if (!card || !p || card.status !== "open") return;
    this.d.db.closeCard(card.id, "dismissed", "reject");
    this.d.db.deleteSetting(this.proposalKey(card.id));
    this.d.db.addEvent(this.d.project, card.run_id, by, "proposal.rejected", `the owner rejected: ${p.what}`.slice(0, 300));
    this.d.db.addHrMessage({ project: this.d.project, who: "change", text: `Rejected: ${p.what}.`, chat: "pm" });
    this.d.changed();
  }

  /**
   * A harmless proposal (to next, to later) two hours old is accepted on its own, unless the owner asked to be asked
   * every time on its pattern. One left unanswered for `SUGGESTION_LAPSE_MS` lapses first: closed, a
   * `proposal.lapsed` event, nothing moved, and the product manager may make it again. So does one whose issue
   * moved on without it (`movedOn`): a run works on the issue, its pull request merged here, or the tracker
   * confirms it closed (`issues`: the follow's one read of the open issues; left out or unanswered, nothing is asked).
   */
  async autoAcceptProposals(now: number, issues?: () => Promise<Issue[] | null>): Promise<void> {
    const lapse = (card: Card, why: string) => {
      const proposal = this.proposalOf(card);
      this.d.db.closeCard(card.id, "dismissed", "lapsed");
      this.d.db.deleteSetting(this.proposalKey(card.id));
      this.d.db.addEvent(this.d.project, card.run_id, "shogun", "proposal.lapsed", `lapsed ${why}: ${proposal?.what ?? firstLine(card.question)}`.slice(0, 300));
      this.d.changed();
    };
    for (const card of this.d.db.suggestionCards(this.d.project).filter((c) => lapsed(c, now))) lapse(card, `after ${span(SUGGESTION_LAPSE_MS)} without an answer`);
    const about = this.d.db.suggestionCards(this.d.project).flatMap((card) => {
      const issue = card.issue || this.proposalOf(card)?.issue;
      return issue ? [{ card, issue }] : [];
    });
    if (about.length) {
      const live = new Set(this.d.db.liveRuns(this.d.project).map((r) => r.issue));
      const open = issues ? await issues() : null;
      for (const { card, issue } of about) {
        const merged = this.d.db.issueRuns(this.d.project, issue).some((r) => r.merged_at != null);
        const closed = !merged && !live.has(issue) && !!open && !open.some((i) => i.id === issue) && ((await this.d.tracker.issue(issue).catch(() => null))?.closed ?? false);
        const why = movedOn(issue, { closed, merged, live: live.has(issue) });
        if (why) lapse(card, `since ${why}`);
      }
    }
    const rules = this.d.db.triageRules(this.d.project);
    const askedEveryTime = (pattern: string) => rules.some((r) => r.status === "ask" && r.pattern.trim().toLowerCase() === pattern);
    for (const { card, proposal } of this.proposals()) {
      if (!autoAccepts(proposal, card, askedEveryTime, now)) continue;
      try {
        await this.acceptProposal(card.id, "shogun");
      } catch (e) {
        this.d.db.addEvent(this.d.project, card.run_id, "shogun", "proposal.failed", `${proposal.what} was not made: ${(e as Error).message}`.slice(0, 300));
      }
    }
  }

  /**
   * A planner's question the owner left unanswered for `RECOMMENDED_AFTER_MS` goes on with the planner's
   * own recommendation (`takesRecommended`), answered by shogun with an `ask.recommended` event; the
   * owner changes it on the plan.
   */
  async takeRecommended(now: number): Promise<void> {
    const rules = this.d.db.triageRules(this.d.project);
    for (const card of this.d.db.openCards(undefined, this.d.project).filter((c) => c.kind === "ask" && c.run_id)) {
      const run = this.d.db.getRun(card.run_id!);
      if (!run || run.status !== "waiting") continue;
      const option = takesRecommended(card, this.placeOfRun(run), rules, now);
      if (option === null) continue;
      this.event(run, "shogun", "ask.recommended", `took the ${run.role}'s recommendation after ${span(now - card.ts)} without an answer: ${card.choices[option]!.label}`.slice(0, 300));
      await this.answer(card.id, { option }, "shogun");
    }
  }

  /**
   * A role on the project as a whole (a schedule, an event) ends its report with `QUEUE TO PLAN: #12, #34`:
   * the daemon queues those issues to plan through the tracker (never the session: the guard keeps
   * shogun-flow's labels out of its hands), at most `QUEUE_A_DAY` a day per role, the rest noted. A
   * line naming nothing, or on a run with an issue of its own, queues nothing.
   */
  private async queueFromReport(run: Run): Promise<void> {
    const ids = queuedByReport(run.last_message ?? "");
    if (!ids.length) return;
    const day = new Date().toISOString().slice(0, 10);
    const key = `${this.d.project}:queued:${run.role}:${day}`;
    let used = Number(this.d.db.setting(key) ?? 0);
    for (const id of ids) {
      if (used >= QUEUE_A_DAY) {
        this.event(run, "shogun", "issues.skipped", `${run.role} asked to queue ${issueRef(id)} to plan, but queued ${QUEUE_A_DAY} today already`);
        continue;
      }
      await this.track(run, this.d.tracker.mark(id, "plan", `shogun-flow's ${run.role} queued this issue to plan (run ${run.id}).`), `queued ${issueRef(id)} to plan: the ${run.role} asked for it`, `queuing ${issueRef(id)} failed`, run.role);
      used++;
      this.d.db.setSetting(key, String(used));
    }
  }

  /**
   * The daemon merged the pull request: the event and the Done page say so. A builder's `FOLLOW-UP:` lines
   * (a check of the running app it could not make) never hold the merge: they are what is left for the owner
   * once it is in, on a report card of their own.
   */
  private async finishMerged(run: Run, pr: number, method: MergeMethod, why: string): Promise<void> {
    this.setStatus(run, "done", { outcome: "ready", pr, merged_at: Date.now() });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    this.event(run, "shogun", "pr.merged", `pull request #${pr} merged (${method}): ${why}, green, no conflicts`);
    await this.trackMerged(run, pr, `Pull request #${pr} was merged by shogun-flow (${why}).`);
    const left = this.followUpsOf(pr);
    if (left.length) {
      await this.openCard(run, "report", `${issueRef(run.issue)} ${run.title}: pull request #${pr} is merged; ${left.length === 1 ? "a check is" : `${left.length} checks are`} left for you`, {
        detail: followUpDetail(left),
        verifier: true,
      });
    }
    this.cleanup(run);
  }

  /**
   * The run's pull request was merged before it ended (by the owner on the code host, another tool,
   * earlier work): the issue is done, not in review. Nothing is asked of the owner, so no card; the
   * merge is written and the tracker told once, unless a run on the pull request recorded it already.
   */
  private async finishMergedOutside(run: Run, pr: PrState): Promise<void> {
    const known = this.mergeKnown(pr.number);
    this.setStatus(run, "done", { outcome: "ready", pr: pr.number, merged_at: pr.mergedAt ?? Date.now() });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    if (!known) {
      this.event(run, "code-host", "pr.merged", `pull request #${pr.number} was merged before the run ended`);
      await this.trackMerged(run, pr.number, `Pull request #${pr.number} was merged outside shogun-flow.`);
    }
    this.cleanup(run);
  }

  /** What the project's local stack lets a run do: open on the run's own ports (`Run.ports`) while the stack is on on this machine, else closed. */
  private stack(ports: string | null | undefined): Stack {
    return ports && this.d.settings().localStack ? { on: true, platform: process.platform, ports } : { on: false, platform: process.platform };
  }

  /** What the builders on a pull request left to the owner (the `FOLLOW-UP:` lines of their last messages), each once. */
  private followUpsOf(pr: number): string[] {
    return [...new Set(this.d.db.prRuns(this.d.project, pr).filter((r) => this.placeOfRun(r) === "build").flatMap((r) => followUps(r.last_message ?? "")))];
  }

  /** Whether a run on this pull request recorded its merge already: then the tracker was told, and the merge is not written again. */
  private mergeKnown(pr: number): boolean {
    return this.d.db.prRuns(this.d.project, pr).some((r) => r.merged_at != null);
  }

  /** The issue is done: its pull request merged. A revert leaves its issue open (the work it undid is to be done again), and the base's own fix has no issue. */
  private async trackMerged(run: Run, pr: number, note: string): Promise<void> {
    if (run.reverts || this.onProject(run)) return;
    await this.track(run, this.d.tracker.merged(run.issue, pr, note), `marked ${issueRef(run.issue)} done: pull request #${pr} merged`, "the issue was not updated");
  }

  private async finishReady(run: Run, pr: number, url: string, why: string): Promise<void> {
    this.setStatus(run, "done", { outcome: "ready", pr });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    if (!this.onProject(run)) await this.track(run, this.d.tracker.handOver(run.issue, pr, `Pull request #${pr} is ready for review (${why}).`), `handed ${issueRef(run.issue)} over: pull request #${pr} in review`, "hand-over failed");
    // Handed over again (a conflict resolved, an update read again): the owner keeps one card for it.
    for (const card of this.d.db.openCards(undefined, this.d.project).filter((c) => c.kind === "report" && c.run_id && c.run_id !== run.id && this.d.db.getRun(c.run_id)?.pr === pr)) {
      this.d.db.closeCard(card.id, "answered", "handed over again");
      this.event(run, "shogun", "card.closed", `report: pull request #${pr} handed over again`);
    }
    const left = this.followUpsOf(pr);
    const followUp = left.length ? `\n\nFollow-up for you:\n${left.map((f) => `- ${f}`).join("\n")}` : "";
    await this.openCard(run, "report", `${issueRef(run.issue)} ${run.title}: pull request #${pr} is ready, ${why}`, { detail: `${`${url}\n\n${run.last_message?.trim() ?? ""}`.trim()}${followUp}`, choices: REPORT_CHOICES });
    this.cleanup(run);
  }

  /** A builder whose issue asked for no change to the code ended on `DONE: <sentence>`: the issue is released with it, the owner reads its last message. */
  /**
   * A builder done without a pull request (a spike, or work already on the base). With nothing left, the
   * issue is closed as done with the builder's words as its comment (`Tracker.complete`, an `issues.done`
   * event) and no card. With `FOLLOW-UP:` lines, the owner's hands-on check is all that is left: the issue
   * becomes their task (`Tracker.label` with `HUMAN_TASK`, an `issues.task` event, the lines kept for its
   * card, `taskLeftKey`) in the Human Inbox. A tracker that cannot leaves a report card, as before.
   */
  private async finishNoPr(run: Run, note: string, message: string): Promise<void> {
    const { tracker, db, project } = this.d;
    this.setStatus(run, "done", { outcome: "no-pr" });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    await this.track(run, tracker.release(run.issue, note), `released ${issueRef(run.issue)}: done without a pull request`, "release failed");
    const left = followUps(message);
    const words = `${messageTail(message, 3000)}\n\n(shogun-flow's ${run.role} run ${run.id}, done without a pull request)`;
    const settled = left.length
      ? tracker.label && (await this.track(run, tracker.label(run.issue, HUMAN_TASK, `The code for this issue is done: ${note}\n\nWhat is left is yours:\n${left.map((l) => `- ${l}`).join("\n")}\n\n${words}`), `made ${issueRef(run.issue)} your task: ${left[0]}`.slice(0, 300), "making it your task failed"))
      : tracker.complete && (await this.track(run, tracker.complete(run.issue, words), `closed ${issueRef(run.issue)} as done: ${note}`.slice(0, 300), "closing it failed"));
    if (settled && left.length) {
      db.setSetting(taskLeftKey(project, run.issue), JSON.stringify(left));
      this.event(run, "shogun", "issues.task", `${issueRef(run.issue)} is yours: the code is done, ${left.length === 1 ? "a check is" : `${left.length} checks are`} left for you`);
      const issue = await tracker.issue(run.issue).catch(() => null);
      if (issue) await this.syncTasks([{ ...issue, labels: [...issue.labels.filter((l) => !isHumanTask([l])), HUMAN_TASK] }], [issue.id]);
    } else if (settled) {
      this.event(run, "shogun", "issues.done", `${issueRef(run.issue)} done without a pull request, closed in the tracker: ${note}`.slice(0, 300));
    } else {
      await this.openCard(run, "report", `${issueRef(run.issue)} ${run.title}: done without a pull request, ${note}`, { detail: messageTail(message) });
    }
    this.cleanup(run);
  }

  private async fail(run: Run, reason: string, detail?: string): Promise<void> {
    this.setStatus(run, "failed", { outcome: reason.slice(0, 200) });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission", "stuck"], "dismissed", "the run failed");
    if (!this.onProject(run)) await this.track(run, this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} failed: ${reason}`), `released ${issueRef(run.issue)}: the run failed`);
    await this.openCard(run, "failed", reason, { detail: detail ?? null, choices: [{ label: "retry" }, { label: "leave it" }] });
    this.cleanup(run);
  }

  /** A session held on a folder-trust prompt: it is ended, never answered, and the owner told why. */
  private async safetyStop(run: Run, screen: string): Promise<void> {
    await this.d.sessions.kill(run.session);
    await this.fail(run, TRUST_STOP, `${run.workdir}\n\n${screenExcerpt(screen)}`);
  }

  /** The session stays readable for a while; the monitor lets it go, even after a restart of the daemon. */
  private cleanup(run: Run): void {
    for (const m of [this.lastTool, this.idleSince, this.background, this.nudges, this.apiErrors, this.limited]) m.delete(run.id);
    if (this.cleanupDelay() === 0) void this.tidy(run);
  }

  private cleanupDelay(): number {
    return this.d.cleanupDelayMs ?? 60_000;
  }

  /**
   * Keeps the disk tidy, once a day: the folders of runs that ended more than `keepRunsDays` ago go
   * (their rows stay, so History, Done and the numbers keep their past), and events older than
   * `KEEP_EVENTS_DAYS`, but merges, reverts and settings changes. One event says what went.
   */
  sweep(now = Date.now()): void {
    this.closeFolders();
    const days = this.d.keepRunsDays?.() ?? 30;
    let folders = 0;
    for (const run of this.d.db.endedBefore(this.d.project, now - days * 86_400_000)) {
      const dir = join(this.d.dataDir, "runs", run.id);
      rmSync(runTmp(run.id, this.d.tmpRoot), { recursive: true, force: true });
      if (!existsSync(dir)) continue;
      try {
        rmSync(dir, { recursive: true, force: true });
        folders++;
      } catch {
        // Left for the next sweep.
      }
    }
    const events = this.d.db.pruneEvents(this.d.project, now - KEEP_EVENTS_DAYS * 86_400_000, KEPT_EVENTS);
    // The machine's samples are everyone's: whichever project sweeps first drops the week-old ones, and the accounts' readings older than `KEEP_USAGE_MS`.
    const samples = this.d.db.pruneMetrics(now - KEEP_METRICS_MS);
    this.d.db.pruneUsageSamples(now - KEEP_USAGE_MS);
    const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
    this.d.db.addEvent(this.d.project, null, "shogun", "sweep", `kept ${days} days: removed ${plural(folders, "run folder")}${events ? `, pruned ${plural(events, "event")} older than ${KEEP_EVENTS_DAYS} days` : ""}${samples ? `, ${plural(samples, "sample")} older than a week` : ""}`);
    // Written once the work is done: a sweep that failed is tried again on the next pass.
    this.d.db.setSetting(`${this.d.project}:swept`, String(now));
    // What the runs left behind: not awaited, so a slow process table never holds the sweep's pass.
    void this.housekeep(now).catch((e) => this.d.db.addEvent(this.d.project, null, "shogun", "sweep.failed", `housekeeping failed: ${(e as Error).message}`));
  }

  /**
   * The worktrees under the workspace's root, each with the run that used it last and whether that
   * run is live: the folder as the workspace lists it, the runs by their workdir.
   */
  async worktrees(): Promise<WorktreeState[]> {
    const dirs = (await this.d.workspace.list?.()) ?? [];
    const runs = this.d.db.runsIn(this.d.project, dirs.map((d) => d.dir));
    return worktreeStates(dirs.map((d) => d.dir), runs, (status) => LIVE.includes(status));
  }

  /** The worktrees no live run uses: what the Machine page lists with `remove`, and the sweep removes when their run is over. */
  async worktreesLeft(): Promise<WorktreeState[]> {
    return staleWorktrees(await this.worktrees());
  }

  /** Removes a worktree by name, from the Machine page; one a live run works in is refused. */
  async removeWorktree(name: string, by = "owner"): Promise<string> {
    const w = (await this.worktrees()).find((x) => x.name === name);
    if (!w) throw new Error(`no worktree ${name}`);
    if (w.live) throw new Error(`${name} is in use by a live run (${w.run!.id})`);
    if (!this.d.workspace.remove) throw new Error("this workspace cannot remove a checkout");
    const note = await this.d.workspace.remove(name);
    this.d.db.addEvent(this.d.project, w.run?.id ?? null, by, "worktree.removed", `${name}: ${note}`);
    this.d.changed();
    return note;
  }

  /**
   * Housekeeping, in the sweep and on the first pass after a start: the processes a run started
   * still working in a worktree that is gone or whose run ended over an hour ago are ended
   * (`sweep.reaped`, one event each naming the command), those no run started are only named
   * (`sweep.left`, one event), and the worktrees of ended runs that `cleanup` missed go
   * (`worktree.removed`). Never a process outside the worktrees' root, never a live run's.
   */
  async housekeep(now = Date.now()): Promise<void> {
    // The shared reading checkouts go with the sweep while no session stands in one; each is made again on its next use.
    if (this.d.workspace.dropReading && !this.readingHeld.size && !this.droppingReading) {
      const dropping = this.d.workspace
        .dropReading()
        .then((notes) => {
          for (const note of notes) this.d.db.addEvent(this.d.project, null, "shogun", "worktree.removed", `${note} (a reading checkout, made again when a card is next read)`);
        })
        .catch(() => {})
        .finally(() => {
          if (this.droppingReading === dropping) this.droppingReading = null;
        });
      this.droppingReading = dropping;
      await dropping;
    }
    const states = await this.worktrees();
    const root = this.worktreeRoot(states);
    if (root && this.d.processes && this.d.endProcess) {
      const procs = await this.d.processes();
      for (const o of orphansOf(procs, states, root, now, [process.pid])) {
        // A reading checkout is no run's worktree: while a session stands in it (the verifier's runs for minutes), its processes are at work, not left behind.
        if (o.worktree.startsWith(".reading-") && this.readingHeld.has(o.worktree.slice(".reading-".length))) continue;
        const gone = await this.d.endProcess(o.pid).catch(() => false);
        const run = states.find((w) => w.name === o.worktree)?.run?.id ?? null;
        this.d.db.addEvent(this.d.project, run, "shogun", "sweep.reaped", `${gone ? "ended" : "could not end"} ${o.command} (pid ${o.pid}) in ${o.worktree}: ${o.why}`);
      }
      const left = leftAlone(procs, states, root, [process.pid]);
      if (left.length) {
        const names = left.slice(0, 5).map((l) => `${l.command} (pid ${l.pid}) in ${l.worktree}`);
        this.d.db.addEvent(this.d.project, null, "shogun", "sweep.left", `left alone ${left.length} process${left.length === 1 ? "" : "es"} no run started: ${names.join("; ")}${left.length > 5 ? "; …" : ""}`);
      }
    }
    for (const w of staleWorktrees(states)) {
      // A folder no run of the database names is the owner's to remove: it is listed, not swept.
      if (!w.run || w.run.ended_at === null || now - w.run.ended_at < 3_600_000 || !this.d.workspace.remove) continue;
      // A live read-only run reads the dependencies it lent.
      const borrowers = (await this.d.workspace.lentTo?.(w.dir).catch(() => [])) ?? [];
      if (borrowers.length && this.d.db.liveRuns(this.d.project).some((r) => borrowers.includes(r.workdir))) continue;
      const note = await this.d.workspace.remove(w.name).catch((e) => `kept: ${(e as Error).message}`);
      this.d.db.addEvent(this.d.project, w.run.id, "shogun", "worktree.removed", `${w.name}: ${note} (left behind by run ${w.run.id})`);
    }
  }

  /** The folder the worktrees sit in: the parent of any listed one; null while there is none to tell from. */
  private worktreeRoot(states: WorktreeState[]): string | null {
    const first = states[0];
    return first ? first.dir.slice(0, first.dir.length - first.name.length - 1) : null;
  }

  /**
   * Closes the run folders made before they were private, on start and in the sweep: 700 and 600,
   * and no launch script left with a secret in it. One event when anything changed.
   */
  closeFolders(): void {
    const live = new Set(this.d.db.liveRuns(this.d.project).map((r) => r.id));
    const { closed, scripts } = closeRunDirs(this.d.dataDir, (id) => live.has(id));
    if (!closed && !scripts) return;
    const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
    this.d.db.addEvent(this.d.project, null, "shogun", "runs.closed", `made ${plural(closed, "run file")} private${scripts ? `, took the secret out of ${plural(scripts, "old launch script")}` : ""}`);
  }

  /** Kills a finished run's session, and the owner's on it, and drops its workspace, unless a newer run on the issue works in it. */
  private async tidy(run: Run): Promise<void> {
    this.d.db.updateRun(run.id, { cleaned_at: Date.now() });
    await this.d.sessions.kill(run.session);
    await this.endOwnerSession(run);
    const readOnly = this.readOnly(run.role);
    // Under the issue's lock, so a run being started on the issue is either live already or starts after.
    const note = await this.withIssue(run.issue, async () =>
      this.d.db.liveRuns(this.d.project).some((r) => r.workdir === run.workdir)
        ? "kept the worktree: a newer run on the issue works in it"
        : await this.d.workspace.release(run.issue, readOnly, readOnly ? this.reviewCheckout(run) : undefined).catch((e) => `kept: ${(e as Error).message}`),
    );
    this.event(run, "shogun", "cleanup", note);
    if (readOnly) await this.releaseLender(run);
  }

  /**
   * The issue's own checkout, kept at its run's cleanup only because a read-only checkout used its
   * `node_modules` (`DEPS_LENT`), released once the last such run is over and no run works in it.
   */
  private async releaseLender(run: Run): Promise<void> {
    const owner = this.d.db.issueRuns(this.d.project, run.issue).filter((r) => !this.readOnly(r.role) && r.ended_at !== null && r.cleaned_at !== null).at(-1);
    if (!owner || !existsSync(owner.workdir)) return;
    const kept = this.d.db.runEvents(owner.id, 50).find((e) => e.type === "cleanup");
    if (!kept?.summary.endsWith(DEPS_LENT)) return;
    const note = await this.withIssue(run.issue, async () => (this.d.db.liveRuns(this.d.project).some((r) => r.workdir === owner.workdir) ? null : await this.d.workspace.release(run.issue).catch(() => null)));
    if (note?.startsWith("removed")) this.event(owner, "shogun", "cleanup", `${note}: no read-only checkout uses its node_modules any more`);
  }

  // ---- what the owner does ----

  async answer(cardId: number, a: { option?: number; text?: string; issue?: string }, by = "owner"): Promise<void> {
    const card = this.d.db.getCard(cardId);
    if (!card || card.status !== "open") return;
    // The one question on the issues stuck on blockers nobody queued: every issue it covers, or `issue` alone.
    const covers = this.blockersAsked(card);
    if (covers) return this.answerBlockers(card, covers, a, by);
    // "wait until 2026-10-20", "wait for pkg@1.2.3": the issue is parked on it, and the run, if any, stops.
    const wait = a.text ? parseWait(a.text) : null;
    if (wait && (card.kind === "stuck" || card.kind === "blocked" || card.kind === "ask")) return this.parkFrom(card, wait, a.text!, by);
    // A stuck card on a run is the one a run that moved too often opened; the dispatcher's are on no run.
    if (card.kind === "stuck" && card.run_id) return this.answerMoved(card, a, by);
    if (card.kind === "stuck") return this.answerStuck(card, a, by);
    if (card.kind === "task") return this.answerTask(card, a, by);
    const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
    if (!run) return;
    const label = a.option !== undefined ? (card.choices[a.option]?.label ?? (card.kind === "blocked" && !card.before ? BLOCKED_CHOICES[a.option]?.label : undefined) ?? `option ${a.option + 1}`) : (a.text ?? "acknowledged");
    // A card asking for a secret: granted, done by hand or skipped by its own answer, never one triage learns from.
    if (card.kind === "blocked" && card.choices.some((c) => c.label === GRANT)) {
      if (label === GRANT) return this.grant(card.id, by);
      if (label === SKIP_SECRET) return this.skipSecret(card.id, by);
      if (label === BY_HAND && card.choices.some((c) => c.label === BY_HAND)) return void (await this.byHand(card.id, by));
      if (label === DONE_BY_HAND && card.choices.some((c) => c.label === DONE_BY_HAND)) return this.doneByHand(card.id, by);
      // A secret card's choices must never be interpreted as the ordinary blocked choices.
      if (a.option !== undefined) throw new Error("this secret card has no such choice");
    }
    const allowedHost = hostOfChoice(label);
    const cardHosts = card.choices.flatMap((choice) => {
      const host = hostOfChoice(choice.label);
      return host && choice.label === allowLabel(host) ? [host] : [];
    });
    if (allowedHost && cardHosts.includes(allowedHost)) return;
    // Choices triage put on a card the agent gave none are the owner's words: the one chosen is typed to the session.
    if (a.option !== undefined && card.before && !card.before.choices.length && card.choices.length) a = { text: label };
    const close = (as = label) => {
      this.d.db.closeCard(card.id, "answered", as);
      this.event(run, by, "answer", `${card.kind}: ${as}`.slice(0, 300));
      if (card.kind === "ask") {
        for (const c of this.d.db.openCards(run.id, undefined, true).filter((c) => c.kind === "permission" && Math.abs(c.ts - card.ts) <= ASK_PERMISSION_MS)) this.d.db.closeCard(c.id, "dismissed", "the question it came with was answered");
      }
      // The owner's answer to a question triage asked: against a confirmed rule, it counts towards withdrawing it.
      if (by === "owner" && card.triage === "question") this.learn.answered(card, label);
      this.d.changed();
    };

    if (card.kind === "plan") {
      close();
      if (a.option === 0) await this.track(run, this.d.tracker.markReady(run.issue, `${deciderOf(by)} chose to build the plan: shogun-flow marked this issue ready.`), `marked ${issueRef(run.issue)} ready to build`, "marking it ready failed", by);
      return;
    }
    if (card.kind === "failed") {
      close();
      if (a.option === 0) await this.retry(run);
      return;
    }
    // An answer to a hand-over acts on its pull request; an empty one (dismiss) only closes the card. What a merge left for the owner asks nothing of its pull request: any answer closes it.
    const asked = a.option !== undefined ? card.choices[a.option]?.label : a.text?.trim();
    if (leftForOwner(card)) return close();
    if (card.kind === "report" && run.pr != null && asked) return this.answerReport(card, run, asked, a.option === undefined, by, close);
    // "fix #616 first": the owner wants that issue fixed on its own, not by this run. The run manager queues it and stops this run (one that has ended is not stopped); its pull request waits for the fix.
    const first = fixFirst(label);
    if (first && (card.kind === "blocked" || card.kind === "ask") && first !== run.issue) {
      const live = LIVE.includes(run.status);
      close();
      await this.track(run, this.d.tracker.markReady(first, `${deciderOf(by)} chose to fix this first, from ${issueRef(run.issue)}'s card: shogun-flow queued it.`), `queued ${issueRef(first)} to build: ${by === "cto" ? "the CTO decided to fix it first" : "the owner wants it fixed first"}`, "queuing it failed", by);
      this.event(run, "shogun", "fix.first", `${issueRef(first)} is queued to build first; ${live ? "this run stops" : "this run has ended"}${run.pr ? `, pull request #${run.pr} waits for it` : ""}`);
      return live ? this.stop(run.id, by) : undefined;
    }
    // A blocked card of a run that has ended (a reviewer's, a ci-fixer's) about its open pull request: "fix it in this PR" starts a builder on it.
    if (card.kind === "blocked" && !LIVE.includes(run.status) && run.pr != null && asked && !DECLINES.test(asked)) return this.answerBroken(card, run, asked, a.option === undefined, by, close);
    // The same with no pull request: the run starts again, told the card and the owner's answer.
    if (card.kind === "blocked" && !LIVE.includes(run.status) && asked && !DECLINES.test(asked)) return this.answerEnded(card, run, asked, by, close);
    if (!LIVE.includes(run.status)) return close();
    if ((card.kind === "blocked" || card.kind === "ask") && label === ANOTHER_SOURCE && cardHosts.length) {
      close();
      if (card.kind === "ask" && !this.agentOf(run.agent).asksInText) await this.d.sessions.sendKeys(run.session, this.agentOf(run.agent).cancelKeys());
      await this.d.sessions.sendText(run.session, anotherSourceText(cardHosts[0]!), this.agentOf(run.agent).typing);
      return this.setStatus(run, "working");
    }
    if ((card.kind === "blocked" || card.kind === "ask") && label === "stop the run" && cardHosts.length) {
      close();
      return this.stop(run.id, by);
    }
    // A blocked card's choices, its own or the board's two (`BLOCKED_CHOICES`) on a card the agent opened with none and triage did not rewrite.
    if (card.kind === "blocked" && (card.choices.length || !card.before) && a.option !== undefined) {
      close();
      if (a.option === 1) return this.stop(run.id, by);
      this.nudges.delete(run.id);
      await this.d.sessions.sendText(run.session, "Try again: fix what is failing, then end with READY PR <number>.", this.agentOf(run.agent).typing);
      return this.setStatus(run, "working");
    }
    const agent = this.agentOf(run.agent);
    // A question asked in text is answered in text: the chosen option's letter and label.
    const typed = card.kind === "ask" && agent.asksInText;
    const onScreen = !typed && (card.kind === "ask" || card.kind === "permission" || card.kind === "screen");
    if (a.option !== undefined && typed) {
      await this.d.sessions.sendText(run.session, `${String.fromCharCode(65 + a.option)}) ${label}`, this.agentOf(run.agent).typing);
    } else if (a.option !== undefined && onScreen) {
      await this.d.sessions.sendKeys(run.session, agent.selectKeys(a.option));
    } else if (a.text) {
      if (onScreen) await this.d.sessions.sendKeys(run.session, agent.cancelKeys());
      await this.d.sessions.sendText(run.session, a.text, this.agentOf(run.agent).typing);
    } else if (onScreen) {
      return;
    }
    close();
    this.idleSince.delete(run.id);
    this.setStatus(run, "working");
  }

  /**
   * The owner chose to retry a failed run. A failed planner plans again: nothing is built from an
   * issue whose plan the owner has not answered. A role on a merged pull request or on a schedule
   * runs again as it was; anything else starts on the issue again.
   */
  private async retry(run: Run, note?: string): Promise<void> {
    const place = this.placeOfRun(run);
    if (this.onProject(run) || place === "after-merge") {
      const role = this.d.roles().find((r) => r.name === run.role);
      if (!role) throw new Error(`the ${run.role} role is gone`);
      // A run on the base branch's red commit starts again as it was: its own branch, its own issue.
      if (run.issue.startsWith(BASE_FIX)) {
        await this.launch({ id: run.issue, title: run.title, body: "", url: run.url, labels: [] }, role.name, "retry", { branch: run.branch, ...(run.pr ? { pr: run.pr } : {}) }, note);
        return;
      }
      await this.launch(this.onProject(run) ? scheduledIssue(role) : await this.issueOf(run), role.name, "retry", { branch: this.d.baseBranch, ...(run.pr ? { pr: run.pr } : {}) }, note);
      return;
    }
    const issue = await this.d.tracker.issue(run.issue);
    if (!issue) throw new Error(`${issueRef(run.issue)} was not found`);
    await (place === "plan" ? this.plan(issue, "retry", note) : this.start(issue, "retry", note));
  }

  /**
   * The owner answered a blocked card about a pull request whose run has ended, asking for it to be
   * fixed (a ci-fixer that already ran today is no reason to refuse: the owner asked). A builder
   * starts on the pull request's branch, told what the card said; a pull request merged or closed
   * meanwhile starts nothing, and a run already on it is a refusal that keeps the card.
   */
  private async answerBroken(card: Card, run: Run, asked: string, typed: boolean, by: string, close: (as: string) => void): Promise<void> {
    const pr = run.pr!;
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    if (!state) throw new Error(`pull request #${pr} was not touched: the code host did not answer`);
    if (state.state !== "open") {
      this.event(run, by, "blocked.moot", `the answer to pull request #${pr}'s card was not acted on: it is ${state.state}`.slice(0, 300));
      return close(`pull request #${pr} is ${state.state}`);
    }
    const busy = this.d.db.liveRuns(this.d.project).find((r) => r.pr === pr || r.issue === run.issue);
    if (busy) throw new Error(`pull request #${pr} was not touched: a ${busy.role} run is working on it`);
    const builderRole = this.roleAt("build");
    if (!builderRole) throw new Error("no role builds: give one role on: build, or turn it on");
    const note = `The owner read this card about pull request #${pr} and asked for it to be fixed here: ${card.question}${typed ? `\n\nThe owner answered: ${asked}` : ""}\n\nThe pull request is already open on this branch. Look at what is wrong with it (\`gh pr view ${pr} --comments\`, \`gh pr checks ${pr}\`), fix it, push, wait for the checks, then end with READY PR ${pr}.`;
    const builder = await this.launch(await this.issueOf(run), builderRole.name, by, { branch: run.branch, pr, note });
    this.event(run, by, "blocked.fix", `pull request #${pr} goes to a builder: ${firstLine(card.question)} · run ${builder.id}`.slice(0, 300));
    close("sent to a builder");
  }

  /**
   * The owner answered a blocked card of a run that has ended with no pull request (a choice triage
   * wrote, or words): the run starts again as `retry` starts it, with the card and the answer in its
   * prompt, a `blocked.again` event. A run already on the issue is a refusal that keeps the card.
   */
  private async answerEnded(card: Card, run: Run, asked: string, by: string, close: (as: string) => void): Promise<void> {
    const busy = this.d.db.liveRuns(this.d.project).find((r) => r.issue === run.issue);
    if (busy) throw new Error(`${issueRef(run.issue)} was not started again: a ${busy.role} run is working on it`);
    const note = `The last ${run.role} run on this issue ended blocked: ${card.question}\n\nThe owner read that and answered: ${asked}\n\nStart from the owner's answer.`;
    await this.retry(run, note);
    this.event(run, by, "blocked.again", `${issueRef(run.issue)} starts again with the owner's answer: ${firstLine(asked)}`.slice(0, 300));
    close(`started again: ${asked}`.slice(0, 200));
  }

  /**
   * The changes the last round of review asked for on a pull request, in the words the first round's
   * builder is given: each reader that asked since the last builder pushed, with its reason and findings.
   */
  private lastFindings(pr: number): string[] {
    const runs = this.d.db.prRuns(this.d.project, pr);
    let from = 0;
    runs.forEach((r, i) => {
      if (this.placeOfRun(r) === "build") from = i + 1;
    });
    // The reader that handed the pull request over with changes left ends `ready`: its last message says what it asked.
    return runs.slice(from).flatMap((r) => {
      const v = this.placeOfRun(r) === "after-build" ? classifyReview(r.last_message ?? "") : null;
      return v?.kind === "changes" ? [`The ${r.role} role read pull request #${pr} and asks for changes: ${v.reason}\n\nIts findings:\n\n${(r.last_message ?? "").trim()}`] : [];
    });
  }

  /**
   * The owner answered a hand-over's report card (`REPORT_CHOICES`, or words: `parseReportAnswer`).
   * `back` starts a builder on the pull request's branch, with the owner's words as its note;
   * `reread` has the after-build roles read the pull request as it is now (a new round, so what they
   * said before no longer counts); `merge` is the owner's merge (`mergeByOwner`), queued until the
   * pull request is up to date and green. Both in that order when asked. A pull request merged or
   * closed meanwhile closes the card and starts nothing. A refusal throws and the card stays open,
   * unless something was done already. The card closes with what was done as its label; a merge
   * that is queued or updating leaves it open instead, folded under queued like the Merge page's
   * click, so the card is back if that merge does not go through.
   */
  private async answerReport(card: Card, run: Run, asked: string, typed: boolean, by: string, close: (as: string) => void): Promise<void> {
    const pr = run.pr!;
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    if (!state) throw new Error(`pull request #${pr} was not touched: the code host did not answer`);
    if (state.state !== "open") {
      this.event(run, by, "report.moot", `the answer to pull request #${pr}'s report was not acted on: it is ${state.state}${typed ? ` (${firstLine(asked)})` : ""}`.slice(0, 300));
      return this.closeReport(run, state.state);
    }
    const actions = parseReportAnswer(asked);
    // Nothing is started before every refusal that can be told is known.
    if (actions.some((x) => x !== "merge")) {
      const busy = this.d.db.liveRuns(this.d.project).find((r) => r.pr === pr || r.issue === run.issue);
      if (busy) throw new Error(`pull request #${pr} was not touched: a ${busy.role} run is working on it`);
    }
    const builderRole = actions.includes("back") ? this.roleAt("build") : null;
    if (actions.includes("back") && !builderRole) throw new Error("no role builds: give one role on: build, or turn it on");
    const readers = actions.includes("reread") ? rolesAt(this.d.roles(), "after-build", this.d.settings().off) : [];
    if (actions.includes("reread") && !readers.length) throw new Error("no role reads pull requests: give one role on: after-build, or turn it on");
    if (actions.includes("merge")) {
      const refused = mergeRefused(state, await this.ownerNoChecks(state));
      if (refused && refused !== CONFLICTS && refused !== "its checks are pending") throw new Error(`pull request #${pr} was not merged: ${refused}`);
    }

    const done: string[] = [];
    // A merge that goes in closes the card with the rest of the pull request's (`mergedByOwner`). One queued stays open, folded under
    // `queued` (`syncQueued`), so it is the owner's question again if the merge does not go through.
    let waiting = false;
    let merged = false;
    try {
      for (const action of actions) {
        if (action === "back") {
          const findings = this.lastFindings(pr);
          const note = [
            ...findings,
            typed
              ? `The owner read pull request #${pr}'s report and answered: ${asked}\n\nThe pull request is already open on this branch, and its review is on it (\`gh pr view ${pr} --comments\`). Do what the owner asks, push, wait for the checks, then end with READY PR ${pr}.`
              : `The owner sent pull request #${pr} back to a builder from its report card. It is already open on this branch, and its review is on it (\`gh pr view ${pr} --comments\`). ${findings.length ? "Fix what the review asks" : "Read it, fix what is wrong"}, push, wait for the checks, then end with READY PR ${pr}.`,
          ].join("\n\n");
          const builder = await this.launch(await this.issueOf(run), builderRole!.name, by, { branch: run.branch, pr, note });
          this.event(run, by, "report.back", `pull request #${pr} goes back to a builder${typed ? `: ${firstLine(asked)}` : ""} · run ${builder.id}`.slice(0, 300));
          done.push("sent back to a builder");
        } else if (action === "reread") {
          // A new round, written before the readers start so that only they count towards the verdict.
          this.event(run, by, "merge.reread", `pull request #${pr} is read again: the owner asked for it`);
          if (!(await this.startReaders(run, pr, readers, "the owner asked"))) throw new Error(`pull request #${pr} was not read again: no reader started`);
          done.push("read again");
        } else {
          merged = (await this.mergeByOwner(pr)) === "merged";
          waiting = !merged;
          done.push(merged ? "merged" : "merge queued");
        }
      }
    } catch (e) {
      if (done.length) close(done.join(", then "));
      throw e;
    }
    if (merged) return;
    if (!waiting) return close(done.join(", then "));
    // Folded, not closed: the answer is written here, and the card is back (`card.back`) if the queued merge fails.
    this.event(run, by, "answer", `report: ${done.join(", then ")}; the card waits under queued`.slice(0, 300));
    this.d.changed();
  }

  /**
   * The owner snoozes an open card: it leaves the inbox, the counts and the phone for `SNOOZE_MS`,
   * then comes back as new (the monitor wakes it: `card.woke`, the notifiers told again). Its run
   * stays as it is: one waiting on the card keeps waiting. Triage's learning never counts a snooze.
   */
  snooze(cardId: number, by = "owner", now = Date.now()): void {
    const card = this.d.db.getCard(cardId);
    if (!card || card.status !== "open" || (card.snoozed_until ?? 0) > now) return;
    const until = now + SNOOZE_MS;
    this.d.db.snoozeCard(card.id, until);
    this.d.db.addEvent(card.project, card.run_id, by, "card.snoozed", `${card.kind}: back at ${clockOf(until)}: ${card.question}`.slice(0, 200));
    this.d.changed();
  }

  /** The snoozed cards whose time has come, each back as new: an event, the notifiers told again. */
  private wakeSnoozed(now: number): void {
    for (const card of this.d.db.wakeSnoozed(this.d.project, now)) {
      const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
      this.d.db.addEvent(card.project, card.run_id, "shogun", "card.woke", `${card.kind}: back from its snooze: ${card.question}`.slice(0, 200));
      for (const n of this.d.notifiers) void n.cardOpened(card, run).catch((e) => this.d.db.addEvent(card.project, card.run_id, n.kind, "notify.warn", `the ${card.kind} card was not sent: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
      this.d.changed();
    }
  }

  dismiss(cardId: number, by = "owner"): void {
    const card = this.d.db.getCard(cardId);
    if (!card || card.status !== "open") return;
    // The blockers of a dismissed question are not asked about again while they stay missing.
    const asked = this.blockersAsked(card);
    if (asked) this.d.db.setSetting(`${this.d.project}:${ASKED}`, JSON.stringify({ seen: asked.seen, dismissed: [...new Set([...(asked.dismissed ?? []), ...blockersIn(asked.asked ?? {})])] }));
    this.d.db.closeCard(card.id, "dismissed", null);
    this.d.db.addEvent(card.project, card.run_id, by, "card.dismissed", card.question.slice(0, 200));
    this.d.changed();
  }

  /**
   * The owner's words to a live run. While its session is still `starting` they are held and typed
   * right after the session takes the role's prompt (`typeHeldReplies`): typed earlier, an agent
   * still booting does not read them until its first turn is over.
   */
  async reply(runId: string, text: string, by = "owner"): Promise<void> {
    const run = this.live(runId);
    if (run.status === "starting") {
      this.heldReplies.set(run.id, [...(this.heldReplies.get(run.id) ?? []), { text, by }]);
      this.event(run, by, "reply.held", `${firstLine(text)} (typed once the session has its prompt)`);
      return;
    }
    await this.typeReply(run, text, by);
  }

  /** The replies held while the run started, typed in order: on its first signal after the session started. */
  private async typeHeldReplies(runId: string): Promise<void> {
    const held = this.heldReplies.get(runId);
    if (!held) return;
    this.heldReplies.delete(runId);
    for (const { text, by } of held) {
      const run = this.d.db.getRun(runId);
      if (!run || !LIVE.includes(run.status)) return;
      await this.typeReply(run, text, by).catch((e: Error) => this.event(run, "shogun", "run.warn", `the held reply was not typed: ${e.message}`.slice(0, 300)));
    }
  }

  private async typeReply(run: Run, text: string, by: string): Promise<void> {
    await this.d.sessions.sendText(run.session, text, this.agentOf(run.agent).typing);
    this.event(run, by, "reply", firstLine(text));
    this.idleSince.delete(run.id);
    // The run panel's reply resumes a blocked run too: its card goes with it, but one asking for a secret, which is still the owner's to give.
    this.closeCards(run, ["idle", "blocked"], "answered", "(replied in the run)", (c) => c.kind === "blocked" && c.choices.some((x) => x.label === GRANT));
    if (run.status === "idle") this.setStatus(run, "working");
  }

  async keys(runId: string, keys: string[], by = "owner"): Promise<void> {
    const run = this.live(runId);
    await this.d.sessions.sendKeys(run.session, keys);
    this.event(run, by, "keys", keys.join(" "));
  }

  async stop(runId: string, by = "owner", outcome = `stopped by ${by}`): Promise<void> {
    const run = this.live(runId);
    this.setStatus(run, "stopped", { outcome });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission", "stuck"], "dismissed", "the run was stopped");
    this.event(run, by, "run.stop", `${issueRef(run.issue)} stopped`);
    if (!this.onProject(run)) await this.track(run, this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} was stopped.`), `released ${issueRef(run.issue)}: the run was stopped`);
    for (const m of [this.lastTool, this.idleSince, this.background, this.nudges, this.apiErrors, this.limited, this.heldReplies]) m.delete(run.id);
    await this.tidy(run);
  }

  // ---- the owner's merge ----

  /** Every pull request handed to the owner and neither merged nor closed, oldest first, each as the code host has it now. */
  async mergeQueue(): Promise<MergeItem[]> {
    const groups = this.handedOver();
    // A builder at work on it holds the button; a ci-fixer or a reader only holds the merge until it is done.
    const working = new Set(this.d.db.liveRuns(this.d.project).filter((r) => !this.waitsOn(r)).map((r) => r.pr).filter((pr) => pr != null));
    const queued = this.ownerMerges();
    const doing = new Map(this.mergeLineView().map((x) => [x.pr, x.text]));
    const { merge } = this.d.settings();
    // Only what auto-merge would say of them needs the submodules; unread, none is named.
    const submodules = merge.auto && groups.size ? ((await this.submodulePaths()) ?? []) : [];
    const hold = this.deployHold();
    return Promise.all(
      [...groups.values()].map(async (group) => {
        const run = group.at(-1)!;
        const pr = await this.d.codeHost.pr(run.pr!).catch(() => null);
        const verdict = this.placeOfRun(run) === "after-build" ? this.verdict(run.pr!) : { verdict: "none" as const, reason: null };
        const changed = pr && verdict.verdict === "ok" && !verdict.reread ? this.changedSince(run, pr) : null;
        // The base merged in by an update that touched none of its files: the review holds on the new head.
        const updated = verdict.verdict === "ok" && !verdict.reread && !changed && this.d.db.latestEvent(run.id, ["merge.updated"]) ? this.d.baseBranch : null;
        const review = { ...verdict, updated, changed };
        // Checks still running are no reason to leave it to the owner: it merges once they pass, and the line says so.
        const kept = pr && review.verdict === "ok" && !review.reread ? keptForOwner(pr.checks === "pending" ? { ...pr, checks: "green" } : pr, run.head, this.setupSaid(run.pr!), changed, undefined, this.allowSetup(), submodules) : null;
        const auto = run.reverts
          ? REVERT_AUTO
          : !merge.auto
            ? "auto-merge is off"
            : review.verdict === "changes"
              ? "auto-merge takes only what a reviewer passed: a reviewer asks for changes"
              : review.verdict !== "ok"
                ? "auto-merge takes only what a reviewer passed"
                : review.reread
                  ? "auto-merge merges it once the review that reads it again passes"
                  : kept
                    ? `auto-merge leaves it to you: ${kept}`
                    : !pr
                      ? "auto-merge waits: the code host did not answer"
                      : hold
                        ? `auto-merge waits: ${hold}`
                      : this.d.db.liveRuns(this.d.project).some((r) => r.pr === run.pr || r.issue === run.issue)
                        ? "auto-merge merges it once the run on it is done"
                        : pr.checks === "pending"
                          ? "auto-merge merges it once its checks pass"
                          : "auto-merge takes it back on its next look";
        const noChecks = pr ? await this.ownerNoChecks(pr) : null;
        const why = pr && mergeRefused(pr, noChecks);
        // What is not up to date or green yet is queued by the click, not refused.
        const refused = working.has(run.pr!) ? "a run is working on it" : !pr ? "the code host did not answer" : why === CONFLICTS || why === "its checks are pending" ? null : why;
        const isQueued = queued.has(run.pr!);
        // The review's chip says it is read again; the line does not say it twice.
        const now = review.reread && doing.get(run.pr!) === REREAD ? null : (doing.get(run.pr!) ?? null);
        return { issue: run.issue, title: run.title, url: run.url, run: run.id, role: run.role, pr: run.pr!, prUrl: pr?.url ?? null, review, checks: pr?.checks ?? null, mergeable: pr?.mergeable ?? null, held: pr?.held ?? false, draft: pr?.draft ?? false, reverts: run.reverts ?? null, auto, noChecks, refused, doing: isQueued ? `${now ? `${now} · ` : ""}${QUEUED}` : now, queued: isQueued, files: pr?.files?.length ?? null, at: run.ended_at ?? run.started_at };
      }),
    );
  }

  /**
   * The owner pressed merge: the daemon merges the pull request through the code host when it is
   * green and has no conflicts, and closes its runs' cards as an auto-merge does. One behind its base
   * is updated with it first (`updating`); one whose checks still run, that conflicts (a ci-fixer
   * resolves it at once) or that a ci-fixer or a reader is at work on waits (`queued`): both merge
   * as soon as they are up to date and green, from the monitor's pass. Throws with the reason when
   * it does none of these.
   */
  async mergeByOwner(pr: number): Promise<"merged" | "updating" | "queued"> {
    const group = this.handedOver().get(pr);
    if (!group) throw new Error(`pull request #${pr} is not waiting for you`);
    const run = group.at(-1)!;
    const working = this.d.db.liveRuns(this.d.project).filter((r) => r.pr === pr);
    if (working.some((r) => !this.waitsOn(r))) throw new Error(`pull request #${pr} was not merged: a run is working on it`);
    if (this.ownerMerges().has(pr)) return "queued";
    if (this.rereads().has(pr)) return this.queueForOwner(run, "it is read again first");
    const state = await this.d.codeHost.pr(pr).catch(() => null);
    if (!state) throw new Error(`pull request #${pr} was not merged: the code host did not answer`);
    const refused = mergeRefused(state, await this.ownerNoChecks(state));
    const pending = state.state === "open" && state.checks === "pending";
    const conflict = refused === CONFLICTS || (pending && state.mergeable === false);
    if (refused && !pending && !conflict) {
      this.event(run, "owner", "merge.refused", `pull request #${pr} was not merged: ${refused}`);
      throw new Error(`pull request #${pr} was not merged: ${refused}`);
    }
    const base = this.d.baseBranch;
    if (working.length || conflict || pending) {
      if (conflict && !working.length && !(await this.resolveForOwner(run, state))) {
        this.event(run, "owner", "merge.refused", `pull request #${pr} was not merged: ${CONFLICTS}, and no ci-fixer can resolve it now`);
        throw new Error(`pull request #${pr} was not merged: ${CONFLICTS}, and no ci-fixer can resolve it now`);
      }
      return this.queueForOwner(run, working.length ? "a run is working on it" : conflict ? `it conflicts with ${base}: the ci-fixer is at work` : "its checks are running");
    }
    const behind = await this.d.codeHost.behind(pr, state.head).catch(() => null);
    if (behind === null) throw new Error(`pull request #${pr} was not merged: it could not be told whether it is up to date with ${base}`);
    if (behind) return this.updateForOwner(run, state, "owner");
    const { method } = this.d.settings().merge;
    try {
      await this.undraft(run, state, "owner");
      await this.d.codeHost.merge(pr, method, state.head);
    } catch (e) {
      const reason = (e as Error).message;
      this.event(run, "owner", "merge.failed", `pull request #${pr} was not merged: ${reason}`);
      throw new Error(`pull request #${pr} was not merged: ${reason}`);
    }
    await this.mergedByOwner(group, pr, method);
    return "merged";
  }

  /** An idle run whose last outcome handed this pull request back holds no queued merge; its hand-over is finished, not skipped (`ownerUpdatesPass`). */
  private handedBack(run: Run, pr: number): boolean {
    if (run.status !== "idle") return false;
    const last = this.d.db.runEventsOf(run.id, ["turn.end"], 1000).find((e) => /^(?:READY PR \d+|BLOCKED:|DONE:)/.test(e.summary));
    return last?.summary === `READY PR ${pr}`;
  }

  /** A run the owner's merge waits for rather than refuses: a ci-fixer, or a role reading the pull request. */
  private waitsOn(run: Run): boolean {
    const place = this.placeOfRun(run);
    return place === "red" || place === "after-build";
  }

  /** The owner's merges waiting to be up to date and green: what each waits on (see `OWNER_MERGE`), by pull request. */
  private ownerMerges(): Map<number, string> {
    const prefix = `${this.d.project}:${OWNER_MERGE}`;
    return new Map(this.d.db.settingsLike(prefix).map((s) => [Number(s.key.slice(prefix.length)), s.value]));
  }

  /**
   * A merge card is no question once the owner clicked merge: while the merge is queued (`ownerMerges`) the cards of
   * its pull request are folded (`Db.queueReports`, `card.queued`), out of every count; once the queued merge is
   * refused or dropped they are back as a question (`card.back`). A merged or closed one is closed by its follow.
   */
  private async syncQueued(): Promise<void> {
    const queued = this.ownerMerges();
    for (const [pr, group] of this.handedOver()) {
      const ids = group.map((r) => r.id);
      const run = group.at(-1)!;
      if (queued.has(pr)) {
        if (this.d.db.queueReports(ids, true).length) {
          this.event(run, "shogun", "card.queued", `pull request #${pr} merges once it is up to date and green: its card waits under queued`);
          this.d.changed();
        }
      } else if (this.d.db.reportCards(ids).some((card) => card.snoozed_until === MERGE_QUEUED)) {
        const state = await this.d.codeHost.pr(pr).catch(() => null);
        if (state?.state === "open" && state.checks !== "pending") this.refreshReports(group, state);
        if (this.d.db.queueReports(ids, false).length) {
          this.event(run, "shogun", "card.back", `pull request #${pr}'s queued merge did not go through: its card is back`);
          this.d.changed();
        }
      }
    }
  }

  /** The owner's merge waits, without an update in flight, for green or for the run at work on it. */
  private async queueForOwner(run: Run, why: string): Promise<"queued"> {
    this.d.db.setSetting(`${this.d.project}:${OWNER_MERGE}${run.pr}`, "");
    const reading = this.rereads().has(run.pr!) || this.d.db.liveRuns(this.d.project).some((r) => r.pr === run.pr && this.placeOfRun(r) === "after-build");
    if (reading) this.d.db.setSetting(`${this.d.project}:${OWNER_REREAD}${run.pr}`, "1");
    else this.d.db.deleteSetting(`${this.d.project}:${OWNER_REREAD}${run.pr}`);
    this.event(run, "owner", "merge.queued", `pull request #${run.pr} waits to merge: ${why}; ${QUEUED}`);
    await this.syncQueued();
    this.d.changed();
    return "queued";
  }

  /**
   * Brings the base into a pull request the owner asked to merge, which merges once its checks pass
   * on the update; one that conflicts goes to a ci-fixer and waits for it. Throws with the reason when
   * the code host refuses otherwise.
   */
  private async updateForOwner(run: Run, state: PrState, by: string): Promise<"updating" | "queued"> {
    const pr = state.number;
    const base = this.d.baseBranch;
    const key = `${this.d.project}:${OWNER_MERGE}${pr}`;
    try {
      await this.d.codeHost.updateBranch(pr, state.head);
    } catch (e) {
      const conflict = /conflict/i.test((e as Error).message);
      if (conflict && (await this.resolveForOwner(run, { ...state, mergeable: false }))) return this.queueForOwner(run, `it conflicts with ${base}: the ci-fixer is at work`);
      const reason = conflict ? CONFLICTS : (e as Error).message;
      this.d.db.deleteSetting(key);
      this.event(run, by, "merge.failed", `pull request #${pr} was not merged: it is behind ${base}, and updating its branch failed: ${reason}`);
      await this.syncQueued();
      this.d.changed();
      throw new Error(`pull request #${pr} was not merged: it is behind ${base}, and updating its branch failed: ${reason}`);
    }
    this.d.db.setSetting(key, state.head);
    this.d.db.deleteSetting(`${this.d.project}:${OWNER_REREAD}${pr}`);
    this.event(run, by, "merge.update", `pull request #${pr} is behind ${base}: its branch is updated with ${base}, a merge, no force-push, and it merges once its checks pass on the update`);
    await this.syncQueued();
    this.d.changed();
    return "updating";
  }

  /**
   * The owner's merges of pull requests not up to date and green yet, one at a time: each waits for
   * the ci-fixer or the reader at work on it, is updated when its base moved, goes to a ci-fixer when
   * it conflicts, and merges once its checks pass. One whose checks fail goes to a ci-fixer, as a red
   * pull request does, and is not merged; one a builder takes up again is not either.
   */
  private async ownerUpdates(): Promise<void> {
    try {
      await this.ownerUpdatesPass();
    } finally {
      await this.syncQueued();
    }
  }

  private async ownerUpdatesPass(): Promise<void> {
    const handed = this.handedOver();
    const base = this.d.baseBranch;
    for (const [pr, from] of this.ownerMerges()) {
      const key = `${this.d.project}:${OWNER_MERGE}${pr}`;
      const group = handed.get(pr);
      if (!group) {
        this.d.db.deleteSetting(key);
        continue;
      }
      const run = group.at(-1)!;
      const onPr = () => this.d.db.liveRuns(this.d.project).filter((r) => r.pr === pr);
      let working = onPr();
      // A fixer that ended ready and idles on the owner finishes its hand-over once the pull request is green: the readers read what it pushed before the merge.
      if (working.some((r) => this.handedBack(r, pr))) {
        const now = await this.d.codeHost.pr(pr).catch(() => null);
        if (now?.state === "open" && now.mergeable !== false && (now.checks === "green" || now.checks === "none")) {
          for (const r of working) if (this.handedBack(r, pr)) await this.verify(r, pr);
          working = onPr();
        }
      }
      if (working.some((r) => !this.waitsOn(r))) {
        this.d.db.deleteSetting(key);
        this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: a ${working.find((r) => !this.waitsOn(r))!.role} took it up while it waited`);
        this.d.changed();
        continue;
      }
      if (working.length || this.rereads().has(pr)) continue;
      // A merge queued while a re-read was still at work goes in only if that re-read passed it; otherwise the card is the owner's question again.
      // One queued after the verdict was in goes in once green, as the owner's click does.
      const { after } = this.roundOf(pr);
      // The re-read is on the run the round started at, a reviewer, a ci-fixer whose push was not read again or a builder that was handed over unreviewed.
      const held = this.d.db.setting(`${this.d.project}:${OWNER_REREAD}${pr}`) != null;
      const read = held && after && this.d.db.latestEvent(after.id, ["merge.reread"]) != null ? this.verdict(pr) : null;
      if (read && read.verdict !== "ok") {
        this.d.db.deleteSetting(key);
        this.d.db.deleteSetting(`${this.d.project}:${OWNER_REREAD}${pr}`);
        this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: the re-review ${read.verdict === "changes" ? `asks for changes: ${read.reason ?? "no reason given"}` : "did not pass it"}`);
        this.d.changed();
        continue;
      }
      const state = await this.d.codeHost.pr(pr).catch(() => null);
      if (!state) continue;
      // Merged or closed elsewhere: its follow records it and closes its card; the key goes once it is no longer handed over.
      if (state.state !== "open") continue;
      // The code host makes the merge commit a moment after it is asked.
      if (from && from !== UPDATED) {
        if (state.head === from) continue;
        this.d.db.setSetting(key, UPDATED);
      }
      const updated = from !== "";
      if (state.mergeable === false) {
        if (await this.resolveForOwner(run, state)) continue;
        this.d.db.deleteSetting(key);
        this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: it conflicts with ${base}, and no ci-fixer resolves it`);
        this.d.changed();
        await this.mend(run, state);
        continue;
      }
      if (state.checks === "pending") continue;
      if (state.checks === "red") {
        this.d.db.deleteSetting(key);
        this.event(run, "shogun", "merge.red", `pull request #${pr} was not merged: its checks fail${updated ? ` once updated with ${base}` : ""}; it goes to the ci-fixer`);
        this.d.changed();
        await this.mend(run, state);
        continue;
      }
      const noChecks = await this.ownerNoChecks(state);
      if (state.checks === "none" && !noChecks) continue;
      const refused = mergeRefused(state, noChecks);
      if (refused) {
        this.d.db.deleteSetting(key);
        this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: ${refused}`);
        this.d.changed();
        continue;
      }
      const behind = await this.d.codeHost.behind(pr, state.head).catch(() => null);
      // The base moved again: updated again. Or it could not be told: asked again on the next pass.
      if (behind !== false) {
        if (behind) await this.updateForOwner(run, state, "shogun").catch(() => {});
        continue;
      }
      this.d.db.deleteSetting(key);
      this.d.changed();
      const { method } = this.d.settings().merge;
      try {
        await this.undraft(run, state, "shogun");
        await this.d.codeHost.merge(pr, method, state.head);
      } catch (e) {
        this.event(run, "shogun", "merge.failed", `pull request #${pr} was not merged: ${(e as Error).message}`);
        continue;
      }
      await this.mergedByOwner(group, pr, method, updated ? `, once its checks passed on the update with ${base}` : ", once it was up to date and green");
    }
  }

  /** The owner's merge went through: its runs' cards close as an auto-merge's do, and the issue is done. */
  private async mergedByOwner(group: Run[], pr: number, method: MergeMethod, after = ""): Promise<void> {
    const run = group.at(-1)!;
    const now = Date.now();
    // A merge card folded while it was checked or queued is closed with the rest.
    this.d.db.queueReports(group.map((r) => r.id), false);
    this.d.db.holdReports(group.map((r) => r.id), false);
    for (const r of group) {
      this.d.db.updateRun(r.id, { merged_at: now });
      this.closeCards(r, ["idle", "blocked", "screen", "ask", "permission", "report", "failed"], "answered", "merged by the owner");
    }
    this.event(run, "owner", "pr.merged", `${run.reverts ? `revert of #${run.reverts}, ` : ""}pull request #${pr} merged (${method}) by the owner, green, no conflicts${after}`);
    await this.trackMerged(run, pr, `Pull request #${pr} was merged from shogun-flow's board by the owner.`);
    this.d.changed();
  }

  /**
   * With `merge.auto` on, a pull request handed to the owner is merged by the daemon once nothing is
   * left to decide on its current head: the reviewers passed it and no re-read is pending, its checks
   * are green, the code host says it merges cleanly, and `keptForOwner` names nothing (no setup file
   * outside `merge.allowSetup`, no submodule move, no hold label, nothing pushed since the review). Never a
   * revert, nor the base's own fix (no reviewer reads it), nor one a run, the owner's queued merge or a
   * re-read is at. A pull request handed over with changes still asked, or never reviewed, stays the owner's
   * until a review passes it: a ci-fixer's push is read again (`verify`), and the owner's "read it again" too.
   * The hold label is the owner's pin. True when it merged.
   */
  private async takeBack(group: Run[], run: Run, state: PrState): Promise<boolean> {
    const pr = state.number;
    const { merge } = this.d.settings();
    if (!merge.auto || run.reverts || this.onProject(run) || !(this.d.live?.() ?? true)) return false;
    if (this.ownerMerges().has(pr) || this.rereads().has(pr) || this.d.db.liveRuns(this.d.project).some((r) => r.pr === pr || r.issue === run.issue)) return false;
    // One merge at a time per project, as the merge line does: never while a pull request is landing or
    // waits in the line (it merges first, on checks that ran against the base before this one joins it).
    if (this.landing !== null || this.mergeLine().length > 0) return false;
    // Nor on top of a release whose check failed after it went live (`deployHold`): it stays handed over meanwhile.
    if (this.deployHold()) return false;
    const review = this.verdict(pr);
    if (review.verdict !== "ok" || review.reread || state.checks !== "green" || state.mergeable === false) return false;
    // Taken before the first await, so the merge line's `land` queues behind this merge while it is made.
    this.landing = pr;
    try {
      const submodules = await this.submodulePaths();
      if (submodules === null) return false;
      const kept = keptForOwner(state, run.head, this.setupSaid(pr), this.changedSince(run, state), undefined, this.allowSetup(), submodules);
      if (kept) return false;
      // Behind its base, it is updated and read on the update, as the owner's own pull requests are (`keepUp`).
      if ((await this.d.codeHost.behind(pr, state.head).catch(() => null)) !== false) return false;
      try {
        await this.undraft(run, state, "shogun");
        await this.d.codeHost.merge(pr, merge.method, state.head);
      } catch (e) {
        const summary = `pull request #${pr} was not taken back by auto-merge: ${(e as Error).message}`;
        if (this.d.db.latestEvent(run.id, ["merge.failed"])?.summary !== summary) {
          this.event(run, "shogun", "merge.failed", summary);
          this.d.changed();
        }
        return false;
      }
      await this.mergedByAuto(group, pr, merge.method);
      return true;
    } finally {
      this.landing = null;
    }
  }

  /** Auto-merge took a handed-over pull request back and merged it: its runs' cards close as on any merge, and the event says so. */
  private async mergedByAuto(group: Run[], pr: number, method: MergeMethod): Promise<void> {
    const run = group.at(-1)!;
    const now = Date.now();
    this.d.db.queueReports(group.map((r) => r.id), false);
    this.d.db.holdReports(group.map((r) => r.id), false);
    for (const r of group) {
      this.d.db.updateRun(r.id, { merged_at: now });
      this.closeCards(r, ["idle", "blocked", "screen", "ask", "permission", "report", "failed"], "answered", "merged by auto-merge");
    }
    this.event(run, "shogun", "pr.merged", `pull request #${pr} merged (${method}): auto-merge took it back after it was handed over; ${REVIEWED}, green, no conflicts`);
    await this.trackMerged(run, pr, `Pull request #${pr} was merged by shogun-flow (auto-merge took it back after the hand-over).`);
    const left = this.followUpsOf(pr);
    if (left.length) {
      await this.openCard(run, "report", `${issueRef(run.issue)} ${run.title}: pull request #${pr} is merged; ${left.length === 1 ? "a check is" : `${left.length} checks are`} left for you`, {
        detail: followUpDetail(left),
        verifier: true,
      });
    }
    this.d.changed();
  }

  /**
   * The owner reverted a merged pull request: the code host opens a revert pull request, kept under
   * a run of the `revert` role so it lands on Merge for the owner's click (auto-merge and the
   * ci-fixer never take it), and the issue is opened again with a comment. A revert that conflicts
   * is not forced: it throws with the reason and the pull request's address.
   */
  async revert(pr: number): Promise<Run> {
    const merged = this.d.db.prRuns(this.d.project, pr).filter((r) => r.merged_at != null).at(-1);
    if (!merged) throw new Error(`pull request #${pr} was not merged from a run`);
    const open = this.d.db.revertOf(this.d.project, pr);
    if (open != null) throw new Error(`pull request #${pr} is already reverted in #${open}`);
    if (merged.reverts) throw new Error(`pull request #${pr} is a revert: open the original again instead`);
    let made: { number: number; url: string; branch: string };
    try {
      made = await this.d.codeHost.revert(pr);
    } catch (e) {
      const url = (await this.d.codeHost.pr(pr).catch(() => null))?.url;
      const reason = `pull request #${pr} was not reverted: ${(e as Error).message}${url ? `; revert it on the code host: ${url}` : ""}`;
      this.event(merged, "owner", "pr.revert.failed", reason);
      throw new Error(reason);
    }
    const now = Date.now();
    const run: Run = {
      id: randomBytes(4).toString("hex"),
      project: this.d.project,
      issue: merged.issue,
      title: `Revert #${pr}: ${merged.title}`,
      url: merged.url,
      role: REVERT_ROLE,
      role_version: "",
      agent: "owner",
      status: "done",
      stage: null,
      pr: made.number,
      branch: made.branch,
      workdir: "",
      session: "",
      session_id: null,
      resumes: 0,
      resumed_at: null,
      last_message: `Reverts pull request #${pr}, opened from the board by the owner: ${made.url}`,
      outcome: "ready",
      started_at: now,
      ended_at: now,
      last_event_at: now,
      cleaned_at: now,
      merged_at: null,
      pr_closed_at: null,
      head: null,
      tokens_in: 0,
      tokens_out: 0,
      tokens_cache_read: 0,
      tokens_cache_write: 0,
      model: null,
      account: null,
      reverts: pr,
    };
    this.d.db.insertRun(run);
    this.event(merged, "owner", "pr.revert", `pull request #${pr} reverted in #${made.number}: it waits on Merge for your click`);
    this.event(run, "owner", "pr.revert", `opened #${made.number}, the revert of #${pr}`);
    await this.track(run, this.d.tracker.reopen(run.issue, `Pull request #${pr} was reverted from shogun-flow's board by the owner, in #${made.number}. The issue is open again; it is not queued.`), `opened ${issueRef(run.issue)} again: #${pr} reverted in #${made.number}`, "the issue was not opened again", "owner");
    this.d.changed();
    return run;
  }

  /** The runs that handed each open pull request over, by pull request, oldest first. */
  private handedOver(): Map<number, Run[]> {
    const byPr = new Map<number, Run[]>();
    for (const run of this.d.db.followedRuns(this.d.project)) byPr.set(run.pr!, [...(byPr.get(run.pr!) ?? []), run]);
    return byPr;
  }

  /** The pull requests of ended runs that were not handed over, by pull request, leaving out the handed-over ones. */
  private offBoard(handed: Map<number, Run[]>): Map<number, Run[]> {
    const byPr = new Map<number, Run[]>();
    for (const run of this.d.db.unsettledRuns(this.d.project)) if (!handed.has(run.pr!)) byPr.set(run.pr!, [...(byPr.get(run.pr!) ?? []), run]);
    return byPr;
  }

  // ---- the monitor ----

  /**
   * The machine slept: every run mid-turn looks quiet now, though it only waited for the machine.
   * Written down once, the quiet clocks wait out a grace window, and pull requests are read again at once.
   */
  woke(now: number, sleptMs: number): void {
    this.wokeAt = now;
    this.followedAt = 0;
    this.d.db.addEvent(this.d.project, null, "daemon", "machine.slept", `the machine slept ${span(sleptMs)}`);
    this.d.changed();
  }

  /**
   * A handed-over pull request is followed until it is merged or closed; then the code host is not
   * asked again. `group` is every run that handed it over, oldest first: the last one speaks for it.
   * One that was not handed over (its run stopped, say) is only watched for a merge or a close off the board.
   */
  private async follow(group: Run[], handed = true): Promise<void> {
    const run = group.at(-1)!;
    const pr = await this.d.codeHost.pr(run.pr!).catch(() => null);
    if (!pr) return;
    if (pr.state === "open") {
      if (!handed) return;
      this.noteChecks(run, pr);
      // A revert is the owner's: no ci-fixer pushes to it.
      if (run.reverts) {
        this.refreshReports(group, pr);
        return;
      }
      // While its branch is brought up to date, read again or its checks run, the merge card is set aside: nothing to click yet.
      const busy = await this.keepUp(run, pr);
      if (this.d.db.holdReports(group.map((r) => r.id), busy || pr.checks === "pending")) {
        this.event(run, "shogun", busy || pr.checks === "pending" ? "card.held" : "card.back", busy || pr.checks === "pending" ? `pull request #${pr.number} is being checked: its card waits until it can be merged` : pr.checks === "red" ? `pull request #${pr.number}'s checks finished red: its card is back` : pr.mergeable === false ? `pull request #${pr.number} conflicts with its base: its card is back` : `pull request #${pr.number} can be merged again: its card is back`);
        this.d.changed();
      }
      // Reviewed on its current head, green and nothing kept for the owner: auto-merge takes it back.
      if (!busy && pr.checks !== "pending" && (await this.takeBack(group, run, pr))) return;
      if (!busy && pr.checks !== "pending") this.refreshReports(group, pr);
      if (busy) return;
      return this.mend(run, pr);
    }
    if (this.d.db.holdReports(group.map((r) => r.id), false) || this.d.db.queueReports(group.map((r) => r.id), false).length) this.d.changed();
    for (const kept of [KEEP_UP, KEEP_FIX, KEEP_READ]) this.d.db.deleteSetting(`${this.d.project}:${kept}${pr.number}`);
    const now = Date.now();
    // Merged off the board (the owner on the code host, another tool): the issue is done. A merge a run recorded already was said then.
    const known = pr.state === "merged" && this.mergeKnown(pr.number);
    for (const r of group) this.d.db.updateRun(r.id, pr.state === "merged" ? { merged_at: pr.mergedAt ?? now } : { pr_closed_at: now });
    if (pr.state !== "merged") this.event(run, "code-host", "pr.closed", `pull request #${pr.number} closed without merging`);
    else if (!known) {
      this.event(run, "code-host", "pr.merged", `pull request #${pr.number} merged`);
      await this.trackMerged(run, pr.number, `Pull request #${pr.number} was merged outside shogun-flow.`);
    }
    for (const r of group) this.closeReport(r, pr.state);
    this.d.changed();
  }

  /** Read a changed pull request into its existing card once for this head. */
  private refreshReports(group: Run[], pr: PrState): void {
    const role = roleOnCards(this.d.roles(), this.d.settings().off);
    const triage = role && this.agentOf(role.agent ?? null).oneShotLaunch ? role : null;
    for (const card of this.d.db.reportCards(group.map((r) => r.id))) {
      if (!card.report_state) {
        this.d.db.setReportState(card.id, { head: pr.head, checks: pr.checks, mergeable: pr.mergeable });
        continue;
      }
      // The code host says `null` for a conflict state it has not worked out yet, often for a while after a push: that is no change, and no state to keep.
      const known = card.report_state;
      const state: ReportState = { head: pr.head, checks: pr.checks, mergeable: pr.mergeable ?? known.mergeable };
      const changed = (["head", "checks", "mergeable"] as const).filter((key) => (key === "mergeable" && known.mergeable === null ? false : known[key] !== state[key]));
      if (!changed.length) {
        if (known.mergeable === null && state.mergeable !== null) this.d.db.setReportState(card.id, state);
        continue;
      }
      if (card.status !== "open") continue;
      if (triage && !card.reread_heads?.includes(state.head) && this.d.db.pendCard(card.id, true)) {
        this.d.db.setReportState(card.id, state, true);
        const run = this.d.db.getRun(card.run_id!) ?? group.at(-1)!;
        this.event(run, "triage", "triage.again", `report: card ${card.id} read once more, pull request #${pr.number} ${changed.join(", ")} changed`);
        this.d.changed();
        void this.triage(this.d.db.getCard(card.id)!, run, triage).catch((e) => this.event(run, "triage", "triage.failed", `report: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
      } else if (changed.includes("head") && this.d.db.noteStaleReport(card.id, state.head)) {
        this.d.changed();
      }
    }
  }

  /**
   * A pull request waiting for the owner is kept up to date as one in the merge line is: behind its
   * base, its branch is updated with it (a merge, no force-push), and an update that changed a file
   * of its diff is read again when a reviewer passed it; one that conflicts goes to a ci-fixer at
   * once. Only in a live project, and not while a run or the owner's own merge is at it. True when
   * it is being taken care of.
   */
  private async keepUp(run: Run, state: PrState): Promise<boolean> {
    const pr = state.number;
    if (!(this.d.live?.() ?? true) || this.d.db.liveRuns(this.d.project).some((r) => r.pr === pr || r.issue === run.issue)) return false;
    if (this.rereads().has(pr)) return this.reread(run, pr);
    if (this.ownerMerges().has(pr)) return false;
    const base = this.d.baseBranch;
    const key = `${this.d.project}:${KEEP_UP}${pr}`;
    const from = this.d.db.setting(key);
    if (from) {
      // The code host makes the merge commit a moment after it is asked.
      if (state.head === from) return true;
      this.d.db.deleteSetting(key);
      this.d.changed();
      if (state.mergeable !== false && this.verdict(pr).verdict === "ok" && rolesAt(this.d.roles(), "after-build", this.d.settings().off).length) {
        const touched = await this.d.codeHost.touched(pr, from, state.head).catch(() => null);
        if (touched === null || touched.length) {
          const what = touched === null ? "it could not be told which files it changed" : `it changes ${touched.slice(0, 5).join(", ")}${touched.length > 5 ? ", …" : ""}, which the pull request changes too`;
          this.event(run, "shogun", "merge.reread", `pull request #${pr} waits for the owner and was updated with ${base}, and ${what}: it is read again`);
          this.d.db.setSetting(`${this.d.project}:${KEEP_READ}${pr}`, state.head);
          return this.reread(run, pr);
        }
        // The review holds on the updated head, as in the merge line.
        if (run.head === from) {
          this.d.db.updateRun(run.id, { head: state.head });
          run.head = state.head;
        }
      }
      if (state.mergeable !== false) this.event(run, "shogun", "merge.updated", `pull request #${pr} was updated with ${base}${this.verdict(pr).verdict === "ok" ? "; no file it changes moved, so the review still holds" : ""}`);
    }
    if (state.mergeable === false) return this.resolveForOwner(run, state);
    if (state.checks === "pending") return true;
    if (state.checks === "red") return false;
    const behind = await this.d.codeHost.behind(pr, state.head).catch(() => null);
    if (!behind) return false;
    return this.bringUp(run, state);
  }

  /**
   * Updates the branch of a pull request waiting for the owner with its base (a merge, no
   * force-push), noting the head it is updated from (`KEEP_UP`); a conflict goes to a ci-fixer.
   * True when it is being taken care of.
   */
  private async bringUp(run: Run, state: PrState): Promise<boolean> {
    const pr = state.number;
    const base = this.d.baseBranch;
    try {
      await this.d.codeHost.updateBranch(pr, state.head);
    } catch (e) {
      const why = (e as Error).message;
      if (/conflict/i.test(why)) return this.resolveForOwner(run, { ...state, mergeable: false });
      const summary = `pull request #${pr} waits for the owner and is behind ${base}; updating its branch failed: ${why}`;
      if (this.d.db.latestEvent(run.id, ["merge.failed"])?.summary !== summary) this.event(run, "shogun", "merge.failed", summary);
      return false;
    }
    this.d.db.setSetting(`${this.d.project}:${KEEP_UP}${pr}`, state.head);
    this.event(run, "shogun", "merge.update", `pull request #${pr} waits for the owner and is behind ${base}: its branch is updated with ${base}, a merge, no force-push`);
    this.d.changed();
    return true;
  }

  /** Pull requests waiting for the owner whose readers wait for a free place (see `KEEP_READ`). */
  private rereads(): Set<number> {
    const prefix = `${this.d.project}:${KEEP_READ}`;
    return new Set(this.d.db.settingsLike(prefix).map((s) => Number(s.key.slice(prefix.length))));
  }

  /**
   * The after-build roles read again a pull request waiting for the owner that an update touched,
   * under the cap and the machine's guard like any run: without a free place it waits, marked, and
   * the next pass tries again. True while it is read again or waits to be.
   */
  private async reread(run: Run, pr: number): Promise<boolean> {
    const key = `${this.d.project}:${KEEP_READ}${pr}`;
    const roles = rolesAt(this.d.roles(), "after-build", this.d.settings().off);
    if (!roles.length) {
      this.d.db.deleteSetting(key);
      this.d.changed();
      return false;
    }
    // Across a restart, the wait counts from the event that first said it waits.
    const said = this.d.db.latestEvent(run.id, ["merge.reread.place", "review.start"]);
    const since = this.rereadSince.get(pr) ?? (said?.summary === `pull request #${pr} is read again once a place is free` ? said.ts : Date.now());
    this.rereadSince.set(pr, since);
    const starved = Date.now() - since >= REREAD_WAIT_MS;
    if (!this.d.mayStart() && !starved) {
      const summary = `pull request #${pr} is read again once a place is free`;
      if (this.d.db.latestEvent(run.id, ["merge.reread.place"])?.summary !== summary) this.event(run, "shogun", "merge.reread.place", summary);
      return true;
    }
    if (starved && !this.d.mayStart()) this.event(run, "shogun", "merge.reread.place", `pull request #${pr} waited ${Math.round((Date.now() - since) / 60_000)} min for a free place: it is read again now, as a reviewer that follows its builder is`);
    this.rereadSince.delete(pr);
    this.d.db.deleteSetting(key);
    await this.startReaders(run, pr, roles, `updated with ${this.d.baseBranch}`);
    this.d.changed();
    return true;
  }

  /** Starts each of these after-build roles on a pull request, saying every start; how many started. */
  private async startReaders(run: Run, pr: number, roles: Role[], why: string): Promise<number> {
    const issue = await this.issueOf(run);
    let started = 0;
    for (const role of roles) {
      try {
        const reader = await this.launch(issue, role.name, "shogun", { branch: run.branch, pr });
        this.event(run, "shogun", "review.start", `pull request #${pr} goes to ${role.name} (${why}) · run ${reader.id}`);
        started++;
      } catch (e) {
        this.event(run, "shogun", "review.skipped", `${role.name} did not start: ${(e as Error).message}`);
      }
    }
    return started;
  }

  /**
   * A pull request waiting for the owner conflicts with its base: a ci-fixer resolves it at once,
   * whatever the cap, as one in the merge line does, and a reviewer reads what it pushed. One a
   * ci-fixer was already given at this head is not given again (`mend` tells the owner), nor is one
   * in a dry run. False when it was not given to one.
   */
  private async resolveForOwner(run: Run, state: PrState): Promise<boolean> {
    const pr = state.number;
    const fixerRole = this.roleAt("red");
    const key = `${this.d.project}:${KEEP_FIX}${pr}`;
    if (!fixerRole || run.reverts || !(this.d.live?.() ?? true) || this.d.db.setting(key) === state.head) return false;
    if (this.fixing.has(pr) || this.d.db.liveRuns(this.d.project).some((r) => r.issue === run.issue)) return true;
    const base = this.d.baseBranch;
    this.fixing.add(pr);
    try {
      const note = `Pull request #${pr} waits for the owner, but it no longer merges cleanly with ${base}: another pull request merged first. Merge origin/${base} into the branch and resolve the conflicts so that both sides keep working, push, wait for green, then end with READY PR ${pr}. A reviewer reads it again. If a conflict cannot be resolved without the owner, end with BLOCKED: and what you could not resolve.`;
      const fixer = await this.launch(await this.issueOf(run), fixerRole.name, "shogun", { branch: run.branch, pr, note });
      this.d.db.setSetting(key, state.head);
      this.event(fixer, "shogun", FIX_CONFLICT, `pull request #${pr} waits for the owner and conflicts with ${base}: resolve it, then a reviewer reads it again`);
      this.event(run, "shogun", "merge.conflict", `pull request #${pr} waits for the owner and conflicts with ${base}: ${fixerRole.name} resolves it · run ${fixer.id}`);
    } catch (e) {
      // Told once: not tried again at this head, and `mend` says nothing more today.
      this.d.db.setSetting(key, state.head);
      const why = `pull request #${pr} no longer merges cleanly with ${base}, and no ${fixerRole.name} started: ${(e as Error).message}`;
      this.event(run, "shogun", "fix.skipped", why);
      await this.openCard(run, "blocked", why, { detail: state.url });
    } finally {
      this.fixing.delete(pr);
    }
    this.d.changed();
    return true;
  }

  /** When a handed-over pull request's checks turn red or back, so Home can tell one red for hours. */
  private noteChecks(run: Run, pr: PrState): void {
    const red = pr.checks === "red";
    const last = this.d.db.latestEvent(run.id, ["pr.red", "pr.green"]);
    if (red === (last?.type === "pr.red")) return;
    if (red) this.event(run, "code-host", "pr.red", `checks on pull request #${pr.number} turned red`);
    else if (last) this.event(run, "code-host", "pr.green", pr.checks === "green" ? `checks on pull request #${pr.number} are green` : `checks on pull request #${pr.number} are no longer red: they are running again`);
  }

  /** A report whose pull request merged or closed needs nobody: shogun-flow answers it, so it is not a touch. Never the one a merge left for the owner (`leftForOwner`): that one is theirs to close. */
  private closeReport(run: Run, how: "merged" | "closed"): void {
    for (const card of this.d.db.openCards(run.id).filter((c) => c.kind === "report" && !leftForOwner(c))) {
      this.d.db.closeCard(card.id, "answered", how);
      this.event(run, "shogun", "card.closed", `report: pull request #${run.pr} ${how}`);
      this.d.changed();
    }
  }

  /** Closes the open cards of these kinds on an issue, whichever run opened them; true when there was one. */
  private closeIssueCards(issue: string, kinds: CardKind[], why: string): boolean {
    let closed = false;
    for (const card of this.d.db.openCards(undefined, this.d.project).filter((c) => kinds.includes(c.kind))) {
      const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
      if (!run || run.issue !== issue) continue;
      this.closeMoved(run, card, why);
      closed = true;
    }
    return closed;
  }

  /** A card closed because its issue moved on without it: dismissed with the reason, one event. */
  private closeMoved(run: Run, card: Card, why: string): void {
    this.d.db.closeCard(card.id, "dismissed", why);
    this.event(run, "shogun", "card.closed", `${card.kind}: ${why}`);
    this.d.changed();
  }

  /**
   * The cards of runs on the base branch's red commit, once the base is green again: what they asked
   * about is gone, so they close, and such a run still live without a pull request of its own stops.
   */
  private async closeBaseGreen(cards: Card[]): Promise<void> {
    const onBase = cards.flatMap((card) => {
      const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
      return run?.issue.startsWith(BASE_FIX) ? [{ card, run }] : [];
    });
    if (!onBase.length) return;
    const base = await this.baseState();
    if (base?.checks !== "green") return;
    for (const { card, run } of onBase) {
      if (this.d.db.getCard(card.id)?.status !== "open") continue;
      this.closeMoved(run, card, `${this.d.baseBranch} is green again at ${short(base.head)}`);
      const now = this.d.db.getRun(run.id) ?? run;
      if (LIVE.includes(now.status) && now.pr == null) await this.stop(run.id, "shogun");
    }
  }

  /**
   * Cards whose issue moved on without them, closed so the inbox, the phone and the counts agree: a plan
   * card once its issue is queued, being built, has a pull request or is closed; a blocked or failed card
   * once its pull request merged or closed (the run is over with it); any card once its issue is closed,
   * confirmed by the tracker (a live run held on it is stopped: nothing is wanted on a closed issue). A live
   * run with no pull request on an issue the tracker closed is stopped too, card or not; one with a pull
   * request ends with it. The tracker not answering holds nothing. `issues`: the follow's one read of the open issues.
   */
  private async closeMovedOn(issues: () => Promise<Issue[] | null>): Promise<void> {
    this.closeSettledReports();
    const cards = this.d.db.openCards(undefined, this.d.project);
    if (cards.length) await this.closeBaseGreen(cards);
    const working = this.d.db.liveRuns(this.d.project).filter((r) => !this.onProject(r) && r.pr == null);
    if (!cards.length && !working.length) return;
    // Null: unknown, nothing moved on.
    const listed = await issues();
    const open = listed && new Set(listed.map((i) => i.id));
    const ready = listed && cards.some((c) => c.kind === "plan") ? await this.d.tracker.ready().then((r) => new Set(r.map((i) => i.id))).catch(() => null) : null;
    const live = new Set(this.d.db.liveRuns(this.d.project).map((r) => r.issue));
    for (const card of cards) {
      const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
      if (!run || this.onProject(run) || leftForOwner(card) || this.d.db.getCard(card.id)?.status !== "open") continue;
      if (open && !open.has(run.issue) && (await this.d.tracker.issue(run.issue).catch(() => null))?.closed) {
        this.closeMoved(run, card, `${issueRef(run.issue)} is closed`);
        await this.stopOnClosed(run);
        continue;
      }
      if (card.kind === "plan") {
        const pr = this.d.db.issueRuns(this.d.project, run.issue).find((r) => r.pr != null)?.pr;
        const why = ready?.has(run.issue) ? "the issue was queued" : live.has(run.issue) ? "the issue is being built" : pr != null ? `the issue has pull request #${pr}` : null;
        if (why) this.closeMoved(run, card, why);
      } else if ((card.kind === "blocked" || card.kind === "failed") && run.pr != null) {
        const pr = await this.d.codeHost.pr(run.pr).catch(() => null);
        if (pr && pr.state !== "open") await this.settled(run, card, pr);
      }
    }
    for (const run of working) {
      if (!open || open.has(run.issue) || !LIVE.includes(this.d.db.getRun(run.id)?.status ?? run.status)) continue;
      if ((await this.d.tracker.issue(run.issue).catch(() => null))?.closed) await this.stopOnClosed(run);
    }
  }

  /**
   * The owner's own tasks kept in step with the open issues (`taskSync`): a `task` card for each open issue labelled
   * human task, its words again when the issue was edited, and closed once the tracker confirms the issue closed or
   * the label off. One past the list's end, or one the tracker cannot read, keeps its card. No notifier is told and
   * no triage reads one: no agent waits on it.
   */
  private async syncTasks(issues: Issue[], only?: string[]): Promise<void> {
    const { db, project, tracker } = this.d;
    const leftOn = (issue: string): string[] => {
      try {
        return JSON.parse(db.setting(taskLeftKey(project, issue)) ?? "[]") as string[];
      } catch {
        return [];
      }
    };
    const sync = taskSync(issues, db.taskCards(project).filter((c) => !only || only.includes(c.issue ?? "")), leftOn);
    const can = { complete: !!tracker.complete, unlabel: !!tracker.unlabel };
    let moved = false;
    for (const issue of sync.open) {
      const text = taskText(issue, leftOn(issue.id));
      db.openCard({ project, run_id: null, issue: issue.id, kind: "task", ...text, choices: taskChoices(issue, can) });
      db.addEvent(project, null, "shogun", "card", `task: ${firstLine(text.question)}`.slice(0, 300));
      moved = true;
    }
    for (const u of sync.update) {
      db.setCardText(u.card, u.question, u.detail);
      moved = true;
    }
    for (const card of sync.gone) {
      const issue = card.issue ? await tracker.issue(card.issue).catch(() => null) : null;
      const why = !issue ? null : issue.closed ? "the issue is closed" : !isHumanTask(issue.labels) ? `the ${HUMAN_TASK} label is off` : null;
      if (!why) continue;
      db.closeCard(card.id, "dismissed", why);
      db.deleteSetting(taskLeftKey(project, card.issue!));
      db.addEvent(project, null, "shogun", "card.closed", `${issueRef(card.issue!)} is no longer your task: ${why}`);
      moved = true;
    }
    if (moved) this.d.changed();
  }

  /** The tracker's open issues; null when it does not answer. */
  private async openIssues(): Promise<Issue[] | null> {
    try {
      return await this.d.tracker.open();
    } catch {
      return null;
    }
  }

  /** A live run on an issue the tracker closed is stopped, said why: nothing is wanted on a closed issue. */
  private async stopOnClosed(run: Run): Promise<void> {
    if (!LIVE.includes(this.d.db.getRun(run.id)?.status ?? run.status)) return;
    this.event(run, "tracker", "issue.closed", `${issueRef(run.issue)} is closed in the tracker: the run stops`);
    await this.stop(run.id, "shogun");
  }

  /** The pull request of a run held on a blocked or failed card merged or closed without it: the card closes, and the run is over. */
  private async settled(run: Run, card: Card, pr: PrState): Promise<void> {
    const now = Date.now();
    const merged = pr.state === "merged";
    const how = merged ? "merged" : "closed without merging";
    const known = merged && this.mergeKnown(pr.number);
    this.closeMoved(run, card, `pull request #${pr.number} ${how}`);
    this.d.db.updateRun(run.id, merged ? { merged_at: pr.mergedAt ?? now } : { pr_closed_at: now });
    if (!known) this.event(run, "code-host", merged ? "pr.merged" : "pr.closed", `pull request #${pr.number} ${how}`);
    // Merged without the daemon: the issue is done, said once.
    if (merged && !known) await this.trackMerged(run, pr.number, `Pull request #${pr.number} was merged outside shogun-flow.`);
    if (!LIVE.includes(this.d.db.getRun(run.id)?.status ?? run.status)) return;
    this.setStatus(run, "done", { outcome: "ready", pr: pr.number });
    this.closeCards(run, ["idle", "blocked", "screen", "ask", "permission"], "dismissed", "the run finished");
    if (!merged) await this.track(run, this.d.tracker.release(run.issue, `shogun-flow's run ${run.id} is over: pull request #${pr.number} was ${how}.`), `released ${issueRef(run.issue)}: pull request #${pr.number} ${how}`, "release failed");
    this.cleanup(run);
  }

  /** Reports left open on pull requests already recorded as merged or closed, from before they were closed with them. */
  private closeSettledReports(): void {
    for (const card of this.d.db.openCards(undefined, this.d.project).filter((c) => c.kind === "report")) {
      const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
      if (run?.merged_at != null) this.closeReport(run, "merged");
      else if (run?.pr_closed_at != null) this.closeReport(run, "closed");
    }
  }

  /**
   * A handed-over pull request whose checks fail or that no longer merges goes to a ci-fixer, once
   * a day at most: red again within the day is a card, so a check that is broken on the base
   * branch never starts runs in a loop. A dry run starts none and says nothing: the pull request is
   * looked at again once the owner goes live.
   */
  private async mend(run: Run, pr: PrState): Promise<void> {
    const red = pr.checks === "red";
    const conflicting = pr.mergeable === false;
    const fixerRole = this.roleAt("red");
    if (!fixerRole || (!red && !conflicting)) return;
    // Red that is the base branch's: the pull request waits for the base, which gets a fixer of its own; no card. The base's own fix is never held by it.
    if (red && !conflicting && !run.issue.startsWith(BASE_FIX) && (await this.heldByBase(run, pr, true))) return;
    // Waiting for the owner to go live, for a free place or for the machine is silent: the next pass looks again.
    if (!this.d.mayStart()) return;
    if (this.fixing.has(pr.number) || this.d.db.liveRuns(this.d.project).some((r) => r.issue === run.issue)) return;
    const base = this.d.baseBranch;
    const what = !conflicting ? "has failing checks" : red ? `no longer merges cleanly with ${base} and has failing checks` : `no longer merges cleanly with ${base}`;
    const since = Date.now() - FIX_EVERY_MS;
    // A ci-fixer whose session never started did not run: its card already says why.
    // Nor is one that ended on the base's red an attempt of the pull request's, but a second within the day is: the base's word is not taken in a loop.
    const today = this.d.db.prRuns(run.project, pr.number).filter((r) => this.placeOfRun(r) === "red" && r.started_at >= since && !r.outcome?.startsWith(NOT_STARTED));
    const last = today.findLast((r) => r.outcome !== ON_BASE) ?? (today.length > 1 ? today.at(-1) : undefined);
    // Told once per ci-fixer run, and once a day when none could start.
    const type = last ? "pr.broken" : "fix.skipped";
    if (this.d.db.runEvents(run.id).some((e) => e.type === type && e.ts >= (last?.started_at ?? since))) return;
    const tell = async (why: string) => {
      this.event(run, "shogun", type, `pull request #${pr.number} ${what}, ${why}`);
      await this.openCard(run, "blocked", `pull request #${pr.number} ${what}, ${why}`, { detail: pr.url });
    };
    if (last) return tell("and a ci-fixer already ran on it today");
    this.fixing.add(pr.number);
    try {
      const note = `Right now pull request #${pr.number} ${what}.`;
      const issue = await this.issueOf(run);
      // A dispatch may have taken the place while the tracker answered; `launch` holds it from its first line.
      if (!this.d.mayStart()) return;
      const fixer = await this.launch(issue, fixerRole.name, "shogun", { branch: run.branch, pr: pr.number, note });
      this.event(run, "shogun", "fix.start", `pull request #${pr.number} ${what} · run ${fixer.id}`);
    } catch (e) {
      await tell(`and no ci-fixer started: ${(e as Error).message}`);
    } finally {
      this.fixing.delete(pr.number);
    }
  }

  /** What hooks cannot tell: a session that died (it is resumed, up to a limit), one held on a prompt, a turn left idle, checks that finished, a pull request that merged or turned red. */
  /** `now`: the clock a test passes; the monitor loop passes nothing. */
  async monitor(now = Date.now()): Promise<void> {
    // Each step is the loop's progress, and where a pass the watchdog gave up on ends (`passStep`).
    passStep(`${this.d.project}: listing its sessions`);
    const sessions = await this.d.sessions.list();
    if (!this.followedAt) this.closeSettledReports();
    if (now - Number(this.d.db.setting(`${this.d.project}:swept`) ?? 0) >= SWEEP_EVERY_MS) {
      try {
        this.sweep(now);
      } catch (e) {
        this.d.db.addEvent(this.d.project, null, "shogun", "sweep.failed", `the sweep failed: ${(e as Error).message}`);
      }
    }
    for (const run of this.d.db.uncleanedRuns(this.d.project)) if (now - (run.ended_at ?? 0) >= this.cleanupDelay()) await this.tidy(run);
    const first = !this.caughtUp;
    this.caughtUp = true;
    if (first) this.rereadPlans();
    // After a start, and once the verifier can run (its role on, the project live): the follow-up cards left before it could, once each.
    // Before the open cards are read again, so a card that is the verifier's is not triage's first.
    const verifierOn = this.verifier.on() && (this.d.live?.() ?? true);
    if (verifierOn && !this.verifierWasOn) this.verifier.catchUp();
    this.verifierWasOn = verifierOn;
    if (first) await this.reconcileCards().catch((e) => this.d.db.addEvent(this.d.project, null, "shogun", "reconcile.failed", `the open cards were not read again: ${(e as Error).message}`));
    // After a start, and once the CTO is turned on: the project's own open questions it never read.
    const ctoOn = !!this.ctoRole();
    if (ctoOn && !this.ctoWasOn) this.ctoCatchUp();
    this.ctoWasOn = ctoOn;
    // The verifier's line: the checks a merge left, one session at a time, never awaited by the pass.
    apart(() => void this.verifier.pass());
    if (first && this.d.yard) await this.train.reconcile().catch((e) => this.d.db.addEvent(this.d.project, null, "shogun", "train.warn", `the merge train was not read again after the start: ${(e as Error).message}`));
    if (first) void this.housekeep(now).catch((e) => this.d.db.addEvent(this.d.project, null, "shogun", "sweep.failed", `housekeeping failed: ${(e as Error).message}`));
    this.wakeSnoozed(now);
    // Just after a wake a quiet run is one still waking up: no quiet card before the grace window ends.
    const waking = now - this.wokeAt < WAKE_GRACE_MS;
    for (const listed of this.d.db.liveRuns(this.d.project)) {
      if (this.launching.has(listed.id)) continue;
      passStep(`${this.d.project}: the ${listed.role} run on ${issueRef(listed.issue)}`);
      // What the run said while the daemon was away comes before any judgement of it.
      await this.readSpool(listed.id);
      let run = this.d.db.getRun(listed.id);
      if (!run || !LIVE.includes(run.status)) continue;
      if (first && sessions.get(run.session) && !sessions.get(run.session)!.dead) {
        await this.catchUp(run);
        run = this.d.db.getRun(listed.id);
        if (!run || !LIVE.includes(run.status)) continue;
      }
      // A reviewer waiting in the merge line has finished its turn: the line looks after it below.
      if (run.status === "checking" && this.placeOfRun(run) === "after-build") continue;
      // One that left the line on a question asked after its verdict (a session older than `endReading`) goes back to its place in it.
      if ((run.status === "waiting" || run.status === "idle") && this.placeOfRun(run) === "after-build" && this.d.db.latestEvent(run.id, ["merge.wait"])) {
        this.closeCards(run, ["idle", "ask", "permission", "screen"], "dismissed", "its verdict is in: the run is back in the merge line");
        this.setStatus(run, "checking");
        await this.endReading(run);
        continue;
      }
      const onList = sessions.get(run.session);
      // The list is the pass's first read, seconds old by now: a session started or restarted since (a launch, a resume) is not on it, so tmux is asked again before it is judged gone or dead.
      const session = !onList || onList.dead ? (await this.d.sessions.list()).get(run.session) : onList;
      if (!session || session.dead) {
        if (this.resuming.has(run.id) || this.launching.has(run.id)) continue;
        const screen = session ? screenExcerpt(await this.d.sessions.capture(run.session, 40)) : "";
        const why = session ? `the session ended${session.exitStatus === null ? "" : ` (exit ${session.exitStatus})`}` : "the session is gone";
        if (run.resumes < MAX_RESUMES) await this.resume(run, why);
        else await this.fail(run, `${why}, after ${MAX_RESUMES} resumes`, screen || undefined);
        continue;
      }
      const open = this.d.db.openCards(run.id);
      // Read off a quiet screen, so taken back as soon as the screen shows the agent at work.
      if (run.status === "idle" && open.some((c) => c.kind === "idle" && c.question === WAITING_FOR_INPUT)) {
        if (this.agentOf(run.agent).busy(await this.d.sessions.capture(run.session, 40)) && this.closeCards(run, ["idle"], "dismissed", "the session is working")) {
          this.d.db.updateRun(run.id, { last_event_at: now });
          this.setStatus(run, "working");
        }
        continue;
      }
      // An idle card opened before the background work showed (a screen read too early, a reader that missed it): taken back once it does.
      if (run.status === "idle" && open.length && open.every((c) => c.kind === "idle") && !this.background.has(run.id)) {
        const what = this.agentOf(run.agent).background?.(await this.d.sessions.capture(run.session, 40));
        if (what && this.closeCards(run, ["idle"], "dismissed", `${ON_BACKGROUND}: ${what}`)) {
          this.waitOnBackground(run, what);
          continue;
        }
      }
      if (run.status === "working" && !open.length && this.background.has(run.id)) {
        await this.checkBackground(run, now);
      } else if (run.status === "checking" && run.pr) {
        await this.verify(run, run.pr);
      } else if (run.status === "idle" && !open.length && this.apiErrors.get(run.id)?.carriedOn === false) {
        await this.carryOn(run);
      } else if (run.status === "idle" && this.limited.has(run.id)) {
        await this.checkLimit(run, now);
      } else if (waking) {
        continue;
      } else if (run.status === "idle" && !open.length && now - (this.idleSince.get(run.id) ?? run.last_event_at) >= IDLE_CARD_MS) {
        // The screen may have shown the background work, or the usage limit, only after the turn's end was heard.
        const screen = await this.d.sessions.capture(run.session, 40);
        const what = this.agentOf(run.agent).background?.(screen);
        if (what) {
          this.waitOnBackground(run, what);
          continue;
        }
        const limit = this.limitFor(run, screen, now);
        if (limit) {
          await this.stoppedOnLimit(run, limit, now);
          continue;
        }
        const text = run.last_message ?? "";
        await this.openCard(run, "idle", firstLine(text) || "the agent stopped without saying it is done", { detail: messageTail(text) || null });
      } else if (!open.length && ((run.status === "starting" && now - run.started_at >= START_QUIET_MS) || (run.status === "working" && now - run.last_event_at >= WORK_QUIET_MS))) {
        const screen = await this.d.sessions.capture(run.session, 40);
        // A session at work (a spinner, a request retried) is held on nothing, whatever its screen shows.
        const choices = this.agentOf(run.agent).busy(screen) ? [] : screenChoices(screen);
        const consent = this.d.settings().permissions === "auto" ? (this.agentOf(run.agent).consent?.(screen) ?? null) : null;
        if (trustPrompt(screen)) {
          await this.safetyStop(run, screen);
        } else if (consent !== null) {
          // The agent's warning about prompts off, the mode the owner chose: never theirs to answer again.
          await this.d.sessions.sendKeys(run.session, this.agentOf(run.agent).selectKeys(consent));
          this.event(run, "shogun", "screen.consent", `went past the agent's prompts-off warning: ${choices[consent]?.label ?? "yes"}`);
        } else if (choices.length) {
          this.setStatus(run, "waiting");
          await this.openCard(run, "screen", "the session is held on a prompt", { detail: screenExcerpt(screen), choices });
        } else if (run.status === "working" && now - run.last_event_at >= INPUT_QUIET_MS && !this.agentOf(run.agent).busy(screen)) {
          const limit = this.limitFor(run, screen, now);
          if (limit) {
            await this.stoppedOnLimit(run, limit, now);
            continue;
          }
          const error = this.agentOf(run.agent).apiError(screenExcerpt(screen));
          if (error) {
            await this.stoppedOnApiError(run, error, screenExcerpt(screen));
            continue;
          }
          const what = this.agentOf(run.agent).background?.(screen);
          if (what) {
            this.waitOnBackground(run, what);
          } else {
            this.setStatus(run, "idle");
            await this.openCard(run, "idle", WAITING_FOR_INPUT, { detail: screenExcerpt(screen) });
          }
        }
      }
    }
    // Before the follow, which would give a red one to a ci-fixer without saying the owner's merge is off.
    passStep(`${this.d.project}: the owner's queued merges`);
    await this.ownerUpdates();
    if (now - this.followedAt >= (this.d.followEveryMs ?? 180_000)) {
      this.followedAt = now;
      const handed = this.handedOver();
      const following = (group: Run[]) => passStep(`${this.d.project}: following pull request #${group.at(-1)!.pr}`);
      for (const group of handed.values()) {
        following(group);
        await this.follow(group);
      }
      for (const group of this.offBoard(handed).values()) {
        following(group);
        await this.follow(group, false);
      }
      passStep(`${this.d.project}: its open issues, parks, deploys and proposals`);
      // One read of the open issues a follow, for the cards whose issue moved on and the owner's tasks; none when neither asks.
      let read: Promise<Issue[] | null> | undefined;
      const issues = () => (read ??= this.openIssues());
      await this.closeMovedOn(issues);
      await this.baseCard();
      await this.leftPrsCard(issues);
      if (this.d.started?.() !== false) {
        const open = await issues();
        if (open) await this.syncTasks(open);
      }
      await this.probes(now);
      await this.watches(now);
      await this.followDeploys(now);
      await this.autoAcceptProposals(now, issues);
      await this.takeRecommended(now);
    }
    passStep(`${this.d.project}: the merge line`);
    await this.landLine();
    passStep(`${this.d.project}: the roles after a merge and on a clock`);
    await this.afterMerge(now);
    await this.scheduled(now);
  }

  /**
   * Each after-merge role runs once on each pull request merged in the last day. It takes a place
   * like any other start: in a dry run, at the cap or while the machine is held, it waits for a later pass.
   */
  private async afterMerge(now: number): Promise<void> {
    const roles = rolesAt(this.d.roles(), "after-merge", this.d.settings().off);
    if (!roles.length) return;
    const merged = new Map<number, Run>();
    for (const r of this.d.db.mergedRuns(now - AFTER_MERGE_MS, this.d.project)) merged.set(r.pr!, r);
    for (const [pr, run] of merged) {
      const ran = new Set(this.d.db.prRuns(this.d.project, pr).map((r) => r.role));
      for (const role of roles.filter((r) => !ran.has(r.name))) {
        const key = `${role.name}@${pr}`;
        if (this.triggering.has(key) || !this.d.mayStart()) continue;
        this.triggering.add(key);
        try {
          const started = await this.launch(await this.issueOf(run), role.name, "trigger", { branch: this.d.baseBranch, pr, note: `Pull request #${pr} was merged into ${this.d.baseBranch}.` });
          this.event(run, "shogun", "trigger.start", `${role.name} runs on merged pull request #${pr} · run ${started.id}`);
        } catch (e) {
          this.d.db.addEvent(this.d.project, run.id, "shogun", "trigger.error", `${role.name} did not start on pull request #${pr}: ${(e as Error).message}`);
        } finally {
          this.triggering.delete(key);
        }
      }
    }
  }

  /**
   * A role on a clock runs on the project as a whole: once per period (`every`: when its last run
   * started a period ago or more; `when idle` only while no builder is at work and nothing ready
   * could start), or once per time of day (`at`: the latest slot of today that has passed and was
   * not started, kept as the setting `<project>:slot:<role>`; a slot missed by a day is not made
   * up). Like any other start, it waits in a dry run, at the cap and while the machine is held, and
   * for its cooldown, for a live run of it to end (`once`) and for an issue its `only:` matches.
   */
  private async scheduled(now: number): Promise<void> {
    const { off } = this.d.settings();
    for (const role of this.d.roles().filter((r) => onClock(r.trigger) && !r.error && !off.includes(r.name))) {
      const trigger = role.trigger as Extract<Role["trigger"], { kind: "every" | "at" }>;
      const issue = scheduledIssue(role);
      const last = this.d.db.issueRuns(this.d.project, issue.id).at(-1);
      const slotKey = `${this.d.project}:slot:${role.name}`;
      let due: string | null = null;
      if (trigger.kind === "every") {
        if (last && now - last.started_at < trigger.ms) continue;
        if (trigger.idle && !this.idle()) continue;
      } else {
        due = dueSlot(trigger.slots, new Date(now), this.d.db.setting(slotKey) ?? null);
        if (!due) continue;
      }
      if (this.triggering.has(role.name) || !this.d.mayStart()) continue;
      const why = await this.heldReason(role, now);
      if (why) continue;
      this.triggering.add(role.name);
      try {
        const run = await this.launch(issue, role.name, "schedule", { branch: this.d.baseBranch, vars: { issues: await this.issuesFor(role) } });
        if (due) this.d.db.setSetting(slotKey, due);
        this.event(run, "shogun", "trigger.start", `${role.name} runs ${trigger.text} on the project`);
      } catch (e) {
        this.d.db.addEvent(this.d.project, null, "shogun", "trigger.error", `${role.name} did not start: ${(e as Error).message}`);
      } finally {
        this.triggering.delete(role.name);
      }
    }
  }

  /**
   * An event written for the project starts the roles on it (`on <type>`): each in a run of its own
   * on the project, the event in `{{event}}`, with the same waits as a schedule. An event a run of
   * the role itself wrote never starts it again, nor does a trigger's own event. The daemon calls
   * this from the database's event hook; the start is not awaited by the writer.
   */
  async onEvent(e: { runId: string | null; actor: string; type: string; summary: string }, now = Date.now()): Promise<void> {
    if (e.type.startsWith("trigger.")) return;
    const { off } = this.d.settings();
    const roles = this.d.roles().filter((r) => ((r.trigger?.kind === "event" && r.trigger.type === e.type) || r.also?.type === e.type) && !r.error && !off.includes(r.name));
    if (!roles.length) return;
    const by = e.runId ? this.d.db.getRun(e.runId) : null;
    for (const role of roles) {
      if (by && by.role === role.name) continue;
      if (this.triggering.has(role.name) || !this.d.mayStart()) continue;
      if (await this.heldReason(role, now)) continue;
      this.triggering.add(role.name);
      try {
        const run = await this.launch(scheduledIssue(role), role.name, "event", { branch: this.d.baseBranch, vars: { event: `${e.type}: ${e.summary}`, issues: await this.issuesFor(role) } });
        this.event(run, "shogun", "trigger.start", `${role.name} runs on ${e.type}: ${e.summary}`.slice(0, 300));
      } catch (err) {
        this.d.db.addEvent(this.d.project, null, "shogun", "trigger.error", `${role.name} did not start on ${e.type}: ${(err as Error).message}`);
      } finally {
        this.triggering.delete(role.name);
      }
    }
  }

  /** Whether the project is idle: no builder or ci-fixer at work, and nothing ready that could start. */
  private idle(): boolean {
    const building = this.d.db.liveRuns(this.d.project).some((r) => ["build", "red"].includes(this.placeOfRun(r) ?? ""));
    return !building && (this.d.idle?.() ?? true);
  }

  /** Why a role on a clock or an event may not start now (`once`, `cooldown`, `only:`), or null. */
  private async heldReason(role: Role, now: number): Promise<string | null> {
    const runs = this.d.db.issueRuns(this.d.project, scheduledIssue(role).id);
    const matching = role.only ? onlyIssues(await this.d.tracker.open().catch(() => []), role.only) : null;
    return heldBy(role, { live: runs.some((r) => LIVE.includes(r.status)), lastStartedAt: runs.at(-1)?.started_at ?? null, matching }, now);
  }

  /** `{{issues}}` for a role with `only:`: the matching open issues; empty without `only:`. */
  private async issuesFor(role: Role): Promise<string> {
    if (!role.only) return "";
    return issuesText(onlyIssues(await this.d.tracker.open().catch(() => []), role.only));
  }

  // ---- helpers ----

  private live(runId: string): Run {
    const run = this.d.db.getRun(runId);
    if (!run) throw new Error(`run ${runId} not found`);
    if (!LIVE.includes(run.status)) throw new Error(`run ${runId} is ${run.status}`);
    return run;
  }

  private setStatus(run: Run, status: RunStatus, patch: Partial<Run> = {}): void {
    // The caller's copy can be stale after an await: a finished run stays finished.
    const now = this.d.db.getRun(run.id);
    const current = now?.status ?? run.status;
    if (!LIVE.includes(current)) return;
    // "Waiting on its background job" is said of a run at work only: on any other status the line it replaced comes back.
    if (status !== "working" && patch.stage === undefined && (now?.stage ?? run.stage)?.startsWith(ON_BACKGROUND)) patch = { ...patch, stage: this.background.get(run.id)?.stage ?? null };
    const ended = LIVE.includes(status) ? {} : { ended_at: Date.now() };
    this.d.db.updateRun(run.id, { status, ...ended, ...patch });
    if (current !== status) this.d.db.addEvent(run.project, run.id, "shogun", "status", `${current} → ${status}`);
    Object.assign(run, { status, ...ended, ...patch });
    if (!LIVE.includes(status)) this.grantValues.delete(run.id);
    this.d.changed();
  }

  private event(run: Run, actor: string, type: string, summary: string): void {
    this.d.db.addEvent(run.project, run.id, actor, type, this.clean(run, summary));
  }

  /**
   * A write to the tracker (a label or a state): an event when it is done, so the activity feed shows it;
   * a warning when it fails, or nothing when `failed` is null (a write the run can do without). True when it went through.
   */
  private async track(run: Run, write: Promise<void>, done: string, failed: string | null = null, actor = "shogun"): Promise<boolean> {
    try {
      await write;
      this.event(run, actor, "tracker", done);
      return true;
    } catch (e) {
      if (failed !== null) this.event(run, "tracker", "tracker.warn", `${failed}: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * Opens a card. One the role on cards reads (`TRIAGED`, while the role is on and its agent can run
   * headless) is pending until triage answers: it reaches neither the inbox nor the phone meanwhile.
   * Any other is open at once and the notifiers get it.
   */
  private async openCard(run: Run, kind: CardKind, question: string, given: { detail?: string | null; choices?: Choice[]; recommended?: number | null; verifier?: boolean } = {}): Promise<Card> {
    let { verifier: offered, ...extra } = given;
    // What a merge left for the owner is the verifier's first, while its role is on: pending in its line, read by nobody else meanwhile.
    const verifies = !!offered && this.verifier.takes(extra.detail);
    const role = TRIAGED.includes(kind) && !verifies ? roleOnCards(this.d.roles(), this.d.settings().off) : null;
    const triage = role && this.agentOf(role.agent ?? null).oneShotLaunch ? role : null;
    const pr = kind === "report" && run.pr != null ? await this.d.codeHost.pr(run.pr).catch(() => null) : null;
    const report_state: ReportState | null = pr ? { head: pr.head, checks: pr.checks, mergeable: pr.mergeable } : null;
    // The agent's words on the card, without a value granted to the run.
    question = this.clean(run, question);
    if (extra.detail) extra = { ...extra, detail: this.clean(run, extra.detail) };
    if (extra.choices) extra = { ...extra, choices: extra.choices.map((c) => ({ ...c, label: this.clean(run, c.label), ...(c.description ? { description: this.clean(run, c.description) } : {}) })) };
    // With no triage to read it, a card the CTO may decide is pending for the CTO instead.
    const cto = triage || verifies ? null : this.ctoTakes({ kind, question: question.slice(0, 600), detail: extra.detail ?? null, choices: extra.choices ?? [], run_id: run.id }, run);
    const card = this.d.db.openCard({ project: run.project, run_id: run.id, kind, question: question.slice(0, 600), ...extra, status: triage || cto || verifies ? "pending" : "open", report_state });
    // A new hand-over of a pull request the owner already clicked merge on is no question: folded under queued at once.
    if (kind === "report" && !triage && run.pr != null && this.ownerMerges().has(run.pr)) this.d.db.queueReports([run.id], true);
    this.event(run, "shogun", "card", `${kind}: ${question}`.slice(0, 300));
    if (kind !== "screen" && kind !== "permission") this.supersede(run);
    this.d.changed();
    // Not awaited: neither triage nor a slow send holds the run or the hook that reported.
    if (verifies) this.verifier.queue(card, run);
    else if (triage) void this.triage(card, run, triage).catch((e) => this.event(run, "triage", "triage.failed", `${kind}: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
    else if (cto) void this.cto(card, run, cto);
    else {
      this.ctoSkipped(card, run);
      this.notify(card, run);
    }
    return card;
  }

  // ---- the verifier: the checks a merge left for the owner, run here before the card reaches them ----

  /**
   * The project's line of verifier sessions (`src/core/verifying.ts`): a follow-up card waits in it,
   * pending, and comes back through `readPending`, as any pending card nobody reads: to triage, then
   * the CTO's gate (which never decides one: `decidable`), then the owner. The CTO never sees a
   * verifier's outcome as a decision: a card it closed carries no `cto` record and a note in
   * parentheses, which is no answer of the owner's either (`Db.pastAnswers`).
   */
  private get verifier(): Verifier {
    return (this.verifying ??= this.makeVerifier());
  }
  private verifying?: Verifier;
  /** Whether the verifier could run on the last pass: once it can, after a start or its role turned on, the follow-up cards left before are its (`Verifier.catchUp`). */
  private verifierWasOn = false;

  private makeVerifier(): Verifier {
    return new Verifier({
    project: this.d.project,
    db: this.d.db,
    role: () => {
      const role = roleOnFollowUps(this.d.roles(), this.d.settings().off);
      return role && this.d.workspace.reading && this.agentOf(role.agent ?? null).oneShotLaunch ? role : null;
    },
    place: () => this.d.mayStart(),
    live: () => this.d.live?.() ?? true,
    checkout: () => this.verifyCheckout(),
    session: (card, run, role, checks, work) => this.verifySession(card, run, role, checks, work),
    handOn: (card) => {
      const role = roleOnCards(this.d.roles(), this.d.settings().off);
      this.readPending(card, role && this.agentOf(role.agent ?? null).oneShotLaunch ? role : null);
    },
    propose: (block, run) => this.propose(block, run, "verifier"),
    event: (run, type, summary) => this.event(run, "verifier", type, this.clean(run, summary).slice(0, 300)),
    changed: () => this.d.changed(),
    });
  }

  /**
   * Where a verifier session works: the reading checkout `verify` (`.shogun/worktrees/.reading-verify`),
   * detached at the base branch's tip after a fetch, so at or after the merge, cleaned of what the last
   * session left, never a run's worktree. With the project's local stack open on this machine it also
   * takes a range of ports no live run holds, from the top (`verifierPorts`). Null when no checkout at
   * the base could be made.
   */
  private async verifyCheckout(): Promise<VerifyWork | null> {
    const { workspace } = this.d;
    if (!workspace.reading || this.readingHeld.has("verify")) return null;
    this.readingHeld.add("verify");
    let ports: string | null = null;
    const free = () => {
      this.readingHeld.delete("verify");
      if (ports) verifierRanges.delete(ports);
    };
    try {
      await this.droppingReading;
      const made = await workspace.reading("verify", {});
      if (!made || !made.wanted) {
        free();
        return null;
      }
      if (this.d.settings().localStack) {
        ports = verifierPorts([...this.d.db.liveRuns().flatMap((r) => (r.ports ? [r.ports] : [])), ...verifierRanges], this.d.daemonPort?.() ?? 0);
        if (ports) verifierRanges.add(ports);
      }
      return { dir: made.dir, commit: made.at, ports, free };
    } catch (e) {
      free();
      throw e;
    }
  }

  /**
   * The verifier's session: headless, as triage's and the CTO's (`triageSession`), so a run's sandbox
   * and guard with no file tools, no MCP server, gh reads only, no commit and no push, with the
   * project's environment file and hosts as any session of the project gets them and never a secret
   * granted to a run; more time and turns (`VERIFY_TIMEOUT_MS`, `VERIFY_TURNS`), and the local stack
   * on ports of its own where the project opened it on this machine. Its tokens are the run's.
   */
  private async verifySession(card: Card, run: Run, role: Role, checks: string[], work: VerifyWork): Promise<TriageSessionResult> {
    const settings = this.d.settings();
    const timeoutMs = this.d.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS;
    const issue = this.onProject(run) ? null : await this.d.tracker.issue(run.issue).catch(() => null);
    const vars = await this.triageVars(card, run, role, issue, standingText(this.d.baseBranch, work.commit, run.pr ?? null));
    const prompt = fillPrompt(role.prompt, { ...vars, branch: this.d.baseBranch, card: verifyChecksText(checks), stack: verifierStack(work.ports, process.platform), feed: "", refs: "", answers: "", rules: "" });
    const agent = this.agentOf(role.agent ?? null);
    const id = `verify-${card.id}`;
    const account = await this.triageAccount(agent, role, work.dir);
    const session = (this.d.verifySession ?? triageSession)({
      agent,
      run: { id, workdir: work.dir },
      role,
      prompt,
      permissions: settings.permissions,
      model: agent.kind === "claude" ? (account ? this.bedrockModelFor(role.model, null) : claudeLaunchModel({ role: role.model, base: settings.model })) : (role.model ?? settings.model),
      env: { ...this.d.env(id), ...accountEnv(account), ...(work.ports ? stackEnv(work.ports) : {}) },
      guardCommand: this.d.guardCommand,
      envFile: this.d.envFile?.() ?? null,
      closedDirs: [join(this.d.dataDir, "runs"), join(this.d.dataDir, "hr"), join(this.d.dataDir, "pm")],
      ...(settings.hosts?.length ? { hosts: settings.hosts } : {}),
      ...(this.d.tmpRoot ? { tmp: this.d.tmpRoot } : {}),
      ...(work.ports ? { localStack: { ports: work.ports } } : {}),
      timeoutMs,
      maxTurns: VERIFY_TURNS,
      label: "verify",
    });
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([session, new Promise<TriageSessionResult>((resolve) => (timer = setTimeout(() => resolve({ error: `no answer in ${Math.round(timeoutMs / 60_000)} min` }), timeoutMs)))]).finally(() => clearTimeout(timer));
    if ("error" in result) return result;
    const usage = result.usage ?? null;
    if (usage) this.d.db.recordUsage(run.id, { source: id, model: usage.model ?? role.model, input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite });
    return { ...result, text: this.clean(run, result.text) };
  }

  // ---- the CTO: a card that would reach the owner, read once more and decided when it may be ----

  /** The role on escalations, while the machine's CTO is on, the project has not turned the role off and its agent can run headless. */
  private ctoRole(): Role | null {
    if (!this.d.cto?.()) return null;
    const role = roleOnEscalations(this.d.roles(), this.d.settings().off);
    return role && this.agentOf(role.agent ?? null).oneShotLaunch ? role : null;
  }

  /** What the gate (`decidable`, `checkCto`) knows of a card beside the card itself. */
  private ctoContext(card: Pick<Card, "kind" | "question" | "choices" | "run_id"> & Partial<Pick<Card, "before">>, run: Run | null, stuck: CtoContext["stuck"] = null): CtoContext {
    const live = !!run && LIVE.includes(this.d.db.getRun(run.id)?.status ?? "failed");
    // The board's two choices on a blocked card the agent gave none act only on a live session: an ended run is answered in words.
    const choices = card.kind === "blocked" && !card.choices.length && !card.before && live ? BLOCKED_CHOICES : card.choices;
    return {
      choices,
      live,
      stuck: card.kind === "stuck" && !card.run_id ? stuck : null,
      reviewed: card.kind === "report" && (card.before?.question ?? card.question).includes(REVIEWED),
      // A report's reason is said of its pull request as it stands: merged by any run on it, open, or never opened.
      ...(card.kind === "report" && run ? { pr: run.pr == null ? ("none" as const) : run.merged_at != null || this.d.db.prRuns(this.d.project, run.pr).some((r) => r.merged_at != null) ? ("merged" as const) : ("open" as const) } : {}),
      ask: this.d.db.triageRules(this.d.project).filter((r) => r.status === "ask" && r.kind === card.kind).map((r) => r.pattern),
    };
  }

  /** The role that reads this card for the CTO, or null when the CTO is off or the card is the owner's alone (`decidable`). */
  private ctoTakes(card: Pick<Card, "kind" | "question" | "choices" | "run_id"> & Partial<Pick<Card, "before" | "pattern" | "cto" | "detail">>, run: Run | null, stuck: CtoContext["stuck"] = null): Role | null {
    const role = this.ctoRole();
    // A hand-over the owner already clicked merge on is no question: nobody decides it again.
    if (card.kind === "report" && run?.pr != null && this.ownerMerges().has(run.pr)) return null;
    return role && decidable(card, this.ctoContext(card, run, stuck)) === null ? role : null;
  }

  /**
   * A card of a kind the CTO reads that it was not offered: one `cto.skipped` event with the gate's
   * reason, kept on the card too (`skipped`), so the same reason is said once. Nothing while the CTO
   * is off, for a kind it never reads (a permission, a screen, an idle card), or for a card it read.
   */
  private ctoSkipped(card: Card, run: Run | null, stuck: CtoContext["stuck"] = null): void {
    if (!this.ctoRole() || !CTO_KINDS.includes(card.kind)) return;
    const merges = card.kind === "report" && run?.pr != null && this.ownerMerges().has(run.pr);
    const never = merges ? { why: "the owner already clicked merge on its pull request", crosses: "merge" as const } : decidable(card, this.ctoContext(card, run, stuck));
    if (!never || never.why === READ_ONCE || (card.cto?.verdict === "skipped" && card.cto.why === never.why)) return;
    this.d.db.setCto(card.id, ctoRecord(null, "skipped", Date.now(), { why: never.why, crosses: never.crosses }));
    this.ctoEvent(run, "cto.skipped", `${card.kind}: card ${card.id} not read: ${never.why}`);
  }

  /**
   * The project's own two questions (unqueued blockers, the red base) that were open before the CTO
   * could read them, after a start or once it is turned on: each goes back to pending and is read,
   * once (`cto.again`); one the gate keeps for the owner stays open with its `cto.skipped` event. A
   * card it read, or was not offered, before is never read again.
   */
  private ctoCatchUp(): void {
    for (const card of this.d.db.openCards(undefined, this.d.project)) {
      if (card.kind !== "stuck" || card.run_id || card.cto || this.reading.has(card.id)) continue;
      const stuck = this.blockersAsked(card) ? "blockers" : this.baseCardTold()?.card === card.id ? "base" : null;
      if (!stuck) continue;
      const role = this.ctoTakes(card, null, stuck);
      if (!role) {
        this.ctoSkipped(card, null, stuck);
        continue;
      }
      if (!this.d.db.pendForCto(card.id)) continue;
      this.ctoEvent(null, "cto.again", `stuck: card ${card.id} read now, it was open before the CTO could read it`);
      this.d.changed();
      void this.cto(this.d.db.getCard(card.id)!, null, role, stuck);
    }
  }

  /**
   * What a session reading a card is given before it starts: where it stands (the run's worktree
   * while it exists, else the shared reading checkout `name` at the pull request's head, the run's
   * branch or the base branch's tip, else the empty folder of before), and the facts for
   * `{{checks}}`: the pull request's state, its head and when it was made, the commits since the
   * review the card is about, the failing checks, and for the CTO its last comments. `free` gives
   * the reading checkout back; `shown` is the pull request as the prompt showed it.
   */
  private async workFor(name: "cto" | "triage", card: Card, run: Run | null): Promise<{ workdir: string; checks: string; shown: PrState | null; free: () => void }> {
    const { codeHost, workspace, baseBranch } = this.d;
    const number = run?.pr ?? null;
    const pr = number != null ? await codeHost.pr(number).catch(() => null) : null;
    let workdir = run?.workdir ?? join(this.d.dataDir, "no-checkout");
    let checkout: Checkout = { kind: "none" };
    let free = () => {};
    if (run && existsSync(join(run.workdir, ".git"))) checkout = { kind: "run" };
    else if (workspace.reading && !this.readingHeld.has(name)) {
      this.readingHeld.add(name);
      free = () => void this.readingHeld.delete(name);
      await this.droppingReading;
      const branch = run && !this.onProject(run) ? run.branch : null;
      const made = await workspace.reading(name, { sha: pr?.head ?? null, pr: number, branch }).catch(() => null);
      if (made) {
        workdir = made.dir;
        checkout = { kind: "reading", at: made.at, wanted: made.wanted, of: pr ? `pull request #${pr.number}` : branch && made.wanted ? `the branch ${branch}` : `the base branch ${baseBranch}` };
      } else free();
    }
    // The review the card is about: its own run's, or the last one an after-build role finished on the pull request.
    const reader = !run || number == null ? null : this.placeOfRun(run) === "after-build" ? run : (this.d.db.prRuns(this.d.project, number).filter((r) => this.placeOfRun(r) === "after-build" && r.ended_at !== null).at(-1) ?? null);
    const review: ReviewRead | null = reader ? { role: reader.role, head: reader.head, startedAt: reader.started_at } : null;
    const comments = name === "cto" && pr && codeHost.prComments ? await codeHost.prComments(pr.number, COMMENTS_SHOWN).catch(() => null) : null;
    const checks = [checksText(pr, baseBranch, number), workText({ pr, review, comments, checkout, now: Date.now(), ...(run ? {} : { baseFailing: this.baseFailing() }) })].join("\n");
    return { workdir, checks, shown: pr, free };
  }

  /** An event of the CTO's: on the card's run, or on the project for a card on no run. */
  private ctoEvent(run: Run | null, type: string, summary: string): void {
    if (run) this.event(run, "cto", type, summary.slice(0, 300));
    else this.d.db.addEvent(this.d.project, null, "cto", type, summary.slice(0, 300));
  }

  /** A card the CTO does not decide reaches the owner now, as it would have without the CTO: open, with the record of why, and the notifiers told. */
  private ctoRelease(card: Card, run: Run | null, record: CtoRecord, rewrite: { question?: string; choices?: Choice[]; before?: Card["before"] } = {}): void {
    const opened = this.d.db.ctoCard(card.id, record, { open: true, ...rewrite });
    this.d.changed();
    if (!opened) return;
    if (run) this.notify(opened, run);
    else this.notifyStuck(opened);
  }

  /**
   * The CTO reads a pending card: in the machine's line (one session at a time, `CtoLine`), a
   * headless read-only session of the role on escalations, and the verdict applied when the gate
   * lets it (`checkCto`). One pass per card. Whatever goes wrong, the card never stays pending: it
   * reaches the owner as it would have without the CTO.
   */
  private async cto(card: Card, run: Run | null, role: Role, stuck: CtoContext["stuck"] = null): Promise<void> {
    this.reading.add(card.id);
    try {
      await (this.d.ctoLine ?? ctoLine).run((waited) => this.ctoRead(card, run, role, stuck, waited));
    } catch (e) {
      this.ctoEvent(run, "cto.failed", `${card.kind}: ${String((e as Error)?.message ?? e)}`);
    } finally {
      this.reading.delete(card.id);
      const left = this.d.db.getCard(card.id);
      if (left?.status === "pending") this.ctoRelease(left, run, ctoRecord(null, "failed", Date.now(), { why: "the CTO did not finish reading it" }));
    }
  }

  private async ctoRead(card: Card, run: Run | null, role: Role, stuck: CtoContext["stuck"], waited: number): Promise<void> {
    const { db } = this.d;
    const pending = () => {
      const c = db.getCard(card.id);
      return c?.status === "pending" ? c : null;
    };
    const fail = (c: Card, why: string) => {
      this.ctoEvent(run, "cto.failed", `${c.kind}: ${why}`);
      this.ctoRelease(c, run, ctoRecord(null, "failed", Date.now(), { why }));
    };
    let now = pending();
    if (!now) return;
    if (waited > CTO_WAIT_MAX_MS) return fail(now, `waited ${span(waited)} in the CTO's line: it goes to the owner as it is`);
    const timeoutMs = this.d.ctoTimeoutMs ?? CTO_TIMEOUT_MS;
    let result: TriageSessionResult;
    let work: Awaited<ReturnType<RunManager["workFor"]>> | null = null;
    try {
      const settings = this.d.settings();
      const issue = run && !this.onProject(run) ? await this.d.tracker.issue(run.issue).catch(() => null) : null;
      // Where it reads the code, and the facts the daemon read for it: a card on no run, or one whose run's worktree is gone, gets the reading checkout.
      work = await this.workFor("cto", now, run);
      const prompt = fillPrompt(role.prompt, await this.ctoVars(now, run, role, issue, this.ctoContext(now, run, stuck), work.checks));
      const agent = this.agentOf(role.agent ?? null);
      const where = { id: run?.id ?? `card-${card.id}`, workdir: work.workdir };
      const account = await this.triageAccount(agent, role, where.workdir);
      const session = (this.d.ctoSession ?? triageSession)({
        agent,
        run: where,
        role,
        prompt,
        permissions: settings.permissions,
        model: agent.kind === "claude" ? (account ? this.bedrockModelFor(role.model, null) : claudeLaunchModel({ role: role.model, base: settings.model })) : (role.model ?? settings.model),
        env: { ...this.d.env(where.id), ...accountEnv(account) },
        guardCommand: this.d.guardCommand,
        envFile: this.d.envFile?.() ?? null,
        closedDirs: [join(this.d.dataDir, "runs"), join(this.d.dataDir, "hr"), join(this.d.dataDir, "pm")],
        ...(settings.hosts?.length ? { hosts: settings.hosts } : {}),
        ...(this.d.tmpRoot ? { tmp: this.d.tmpRoot } : {}),
        timeoutMs,
        maxTurns: CTO_TURNS,
        label: "cto",
      });
      let timer: NodeJS.Timeout | undefined;
      result = await Promise.race([session, new Promise<TriageSessionResult>((resolve) => (timer = setTimeout(() => resolve({ error: `no answer in ${Math.round(timeoutMs / 1000)} s` }), timeoutMs)))]).finally(() => clearTimeout(timer));
    } catch (e) {
      result = { error: String((e as Error)?.message ?? e) };
    } finally {
      work?.free();
    }
    // The session's tokens are the run's, as a transcript's are; a card on no run keeps them on its record alone.
    const usage = "text" in result ? (result.usage ?? null) : null;
    if (usage && run) db.recordUsage(run.id, { source: `cto-${card.id}`, model: usage.model ?? role.model, input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite });
    const tokens = usage ? { tokens: { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite } } : {};
    now = pending();
    if (!now) return;
    if ("error" in result) return fail(now, result.error);
    const verdict = parseCtoVerdict(run ? this.clean(run, result.text) : result.text);
    if (!verdict) return fail(now, "no verdict on the session's last line");
    const ctx = this.ctoContext(now, run, stuck);
    let action = checkCto(verdict, now, ctx);
    // Waits, as triage's: only a builder's or a planner's card parks its issue, and only on open work of the project.
    let probe: Probe | null = null;
    if (action.do === "waits") {
      const ref = workRef(action.on);
      const parks = !!run && !this.onProject(run) && ["build", "plan"].includes(this.placeOfRun(run) ?? "");
      probe = parks && ref ? await this.resolveWait(run!, ref) : null;
      if (!probe) action = { do: "escalate", why: parks ? `waits on ${action.on}, which is not open work of this project` : "only a builder's or a planner's card parks its issue", crosses: "unsure" };
      now = pending();
      if (!now) return;
    }
    // A decision rests on the pull request as the prompt showed it: one whose head moved meanwhile is the owner's.
    if (action.do === "answer" && run?.pr != null && work?.shown && (now.kind === "report" || now.kind === "blocked")) {
      this.d.codeHost.active?.();
      const moved = headMoved(work.shown, await this.d.codeHost.pr(run.pr).catch(() => null));
      if (moved) action = { do: "escalate", why: moved, crosses: "unsure" };
      now = pending();
      if (!now) return;
    }
    const at = Date.now();
    const why = verdict.why ? ` (${verdict.why})` : "";
    if (action.do === "escalate") {
      // The CTO's one line and choices are the card's where triage wrote none and they fit, as a triage question's would.
      const asQuestion = { verdict: "question" as const, line: verdict.line, answer: null, choices: verdict.choices, why: verdict.why };
      const rewrite = now.triage !== "question" && (now.kind === "ask" || now.kind === "blocked") && verdict.line && checkVerdict(asQuestion, now, ctx.live) === null ? { ...rewritten(now, asQuestion), before: now.before ?? { question: now.question, detail: now.detail, choices: now.choices } } : {};
      this.ctoEvent(run, "cto.escalated", `${now.kind}: ${action.why} · ${crossesWords(action.crosses)} is the owner's`);
      return this.ctoRelease(now, run, ctoRecord(verdict, "escalated", at, { why: action.why, crosses: action.crosses, ...tokens }), rewrite);
    }
    const pattern = verdict.pattern || null;
    if (action.do === "note") {
      db.ctoCard(now.id, ctoRecord(verdict, "note", at, { answer: null, ...tokens }), { open: false, pattern });
      db.closeCard(now.id, "dismissed", verdict.line);
      this.ctoEvent(run, "cto.decided", `${now.kind}: ${verdict.line}${why}`);
      this.d.changed();
      return;
    }
    if (action.do === "waits") {
      const what = probeText(probe!);
      const kept = now;
      const parked = await this.parkRun(run!, probe!, "cto", () => {
        db.ctoCard(kept.id, ctoRecord(verdict, "waits", at, { answer: `waits for ${what}`, ...tokens }), { open: false, pattern });
        db.closeCard(kept.id, "dismissed", `${PARKED}waits for ${what}`);
        this.ctoEvent(run, "cto.decided", `${kept.kind}: waits for ${what}: ${verdict.line}${why}`);
        this.d.changed();
      });
      if (!parked && pending()) fail(kept, `waits for ${what}, but the tracker did not park the issue`);
      return;
    }
    // Decided: the card opens and is answered at once through the owner's own path, so the decision does what their click would and nothing else.
    const record = ctoRecord(verdict, "decided", at, { answer: action.label, ...tokens });
    if (!db.ctoCard(now.id, record, { open: true, pattern })) return;
    let refused: string | null = null;
    try {
      await this.answer(now.id, action.option !== undefined ? { option: action.option } : { text: action.text! }, "cto");
    } catch (e) {
      refused = String((e as Error)?.message ?? e);
    }
    const after = db.getCard(now.id);
    if (refused !== null || after?.status === "open") {
      const said = `the CTO's decision "${firstLine(action.label, 80)}" could not be applied${refused ? `: ${refused}` : ""}`;
      db.setCto(now.id, { ...record, verdict: "escalated", why: said, crosses: "unsure" });
      this.ctoEvent(run, "cto.escalated", `${now.kind}: ${said}`);
      this.d.changed();
      if (after?.status === "open") run ? this.notify(after, run) : this.notifyStuck(after);
      return;
    }
    this.ctoEvent(run, "cto.decided", `${now.kind}: ${verdict.line} → ${firstLine(action.label, 80)}${why}`);
    this.d.changed();
  }

  /** What the role on escalations is told: triage's placeholders, the card with its choices by index, why it came this far and the CTO's own past decisions. */
  private async ctoVars(card: Card, run: Run | null, role: Role, issue: Issue | null, ctx: CtoContext, checks?: string): Promise<Record<PlaceholderName, string | number>> {
    const { db, project } = this.d;
    const triaged = TRIAGED.includes(card.kind) && card.triage !== null;
    const own = { card: ctoCardText(card, ctx, run?.role ?? null), escalation: escalationText(card, triaged), decisions: decisionsText(db.decisions([project], { kind: card.kind, limit: 20 })) };
    if (run) return { ...(await this.triageVars(card, run, role, issue, checks)), ...own };
    return {
      ask: this.agentOf(role.agent ?? null).ask,
      lane: "",
      lanes: lanesText(this.lanes()),
      stack: "",
      event: "",
      issues: "",
      goal: this.goal() || "(no goal yet)",
      suggestions: "",
      decided: "",
      ...planWords(this.d.tracker.kind, ""),
      number: "",
      issue: "(the project)",
      title: firstLine(card.question, 160),
      body: "(a card on no run: the project's own question)",
      url: "",
      repo: project,
      branch: this.d.baseBranch,
      base: this.d.baseBranch,
      pr: "",
      feed: "(no run)",
      message: "(none)",
      checks: checks ?? "(no pull request)",
      refs: "(not read here: the card is on no run; the card's own text says where each issue stands)",
      answers: answersText(db.pastAnswers(project, card.kind)),
      rules: this.learn.promptRules(card.kind),
      ...own,
    };
  }

  /** The decisions made for the owner on this project, newest first, each with its run (for the board's list). */
  decisions(limit = 100): Array<Card & { run: Run | null }> {
    return this.d.db.decisions([this.d.project], { limit }).map((c) => ({ ...c, run: c.run_id ? this.d.db.getRun(c.run_id) : null }));
  }

  /**
   * The owner overrules a decision the CTO made for them, with their own answer (one of the card's
   * choices, or words). The answer is recorded on the card, which makes it a precedent for triage
   * and the CTO as any answer of theirs is, and counts against a confirmed rule on the card's
   * pattern. A run still live on the card's issue is told it as a follow-up; when none is, or its
   * pull request merged, nothing can be changed any more and the result says so plainly.
   */
  async overrule(cardId: number, a: { option?: number; text?: string }): Promise<{ sent: boolean; late: string | null }> {
    const { db, project } = this.d;
    const card = db.getCard(cardId);
    if (!card || card.project !== project || !isDecision(card)) throw new Error("this card was not decided by the CTO");
    if (card.cto!.overruled) throw new Error("you already overruled this decision");
    const choices = card.before?.choices.length ? card.before.choices : card.choices;
    const answer = (a.option !== undefined ? choices[a.option]?.label : a.text?.trim()) ?? "";
    if (!answer) throw new Error("give your own answer: one of the card's choices, or a few words");
    const run = card.run_id ? db.getRun(card.run_id) : null;
    const question = card.before?.question ?? card.question;
    const decided = card.cto!.answer ?? card.cto!.line;
    // The run the decision went to, or the one it started on the issue since.
    const live = run ? (LIVE.includes(run.status) ? run : (db.liveRuns(project).find((r) => r.issue === run.issue && r.started_at >= card.cto!.at) ?? null)) : null;
    const pr = run?.pr != null ? await this.d.codeHost.pr(run.pr).catch(() => null) : null;
    let sent = false;
    let late: string | null = null;
    if (pr?.state === "merged") late = `pull request #${pr.number} is already merged: nothing can be changed here any more`;
    else if (!live) late = run ? `the ${run.role}'s run has ended: nothing is running to change` : "the decision was already applied and no run waits on it";
    else {
      try {
        await this.reply(live.id, overruleText(question, decided, answer), "owner");
        sent = true;
      } catch (e) {
        late = `the ${live.role}'s session could not be told: ${String((e as Error)?.message ?? e)}`;
      }
    }
    if (late) late = `${late}. Your answer is kept, and triage and the CTO follow it next time.`;
    db.overruleCard(card.id, answer, { ...card.cto!, overruled: { answer, at: Date.now(), sent, late } });
    const said = `${card.kind}: overruled the CTO's "${firstLine(decided, 80)}" with "${firstLine(answer, 80)}"${sent ? `: told to the ${live!.role}'s session` : `: ${late}`}`.slice(0, 300);
    if (run) this.event(run, "owner", "cto.overruled", said);
    else db.addEvent(project, null, "owner", "cto.overruled", said);
    if (card.pattern) this.learn.answered(card, answer);
    this.d.changed();
    return { sent, late };
  }

  /**
   * The account a triage session takes: a Bedrock account the pool picks for the role and that answers,
   * so its credit reads cards too; anything else stays on the owner's own login, as triage always did.
   */
  private async triageAccount(agent: Agent, role: Role, workdir: string): Promise<Account | null> {
    const pick = this.pickAccountFor(agent.kind, role, null);
    const account = pick.account;
    if (account?.provider !== "bedrock" || pick.taken) return null;
    return (await this.notReady(account, workdir, this.bedrockModelFor(role.model, null))) ? null : account;
  }

  /**
   * A run's card on an issue makes the reports, blocked and failed cards of the runs on it that ended
   * before it started old news: the newest run carries the work. Each is dismissed with a
   * `card.superseded` event; one asking for a secret, held, queued or snoozed is left.
   */
  private supersede(run: Run): void {
    if (this.onProject(run)) return;
    for (const c of this.d.db.openCards(undefined, this.d.project, true)) {
      if (!c.run_id || c.run_id === run.id || !SUPERSEDED.includes(c.kind) || c.choices.some((x) => x.label === GRANT)) continue;
      const old = this.d.db.getRun(c.run_id);
      if (!old || old.issue !== run.issue || LIVE.includes(old.status) || old.ended_at === null || old.ended_at > run.started_at) continue;
      this.d.db.closeCard(c.id, "dismissed", `superseded by the ${run.role}'s run ${run.id}`);
      this.event(old, "shogun", "card.superseded", `${c.kind}: ${firstLine(c.question, 120)} · the ${run.role}'s run ${run.id} carries ${issueRef(run.issue)} on`.slice(0, 300));
    }
  }

  /** The notifiers get an open card; a failed send is an event, never an error. */
  private notify(card: Card, run: Run): void {
    for (const n of this.d.notifiers) void n.cardOpened(card, run).catch((e) => this.event(run, n.kind, "notify.warn", `the ${card.kind} card was not sent: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
  }

  /**
   * The role on cards reads a pending card in a headless session and the verdict is applied:
   * `handled` answers the session as the owner's reply would (`answer`, by triage), `question` opens
   * the card rewritten as the one line and choices the owner sees (the agent's text kept in `before`),
   * `note` closes it with the line. No verdict in time, or one that does not fit the card, opens the
   * card as written, with a `triage.failed` event. A card closed meanwhile (its run finished) is left.
   */
  private async triage(card: Card, run: Run, role: Role): Promise<void> {
    this.reading.add(card.id);
    try {
      await this.triageRead(card, run, role);
    } finally {
      this.reading.delete(card.id);
    }
  }

  /**
   * Triage is done with a card that goes on to the owner: its verdict is written on it, then the CTO
   * reads it when it may decide it (the card stays pending meanwhile), else it opens and the
   * notifiers are told.
   */
  private passOn(card: Card, run: Run, t: { triage: TriageVerdict; question?: string; choices?: Choice[]; before?: Card["before"]; pattern?: string | null }): void {
    const next = { ...card, ...(t.question !== undefined ? { question: t.question } : {}), ...(t.choices ? { choices: t.choices } : {}), before: t.before ?? null, pattern: t.pattern ?? null, triage: t.triage };
    const cto = this.ctoTakes(next, run);
    const written = this.d.db.triageCard(card.id, t, !!cto);
    this.d.changed();
    if (!written) return;
    if (cto) void this.cto(written, run, cto);
    else {
      this.ctoSkipped(written, run);
      this.notify(written, run);
    }
  }

  private async triageRead(card: Card, run: Run, role: Role): Promise<void> {
    const { db } = this.d;
    const timeoutMs = this.d.triageTimeoutMs ?? TRIAGE_TIMEOUT_MS;
    let result: TriageSessionResult;
    const issue = this.onProject(run) ? null : await this.d.tracker.issue(run.issue).catch(() => null);
    const named = card.choices.map((choice) => hostOfChoice(choice.label)).filter((host): host is string => !!host && namesHost(`${issue?.title ?? run.title}\n${issue?.body ?? ""}`, host));
    let work: Awaited<ReturnType<RunManager["workFor"]>> | null = null;
    try {
      const settings = this.d.settings();
      // The run's worktree while it is there, else triage's reading checkout when no other triage session stands in it; the pull request's facts either way.
      work = await this.workFor("triage", card, run);
      const prompt = fillPrompt(role.prompt, await this.triageVars(card, run, role, issue, work.checks));
      const agent = this.agentOf(role.agent ?? null);
      const account = await this.triageAccount(agent, role, work.workdir);
      const session = (this.d.triageSession ?? triageSession)({
        agent,
        run: { id: run.id, workdir: work.workdir },
        role,
        prompt,
        permissions: settings.permissions,
        model: agent.kind === "claude"
          ? account ? this.bedrockModelFor(role.model, null) : claudeLaunchModel({ role: role.model, base: settings.model })
          : role.model ?? settings.model,
        env: { ...this.d.env(run.id), ...accountEnv(account) },
        guardCommand: this.d.guardCommand,
        envFile: this.d.envFile?.() ?? null,
        closedDirs: [join(this.d.dataDir, "runs"), join(this.d.dataDir, "hr"), join(this.d.dataDir, "pm")],
        ...(settings.hosts?.length ? { hosts: settings.hosts } : {}),
        ...(this.d.tmpRoot ? { tmp: this.d.tmpRoot } : {}),
        timeoutMs,
      });
      let timer: NodeJS.Timeout | undefined;
      result = await Promise.race([session, new Promise<TriageSessionResult>((resolve) => (timer = setTimeout(() => resolve({ error: `no answer in ${Math.round(timeoutMs / 1000)} s` }), timeoutMs)))]).finally(() => clearTimeout(timer));
    } catch (e) {
      result = { error: String((e as Error)?.message ?? e) };
    } finally {
      work?.free();
    }
    if (db.getCard(card.id)?.status !== "pending") return;
    const live = LIVE.includes(db.getRun(run.id)?.status ?? "failed");
    // Triage read the agent's words: what it writes on the card is kept without a value granted to the run too.
    const parsed = "text" in result ? parseVerdict(this.clean(run, result.text)) : null;
    const verdict = parsed ? fitted(parsed, card) : null;
    let refused = "error" in result ? result.error : !verdict ? "no verdict on the session's last line" : (checkVerdict(verdict, card, live, named) ?? this.learn.refusal(verdict, card.kind));
    // Waits: only on a builder's or a planner's card (a ci-fixer's, a reviewer's or an after-merge role's issue has its pull
    // request open or merged already), and only on open work of the project, which the run is not on itself.
    let probe: Probe | null = null;
    if (refused === null && verdict?.verdict === "waits") {
      const ref = workRef(verdict.on ?? "");
      const parks = ["build", "plan"].includes(this.placeOfRun(run) ?? "");
      probe = this.onProject(run) || !parks || !ref ? null : await this.resolveWait(run, ref);
      if (!probe) refused = this.onProject(run) ? "waits, but the run works on the project, not on an issue" : !parks ? `waits, but only a builder's or a planner's card parks its issue, not the ${run.role}'s` : `waits on ${verdict.on}, which is not open work of this project`;
      if (db.getCard(card.id)?.status !== "pending") return;
    }
    if (refused !== null || !verdict) {
      this.event(run, "triage", "triage.failed", `${card.kind}: ${refused ?? "no verdict"}`.slice(0, 300));
      this.passOn(card, run, { triage: "failed" });
      return;
    }
    const before = { question: card.question, detail: card.detail, choices: card.choices };
    const why = verdict.why ? ` (${verdict.why})` : "";
    if (verdict.verdict === "handled") {
      db.triageCard(card.id, { triage: "handled", before, pattern: verdict.pattern });
      this.event(run, "triage", "triage.handled", `${card.kind}: ${verdict.line}${why}${this.learn.precedentNote(card, verdict)}`.slice(0, 300));
      await this.answer(card.id, { text: verdict.answer! }, "triage");
      this.learn.handled(card, verdict);
    } else if (verdict.verdict === "note") {
      db.triageCard(card.id, { triage: "note", before });
      db.closeCard(card.id, "dismissed", verdict.line);
      this.event(run, "triage", "triage.note", `${card.kind}: ${verdict.line}${why}`.slice(0, 300));
      this.d.changed();
    } else if (verdict.verdict === "waits") {
      // The card was pending: it closes before the run stops, so it never reaches the inbox, a count or the phone.
      const what = probeText(probe!);
      const parked = await this.parkRun(run, probe!, "triage", () => {
        db.triageCard(card.id, { triage: "waits", before });
        db.closeCard(card.id, "dismissed", `${PARKED}waits for ${what}`);
        this.event(run, "triage", "triage.waits", `${card.kind}: waits for ${what}: ${verdict.line}${why}`.slice(0, 300));
        this.d.changed();
      });
      if (!parked) {
        this.event(run, "triage", "triage.failed", `${card.kind}: waits for ${what}, but the tracker did not park the issue`.slice(0, 300));
        this.passOn(card, run, { triage: "failed" });
      }
    } else {
      this.event(run, "triage", "triage.question", `${card.kind}: ${verdict.line}`.slice(0, 300));
      this.passOn(card, run, { triage: "question", ...rewritten(card, verdict), before, pattern: verdict.pattern });
    }
  }

  /** What the role on cards is told: the issue's placeholders as any role's, and the card's own (`ON_A_CARD`). */
  private async triageVars(card: Card, run: Run, role: Role, issue: Issue | null, checks?: string): Promise<Record<PlaceholderName, string | number>> {
    const { db, project } = this.d;
    const fresh = db.getRun(run.id) ?? run;
    const pr = checks === undefined && run.pr ? await this.d.codeHost.pr(run.pr).catch(() => null) : null;
    return {
      ask: this.agentOf(role.agent ?? null).ask,
      lane: "",
      lanes: lanesText(this.lanes()),
      stack: stackText(this.stack(fresh.ports), "card"),
      event: "",
      issues: "",
      goal: this.goal() || "(no goal yet)",
      suggestions: "",
      decided: "",
      ...planWords(this.d.tracker.kind, run.issue),
      number: run.issue,
      issue: issueRef(run.issue),
      title: issue?.title ?? run.title,
      body: issue?.body || "(no description)",
      url: issue?.url ?? run.url,
      repo: project,
      branch: run.branch,
      base: this.d.baseBranch,
      pr: run.pr ?? "",
      card: cardText(card, fresh),
      feed: feedText(db.runEvents(run.id, 60)),
      message: messageText(fresh),
      checks: checks ?? checksText(pr, this.d.baseBranch, run.pr),
      refs: refsLine(await this.workStates(run, refsIn(`${card.question}\n${card.detail ?? ""}`).filter((r) => r.kind !== "issue" || r.id !== run.issue))),
      answers: answersText(db.pastAnswers(project, card.kind)),
      rules: this.learn.promptRules(card.kind),
      escalation: "",
      decisions: "",
    };
  }

  /** Closes the run's open cards of these kinds, those triage still reads too, but those `keep` keeps; true when there was one. */
  private closeCards(run: Run, kinds: CardKind[], status: "answered" | "dismissed", note: string, keep?: (c: Card) => boolean): boolean {
    const cards = this.d.db.openCards(run.id, undefined, true).filter((c) => kinds.includes(c.kind) && !keep?.(c));
    for (const c of cards) this.d.db.closeCard(c.id, status, note);
    if (cards.length) this.d.changed();
    return cards.length > 0;
  }

  // ---- the owner's notes: told to every new session, typed into every live one ----

  /** The owner's standing notes for the project (`<project>:notes`); empty without any. */
  notes(): string {
    return String(this.d.db.setting(`${this.d.project}:${NOTES_SETTING}`) ?? "").trim();
  }

  /**
   * Sets the owner's notes, told to every new session after shogun-flow's own notes, and types them
   * into every live session now (`broadcast`). An empty text clears them: later sessions get none,
   * and nothing is typed. Events for the change and for every session reached.
   */
  async setNotes(text: string, by = "owner"): Promise<{ sent: number; skipped: number }> {
    const notes = text.trim();
    const key = `${this.d.project}:${NOTES_SETTING}`;
    const was = this.notes();
    if (notes) this.d.db.setSetting(key, notes);
    else this.d.db.setSetting(key, "");
    if (notes !== was) this.d.db.addEvent(this.d.project, null, by, notes ? "owner.note" : "owner.note.cleared", notes ? `note to every agent: ${firstLine(notes)}`.slice(0, 300) : "the note to every agent was cleared");
    this.d.changed();
    return notes ? this.broadcast(notes, by) : { sent: 0, skipped: 0 };
  }

  /**
   * Types a note into every live session of the project, as `NOTE FROM THE OWNER: …`. A session held
   * on a screen prompt (a permission, a question on screen) is skipped and said so: typed there, the
   * note would answer the prompt. One event per session reached or skipped.
   */
  async broadcast(text: string, by = "owner"): Promise<{ sent: number; skipped: number }> {
    const note = text.trim();
    if (!note) return { sent: 0, skipped: 0 };
    let sent = 0;
    let skipped = 0;
    for (const run of this.d.db.liveRuns(this.d.project)) {
      if (run.status === "waiting") {
        skipped++;
        this.event(run, by, "owner.note.skipped", `not typed into the session: it waits on a prompt`);
        continue;
      }
      if (this.verdictIn(run)) {
        skipped++;
        this.event(run, by, "owner.note.skipped", `not typed into the session: its verdict is in and it waits in the merge line`);
        continue;
      }
      try {
        await this.d.sessions.sendText(run.session, `NOTE FROM THE OWNER: ${note}`, this.agentOf(run.agent).typing);
        sent++;
        this.event(run, by, "owner.note.sent", `typed into the session: ${firstLine(note)}`.slice(0, 300));
      } catch (e) {
        skipped++;
        this.event(run, by, "owner.note.skipped", `not typed into the session: ${(e as Error).message}`.slice(0, 300));
      }
    }
    return { sent, skipped };
  }

  // ---- a ready issue stuck on blockers nobody queued ----

  /** By issue, the blockers the owner chose to skip the wait on, for the dispatcher's plan (`DispatchInput.unblock`). */
  unblock(): Record<string, string[]> {
    const prefix = `${this.d.project}:${UNBLOCK}`;
    return Object.fromEntries(this.d.db.settingsLike(prefix).map((s) => [s.key.slice(prefix.length), JSON.parse(s.value) as string[]]));
  }

  /**
   * Called after each dispatch pass with the plan's stuck issues (`stuckOn`). The project asks about
   * them in one card, on no run and no issue: the blockers nobody queued and, under each, the issues it
   * holds up (`blockersCardText`), with one set of choices for all of them: queue the blockers too,
   * plan them first, or skip the wait. A wait is asked about once it was seen on two passes in a row.
   * While the card is open it is written again in place when what is missing changes, and closes itself
   * once nothing is. A blocker whose card the owner dismissed is not asked about again, for any issue,
   * until it is queued or closed and goes missing anew; a wait they skipped is the `unblock` setting,
   * which `stuckOn` already left out. The card reaches the phone only once it is a day old
   * (`STUCK_PHONE_MS`): the notifier is told on open, when it sends nothing for a young stuck card, and
   * again from here once the day has passed.
   */
  async stuck(stuck: Stuck[], now = Date.now()): Promise<void> {
    const { db, project } = this.d;
    const key = `${project}:${ASKED}`;
    const before = this.foldStuckCards() ?? (JSON.parse(db.setting(key) ?? "null") as BlockersState | null) ?? { seen: {} };
    const all = pairsOf(stuck);
    const missing = blockersIn(all);
    const dismissed = (before.dismissed ?? []).filter((id) => missing.includes(id));
    const ask = seenBefore(withoutBlockers(all, dismissed), before.seen);
    const kept = before.card != null ? db.getCard(before.card) : null;
    // One the CTO still reads is the card too: it is neither opened again nor written again meanwhile.
    const reading = kept?.status === "pending";
    let card = kept?.status === "open" || reading ? kept : null;
    let cto: Role | null = null;
    const next: BlockersState = { seen: all, ...(dismissed.length ? { dismissed } : {}) };
    if (!Object.keys(ask).length) {
      if (card) {
        const were = Object.keys(before.asked ?? {});
        db.closeCard(card.id, "dismissed", "no longer stuck");
        db.addEvent(project, null, "shogun", "card.closed", `${refsText(were)} ${were.length === 1 ? "is" : "are"} no longer stuck: what ${were.length === 1 ? "it" : "they"} waited for was queued or closed`.slice(0, 300));
        this.d.changed();
      }
    } else {
      let phoned = !!card && !!before.phoned;
      if (!card) {
        card = await this.openBlockers(ask, stuck);
        if (card.status === "pending") cto = this.ctoRole();
      } else if (!reading && (before.stale || !samePairs(ask, before.asked ?? {}))) card = await this.rewriteBlockers(card, ask, stuck);
      // Nothing reaches the phone while the CTO reads it.
      if (card.status === "open" && !phoned && now - card.ts >= STUCK_PHONE_MS) {
        phoned = true;
        this.notifyStuck(card);
      }
      Object.assign(next, { card: card.id, asked: reading ? (before.asked ?? ask) : ask, ...(phoned ? { phoned } : {}) });
    }
    const json = JSON.stringify(next);
    if (json !== db.setting(key)) db.setSetting(key, json);
    // Once the setting names the card, so the CTO's answer finds what it covers.
    if (cto && card) void this.cto(card, null, cto, "blockers");
  }

  /**
   * The cards an older build asked issue by issue (`<project>:stuck:<issue>`), folded into the one
   * question, once: an open one closes as replaced, one the owner dismissed keeps its blockers
   * dismissed, and what they saw counts as seen, so the one card opens on this pass. Null when there
   * is none.
   */
  private foldStuckCards(): BlockersState | null {
    const { db, project } = this.d;
    const prefix = `${project}:${STUCK}`;
    const old = db.settingsLike(prefix);
    if (!old.length) return null;
    const state: BlockersState = { seen: {} };
    const dismissed = new Set<string>();
    let closed = 0;
    for (const s of old) {
      const was = JSON.parse(s.value) as { blockers: string[]; card?: number };
      const card = was.card != null ? db.getCard(was.card) : null;
      state.seen[s.key.slice(prefix.length)] = was.blockers;
      if (card?.status === "open") {
        db.closeCard(card.id, "dismissed", "replaced");
        closed++;
      } else if (card?.status === "dismissed" && card.answer === null) for (const id of was.blockers) dismissed.add(id);
      db.deleteSetting(s.key);
    }
    if (dismissed.size) state.dismissed = [...dismissed];
    if (closed) {
      db.addEvent(project, null, "shogun", "card.closed", `${closed} ${closed === 1 ? "card" : "cards"} on issues waiting for unqueued blockers closed: they are asked in one card`);
      this.d.changed();
    }
    return state;
  }

  /**
   * What the one question says of these pairs: the waiting issues' titles from the plan, the blockers' read from the
   * tracker when it has them, and which of them carry a label no agent takes (`tracker.skipLabels`): the owner's own.
   */
  private async blockersText(pairs: Pairs, stuck: Stuck[]): Promise<{ question: string; detail: string; choices: Choice[] }> {
    const about: About = Object.fromEntries(stuck.map((s) => [s.issue.id, { title: s.issue.title, url: s.issue.url }]));
    const skip = this.d.issueLabels?.().skipLabels ?? [];
    const own: Own = {};
    for (const id of blockersIn(pairs)) {
      const issue = await this.d.tracker.issue(id).catch(() => null);
      if (!issue) continue;
      about[id] ??= { title: issue.title, url: issue.url };
      const label = skipLabel(issue, skip);
      if (label) own[id] = label;
    }
    const text = blockersCardText(pairs, about, !!this.roleAt("plan"), own);
    return { question: text.question.slice(0, 600), detail: text.detail, choices: [...text.choices, WAIT_CHOICE] };
  }

  /** Opens the one card, on no run and no issue. */
  private async openBlockers(pairs: Pairs, stuck: Stuck[]): Promise<Card> {
    const { question, detail, choices } = await this.blockersText(pairs, stuck);
    // The CTO reads it first when it may decide it (`stuck` starts it once the setting names the card): pending, it reaches nobody yet.
    const cto = this.ctoTakes({ kind: "stuck", question, choices, run_id: null }, null, "blockers");
    const card = this.d.db.openCard({ project: this.d.project, run_id: null, issue: null, kind: "stuck", question, detail, choices, replace: false, status: cto ? "pending" : "open" });
    this.d.db.addEvent(this.d.project, null, "shogun", "card", `stuck: ${question.replace("\n", ": ")}`.slice(0, 300));
    this.d.changed();
    if (!cto) {
      this.ctoSkipped(card, null, "blockers");
      this.notifyStuck(card);
    }
    return card;
  }

  /** Writes the open card again, in place, for what is missing now: no new card, no new ping. */
  private async rewriteBlockers(card: Card, pairs: Pairs, stuck: Stuck[]): Promise<Card> {
    const { question, detail, choices } = await this.blockersText(pairs, stuck);
    this.d.db.setCardText(card.id, question, detail);
    this.d.db.setCardChoices(card.id, choices);
    this.d.db.addEvent(this.d.project, null, "shogun", "card.updated", `stuck, now: ${question.replace("\n", ": ")}`.slice(0, 300));
    this.d.changed();
    return this.d.db.getCard(card.id) ?? card;
  }

  /** What the one question covers, when `card` is it. */
  private blockersAsked(card: Card): BlockersState | null {
    if (card.kind !== "stuck" || card.run_id || card.issue) return null;
    const state = JSON.parse(this.d.db.setting(`${this.d.project}:${ASKED}`) ?? "null") as BlockersState | null;
    return state?.card === card.id && state.asked ? state : null;
  }

  /**
   * The owner's answer to the one question, applied to every issue it covers, or with `issue` to that
   * one alone (the card then stays open for the rest and is written again on the next pass): the
   * blockers queued to build or to plan through `Tracker.mark`, the wait skipped (`unblock`), or, on
   * words that are a wait, each issue parked on it. A choice the tracker refuses throws, and the card
   * stays open. What was answered must be seen stuck on two passes again before it is asked again.
   */
  private async answerBlockers(card: Card, state: BlockersState, a: { option?: number; text?: string; issue?: string }, by: string): Promise<void> {
    const { db, project } = this.d;
    const asked = state.asked ?? {};
    if (a.issue && !asked[a.issue]) throw new Error(`${issueRef(a.issue)} is not on this card`);
    const pairs: Pairs = a.issue ? { [a.issue]: asked[a.issue]! } : asked;
    const issues = Object.keys(pairs);
    const wait = a.text ? parseWait(a.text) : null;
    const choice = a.option !== undefined ? card.choices[a.option] : undefined;
    let label: string;
    if (wait) {
      for (const issue of issues) await this.park(issue, wait, by);
      label = a.text!.trim();
    } else if (!choice || choice.takesText) {
      return;
    } else if (choice.label === "skip the wait") {
      for (const issue of issues) {
        const skipKey = `${project}:${UNBLOCK}${issue}`;
        db.setSetting(skipKey, JSON.stringify([...new Set([...(JSON.parse(db.setting(skipKey) ?? "[]") as string[]), ...pairs[issue]!])]));
        db.addEvent(project, null, by, "issues.unblock", `${issueRef(issue)} no longer waits for ${pairs[issue]!.map(issueRef).join(", ")}: ${by === "cto" ? "the CTO skipped the wait for the owner" : "the owner skipped the wait"}`);
      }
      label = choice.label;
    } else {
      const to = choice.label.startsWith("plan") ? "plan" : "ready";
      // Read again at the answer: a blocker no agent takes (a skip label) is never queued, whatever the card offered.
      const skip = this.d.issueLabels?.().skipLabels ?? [];
      const own: Own = {};
      for (const id of skip.length ? blockersIn(pairs) : []) {
        const blocker = await this.d.tracker.issue(id).catch(() => null);
        const held = blocker ? skipLabel(blocker, skip) : null;
        if (held) own[id] = held;
      }
      const groups = groupBlockers(queueable(pairs, own));
      if (!groups.length) throw new Error(`${refsText(Object.keys(own))} ${Object.keys(own).length === 1 ? "is" : "are"} yours to do: no agent takes an issue labelled ${[...new Set(Object.values(own))].join(", ")}. Do it, or skip the wait`);
      for (const g of groups) {
        const holds = `${refsText(g.issues)} ${g.issues.length === 1 ? "waits" : "wait"} for it`;
        await this.d.tracker.mark(g.blocker, to, to === "plan" ? `${deciderOf(by)} queued this issue to plan from shogun-flow's inbox: ${holds}, and a planner writes it up first.` : `${deciderOf(by)} queued this issue to build from shogun-flow's inbox: ${holds}.`);
      }
      db.addEvent(project, null, by, "issues.mark", `queued ${groups.map((g) => issueRef(g.blocker)).join(", ")} to ${to === "plan" ? "plan" : "build"}: ${refsText(issues)} ${issues.length === 1 ? "waits" : "wait"} for ${groups.length === 1 ? "it" : "them"}`.slice(0, 300));
      label = choice.label;
    }
    const rest = a.issue ? withoutIssue(asked, a.issue) : {};
    const key = `${project}:${ASKED}`;
    if (Object.keys(rest).length) {
      db.setSetting(key, JSON.stringify({ ...state, seen: withoutIssue(state.seen, a.issue!), asked: rest, stale: true }));
      db.addEvent(project, null, by, "answer", `stuck: ${label} (${issueRef(a.issue!)})`.slice(0, 300));
    } else {
      db.closeCard(card.id, "answered", label);
      db.setSetting(key, JSON.stringify({ seen: {}, ...(state.dismissed?.length ? { dismissed: state.dismissed } : {}) }));
      db.addEvent(project, null, by, "answer", `stuck: ${label}`.slice(0, 300));
    }
    this.d.changed();
  }

  /**
   * Queues the parts of an issue the owner queued (`partsOn`): each open sub-issue nobody queued goes
   * to build, or to plan when `queueAs` says it is not written up, with an `issues.mark` event. Once per
   * part (the setting `<project>:parts:<id>`): a part the owner takes off the queue afterwards stays off.
   * `queueAs` returns null for a part that must not move on its own (a hold or skip label).
   */
  async queueParts(list: Parts[], queueAs: (part: Issue) => "ready" | "plan" | null): Promise<void> {
    const { db, project, tracker } = this.d;
    for (const { parent, parts } of list) {
      for (const id of parts) {
        const key = `${project}:${PARTS}${id}`;
        if (db.setting(key)) continue;
        const part = await tracker.issue(id).catch(() => null);
        if (!part || part.closed) continue;
        const as = queueAs(part);
        db.setSetting(key, JSON.stringify({ parent: parent.id, as }));
        if (!as) continue;
        const words = `${issueRef(id)} queued to ${as === "ready" ? "build" : "plan"}: a part of ${issueRef(parent.id)}, which was queued to build`;
        await tracker.mark(id, as, `shogun-flow: ${words}.`);
        db.addEvent(project, null, "shogun", "issues.mark", words);
        this.d.changed();
      }
    }
  }

  /** Tells the notifiers, which send a stuck card only once it is a day old. Not awaited: a slow send never holds the dispatch. */
  private notifyStuck(card: Card): void {
    for (const n of this.d.notifiers) void n.cardOpened(card, null).catch((e) => this.d.db.addEvent(this.d.project, null, n.kind, "notify.warn", `the stuck card was not sent: ${String((e as Error)?.message ?? e)}`.slice(0, 300)));
  }

  // ---- the deploys: each merge followed to the run that took it live ----

  /**
   * Follows the base branch's deploys, once per follow, through the workflow's runs or the commit status
   * (`deploySource`): each merged pull request of the last week gets its state in `shipped` (live,
   * deploying, failed, waiting), and each deploy is told once as it starts, goes live or fails
   * (`deploy.started`, `deploy.live`, `deploy.failed`, on the run that merged the pull request it carries,
   * or on the project). A merge that went live is done with: it is not read again, so it never falls back
   * to waiting. A failed deploy opens one card on no run, with the merge's issue: retry the deploy (a
   * workflow only), or give the base to a ci-fixer.
   */
  private async followDeploys(now: number): Promise<void> {
    const source = this.d.deploySource?.() ?? null;
    if (!source) return;
    const { codeHost, db, project } = this.d;
    if (source.kind === "workflow" ? !codeHost.deploys : !codeHost.deployStatuses) return;
    this.foldDeployCards();
    const merged = db.mergedRuns(now - DEPLOY_WINDOW_MS, project);
    if (!merged.length) return;
    // A merge live on a run whose later jobs failed is read again while that deploy's card is open, so it closes once they pass.
    const carded = new Set(this.deployCards().flatMap((c) => c.episode.deploys.map((d) => String(d.run))));
    const live = new Set(db.shipped(project).filter((s) => s.state === "live" && !carded.has(String(s.deploy_run))).map((s) => s.pr));
    const all = [...new Map(merged.map((r) => [r.pr!, { pr: r.pr!, mergedAt: r.merged_at! }])).values()];
    const merges = all.filter((m) => !live.has(m.pr));
    // A status costs a call per commit: it is read from the oldest merge still waiting, else from the newest one.
    const since = source.kind === "workflow" ? Math.min(...all.map((m) => m.mergedAt)) : merges.length ? Math.min(...merges.map((m) => m.mergedAt)) : Math.max(...all.map((m) => m.mergedAt));
    let runs: DeployRun[];
    try {
      runs = source.kind === "workflow" ? await codeHost.deploys!(source.name, this.d.baseBranch, since) : await codeHost.deployStatuses!(source.name, this.d.baseBranch, since);
    } catch (e) {
      // While the code host's calls are paused that was said once already.
      if (!isQuiet(e)) db.addEvent(project, null, "code-host", "deploy.warn", `the deploys could not be read: ${(e as Error).message}`.slice(0, 300));
      return;
    }
    if (source.kind === "workflow") runs = await this.withAfterDeploy(runs);
    const key = `${project}:deploys`;
    const known = JSON.parse(db.setting(key) ?? "{}") as Record<string, DeployWord>;
    const { changes, known: next } = deployChanges(runs, merges, known);
    const runOf = (pr: number) => merged.find((r) => r.pr === pr) ?? null;
    for (const c of changes) {
      const prs = c.carries.map((pr) => `#${pr}`).join(", ");
      const carrying = prs ? ` carrying ${prs}` : "";
      const first = c.carries[0] != null ? runOf(c.carries[0]) : null;
      if (c.word === "started") db.addEvent(project, first?.id ?? null, "code-host", "deploy.started", `deploy ${c.run.id} started${carrying}`);
      else if (c.word === "live") {
        for (const pr of c.carries) {
          const r = runOf(pr);
          db.addEvent(project, r?.id ?? null, "code-host", "deploy.live", `pull request #${pr} is live: deploy ${c.run.id} finished ${spanWords((c.run.finishedAt ?? now) - (r?.merged_at ?? c.run.startedAt))} after the merge`);
        }
        if (!c.carries.length) db.addEvent(project, null, "code-host", "deploy.live", `deploy ${c.run.id} finished, carrying nothing merged by a run`);
        // Live, but a job after the deploy failed: said as a failure too, and the card offers to rerun only those jobs.
        if (c.run.afterDeploy?.length) {
          db.addEvent(project, first?.id ?? null, "code-host", "deploy.failed", `deploy ${c.run.id} is live, but ${c.run.afterDeploy.join(", ")} failed after it${carrying}: ${c.run.url}`);
          await this.deployFailedCard(first, c.run.id, c.run.url, c.carries, c.run.afterDeploy);
        }
      } else {
        db.addEvent(project, first?.id ?? null, "code-host", "deploy.failed", `deploy ${c.run.id} failed${carrying}: ${c.run.url}`);
        await this.deployFailedCard(first, c.run.id, c.run.url, c.carries);
      }
    }
    for (const s of shippedView(merges, runs)) {
      db.setShipped({ project, pr: s.pr, merged_at: s.mergedAt, state: s.state, live_at: s.liveAt, deploy_run: s.run?.id ?? null, deploy_url: s.run?.url ?? null }, now);
      // A merge that went live after its deploy failed: the card asking about that deploy is done with,
      // but not while a job after the deploy still fails: that card is open until those jobs pass.
      if (s.state === "live" && !s.after) {
        const issue = runOf(s.pr)?.issue;
        for (const c of db.openCards(undefined, project).filter((c) => c.kind === "stuck" && !c.run_id && c.issue === issue && db.setting(`${project}:deploy.card:${c.id}`) !== null)) {
          db.closeCard(c.id, "dismissed", `pull request #${s.pr} is live`);
          db.addEvent(project, null, "shogun", "card.closed", `the deploy of #${s.pr} went live: its card is closed`);
          this.d.changed();
        }
      }
    }
    // The latest deploy passed: whatever failed before it is over, so its card closes and auto-merge goes on.
    const passed = passedLast(runs);
    if (passed) {
      for (const { card, episode } of this.deployCards()) {
        db.closeCard(card.id, "dismissed", `deploy ${passed.id} passed`);
        db.addEvent(project, null, "shogun", "card.closed", `deploy ${passed.id} passed: the card on ${episode.check === DEPLOY_ITSELF ? "the failed deploy" : `${episode.check} failing after a deploy`} is closed${this.holdsMerges(episode) ? ", and auto-merge goes on" : ""}`);
        this.d.changed();
      }
    }
    db.setSetting(key, JSON.stringify(next));
    if (changes.length) this.d.changed();
  }

  /**
   * The project's deploy cards that still wait for the owner (snoozed ones and those still being read too), each
   * with its episode: the check that fails and every deploy that failed on it. A card an older build opened
   * has none kept, and gets it from its own words (`legacyEpisode`).
   */
  private deployCards(): Array<{ card: Card; episode: Episode }> {
    const { db, project } = this.d;
    return db.stuckCards(project).flatMap((card) => {
      const run = db.setting(`${project}:deploy.card:${card.id}`);
      if (run === null) return [];
      return [{ card, episode: readEpisode(db.setting(`${project}:deploy.episode:${card.id}`)) ?? legacyEpisode(card.question, card.detail, Number(run)) }];
    });
  }

  /** Whether auto-merge waits on an episode: the release went live and a check after it failed, with `merge.auto` on and `merge.holdOnFailedDeploy` not turned off. */
  private holdsMerges(e: Episode): boolean {
    const { merge } = this.d.settings();
    return e.smoke && merge.auto && merge.holdOnFailedDeploy !== false;
  }

  /**
   * Why auto-merge waits now, or null: while a card is open on a release that went live and whose check then
   * failed, nothing more is merged on top of it. It ends with the card: a later deploy passes (`followDeploys`
   * closes it) or the owner answers or dismisses it. The owner's own merge click is never held.
   */
  deployHold(): string | null {
    const held = this.deployCards().find((c) => this.holdsMerges(c.episode));
    return held ? holdWords(held.episode.check) : null;
  }

  /** Writes a deploy card's episode: the settings, the detail listing every deploy with what it carried, and the choices naming the latest run, which a retry runs again. */
  private writeEpisode(card: Card, e: Episode): void {
    const { db, project } = this.d;
    const latest = e.deploys.at(-1)!;
    db.setSetting(`${project}:deploy.episode:${card.id}`, JSON.stringify(e));
    db.setSetting(`${project}:deploy.card:${card.id}`, String(latest.run));
    db.updateCardDetail(card.id, episodeDetail((card.detail ?? "").split("\n")[0] ?? "", e, this.holdsMerges(e)));
    db.setCardChoices(card.id, this.deployChoices(latest.run, e.smoke));
  }

  /** A deploy card's choices: only the failed jobs again when the release is live, else the whole deploy (a workflow only), and a ci-fixer on the base. */
  private deployChoices(runId: number, smoke: boolean): Choice[] {
    const workflow = this.d.deploySource?.()?.kind === "workflow";
    const fixer = !!this.roleAt("red") && !!this.d.codeHost.baseChecks;
    return [
      ...(workflow && smoke ? [{ label: RERUN_FAILED, description: `only the failed jobs of deploy ${runId} run again; the release is not deployed again` }] : []),
      ...(workflow && !smoke ? [{ label: "retry the deploy", description: `the deploy workflow runs again on ${this.d.baseBranch}` }] : []),
      ...(fixer ? [{ label: "fix the base (ci-fixer)", description: `a ci-fixer reads why ${this.d.baseBranch} fails and opens a pull request for it` }] : []),
    ];
  }

  /**
   * Several open cards on one failing check become one: the oldest is kept with every deploy on it, the others
   * close. Cards an older build opened one per failed deploy are folded this way on the first pass.
   */
  private foldDeployCards(): void {
    const { db, project } = this.d;
    const byCheck = new Map<string, Array<{ card: Card; episode: Episode }>>();
    for (const c of this.deployCards()) byCheck.set(c.episode.check, [...(byCheck.get(c.episode.check) ?? []), c]);
    for (const [check, cards] of byCheck) {
      if (cards.length < 2) continue;
      const [kept, ...rest] = cards;
      let episode = kept!.episode;
      for (const c of rest) for (const d of c.episode.deploys) episode = withDeploy(episode, d);
      this.writeEpisode(kept!.card, episode);
      for (const c of rest) db.closeCard(c.card.id, "dismissed", `the same failure as card ${kept!.card.id}`);
      db.addEvent(project, null, "shogun", "card.closed", `${cards.length} cards asked about ${check === DEPLOY_ITSELF ? "the failed deploy" : `${check} failing after a deploy`}: one is kept, with all ${episode.deploys.length} deploys on it, and ${rest.length === 1 ? "the other is" : `the other ${rest.length} are`} closed`);
      this.d.changed();
    }
  }

  /**
   * Each red deploy run with the jobs that failed after its deploy job passed (`DeployRun.afterDeploy`), so the
   * release counts as live; read once per run and finish through `CodeHost.deployJobs`. A read that fails is
   * tried again on the next pass and leaves the run red meanwhile.
   */
  private async withAfterDeploy(runs: DeployRun[]): Promise<DeployRun[]> {
    const jobs = this.d.codeHost.deployJobs?.bind(this.d.codeHost);
    if (!jobs) return runs;
    const out: DeployRun[] = [];
    for (const r of runs) {
      if (r.status !== "completed" || !r.conclusion || ["success", "cancelled", "skipped"].includes(r.conclusion)) {
        out.push(r);
        continue;
      }
      const key = `${r.id}:${r.finishedAt}`;
      if (!this.afterDeploy.has(key)) {
        try {
          this.afterDeploy.set(key, failedAfterDeploy(await jobs(r.id)));
        } catch {
          out.push(r);
          continue;
        }
      }
      out.push({ ...r, afterDeploy: this.afterDeploy.get(key) ?? null });
    }
    return out;
  }

  /**
   * One card per failing check: a failed deploy opens it on the first merge it carried (retry the deploy, a
   * workflow only since a commit status cannot be run again, or a ci-fixer on the base; when the deploy job
   * passed and only another job failed, `failedAfterDeploy`, the card says the release is live and its retry
   * reruns only the failed jobs). While a card on the same check is open, a later deploy failing on it is added
   * to that card (its detail lists every deploy with the pull requests it carried, `episodeDetail`; a
   * `card.updated` event, no new ping), never a second card. With no choice no card opens; the `deploy.failed`
   * event and Home's stopped item say it. Another stuck card already open on the issue is kept.
   */
  private async deployFailedCard(merged: Run | null, runId: number, url: string, carries: number[], afterDeploy: string[] | null = null): Promise<void> {
    const { db, project } = this.d;
    const workflow = this.d.deploySource?.()?.kind === "workflow";
    // The deploy job passed and only a later one failed: the release is live, and only the failed jobs run again.
    const after = workflow && afterDeploy?.length ? afterDeploy : null;
    const check = failedCheck(after);
    const deploy = { run: runId, url, prs: carries };
    const open = this.deployCards().find((c) => c.episode.check === check);
    if (open) {
      const episode = withDeploy(open.episode, deploy);
      this.writeEpisode(open.card, episode);
      const carrying = carries.length ? ` carrying ${carries.map((pr) => `#${pr}`).join(", ")}` : "";
      db.addEvent(project, merged?.id ?? null, "shogun", "card.updated", `${after ? `${check} failed after deploy ${runId} too` : `deploy ${runId} failed too`}${carrying}: added to the card already open on it, ${episode.deploys.length} deploys now`);
      this.d.changed();
      return;
    }
    if (!merged) return;
    if (db.stuckCards(project).some((c) => c.issue === merged.issue)) return;
    const choices = this.deployChoices(runId, !!after);
    if (!choices.length) return;
    const retry = workflow && !after;
    const question = after
      ? `${issueRef(merged.issue)} ${merged.title}\nthe release of #${merged.pr} is live; ${after.join(", ")} failed after it: rerun the failed jobs, or open a ci-fixer on ${this.d.baseBranch}?`
      : `${issueRef(merged.issue)} ${merged.title}\nthe deploy of #${merged.pr} failed: ${retry ? "retry it, or open" : "open"} a ci-fixer on ${this.d.baseBranch}?`;
    const episode: Episode = { check, smoke: !!after, deploys: [deploy] };
    const card = db.openCard({ project, run_id: null, issue: merged.issue, kind: "stuck", question: question.slice(0, 600), detail: episodeDetail(merged.url, episode, this.holdsMerges(episode)), choices });
    db.setSetting(`${project}:deploy.card:${card.id}`, String(runId));
    db.setSetting(`${project}:deploy.episode:${card.id}`, JSON.stringify(episode));
    db.addEvent(project, merged.id, "shogun", "card", `stuck: ${question.replace("\n", ": ")}`.slice(0, 300));
    this.d.changed();
    this.notifyStuck(card);
  }

  /** The owner's choice on a failed deploy's card: the deploy run again, or the base to a ci-fixer. True when the card was one. */
  private async answerDeploy(card: Card, a: { option?: number; text?: string }, by: string): Promise<boolean> {
    const { db, project } = this.d;
    const runId = db.setting(`${project}:deploy.card:${card.id}`);
    if (runId === null) return false;
    const choice = a.option !== undefined ? card.choices[a.option] : undefined;
    if (!choice) return true;
    if (choice.label.startsWith("retry") || choice.label === RERUN_FAILED) {
      if (!this.d.codeHost.rerunWorkflow) throw new Error("the code host cannot run a workflow again");
      const failedOnly = choice.label === RERUN_FAILED;
      await this.d.codeHost.rerunWorkflow(Number(runId), failedOnly);
      db.addEvent(project, null, by, "deploy.retry", failedOnly ? `deploy ${runId}: its failed jobs asked to run again` : `deploy ${runId} asked to run again`);
    } else {
      const base = await this.baseState();
      if (!base) throw new Error(`${this.d.baseBranch}'s checks could not be read`);
      await this.fixBase(base.checks === "red" ? base : { ...base, checks: "red", failed: base.failed.length ? base.failed : ["the deploy"] });
      db.addEvent(project, null, by, "deploy.fix", `a ci-fixer takes ${this.d.baseBranch} after deploy ${runId} failed`);
    }
    db.closeCard(card.id, "answered", choice.label);
    db.addEvent(project, null, by, "answer", `stuck: ${choice.label}`);
    this.d.changed();
    return true;
  }

  /** The owner's choice on a stuck card on an issue: a failed deploy's, or a park's that waited a month. The blockers' question is `answerBlockers`. */
  private async answerStuck(card: Card, a: { option?: number; text?: string }, by: string): Promise<void> {
    if (await this.answerDeploy(card, a, by)) return;
    if (await this.answerBase(card, a, by)) return;
    if (await this.train.answer(card.id, a.option !== undefined ? card.choices[a.option]?.label : undefined, by)) return;
    const park = card.issue ? this.parkOf(card.issue) : null;
    if (park?.card === card.id) return this.answerParkAsk(card, park, a, by);
  }

  /**
   * The owner's answer to their own task: Done closes the issue as done, Not mine takes the human task label off (in
   * the spelling the issue carries it), back to the backlog. Words typed in do nothing. A tracker that refuses throws,
   * and the card stays.
   */
  private async answerTask(card: Card, a: { option?: number; text?: string }, by: string): Promise<void> {
    const { db, project, tracker } = this.d;
    const choice = a.option !== undefined ? card.choices[a.option] : undefined;
    const issue = card.issue;
    if (!choice || !issue) return;
    const ref = issueRef(issue);
    if (choice.label === "Done" && tracker.complete) {
      await tracker.complete(issue, "The owner did this task and marked it done from shogun-flow's inbox.");
      db.addEvent(project, null, by, "issues.done", `${ref} done: the owner's own task, closed in the tracker`);
    } else if (choice.label === "Not mine" && tracker.unlabel) {
      const labels = ((await tracker.issue(issue))?.labels ?? [HUMAN_TASK]).filter((l) => isHumanTask([l]));
      for (const label of labels) await tracker.unlabel(issue, label, `The owner took the ${HUMAN_TASK} label off from shogun-flow's inbox: the issue is back in the backlog.`);
      if (labels.length) db.addEvent(project, null, by, "issues.unlabel", `took ${HUMAN_TASK} off ${ref}: back to the backlog`);
    } else return;
    db.deleteSetting(taskLeftKey(project, issue));
    db.closeCard(card.id, "answered", choice.label);
    db.addEvent(project, null, by, "answer", `task: ${choice.label}`);
    this.d.changed();
  }

  // ---- a parked issue: waiting for the world to change ----

  private parkOf(issue: string): Park | null {
    const raw = this.d.db.setting(`${this.d.project}:${PARK}${issue}`);
    return raw ? (JSON.parse(raw) as Park) : null;
  }

  /** The parked issues, as the board reads them: what each waits for, since when, the line Home says. */
  parks(now = Date.now()): ParkView[] {
    const prefix = `${this.d.project}:${PARK}`;
    return this.d.db.settingsLike(prefix).map((s) => parkView(s.key.slice(prefix.length), JSON.parse(s.value) as Park, now));
  }

  /** The owner's wait typed on a card: the card closes, the issue is parked, and a live run on it stops. */
  private async parkFrom(card: Card, probe: Probe, text: string, by: string): Promise<void> {
    const { db, project } = this.d;
    const run = card.run_id ? db.getRun(card.run_id) : null;
    const issue = card.issue ?? run?.issue;
    if (!issue) return;
    db.closeCard(card.id, "answered", text.trim());
    if (run) this.event(run, by, "answer", `${card.kind}: ${text.trim()}`.slice(0, 300));
    else db.addEvent(project, null, by, "answer", `${card.kind}: ${text.trim()}`.slice(0, 300));
    await this.park(issue, probe, by);
    if (run && LIVE.includes(run.status)) await this.stop(run.id, by);
    this.d.changed();
  }

  /**
   * Parks the issue: off both queues under the waiting label or state, the probe kept with `extra`
   * (whether shogun-flow parked it, the queue it goes back to, its title and address), an event. A
   * tracker that refuses throws and nothing is kept.
   */
  async park(issue: string, probe: Probe, by = "owner", now = Date.now(), extra: Pick<Park, "auto" | "back" | "title" | "url"> = {}): Promise<void> {
    const { db, project } = this.d;
    const what = probeText(probe);
    const note = by === "owner" ? `The owner parked this issue from shogun-flow's inbox: it waits for ${what}. shogun-flow checks ${onWork(probe) ? "every few minutes" : "hourly"} and queues it again when that clears.` : `shogun-flow parked this issue: it waits for ${what}, and queues it again once that lands.`;
    await this.d.tracker.mark(issue, "waiting", note);
    db.setSetting(`${project}:${PARK}${issue}`, JSON.stringify({ probe, since: now, ...extra } satisfies Park));
    db.addEvent(project, null, by, "issues.park", `${issueRef(issue)} parked: ${probe.kind === "date" ? `until ${what}` : `waits for ${what}`}`);
    this.d.changed();
  }

  /** The issue goes back to its queue (to plan when it was parked from a plan, else to build): the probe cleared, or the owner said so. */
  async unpark(issue: string, by = "owner", why = "the owner unparked it"): Promise<void> {
    const { db, project } = this.d;
    const park = this.parkOf(issue);
    if (!park) return;
    const plan = park.back === "plan";
    const to = plan ? "plan" : "build";
    await this.d.tracker.mark(issue, plan ? "plan" : "ready", `Queued to ${to} again by shogun-flow: ${why}.`);
    db.deleteSetting(`${project}:${PARK}${issue}`);
    const card = park.card != null ? db.getCard(park.card) : null;
    if (card?.status === "open") db.closeCard(card.id, "dismissed", why);
    db.addEvent(project, null, by, "issues.unpark", `${issueRef(issue)} queued to ${to} again: ${why}`);
    this.d.changed();
  }

  /**
   * The run waits only for the project's own work (`probe`): its issue is parked on it with no card,
   * to be asked about after a day, and the run stops as waiting, not failing (`parked: …`), so the next
   * builder keeps its tier. `parked` runs once the park went through, before the run stops (which
   * closes its cards). False when the tracker refused the park: the caller opens the card it would have.
   */
  private async parkRun(run: Run, probe: Probe, by: string, parked?: () => void): Promise<boolean> {
    const what = probeText(probe);
    this.event(run, by, "park.wait", `the ${run.role} waits for ${what}: parking ${issueRef(run.issue)} to start again once ${probe.kind === "base" ? "they are green" : "it lands"}`);
    try {
      await this.park(run.issue, probe, by, Date.now(), { auto: true, ...(this.placeOfRun(run) === "plan" ? { back: "plan" as const } : {}), title: run.title, url: run.url });
    } catch (e) {
      this.event(run, "tracker", "tracker.warn", `${issueRef(run.issue)} could not be parked on ${what}: ${(e as Error).message}`.slice(0, 300));
      return false;
    }
    parked?.();
    if (LIVE.includes(this.d.db.getRun(run.id)?.status ?? "failed")) await this.stop(run.id, by, `${PARKED}waits for ${what}`);
    return true;
  }

  /** A builder's `BLOCKED` line naming only open work of the project (`waitOf`, `resolveWait`): its issue is parked on it. False when it names none, or the park did not go through. */
  private async parkOnWait(run: Run, reason: string): Promise<boolean> {
    const ref = waitOf(reason, run.issue);
    const probe = ref ? await this.resolveWait(run, ref) : null;
    return probe ? this.parkRun(run, probe, "shogun") : false;
  }

  /**
   * Where each piece of work stands for a run (`WorkState`): the run's own issue, one merged by a run here or
   * closed in the tracker (`Tracker.issue`) is no wait, nor is the open issue the run's issue is a sub-issue of
   * (`Tracker.open`'s `openChildren`, the read every pass shares). A read that fails is `unknown`, never done.
   */
  async workStates(run: Run, refs: Array<Exclude<WorkRef, { kind: "base" }>>): Promise<WorkState[]> {
    const prState = async (n: number): Promise<WorkState> => {
      const pr = await this.d.codeHost.pr(n).catch(() => null);
      return { ref: `PR #${n}`, is: !pr ? "unknown" : pr.state === "merged" ? "done" : "open", ...(pr ? { state: pr.state } : {}) };
    };
    let open: Issue[] | null | undefined;
    const out: WorkState[] = [];
    for (const ref of refs) {
      if (ref.kind === "pr") {
        out.push(await prState(ref.pr));
        continue;
      }
      const shown = issueRef(ref.id);
      if (ref.id === run.issue) {
        out.push({ ref: shown, is: "own" });
        continue;
      }
      const issue = await this.d.tracker.issue(ref.id).catch(() => null);
      const pr = issue ? pullRequestNumber(issue) : /^\d+$/.test(ref.id) && !issue ? Number(ref.id) : null;
      if (pr != null) {
        out.push({ ...(await prState(pr)), ref: shown });
        continue;
      }
      const state = issue?.state ? { state: issue.state } : {};
      if (issue?.closed) {
        out.push({ ref: shown, is: "done", ...state, ...(issue.closedAt ? { closedAt: issue.closedAt } : {}) });
      } else if (this.d.db.issueRuns(this.d.project, ref.id).some((r) => r.merged_at != null)) {
        out.push({ ref: shown, is: "done", state: "merged here" });
      } else if (!issue || issue.closed === undefined) {
        out.push({ ref: shown, is: "unknown" });
      } else {
        if (open === undefined) open = await this.d.tracker.open().catch(() => null);
        const parent = open?.find((i) => i.id === ref.id)?.openChildren?.includes(run.issue);
        out.push({ ref: shown, is: parent ? "parent" : "open", ...state });
      }
    }
    return out;
  }

  /**
   * A builder's `BLOCKED` line that only waits (`waitList`) for work that is no wait any more (`waitOver`: done in
   * the tracker, merged, or only its own issue's parent): its session is told so in the owner's words (`overText`)
   * and goes back to work, a `wait.over` event and no card. Told once for the same words: a builder that says
   * it again gets its card. False when it names other work, the tracker cannot say, or the session was not told.
   */
  private async waitIsOver(run: Run, reason: string): Promise<boolean> {
    const refs = waitList(reason);
    if (!refs) return false;
    const states = await this.workStates(run, refs);
    if (!waitOver(states)) return false;
    const words = overWords(states);
    if (this.d.db.latestEvent(run.id, ["wait.over"])?.summary.startsWith(`${words}:`)) return false;
    try {
      await this.d.sessions.sendText(run.session, overText(states, this.d.baseBranch), this.agentOf(run.agent).typing);
    } catch {
      return false;
    }
    this.idleSince.delete(run.id);
    this.nudges.delete(run.id);
    this.setStatus(run, "working");
    this.event(run, "shogun", "wait.over", `${words}: the ${run.role}'s session is told to build on ${this.d.baseBranch}`.slice(0, 300));
    return true;
  }

  /**
   * A builder's `BLOCKED` line that opens with a wait (`waitHead`) but did not park: its card stays,
   * and when the wait is on open work of the project the run is watched on it (`<project>:watch:<run>`),
   * its session told to carry on once that lands (`watches`). Else an event says why it did not park.
   */
  private async watchWait(run: Run, reason: string): Promise<void> {
    const head = waitHead(reason);
    if (!head || head.kind === "base") return;
    const probe = await this.resolveWait(run, head);
    if (!probe) {
      const what = head.kind === "pr" ? `pull request #${head.pr}` : issueRef(head.id);
      this.event(run, "shogun", "park.skipped", `${what} is not open work of this project: the card is the owner's`);
      return;
    }
    this.d.db.setSetting(`${this.d.project}:${WATCH}${run.id}`, JSON.stringify({ probe, since: Date.now() } satisfies Watch));
    const asks = waitOf(reason, run.issue) ? "" : " and asks more";
    this.event(run, "shogun", "wait.watch", `the ${run.role} waits for ${probeText(probe)}${asks}: its card stays, and its session is told to carry on once that lands`);
  }

  /**
   * From the follow, after the parks' probes: each watched builder's probe, read as a park's is. A run
   * no longer live drops its watch; one not idle (resumed by someone, or on a screen or a question) is
   * left to its next turn's end. Once the work lands, an idle one's blocked and idle cards close (never
   * one asking for a secret) and its session is told to carry on (`landedText`).
   */
  async watches(now = Date.now()): Promise<void> {
    const { db, project } = this.d;
    const prefix = `${project}:${WATCH}`;
    for (const s of db.settingsLike(prefix)) {
      const run = db.getRun(s.key.slice(prefix.length));
      if (!run || !LIVE.includes(run.status)) {
        db.deleteSetting(s.key);
        continue;
      }
      if (run.status !== "idle") continue;
      const watch = JSON.parse(s.value) as Watch;
      if (!probeDue(watch, now)) continue;
      const input = watch.probe.kind === "date" ? {} : await this.probeRead(watch.probe);
      if (!probeResult(watch.probe, input, now)) {
        db.setSetting(s.key, JSON.stringify({ ...watch, probed: now } satisfies Watch));
        continue;
      }
      // Read again after the probe's await: a reply, a stop or a new turn's end in between wins.
      if (db.getRun(run.id)?.status !== "idle" || db.setting(s.key) == null) continue;
      const what = probeText(watch.probe);
      try {
        await this.d.sessions.sendText(run.session, landedText(watch.probe, this.d.baseBranch), this.agentOf(run.agent).typing);
      } catch (e) {
        this.event(run, "shogun", "run.warn", `${what} landed, but the ${run.role}'s session was not told: ${(e as Error).message}`.slice(0, 300));
        db.setSetting(s.key, JSON.stringify({ ...watch, probed: now } satisfies Watch));
        continue;
      }
      this.closeCards(run, ["blocked", "idle"], "dismissed", `${what} landed`, (c) => c.choices.some((x) => x.label === GRANT));
      db.deleteSetting(s.key);
      this.idleSince.delete(run.id);
      this.nudges.delete(run.id);
      this.setStatus(run, "working");
      this.event(run, "shogun", "wait.landed", `${what} landed: the ${run.role}'s session is told to carry on`);
      this.d.changed();
    }
  }

  /**
   * The probe for the work a run says it waits for, when it is open work of this project: an issue
   * the tracker finds open, not the run's own and not merged by a run here (a number the tracker
   * returns as a pull request, or does not find, may be a pull request); an open pull request that
   * is not the run's own; the base branch while its checks are red. Null on any read that fails.
   */
  async resolveWait(run: Run, ref: WorkRef): Promise<Probe | null> {
    const prWait = async (n: number): Promise<Probe | null> => {
      const pr = await this.d.codeHost.pr(n);
      return pr && pr.state === "open" && run.pr !== n && pr.branch !== run.branch ? { kind: "work-pr", pr: n } : null;
    };
    try {
      if (ref.kind === "base") return (await this.baseState())?.checks === "red" ? { kind: "base", branch: this.d.baseBranch } : null;
      if (ref.kind === "pr") return await prWait(ref.pr);
      if (ref.id === run.issue || this.d.db.issueRuns(this.d.project, ref.id).some((r) => r.merged_at != null)) return null;
      const issue = await this.d.tracker.issue(ref.id);
      if (issue) {
        const pr = pullRequestNumber(issue);
        if (pr != null) return await prWait(pr);
        return issue.closed ? null : { kind: "work", issue: issue.id };
      }
      return /^\d+$/.test(ref.id) ? await prWait(Number(ref.id)) : null;
    } catch {
      return null;
    }
  }

  /**
   * The issues a park shogun-flow made waits for, queued when nobody did, as `queueAs` says (to build,
   * to plan, or not at all): once per blocker (`<project>:blocker:<id>`, a refusal kept too, so one the
   * owner takes off the queue stays off), never one on its way, parked itself or closed, and never for
   * the owner's own parks.
   */
  async queueBlockers(onTheWay: Set<string>, queueAs: (issue: Issue) => "ready" | "plan" | null): Promise<void> {
    const { db, project, tracker } = this.d;
    const prefix = `${project}:${PARK}`;
    for (const s of db.settingsLike(prefix)) {
      const issue = s.key.slice(prefix.length);
      const park = JSON.parse(s.value) as Park;
      if (!park.auto || park.probe.kind !== "work") continue;
      const id = park.probe.issue;
      const key = `${project}:${BLOCKER}${id}`;
      if (onTheWay.has(id) || this.parkOf(id) || db.setting(key) || db.issueRuns(project, id).some((r) => r.merged_at != null)) continue;
      const blocker = await tracker.issue(id).catch(() => null);
      if (!blocker || blocker.closed || pullRequestNumber(blocker)) continue;
      const as = queueAs(blocker);
      db.setSetting(key, JSON.stringify({ for: issue, as }));
      if (!as) continue;
      const words = `queued ${issueRef(id)} to ${as === "ready" ? "build" : "plan"}: ${issueRef(issue)} waits for it`;
      await tracker.mark(id, as, `shogun-flow ${words}.`);
      db.addEvent(project, null, "shogun", "issues.mark", words);
      this.d.changed();
    }
  }

  /** What a probe reads: a URL's status, the registry's versions, an issue's or pull request's state, the base's checks. Nothing on a failure, which never clears a probe. */
  private async probeRead(probe: Probe): Promise<ProbeInput> {
    const fetch = this.d.fetch ?? globalThis.fetch;
    const signal = AbortSignal.timeout(10_000);
    try {
      if (probe.kind === "url") return { status: (await fetch(probe.url, { method: "GET", redirect: "follow", signal })).status };
      if (probe.kind === "package") {
        const r = await fetch(`https://registry.npmjs.org/${encodeURIComponent(probe.name).replace("%40", "@")}`, { signal, headers: { accept: "application/json" } });
        if (!r.ok) return {};
        const body = (await r.json()) as { versions?: Record<string, unknown> };
        return { versions: Object.keys(body.versions ?? {}) };
      }
      if (probe.kind === "issue") return { issueState: (await this.d.codeHost.issueState?.(probe.repo, probe.number)) ?? undefined };
      if (probe.kind === "pr") return { prState: (await this.d.codeHost.prState?.(probe.repo, probe.number)) ?? undefined };
      if (probe.kind === "work") {
        // Merged by a run here is landed, with no call; else the tracker says whether it is closed.
        if (this.d.db.issueRuns(this.d.project, probe.issue).some((r) => r.merged_at != null)) return { work: "merged" };
        const issue = await this.d.tracker.issue(probe.issue);
        if (issue) {
          const number = pullRequestNumber(issue);
          if (number != null) {
            const pr = await this.d.codeHost.pr(number);
            return pr ? { work: pr.state === "merged" ? "merged" : "open" } : {};
          }
          return { work: issue.closed ? "closed" : "open" };
        }
        // A number the tracker does not find may be a pull request: the owner's `wait for #41` on one.
        const pr = /^\d+$/.test(probe.issue) ? await this.d.codeHost.pr(Number(probe.issue)) : null;
        return pr ? { work: pr.state === "merged" ? "merged" : "open" } : {};
      }
      if (probe.kind === "work-pr") {
        const pr = await this.d.codeHost.pr(probe.pr);
        return pr ? { prState: pr.state } : {};
      }
      if (probe.kind === "base") {
        const base = await this.baseState();
        return base ? { base: base.checks } : {};
      }
    } catch {
      return {};
    }
    return {};
  }

  /**
   * From the monitor loop: each parked issue's probe, once an hour (the project's own work on every
   * pass of the follow; a date needs no read). One that clears queues the issue again with a comment
   * and an event; one failing for a month (a day, for a park shogun-flow made) asks the owner once,
   * on a card of the stuck kind, whether to unpark it or keep waiting.
   */
  async probes(now = Date.now()): Promise<void> {
    const { db, project } = this.d;
    const prefix = `${project}:${PARK}`;
    for (const s of db.settingsLike(prefix)) {
      const issue = s.key.slice(prefix.length);
      const park = JSON.parse(s.value) as Park;
      if (probeDue(park, now)) {
        const input = park.probe.kind === "date" ? {} : await this.probeRead(park.probe);
        if (probeResult(park.probe, input, now)) {
          await this.unpark(issue, "shogun", clearedText(park.probe)).catch((e) => db.addEvent(project, null, "tracker", "tracker.warn", `${issueRef(issue)} could not be queued again: ${(e as Error).message}`));
          continue;
        }
        park.probed = now;
        db.setSetting(s.key, JSON.stringify(park));
      }
      if (parkStale(park, now)) {
        const what = probeText(park.probe);
        const title = park.title ?? (await this.d.tracker.issue(issue).catch(() => null))?.title ?? "";
        const question = park.auto ? `${issueRef(issue)} ${title}\nhas waited a day for ${what}, which has not landed. Unpark it now, or keep waiting?` : `${issueRef(issue)} ${title}\nhas waited a month for ${what}, which has not come. Unpark it now, or keep waiting?`;
        const card = db.openCard({ project, run_id: null, issue, kind: "stuck", question: question.slice(0, 600), detail: null, choices: [{ label: "unpark now", description: `${issueRef(issue)} is queued to ${park.back === "plan" ? "plan" : "build"} on the next pass` }, { label: "keep waiting", description: "the probe goes on; you are not asked again" }] });
        db.setSetting(s.key, JSON.stringify({ ...park, asked: true, card: card.id } satisfies Park));
        db.addEvent(project, null, "shogun", "park.ask", `${issueRef(issue)} has waited a ${park.auto ? "day" : "month"} for ${what}: unpark it, or keep waiting?`);
        this.d.changed();
        this.notifyStuck(card);
      }
    }
  }

  /** The owner's answer to the month-old park's question. */
  private async answerParkAsk(card: Card, park: Park, a: { option?: number; text?: string }, by: string): Promise<void> {
    const { db, project } = this.d;
    const issue = card.issue!;
    const choice = a.option !== undefined ? card.choices[a.option] : undefined;
    if (!choice) return;
    db.closeCard(card.id, "answered", choice.label);
    db.addEvent(project, null, by, "answer", `stuck: ${choice.label}`);
    if (a.option === 0) return this.unpark(issue, by, "the owner unparked it");
    db.setSetting(`${project}:${PARK}${issue}`, JSON.stringify({ ...park, card: undefined } satisfies Park));
    this.d.changed();
  }
}
