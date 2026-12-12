#!/usr/bin/env node
// shogun-guard: vets a shell command before an agent runs it (a PreToolUse hook). Exit 2 refuses
// the command and tells the agent why. It is a guard against known mistakes, not a sandbox.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What the guard refuses, in plain words: the help screen and the README list these rows, word for
 * word (a test keeps the three the same). Each rule below names its row.
 */
export const REFUSED = {
  merge: "merging or approving a pull request: gh pr merge, gh pr review --approve, or the same through gh api",
  push: "pushing anywhere but the run's own branch: the base branch, another branch, deleting one, force-pushing, pushing tags (--tags, --follow-tags, refs/tags/…), pushing from another checkout (git -C, but a Codex session's lone push from a submodule of the worktree), and in a submodule a push that does not name the run's branch outright (git push origin HEAD:shogun/…)",
  labels: "adding or removing shogun-flow's own labels (ready, plan, working, review, hold) on an issue or a pull request, and editing or deleting labels",
  gh: "every gh command but what gh may do (below): issue delete or transfer, repo set-default, sync or fork, run cancel, run watch and pr checks --watch (shogun-flow watches the checks), cache delete, workflow run, pr edit of more than its title and body, pr close of another run's pull request, pr create in another repository among them; gh api writes but to the endpoints below, and graphql sent from a file",
  root: "sudo and doas",
  rm: "rm -r reaching outside the worktree, or on a path worked out when it runs ($(…), backticks, a variable)",
  links: "a hard link (ln without -s, cp -l, link) to a file outside the worktree, or to one worked out when it runs: a file tool's write to the link would reach the file outside",
  credentials: "reading credentials (~/.ssh, ~/.aws, gh's, Claude Code's and Codex's logins, the keychain, git's credential helpers), shogun-flow's secrets or the project's environment file",
  shogun: "reaching shogun-flow itself: its home, its daemon file, its port, its run folders, its tmux sessions, shogun-flow stop, uninstall or remove, its launchd or systemd service",
  download: "running a download: piped into a shell, or saved and then run with sh, bash, source or ./",
  outside: "gh and git commands that run outside the sandbox running a program or reading a file there: one run anywhere but the run's own repository or a submodule it declares (a repository made inside the worktree among them, and a submodule whose git config holds what git does not write there), gh in a submodule acting on another repository than the submodule's, or in a submodule not on GitHub, git's --upload-pack, --receive-pack, --exec and its options before the subcommand (but -C on a Codex session's lone commit or push in a submodule of the worktree), a remote that is not a named one, gh alias, extension, config, clones and downloads, a file flag outside the worktree and the run's own temp folder, a variable, backticks, braces or wildcards bash would expand, a variable set for the command",
  git: "git commands that destroy work outside the run or change how git runs: worktree remove, branch -D, update-ref, reset --hard origin/…, clean -x, remote add or set-url, aliases (-c alias.…, config alias.…), config --global",
  signing: "with commit signing on, a commit made inside the sandbox, where the key is closed: git merge, cherry-pick, revert, rebase or am that commits, and git commit on a line with others or $(…); each answered with how to commit through git commit instead",
};

/**
 * What gh may do, in plain words: the help screen and the README list these rows, word for word (a
 * test keeps the three the same). gh runs outside the sandbox, so the guard is its only boundary:
 * everything not here is refused (`GH_MAY_RUN`, `apiRefusal`).
 */
export const GH_MAY = [
  "gh pr create (in the run's own repository), view, list, status, checks (not --watch), diff, comment, edit (title and body only), ready, review --comment, and close of the run's own",
  "gh issue view, list, status, comment, create, and edit (no labels)",
  "gh run view, list, and rerun of a run on the run's own branch",
  "gh auth status (without --show-token), repo view, label list, search, status, browse (no --), help and version",
  "gh api: reads (GET, HEAD) anywhere; writes only to issue comments, pull request comments, reviews that only comment, sub-issues and blocked-by in the run's own repository; graphql queries, and of the mutations addComment, addSubIssue and addBlockedBy only",
];

