#!/usr/bin/env bash
# Runs a CI test command in a container beside throwaway database containers, on one private network, so the command reaches each
# database by its name and not through a published port. The self-hosted runners are containers on a shared rootless Podman host: a
# sibling container's published port, its bridge address and host.containers.internal are none of them reachable from the runner, and a
# workflow `services:` container is therefore not either. A user network (`network create` works through the socket) is reachable from
# the other containers on it, so the test command is one of them. The same script runs on a GitHub-hosted runner with Docker.
# The databases, images, passwords' variables and URLs come from scripts/db-adapters.mjs, so a new adapter needs no edit here.
set -uo pipefail

usage() {
  cat <<'USAGE'
Usage: scripts/ci-in-containers.sh [--kinds "KIND [KIND...]"] [--node-image REF] [--workdir DIR] [--env NAME ...] [--dry-run] -- COMMAND [ARGS...]
       scripts/ci-in-containers.sh --sweep

Makes a private network, starts one throwaway container per kind in --kinds (default none; kinds are those of
`node scripts/db-adapters.mjs kinds --server`) with its data folder in memory where the table says so (dataTmpfs), waits up to two minutes for
each to answer (printing its last log lines when one does not), then runs COMMAND in a node container on that network with the checkout
mounted at the same path (-v "$PWD:$PWD", working in --workdir, default $PWD). The test server variable of each kind (PODIUM_TEST_PG,
PODIUM_TEST_MARIADB, ...) is set in that container to the kind's URL with the kind's name as host, for example postgres://postgres:...@postgres:5432/postgres.
Every PODIUM_* variable of the caller and every one named by --env goes in too, and CI=true. The output streams to stdout.
However the script ends (an error, a signal, a cancelled job) it removes the containers and the network and says if one is still there.

Options:
  --kinds LIST       The databases to start, space or comma separated.
  --node-image REF   The image COMMAND runs in (default $CI_NODE_IMAGE, else docker.io/library/node:26, the node major of the workflows; the full image, not -slim,
                     because the tests need git and openssl and the slim image has neither).
  --workdir DIR      The folder COMMAND runs in, default the current folder. It must be inside the folder that is mounted ($PWD).
  --env NAME         Also pass this variable of the caller's environment (repeatable).
  --dry-run          Print the names, the URLs (password hidden) and the engine commands, start nothing.
  -h, --help         Show this help.

Environment:
  CONTAINER_ENGINE   docker (the default when installed) or podman.
  CI_RUNTIME         podman or docker: what the engine really is, when the caller knows (a docker CLI can be talking to Podman's socket).
                     Without it the script asks the engine.
  CI_CONTAINER_USER  Who COMMAND runs as: "image" (the image's user, root; the default on Podman, where root is the host user who owns the
                     checkout; on Podman the container also runs with --security-opt label=disable, as the runners do, or SELinux
                     refuses its first write), "host" (the caller's uid:gid with HOME=/tmp; the default on Docker, so no root-owned file is left in the checkout)
                     or a uid:gid.
  CI_CPUS            How many CPUs the test container may use (default 5, with 4 runners of 5 on the 24-thread host; 0 for no limit). Node and vitest start a worker per CPU they see, so on a
                     shared host several jobs at once oversubscribe it and a type-check ran 18x slower than on a free machine. The same number is
                     given to vitest as VITEST_MAX_WORKERS, so a quota of 5 does not start a worker per host thread.
  GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_JOB  Make the network's name and the database password (ci<run id><attempt>); a random
                     password and name otherwise.
Objects carry the labels of scripts/container-labels.mjs and dev.podium.test-db, so `node scripts/podman-sweep.mjs` knows them.
A cancelled job can be killed before the script's own cleanup runs, and the engine goes on running the containers it started. So the objects of a job
also carry dev.podium.ci-job=<run id>-<attempt>-<job> (from GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_JOB), and --sweep removes every
container and network with the label of the current job. Each job ends with a `--sweep` step that runs `if: always()`, which also runs after a cancel.
By hand, from a checkout whose node_modules were installed on Linux (a macOS install has native binaries the container cannot load), for example:
  PODIUM_TEST_ONLY=sqlite,postgres scripts/ci-in-containers.sh --kinds postgres -- npm test -w server
It does not take the machine's database lock (scripts/db-lock.sh); for a local run, `npm run test:db -- --db postgres` is the usual way.
Exit code: COMMAND's, or 2 when a container could not be started or did not answer.
USAGE
}

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TABLE="$ROOT/scripts/db-adapters.mjs"
kinds_arg="" ; node_image="${CI_NODE_IMAGE:-docker.io/library/node:26}" ; workdir="" ; dry=0 ; sweep=0
EXTRA_ENV=()
while (($#)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --kinds) [[ $# -ge 2 ]] || { echo "ci-in-containers: --kinds needs a list" >&2; exit 2; }; kinds_arg="$2"; shift 2 ;;
    --node-image) [[ $# -ge 2 ]] || { echo "ci-in-containers: --node-image needs an image" >&2; exit 2; }; node_image="$2"; shift 2 ;;
    --workdir) [[ $# -ge 2 ]] || { echo "ci-in-containers: --workdir needs a folder" >&2; exit 2; }; workdir="$2"; shift 2 ;;
    --env) [[ $# -ge 2 ]] || { echo "ci-in-containers: --env needs a name" >&2; exit 2; }; EXTRA_ENV+=("$2"); shift 2 ;;
    --dry-run) dry=1; shift ;;
    --sweep) sweep=1; shift ;;
    --) shift; break ;;
    *) echo "ci-in-containers: unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done
((sweep)) || (($#)) || { echo "ci-in-containers: no command to run after -- (see --help)" >&2; exit 2; }

servers="$(node "$TABLE" kinds --server)" || exit 2
KINDS=()
for k in $(printf '%s' "$kinds_arg" | tr ',' ' '); do
  [[ " $servers " == *" $k "* ]] || { echo "ci-in-containers: $k has no test server (one of: $servers)" >&2; exit 2; }
  KINDS+=("$k")
done

here="$(pwd)"
[[ -n "$workdir" ]] || workdir="$here"
[[ "$workdir" == /* ]] || workdir="$here/$workdir"

# Engine: $CONTAINER_ENGINE, else docker, else podman.
engine="${CONTAINER_ENGINE:-}"
if [[ -z "$engine" ]]; then
  if command -v docker >/dev/null 2>&1; then engine=docker; elif command -v podman >/dev/null 2>&1; then engine=podman; else engine=docker; fi
fi
((dry)) || { "$engine" info >/dev/null 2>&1 || { echo "ci-in-containers: $engine is not usable ($engine info fails)" >&2; exit 2; }; }

# The label that ties a job's objects together, for --sweep.
job_key=""
[[ -z "${GITHUB_RUN_ID:-}" ]] || job_key="$(printf '%s' "${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}-${GITHUB_JOB:-job}" | tr -c 'A-Za-z0-9_.-' '-')"
if ((sweep)); then
  [[ -n "$job_key" ]] || { echo "ci-in-containers: --sweep needs GITHUB_RUN_ID (it removes the objects of the current job)" >&2; exit 2; }
  left=0
  for id in $("$engine" ps -aq --filter "label=dev.podium.ci-job=$job_key" 2>/dev/null); do
    echo "ci-in-containers: removing leftover container $("$engine" inspect -f '{{.Name}}' "$id" 2>/dev/null || echo "$id")"
    "$engine" rm -f -v "$id" >/dev/null 2>&1 || left=1
  done
  for id in $("$engine" network ls -q --filter "label=dev.podium.ci-job=$job_key" 2>/dev/null); do
    echo "ci-in-containers: removing leftover network $id"
    "$engine" network rm -f "$id" >/dev/null 2>&1 || left=1
  done
  exit "$left"
fi

# Names. The run, attempt and job make it readable; the pid and a random number make it unique on a host that several runners share.
sanitize() { printf '%s' "$1" | tr -c 'A-Za-z0-9_.-' '-' | cut -c1-40; }
rand="$$-$RANDOM"
if [[ -n "${GITHUB_RUN_ID:-}" ]]; then
  base="podium-ci-$(sanitize "${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}-${GITHUB_JOB:-job}")-$rand"
  password="ci${GITHUB_RUN_ID}${GITHUB_RUN_ATTEMPT:-1}"
else
  base="podium-ci-local-$rand"
  password="ci$(od -An -N12 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || true)$RANDOM"
fi
net="$base"
runner_name="$base-run"

# Who COMMAND runs as. Podman (even behind a docker CLI on its socket) is rootless here: root in the container is the runner's own
# user on the host, so what it writes into the checkout stays the runner's. Real Docker runs as root on the host, so use the caller's ids.
user_mode="${CI_CONTAINER_USER:-}"
is_podman=0
# CI_RUNTIME says what the engine is (podman or docker) when the caller knows: the CI jobs do, from where they run, because asking
# `docker version` was not the same on every runner. Without it the script asks.
case "${CI_RUNTIME:-}" in
  podman) is_podman=1 ;;
  docker) ;;
  *) if [[ "$engine" == podman ]] || { ((!dry)) && "$engine" version 2>&1 | grep -qi podman; }; then is_podman=1; fi ;;
esac
if [[ -z "$user_mode" ]]; then
  if ((dry || is_podman)); then user_mode=image; else user_mode=host; fi
fi
# On a Podman host with SELinux enforcing, a job container is confined by default and cannot write into a checkout that a runner
# container (which runs with its label disabled) made: it fails with EACCES on its first file, whatever user it runs as. The test
# container is given the same label-free run as the runners, and is the only one that mounts the checkout.
SEC_ARGS=()
((is_podman)) && SEC_ARGS=(--security-opt label=disable)
# One job must not take the whole shared host. The container gets a CPU limit, and node sees it as its worker count.
CPU_ARGS=()
cpus="${CI_CPUS:-5}"
[[ "$cpus" =~ ^[0-9]+$ ]] || { echo "ci-in-containers: CI_CPUS must be a whole number, not $cpus" >&2; exit 2; }
((cpus > 0)) && CPU_ARGS=(--cpus "$cpus")
USER_ARGS=()
case "$user_mode" in
  image) ;;
  host) USER_ARGS=(--user "$(id -u):$(id -g)" -e HOME=/tmp) ;;
  *:*) USER_ARGS=(--user "$user_mode" -e HOME=/tmp) ;;
  *) echo "ci-in-containers: CI_CONTAINER_USER must be image, host or uid:gid, not $user_mode" >&2; exit 2 ;;
esac

# The labels, as db-servers.sh makes them (#1619).
if ((dry)); then PODIUM_LABELS=(--label dev.podium.issue=none) ; else
  labels_sh="$(node "$ROOT/scripts/container-labels.mjs" --shell)" || { echo "ci-in-containers: could not read scripts/container-labels.mjs" >&2; exit 2; }
  eval "$labels_sh"
fi
RUN_LABEL=(--label "dev.podium.test-db=$$")
[[ -z "$job_key" ]] || RUN_LABEL+=(--label "dev.podium.ci-job=$job_key")

NAMES=() ; ENVFILES=() ; DB_URLS=() ; DB_VARS=() ; DB_RUN=()
# The password is never printed.
mask() {
  local s="$1"
  printf '%s' "${s//$password/***}"
}

# Plan every kind first: the data comes from the table and nothing here knows an image, a port or a password format.
for k in ${KINDS[@]+"${KINDS[@]}"}; do
  shell="$(DB_PASSWORD="$password" node "$TABLE" shell "$k" test --set "host=$k-db")" || exit 2
  eval "$shell"
  name="$base-$k"
  envfile="$(mktemp "${TMPDIR:-/tmp}/podium-ci-env.XXXXXX")" || exit 2
  chmod 600 "$envfile"
  ENVFILES+=("$envfile")
  printf '%s\n' "${DB_ENV[@]}" >"$envfile"
  mount=()
  [[ -z "$DB_DATA_TMPFS" ]] || mount=(--tmpfs "$DB_DATA_DIR:$DB_DATA_TMPFS")
  # --network-alias makes "<kind>-db" resolve on the network (not the bare kind: a server called "postgres" next to the user "postgres" made
  # the adapter tests that check a URL's user is never printed fail on the host name). The data folder is memory, so no volume is made.
  DB_RUN+=("$engine run -d --name $name --network $net --network-alias $k-db ${PODIUM_LABELS[*]} ${RUN_LABEL[*]} ${mount[*]:-} --env-file <env> $DB_IMAGE ${DB_ARGS[*]:-}")
  NAMES+=("$name")
  DB_URLS+=("$DB_URL") ; DB_VARS+=("$DB_TEST_VAR")
done

env_names=()
for n in $(compgen -e | grep '^PODIUM_' || true); do env_names+=("$n"); done
for n in ${EXTRA_ENV[@]+"${EXTRA_ENV[@]}"}; do env_names+=("$n"); done

if ((dry)); then
  echo "network: $net"
  echo "cpus: ${cpus} (0 is no limit)"
  echo "runner: $runner_name ($node_image) in $workdir, mounting $here, as $user_mode${SEC_ARGS[*]:+, with ${SEC_ARGS[*]}}"
  for i in ${KINDS[@]+"${!KINDS[@]}"}; do
    echo "database: ${NAMES[$i]} (${KINDS[$i]}) ${DB_VARS[$i]}=$(mask "${DB_URLS[$i]}")"
    echo "  $(mask "${DB_RUN[$i]}")"
  done
  echo "env: CI=true ${env_names[*]:-}"
  echo "command: $*"
  for f in ${ENVFILES[@]+"${ENVFILES[@]}"}; do rm -f "$f"; done
  exit 0
fi

NET_MADE=0
cleanup() {
  local n f
  trap - EXIT INT TERM HUP
  [[ -z "${RUN_PID:-}" ]] || kill "$RUN_PID" 2>/dev/null
  # Killed first: a database's stop signal otherwise waits out the engine's ten second grace period, and the data is throwaway.
  for n in "$runner_name" ${NAMES[@]+"${NAMES[@]}"}; do "$engine" kill "$n" >/dev/null 2>&1; "$engine" rm -f -v "$n" >/dev/null 2>&1; done
  ((NET_MADE)) && "$engine" network rm -f "$net" >/dev/null 2>&1
  for f in ${ENVFILES[@]+"${ENVFILES[@]}"}; do rm -f "$f"; done
  for n in "$runner_name" ${NAMES[@]+"${NAMES[@]}"}; do "$engine" inspect "$n" >/dev/null 2>&1 && echo "ci-in-containers: container $n is still there" >&2; done
  ((NET_MADE)) && "$engine" network inspect "$net" >/dev/null 2>&1 && echo "ci-in-containers: network $net is still there" >&2
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

NET_MADE=1
  "$engine" network create "${PODIUM_LABELS[@]}" "${RUN_LABEL[@]}" "$net" >/dev/null || { NET_MADE=0; echo "ci-in-containers: could not create the network $net" >&2; exit 2; }

# Start every database first, so they initialize side by side.
for i in ${KINDS[@]+"${!KINDS[@]}"}; do
  k="${KINDS[$i]}"
  eval "$(DB_PASSWORD="$password" node "$TABLE" shell "$k" test --set "host=$k-db")"
  mount=()
  [[ -z "$DB_DATA_TMPFS" ]] || mount=(--tmpfs "$DB_DATA_DIR:$DB_DATA_TMPFS")
  echo "ci-in-containers: starting $DB_LABEL ($DB_IMAGE)"
  "$engine" run -d --name "${NAMES[$i]}" --network "$net" --network-alias "$k-db" "${PODIUM_LABELS[@]}" "${RUN_LABEL[@]}" ${mount[@]+"${mount[@]}"} --env-file "${ENVFILES[$i]}" \
    "$DB_IMAGE" ${DB_ARGS[@]+"${DB_ARGS[@]}"} >/dev/null || { echo "ci-in-containers: could not start $DB_LABEL from $DB_IMAGE" >&2; exit 2; }
done

# Then wait for each, up to two minutes.
for i in ${KINDS[@]+"${!KINDS[@]}"}; do
  k="${KINDS[$i]}"
  eval "$(DB_PASSWORD="$password" node "$TABLE" shell "$k" test --set "host=$k-db")"
  ok=0
  for _ in $(seq 1 240); do
    if "$engine" exec "${NAMES[$i]}" "${DB_READY[@]}" >/dev/null 2>&1; then ok=1; break; fi
    [[ "$("$engine" inspect -f '{{.State.Running}}' "${NAMES[$i]}" 2>/dev/null)" == true ]] || break
    sleep 0.5
  done
  if ((!ok)); then
    echo "ci-in-containers: $DB_LABEL did not answer; its last log lines:" >&2
    "$engine" logs --tail 20 "${NAMES[$i]}" >&2 2>&1
    exit 2
  fi
  echo "ci-in-containers: $DB_LABEL is up as ${KINDS[$i]} on $net ($DB_TEST_VAR)"
done

# COMMAND runs as one more container on the network. Variables go by name (-e NAME), so no value is on a command line.
RUN_ENV=(-e CI=true)
((cpus > 0)) && RUN_ENV+=(-e "VITEST_MAX_WORKERS=$cpus")
for i in ${KINDS[@]+"${!KINDS[@]}"}; do
  export "${DB_VARS[$i]}=${DB_URLS[$i]}"
  RUN_ENV+=(-e "${DB_VARS[$i]}")
done
for n in ${env_names[@]+"${env_names[@]}"}; do RUN_ENV+=(-e "$n"); done
# Under GitHub Actions (or CI_PROBE=1) say how the test container is run and prove, with the same arguments, that it can write into the
# checkout, so a permission failure on a runner shows its cause in the log at once instead of as an error from the tests.
if [[ -n "${CI_PROBE:-${GITHUB_ACTIONS:-}}" ]]; then
  echo "ci-in-containers: test container: $engine run --network $net ${SEC_ARGS[*]:-} ${USER_ARGS[*]:-} -v $here:$here -w $workdir $node_image"
  "$engine" run --rm --name "$runner_name-probe" --network "$net" "${PODIUM_LABELS[@]}" "${RUN_LABEL[@]}" ${SEC_ARGS[@]+"${SEC_ARGS[@]}"} ${CPU_ARGS[@]+"${CPU_ARGS[@]}"} ${USER_ARGS[@]+"${USER_ARGS[@]}"} \
    -v "$here:$here" -w "$workdir" "$node_image" sh -c 'echo "probe: $(id)"; ls -ldn . server 2>&1 | sed "s/^/probe: /"; if touch server/.ci-probe 2>/dev/null; then rm -f server/.ci-probe; echo "probe: can write into server/"; else echo "probe: CANNOT write into server/"; fi' </dev/null 2>&1 || true
fi
RUN_PID=""
"$engine" run --name "$runner_name" --network "$net" "${PODIUM_LABELS[@]}" "${RUN_LABEL[@]}" ${SEC_ARGS[@]+"${SEC_ARGS[@]}"} ${CPU_ARGS[@]+"${CPU_ARGS[@]}"} ${USER_ARGS[@]+"${USER_ARGS[@]}"} "${RUN_ENV[@]}" \
  -v "$here:$here" -w "$workdir" "$node_image" "$@" </dev/null &
RUN_PID=$!
wait "$RUN_PID"
rc=$?
RUN_PID=""
exit "$rc"
