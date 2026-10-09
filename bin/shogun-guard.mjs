#!/usr/bin/env node
// shogun-guard: vets a shell command before an agent runs it (a PreToolUse hook). Exit 2 refuses
// the command and tells the agent why. It is a guard against known mistakes, not a sandbox.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What the guard refuses, in plain words: the help screen and the README list these rows, word for
 * word (a test keeps the three the same). Each rule below names its row.
 */
export const REFUSED = {
  merge: "merging or approving a pull request: gh pr merge, gh pr review --approve, or the same through gh api",
  push: "pushing anywhere but the run's own branch: the base branch, another branch, deleting one, force-pushing, pushing tags (--tags, --follow-tags, refs/tags/…), or pushing from another checkout (git -C)",
  labels: "adding or removing shogun-flow's own labels (ready, plan, working, review, hold) on an issue or a pull request, and editing or deleting labels",
  gh: "every gh command but what gh may do (below): issue delete or transfer, repo set-default, sync or fork, run cancel, cache delete, workflow run, pr edit of more than its title and body, pr close of another run's pull request, pr create in another repository among them; gh api writes but to the endpoints below, and graphql sent from a file",
  root: "sudo and doas",
  rm: "rm -r reaching outside the worktree, or on a path worked out when it runs ($(…), backticks, a variable)",
  credentials: "reading credentials (~/.ssh, ~/.aws, gh's, Claude Code's and Codex's logins), shogun-flow's secrets or the project's environment file",
  shogun: "reaching shogun-flow itself: its home, its daemon file, its port, its run folders, its tmux sessions, shogun-flow stop, uninstall or remove, its launchd or systemd service",
  download: "running a download: piped into a shell, or saved and then run with sh, bash, source or ./",
  outside: "gh and git commands that run outside the sandbox running a program or reading a file there: one run anywhere but the run's own repository (a repository made inside the worktree among them), git's --upload-pack, --receive-pack, --exec and its options before the subcommand, a remote that is not a named one, gh alias, extension, config, clones and downloads, a file flag outside the worktree and the temp folder, a variable or backticks, a variable set for the command",
  git: "git commands that destroy work outside the run or change how git runs: worktree remove, branch -D, update-ref, reset --hard origin/…, clean -x, remote add or set-url, aliases (-c alias.…, config alias.…), config --global",
  signing: "with commit signing on, a commit made inside the sandbox, where the key is closed: git merge, cherry-pick, revert, rebase or am that commits, and git commit on a line with others or $(…); each answered with how to commit through git commit instead",
};

/**
 * What gh may do, in plain words: the help screen and the README list these rows, word for word (a
 * test keeps the three the same). gh runs outside the sandbox, so the guard is its only boundary:
 * everything not here is refused (`GH_MAY_RUN`, `apiRefusal`).
 */
export const GH_MAY = [
  "gh pr create (in the run's own repository), view, list, status, checks, diff, comment, edit (title and body only), ready, review --comment, and close of the run's own",
  "gh issue view, list, status, comment, create, and edit (no labels)",
  "gh run view, list, watch, and rerun of a run on the run's own branch",
  "gh auth status, repo view, label list, search, status, browse (no --), help and version",
  "gh api: reads (GET, HEAD) anywhere; writes only to issue comments, pull request comments, reviews that only comment, sub-issues and blocked-by in the run's own repository; graphql queries, and of the mutations addComment, addSubIssue and addBlockedBy only",
];