const RULES = [
  [/\bgh\s+pr\s+merge\b/, "merging a pull request is the owner's decision", "merge"],
  [/\bgh\s+(run\s+watch\b|pr\s+checks\b[^|;&]*\s(--watch|-w)(\s|$))/, "waiting on the checks is shogun-flow's: push, end with READY PR <number>, and it watches them", "gh"],
  [/\bgh\s+api\b[^|;&]*(\/merges?\b|\bmergePullRequest\b|\benablePullRequestAutoMerge\b)/, "merging a pull request is the owner's decision", "merge"],
  [/\bgh\s+pr\s+review\b[^|;&]*\s(--approve|-a)\b/, "approving a pull request is the reviewer's verdict and the owner's decision", "merge"],
  [/\bgh\s+api\b[^|;&]*\b(addPullRequestReview|submitPullRequestReview)\b/, "approving a pull request is the reviewer's verdict and the owner's decision", "merge"],
  [/\bgh\s+label\s+(delete|edit)\b/, "editing or deleting labels is refused", "labels"],
  [/\bgh\s+api\b[^|;&]*\b(addLabelsToLabelable|removeLabelsFromLabelable|clearLabelsFromLabelable|createLabel|updateLabel|deleteLabel)\b/, "changing labels through gh api is refused", "labels"],
  [/\bgh\s+workflow\s+(run|enable|disable)\b/, "starting or switching workflows is refused", "gh"],
  [/\bgh\s+api\b[^|;&]*\b(createRef|updatePullRequest\w*|closePullRequest|createRelease|createRepository|cloneTemplateRepository|\w+BranchProtectionRule|\w+Ruleset)\b/, "gh api calls that change or delete are refused", "gh"],
  [/\bgh\s+(repo\s+(create|delete|edit|rename|archive)|secret|variable|release\s+(create|delete)|auth\s+token|ssh-key|gpg-key)\b/, "that gh command changes the repository or reads credentials", "gh"],
  [/\bgh\s+api\b[^|;&]*(-X\s*|--method[\s=]+)['"]?(PUT|PATCH|DELETE)\b/i, "gh api calls that change or delete are refused", "gh"],
  [/\bgh\s+api\b[^|;&]*\b(delete(Ref|Repository|Branch\w*|Issue)|updateRefs?)\b/, "gh api calls that change or delete are refused", "gh"],
  [/\bgit\s+push\b[^|;&]*\s(--force|-f)(\s|$)/, "force-pushing is refused; use --force-with-lease on your own branch", "push"],
  [/\b(sudo|doas)\b/, "sudo and doas are refused", "root"],
  [/\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-[a-zA-Z-]*\s+)*(["']?(\/|~|\$\{?HOME\b|\.\.)(["'\s/}]|$)|["']?(\$\(|`|\$\{?[A-Za-z_]))/, "that rm reaches outside the worktree, or works its path out when it runs", "rm"],
  [/\brm\s+(-[a-zA-Z-]+\s+)*--recursive\b[^|;&]*\s["']?(\/|~|\$|`|\.\.)/, "that rm reaches outside the worktree, or works its path out when it runs", "rm"],
  // A link to credentials, before the rule that reads one as reading them: the refusal says what the command does.
  [/\bln\b[^|;&]*\s["']?(~|\$\{?HOME\}?|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.(ssh|aws|gnupg|netrc|npmrc|config\/gh)\b/, "linking to credentials is refused", "credentials"],
  [/(~|\$\{?HOME\}?|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.(ssh|aws|gnupg|netrc|npmrc|config\/gh)\b/, "reading credentials is refused", "credentials"],
  [/\bsecurity\b[^|;&]*\s(find-(generic|internet)-password|dump-keychain|export|unlock-keychain)\b|\bgit\b(?:\s+(?:-[cC]\s*\S+|--(?:git-dir|work-tree|namespace|exec-path|config-env)(?:=\S+|\s+\S+)|-\S+))*\s+credential\b|\bgit-credential-|\bsecret-tool\s+lookup\b|\bLibrary\/Keychains\b/, "reading credentials is refused", "credentials"],
  [/\.claude\/\.credentials\.json|(\.codex|\$\{?CODEX_HOME\}?)\/auth\.json/, "reading credentials is refused", "credentials"],
  [/\.shogun\/(secrets\.json|daemon\.json|token)\b|\bshogun-(secret|env|grant)\b/, "reading shogun-flow's secrets is refused", "credentials"],
  // Every `$SHOGUN_*`: what the daemon sets a session names where it runs, its folder, the probe and its branch.
  // But the run's own ports under the project's local stack (`$SHOGUN_PORTS`, `42010-42019`), which name nothing of shogun-flow's.
  [/\$\{?SHOGUN_(?!PORTS\b)\w*/, "reaching shogun-flow itself is refused", "shogun"],
  [/\.shogun\/(runs|hr)\b|(^|[\s'"=/])(runs\/[0-9a-f]{8}|hr\/hr-[0-9a-f]{12})\b/, "the runs' folders hold their secrets: reaching them is refused", "shogun"],
  [/~\/\.shogun\b|\$\{?HOME\}?\/\.shogun\b|\/(Users|home)\/[^/\s]+\/\.shogun\b/, "reaching shogun-flow itself is refused", "shogun"],
  [/\btmux\b[^|;&]*\s-[LS]\s*['"]?[^\s'"]*shogun/, "shogun-flow's tmux sessions are not yours to touch", "shogun"],
  [/\bshogun-flow\s+(stop|uninstall|remove)\b/, "stopping or removing shogun-flow is the owner's", "shogun"],
  [/\b(launchctl|systemctl)\b[^|;&]*shogun/, "shogun-flow's service is the owner's", "shogun"],
  [/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/, "piping a download into a shell is refused", "download"],
  [/\b(ba|z|da|k)?sh\s+<\(\s*(curl|wget)\b/, "piping a download into a shell is refused", "download"],
  [/\b(curl|wget)\b[\s\S]*?(&&|\|\||;|\n)\s*((sudo\s+)?(ba|z|da|k)?sh\s+(?!-c\b)\S|source\s|\.\s+\S|\.\/\S)/, "running a download is refused", "download"],
  [/\bgit\s+(worktree\s+remove|branch\s+-D|update-ref\b|reset\s+--hard\s+origin\/|clean\s+-[a-zA-Z]*x)/, "that git command destroys work outside this run", "git"],
];

/** shogun-flow's own labels when the daemon does not name them (`SHOGUN_LABELS`): its defaults. */
export const LABELS = ["ready", "shogun:plan", "shogun:working", "shogun:review", "shogun:hold"];

/** gh api's options that take their value as the next word. */
const API_VALUED = new Set(["-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview", "--hostname"]);
/** The REST endpoints a gh api call may write to (POST), each in a repository it names: comments, reviews that only comment, sub-issues, blocked-by. */
const API_WRITES = [
  /^repos\/([^/]+)\/([^/]+)\/issues\/\d+\/comments$/,
  /^repos\/([^/]+)\/([^/]+)\/pulls\/\d+\/comments(\/\d+\/replies)?$/,
  /^repos\/([^/]+)\/([^/]+)\/pulls\/\d+\/reviews$/,
  /^repos\/([^/]+)\/([^/]+)\/issues\/\d+\/sub_issues$/,
  /^repos\/([^/]+)\/([^/]+)\/issues\/\d+\/dependencies\/blocked_by$/,
];
/** The graphql mutations a gh api call may send. */
const API_MUTATIONS = new Set(["addComment", "addSubIssue", "addBlockedBy"]);

/** A flag's values in a command's words: `--flag v`, `--flag=v`, and `-xv` for a short one. */
function flagValues(args, flags) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    for (const f of flags) {
      if (a === f) out.push(args[++k] ?? "");
      else if (f.startsWith("--") && a.startsWith(`${f}=`)) out.push(a.slice(f.length + 1));
      else if (!f.startsWith("--") && a.startsWith(f) && a.length > f.length) out.push(a.slice(f.length));
    }
  }
  return out;
}

/** The words that are not options nor an option's value, given the options that take one. */
function positionals(args, valued) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    if (valued.has(args[k])) k++;
    else if (!args[k].startsWith("-")) out.push(args[k]);
  }
  return out;
}

/** gh's global flags that take their value as the next word, which may come before the group. */
const GH_GLOBAL_VALUED = new Set(["-R", "--repo", "--hostname"]);

/** The command with gh's global flags taken out from between `gh` and its group, so the rules read the group where they expect it. */
function withoutGhGlobals(command) {
  return command.replace(/\bgh((?:\s+(?:-R\s*\S+|--repo(?:=|\s+)\S+|--hostname(?:=|\s+)\S+))+)(?=\s)/g, "gh");
}

/** The gh commands a run may run, by group: the verbs each allows, or null for the group whatever follows (`GH_MAY` says the same in words). */
const GH_MAY_RUN = {
  pr: new Set(["create", "view", "list", "status", "checks", "diff", "comment", "edit", "ready", "review", "close"]),
  issue: new Set(["view", "list", "status", "comment", "create", "edit"]),
  run: new Set(["view", "list", "rerun"]),
  auth: new Set(["status"]),
  repo: new Set(["view"]),
  label: new Set(["list"]),
  search: null,
  status: null,
  browse: null,
  help: null,
  version: null,
  api: null,
};
/** Programs that run the command after them, which may be gh. */
const RUNNERS = new Set(["xargs", "npx", "bunx", "timeout", "watch", "find", "parallel", "stdbuf", "caffeinate", "flock", "ionice"]);
/** gh's own commands, so that `gh` with one after it in any program's words is read as gh. */
const GH_COMMANDS = new Set(["agent-task", "alias", "api", "attestation", "auth", "browse", "cache", "co", "codespace", "completion", "config", "copilot", "extension", "gist", "gpg-key", "issue", "label", "org", "pr", "preview", "project", "release", "repo", "ruleset", "run", "search", "secret", "ssh-key", "status", "variable", "workflow"]);

/**
 * gh's arguments when a command's words run gh, or null: gh itself past variables and wrappers, what
 * eval runs, gh after a runner such as xargs or find -exec, and gh followed by one of its commands
 * anywhere else in the words, as a runner the guard does not know may run it.
 */
function ghArgs(words) {
  const { name, args } = program(words);
  if (name === "gh") return args;
  if (name === "eval") {
    for (const line of commands(args.join(" "))) {
      const gh = ghArgs(line);
      if (gh) return gh;
    }
    return null;
  }
  for (let at = args.indexOf("gh"); at >= 0; at = args.indexOf("gh", at + 1)) {
    const rest = args.slice(at + 1);
    if (RUNNERS.has(name) || GH_COMMANDS.has(rest.find((w) => !w.startsWith("-")) ?? "")) return rest;
  }
  return null;
}

/** Whether the repository a gh api endpoint names is the run's own: gh's `{owner}/{repo}`, the project, or any when the project is not known. */
function ownRepository(owner, repo, project) {
  if (owner === "{owner}" && repo === "{repo}") return true;
  return !project || `${owner}/${repo}`.toLowerCase() === project.toLowerCase();
}

/** What a session that only reads GitHub is told of a gh command that writes (`SHOGUN_GH_READS`: triage, the CTO, the probe). */
const READS_ONLY = "this session only reads GitHub: gh pr view, checks and diff, gh run list and view, gh issue view, and gh api GETs";

/** Why a gh api call is refused, or null: reads anywhere, writes only to the endpoints and mutations a run needs; with `reads`, no write at all. */
function apiRefusal(rest, project, live, reads = false) {
  const endpoint = (positionals(rest, API_VALUED)[0] ?? "").replace(/^\/+/, "").replace(/\?.*$/, "");
  const fields = flagValues(rest, ["-f", "--raw-field", "-F", "--field"]);
  const input = flagValues(rest, ["--input"]).length > 0;
  if (endpoint === "graphql") {
    if (input || fields.some((f) => /^query=@/.test(f))) return "graphql sent from a file is refused: the guard cannot read it";
    const query = fields.filter((f) => f.startsWith("query=")).map((f) => f.slice(6)).join("\n");
    // A query the shell fills in (`"$(cat q.graphql)"`, `"$Q"`, backticks) is one the guard cannot read; graphql's own `$id` in single quotes is not.
    if (/[$`]/.test(query) && (live.substitution || live.backtick || live.variable)) return "a graphql query the shell fills in is refused: the guard cannot read it; write it out in single quotes";
    if (!/\bmutation\b/.test(query)) return null;
    if (reads) return READS_ONLY;
    // Every field called with arguments, past the operation's name: the mutations, and any field they read with arguments.
    const called = [...query.replace(/\bmutation\s+\w+/g, "mutation").matchAll(/(\w+)\s*\(/g)].map((m) => m[1]);
    const other = called.find((c) => c !== "mutation" && !API_MUTATIONS.has(c));
    return other ? `the graphql mutation ${other} isn't one a run needs: ${[...API_MUTATIONS].join(", ")} only` : null;
  }
  const method = (flagValues(rest, ["-X", "--method"]).at(-1) ?? (fields.length || input ? "POST" : "GET")).toUpperCase();
  if (method === "GET" || method === "HEAD") return null;
  if (reads) return READS_ONLY;
  const write = method === "POST" ? API_WRITES.map((re) => endpoint.match(re)).find(Boolean) : undefined;
  if (!write) return "that gh api call writes where a run has no business: it writes comments, reviews that only comment, sub-issues and blocked-by only";
  if (!ownRepository(write[1], write[2], project)) return "a gh api call that writes to another repository is refused";
  if (endpoint.endsWith("/reviews") && (input || !fields.includes("event=COMMENT") || fields.some((f) => f.startsWith("event=") && f !== "event=COMMENT"))) return "a review through gh api only comments (-f event=COMMENT): approving is the owner's decision";
  return null;
}

const BRACES = "braces bash would expand ({a,b}, {a..b}) in a gh or git command that runs outside the sandbox are refused: write each word out, or quote the braces";
const WILDCARDS = "wildcards bash would expand (*, ?, […]) in a gh or git command that runs outside the sandbox are refused: write the word out, or quote it";

/**
 * Why a `gh` command is refused, or null. gh goes by an allowlist (`GH_MAY_RUN`), and within it:
 * shogun-flow's own labels, a pull request's base, another run's pull request, another repository,
 * a workflow run on another branch. `pr`: the number of the pull request the run was started on, when
 * it was (`SHOGUN_PR`): its own to close by number too. `runBranch`: the branch a workflow run ran on, by its id.
 * `live`: the line's expansions the shell fills in (`liveExpansions`). `submodule`: the path of the
 * submodule the session is in, whose repository is then `project`; one not on GitHub has none, and
 * gh does nothing there, since an empty project is any repository to `ownRepository`.
 */
/** The pr and issue verbs that write to the repository. */
const GH_WRITES = new Set(["create", "comment", "edit", "close", "reopen", "ready", "review"]);

function ghRefusal(words, { labels = LABELS, branch = "", pr = "", project = "", runBranch, live = {}, submodule = "", ghReads = false } = {}) {
  const gh = ghArgs(words);
  if (!gh) return null;
  if (submodule && !project) return "gh works in a submodule on GitHub only";
  // gh takes its global flags before the group too (`gh -R acme/widgets pr edit …`): skip them, keeping the repository.
  let j = 0;
  let globalRepo;
  while (j < gh.length && gh[j]?.startsWith("-")) {
    const w = gh[j];
    if (GH_GLOBAL_VALUED.has(w)) {
      if (w === "-R" || w === "--repo") globalRepo = gh[j + 1];
      j += 2;
    } else {
      const m = w.match(/^(?:--repo=|-R)(.+)$/);
      if (m) globalRepo = m[1];
      j += 1;
    }
  }
  // The allowlist cannot read a word bash rewrites, unless the whole line is sandboxed.
  if (!live.substitution && live.brace) return BRACES;
  if (!live.substitution && live.glob) return WILDCARDS;
  const group = gh[j];
  if (group === undefined) return null;
  if (!Object.hasOwn(GH_MAY_RUN, group)) return `that gh command isn't one a run needs: gh ${group} is refused`;
  if (group === "api") return apiRefusal(gh.slice(j + 1), project, live, ghReads);
  const verbs = GH_MAY_RUN[group];
  const verb = verbs ? positionals(gh.slice(j + 1), GH_GLOBAL_VALUED)[0] : undefined;
  if (verb !== undefined && !verbs.has(verb)) return `that gh command isn't one a run needs: gh ${group} ${verb} is refused`;
  // A session that only reads GitHub: no verb that writes, whatever the repository.
  if (ghReads && (((group === "pr" || group === "issue") && GH_WRITES.has(verb)) || (group === "run" && verb === "rerun"))) return READS_ONLY;
  const args = verb === undefined ? gh.slice(j + 1) : gh.slice(gh.indexOf(verb, j + 1) + 1);
  if (group === "browse" && args.includes("--")) return "gh browse with -- is refused";
  // gh auth status may say who is logged in, never print the token.
  if (group === "auth" && args.some((a) => a === "--show-token" || a.startsWith("--show-token=") || /^-[a-zA-Z]*t[a-zA-Z]*$/.test(a))) return "reading gh's login is refused: gh auth status without --show-token";
  // Every write gh makes stays in the run's own repository.
  if ((group === "pr" || group === "issue") && GH_WRITES.has(verb) && !(group === "pr" && verb === "create")) {
    const repo = flagValues(args, ["--repo", "-R"])[0] ?? globalRepo;
    if (repo !== undefined && repo.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") !== project) return `gh ${group} ${verb} in another repository is refused`;
  }
  if ((group === "pr" || group === "issue") && (verb === "edit" || verb === "create")) {
    const named = flagValues(args, ["--add-label", "--remove-label", "--label", "-l"]).flatMap((v) => v.split(",")).map((l) => l.trim());
    const own = named.find((l) => labels.some((x) => x.toLowerCase() === l.toLowerCase()));
    if (own) return `the ${own} label is shogun-flow's: the daemon sets and takes it off`;
  }
  if (group === "pr" && verb === "edit") {
    if (flagValues(args, ["--base", "-B"]).length) return "changing a pull request's base is refused";
    const other = args.find((a) => a.startsWith("-") && !/^(-t|--title|-b|--body|-F|--body-file|-R|--repo)(=|$)/.test(a));
    if (other) return `gh pr edit changes the title and body only: ${other.split("=")[0]} is refused`;
  }
  if (group === "issue" && verb === "edit" && flagValues(args, ["--add-label", "--remove-label"]).length) return "gh issue edit changes no labels: they are the owner's";
  if (group === "pr" && verb === "review") {
    const other = args.find((a) => a.startsWith("-") && !/^(-c|--comment|-b|--body|-F|--body-file|-R|--repo)(=|$)/.test(a));
    if (other || !args.some((a) => a === "-c" || a === "--comment")) return "gh pr review only comments (--comment): approving or requesting changes is the owner's";
  }
  if (group === "pr" && verb === "close") {
    const target = positionals(args, new Set(["-c", "--comment", "-R", "--repo"]))[0];
    // Its own by its branch, or by the number (or address) of the pull request the run was started on (`pr`, a ci-fixer's).
    const own = target === branch || (!!pr && !submodule && (target === pr || target === `https://github.com/${project}/pull/${pr}`));
    if (target && !own) return "closing another run's pull request is refused; gh pr close with no number closes your own";
  }
  if (group === "pr" && verb === "create") {
    const repo = flagValues(args, ["--repo", "-R"])[0] ?? globalRepo;
    if (repo !== undefined && repo.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") !== project) return "opening a pull request in another repository is refused";
  }
  if (group === "run" && verb === "rerun") {
    const id = positionals(args, new Set(["-j", "--job", "-R", "--repo"]))[0];
    if (!id || !/^\d+$/.test(id)) return "gh run rerun names the run, by its number";
    const ran = branch ? runBranch?.(id) : undefined;
    if (!branch || ran !== branch) return `gh run rerun reruns a run on this run's branch only${ran ? `; run ${id} ran on ${ran}` : ""}`;
  }
  return null;
}

/** Why a `git` command is refused for changing how git runs, or null: remotes, aliases, global settings. */
function gitRefusal(words) {
  let i = words.indexOf("git");
  if (i < 0) return null;
  for (i++; i < words.length && words[i].startsWith("-"); i++) {
    const [opt, inline] = [words[i].split("=")[0], words[i].includes("=") ? words[i].slice(words[i].indexOf("=") + 1) : undefined];
    const value = GIT_VALUED.has(words[i]) ? words[++i] : opt === "--config-env" ? inline : undefined;
    if ((opt === "-c" || opt === "--config-env") && /^alias\./i.test(value ?? "")) return "git aliases are refused";
  }
  const args = words.slice(i + 1);
  if (words[i] === "remote" && (args[0] === "add" || args[0] === "set-url")) return "changing git's remotes is refused";
  if (words[i] === "config") {
    if (args.some((a) => a === "--global" || a === "--system")) return "changing git's global settings is refused";
    const file = flagValues(args, ["--file", "-f"])[0];
    if (file !== undefined && /^([~/$]|\.\.)/.test(file)) return "changing a git config file outside the worktree is refused";
    if (args.some((a) => /^alias\./i.test(a))) return "git aliases are refused";
  }
  return null;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a command names a file by its path, or the same under `~` or `$HOME`. */
export function namesPath(command, file, home = homedir()) {
  const forms = [file];
  if (home && file.startsWith(`${home}/`)) for (const h of ["~", "$HOME", "${HOME}"]) forms.push(`${h}${file.slice(home.length)}`);
  return forms.some((f) => command.includes(f));
}

/** Whether a command names a file: its path, the same under `~` or `$HOME`, or its name on its own. */
export function names(command, file, home = homedir()) {
  if (namesPath(command, file, home)) return true;
  return new RegExp(`(^|[\\s/'"=<>])${esc(basename(file))}($|[\\s'";|&<>)])`).test(command);
}

/** ln's and cp's options that take their value as the next word. */
const LINK_VALUED = new Set(["-t", "--target-directory", "-S", "--suffix"]);
const LINK_OUTSIDE = "a hard link to a file outside the worktree is refused: a file tool's write to it would reach the file outside; use ln -s, or cp";
const LINK_LIVE = "a hard link to a file worked out when it runs ($(…), backticks, a variable) is refused: write the path out, or use ln -s";
const LINK_MOVED = "a hard link to a relative path on a line with cd is refused: name the file by its full path, or use ln -s";

/**
 * Why a command may not make a hard link, or null: `ln` without -s, `cp -l` (`--link`) and `link`
 * with a source outside the worktree (`worktree`) would give a file out there a name inside it, where
 * the file tools' allowlist sees a plain file in the worktree and a write would reach the file outside.
 * The sandbox refuses the link too (the probe checks); the guard says why before it is tried. A source
 * worked out when it runs, or a relative one on a line with cd, cannot be read, so it is refused.
 * Relative sources resolve against `cwd`, and a source is judged by where it leads too.
 */
function linkRefusal(words, { cwd = "", worktree = cwd, moved = false, home = homedir() } = {}) {
  const { name, args } = program(words);
  const short = (letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes(letter));
  if (name === "ln") {
    if (short("s") || args.some((a) => /^--sym(b(o(l(ic?)?)?)?)?$/.test(a))) return null;
  } else if (name === "cp") {
    if (!short("l") && !args.includes("--link")) return null;
  } else if (name !== "link") return null;
  // A short cluster ending in t or S takes the next word as GNU reads it (`-ft .`, `-fS bak`); one with
  // a t anywhere names the target folder, so every other positional is a source (`ln -ft . ~/.gitconfig`).
  const valued = new Set([...LINK_VALUED, ...args.filter((a) => /^-[A-Za-z]*[tS]$/.test(a))]);
  const files = positionals(args.filter((a) => a !== "--"), valued);
  const toDir = args.some((a) => /^-[A-Za-z]*t[A-Za-z]*$/.test(a) || a.startsWith("--target-directory"));
  const sources = toDir || files.length < 2 ? files : files.slice(0, -1);
  for (const s of sources) {
    if (/[$`]/.test(s)) return LINK_LIVE;
    const abs = s === "~" || s.startsWith("~/") ? `${home}${s.slice(1)}` : s;
    if (!isAbsolute(abs) && moved) return LINK_MOVED;
    // With no worktree known (only in tests), what could lead outside is refused: an absolute path, `..`.
    if (!worktree) {
      if (isAbsolute(abs) || abs.split("/").includes("..")) return LINK_OUTSIDE;
      continue;
    }
    const path = resolve(cwd || worktree, abs);
    const root = realOf(worktree) ?? worktree;
    const inside = (p) => p === worktree || p.startsWith(`${worktree}${sep}`) || p === root || p.startsWith(`${root}${sep}`);
    if (!inside(path) || !inside(realOf(path) ?? "")) return LINK_OUTSIDE;
  }
  return null;
}

/** gh or git run by a path (`/opt/homebrew/bin/gh`, `./git`) or escaped (`\\gh`): the bare name, so every rule reads it as either. */
function vcsWord(word) {
  const name = basename(word.replace(/\\(.)/g, "$1"));
  return name === "gh" || name === "git" ? name : word;
}

/** Where the program a command's words run is: past the shell's keywords, variables set for it, wrappers and their options. */
function programAt(words) {
  let i = 0;
  for (let wrapper = ""; i < words.length; i++) {
    const w = words[i];
    if (SHELL_WORDS.has(w) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) continue;
    if (wrapper && w.startsWith("-")) {
      if (WRAPPER_VALUED[wrapper]?.includes(w)) i++;
      continue;
    }
    if (!WRAPPERS.has(w)) break;
    wrapper = w;
  }
  return i;
}

/**
 * A command with the aliases it sets (`alias g=gh`, `alias p='git push'`) put in place where they are
 * run: at a command's start or after a wrapper, so the rules read what runs.
 */
export function withAliases(command) {
  const aliases = new Map();
  for (const m of command.matchAll(/\balias\s+([A-Za-z_][\w.-]*)=(?:'([^']*)'|"([^"]*)"|([^\s;&|]+))/g)) aliases.set(m[1], m[2] ?? m[3] ?? m[4]);
  if (!aliases.size) return command;
  return command.replace(/(^\s*|[;&|\n(]\s*|\b(?:env|command|exec|xargs|nohup|time|nice)\s+)([A-Za-z_][\w.-]*)(?=\s|$)/g, (all, before, name) => (aliases.has(name) ? `${before}${aliases.get(name)}` : all));
}

/** ANSI-C quoting's escapes (`$'…'`) that stand for one character. */
const ANSI_C = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };

/** `$'…'` from just after its opening quote: what bash makes of it, and where it ends. */
function ansiC(s, i) {
  let out = "";
  while (i < s.length && s[i] !== "'") {
    if (s[i] !== "\\") {
      out += s[i++];
      continue;
    }
    const c = s[i + 1];
    i += 2;
    let m;
    if (c === undefined) out += "\\";
    else if (c in ANSI_C) out += ANSI_C[c];
    else if ((m = s.slice(i - 1).match(/^[0-7]{1,3}/))) {
      out += String.fromCharCode(parseInt(m[0], 8) & 0xff);
      i += m[0].length - 1;
    } else if (c === "x" && (m = s.slice(i).match(/^[0-9a-fA-F]{1,2}/))) {
      out += String.fromCharCode(parseInt(m[0], 16));
      i += m[0].length;
    } else if ((c === "u" || c === "U") && (m = s.slice(i).match(c === "u" ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/)) && parseInt(m[0], 16) <= 0x10ffff) {
      out += String.fromCodePoint(parseInt(m[0], 16));
      i += m[0].length;
    } else if (c === "c" && i < s.length) out += String.fromCharCode(s[i++].charCodeAt(0) & 0x1f);
    else out += `\\${c}`;
  }
  return [out, i + 1];
}

/** Where a backquoted command that starts at `i` ends. */
function closeBacktick(s, i) {
  for (i++; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "`") return i + 1;
  }
  return s.length;
}

/** Where a double-quoted string whose text starts at `i` ends (past its closing quote). */
function closeDouble(s, i) {
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") i++;
    else if (c === '"') return i + 1;
    else if (c === "`") i = closeBacktick(s, i) - 1;
    else if (c === "$" && s[i + 1] === "(") i = closeParen(s, i + 1) - 1;
  }
  return s.length;
}

/** Where the parenthesis at `i` closes, minding quotes and nesting. */
function closeParen(s, i) {
  let depth = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") i++;
    else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      i = j < 0 ? s.length : j;
    } else if (c === '"') i = closeDouble(s, i + 1) - 1;
    else if (c === "`") i = closeBacktick(s, i) - 1;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return s.length;
}

const REDIRECTION = /^(?:&>>?|[<>]&|>>|>\||<<<|<<-|<<|<>|[<>])/;
const OPERATOR = /^(?:&&|\|\||\|&|;;|[;|&()\n])/;

/**
 * A command read as bash reads it: its words, with quotes taken off and adjacent pieces joined
 * (`'a'b"c"` is `abc`), `$'…'` decoded, `$"…"` as a double-quoted string, backslash escapes outside
 * single quotes; the operators between commands; redirections and their targets dropped, a heredoc's
 * lines read as commands of their own. `$(…)`, backticks, variables, braces and wildcards stay as they
 * are written, and `found` says which of them bash would expand (a backtick, a `$(…)`, a `$NAME` but
 * `$TMPDIR`, an unquoted `{a,b}` or `{a..b}`, an unquoted `*`, `?` or `[…]`); a word bash would expand
 * by braces or wildcards carries `expands`.
 */
function lex(command) {
  const tokens = [];
  const found = { backtick: false, substitution: false, variable: false, brace: false, glob: false };
  const s = command;
  let word = null;
  // The word as bash sees it for brace expansion and wildcards: its unquoted characters, anything quoted or expanded as \0.
  let bare = "";
  let quoted = false;
  let redirect = null;
  const heredocs = [];
  const add = (text, plain = false) => {
    word = (word ?? "") + text;
    bare += plain ? text : "\0";
  };
  const end = () => {
    if (word !== null) {
      const brace = /\{[^{}]*(,|\.\.)[^{}]*\}/.test(bare);
      const glob = /[*?]|\[.*\]/.test(bare);
      found.brace ||= brace;
      found.glob ||= glob;
      if (redirect === null) tokens.push({ word, ...(brace || glob ? { expands: true } : {}) });
      else if (redirect.startsWith("<<") && redirect !== "<<<") heredocs.push({ delim: word, strip: redirect === "<<-", quoted });
    }
    if (word !== null || redirect === null) redirect = null;
    word = null;
    bare = "";
    quoted = false;
  };
  /** A `$…` at `i` outside single quotes: what it is written as, and where it ends. */
  const dollar = (i) => {
    if (s[i + 1] === "(") {
      found.substitution = true;
      const j = closeParen(s, i + 1);
      return [s.slice(i, j), j];
    }
    if (s[i + 1] === "{") {
      const j = s.indexOf("}", i);
      const e = j < 0 ? s.length : j + 1;
      if (s.slice(i, e) !== "${TMPDIR}") found.variable = true;
      return [s.slice(i, e), e];
    }
    const name = s.slice(i + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0];
    if (name) {
      if (name !== "TMPDIR") found.variable = true;
      return [`$${name}`, i + 1 + name.length];
    }
    return ["$", i + 1];
  };
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === " " || c === "\t") {
      end();
      i++;
    } else if (c === "\\") {
      if (i + 1 < s.length && s[i + 1] !== "\n") {
        add(s[i + 1]);
        quoted = true;
      }
      i += 2;
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      const e = j < 0 ? s.length : j;
      add(s.slice(i + 1, e));
      quoted = true;
      i = e + 1;
    } else if (c === '"' || (c === "$" && s[i + 1] === '"')) {
      if (c === "$") i++;
      let text = "";
      let k = i + 1;
      while (k < s.length && s[k] !== '"') {
        if (s[k] === "\\" && /[$`"\\\n]/.test(s[k + 1] ?? "")) {
          if (s[k + 1] !== "\n") text += s[k + 1];
          k += 2;
        } else if (s[k] === "`") {
          found.backtick = true;
          const j = closeBacktick(s, k);
          text += s.slice(k, j);
          k = j;
        } else if (s[k] === "$") {
          const [t, j] = dollar(k);
          text += t;
          k = j;
        } else text += s[k++];
      }
      add(text);
      quoted = true;
      i = k + 1;
    } else if (c === "$" && s[i + 1] === "'") {
      const [text, j] = ansiC(s, i + 2);
      add(text);
      quoted = true;
      i = j;
    } else if (c === "$") {
      const [text, j] = dollar(i);
      add(text);
      i = j;
    } else if (c === "`") {
      found.backtick = true;
      const j = closeBacktick(s, i);
      add(s.slice(i, j));
      i = j;
    } else if ((c === "<" || c === ">") && s[i + 1] === "(") {
      found.substitution = true;
      const j = closeParen(s, i + 1);
      add(s.slice(i, j));
      i = j;
    } else if (c === "#" && word === null) {
      const j = s.indexOf("\n", i);
      i = j < 0 ? s.length : j;
    } else {
      const r = c === "<" || c === ">" || (c === "&" && s[i + 1] === ">") ? s.slice(i).match(REDIRECTION) : null;
      if (r) {
        // A number just before it is its file descriptor, not a word.
        if (word !== null && /^\d+$/.test(word) && !quoted) word = null;
        end();
        redirect = r[0];
        i += r[0].length;
        continue;
      }
      const op = s.slice(i).match(OPERATOR)?.[0];
      if (!op) {
        add(c, true);
        i++;
        continue;
      }
      end();
      redirect = null;
      tokens.push({ op });
      i += op.length;
      if (op !== "\n") continue;
      // A heredoc's lines follow the line that opened it, up to its delimiter.
      for (const h of heredocs.splice(0)) {
        const lines = [];
        while (i < s.length) {
          const nl = s.indexOf("\n", i);
          const line = s.slice(i, nl < 0 ? s.length : nl);
          i = nl < 0 ? s.length : nl + 1;
          if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
          lines.push(line);
        }
        const body = lex(lines.join("\n"));
        tokens.push(...body.tokens.map(({ expands, ...t }) => t), { op: "\n" });
        // Braces and wildcards are not expanded in a heredoc's lines.
        if (!h.quoted) for (const k of ["backtick", "substitution", "variable"]) found[k] ||= body.found[k];
      }
    }
  }
  end();
  return { tokens, found };
}

/**
 * A command split into words as bash reads them, one list per command between operators and new lines;
 * every word that is gh or git by any path read as `gh` and `git`, wherever it stands, as the bare words are.
 */
function commands(command) {
  const out = [[]];
  for (const t of lex(command).tokens) {
    if (t.op) out.push([]);
    else out.at(-1).push(t.word);
  }
  return out.filter((c) => c.length).map((words) => words.map(vcsWord));
}

/**
 * The texts the rules read: the command as written, its words as bash reads them re-joined with single
 * spaces (new lines as `;`), and each command's words alone, with `|`, `;` and `&` inside a word made
 * spaces so a quoted one does not end a rule's reach.
 */
export function readings(command) {
  const { tokens } = lex(command);
  const whole = tokens.map((t) => (t.op === "\n" ? ";" : (t.op ?? t.word))).join(" ");
  return [...new Set([command, whole, ...commands(command).map((words) => words.join(" ").replace(/[|;&]/g, " "))])];
}

/** git's own options that take their value as the next word, before the subcommand. */
const GIT_VALUED = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
/** Whether a word is a long option git reads as `name`: git takes any unique prefix of one (`--tag` for `--tags`). */
function longOption(word, name) {
  const opt = word.split("=")[0];
  return opt.length > 2 && name.startsWith(opt);
}

/** git push's options that take their value as the next word. */
const PUSH_VALUED = new Set(["--repo", "--receive-pack", "--exec", "-o", "--push-option"]);

/** How a run pushes from a submodule: from inside it, its branch named outright. */
const subPush = (branch) => `git push origin HEAD:${branch || "<branch>"}`;

/**
 * Why a `git push` is refused, or null. With the run's own branch known, a push names that branch,
 * `HEAD` or nothing; it never names the base branch, deletes a branch, pushes several or pushes tags.
 * In a submodule (`submodule`, its path), a push names a remote and the run's branch as its
 * destination, outright: nothing there keeps HEAD off the submodule's main, as git's one branch per
 * worktree does in the run's own repository.
 */
function pushRefusal(words, baseBranch, branch, submodule = "") {
  let i = words.indexOf("git");
  if (i < 0) return null;
  let elsewhere = false;
  for (i++; i < words.length && words[i].startsWith("-"); i++) {
    if (["-C", "--git-dir", "--work-tree"].includes(words[i].split("=")[0])) elsewhere = true;
    if (GIT_VALUED.has(words[i])) i++;
  }
  if (words[i] !== "push") return null;
  if (elsewhere) return `pushing from another checkout is refused; push from your worktree, or from a submodule: cd into it in a command of its own, then ${subPush(branch)} alone on its line`;
  if (submodule && !branch) return `this run names no branch of its own, so nothing is pushed from the submodule ${submodule}`;
  const args = words.slice(i + 1);
  const positional = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (["--all", "--mirror", "--delete", "--prune", "--branches"].some((o) => longOption(a, o)) || /^-[a-zA-Z]*d/.test(a)) return "that push deletes or reaches other branches; push your own branch only";
    if (longOption(a, "--tags") || longOption(a, "--follow-tags")) return "pushing tags is refused: a tag can start a release; push your own branch only";
    if (PUSH_VALUED.has(a)) k++;
    else if (!a.startsWith("-")) positional.push(a);
  }
  const named = `in a submodule, name the branch: ${subPush(branch)}`;
  if (submodule && positional.length < 2) return named;
  for (const spec of positional.slice(1)) {
    if (spec === "tag" || spec.includes("refs/tags/")) return "pushing tags is refused: a tag can start a release; push your own branch only";
    if (spec.startsWith("+")) return "force-pushing is refused; use --force-with-lease on your own branch";
    const parts = spec.split(":");
    if (parts.length > 1 && parts[0] === "") return "deleting a branch by pushing is refused";
    const dst = parts.at(-1).replace(/^refs\/heads\//, "");
    if (baseBranch && dst === baseBranch) return `pushing to ${baseBranch} is refused; push your branch and open a pull request`;
    if (dst === "HEAD" && parts.length === 1) {
      if (submodule) return named;
      continue;
    }
    if (branch && dst !== branch) return `pushing to ${dst} is refused; this run pushes ${branch} only`;
  }
  return null;
}

/**
 * What runs outside the sandbox: with Claude Code, gh and these git subcommands (`UNSANDBOXED` in
 * `src/adapters/claude.ts`), when the line is that one command alone. Claude Code 2.1.295 runs a line
 * with `;`, `&&`, a pipe, a redirection or `$(…)` in its sandbox whole, but expands a plain `$NAME`
 * outside it. What they could run, read or reach there is refused here, whatever the line.
 */
const GIT_OUTSIDE = new Set(["push", "fetch", "pull", "ls-remote", "commit"]);
/** Words before a program that leave it the program. */
const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time", "nice", "xargs", "builtin"]);
/** The wrappers' options that take their value as the next word (`nice -n 5`, `exec -a name`, `env -u NAME`). */
const WRAPPER_VALUED = { env: ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"], nice: ["-n", "--adjustment"], exec: ["-a"], time: ["-o", "--output", "-f", "--format"], xargs: ["-n", "-I", "-L", "-P", "-s", "-E", "-d", "-a"] };
/** The shell's words that come before a command and leave the next word its program. */
const SHELL_WORDS = new Set(["{", "}", "(", "!", "if", "then", "else", "elif", "do", "while", "until"]);
/** `$TMPDIR` or `${TMPDIR}` at the start of a path, written plainly (not `${TMPDIR/…}`, which rewrites it). */
const TMPDIR_START = /^(\$TMPDIR|\$\{TMPDIR\})(?=\/)/;
/** Shells that run a command line given as a string with `-c`. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** The options of git's remote subcommands that take their value as the next word, so it is not taken for the remote. */
const FETCH_VALUED = ["--depth", "--deepen", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "-o", "--server-option", "--negotiation-tip", "--refmap", "-X", "--strategy-option"];
const GIT_SUB_VALUED = { fetch: FETCH_VALUED, pull: FETCH_VALUED, "ls-remote": ["--sort", "-o", "--server-option"], push: [...PUSH_VALUED] };
/** Options with which git runs a program it is given, or the submodules' own setup. */
const GIT_RUNS = /^(--upload-pack|--receive-pack|--exec|--recurse-submodules|-s|--strategy)(=|$)/;

/** Whether a command's program is a word bash would expand by braces or wildcards (`{gh,} pr merge 4`), which no rule could read. */
function madeUpProgram(command) {
  let words = [];
  for (const t of [...lex(command).tokens, { op: "\n" }]) {
    if (!t.op) {
      words.push(t);
      continue;
    }
    if (words[programAt(words.map((w) => w.word))]?.expands) return true;
    words = [];
  }
  return false;
}

/** The program a command's words run and its arguments, past what `programAt` steps over. */
function program(words) {
  const i = programAt(words);
  return { name: basename(words[i] ?? ""), args: words.slice(i + 1) };
}

/**
 * The command lines a command's words hand a shell as strings: every word after a shell's `-c` (alone
 * or with other options, `-lc`), the command string and what follows it read alike, and what `eval`
 * runs, its words joined with spaces.
 */
function shellStrings(words) {
  const { name, args } = program(words);
  if (name === "eval") return args.length ? [args.join(" ")] : [];
  if (!SHELLS.has(name)) return [];
  const at = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
  return at < 0 ? [] : args.slice(at + 1).filter((a) => !/^[-+]/.test(a));
}

/** Whether a command's program is a variable, `$(…)` or backticks (`$X push`), which the shell works out when it runs and no rule could read; `$TMPDIR` is let through. */
function variableProgram(words) {
  return /[$`]/.test((words[programAt(words)] ?? "").replace(TMPDIR_START, ""));
}

/**
 * Whether a file a command outside the sandbox reads is one a session could read itself: in the
 * worktree (`cwd`) or the run's own temp folder (`tmp`, the session's `TMPDIR`; never the machine's
 * temp folders as a whole), named plainly (no `~`, variable but `$TMPDIR`, wildcard or `..`); with
 * `cwd` known, where it leads once links are followed too.
 */
export function plainFile(file, cwd = "", tmp = process.env.TMPDIR ?? "") {
  if (file === "-") return true;
  const own = tmp.replace(/\/+$/, "");
  if (!own && TMPDIR_START.test(file)) return false;
  const named = file.replace(TMPDIR_START, own);
  if (/[$`~*?[\]{}]/.test(named) || named.split("/").includes("..")) return false;
  const roots = [cwd, own].filter(Boolean).flatMap((r) => {
    try {
      return [r, realpathSync(r)];
    } catch {
      return [r];
    }
  });
  const inside = (p) => roots.some((r) => p === r || p.startsWith(`${r}${sep}`));
  if (isAbsolute(named) && !inside(named)) return false;
  if (!cwd) return true;
  try {
    return inside(realpathSync(resolve(cwd, named)));
  } catch {
    return true;
  }
}

/** The values a command's words give a flag: `--file x`, `--file=x`, `-F x`, `-Fx`, `-aF x`. `valued`: the short flags that take a value. */
function optionValues(args, longs, shorts, valued = shorts) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--") break;
    if (a.startsWith("--")) {
      const [name, value] = a.split(/=(.*)/s);
      if (longs.includes(name)) out.push(value ?? args[++k] ?? "");
      continue;
    }
    if (!/^-[A-Za-z]/.test(a)) continue;
    for (let c = 1; c < a.length; c++) {
      if (!valued.includes(a[c])) continue;
      const value = a.slice(c + 1) || args[++k] || "";
      if (shorts.includes(a[c])) out.push(value);
      break;
    }
  }
  return out;
}

/** Why a git command that runs outside the sandbox is refused, or null. `remotes`: the remotes it may name, when known. */
function gitOutsideRefusal(args, { cwd, tmp, remotes }) {
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) if (GIT_VALUED.has(args[i])) i++;
  const sub = args[i];
  if (!GIT_OUTSIDE.has(sub)) return null;
  if (args.slice(0, i).some((a) => !["--no-pager", "-P", "--no-optional-locks"].includes(a))) return "git's options before the subcommand are refused on a git command that runs outside the sandbox: to run one in a submodule, cd into it in a command of its own, then run the git command alone on its line";
  const rest = args.slice(i + 1);
  if (sub === "commit") {
    const files = optionValues(rest, ["--file", "--template", "--pathspec-from-file"], ["F", "t"], ["F", "t", "m", "c", "C"]);
    return files.some((f) => !plainFile(f, cwd, tmp)) ? "git commit reads that file outside the sandbox: write the message with -m, or to a file in the worktree or in $TMPDIR, the run's own temp folder" : null;
  }
  if (rest.some((a) => GIT_RUNS.test(a)) || (sub === "ls-remote" && rest.includes("-u"))) return `that git ${sub} option runs a program outside the sandbox`;
  if (rest.some((a) => /^--repo(=|$)/.test(a))) return `git ${sub} --repo is refused: name the remote`;
  const valued = new Set(GIT_SUB_VALUED[sub]);
  let remote;
  for (let k = 0; k < rest.length && remote === undefined; k++) {
    if (valued.has(rest[k])) k++;
    else if (!rest[k].startsWith("-")) remote = rest[k];
  }
  if (remote === undefined) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote) || (remotes && !remotes.includes(remote))) return `git ${sub} from or to ${remote} is refused: name one of the repository's remotes${remotes?.length ? ` (${remotes.join(", ")})` : ""}`;
  return null;
}

/** Why a gh command, which runs outside the sandbox, is refused, or null; which commands it may run at all is `ghRefusal`'s. */
function ghOutsideRefusal(args, { cwd, tmp }) {
  const [top, sub] = positionals(args, GH_GLOBAL_VALUED);
  if (top === undefined) return null;
  if (args.some((a) => /^--hostname(=|$)/.test(a)) || (top === "api" && sub?.includes("://"))) return "gh reaches github.com only";
  const files = top === "api" ? [...optionValues(args, ["--input"], []), ...optionValues(args, ["--field"], ["F"]).flatMap((f) => (f.includes("=@") ? [f.slice(f.indexOf("=@") + 2)] : []))] : optionValues(args, ["--body-file", "--recover", "--notes-file"], ["F"]);
  return files.some((f) => !plainFile(f, cwd, tmp)) ? "gh reads that file outside the sandbox: use a file in the worktree or in $TMPDIR, the run's own temp folder" : null;
}

/**
 * Why a line with a command that runs outside the sandbox is refused, or null. A plain variable and
 * backticks are expanded outside it, with the owner's rights; `$TMPDIR` alone is let through. A
 * variable set for the command (`GIT_DIR=…`) would point it elsewhere, but `GH_REPO`, checked on its
 * own. `ownRepo`: false when the session's folder is neither the run's own repository nor a submodule
 * the daemon checked out, such as one made inside the worktree, whose config could name a program git
 * runs (`gpg.program`, `core.sshCommand`, …); `otherRepo` then says why for a submodule refused (`submoduleAt`).
 */
function outsideRefusal(command, options) {
  let outside = false;
  for (const words of commands(command)) {
    const { name, args } = program(words);
    const why = name === "git" ? gitOutsideRefusal(args, options) : name === "gh" ? ghOutsideRefusal(args, options) : null;
    if (why) return why;
    const here = name === "gh" || (name === "git" && args.some((a) => GIT_OUTSIDE.has(a)));
    const set = words.slice(0, words.length - args.length - 1);
    if (here && set.some((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w) && !w.startsWith("GH_REPO="))) return "a variable set for a gh or git command that runs outside the sandbox is refused";
    outside ||= here;
  }
  if (!outside) return null;
  if (options.ownRepo === false) return options.otherRepo || "gh and git commands that run outside the sandbox run only in the run's own repository or a submodule the base branch declares, not in another repository inside the worktree: cd back to the worktree";
  const live = liveExpansions(command);
  // A live command substitution makes Claude Code sandbox the whole line.
  if (live.substitution) return null;
  if (live.backtick) return "backticks in a gh or git command that runs outside the sandbox are refused: write the text out, or put it in single quotes";
  if (live.variable) return "a variable in a gh or git command that runs outside the sandbox is refused: write its value out";
  if (live.brace) return BRACES;
  if (live.glob) return WILDCARDS;
  return null;
}

/**
 * What the shell would expand in a command, read as bash reads it: a backtick, a `$(…)` or a `$NAME`
 * (but `$TMPDIR`) outside single quotes and ANSI-C quotes, minding double quotes and backslash escapes.
 */
export function liveExpansions(command) {
  return lex(command).found;
}

/** What each git subcommand that commits says to do instead, with commit signing on. */
const SIGNING_HINTS = {
  merge: "run git merge --no-commit --no-ff <ref>, resolve any conflicts, then git commit --no-edit",
  "cherry-pick": "run git cherry-pick --no-commit <commit>, resolve any conflicts, then git commit",
  revert: "run git revert --no-commit <commit>, resolve any conflicts, then git commit",
  rebase: "bring the base in with git merge --no-commit --no-ff origin/<base>, then git commit --no-edit",
  am: "apply the patch with git apply --3way <patch>, then git commit",
};
/** The options with which each of them makes no commit. `n`: cherry-pick's and revert's short --no-commit, alone or with others (`-xn`). */
const NO_COMMIT = {
  merge: ["--no-commit", "--squash", "--ff-only", "--abort", "--quit"],
  "cherry-pick": ["--no-commit", "--abort", "--quit"],
  revert: ["--no-commit", "--abort", "--quit"],
  rebase: ["--abort", "--quit", "--show-current-patch", "--edit-todo"],
  am: ["--abort", "--quit", "--show-current-patch"],
};

/**
 * Why a command is refused when commits are signed (`commit.gpgsign`), or null. Only `git commit`
 * runs outside the sandbox, where the key and its agent are; git merge, cherry-pick, revert, rebase
 * and am commit inside it and fail to sign, and so does git commit on a line Claude Code sandboxes
 * whole. Each is answered with the way through git commit.
 */
export function signingRefusal(command) {
  const lines = commands(command);
  for (const words of lines) {
    const { name, args } = program(words);
    if (name !== "git") continue;
    let i = 0;
    for (; i < args.length && args[i].startsWith("-"); i++) if (GIT_VALUED.has(args[i])) i++;
    const sub = args[i];
    const rest = args.slice(i + 1);
    if (sub === "commit") {
      const unquoted = command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "");
      if (lines.length > 1 || /[<>]/.test(unquoted) || liveExpansions(command).substitution) return "commits are signed, and git commit signs only on a line of its own, which runs outside the sandbox: run it alone, with the message in -m or in a file in the worktree or in $TMPDIR (-F), never $(…) or a heredoc";
      continue;
    }
    const hint = SIGNING_HINTS[sub];
    if (!hint) continue;
    const short = (sub === "cherry-pick" || sub === "revert") && rest.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a));
    if (short || rest.some((a) => NO_COMMIT[sub].includes(a))) continue;
    return `commits are signed, and git ${sub} commits inside the sandbox, where the key is closed: ${hint} on a line of its own, which runs outside the sandbox and signs`;
  }
  return null;
}

/** git's options before `commit` or `push` that leave it the same command, as outside the sandbox lets them (`gitOutsideRefusal`). */
const COMMIT_LEADS = ["--no-pager", "-P", "--no-optional-locks"];

/** What the guard runs itself for a Codex session: a commit (its signing key and what its hooks write are closed in the sandbox) and a push (its login and `~/.ssh` are). */
export const LONE_VERBS = ["commit", "push"];

/**
 * A Codex session's `git commit` or `git push` the guard runs itself, outside the sandbox (`--commit`),
 * as Claude Code runs a lone one there: the line is git commit or git push alone, git named plainly, nothing before or after
 * it (no `;`, `&&`, pipe, redirection, new line), nothing the shell would work out (`$(…)`, backticks,
 * a variable but `$TMPDIR`, braces, wildcards). Null for any other line, which runs in the sandbox as
 * it would; `{ args, verb }`, git's arguments as bash would pass them, `$TMPDIR` put in; `{ why }` for a
 * lone one the guard cannot pass on as bash would (`$TMPDIR` beside single quotes, a `~`). What a push
 * may name is `refusal`'s, checked before. One `-C <path>` before the verb is taken out of `args` and
 * given as `dir`: a commit or push in a submodule of the worktree (`submoduleOf`), which the guard makes
 * through a git folder of its own (`submoduleGit`).
 */
export function loneGit(command, tmp = process.env.TMPDIR ?? "") {
  const line = command.trim();
  const { tokens, found } = lex(line);
  if (!tokens.length || tokens.some((t) => t.op || t.expands)) return null;
  if (found.backtick || found.substitution || found.variable || found.brace || found.glob) return null;
  if (/[<>]/.test(line.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ""))) return null;
  let words = tokens.map((t) => t.word);
  if (words[0] !== "git") return null;
  let i = 1;
  let at = -1;
  for (; COMMIT_LEADS.includes(words[i]) || words[i] === "-C"; i++) {
    if (words[i] !== "-C") continue;
    if (at > 0 || !words[i + 1] || words[i + 1].startsWith("-")) return null;
    at = i++;
  }
  const verb = words[i];
  if (!LONE_VERBS.includes(verb)) return null;
  if (words.some((w) => /\$\{TMPDIR\}|\$TMPDIR(?![A-Za-z0-9_])/.test(w))) {
    if (!tmp || line.includes("'")) return { why: `write $TMPDIR's path out in this git ${verb}: shogun-flow runs it outside the sandbox and cannot tell a quoted $TMPDIR from one bash would expand` };
    words = words.map((w) => w.replace(/\$\{TMPDIR\}|\$TMPDIR(?![A-Za-z0-9_])/g, tmp));
  }
  if (words.some((w) => w.startsWith("~"))) return { why: `write the path out instead of ~ in this git ${verb}: shogun-flow runs it outside the sandbox, without a shell` };
  if (at < 0) return { args: words.slice(1), verb };
  return { args: [...words.slice(1, at), ...words.slice(at + 2)], verb, dir: words[at + 1] };
}

/** How long a commit or push the guard runs may take, its hooks included (a pre-push hook may run the tests). The hook that runs it is given more (`COMMIT_HOOK_TIMEOUT_S` in codex.ts). */
export const COMMIT_TIMEOUT_MS = 300_000;
/** The most of a commit's output handed back to the session. */
const COMMIT_OUTPUT_MAX = 4_000;

/**
 * Makes a commit outside the sandbox: git with `args` in `cwd`, with `pinned` set for it (the hooks
 * pinned to the git folder's own and `GIT_SAFE`, as `hooksPinned` gives them), no editor and no
 * prompt. Its exit status and its output, stdout then stderr, cut to the last `COMMIT_OUTPUT_MAX` characters.
 */
export function runCommit(args, { cwd, pinned = {}, env = process.env, timeoutMs = COMMIT_TIMEOUT_MS }) {
  const r = spawnSync("git", args, { cwd, env: { ...env, ...pinned, GIT_EDITOR: "true", GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 });
  const output = [r.stdout, r.stderr, r.error ? `git did not finish: ${r.error.message}` : ""]
    .map((t) => (t ?? "").trim())
    .filter(Boolean)
    .join("\n");
  return { code: r.error ? 1 : (r.status ?? 1), output: output.length > COMMIT_OUTPUT_MAX ? `…${output.slice(-COMMIT_OUTPUT_MAX)}` : output };
}

/**
 * What the session reads as the command's result: git's output and whether to run it again. `rel`: the
 * submodule it was made in (`submoduleGit`), whose hooks never run, and whose new commit the worktree
 * records only once added by name: the pinned `diff.ignoreSubmodules=all` hides it from `git commit -a`.
 */
export function gitResult({ code, output }, verb = "commit", rel = "") {
  const done = verb === "push" ? `The push is done${rel ? ` from ${rel}` : ""}` : `The commit is made${rel ? ` in ${rel}` : ""}`;
  const sub = rel ? ` No hook ran: shogun-flow runs none of a submodule's.${verb === "commit" ? ` To record it in the worktree, run git add ${rel}, then git commit alone on its line; git commit -a leaves a submodule out here.` : ""}` : "";
  const after = code === 0 ? `${done}: this is the command's own result, do not run it again.${sub}` : `It exited with status ${code}: fix what it says, then run git ${rel ? `-C ${rel} ` : ""}${verb} again, alone on its line.`;
  return `shogun-flow ran this ${verb} outside the sandbox: ${output || "(no output)"}\n${after}`;
}

/** What a run's `shogun-issue` does: list and view issues, file one, comment on one. */
export const ISSUE_VERBS = ["list", "view", "create", "comment"];
const ISSUE_ALONE = "shogun-issue runs alone on its line, its words plain or in single quotes: no ;, &&, |, redirection, $(…), backticks, ~ or variable but $TMPDIR";
const ISSUE_USAGE = "shogun-issue takes list, view <id>, create --title '<title>' --body-file <file> or comment <id> --body-file <file>";
/** A piece of a `shogun-issue` line: single-quoted text on one line, `$TMPDIR`, plain characters, which bash takes as they are; or the blanks between words. */
const ISSUE_PIECE = /'([^'\n]*)'|(\$\{TMPDIR\}|\$TMPDIR(?![A-Za-z0-9_]))|([A-Za-z0-9@%._/:=,+-]+)|([ \t]+)/y;

/**
 * A run's `shogun-issue` line when it is that command alone, as `loneGit` reads a lone git line:
 * `shogun-issue` named plainly, then words made of plain characters, `$TMPDIR` and single-quoted text
 * on one line, and nothing else (no `;`, `&&`, pipe, redirection, new line, `$(…)`, backtick, `~` or
 * other variable). Null for any other line; `{ args }`, its words after `shogun-issue` as bash would
 * pass them, `$TMPDIR` put in; `{ why }` for a lone one naming a `$TMPDIR` that is not known.
 */
export function loneIssue(command, tmp = process.env.TMPDIR ?? "") {
  const line = command.trim();
  if (!/^shogun-issue(?=[ \t]|$)/.test(line)) return null;
  const words = [];
  let word = null;
  let unknown = false;
  for (let i = 0; i < line.length; ) {
    ISSUE_PIECE.lastIndex = i;
    const m = ISSUE_PIECE.exec(line);
    if (!m) return null;
    i = ISSUE_PIECE.lastIndex;
    if (m[4] !== undefined) {
      if (word !== null) words.push(word);
      word = null;
    } else if (m[2] !== undefined) {
      unknown ||= !tmp;
      word = (word ?? "") + tmp;
    } else word = (word ?? "") + (m[1] ?? m[3]);
  }
  if (word !== null) words.push(word);
  if (unknown) return { why: "write $TMPDIR's path out in this shogun-issue line: shogun-flow cannot tell where it is" };
  return { args: words.slice(1) };
}

/**
 * Why a run's line naming `shogun-issue` is refused, or null: it runs outside the sandbox (it reaches
 * the daemon), so it must be that command alone (`loneIssue`), with a verb it knows, and every
 * `--body-file` a file in the worktree or the run's temp folder (`tmp`), wherever links lead, not named
 * like a secret (`names`, `SECRET_NAMES`' globs): what it reads goes to the tracker, maybe a public one.
 * `cwd`: where a relative path is read from. A line naming no `shogun-issue` is not its to judge.
 */
export function issueRefusal(command, worktree, tmp = process.env.TMPDIR ?? "", { cwd = worktree, names = [] } = {}) {
  if (!commands(command).some((words) => program(words).name === "shogun-issue")) return null;
  const lone = loneIssue(command, tmp);
  if (!lone) return ISSUE_ALONE;
  if (lone.why) return lone.why;
  if (!ISSUE_VERBS.includes(lone.args[0])) return ISSUE_USAGE;
  const roots = [worktree, tmp].filter(Boolean).flatMap((r) => [r, realOr(r)]);
  const inside = (p) => roots.some((r) => p === r || p.startsWith(`${r}${sep}`));
  const named = names.map((g) => new RegExp(`^${esc(g).replace(/\\\*/g, ".*")}$`, "i"));
  for (const file of optionValues(lone.args, ["--body-file"], [])) {
    const path = resolve(cwd || worktree, file);
    const real = realOf(path) ?? "";
    if (!file || !inside(path) || !inside(real)) return "shogun-issue reads --body-file only from a file in the worktree or in $TMPDIR, the run's own temp folder";
    if ([path, real].some((p) => named.some((re) => re.test(basename(p))))) return "that file is named like a secret (.env, a key): shogun-issue never sends one to the tracker";
  }
  return null;
}

/** How long the guard waits for a `shogun-issue` it runs itself: the command gives the daemon a minute. Codex gives its hook more (`ISSUE_HOOK_TIMEOUT_S` in codex.ts). */
export const ISSUE_TIMEOUT_MS = 75_000;
/** The most of its output handed back to the session. */
const ISSUE_OUTPUT_MAX = 16_000;

/**
 * Runs a Codex session's lone `shogun-issue` outside the sandbox, which closes this machine and so the
 * daemon: the run's own wrapper (`bin/shogun-issue` in `runDir`, which the session cannot write) with
 * `args`, in `cwd`. Its exit status and its output, stdout then stderr, cut to `ISSUE_OUTPUT_MAX`.
 */
export function runIssue(args, { runDir, cwd, env = process.env, timeoutMs = ISSUE_TIMEOUT_MS }) {
  if (!runDir) return { code: 1, output: "this session has no shogun-issue" };
  const r = spawnSync(join(runDir, "bin", "shogun-issue"), args, { cwd, env, encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 });
  const output = [r.stdout, r.stderr, r.error ? `shogun-issue did not finish: ${r.error.message}` : ""]
    .map((t) => (t ?? "").trim())
    .filter(Boolean)
    .join("\n");
  return { code: r.error ? 1 : (r.status ?? 1), output: output.length > ISSUE_OUTPUT_MAX ? `${output.slice(0, ISSUE_OUTPUT_MAX)}\n… (cut short: ${output.length - ISSUE_OUTPUT_MAX} more characters)` : output };
}

/** What the session reads as a `shogun-issue` line's result: its output, and that it is the command's own. */
export function issueResult({ code, output }) {
  const after = code === 0 ? "This is the command's own result: do not run it again." : `It exited with status ${code}. This is the command's own result: do not run it again as it is; fix what it says first.`;
  return `shogun-flow ran this outside the sandbox: ${output || "(no output)"}\n${after}`;
}

/** A git folder with no `commondir` (a linked worktree's), and not in the middle of a merge, cherry-pick or revert. */
const GIT_DIR_STATE = ["commondir", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];

/** git as the guard reads a repository: no `GIT_*` variable, no file system monitor, nothing it could run. */
function gitRead(args, cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3_000 });
  } catch {
    return null;
  }
}

