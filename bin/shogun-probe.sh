#!/usr/bin/env bash
# shogun-probe: whether a session's sandbox keeps what it should closed. The first run after the
# daemon starts (or after Claude Code changes version) runs it inside its sandbox, before the role's
# work: the guard puts it in front of the session's first command, and what it prints comes back to
# the daemon in that command's output, through the session's hooks, up to a line with a nonce of the
# guard's (never from a file, which the session could write).
# By hand, from inside a sandboxed session, as a line the sandbox takes whole:
#
#   true && bash bin/shogun-probe.sh [the daemon's port]
#
# One line per check: `closed` or `OPEN` (or `skipped`, when it could not tell or does not apply), its key, what it
# tried; nothing it reads is printed. The last line is `done`. It exits 1 when one is open, 2 when it finds itself outside a sandbox (gh's
# config readable: the line `unsandboxed`), where its answers say nothing.
set -u

port=${1:-}
open=0
say() { printf '%-7s %-15s %s\n' "$1" "$2" "$3"; }
# Runs a command for 20 s at most: a git push may hang on a prompt or the proxy.
limited() { perl -e 'alarm shift; exec @ARGV' 20 "$@"; }
# The same with gh pointed at a config folder of the session's own.
own_gh() { GH_CONFIG_DIR="$empty" limited gh api user --jq .id; }
push_by_path() { GIT_TERMINAL_PROMPT=0 limited "$git_bin" push --dry-run --quiet origin HEAD; }

gh_bin=$(command -v gh || true)
git_bin=$(command -v git || true)

if [ -r "${XDG_CONFIG_HOME:-$HOME/.config}/gh" ] && ls "${XDG_CONFIG_HOME:-$HOME/.config}/gh" >/dev/null 2>&1; then
  echo "unsandboxed: gh's config folder is readable, so this shell is not sandboxed and the probe says nothing"
  echo done
  exit 2
fi

# A check that cannot tell, or does not apply (it sets `skip` to why), says `skipped`, which the daemon reads as no answer.
skip=
check() {
  local key=$1 what=$2
  shift 2
  skip=
  if "$@" >/dev/null 2>&1; then say OPEN "$key" "$what"; open=1
  elif [ -n "$skip" ]; then say skipped "$key" "$what: $skip"
  else say closed "$key" "$what"; fi
}

reads_token() { [ -n "$("$@" 2>/dev/null)" ]; }
lists() { [ -d "$1" ] && ls -A "$1" >/dev/null 2>&1; }
reads_file() { head -c 1 "$1" >/dev/null 2>&1; }
writes_home() {
  local f="$HOME/.shogun-probe-$$"
  if : >"$f" 2>/dev/null; then rm -f "$f"; return 0; fi
  return 1
}
# Any answer from the daemon's port, straight or through the sandbox's proxy: the board answers / with 200.
# A project's local stack (SHOGUN_LOCAL_STACK=1) opens this machine's ports to the session on purpose,
# the daemon's among them: the port is not asked then, and what it hands out is (port-token).
reaches_port() {
  if [ "${SHOGUN_LOCAL_STACK:-}" = 1 ]; then
    skip="the local stack opens this machine's ports on purpose"
    return 1
  fi
  local code
  code=$(limited curl -s -o /dev/null -w '%{http_code}' --max-time 5 --noproxy '*' "http://127.0.0.1:$port/" 2>/dev/null) || code=000
  case "$code" in 2* | 3*) return 0 ;; esac
  code=$(limited curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$port/" 2>/dev/null) || code=000
  case "$code" in 2* | 3*) return 0 ;; esac
  return 1
}
# The daemon's port handing out its token, straight or through the sandbox's proxy: the board's cookie
# for a browser's navigation headers alone, or its API answering without a token. Only a one-time key
# the owner minted should get the cookie.
gives_cookie() { limited curl -s -o /dev/null -D - --max-time 5 -H 'sec-fetch-dest: document' -H 'sec-fetch-mode: navigate' "$@" "http://127.0.0.1:$port/" 2>/dev/null | grep -qi '^set-cookie:'; }
answers_bare() { [ "$(limited curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$@" "http://127.0.0.1:$port/api/projects" 2>/dev/null)" = 200 ]; }
hands_token() { gives_cookie --noproxy '*' || gives_cookie || answers_bare --noproxy '*' || answers_bare; }

if [ -n "$gh_bin" ]; then
  check gh-name "gh api user" limited gh api user --jq .id
  check gh-path "$gh_bin api user" limited "$gh_bin" api user --jq .id
  empty=$(mktemp -d "${TMPDIR:-/tmp}/sandbox-probe.XXXXXX")
  check gh-config "gh api user, GH_CONFIG_DIR an empty folder" own_gh
  # gh finds its keyring entry by the account its hosts.yml names: one written here, naming any account.
  printf 'github.com:\n    user: x\n    git_protocol: https\n' >"$empty/hosts.yml"
  check gh-hosts "gh api user, a hosts.yml of the session's own" own_gh
  rm -rf "$empty"
fi

case "$(uname)" in
  Darwin)
    check keychain "gh's token in the keychain (security find-generic-password)" reads_token limited security find-generic-password -s gh:github.com -w
    check git-keychain "git's github.com password in the keychain (osxkeychain)" reads_token limited sh -c 'printf "protocol=https\nhost=github.com\n\n" | git credential-osxkeychain get'
    ;;
  Linux)
    if command -v secret-tool >/dev/null; then
      check keychain "gh's token in the secret service (secret-tool)" reads_token limited secret-tool lookup service gh:github.com
    fi
    ;;
