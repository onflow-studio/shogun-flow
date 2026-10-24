// What the owner trusts, said once: the help, the terminal's setup question, Settings → Agent (the setup
// page's agent step) and README's "What you trust" use these words, and a test keeps them equal.

/** What the owner trusts, in one paragraph. */
export const TRUST =
  "agents' shells run in claude code's (or codex's) sandbox, where gh and git have no login and the board's port is closed. only bare gh and git lines (gh …, git push/fetch/pull/ls-remote/commit) run outside it, with your login; the guard reads each such line as bash would and allows only what a run needs, in its own repository. a bare shogun-issue line runs outside it too, but reaches only the daemon, with the run's own secret; the daemon acts on the project's tracker. everything else runs inside, where it can't act as you.";

/**
 * Codex's boundary, said plainly where Codex is chosen (the setup page's agent step, doctor) and with
 * the trust text: its sandbox keeps gh's login open on purpose, since Codex cannot run gh outside it.
 */
export const CODEX_BOUNDARY =
  "on codex, gh's token is readable from inside the sandbox by design: ~/.config/gh and the keychain stay open to it, and a script can get around the guard's rule on security, so any command of a codex session can act as you on github; .env and key files stay readable too.";

/**
 * What a project's local stack opens, said next to its switch (Settings → Agent, the setup page's
 * agent step) and as the last thing that breaks the boundary.
 */
export const LOCAL_STACK =
  "a project's local stack (agent.localStack, off unless turned on on this machine): its sessions may bind and reach every port on this machine, not only their own. that includes your other local services, a database you keep up, any local proxy that would carry traffic off the machine, and the board's port, which gives them nothing without a key. docker stays closed, so you keep the services up. on linux, claude code keeps each command on a network of its own: the app must start and be captured in one command, and your services are out of reach.";

/** What breaks that boundary, said next to it. */
export const TRUST_BREAKS = `five things break it: a github token in the project's environment file (GH_TOKEN, GITHUB_TOKEN), which gives every shell inside the sandbox your login; an mcp server the project allows (agent.mcpServers; none by default, and yours are never loaded), whose tools run outside the sandbox and the guard; a sandbox probe that found something open, which setup and shogun-flow doctor show as a warning naming it; a secret kept where the sandbox doesn't look, a tool's login it doesn't name or a token in a file not named .env, *.pem or *.key, which a session can read; and ${LOCAL_STACK} ${CODEX_BOUNDARY}`;

/** What the owner is told next to the MCP servers a project allows. */
export const MCP_WARNING = "their tools run outside the sandbox and the guard, with whatever login the server holds: through them an agent can merge, push or send data as you.";

/** Where the machine's protection ends. */
export const BOUNDARY = "the sandbox and the guard keep agents in their worktree and off shogun-flow; an agent still runs as you, with your gh login, so protect your base branch.";

/** What a Claude Code session's file tools can and cannot reach, in every mode. */
export const CLOSED_FILES =
  "claude code's file tools write only in the worktree and the run's temp folder, so never git's config, a folder on PATH or claude code's config folder (~/.claude, or the one CLAUDE_CONFIG_DIR names); they cannot read ~/.ssh, ~/.aws, ~/.gnupg, ~/.config/gh, ~/.codex, ~/.shogun, the usual tools' logins (~/.netrc, ~/.git-credentials, ~/.npmrc, ~/.docker/config.json, ~/.kube, and gcloud's, az's, op's, doctl's, fly's, netlify's and vercel's), the shell profiles, ~/Library/LaunchAgents or ~/.config/systemd, nor claude code's credentials and settings. neither they nor its shell read a .env, *.pem, *.key or ssh key in your home folder that the worktree does not track. everything else your user can read, they can read too.";

/** The two answers to how agents may act. */
export const PROMPTS_OFF = "agents act on their own, and a guard refuses known dangerous commands (merging, force-pushing, sudo, reading credentials). this is the mode shogun-flow is built for.";
export const PROMPTS_ON = "agents edit files freely, and every command they want to run becomes a card in your inbox. safer, and much slower.";

/** The review rounds: what a request for changes past `review.rounds` does. */
export const SECOND_CHANGES = "a request for changes past the review rounds hands the pull request to you and never merges";

/** `text` wrapped at `width` columns, each line after `indent`. */
function wrap(text: string, width: number, indent: string): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && indent.length + line.length + 1 + word.length > width) {
      lines.push(indent + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(indent + line);
  return lines.join("\n");
}

/** The terminal's question during setup, in the words the board uses. */
export function permissionsPrompt(): string {
  const at = "     ";
  return [
    "",
    "how may agents act? there is no default: this is yours to choose.",
    "",
    "  a  prompts off",
    wrap(`${PROMPTS_OFF} ${CLOSED_FILES}`, 78, at),
    "",
    "  b  prompts on",
    wrap(PROMPTS_ON, 78, at),
    "",
    "either way:",
    wrap(TRUST, 78, "  "),
    "",
    wrap(TRUST_BREAKS, 78, "  "),
    "",
    wrap(BOUNDARY, 78, "  "),
    "",
    "you can change this later in the board's settings.",
    "",
  ].join("\n");
}