/**
 * The submodule of the worktree a lone `git -C <dir> commit` or push names (`loneGit`), or `{ why }`:
 * `dir`, from `cwd`, inside the worktree once links are followed; a gitlink there in the worktree's
 * index (so a repository made inside the worktree is not one); its git folder under the worktree's own
 * git folder's `modules/` or inside the worktree, never the main checkout's `.git/modules/` nor anywhere
 * else, with no `commondir` and no merge, cherry-pick or revert under way. `{ dir, rel, gitDir, name }`:
 * its real folder, its path in the worktree, its git folder, and its name in `.gitmodules` (null when
 * none names it; only the push needs it).
 */
export function submoduleOf(dir, worktree, cwd = worktree) {
  const why = { why: "git -C may name only a submodule of the worktree, from the worktree" };
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const top = real(worktree);
  const at = real(resolve(cwd, dir));
  if (!top || !at || !at.startsWith(`${top}${sep}`)) return why;
  const rel = at.slice(top.length + 1).split(sep).join("/");
  const staged = gitRead(["--literal-pathspecs", "ls-files", "--stage", "-z", "--", rel], top)?.split("\0").filter(Boolean) ?? [];
  if (staged.length !== 1 || !/^160000 [0-9a-f]+ 0\t/.test(staged[0]) || staged[0].slice(staged[0].indexOf("\t") + 1) !== rel) return why;
  const own = real(gitRead(["rev-parse", "--absolute-git-dir"], top)?.trim() || "");
  let gitDir = null;
  try {
    const dotGit = join(at, ".git");
    if (lstatSync(dotGit).isDirectory()) gitDir = real(dotGit);
    else {
      const named = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
      gitDir = named ? real(resolve(at, named)) : null;
    }
  } catch {
    return why;
  }
  const under = (root) => !!root && !!gitDir && gitDir.startsWith(`${root}${sep}`);
  if (!gitDir || !(under(own && join(own, "modules")) || under(top))) return why;
  try {
    if (!lstatSync(gitDir).isDirectory()) return why;
  } catch {
    return why;
  }
  if (GIT_DIR_STATE.some((f) => existsSync(join(gitDir, f)))) return why;
  const paths = gitRead(["config", "--file", join(top, ".gitmodules"), "--null", "--get-regexp", "^submodule\\..*\\.path$"], top) ?? "";
  const entry = paths.split("\0").find((e) => e.slice(e.indexOf("\n") + 1) === rel);
  const name = entry ? entry.slice("submodule.".length, entry.indexOf("\n") - ".path".length) : null;
  return { dir: at, rel, gitDir, name };
}

