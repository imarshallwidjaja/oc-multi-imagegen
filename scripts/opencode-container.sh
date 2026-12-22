#!/usr/bin/env bash
# Run OpenCode 2.6.6 with a packed checkout. See docs/container-testing.md for prerequisites and review steps.
#   export OC_SANDBOX=$(scripts/opencode-container.sh init)
#   scripts/opencode-container.sh pack
#   scripts/opencode-container.sh prepare v2 [allow|tool-only|ask] [codex|openai-api]
#   scripts/opencode-container.sh skills v2
#   scripts/opencode-container.sh backend v2 <codex|openai-api>
#   scripts/opencode-container.sh lifecycle v2   (separate sandbox; edits its package)
#   scripts/opencode-container.sh login v2 [openai|openai-images]   (interactive; keep the terminal private)
#   scripts/opencode-container.sh run v2 <name> -- <run|models|serve|--version> [args...]
#   OC_MODEL=... scripts/opencode-container.sh cases v2 [full|smoke|formats]
#   scripts/opencode-container.sh clean
# OC_TIMEOUT bounds each container in seconds (default 300). Run one command at a time, in the foreground.
set -euo pipefail
umask 077
exec 3>&2 # lifecycle warnings go here, so they reach the terminal even while a case's stderr is logged to a file

V2_IMAGE=ghcr.io/anomalyco/opencode@sha256:26b99bad81464381a53abfc5abc4e958432b6e28479a7fd8bf916099cd303263 # 2.6.6

# Only accept sandboxes initialized for independent sign-in.
MARKER=.oc-multi-imagegen-v2-sandbox
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
timeout_s=${OC_TIMEOUT:-300}
case $timeout_s in '' | *[!0-9]*) echo "OC_TIMEOUT must be a positive whole number of seconds" >&2; exit 2 ;; esac
# GNU timeout treats 0 as "no limit", which would leave a hung container unbounded.
[ -n "${timeout_s//0/}" ] || { echo "OC_TIMEOUT must be a positive whole number of seconds" >&2; exit 2; }

die() { echo "$*" >&2; exit 2; }

