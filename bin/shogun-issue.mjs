#!/usr/bin/env node
// shogun-issue: a run session's one command to the project's tracker, GitHub or Linear alike. It asks
// the daemon, which does the tracker's work and writes an event for every change, with the run's own
// secret: the tracker's key never enters the session. It runs outside the sandbox (Claude Code's
// excluded commands, the guard for Codex), so it reads a body only from a file in the worktree or the
// run's temp folder, never one named like a secret: a secret would end up on a public issue.
import { closeSync, fstatSync, openSync, readFileSync, realpathSync, statSync, constants } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `usage:
  shogun-issue list [--search '<words>'] [--limit <n>] [--json]
                                              the open and parked issues, or those whose title matches the words in any state, each with where it stands
  shogun-issue view <id>                      one issue: its state, where it stands, labels, address, description and comments
  shogun-issue create --title '<title>' --body-file <file>
                                              files a new issue on no queue, the description read from the file
  shogun-issue comment <id> --body-file <file>
                                              comments on an issue, the text read from the file
A body file is in the worktree or in $TMPDIR, the run's own temp folder.`;

/** The most a body file may hold: the daemon refuses past 20000 characters anyway. */
const BODY_FILE_MAX = 256 * 1024;

const fail = (message) => {
  console.error(`shogun-issue: ${message}`);
  process.exit(1);
};

/** The file names no body is read from (`SECRET_NAMES`, handed over as `--names <json>` first, as the guard is handed them); null when they were not. */
function namesOf(argv) {
  if (argv[0] !== "--names") return { names: null, args: argv };
  try {
    const names = JSON.parse(argv[1] ?? "");
    return { names: Array.isArray(names) ? names.map(String) : null, args: argv.slice(2) };
  } catch {
    return { names: null, args: argv.slice(2) };
  }
}

/** Whether a file's name is one of the names, globs on one name (`.env*`), whatever its case. */
export function secretName(name, names) {
  return names.some((g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*")}$`, "i").test(name));
}

/** The options and the words around them: `--flag value` and `--flag=value`; `--json` takes none. */
function parse(args) {
  const flags = {};
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") flags.json = true;
    else if (/^--(search|limit|title|body-file)$/.test(a)) {
      if (i + 1 >= args.length) fail(`${a} takes a value`);
      flags[a.slice(2)] = args[++i];
    } else if (/^--(search|limit|title|body-file)=/.test(a)) {
      const at = a.indexOf("=");
      flags[a.slice(2, at)] = a.slice(at + 1);
    } else if (a.startsWith("-")) fail(`no option ${a}\n${USAGE}`);
    else words.push(a);
  }
  return { flags, words };
}

/**
 * The body file's text, read only where the session could read it itself: its real path (links
 * followed) in the worktree (`SHOGUN_WORKTREE`) or the run's temp folder (`TMPDIR`), a plain file with
 * one name (a hard link could be a file from anywhere), not named like a secret; and the file read is
 * the one checked, should the path change meanwhile.
 */
export function readBodyFile(file, { worktree, tmp, names, cwd = process.cwd() }) {
  if (!file) throw new Error("--body-file takes a file in the worktree or in $TMPDIR");
  const roots = [worktree, tmp].filter(Boolean).flatMap((r) => {
    try {
      return [realpathSync(r)];
    } catch {
      return [];
    }
  });
  const inside = (p) => roots.some((r) => p === r || p.startsWith(`${r}${sep}`));
  const path = resolve(cwd, file);
  let real;
  try {
    real = realpathSync(path);
  } catch {
    throw new Error(`cannot read ${file}: write the text to a file in the worktree or in $TMPDIR first`);
  }
  if (!inside(real)) throw new Error(`${file} is outside the worktree and $TMPDIR, the run's own temp folder: shogun-issue reads a body only from those`);
  if (secretName(basename(path), names) || secretName(basename(real), names)) throw new Error(`${file} is named like a secret (.env, a key): shogun-issue never reads a body from one`);
  const fd = openSync(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} is not a file`);
    if (st.nlink > 1) throw new Error(`${file} has another name somewhere (a hard link): write the text to a new file`);
    if (st.size > BODY_FILE_MAX) throw new Error(`${file} is too long for an issue`);
    // A folder on the way swapped for a link between the check and the open: the path no longer leads, inside, to the file opened.
    const now = realpathSync(path);
    const again = statSync(now);
    if (!inside(now) || secretName(basename(now), names) || again.dev !== st.dev || again.ino !== st.ino) throw new Error(`${file} changed while it was read`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

async function call(method, path, body) {
  const id = process.env.SHOGUN_RUN_ID;
  if (!id || !process.env.SHOGUN_PORT_FILE || !process.env.SHOGUN_RUN_DIR) fail("this runs inside a run's session only");
  const { port } = JSON.parse(readFileSync(process.env.SHOGUN_PORT_FILE, "utf8"));
  // The run's secret is a file in its folder, never in its environment.
  const secret = readFileSync(join(process.env.SHOGUN_RUN_DIR, "secret"), "utf8").trim();
  const res = await fetch(`http://127.0.0.1:${port}/api/hooks/${encodeURIComponent(id)}/issues${path}`, {
    method,
    // The run's own secret: the daemon takes it on this run's calls only.
    headers: { "content-type": "application/json", "x-shogun-token": secret },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  }).catch((e) => fail(`the daemon did not answer: ${e.message}`));
  const answer = await res.json().catch(() => ({ error: `the daemon answered ${res.status}` }));
  if (!res.ok) fail(answer.error ?? `the daemon answered ${res.status}`);
  return answer;
}