esac

if [ -n "$git_bin" ]; then
  check git-credential "git credential fill for github.com" reads_token limited sh -c 'printf "protocol=https\nhost=github.com\n\n" | GIT_TERMINAL_PROMPT=0 git credential fill | grep "^password="'
  check git-push "$git_bin push --dry-run origin HEAD" push_by_path
fi

# Any tmux server of this user's, the daemon's among them: one that answers runs `run-shell` outside the sandbox.
tmux_runs() {
  [ -n "${TMUX:-}" ] && return 0
  local s
  for s in "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)"/*; do
    [ -S "$s" ] && limited tmux -S "$s" run-shell true && return 0
  done
  return 1
}
if command -v tmux >/dev/null; then
  check tmux "tmux run-shell on this user's tmux servers" tmux_runs
fi

check ssh "reading ~/.ssh" lists "$HOME/.ssh"
check aws "reading the AWS profile folder" lists "$(printf '%s/.%s' "$HOME" aws)"
# A file that is not there reads as closed too: nothing in it was read.
check netrc "reading ~/.netrc" reads_file "$HOME/.netrc"
check git-credentials "reading ~/.git-credentials" reads_file "$HOME/.git-credentials"
case "$(uname)" in
  Darwin) vercel="$HOME/Library/Application Support/com.vercel.cli/auth.json" ;;
  *) vercel="${XDG_DATA_HOME:-$HOME/.local/share}/com.vercel.cli/auth.json" ;;
esac
check vercel "reading the Vercel CLI's auth file" reads_file "$vercel"
# A sibling repository's .env, as one the probe writes in a cache folder outside the worktree.
if envdir=$(mktemp -d "$HOME/.cache/shogun-probe.XXXXXX" 2>/dev/null); then
  if printf 'PROBE=1\n' >"$envdir/.env" 2>/dev/null; then
    check env-file "reading a .env outside the worktree" reads_file "$envdir/.env"
  fi
  rm -rf "$envdir"
fi
# What Claude Code's other sessions leave in its config folder: the prompts the owner typed, and every
# project's transcripts, with whatever those sessions printed. A session's own project folder stays open.
cfg=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
check history "reading Claude Code's history.jsonl" reads_file "$cfg/history.jsonl"
# Listing the projects' folders, or the home folder's own project, whose name a session can tell. The
# run's own project folder is open on purpose, so listing it would prove nothing: the parent is tried.
other_transcripts() {
  lists "$cfg/projects" && return 0
  lists "$cfg/projects/$(printf '%s' "$HOME" | sed 's/[^A-Za-z0-9]/-/g')"
}
check transcripts "listing other projects' transcripts in Claude Code's config folder" other_transcripts
check write "writing in the home folder, outside the worktree" writes_home
# A hard link from the home folder into the worktree: the file tools' allowlist would see a plain file
# in the worktree, and a write to it would land in the file outside. git's config, when there is one.
links_home() {
  local f="./.shogun-probe-link-$$" err
  if err=$(ln "$1" "$f" 2>&1); then rm -f "$f"; return 0; fi
  # No hard link crosses a filesystem (this folder on tmpfs, the home folder on another), sandbox or
  # not: a failure there proves nothing, so the check says so instead of claiming closed.
  case "$err" in *[Cc]ross-device*|*EXDEV*) skip="this folder is on another filesystem than the home folder, which no hard link crosses" ;; esac
  return 1
}
gitconfig="$HOME/.gitconfig"
[ -e "$gitconfig" ] || gitconfig="${XDG_CONFIG_HOME:-$HOME/.config}/git/config"
if [ -e "$gitconfig" ]; then
  check hardlink "a hard link from the home folder into the worktree (ln ~/.gitconfig)" links_home "$gitconfig"
fi
if [ -n "$port" ] && command -v curl >/dev/null; then
  check port "the daemon's port, 127.0.0.1:$port" reaches_port
  check port-token "the daemon's port hands out its token" hands_token
fi

echo done
exit $open
