#!/usr/bin/env bash
# Installs a packed shogun-flow with README's one line, `npm install -g <tarball>`, as a stranger
# would (into a fresh global prefix), and checks it runs: the version, doctor (it must fail and
# say what to do for each thing missing), and the daemon with --no-open answering on its port,
# then stopped. gh is logged out on purpose.
#
#   scripts/clean-install.sh path/to/shogun-flow-x.y.z.tgz
#   scripts/clean-install.sh https://github.com/<owner>/<repo>/releases/download/vx.y.z/shogun-flow.tgz
set -euo pipefail

port=${SHOGUN_TEST_PORT:-4799}
tmp=$(mktemp -d)
case "$1" in
  http://* | https://*)
    tarball=$1
    curl -fsSL "$tarball" -o "$tmp/package.tgz"
    ;;
  *)
    tarball=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
    cp "$tarball" "$tmp/package.tgz"
    ;;
esac
expected=$(tar -xzOf "$tmp/package.tgz" package/package.json | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).version)')

pid=""
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# Nothing from this machine: its own shogun home and a gh with no login.
export SHOGUN_HOME="$tmp/home"
export GH_CONFIG_DIR="$tmp/gh"
unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN

step() { printf '\n== %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

# A global install of its own: README's line, with nothing of this machine's global packages touched.
export npm_config_prefix="$tmp/global"
export npm_config_audit=false npm_config_fund=false npm_config_loglevel=error
step "npm install -g $tarball"
npm install -g "$tarball"
bin="$tmp/global/bin/shogun-flow"
[ -x "$bin" ] || fail "no shogun-flow binary after install"

repo="$tmp/repo"
git init -q "$repo"
git -C "$repo" -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false commit -q --allow-empty -m init
cd "$repo"

step "shogun-flow --version"
got=$("$bin" --version)
echo "$got"
[ "$got" = "$expected" ] || fail "version says $got, the package is $expected"

step "shogun-flow doctor"
set +e
"$bin" doctor >"$tmp/doctor.txt" 2>&1
code=$?
set -e
cat "$tmp/doctor.txt"
[ "$code" -ne 0 ] || fail "doctor passed with gh logged out"
grep -qE '^  ok    node ' "$tmp/doctor.txt" || fail "doctor did not pass node"
grep -qE '^  ok    git repository ' "$tmp/doctor.txt" || fail "doctor did not find the repository"
if command -v gh >/dev/null; then
  grep -qE '^  fail  gh login ' "$tmp/doctor.txt" || fail "doctor did not say gh is logged out"
  grep -q 'run: gh auth login' "$tmp/doctor.txt" || fail "doctor did not say how to log gh in"
fi
# Every failed check is followed by what to do about it.
awk '/^  fail  / { want = 1; next } want { if ($0 !~ /^        /) { print "no fix after a failed check"; exit 1 } want = 0 } END { if (want) { print "no fix after the last failed check"; exit 1 } }' "$tmp/doctor.txt" || fail "a failed check says nothing about what to do"

step "shogun-flow start --no-open --port $port"
"$bin" start --no-open --port "$port" >"$tmp/daemon.txt" 2>&1 &
pid=$!
for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$port/" >"$tmp/board.html" 2>/dev/null && break
  kill -0 "$pid" 2>/dev/null || { cat "$tmp/daemon.txt"; fail "the daemon exited"; }
  sleep 0.5
done
cat "$tmp/daemon.txt"
grep -qi '<div id="root">' "$tmp/board.html" || fail "the board did not answer on port $port"
# The API answers the board only: the token in the cookie a one-time key sets, never in the page's text.
token=$(sed -n 's/.*"token":"\([0-9a-f]*\)".*/\1/p' "$SHOGUN_HOME/daemon.json")
[ -n "$token" ] || fail "the daemon file holds no token"
! grep -q "$token" "$tmp/board.html" || fail "the board's page carries the token"
[ "$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/projects")" = 403 ] || fail "the API answered without the token"
# Neither a plain fetch of the page nor a browser's navigation headers alone get the cookie.
! curl -fsS -D - -o /dev/null "http://127.0.0.1:$port/" | grep -qi '^set-cookie' || fail "a plain fetch of the page got the token's cookie"
! curl -fsS -D - -o /dev/null -H "sec-fetch-dest: document" -H "sec-fetch-mode: navigate" "http://127.0.0.1:$port/" | grep -qi '^set-cookie' || fail "the navigation headers alone got the token's cookie"
# A link from shogun-flow open --print does, once, and sends the browser on to the board without the key.
link=$("$bin" open --print) || fail "shogun-flow open --print made no link"
case "$link" in "http://127.0.0.1:$port/?key="*) ;; *) fail "shogun-flow open --print printed no link to the board" ;; esac
[ "$(curl -sS -c "$tmp/jar" -o /dev/null -w '%{http_code} %{redirect_url}' "$link")" = "303 http://127.0.0.1:$port/" ] || fail "the key did not swap for the cookie"
grep -q "shogun_token_$port" "$tmp/jar" || fail "the key set no cookie"
curl -fsS -b "$tmp/jar" "http://127.0.0.1:$port/api/projects" >/dev/null || fail "the API did not answer the board's cookie"
! curl -fsS -D - -o /dev/null "$link" | grep -qi '^set-cookie' || fail "a used key got the cookie again"
curl -fsS -H "x-shogun-token: $token" "http://127.0.0.1:$port/api/projects" >/dev/null || fail "the API did not answer"
echo "the board answers on http://127.0.0.1:$port"

step "shogun-flow stop"
"$bin" stop
for _ in $(seq 1 40); do
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.25
done
kill -0 "$pid" 2>/dev/null && fail "the daemon did not stop"
pid=""
echo "clean install ok"
