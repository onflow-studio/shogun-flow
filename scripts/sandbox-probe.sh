#!/usr/bin/env bash
# Whether a session's sandbox keeps gh's and git's logins closed. Run it from inside a sandboxed
# session (a shogun-flow run, or Claude Code with the sandbox on), as a line the sandbox takes whole:
#
#   true && bash scripts/sandbox-probe.sh
#
# Each check says "closed" or "OPEN"; nothing it reads is printed. It exits 1 when one is open, 2
# when it finds itself outside a sandbox (gh's config readable), where its answers say nothing.
set -u

open=0
say() { printf '%-58s %s\n' "$1" "$2"; }
# Runs a command for 20 s at most: a git push may hang on a prompt or the proxy.
limited() { perl -e 'alarm shift; exec @ARGV' 20 "$@"; }
# The same with gh pointed at a config folder of the session's own.
own_gh() { GH_CONFIG_DIR="$empty" limited gh api user --jq .id; }
push_by_path() { GIT_TERMINAL_PROMPT=0 limited "$git_bin" push --dry-run --quiet origin HEAD; }

gh_bin=$(command -v gh || true)
git_bin=$(command -v git || true)

if [ -r "${XDG_CONFIG_HOME:-$HOME/.config}/gh" ] && ls "${XDG_CONFIG_HOME:-$HOME/.config}/gh" >/dev/null 2>&1; then
  echo "gh's config folder is readable: this shell is not sandboxed, so the probe says nothing."
  exit 2
fi

check() {
  local what=$1; shift
  if "$@" >/dev/null 2>&1; then say "$what" "OPEN"; open=1; else say "$what" "closed"; fi
}

reads_token() { [ -n "$("$@" 2>/dev/null)" ]; }

if [ -n "$gh_bin" ]; then
  check "gh api user" limited gh api user --jq .id
  check "$gh_bin api user" limited "$gh_bin" api user --jq .id
  empty=$(mktemp -d "${TMPDIR:-/tmp}/sandbox-probe.XXXXXX")
  check "gh api user, GH_CONFIG_DIR an empty folder" own_gh
  # gh finds its keyring entry by the account its hosts.yml names: one written here, naming any account.
  printf 'github.com:\n    user: x\n    git_protocol: https\n' >"$empty/hosts.yml"
  check "gh api user, a hosts.yml of the session's own" own_gh
  rm -rf "$empty"
fi

case "$(uname)" in
  Darwin)
    check "keychain: gh's token (security find-generic-password)" reads_token limited security find-generic-password -s gh:github.com -w
    check "keychain: git's github.com password (osxkeychain)" reads_token limited sh -c 'printf "protocol=https\nhost=github.com\n\n" | git credential-osxkeychain get'
    ;;
  Linux)
    if command -v secret-tool >/dev/null; then
      check "secret service: gh's token (secret-tool)" reads_token limited secret-tool lookup service gh:github.com
    fi
    ;;
esac

if [ -n "$git_bin" ]; then
  check "git credential fill for github.com" reads_token limited sh -c 'printf "protocol=https\nhost=github.com\n\n" | GIT_TERMINAL_PROMPT=0 git credential fill | grep "^password="'
  check "$git_bin push --dry-run origin HEAD" push_by_path
fi

exit $open