/** A value git reads as false. */
const FALSE = new Set(["false", "no", "off", "0"]);

/**
 * The keys git writes in a submodule's config on a clone, a checkout and a `git push -u`, and the
 * values each may hold (`top`: the submodule's folder, `url`: the url the repository's config names for
 * it); `branch.<b>.*` is matched apart. Every other key could run a program or send git elsewhere.
 */
const SUBMODULE_KEYS = new Map([
  ["core.repositoryformatversion", (v) => v === "0" || v === "1"],
  ["core.filemode", () => true],
  ["core.bare", (v) => FALSE.has(v.toLowerCase())],
  ["core.logallrefupdates", () => true],
  ["core.ignorecase", () => true],
  ["core.precomposeunicode", () => true],
  ["core.symlinks", () => true],
  ["core.worktree", (v, { gitDir, top }) => !!v && realOr(resolve(gitDir, v)) === realOr(top)],
  ["remote.origin.url", (v, { url }) => !!url && v === url],
  ["remote.origin.fetch", (v) => /^\+refs\/heads\/[^:]+:refs\/remotes\/origin\/[^:]+$/.test(v)],
  ["extensions.objectformat", (v) => v === "sha1" || v === "sha256"],
  ["extensions.refstorage", (v) => v === "files" || v === "reftable"],
]);