# Succeeds when the canonical path $1 is neither inside nor above this checkout or the repository it belongs to
# (a worktree sits inside its main repository).
outside_repo() {
  local dir=${1%/} root common roots=("$repo")
  common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  [ -z "$common" ] || roots+=("$(cd "$common/.." && pwd -P)")
  for root in "${roots[@]}"; do
    root=${root%/}
    case $dir/ in "$root"/*) return 1 ;; esac
    case $root/ in "$dir"/*) return 1 ;; esac
  done
}

# Accepts only a sandbox that `init` made and that is still yours and private, before anything is written to it.
use_sandbox() {
  sandbox=${OC_SANDBOX:?Set OC_SANDBOX to the path printed by '$0 init'}
  case $sandbox in /*) ;; *) die "OC_SANDBOX must be an absolute path" ;; esac
  [ -d "$sandbox" ] || die "OC_SANDBOX is not a directory; make one with '$0 init'"
  [ "$(cd "$sandbox" && pwd -P)" = "$sandbox" ] || die "OC_SANDBOX must be a canonical path (no symlinks, '..' or trailing '/')"
  outside_repo "$sandbox" || die "OC_SANDBOX must be outside the repository and its worktrees"
  if [ ! -f "$sandbox/$MARKER" ] || [ -L "$sandbox/$MARKER" ] || [ "$(stat -c '%u %a' "$sandbox")" != "$(id -u) 700" ]; then
    die "$sandbox is not a private sandbox made by '$0 init'; refusing to use it"
  fi
  local entry
  for entry in cid logs pack pkg pkg/package v2 v2/{home,config,config/opencode,config/opencode/opencode.json,data,state,cache,work,backend}; do
    [ ! -L "$sandbox/$entry" ] || die "Refusing a symbolic link at $sandbox/$entry"
  done
}

# Container lifecycle. The helper owns one container at a time, identified by the id docker writes to
# --cidfile after it creates it. A name collision therefore leaves nothing to stop, and another container is
# never touched. `unsettled` holds the id of a container that could not be confirmed gone: every later
# container_run then fails.
child='' cidfile='' cname='' unsettled=''
stop_owned() {
  [ -n "$cidfile" ] && [ -s "$cidfile" ] || return 0
  local id ids i
  id=$(<"$cidfile")
  docker stop --time 5 "$id" >/dev/null 2>&1 || docker kill "$id" >/dev/null 2>&1 || true
  # --rm removes the container once it stops. Only a listing that succeeds and names no such container proves
  # it is gone; a failed listing (the daemon is unreachable) or a container still listed proves nothing.
  for i in $(seq 1 20); do
    ids=$(docker ps -aq --filter "id=$id" 2>/dev/null) || break
    [ -n "$ids" ] || return 0
    sleep 0.5
  done
  unsettled=$id
  echo "Could not confirm that container $id is gone. It may still be running: check 'docker ps -a --filter id=$id' and stop it by id before using this sandbox again." >&3
  return 1
}
cleanup() {
  trap - EXIT
  if [ -n "$child" ]; then
    stop_owned || true # the failure is recorded in $unsettled
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Runs `docker "${ARGS[@]}"` for at most $timeout_s seconds, then stops the container it started and returns
# docker's status, or 124 after a timeout. If it cannot confirm the container is gone it fails too (status 1
# when docker itself succeeded). Once a container is unsettled it refuses to start another and returns 1, whatever
# the caller does with the earlier status. Callers read the status explicitly: `set -e` does not reach into `||`
# and `if`.
container_run() {
  if [ -n "$unsettled" ]; then
    echo "Not starting another container: container $unsettled could not be confirmed gone." >&3
    return 1
  fi
  local rc=0 started=$SECONDS
  if [ "${1:-}" = interactive ]; then
    # Keep Docker in the terminal's process group and restore stdin for this asynchronous child.
    timeout --foreground --kill-after=2 "$timeout_s" docker "${ARGS[@]}" <&4 &
  else
    timeout --kill-after=2 "$timeout_s" docker "${ARGS[@]}" &
  fi
  child=$!
  wait "$child" 2>/dev/null || rc=$? # 2>/dev/null: bash would otherwise print "Killed" for a timed-out docker
  stop_owned || true
  child=''
  if [ "$rc" -ge 124 ] && [ $((SECONDS - started)) -ge "$timeout_s" ]; then
    echo "Stopped $cname after the ${timeout_s}s OC_TIMEOUT." >&2
    rc=124
  fi
  [ -z "$unsettled" ] || [ "$rc" -ne 0 ] || rc=1
  return "$rc"
}

# Only the lifecycle probe needs to edit the sandbox's package.
base_args() {
  local name=$1 dir backend_id mount=/pluginpkg:ro
  [ "$cmd" != lifecycle ] || mount=/pluginpkg
  case $name in '' | *[!A-Za-z0-9_-]*) die "Run names use letters, digits, '_' and '-'" ;; esac
  # Docker creates a missing bind-mount source as root, which this user could not then clean up.
  for dir in v2/{home,config,data,state,cache,work} pkg/package; do
    [ -d "$sandbox/$dir" ] || die "$sandbox/$dir is missing; run 'pack' and 'prepare v2' first"
  done
  cname=ocimg-v2-$name-$$-$RANDOM
  cidfile=$sandbox/cid/$cname
  ARGS=(run --rm --name "$cname" --cidfile "$cidfile" --label "ocimg.sandbox=$sandbox"
    --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --memory 3g
    -e HOME=/home/oc -e XDG_CONFIG_HOME=/xdg/config -e XDG_DATA_HOME=/xdg/data
    -e XDG_STATE_HOME=/xdg/state -e XDG_CACHE_HOME=/xdg/cache)
  if [ -f "$sandbox/v2/backend" ]; then
    backend_id=$(<"$sandbox/v2/backend")
    case $backend_id in *[!A-Za-z0-9_-]*) die "$sandbox/v2/backend holds an unusable backend id" ;; esac
    ARGS+=(-e "OC_MULTI_IMAGEGEN_BACKEND=$backend_id")
  fi
  ARGS+=(-v "$sandbox/v2/home:/home/oc" -v "$sandbox/v2/config:/xdg/config" -v "$sandbox/v2/data:/xdg/data"
    -v "$sandbox/v2/state:/xdg/state" -v "$sandbox/v2/cache:/xdg/cache" -v "$sandbox/v2/work:/work"
    -v "$sandbox/pkg/package:$mount" -w /work)
}

# Generic requests: they name neither the tool nor the skill, so a run shows whether the agent finds both itself.
case_prompt() {
  local style="hand-drawn 90s Japanese animation style"
  case $1 in
    A) echo "Create a wide illustration of a lighthouse on a rocky coast at dusk, in a $style. Save it as lighthouse.png in the project folder." ;;
    B) echo "Make a sticker of a red paper lantern in a $style, with a transparent background so it can be placed on other designs. Save it as lantern-sticker.png in the project folder." ;;
    C) echo "Change lighthouse.png so the sky is stormy with heavy dark clouds and the lighthouse lamp is lit. Keep the rest of the scene as it is. Save the result as lighthouse-storm.png." ;;
    D) echo "Design two portrait screens of a meal-planning mobile app: a weekly plan screen and a shopping list screen. They must look like the same app, with the same colours, type and style. Save them as plan-screen.png and shopping-screen.png in the project folder." ;;
    # The smoke cases ask for low quality at 1536x1024, a size both backends accept, so a run proves one generation and
    # one reference edit through the selected backend without the four-case spend. Like the four cases they name no
    # tool, so a run shows whether the agent picks imagegen for the new image and imageedit for the edit.
    G) echo "Create a simple flat illustration of a red paper lantern on a plain light background. Use quality low and size 1536x1024. Save it as smoke-generate.png in the project folder." ;;
    E) echo "Edit smoke-generate.png: make the lantern blue and keep everything else as it is. Use quality low and size 1536x1024. Save the result as smoke-edit.png in the project folder." ;;
    # The format cases need the openai-api backend. They name imagegen but not imagegen_models, so a run shows whether
    # the tool descriptions lead the agent to look up the key's models first. The API rejected four 1024x1024 GIF frames
    # ("No supported sheet fits 4 GIF frames", longest sheet edge at most 3840) and accepted four at 768x768.
    V) echo "Use the imagegen tool to create a simple flat vector logo of a red paper lantern as an SVG file that stays sharp at any size. Use quality low and size 1024x1024. Save it as lantern-logo.svg in the project folder." ;;
    F) echo "Use the imagegen tool to create a short looping animated GIF of a red paper lantern gently swaying, with 4 frames of 150 milliseconds each. Use quality low and size 768x768. Save it as lantern-loop.gif in the project folder." ;;
  esac
}

# The file a case must save because a later case edits it. A zero exit does not show that the agent saved anything.
case_reference() {
  case $1 in
    A) echo lighthouse.png ;;
    G) echo smoke-generate.png ;;
  esac
}

# Sourced, the helper defines its functions and runs no command; the unit tests drive container_run that way.
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0

cmd=${1:-}
[ $# -gt 0 ] && shift
case $cmd in
  prepare | login | run | skills | lifecycle | backend | cases)
    [ "${1:-}" = v2 ] || die "Specify v2 for OpenCode 2.6.6"
    shift
    use_sandbox
    ;;
esac
case $cmd in
  init)
    # A new private directory per attempt keeps credentials, work files and logs from one attempt out of the next.
    base=${TMPDIR:-/tmp}
    base=$(cd "$base" && pwd -P) || die "TMPDIR is not a directory"
    outside_repo "$base/oc-multi-imagegen.sandbox" || die "TMPDIR must be outside the repository and its worktrees"
    sandbox=$(mktemp -d "$base/oc-multi-imagegen.XXXXXX")
    mkdir "$sandbox/cid" "$sandbox/logs" "$sandbox/pack"
    : >"$sandbox/$MARKER"
    echo "$sandbox"
    ;;

  pack)
    use_sandbox
    [ ! -e "$sandbox/pkg" ] && [ -z "$(ls -A "$sandbox/pack")" ] || die "This sandbox already holds a package; make a new one with '$0 init'"
    # A stale dist/ would pack old code, so the build is part of packing. It runs the package's build script on a copy
    # of the checkout's build and package inputs in $sandbox/pack/source, so the checkout's own dist/, which a running
    # OpenCode may load, is neither rebuilt nor deleted. The script prints the tarball and the staged build it made.
    staged=$(bun "$repo/scripts/stage-package.ts" "$sandbox/pack")
    tarball=$(printf '%s\n' "$staged" | sed -n 's/^tarball: //p')
    build=$(printf '%s\n' "$staged" | sed -n 's/^build: //p')
    [ -f "$tarball" ] && [ -f "$build" ] || die "scripts/stage-package.ts did not report a tarball and a build: $staged"
    mkdir "$sandbox/pkg"
    tar -xzf "$tarball" -C "$sandbox/pkg"
    # Installs the runtime dependencies only, so the container sees what a consumer of the package would.
    (cd "$sandbox/pkg/package" && npm install --omit=dev --ignore-scripts --no-audit --no-fund)
    {
      echo "commit: $(git -C "$repo" rev-parse HEAD)"
      echo "uncommitted paths: $(git -C "$repo" status --porcelain | wc -l)"
      sha256sum "$build" "$tarball"
    } >"$sandbox/identity.txt"
    cat "$sandbox/identity.txt"
    ;;

  prepare)
    # Denying execute exposes plugin tools directly. Only allow enables Code Mode and the skill.
    perm=${1:-allow}; backend=${2:-codex}
    case $perm in allow | tool-only | ask) ;; *) die "Permission must be allow, tool-only or ask" ;; esac
    case $backend in codex | openai-api) ;; *) die "Backend must be codex or openai-api" ;; esac
    mkdir -p "$sandbox/v2"/{home,config/opencode,data/opencode,state,cache,work}
    if [ "$backend" = codex ]; then rm -f "$sandbox/v2/backend"; else echo "$backend" >"$sandbox/v2/backend"; fi
    tool_effect=$perm
    [ "$perm" != tool-only ] || tool_effect=allow
    extra=''
    if [ "$perm" = allow ]; then
      extra=',
    { "action": "execute", "resource": "*", "effect": "allow" },
    { "action": "skill", "resource": "oc-multi-imagegen", "effect": "allow" }'
      for ext in png jpg jpeg webp gif svg; do
        extra="$extra,
    { \"action\": \"read\", \"resource\": \"*.$ext\", \"effect\": \"allow\" }"
      done
    fi
    cat >"$sandbox/v2/config/opencode/opencode.json" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "plugins": ["/pluginpkg"],
  "permissions": [
    { "action": "*", "resource": "*", "effect": "deny" },
    { "action": "imagegen", "resource": "*", "effect": "$tool_effect" },
    { "action": "imageedit", "resource": "*", "effect": "$tool_effect" },
    { "action": "imagegen_models", "resource": "*", "effect": "$tool_effect" }$extra
  ],
  "update": "disable",
  "share": "disabled"
}
EOF
    ;;

  login)
    [ "$#" -le 1 ] || die "Enter credentials only at the interactive prompt"
    integration=${1:-openai}
    case $integration in
      openai) method=chatgpt-headless ;;
      openai-images)
        [ "$(cat "$sandbox/v2/backend" 2>/dev/null)" = openai-api ] || die "Run 'prepare v2 allow openai-api' first"
        method=key
        ;;
      *) die "Choose openai or openai-images" ;;
    esac
    base_args login
    ARGS+=(-it --log-driver none "$V2_IMAGE" auth login "$integration" --standalone --method "$method")
    container_run interactive 4<&0
    ;;

  run)
    name=${1:?name}; shift
    [ "${1:-}" != -- ] || shift
    case ${1:-} in
      run | models | serve) ;;
      --version) [ "$#" -eq 1 ] || die "--version takes no arguments" ;;
      *) die "Use run, models, serve or --version. For sign-in use 'login v2'." ;;
    esac
    base_args "$name"
    ARGS+=("$V2_IMAGE" "$@")
    container_run
    ;;

  skills | lifecycle)
    base_args "$cmd"
    ARGS+=(-e OPENCODE_SERVER_PASSWORD=probe -v "$repo/scripts/container-skill-probe.sh:/probe.sh:ro" --entrypoint sh "$V2_IMAGE" /probe.sh "$cmd")
    container_run
    ;;

  backend)
    backend=${1:?backend (codex or openai-api)}
    case $backend in codex | openai-api) ;; *) die "Backend must be codex or openai-api" ;; esac
    base_args backend
    ARGS+=(-e OPENCODE_SERVER_PASSWORD=probe -v "$repo/scripts/container-backend-probe.sh:/probe.sh:ro" --entrypoint sh "$V2_IMAGE" /probe.sh v2 "$backend")
    container_run
    ;;

  cases)
    mode=${1:-full}
    case $mode in full) case_ids="A B C D" ;; smoke) case_ids="G E" ;; formats) case_ids="V F" ;; *) die "Cases mode must be full, smoke or formats" ;; esac
    model=${OC_MODEL:?Set OC_MODEL to the agent model, for example openai/gpt-6.1-sol-fast}
    [ -d "$sandbox/v2/work" ] || die "Run '$0 prepare v2' first"
    if [ "$mode" = formats ] && [ "$(cat "$sandbox/v2/backend" 2>/dev/null)" != openai-api ]; then
      die "The formats cases need the openai-api backend; run '$0 prepare v2 allow openai-api' first"
    fi
    [ -z "$(ls -A "$sandbox/v2/work")" ] || die "$sandbox/v2/work is not empty; start a new attempt with '$0 init'"
    for log in "$sandbox/logs/v2-case-"*; do
      [ ! -e "$log" ] || die "$log exists from an earlier attempt; start a new attempt with '$0 init'"
    done
    for c in $case_ids; do
      echo "Case $c on v2" >&2
      base_args "case-$c"
      ARGS+=("$V2_IMAGE" run --standalone --format json --model "$model" "$(case_prompt "$c")")
      rc=0
      container_run >"$sandbox/logs/v2-case-$c.out" 2>"$sandbox/logs/v2-case-$c.err" || rc=$?
      if [ "$rc" -ne 0 ]; then
        echo "Case $c failed (status $rc); the remaining cases were not run. See $sandbox/logs/v2-case-$c.err" >&2
        exit "$rc"
      fi
      reference=$(case_reference "$c")
      if [ -n "$reference" ]; then
        file=$sandbox/v2/work/$reference
        if [ -L "$file" ] || [ ! -f "$file" ] || [ ! -s "$file" ]; then
          echo "Case $c did not save $reference as a nonempty regular file, and a later case edits it; the remaining cases were not run. See $sandbox/logs/v2-case-$c.out" >&2
          exit 1
        fi
      fi
    done
    ;;

  clean)
    # Removes credential-bearing state. The work directories (images), logs and package stay for review.
    use_sandbox
    running=$(docker ps -q --filter "label=ocimg.sandbox=$sandbox") || die "Could not list this sandbox's containers; nothing was removed"
    [ -z "$running" ] || die "A container from this sandbox is still running ($running); stop it with 'docker stop' first"
    rm -rf "$sandbox"/v2/{data,state,home,cache,config}
    ;;

  *)
    awk 'NR > 1 && !/^#/ { exit } NR > 1' "${BASH_SOURCE[0]}" >&2 # the header comment
    exit 2
    ;;
esac
