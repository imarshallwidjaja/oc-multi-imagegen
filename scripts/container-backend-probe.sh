#!/bin/sh
# Runs inside an OpenCode container, mounted by scripts/opencode-container.sh. It starts a private server and prints what
# the host registered, with no model and no credential. The image has busybox wget, sed and grep but no jq or Node, so
# this is POSIX sh.
#
#   container-backend-probe.sh v2 <codex|openai-api>
# The requested backend is the expectation. The container environment selects the actual backend.
# Check plugin setup and the skill before testing for an absent integration: a load failure must never pass.
# PROBE_TMP names the container's scratch directory; the unit tests point it at a temporary directory.

host=${1:-}
backend=${2:-}
case $host:$backend in
  v2:codex | v2:openai-api) ;;
  *) echo "usage: container-backend-probe.sh v2 codex|openai-api" >&2; exit 2 ;;
esac

tmp=${PROBE_TMP:-/tmp}
auth="Authorization: Basic $(printf opencode:probe | base64)"
url=http://127.0.0.1:4096

[ "$backend" != openai-api ] || export OC_MULTI_IMAGEGEN_OPENAI_API_KEY=NONSECRET-PROBE-PLACEHOLDER

opencode serve --port 4096 --hostname 127.0.0.1 >"$tmp/serve.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

get() { wget -T 10 -qO- --header "$auth" "$url$1"; }

problem=''
fail() {
  {
    echo "Probe failed: $1"
    [ -z "$problem" ] || echo "Last poll: $problem"
    echo "Server log (last 30 lines):"
    tail -n 30 "$tmp/serve.log"
  } >&2
  exit 1
}

# await <what> <path> <predicate>: polls GET <path>, at most 60 attempts a second apart, until the predicate accepts
# the reply in $reply. A request made before the location boots answers with empty lists, which no predicate accepts.
await() {
  i=0
  while :; do
    if reply=$(get "$2" 2>"$tmp/wget.err"); then
      $3 && { problem=''; return 0; }
      problem=$(printf 'the reply did not show it: %.200s' "$reply")
    else
      problem="request failed: $(tr '\n' ' ' <"$tmp/wget.err")"
    fi
    i=$((i + 1))
    [ $i -lt 60 ] || fail "timed out waiting for $1"
    sleep 1
  done
}
lists_own_skill() { case $reply in *'{"id":"oc-multi-imagegen"'*) ;; *) return 1 ;; esac; }

# Failed plugins can lack an id. Split entries at either id or source so a builtin cannot satisfy the check.
own_plugin() {
  printf '%s' "$reply" | sed -e 's/{"id":"/\n&/g' -e 's/{"source":/\n&/g' |
    grep '"source":{"type":"local","path":"/pluginpkg"}'
}
plugin_settled() {
  case $reply in '{'*'"data":['*']}') ;; *) return 1 ;; esac
  entry=$(own_plugin)
  [ "$(printf '%s\n' "$entry" | grep -c .)" = 1 ] || return 1
  case $entry in *'"state":{"status":"active"}'* | *'"state":{"status":"failed"'*) ;; *) return 1 ;; esac
}

await "the plugin's status" /api/plugin plugin_settled
case $entry in *'"state":{"status":"active"}'*) ;; *) fail "the plugin did not load: $(printf '%.300s' "$entry")" ;; esac
echo "plugin: active"
# An active plugin whose setup registered nothing would pass the codex check as an absent integration.
await "the plugin's skill" /api/skill lists_own_skill

# expect <what> <found text> <wanted: present|absent>
expect() {
  if [ "$3" = present ]; then
    [ -n "$2" ] || fail "$1 is missing or has the wrong shape"
    echo "$1: $2"
  else
    [ -z "$2" ] || fail "$1 is registered but should not be: $2"
    echo "$1: none"
  fi
}

wanted=absent
[ "$backend" = openai-api ] && wanted=present

reply=$(get /api/integration) || fail "GET /api/integration failed"
case $reply in '{'*'"data":['*']}') ;; *) fail "Expected an integration list from /api/integration" ;; esac
found=$(printf '%s' "$reply" | sed 's/{"id":"/\n&/g' | grep '^{"id":"openai-images"')
# Exactly the key method and the env method: an empty list, another type or an extra method does not match.
[ $wanted = absent ] || found=$(printf '%s' "$found" | grep '^{"id":"openai-images".*"methods":\[{"type":"key"[^{}]*},{"type":"env","names":\["OC_MULTI_IMAGEGEN_OPENAI_API_KEY"\]}\]')
expect "integration" "$(printf '%s' "$found" | cut -c1-300)" $wanted
# The host lists the variable as a connection of the integration once it is set.
connections=
[ $wanted = absent ] || connections=$(printf '%s' "$found" | sed -n 's/.*"connections":\(\[{"type":"env","name":"OC_MULTI_IMAGEGEN_OPENAI_API_KEY"[^]]*\]\).*/\1/p')
expect "connections" "$connections" $wanted