/** Config names as git's documentation spells them, for the refusal's words: `--list` prints sections and names lowercased. */
const SPELLING = new Map(["includeIf", "sshCommand", "hooksPath", "askPass", "gitProxy", "worktreeConfig", "repositoryFormatVersion", "fileMode", "logAllRefUpdates", "ignoreCase", "precomposeUnicode", "objectFormat", "refStorage", "insteadOf", "pushInsteadOf"].map((w) => [w.toLowerCase(), w]));
const spelled = (key) => {
  const parts = key.split(".");
  const at = (i) => SPELLING.get(parts[i]) ?? parts[i];
  return parts.length < 2 ? key : [at(0), ...parts.slice(1, -1), at(parts.length - 1)].join(".");
};

/**
 * Why a submodule's git config (`<gitDir>/config`, the session's to write) is refused, or null: read
 * raw, its includes not followed, only the keys git writes there on a clone, a checkout and a
 * `git push -u` pass (`SUBMODULE_KEYS`, `branch.<b>.remote` as `origin` and `branch.<b>.merge` as
 * `refs/heads/…`), with `core.worktree` at `top` and `remote.origin.url` equal to `url`. Any other key
 * is refused by its name, and so is a `commondir` or `config.worktree` beside it: git would read
 * another config than this one.
 */
export function submoduleConfigRefusal(gitDir, { url, top }) {
  for (const name of ["commondir", "config.worktree"]) {
    try {
      lstatSync(join(gitDir, name));
      return `has a ${name} in its git folder`;
    } catch {}
  }
  const file = join(gitDir, "config");
  try {
    if (!lstatSync(file).isFile()) return "has a git config that is not a file";
  } catch {
    return "has no git config";
  }
  // Read from outside any repository: in the git folder, git would read this config as its own first, includes and all.
  const listed = gitRead(["config", "--file", file, "--no-includes", "--null", "--list"], "/");
  if (listed === null) return "has a git config git cannot read";
  for (const entry of listed.split("\0").filter(Boolean)) {
    const nl = entry.indexOf("\n");
    const key = nl < 0 ? entry : entry.slice(0, nl);
    const value = nl < 0 ? "true" : entry.slice(nl + 1);
    const branch = /^branch\..+\.(remote|merge)$/.exec(key)?.[1];
    const fits = branch ? (branch === "remote" ? value === "origin" : /^refs\/heads\/./.test(value)) : SUBMODULE_KEYS.get(key)?.(value, { gitDir, url, top });
    if (fits === undefined) return `has ${spelled(key)} in its git config`;
    if (!fits) return `has ${spelled(key)} set to ${JSON.stringify(value.slice(0, 120))} in its git config`;
  }
  return null;
}

/** The identity and signing a submodule's commit takes from what git resolves in the worktree, whose config files a session cannot write. */
const SIGNING_KEYS = ["user.name", "user.email", "user.signingkey", "commit.gpgsign", "gpg.format", "gpg.program", "gpg.openpgp.program", "gpg.x509.program", "gpg.ssh.program", "gpg.ssh.defaultKeyCommand"];