const RULES = [
  [/\bgh\s+pr\s+merge\b/, "merging a pull request is the owner's decision", "merge"],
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
  [/(~|\$\{?HOME\}?|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.(ssh|aws|gnupg|netrc|npmrc|config\/gh)\b/, "reading credentials is refused", "credentials"],
  [/\.claude\/\.credentials\.json|(\.codex|\$\{?CODEX_HOME\}?)\/auth\.json/, "reading credentials is refused", "credentials"],
  [/\.shogun\/(secrets\.json|daemon\.json|token)\b|\bshogun-(secret|env)\b/, "reading shogun-flow's secrets is refused", "credentials"],
  [/\$\{?SHOGUN_(HOME|PORT_FILE|DAEMON_FILE|HOOK_SECRET|RUN_DIR|TMUX_SOCKET)\b/, "reaching shogun-flow itself is refused", "shogun"],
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
  run: new Set(["view", "list", "watch", "rerun"]),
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

/** Why a gh api call is refused, or null: reads anywhere, writes only to the endpoints and mutations a run needs. */
function apiRefusal(rest, project, live) {
  const endpoint = (positionals(rest, API_VALUED)[0] ?? "").replace(/^\/+/, "").replace(/\?.*$/, "");
  const fields = flagValues(rest, ["-f", "--raw-field", "-F", "--field"]);
  const input = flagValues(rest, ["--input"]).length > 0;
  if (endpoint === "graphql") {
    if (input || fields.some((f) => /^query=@/.test(f))) return "graphql sent from a file is refused: the guard cannot read it";
    const query = fields.filter((f) => f.startsWith("query=")).map((f) => f.slice(6)).join("\n");
    // A query the shell fills in (`"$(cat q.graphql)"`, `"$Q"`, backticks) is one the guard cannot read; graphql's own `$id` in single quotes is not.
    if (/[$`]/.test(query) && (live.substitution || live.backtick || live.variable)) return "a graphql query the shell fills in is refused: the guard cannot read it; write it out in single quotes";
    if (!/\bmutation\b/.test(query)) return null;
    // Every field called with arguments, past the operation's name: the mutations, and any field they read with arguments.
    const called = [...query.replace(/\bmutation\s+\w+/g, "mutation").matchAll(/(\w+)\s*\(/g)].map((m) => m[1]);
    const other = called.find((c) => c !== "mutation" && !API_MUTATIONS.has(c));
    return other ? `the graphql mutation ${other} isn't one a run needs: ${[...API_MUTATIONS].join(", ")} only` : null;
  }
  const method = (flagValues(rest, ["-X", "--method"]).at(-1) ?? (fields.length || input ? "POST" : "GET")).toUpperCase();
  if (method === "GET" || method === "HEAD") return null;
  const write = method === "POST" ? API_WRITES.map((re) => endpoint.match(re)).find(Boolean) : undefined;
  if (!write) return "that gh api call writes where a run has no business: it writes comments, reviews that only comment, sub-issues and blocked-by only";
  if (!ownRepository(write[1], write[2], project)) return "a gh api call that writes to another repository is refused";
  if (endpoint.endsWith("/reviews") && (input || !fields.includes("event=COMMENT") || fields.some((f) => f.startsWith("event=") && f !== "event=COMMENT"))) return "a review through gh api only comments (-f event=COMMENT): approving is the owner's decision";
  return null;
}

/**
 * Why a `gh` command is refused, or null. gh goes by an allowlist (`GH_MAY_RUN`), and within it:
 * shogun-flow's own labels, a pull request's base, another run's pull request, another repository,
 * a workflow run on another branch. `runBranch`: the branch a workflow run ran on, by its id.
 * `live`: the line's expansions the shell fills in (`liveExpansions`).
 */
function ghRefusal(words, { labels = LABELS, branch = "", project = "", runBranch, live = {} } = {}) {
  const gh = ghArgs(words);
  if (!gh) return null;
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
  const group = gh[j];
  if (group === undefined) return null;
  if (!Object.hasOwn(GH_MAY_RUN, group)) return `that gh command isn't one a run needs: gh ${group} is refused`;
  if (group === "api") return apiRefusal(gh.slice(j + 1), project, live);
  const verbs = GH_MAY_RUN[group];
  const verb = verbs ? positionals(gh.slice(j + 1), GH_GLOBAL_VALUED)[0] : undefined;
  if (verb !== undefined && !verbs.has(verb)) return `that gh command isn't one a run needs: gh ${group} ${verb} is refused`;
  const args = verb === undefined ? gh.slice(j + 1) : gh.slice(gh.indexOf(verb, j + 1) + 1);
  if (group === "browse" && args.includes("--")) return "gh browse with -- is refused";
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
    if (target && target !== branch) return "closing another run's pull request is refused; gh pr close with no number closes your own";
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

/**
 * A command split into words, roughly as the shell would: quotes taken off, redirections (`2>&1`,
 * `>/dev/null`, `&> log`) dropped, one list per command between `;`, `&&`, `||`, `|`, `&` and new lines.
 */
function commands(command) {
  const out = [[]];
  // A word's parts with nothing between them are one word, as `query='…'` is to the shell.
  let end = -1;
  for (const m of command.matchAll(/(&&|\|\|)|(\d*(?:&>>?|[<>]&|>>|>\||[<>])\s*(?:'[^']*'|"[^"]*"|[^\s'";|&<>]+)?)|([;|\n&])|'([^']*)'|"([^"]*)"|([^\s'";|&<>]+)/g)) {
    const joined = m.index === end;
    end = -1;
    if (m[2]) continue;
    if (m[1] || m[3]) out.push([]);
    else {
      const words = out.at(-1);
      const part = m[4] ?? m[5] ?? m[6];
      if (joined && words.length) words[words.length - 1] += part;
      else words.push(part);
      end = m.index + m[0].length;
    }
  }
  return out.filter((c) => c.length);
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

/**
 * Why a `git push` is refused, or null. With the run's own branch known, a push names that branch,
 * `HEAD` or nothing; it never names the base branch, deletes a branch, pushes several or pushes tags.
 */
function pushRefusal(words, baseBranch, branch) {
  let i = words.indexOf("git");
  if (i < 0) return null;
  let elsewhere = false;
  for (i++; i < words.length && words[i].startsWith("-"); i++) {
    if (["-C", "--git-dir", "--work-tree"].includes(words[i].split("=")[0])) elsewhere = true;
    if (GIT_VALUED.has(words[i])) i++;
  }
  if (words[i] !== "push") return null;
  if (elsewhere) return "pushing from another checkout is refused; push from your worktree";
  const args = words.slice(i + 1);
  const positional = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (["--all", "--mirror", "--delete", "--prune", "--branches"].some((o) => longOption(a, o)) || /^-[a-zA-Z]*d/.test(a)) return "that push deletes or reaches other branches; push your own branch only";
    if (longOption(a, "--tags") || longOption(a, "--follow-tags")) return "pushing tags is refused: a tag can start a release; push your own branch only";
    if (PUSH_VALUED.has(a)) k++;
    else if (!a.startsWith("-")) positional.push(a);
  }
  for (const spec of positional.slice(1)) {
    if (spec === "tag" || spec.includes("refs/tags/")) return "pushing tags is refused: a tag can start a release; push your own branch only";
    if (spec.startsWith("+")) return "force-pushing is refused; use --force-with-lease on your own branch";
    const parts = spec.split(":");
    if (parts.length > 1 && parts[0] === "") return "deleting a branch by pushing is refused";
    const dst = parts.at(-1).replace(/^refs\/heads\//, "");
    if (baseBranch && dst === baseBranch) return `pushing to ${baseBranch} is refused; push your branch and open a pull request`;
    if (dst === "HEAD" && parts.length === 1) continue;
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
const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time", "nice"]);

/** The options of git's remote subcommands that take their value as the next word, so it is not taken for the remote. */
const FETCH_VALUED = ["--depth", "--deepen", "--shallow-since", "--shallow-exclude", "-j", "--jobs", "-o", "--server-option", "--negotiation-tip", "--refmap", "-X", "--strategy-option"];
const GIT_SUB_VALUED = { fetch: FETCH_VALUED, pull: FETCH_VALUED, "ls-remote": ["--sort", "-o", "--server-option"], push: [...PUSH_VALUED] };
/** Options with which git runs a program it is given, or the submodules' own setup. */
const GIT_RUNS = /^(--upload-pack|--receive-pack|--exec|--recurse-submodules|-s|--strategy)(=|$)/;

/** The program a command's words run and its arguments, past variables set for it and the usual wrappers. */
function program(words) {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || WRAPPERS.has(words[i]))) i++;
  return { name: basename(words[i] ?? ""), args: words.slice(i + 1) };
}

/**
 * Whether a file a command outside the sandbox reads is one a session could read itself: in the
 * worktree (`cwd`) or the temp folder, named plainly (no `~`, variable but `$TMPDIR`, wildcard or
 * `..`); with `cwd` known, where it leads once links are followed too.
 */
export function plainFile(file, cwd = "", tmp = process.env.TMPDIR ?? "") {
  if (file === "-") return true;
  const named = file.replace(/^\$\{?TMPDIR\}?(?=\/)/, tmp.replace(/\/$/, "") || "/tmp");
  if (/[$`~*?[\]{}]/.test(named) || named.split("/").includes("..")) return false;
  const temps = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders", ...(tmp ? [tmp.replace(/\/$/, "")] : [])];
  const inside = (p, roots) => roots.some((r) => r && (p === r || p.startsWith(`${r}${sep}`)));
  if (isAbsolute(named) && !inside(named, temps)) return false;
  if (!cwd) return true;
  let real;
  try {
    real = realpathSync(resolve(cwd, named));
  } catch {
    return true;
  }
  const roots = [cwd, ...temps].flatMap((r) => {
    try {
      return [r, realpathSync(r)];
    } catch {
      return [r];
    }
  });
  return inside(real, roots);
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
function gitOutsideRefusal(args, { cwd, remotes }) {
  let i = 0;
  for (; i < args.length && args[i].startsWith("-"); i++) if (GIT_VALUED.has(args[i])) i++;
  const sub = args[i];
  if (!GIT_OUTSIDE.has(sub)) return null;
  if (args.slice(0, i).some((a) => !["--no-pager", "-P", "--no-optional-locks"].includes(a))) return "git's options before the subcommand are refused on a git command that runs outside the sandbox";
  const rest = args.slice(i + 1);
  if (sub === "commit") {
    const files = optionValues(rest, ["--file", "--template", "--pathspec-from-file"], ["F", "t"], ["F", "t", "m", "c", "C"]);
    return files.some((f) => !plainFile(f, cwd)) ? "git commit reads that file outside the sandbox: write the message with -m, or to a file in the worktree or the temp folder" : null;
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
function ghOutsideRefusal(args, { cwd }) {
  const [top, sub] = positionals(args, GH_GLOBAL_VALUED);
  if (top === undefined) return null;
  if (args.some((a) => /^--hostname(=|$)/.test(a)) || (top === "api" && sub?.includes("://"))) return "gh reaches github.com only";
  const files = top === "api" ? [...optionValues(args, ["--input"], []), ...optionValues(args, ["--field"], ["F"]).flatMap((f) => (f.includes("=@") ? [f.slice(f.indexOf("=@") + 2)] : []))] : optionValues(args, ["--body-file", "--recover", "--notes-file"], ["F"]);
  return files.some((f) => !plainFile(f, cwd)) ? "gh reads that file outside the sandbox: use a file in the worktree or the temp folder" : null;
}

/**
 * Why a line with a command that runs outside the sandbox is refused, or null. A plain variable and
 * backticks are expanded outside it, with the owner's rights; `$TMPDIR` alone is let through. A
 * variable set for the command (`GIT_DIR=…`) would point it elsewhere, but `GH_REPO`, checked on its
 * own. `ownRepo`: false when the session's folder is not the run's own repository, such as one made
 * inside the worktree, whose config could name a program git runs (`gpg.program`, `core.sshCommand`, …).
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
  if (options.ownRepo === false) return "gh and git commands that run outside the sandbox run in the run's own repository only, not in another one inside the worktree: cd back to the worktree";
  const live = liveExpansions(command);
  // A live command substitution makes Claude Code sandbox the whole line.
  if (live.substitution) return null;
  if (live.backtick) return "backticks in a gh or git command that runs outside the sandbox are refused: write the text out, or put it in single quotes";
  if (live.variable) return "a variable in a gh or git command that runs outside the sandbox is refused: write its value out";
  return null;
}

/**
 * What the shell would expand in a command, read as bash reads it: a backtick, a `$(…)` or a `$NAME`
 * (but `$TMPDIR`) outside single quotes, minding double quotes and backslash escapes.
 */
export function liveExpansions(command) {
  const found = { backtick: false, substitution: false, variable: false };
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = "";
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (quote === '"' && c === '"') quote = "";
    else if (!quote && (c === "'" || c === '"')) quote = c;
    else if (c === "`") found.backtick = true;
    else if (c === "$" && command[i + 1] === "(") found.substitution = true;
    else if (c === "$" && /[{A-Za-z_]/.test(command[i + 1] ?? "") && !/^\{?TMPDIR\b/.test(command.slice(i + 1))) found.variable = true;
  }
  return found;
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
      if (lines.length > 1 || /[<>]/.test(unquoted) || liveExpansions(command).substitution) return "commits are signed, and git commit signs only on a line of its own, which runs outside the sandbox: run it alone, with the message in -m or in a file in the worktree or the temp folder (-F), never $(…) or a heredoc";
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

/**
 * Why a command is refused, or null when it may run. `baseBranch`: the branch nothing pushes to.
 * `readOnly`: a session that may not push at all. `envFile`: the project's environment file, which
 * no command may name. `branch`: the run's own branch, the only one it may push to. `daemonFile`:
 * shogun-flow's `daemon.json`, whose folder (its home) no command may name, nor its `port`. `labels`:
 * shogun-flow's own, which no command adds or takes off. `project`: the repository's `owner/name`.
 * `cwd`: the worktree, where a file read outside the sandbox may be; `remotes`: the remotes a git
 * command outside it may name, when known; `ownRepo`: false when git run in `cwd` finds another
 * repository than the run's own (`inRepository`). `signing`: the repository signs its commits
 * (`signsCommits`), so a commit is made through git commit alone (`signingRefusal`). `runBranch`: the
 * branch a workflow run ran on, by its id, for gh run rerun (`runBranchOf`).
 */
export function refusal(command, { baseBranch = "", readOnly = false, envFile = "", branch = "", daemonFile = "", port = 0, labels = LABELS, project = "", cwd = "", remotes, ownRepo, signing = false, runBranch } = {}) {
  const plain = withoutGhGlobals(command);
  for (const [re, why] of RULES) if (re.test(command) || re.test(plain)) return why;
  // GH_REPO points gh at another repository for every command after it.
  const ghRepo = command.match(/\bGH_REPO=["']?([^\s"';&|]+)/)?.[1];
  if (ghRepo !== undefined && ghRepo.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") !== project) return "pointing gh at another repository is refused";
  if (envFile && names(command, envFile)) return "reading the project's environment file is refused";
  if (daemonFile && namesPath(command, dirname(daemonFile))) return "reaching shogun-flow itself is refused";
  if (port && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):${port}\\b`).test(command)) return "reaching shogun-flow itself is refused";
  if (readOnly && /\bgit\b[^|;&]*\spush\b/.test(command)) return "this session only reads: pushing is refused";
  const live = liveExpansions(command);
  for (const words of commands(command)) {
    const why = pushRefusal(words, baseBranch, branch) ?? ghRefusal(words, { labels, branch, project, runBranch, live }) ?? gitRefusal(words);
    if (why) return why;
  }
  return outsideRefusal(command, { cwd, remotes, ownRepo }) ?? (signing ? signingRefusal(command) : null);
}

/**
 * Why a command is refused for reaching the daemon, or null: its file (`daemon.json`), its token, or
 * its port on this machine. The hook forwarder reaches the port on its own, never through a command.
 */
export function daemonRefusal(command, daemon = {}, home = homedir()) {
  const why = "reaching shogun-flow's daemon is refused";
  if (/\bdaemon\.json\b/.test(command)) return why;
  if (daemon.home && pathIn(command, join(daemon.home, "token"), home)) return why;
  if (daemon.port && new RegExp(`(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[?::1?\\]?):${daemon.port}(?!\\d)`).test(command)) return why;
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
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  // The top level alone is not enough: a nested repository's `core.worktree` (or a `.git` file to a
  // git folder of its own) can name the run's worktree while git reads that other folder's config.
  const where = (dir) => {
    try {
      const out = execFileSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3_000 }).split("\n").filter(Boolean).map(real);
      return out.length === 3 && out.every(Boolean) ? out : null;
    } catch {
      return null;
    }
  };
  const here = where(cwd);
  const own = where(worktree);
  return here !== null && own !== null && real(worktree) === own[0] && here.every((p, i) => p === own[i]);
}

/** The daemon's port from its `daemon.json`, or 0 when it cannot be read. */
function daemonPort(file) {
  try {
    return file ? Number(JSON.parse(readFileSync(file, "utf8")).port) || 0 : 0;
  } catch {
    return 0;
  }
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  let why = null;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    // `--closed <json>`: the paths a session may not name (a Codex session's stand-in for Claude
    // Code's file rules); with `--files` the call is a file edit, and only those paths are checked.
    const at = process.argv.indexOf("--closed");
    const closed = at > 0 ? JSON.parse(process.argv[at + 1] ?? "[]") : [];
    const named = (text) => (closedIn(text, closed) ? "that path is closed to agents" : null);
    if (process.argv.includes("--files")) why = named(JSON.stringify(payload?.tool_input ?? ""));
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
      const vcs = /\b(git|gh)\b/.test(text);
      const remotes = vcs ? remotesOf(worktree) : undefined;
      const ownRepo = vcs && env.SHOGUN_WORKTREE ? inRepository(cwd, worktree) : undefined;
      const signing = /\bgit\b[\s\S]*\b(merge|cherry-pick|revert|rebase|am|commit)\b/.test(text) && signsCommits(worktree);
      why = env.SHOGUN_HR === "1" ? hrRefusal(text) : (refusal(text, { baseBranch: env.SHOGUN_BASE_BRANCH, readOnly: env.SHOGUN_READ_ONLY === "1", envFile: env.SHOGUN_ENV_FILE, branch: env.SHOGUN_BRANCH, daemonFile: env.SHOGUN_PORT_FILE, port, labels: env.SHOGUN_LABELS ? env.SHOGUN_LABELS.split(",") : LABELS, project: env.SHOGUN_PROJECT, cwd, remotes, ownRepo, signing, runBranch: runBranchOf(worktree, env.SHOGUN_PROJECT) }) ?? daemonRefusal(text, daemon) ?? named(text));
    }
  } catch {
    // An unreadable payload is not a reason to stop the agent, unless it is HR's: it may run nothing it was not let.
    if (process.env.SHOGUN_HR === "1") why = "the command could not be read";
  }
  if (why) {
    console.error(`shogun-flow refused this command: ${why}.`);
    process.exit(2);
  }
  process.exit(0);
}