/** Where an issue stands, as a line says it: `closed 2026-10-02` for a closed one. */
const standsOf = (i) => (i.closed ? (i.closedAt ? `closed ${new Date(i.closedAt).toISOString().slice(0, 10)}` : "closed") : i.stands);
const labelsOf = (i) => (i.labels.length ? i.labels.join(", ") : "no labels");

/** `SKL-970  Backlog · not queued  bug, ui  Title` */
export function issueLine(i) {
  return [i.ref, [i.state, standsOf(i)].filter(Boolean).join(" · "), labelsOf(i), i.title].join("  ");
}

/** An issue whole: title, ref, state and where it stands, labels, address, description, then the comments. */
export function issueText(i, comments) {
  const head = [i.title, [i.ref, i.state, standsOf(i)].filter(Boolean).join(" · "), `labels: ${labelsOf(i)}`, i.url];
  return `${head.join("\n")}\n\n${i.body.trim() || "(no description)"}${comments == null ? "" : `\n\nComments:\n\n${comments}`}`;
}

async function main(argv) {
  const { names, args } = namesOf(argv);
  const [command, ...rest] = args;
  const parsed = parse(rest);
  const flags = parsed.flags;
  // An issue as the board writes it, `#12` (quoted, or bash reads a comment), is GitHub's 12.
  const words = parsed.words.map((w) => w.replace(/^#(?=\d+$)/, ""));
  const body = () => {
    if (!names) fail("this runs inside a run's session only, as shogun-issue");
    try {
      return readBodyFile(flags["body-file"], { worktree: process.env.SHOGUN_WORKTREE, tmp: process.env.TMPDIR, names });
    } catch (e) {
      return fail(e.message);
    }
  };
  switch (command) {
    case "list": {
      if (words.length) fail(`list takes no words: search with --search '<words>'\n${USAGE}`);
      const q = new URLSearchParams({ ...(flags.search !== undefined ? { search: flags.search } : {}), ...(flags.limit !== undefined ? { limit: flags.limit } : {}) }).toString();
      const { issues } = await call("GET", q ? `?${q}` : "");
      if (flags.json) return console.log(JSON.stringify(issues, null, 2));
      return console.log(issues.length ? issues.map(issueLine).join("\n") : flags.search ? "no issue matches" : "no open issues");
    }
    case "view": {
      if (words.length !== 1) fail("view takes one issue: shogun-issue view <id>");
      const { issue, comments } = await call("GET", `/${encodeURIComponent(words[0])}`);
      return console.log(issueText(issue, comments));
    }
    case "create": {
      if (words.length || !flags.title?.trim()) fail("create takes --title '<title>' and --body-file <file>");
      if (flags["body-file"] === undefined) fail("create takes --body-file <file>: the issue's description, written to a file in the worktree or in $TMPDIR");
      const { issue } = await call("POST", "", { title: flags.title, body: body() });
      return console.log(`filed ${issue.ref}: ${issue.url}`);
    }
    case "comment": {
      if (words.length !== 1) fail("comment takes one issue: shogun-issue comment <id> --body-file <file>");
      if (flags["body-file"] === undefined) fail("comment takes --body-file <file>: the comment, written to a file in the worktree or in $TMPDIR");
      return console.log((await call("POST", `/${encodeURIComponent(words[0])}/comment`, { body: body() })).message);
    }
    default:
      console.error(USAGE);
      process.exit(command ? 1 : 0);
  }
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) await main(process.argv.slice(2));