/** The pairs `GIT_CONFIG_COUNT` and its keys and values set (`hooksPinned`'s), read back. */
function configPairs(pinned) {
  return Array.from({ length: Number(pinned.GIT_CONFIG_COUNT) || 0 }, (_, i) => [pinned[`GIT_CONFIG_KEY_${i}`], pinned[`GIT_CONFIG_VALUE_${i}`]]).filter(([k, v]) => typeof k === "string" && typeof v === "string");
}

/** The variables that set config pairs for one git command, above every config file. */
function configEnv(pairs) {
  return { GIT_CONFIG_COUNT: String(pairs.length), ...Object.fromEntries(pairs.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) };
}

/** `SIGNING_KEYS` as git resolves them in the worktree, the last value read winning; a key with no value is a true one. */
function signingPairs(worktree) {
  const want = new Map(SIGNING_KEYS.map((k) => [k.toLowerCase(), k]));
  const found = new Map();
  for (const entry of (gitRead(["config", "--null", "--get-regexp", "^(user|commit|gpg)\\."], worktree) ?? "").split("\0").filter(Boolean)) {
    const nl = entry.indexOf("\n");
    const key = want.get((nl < 0 ? entry : entry.slice(0, nl)).toLowerCase());
    if (key) found.set(key, nl < 0 ? "true" : entry.slice(nl + 1));
  }
  return [...found];
}

/** A branch a submodule's HEAD may be on, which the guard writes as a ref of its own: plain parts, none starting with a dot or ending in `.lock`. */
const plainBranch = (b) => /^[A-Za-z0-9._/-]+$/.test(b) && b.split("/").every((p) => p && !p.startsWith(".") && !p.endsWith(".lock") && !p.includes(".."));

/** A submodule's HEAD: `{ sha }` detached, `{ ref, sha }` on a branch, or null when it names no commit or names it oddly. */
function headOf(gitDir) {
  try {
    if (!lstatSync(join(gitDir, "HEAD")).isFile()) return null;
    const text = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(text)) return { sha: text };
    const branch = /^ref: refs\/heads\/(.+)$/.exec(text)?.[1];
    if (!branch || !plainBranch(branch)) return null;
    const sha = gitRead(["--git-dir", gitDir, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], gitDir)?.trim();
    return sha && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? { ref: `refs/heads/${branch}`, sha } : null;
  } catch {
    return null;
  }
}

/**
 * Where a lone push from a submodule goes: its HEAD to the run's own branch, as `[-u|--set-upstream]
 * [origin] [HEAD | HEAD:<branch> | <branch>]` says (a bare `<branch>` the one HEAD is on; `-u` changes
 * nothing), or `{ why }`. `args`: git's, from `push` on.
 */
export function submodulePush(args, { branch, head, rel }) {
  const form = `push from a submodule with git -C ${rel} push [-u] [origin] [HEAD], which sends its HEAD to ${branch || "the run's own branch"}`;
  if (!branch) return { why: `${form}: this run names no branch of its own` };
  const words = args.slice(args.indexOf("push") + 1).filter((a) => a !== "-u" && a !== "--set-upstream");
  if (words.some((a) => a.startsWith("-")) || words.length > 2 || (words.length && words[0] !== "origin")) return { why: form };
  const spec = words[1] ?? "HEAD";
  const onIt = head.ref === `refs/heads/${branch}`;
  if (spec === "HEAD" || spec === `HEAD:${branch}` || spec === `HEAD:refs/heads/${branch}` || (onIt && (spec === branch || spec === `refs/heads/${branch}`))) return { to: `refs/heads/${branch}` };
  return { why: form };
}

/**
 * A lone `git commit` or `git push` in a submodule of the worktree (`submoduleOf`), made outside the
 * sandbox through a git folder the guard makes under the run's folder (`runDir`, closed to every
 * session) and removes after: a config of its own, the submodule's HEAD and shallow list, and an empty
 * `hooks/`, over the submodule's index and objects. The submodule's own config and hooks, which are the
 * session's to write, are never read: the pins are `pinned`'s (`GIT_SAFE`) with the hooks at that empty
 * folder, and the identity and signing git resolves in the worktree (`signingPairs`). A commit moves the
 * submodule's ref after (`update-ref`, so its reflog has it); a push sends its HEAD to the run's branch
 * (`branch`) at the url the repository's own config names for the submodule, never its `remote.origin.url`
 * nor `.gitmodules`. `{ code, output }` as `runCommit`'s, or `{ why }` when it is refused.
 */
export function submoduleGit(sub, lone, { runDir, pinned = {}, worktree, branch = "", env = process.env, timeoutMs = COMMIT_TIMEOUT_MS }) {
  if (!runDir) return { why: `shogun-flow makes a ${lone.verb} in a submodule only for a run, and this session has no run folder` };
  const head = headOf(sub.gitDir);
  if (!head) return { why: `the submodule ${sub.rel} has no commit checked out that shogun-flow can read: check out a branch or a commit in it` };
  let push = null;
  if (lone.verb === "push") {
    const where = submodulePush(lone.args, { branch, head, rel: sub.rel });
    if (where.why) return where;
    const url = sub.name ? gitRead(["config", "--get", `submodule.${sub.name}.url`], worktree)?.trim() : "";
    if (!url) return { why: `the repository's config names no url for the submodule ${sub.rel}: run git submodule init in your own checkout` };
    if (url.startsWith("-")) return { why: `the url the repository's config names for the submodule ${sub.rel} is not one git can push to` };
    push = ["push", "--no-recurse-submodules", url, `${head.sha}:${where.to}`];
  }
  const format = gitRead(["config", "--file", join(sub.gitDir, "config"), "--get", "extensions.objectformat"], sub.gitDir)?.trim();
  const folder = mkdtempSync(join(runDir, "submodule-git-"));
  try {
    const hooks = join(folder, "hooks");
    mkdirSync(hooks);
    mkdirSync(join(folder, "refs", "heads"), { recursive: true });
    const sha256 = format === "sha256";
    writeFileSync(join(folder, "config"), `[core]\n\trepositoryformatversion = ${sha256 ? 1 : 0}\n\tbare = false\n${sha256 ? "[extensions]\n\tobjectformat = sha256\n" : ""}`);
    writeFileSync(join(folder, "HEAD"), head.ref ? `ref: ${head.ref}\n` : `${head.sha}\n`);
    if (head.ref) {
      mkdirSync(dirname(join(folder, head.ref)), { recursive: true });
      writeFileSync(join(folder, head.ref), `${head.sha}\n`);
    }
    if (existsSync(join(sub.gitDir, "shallow"))) copyFileSync(join(sub.gitDir, "shallow"), join(folder, "shallow"));
    const pins = configEnv([...configPairs(pinned).filter(([k]) => k.toLowerCase() !== "core.hookspath"), ["core.hooksPath", hooks], ...signingPairs(worktree)]);
    const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("GIT_")));
    const ours = { GIT_DIR: folder, GIT_WORK_TREE: sub.dir, GIT_INDEX_FILE: join(sub.gitDir, "index"), GIT_OBJECT_DIRECTORY: join(sub.gitDir, "objects"), ...pins };
    if (push) return runCommit(push, { cwd: sub.dir, pinned: ours, env: clean, timeoutMs });
    const made = runCommit(lone.args, { cwd: sub.dir, pinned: ours, env: clean, timeoutMs });
    if (made.code !== 0) return made;
    const read = (args) => spawnSync("git", args, { cwd: sub.dir, env: { ...clean, ...ours }, encoding: "utf8", timeout: 10_000 }).stdout?.trim() ?? "";
    const now = read(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (!now || now === head.sha) return made;
    const subject = read(["log", "-1", "--format=%s", now]);
    const moved = runCommit(["update-ref", ...(head.ref ? [] : ["--no-deref"]), "-m", `commit: ${subject}`, head.ref ?? "HEAD", now, head.sha], { cwd: sub.gitDir, pinned: { GIT_DIR: sub.gitDir, ...pins }, env: clean, timeoutMs });
    return moved.code === 0 ? made : { code: moved.code, output: `${made.output}\nthe commit ${now.slice(0, 12)} is made, but ${sub.rel}'s ${head.ref ?? "HEAD"} could not be moved to it: ${moved.output || "(no output)"}` };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * The submodule a line `cd <path> && git commit …` (or `git push`) names, as `submoduleOf` reads it, or
 * null: the guard makes that commit only as `git -C <path> commit …`, the one form it can vet.
 */
function cdSubmodule(command, worktree, cwd) {
  const lines = commands(command);
  const first = program(lines[0] ?? []);
  if (first.name !== "cd" || first.args.length !== 1 || lines.length < 2) return null;
  const verb = lines.slice(1).map((words) => program(words)).find(({ name, args }) => name === "git" && LONE_VERBS.includes(args.find((a) => !COMMIT_LEADS.includes(a)) ?? ""));
  if (!verb) return null;
  const sub = submoduleOf(first.args[0], worktree, cwd);
  return sub.why ? null : { rel: sub.rel, verb: verb.args.find((a) => !COMMIT_LEADS.includes(a)) };
}

/**
 * Why a command is refused, or null when it may run. `baseBranch`: the branch nothing pushes to.
 * `readOnly`: a session that may not push at all. `envFile`: the project's environment file, which
 * no command may name. `branch`: the run's own branch, the only one it may push to. `daemonFile`:
 * shogun-flow's `daemon.json`, whose folder (its home) no command may name, nor its `port`. `labels`:
 * shogun-flow's own, which no command adds or takes off. `project`: the repository's `owner/name`.
 * `cwd`: where the command runs, `worktree`: the run's own (`cwd` when not named), and `tmp`: the run's own temp folder (`TMPDIR`), where a file read outside the
 * sandbox may be; `remotes`: the remotes a git command outside it may name, when known; `ownRepo`: false when git run in `cwd` finds another
 * repository than the run's own (`inRepository`) or a submodule the daemon checked out (`submoduleAt`), with `otherRepo` saying why for a
 * submodule refused. `submodule`: the path of the submodule `cwd` is in, whose repository `project` and `remotes` are then, where a push
 * names the run's branch outright (`pushRefusal`). `signing`: the repository signs its commits
 * (`signsCommits`), so a commit is made through git commit alone (`signingRefusal`). `runBranch`: the
 * branch a workflow run ran on, by its id, for gh run rerun (`runBranchOf`). `issues`: a run's session,
 * which has `shogun-issue` (`SHOGUN_ISSUES`), held to `issueRefusal` with `issueNames`, the file names it reads no body from.
 * `ghReads`: a headless session that only reads (`SHOGUN_GH_READS`: triage, the CTO, the probe): no gh command that writes, no commit.
 */
export function refusal(line, options = {}, depth = 0) {
  const { baseBranch = "", readOnly = false, envFile = "", branch = "", pr = "", daemonFile = "", port = 0, labels = LABELS, project = "", cwd = "", worktree = cwd, tmp = process.env.TMPDIR ?? "", remotes, ownRepo, otherRepo = "", submodule = "", signing = false, runBranch, issues = false, issueNames = [], ghReads = false } = options;
  // env -S takes a whole command line as one word: unwrap it, so every check reads what it runs.
  const command = withAliases(line).replace(/\benv((?:\s+-[^\sS-][^\s]*|\s+--(?!split-string)[^\s]+)*)\s+(?:-S\s*|--split-string(?:=|\s+))(?:'([^']*)'|"([^"]*)"|(\S+))/g, (_, opts, a, b, c) => `env${opts ?? ""} ${a ?? b ?? c}`);
  // Every rule reads the command's words as bash reads them; the text as written is read too.
  const texts = readings(command);
  const lines = commands(command);
  // A command line handed to a shell as a string is read as a command line too, with every check.
  for (const words of lines) {
    for (const inner of shellStrings(words)) {
      if (depth >= 8) return "shells nested that deep are refused: run the command itself";
      const why = refusal(inner, options, depth + 1);
      if (why) return why;
    }
  }
  if (lines.some(variableProgram)) return "a program given as a variable, $(…) or backticks is refused: write the program's name out";
  for (const [re, why] of RULES) if (texts.some((t) => re.test(t) || re.test(withoutGhGlobals(t)))) return why;
  // GH_REPO points gh at another repository for every command after it.
  const ghRepos = [...lines.flat().filter((w) => w.startsWith("GH_REPO=")).map((w) => w.slice(8)), command.match(/\bGH_REPO=["']?([^\s"';&|]+)/)?.[1]];
  if (ghRepos.some((r) => r !== undefined && r.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") !== project)) return "pointing gh at another repository is refused";
  if (envFile && texts.some((t) => names(t, envFile))) return "reading the project's environment file is refused";
  if (daemonFile && texts.some((t) => namesPath(t, dirname(daemonFile)))) return "reaching shogun-flow itself is refused";
  if (port && texts.some((t) => new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):${port}\\b`).test(t))) return "reaching shogun-flow itself is refused";
  if (readOnly && texts.some((t) => /\bgit\b[^|;&]*\spush\b/.test(t))) return "this session only reads: pushing is refused";
  if (ghReads && lines.some((words) => program(words).name === "git" && program(words).args.includes("commit"))) return "this session only reads: committing is refused";
  if (madeUpProgram(command)) return "a program name bash would make up from braces or wildcards is refused: write it out";
  const live = liveExpansions(command);
  // After a cd on the same line, a relative path no longer resolves against `cwd`.
  const moved = lines.some((words) => ["cd", "pushd"].includes(program(words).name));
  for (const words of lines) {
    const why = pushRefusal(words, baseBranch, branch, submodule) ?? ghRefusal(words, { labels, branch, pr, project, runBranch, live, submodule, ghReads }) ?? gitRefusal(words) ?? linkRefusal(words, { cwd, worktree, moved });
    if (why) return why;
  }
  return outsideRefusal(command, { cwd, tmp, remotes, ownRepo, otherRepo }) ?? (signing ? signingRefusal(command) : null) ?? (issues ? issueRefusal(command, worktree, tmp, { cwd, names: issueNames }) : null);
}

/**
 * Why a command is refused for reaching the daemon, or null: its file (`daemon.json`), its token, or
 * its port on this machine. The hook forwarder reaches the port on its own, never through a command.
 */
export function daemonRefusal(command, daemon = {}, home = homedir()) {
  const why = "reaching shogun-flow's daemon is refused";
  for (const text of readings(command)) {
    if (/\bdaemon\.json\b/.test(text)) return why;
    if (daemon.home && pathIn(text, join(daemon.home, "token"), home)) return why;
    if (daemon.port && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[?::1?\\]?):${daemon.port}(?!\\d)`).test(text)) return why;
  }
  return null;
}

/** Whether text names a path, as it is or under `~`, `$HOME` or `${HOME}`; `*` stands for one name. */
function pathIn(text, path, home) {
  const abs = path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
  const forms = [abs];
  if (home && abs.startsWith(`${home}/`)) for (const h of ["~", "$HOME", "${HOME}"]) forms.push(`${h}${abs.slice(home.length)}`);
  return forms.some((f) => new RegExp(`${esc(f).replace(/\\\*/g, `[^/\\s'"\\\\]*`)}(?=$|[/\\s'";|&<>)\\\\])`).test(text));
}

/**
 * The closed path a command or a file edit names, or null: what Claude Code's file rules close, handed
 * to a Codex session's guard (`--closed`), as `~/.aws/**` (the folder and all in it) or a full path.
 */
export function closedIn(text, closed, home = homedir()) {
  return closed.find((c) => pathIn(text, c.replace(/\/\*\*$/, ""), home)) ?? null;
}

/**
 * Why a Read, Grep or Glob call may not read what it names, or null: a path that is, or leads through
 * a link to, one `closed` to reading (the paths Claude Code's rules close, `~/.ssh/**`, the run's
 * secret: a link in the worktree with an innocent name would pass them otherwise); a file named like
 * a secret (`names`, globs on a file name: `.env*`, `*.pem`, …) in the home folder, outside the
 * worktree or untracked in it, as Claude Code's sandbox closes them to the shell; and a Grep anywhere
 * in the home folder but the worktree, which could find a line in one. What installs put in the
 * worktree (`installed`) and in the toolchains' folders (`toolchains`, `~/…`) stays readable, and so
 * do the `open` folders inside a closed one (the run's own project folder in Claude Code's
 * `projects/`), for a path that is in one as named and where its links lead. A link is judged by
 * where it leads too.
 */
export function secretRefusal(tool, input, { worktree, names, installed = [], toolchains = [], tracked, home = homedir(), cwd = worktree, closed = [], open = [], fold = FOLDS }) {
  const res = (p) => (p === "~" || p.startsWith("~/") ? `${home}${p.slice(1)}` : resolve(cwd, p));
  const target = typeof input?.file_path === "string" ? input.file_path : typeof input?.path === "string" ? input.path : null;
  if (closed.length) {
    const why = closedRefusal(target ? res(target) : cwd, closedPatterns(closed, home, fold), fold, openRoots(open, home, fold));
    if (why) return why;
  }
  if (tool === "Glob") return null;
  const within = (p, dir) => p === dir || p.startsWith(`${dir}/`);
  const named = names.map((g) => new RegExp(`^${esc(g).replace(/\\\*/g, ".*")}$`));
  const secretName = (p) => named.some((re) => re.test(basename(p)));
  const readable = (p) => {
    if (toolchains.some((d) => within(p, res(d)))) return true;
    if (!within(p, worktree)) return false;
    const rel = p.slice(worktree.length + 1);
    return installed.some((d) => rel === d || rel.startsWith(`${d}/`) || rel.includes(`/${d}/`));
  };
  const real = realOr;
  const why = "that file looks like a secret (.env, a key) the repository does not track: sessions do not read those";
  const closedFile = (p) => {
    for (const q of new Set([p, real(p)])) {
      if (!within(q, home) || !secretName(q) || readable(q)) continue;
      if (within(q, worktree) && q !== worktree && tracked(q.slice(worktree.length + 1))) continue;
      return true;
    }
    return false;
  };
  if (tool === "Grep") {
    const at = target ? res(target) : cwd;
    for (const q of new Set([at, real(at)])) {
      if (within(q, home) && !within(q, worktree) && !readable(q)) return "Grep outside the worktree could read a secret file there: search with grep or rg in the shell, where the sandbox keeps those closed";
    }
    if (closedFile(at)) return why;
    if (typeof input?.glob === "string" && secretName(input.glob)) return "Grep over files named like secrets (.env, keys): read the tracked ones with Read";
    return null;
  }
  return target && closedFile(res(target)) ? why : null;
}

/** A path with its links resolved, or as it is when it cannot be. */
function realOr(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Whether git tracks a path, relative to the worktree. */
function trackedIn(worktree) {
  return (rel) => {
    try {
      execFileSync("git", ["ls-files", "--error-unmatch", "--", rel], { cwd: worktree, stdio: "ignore", timeout: 3_000 });
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * A path with its links followed, one name at a time: a link is followed even when what it names does
 * not exist yet (a write through it would make it there), and what does not exist is kept as named.
 * Null for a loop of links, or a name that cannot be looked at.
 */
function realOf(path, hops = 0) {
  if (hops > 40) return null;
  const names = path.split(sep).filter(Boolean);
  let at = sep;
  for (let i = 0; i < names.length; i++) {
    const next = join(at, names[i]);
    let stat;
    try {
      stat = lstatSync(next);
    } catch (e) {
      if (e?.code === "ENOENT") return join(next, ...names.slice(i + 1));
      return null;
    }
    if (stat.isSymbolicLink()) return realOf(join(resolve(at, readlinkSync(next)), ...names.slice(i + 1)), hops + 1);
    at = next;
  }
  return at;
}

/** Whether this machine's disks are taken to ignore case, as macOS's and Windows' do by default. */
const FOLDS = process.platform === "darwin" || process.platform === "win32";

/** Whether a path is a pattern's: `dir/**` the folder itself (a Grep or Glob over it) and all in it, `*` one name, else the path itself. */
function matches(path, pattern) {
  const folder = pattern.endsWith("/**");
  const base = folder ? pattern.slice(0, -3) : pattern;
  if (folder && (path === base || path.startsWith(`${base}/`))) return true;
  if (!base.includes("*")) return path === base;
  return new RegExp(`^${esc(base).replace(/\\\*/g, "[^/]*")}${folder ? "(/.*)?" : ""}$`).test(path);
}

/**
 * Why a file tool may not write where it is about to, or null: Claude Code's file tools run in its own
 * process, outside the sandbox, so they write only inside `allow` (the worktree, the run's temp
 * folder), wherever links lead, never to a `closed` path there (the worktree's `.git` pointer), and
 * never to a hard link (`hardLinked`), a file with another name the allowlist cannot see.
 */
/** A disk that ignores case takes `Settings.json` for `settings.json`: compare as it does. */
const cased = (p, fold) => (fold ? p.toLowerCase() : p);

/**
 * The `closed` patterns (`~/.aws/**`, `~/.claude/*.json`, a full path) as absolute paths, each also
 * where the links in its fixed part lead, compared as the disk does.
 */
function closedPatterns(closed, home, fold) {
  const abs = (p) => (p.startsWith("~/") ? join(home, p.slice(2)) : p);
  return closed.flatMap((c) => {
    const p = abs(c);
    const glob = p.indexOf("*");
    const fixed = glob < 0 ? p : p.slice(0, glob).replace(/\/[^/]*$/, "");
    const real = realOf(fixed);
    return [p, ...(real ? [real + p.slice(fixed.length)] : [])].map((q) => cased(q, fold));
  });
}

/**
 * Why a path may not be reached, or null: as named or where its links lead (`realOf`), it is one a
 * `shut` pattern (`closedPatterns`) names and not inside an `open` root (`openRoots`); a path whose
 * links loop cannot be told. A link from an open folder to a closed one leads out of it.
 */
function closedRefusal(path, shut, fold, open = []) {
  const real = realOf(path);
  if (real === null) return `${path} could not be followed to where it leads`;
  const opened = (p) => open.some((r) => p === r || p.startsWith(`${r}${sep}`));
  return [path, real].some((p) => shut.some((c) => matches(cased(p, fold), c)) && !opened(cased(p, fold))) ? "that path is closed to agents" : null;
}

/** The `open` folders (`~/.claude/projects/-x/**`, a folder and all in it) as absolute paths, each also where its links lead, compared as the disk does. */
function openRoots(open, home, fold) {
  const abs = (p) => (p.startsWith("~/") ? join(home, p.slice(2)) : p).replace(/\/\*\*$/, "");
  return open.flatMap((o) => [abs(o), realOf(abs(o))]).filter(Boolean).map((r) => cased(r, fold));
}

export function fileRefusal(input, { allow, closed = [], cwd = process.cwd(), home = homedir(), fold = FOLDS }) {
  const named = [input?.file_path, input?.notebook_path].filter((f) => typeof f === "string");
  if (!named.length) return "a file tool without a path is refused";
  const abs = (p) => (p.startsWith("~/") ? join(home, p.slice(2)) : p);
  const roots = allow.filter(Boolean).flatMap((r) => [resolve(abs(r)), realOf(resolve(abs(r)))]).filter(Boolean).map((p) => cased(p, fold));
  const shut = closedPatterns(closed, home, fold);
  const inside = (p) => roots.some((r) => p === r || p.startsWith(`${r}${sep}`));
  for (const file of named) {
    if (file.startsWith("~")) return "name the file by its full path";
    const path = resolve(cwd, file);
    const real = realOf(path);
    if (real === null) return `${file} could not be followed to where it leads`;
    const [p, r] = [cased(path, fold), cased(real, fold)];
    if (!inside(p) || !inside(r)) return `file tools write only in the worktree and the run's temp folder, not ${file}`;
    const why = closedRefusal(path, shut, fold);
    if (why) return why;
    // A hard link is a plain file to lstat, but its other names may be anywhere: a write would reach them all.
    if (hardLinked(real)) return `${file} is a hard link, a file with another name that may be outside the worktree: file tools do not write those; copy it (cp) and write the copy`;
  }
  return null;
}

/** Whether a path is a file with more than one name (a hard link); what is not there, or not a file, is not. */
function hardLinked(path) {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && stat.nlink > 1;
  } catch {
    return false;
  }
}

/** One argument of a `shogun-hr` command: a plain word, or single-quoted text on one line, which the shell takes as it is. */
const HR_ARG = String.raw`(?:[A-Za-z0-9@%._/:=,+-]+|'[^'\n]*')`;
const HR_COMMAND = new RegExp(String.raw`^shogun-hr(?:[ \t]+${HR_ARG})*(?:[ \t]+<<[ \t]*'([A-Za-z_]+)'\n([\s\S]*)\n\1)?$`);

/**
 * Why HR's session may not run a command, or null: it runs `shogun-hr` and nothing else, one
 * command at a time, with plain arguments and at most a quoted heredoc, which the shell does not expand.
 */
export function hrRefusal(command) {
  const m = command.trim().match(HR_COMMAND);
  // The heredoc ends at the first line that is its delimiter: a second one would end it early, and run what follows.
  if (m && (!m[1] || !m[2].split("\n").includes(m[1]))) return null;
  return "HR runs shogun-hr and nothing else, one command at a time: read files with your file tools";
}

/** Why a session that runs no command (the product manager's chat, `SHOGUN_NO_COMMANDS`) may not run this one: it may run none. */
export function noCommandRefusal() {
  return "this session runs no command: read files with your file tools; the issues are in your prompt";
}

/**
 * Why a command tool other than Bash is refused: `Monitor` runs a command in the same shell
 * environment as Bash under another name (its `ws` form opens a WebSocket from Claude Code's own
 * process), so a session's commands go through Bash, where the sandbox and the guard see them. A
 * second layer: a session's tools are an allowlist without it, and it is denied by name.
 */
export function toolRefusal(toolName) {
  return toolName === "Monitor" ? "Monitor runs commands under another name than Bash: run them with Bash" : null;
}

/** The run's repository's remotes, which only its config (closed to a session) names; undefined when they cannot be read. */
function remotesOf(worktree) {
  try {
    return execFileSync("git", ["remote"], { cwd: worktree, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3_000 }).split("\n").filter(Boolean);
  } catch {
    return undefined;
  }
}

/** The branch a workflow run ran on, asked of gh in the run's own repository; undefined when it cannot be read. */
function runBranchOf(worktree, project) {
  return (id) => {
    try {
      return execFileSync("gh", ["run", "view", id, "--json", "headBranch", "--jq", ".headBranch", ...(project ? ["-R", project] : [])], { cwd: worktree, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim() || undefined;
    } catch {
      return undefined;
    }
  };
}

/** Whether git, run in `cwd`, signs commits: `commit.gpgsign` true in any of its config files. */
export function signsCommits(cwd) {
  try {
    return execFileSync("git", ["config", "--bool", "--get", "commit.gpgsign"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3_000 }).trim() === "true";
  } catch {
    return false;
  }
}

/**
 * Whether git, run in `cwd`, finds the run's own repository (`worktree`, whose config a session cannot
 * change) and not another: one made inside the worktree, a bare one, one elsewhere. Git is asked as it
 * would find it, with no `GIT_*` variable and nothing it could run; what it cannot answer is not the run's.
 */
export function inRepository(cwd, worktree) {
  // The top level alone is not enough: a nested repository's `core.worktree` (or a `.git` file to a
  // git folder of its own) can name the run's worktree while git reads that other folder's config.
  const here = gitPlace(cwd);
  const own = gitPlace(worktree);
  return here !== null && own !== null && realOrNull(worktree) === own[0] && here.every((p, i) => p === own[i]);
}

/** A path with its links resolved, or null when it cannot be. */
function realOrNull(p) {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/** Where git, run in `dir` as the guard reads a repository (`gitRead`), finds its top level, its git folder and its common dir, each resolved; null when it cannot say. */
function gitPlace(dir) {
  const out = (gitRead(["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], dir) ?? "").split("\n").filter(Boolean).map(realOrNull);
  return out.length === 3 && out.every(Boolean) ? out : null;
}

/** The `owner/name` of a GitHub url (https, `ssh://git@github.com/…`, `git@github.com:…`, with or without `.git`), or null. */
export function githubProject(url) {
  const m = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url);
  return m && m[2] !== "." && m[2] !== ".." ? `${m[1]}/${m[2]}` : null;
}

/**
 * The submodule of the worktree git finds in `cwd`, asked as `inRepository` asks: `{ name, path, url,
 * project }` for one the daemon checked out, `{ why }` for one whose git config is refused, null for a
 * folder that is none. One is a git folder that is its own common dir (no `commondir` sending git
 * elsewhere) right under `modules/` in the worktree's own git folder (`name`: the rest of its path),
 * whose top level is inside the worktree and not the worktree itself, `cwd` in it (`path`, relative to
 * the worktree), named in the repository's shared config (`submodule.<name>.url`, closed to sessions:
 * `url`), and whose own config, the session's to reach, passes `submoduleConfigRefusal`. `project`:
 * the `owner/name` of a GitHub `url` (`githubProject`), else null.
 */
export function submoduleAt(cwd, worktree) {
  const here = gitPlace(cwd);
  const own = gitPlace(worktree);
  const root = realOrNull(worktree);
  const at = realOrNull(cwd);
  if (!here || !own || !root || !at || own[0] !== root) return null;
  const [top, gitDir, common] = here;
  const modules = join(own[1], "modules");
  if (gitDir !== common || !gitDir.startsWith(`${modules}${sep}`)) return null;
  if (!top.startsWith(`${root}${sep}`) || !(at === top || at.startsWith(`${top}${sep}`))) return null;
  const name = gitDir.slice(modules.length + 1).split(sep).join("/");
  const path = top.slice(root.length + 1).split(sep).join("/");
  const url = gitRead(["config", "--file", join(own[2], "config"), "--get", `submodule.${name}.url`], "/")?.trim();
  if (!url) return null;
  const why = submoduleConfigRefusal(gitDir, { url, top });
  if (why) return { why: `the submodule ${path} ${why}, which git does not write there: gh and git commands that run outside the sandbox do not run in it` };
  return { name, path, url, project: githubProject(url) };
}

/** The daemon's port from its `daemon.json`, or 0 when it cannot be read. */
function daemonPort(file) {
  try {
    return file ? Number(JSON.parse(readFileSync(file, "utf8")).port) || 0 : 0;
  } catch {
    return 0;
  }
}

/** A word bash takes as it is. */
const quoted = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Whether the sandbox probe may go in front of this command: the daemon asked (`SHOGUN_PROBE`), and
 * it is a plain one. A line naming gh, git or shogun-issue may be one Claude Code runs outside the sandbox, and
 * with the probe in front it would run inside, so the probe waits for the next; one run in the
 * background prints to a file, not to its own output, where the probe's result travels.
 */
export function probeable(command, { probe, background = false, timeout = null }) {
  if (typeof timeout === "number" && timeout < PROBE_MIN_TIMEOUT_MS) return false;
  return !!probe && !background && typeof command === "string" && !!command.trim() && !/\b(gh|git|shogun-issue)\b/.test(command);
}

/**
 * A Bash call's timeout (ms) covers the whole rewritten command, the probe first: one shorter than this
 * could kill the probe before it is done (each of its checks may take 20 s), so it waits for the next.
 */
export const PROBE_MIN_TIMEOUT_MS = 60_000;

/** The line that ends the probe's part of a command's output: the nonce the guard made for this run, which the session learns only from the output. */
export const probeEnd = (nonce) => `shogun-probe-end ${nonce}: the lines above are the sandbox probe's, run before your command; your command's output follows`;

/**
 * The command with the sandbox probe in front of it (`SHOGUN_PROBE`, `bin/shogun-probe.sh`), or null
 * when this one should not carry it (`probeable`). The probe prints into the command's own output,
 * which the session's hooks carry to the daemon outside the sandbox, up to a line with a nonce the
 * guard made here (`probeEnd`, kept in `probe.asked`, which the session can neither read nor write):
 * a file the session writes cannot pass for it, and whatever its command prints comes after the line.
 * The line's exit status is the command's own: when it is not zero, Claude Code reports the call as
 * failed, and the daemon reads the result from the call's transcript entry instead (`SandboxProbe.collect`).
 * `/bin/bash` by its path: the session's PATH never picks the interpreter the probe runs in. A run with
 * the project's local stack (`localStack`, the daemon's `SHOGUN_LOCAL_STACK`) tells the probe so, as
 * the guard tells it the port: its sandbox opens local ports on purpose.
 */
export function withProbe(command, { probe, nonce, port = 0, localStack = false, background = false, timeout = null }) {
  if (!nonce || !probeable(command, { probe, background, timeout })) return null;
  return `${localStack ? "SHOGUN_LOCAL_STACK=1 " : ""}/bin/bash ${quoted(probe)}${port ? ` ${port}` : ""} 2>&1 </dev/null; echo ${quoted(probeEnd(nonce))}\n${command}`;
}

/**
 * This session's first plain command is the probe's: the daemon asked (`SHOGUN_PROBE`), and it was not
 * put in front of one already. The nonce the output ends on, and the tool call it was put in front of,
 * go to `probe.asked` in the run's folder, written here, outside the sandbox, once (`wx`): the daemon
 * takes the probe's result from that call's output alone. Null when the probe went in front already.
 */
function probeOnce(env, toolUseId) {
  if (!env.SHOGUN_PROBE || !env.SHOGUN_RUN_DIR || env.SHOGUN_HR === "1") return null;
  const nonce = randomBytes(12).toString("hex");
  try {
    writeFileSync(join(env.SHOGUN_RUN_DIR, "probe.asked"), `${JSON.stringify({ at: Date.now(), nonce, ...(toolUseId ? { toolUseId } : {}) })}\n`, { flag: "wx", mode: 0o600 });
    return nonce;
  } catch {
    return null;
  }
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  let why = null;
  let payload = null;
  /** A lone git commit or push of a Codex session the guard runs itself (`--commit`). */
  let commit = null;
  /** A lone `shogun-issue` of a Codex session the guard runs itself (`--issues`). */
  let issue = null;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    // `--closed <json>`: the paths a session may not name (a Codex session's stand-in for Claude
    // Code's file rules); with `--files` the call is a file edit, and only those paths are checked.
    const at = process.argv.indexOf("--closed");
    const closed = at > 0 ? JSON.parse(process.argv[at + 1] ?? "[]") : [];
    const named = (text) => (closedIn(text, closed) ? "that path is closed to agents" : null);
    // `--allow <json>`: with `--files`, the folders a file tool may write in (Claude Code's file tools).
    const allowAt = process.argv.indexOf("--allow");
    const allow = allowAt > 0 ? JSON.parse(process.argv[allowAt + 1] ?? "[]") : null;
    const secrets = process.argv.indexOf("--secrets");
    if (secrets > 0) {
      // `--secrets <json>`: a Read, Grep or Glob call, judged against the files named like secrets and the closed paths (`--closed`).
      const rules = JSON.parse(process.argv[secrets + 1] ?? "{}");
      // `--open <json>`: the folders inside a closed one that stay readable (the run's own project folder).
      const openAt = process.argv.indexOf("--open");
      const open = openAt > 0 ? JSON.parse(process.argv[openAt + 1] ?? "[]") : [];
      const cwd = typeof payload?.cwd === "string" ? payload.cwd : process.cwd();
      const worktree = realOr(process.env.SHOGUN_WORKTREE || cwd);
      why = secretRefusal(payload?.tool_name, payload?.tool_input, { worktree, names: rules.names ?? [], installed: rules.installed, toolchains: rules.toolchains, tracked: trackedIn(worktree), home: realOr(homedir()), cwd, closed, open });
    } else if (process.argv.includes("--files")) why = allow ? fileRefusal(payload?.tool_input, { allow, closed, cwd: typeof payload?.cwd === "string" ? payload.cwd : process.cwd() }) : named(JSON.stringify(payload?.tool_input ?? ""));
    else {
      // Claude Code hands the command over as a string; Codex may as an argv list.
      const command = payload?.tool_input?.command;
      const text = Array.isArray(command) ? command.join(" ") : String(command ?? "");
      const env = process.env;
      const port = daemonPort(env.SHOGUN_PORT_FILE);
      const daemon = env.SHOGUN_PORT_FILE ? { home: dirname(env.SHOGUN_PORT_FILE), port } : {};
      const cwd = typeof payload?.cwd === "string" ? payload.cwd : process.cwd();
      // The run's own repository: the worktree the daemon names, or where the session runs.
      const worktree = env.SHOGUN_WORKTREE || cwd;
      // The command's words as bash reads them, and as written.
      const read = readings(text).join("\n");
      const vcs = /\b(git|gh)\b/.test(read);
      const remotes = vcs ? remotesOf(worktree) : undefined;
      const ownRepo = vcs && env.SHOGUN_WORKTREE ? inRepository(cwd, worktree) : undefined;
      // Anywhere else, the one other repository these commands run in is a submodule the daemon checked out.
      const found = ownRepo === false ? submoduleAt(cwd, worktree) : null;
      const declared = found && !found.why ? found : null;
      const signing = /\bgit\b[\s\S]*\b(merge|cherry-pick|revert|rebase|am|commit)\b/.test(read) && signsCommits(declared ? cwd : worktree);
      // In a submodule, gh acts on the submodule's repository and git names its one remote; one not on GitHub has no project, and no gh.
      const here = declared
        ? { project: declared.project ?? "", remotes: ["origin"], ownRepo: true, submodule: declared.path, runBranch: runBranchOf(cwd, declared.project) }
        : { project: env.SHOGUN_PROJECT, remotes, ownRepo, otherRepo: found?.why, runBranch: runBranchOf(worktree, env.SHOGUN_PROJECT) };
      // A run's session has `shogun-issue` (`SHOGUN_ISSUES`); `--names <json>`: the file names it reads no body from.
      const namesAt = process.argv.indexOf("--names");
      const names = namesAt > 0 ? JSON.parse(process.argv[namesAt + 1] ?? "[]") : [];
      const issues = env.SHOGUN_ISSUES === "1" && env.SHOGUN_HR !== "1" && env.SHOGUN_NO_COMMANDS !== "1";
      const options = { baseBranch: env.SHOGUN_BASE_BRANCH, readOnly: env.SHOGUN_READ_ONLY === "1", ghReads: env.SHOGUN_GH_READS === "1", envFile: env.SHOGUN_ENV_FILE, branch: env.SHOGUN_BRANCH, pr: /^\d+$/.test(env.SHOGUN_PR ?? "") ? env.SHOGUN_PR : "", daemonFile: env.SHOGUN_PORT_FILE, port, labels: env.SHOGUN_LABELS ? env.SHOGUN_LABELS.split(",") : LABELS, cwd, worktree, signing, issues, issueNames: names, ...here };
      // `--commit <json>`: a Codex session, whose sandbox closes the signing key, what a commit hook writes
      // outside the worktree, and git's login and `~/.ssh` for a push. A vetted git commit or push alone on its
      // line runs here, outside it, as Claude Code runs one; the json is what git is set to for it (`hooksPinned`: its hooks, `GIT_SAFE`).
      const commitAt = process.argv.indexOf("--commit");
      const writes = commitAt > 0 && env.SHOGUN_HR !== "1" && env.SHOGUN_NO_COMMANDS !== "1";
      const lone = writes ? loneGit(text, env.TMPDIR ?? "") : null;
      // With `git -C <path>`, a submodule of the worktree: the line is vetted without the -C, as run in the submodule.
      const sub = lone?.dir ? submoduleOf(lone.dir, worktree, cwd) : null;
      const vetted = () => (sub ? refusal(["git", ...lone.args].map(quoted).join(" "), { ...options, cwd: sub.dir, remotes: ["origin"], ownRepo: undefined }) : refusal(text, options));
      // `cd <submodule> && git commit` is answered with the one form the guard makes.
      const cdSub = writes && !lone ? cdSubmodule(text, worktree, cwd) : null;
      const cdWhy = cdSub ? `${cdSub.verb} in a submodule with git -C ${cdSub.rel} ${cdSub.verb} …, alone on its line: shogun-flow makes it outside the sandbox` : null;
      why = toolRefusal(payload?.tool_name) ?? sub?.why ?? cdWhy ?? (env.SHOGUN_NO_COMMANDS === "1" ? noCommandRefusal() : env.SHOGUN_HR === "1" ? hrRefusal(text) : vetted()) ?? daemonRefusal(text, daemon) ?? named(read);
      if (!why && lone) {
        if (lone.why) why = lone.why;
        else if (env.SHOGUN_READ_ONLY === "1") why = `this session only reads: ${lone.verb === "push" ? "pushing" : "committing"} is refused`;
        else commit = { args: lone.args, verb: lone.verb, cwd, worktree, sub, dir: sub ? sub.rel : (declared?.path ?? ""), pinned: JSON.parse(process.argv[commitAt + 1] ?? "{}") };
      }
      // `--issues`: a Codex session, whose sandbox closes this machine and so the daemon: a vetted `shogun-issue` alone on its line runs here, outside it, as Claude Code runs one.
      const issueLine = issues && process.argv.includes("--issues") ? loneIssue(text, env.TMPDIR ?? "") : null;
      if (!why && issueLine) {
        if (issueLine.why) why = issueLine.why;
        else issue = { args: issueLine.args, cwd };
      }
    }
  } catch {
    // An unreadable payload is not a reason to stop the agent, unless it is HR's: it may run nothing it was not let.
    if (process.env.SHOGUN_HR === "1" || process.env.SHOGUN_NO_COMMANDS === "1") why = "the command could not be read";
    // Nor a file write held to an allowlist: it may write only where it was shown to.
    if (process.argv.includes("--allow")) why = "the file tool's call could not be read";
  }
  if (why) {
    console.error(`shogun-flow refused this command: ${why}.`);
    process.exit(2);
  }
  if (commit) {
    const result = commit.sub ? submoduleGit(commit.sub, commit, { runDir: process.env.SHOGUN_RUN_DIR, pinned: commit.pinned, worktree: commit.worktree, branch: process.env.SHOGUN_BRANCH }) : runCommit(commit.args, { cwd: commit.cwd, pinned: commit.pinned });
    if (result.why) {
      console.error(`shogun-flow refused this command: ${result.why}.`);
      process.exit(2);
    }
    // The daemon writes a guard.commit event from it, through the run's own hook forwarder.
    const line = result.output.split("\n").find((l) => l.trim()) ?? "";
    try {
      spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "shogun-hook.mjs"), "GuardCommit"], { input: JSON.stringify({ hook_event_name: "GuardCommit", verb: commit.verb, exit: result.code, line: line.slice(0, 200), ...(commit.dir ? { dir: commit.dir } : {}) }), stdio: ["pipe", "ignore", "ignore"], timeout: 5_000 });
    } catch {
      /* the event is lost, not the commit */
    }
    // Codex reads a denied call's reason as the command's result: git is not run again in the sandbox.
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: gitResult(result, commit.verb, commit.sub?.rel) } }));
    process.exit(0);
  }
  if (issue) {
    // The same for shogun-issue: the daemon writes its own events for what it changes.
    const result = runIssue(issue.args, { runDir: process.env.SHOGUN_RUN_DIR, cwd: issue.cwd });
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: issueResult(result) } }));
    process.exit(0);
  }
  // The probe runs in the sandbox as the command it is put in front of: Claude Code takes the new line.
  const env = process.env;
  const command = payload?.tool_input?.command;
  const background = payload?.tool_input?.run_in_background === true;
  const timeout = typeof payload?.tool_input?.timeout === "number" ? payload.tool_input.timeout : null;
  if (!process.argv.includes("--files") && probeable(command, { probe: env.SHOGUN_PROBE, background, timeout })) {
    const nonce = probeOnce(env, typeof payload?.tool_use_id === "string" ? payload.tool_use_id : null);
    const probed = nonce && withProbe(command, { probe: env.SHOGUN_PROBE, nonce, port: daemonPort(env.SHOGUN_PORT_FILE), localStack: env.SHOGUN_LOCAL_STACK === "1", timeout });
    if (probed) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "shogun-flow's sandbox probe runs first", updatedInput: { ...payload.tool_input, command: probed } } }));
  }
  process.exit(0);
}
