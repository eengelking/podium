#!/usr/bin/env bash
# Runs the end-to-end suite (e2e/, #782, DECISIONS 49) in containers: Podium's own image as the server and the pinned
# cypress/included image as the runner, on one private network. Nothing is installed on the host and no port is opened on it.
# Podman or Docker; the same script runs on a Mac with Podman and on ubuntu-latest with Docker.
set -uo pipefail

# Pinned by version and digest (an index covering amd64 and arm64). Change both together, on purpose, and update DECISIONS 49.
CYPRESS_IMAGE="${E2E_CYPRESS_IMAGE:-docker.io/cypress/included:16.7.0@sha256:83cbe9429f642537260ecb496867f344103402dc6991fac4bccfe1a3abdf24bf}"
# The tag carries a checksum of this checkout's path, so two worktrees (or two sessions) never overwrite each other's image: a shared
# "latest" let one run test another branch's code.
SERVER_IMAGE="${E2E_SERVER_IMAGE:-localhost/podium-e2e:$(cd "$(dirname "$0")/.." && pwd | cksum | cut -d' ' -f1)}"

usage() {
  sed "s/@DB_KINDS@/$(node "$(dirname "$0")/db-adapters.mjs" kinds --e2e 2>/dev/null | sed 's/ /, /g')/" <<'USAGE'
Usage: scripts/e2e-up.sh [run] [options] [-- <cypress run arguments>]
       scripts/e2e-up.sh build [--no-build] [--engine NAME]
       scripts/e2e-up.sh down

Builds Podium's image from the Containerfile, starts it as the server on a private container network with a fresh database,
waits until /api/fleet/health answers and its serverVersion equals package.json's, then runs the Cypress suite from e2e/ in the
pinned cypress/included container. The specs call back into this script (through a mounted folder, not a port) to restart,
pause and resume the server and to reseed it. Each such request logs one line with its time (a restart split into the database,
the server and the seed), and the run logs the count and total time of each kind at the end. At the end, always, every container,
network and volume it made is removed.

Commands:
  run     (default) build, start, test, tear down. Exit 0 every spec passed, 1 a spec failed, 2 the run could not start or
          the Cypress container did not finish (the engine could not start it, it was killed, for example out of memory, or it
          hung and was stopped).
  build   Build the server image and pull the Cypress image, then exit (0, or 2 if either fails). scripts/e2e-all.sh runs it once
          before its runs, which then use --no-build, so parallel runs do not build the same image at the same time. With
          --no-build it only checks the server image is there and pulls a missing Cypress image.
  down    Remove containers, networks and volumes carrying the e2e label, whichever run made them. That includes another session's
          suite that is running right now, so never use it by hand. To clear leftovers, use
          `node scripts/podman-sweep.mjs` instead: a dry run that lists only what belongs to a worktree that is gone, and keeps
          what a running run uses. The E2E workflow runs `down` as its last step because its self-hosted job runs alone.

Options:
  --no-build        Reuse the image already built (localhost/podium-e2e:<checksum of this checkout>). Fails if it is not there.
  --engine NAME     podman or docker (default: podman if installed, else docker; or $E2E_ENGINE).
  --out DIR         Where failure screenshots and the scrubbed server log go (default e2e/results, which git ignores).
  -h, --help        Show this help.
Anything after -- goes to `cypress run`, for example:
  scripts/e2e-up.sh -- --spec "cypress/e2e/wall/**"

Environment:
  E2E_SECRET        The admin secret (PODIUM_TOKEN) of the throwaway server. Default: a new random one for each run, kept in a
                    mode-600 file in a temp folder, passed to the containers through env files, and printed nowhere. CI sets it
                    and masks it.
  E2E_CPUS / E2E_MEMORY
                    Limit the database, server and Cypress containers (for example E2E_CPUS=2 E2E_MEMORY=4g, the size of a GitHub
                    runner), to reproduce a slow machine or to keep one run from taking a shared host (the E2E workflow sets
                    E2E_CPUS=2). Default: unlimited. The run ends with a line that says the CPU limit the Cypress container was
                    really under, what it used and how often the limit held it back; below 2 it is held back often and specs get
                    slower (#1656). A tmpfs data folder (up to 1g, about 400 MB used) counts against a
                    container's memory limit, so give E2E_MEMORY at least 2g with a database server.
  E2E_DB            One of: @DB_KINDS@ (default sqlite; the list is scripts/db-adapters.mjs). With a database server (postgres,
                    mariadb) its container runs beside the server on the same private network, the server gets PODIUM_DB=<kind>://...
                    for it, and "a fresh database" (the specs' restart) drops and recreates that database instead of emptying /data.
                    The password is random per run, kept in mode-600 env files and scrubbed from the server log copy, and printed
                    nowhere; the server's own output shows host:port/dbname only. A database whose entry has a dataTmpfs
                    (scripts/db-adapters.mjs: PostgreSQL and MariaDB today) keeps its data folder in memory, and SQLite's /data is
                    a tmpfs too, so a restart does not wait on the disk (#1621); a database with no dataTmpfs uses a named volume.
  E2E_PG_IMAGE      The PostgreSQL image for E2E_DB=postgres (default docker.io/library/postgres:17-alpine, the tested version 17;
                    another version is untested, and needs 13 or newer for DROP DATABASE ... WITH (FORCE)).
  E2E_MARIADB_IMAGE The MariaDB image for E2E_DB=mariadb (default docker.io/library/mariadb:11.4.13, the tested version 11.4,
                    pinned; another version is untested).
  E2E_HANG_S        Seconds with nothing printed by Cypress after which the run counts as hung (default 360, scripts/e2e-watchdog.mjs, #1461).
                    The run's own Cypress container is then stopped, the message names the spec and the test, and --out gets hang.txt (the
                    container's processes, and what the browser's page answered) with screenshots/hang.png if the page still draws. Each
                    run prints the longest time it had nothing to print, so the limit can be checked against it.
  E2E_KEEP=1        Keep the temp folder, the server container's data volume (a kept SQLite run uses a volume, not the tmpfs) and the database
                    container for looking at (tear down the rest). A tmpfs data folder lives only as long as its container runs, so
                    a kept database's data is there until the removal command this prints runs, and is gone if the container is stopped.
  E2E_CYPRESS_IMAGE Override the pinned Cypress image (a different version needs a new digest and a DECISIONS 49 note).
  PODIUM_DB_LOCK    off skips the machine's database lock. `run` takes it (scripts/db-lock.sh) when E2E_DB is a database server, so that only
                    one database test job runs at a time per user, and waits its turn; a SQLite run takes no lock, and a run started by
                    scripts/e2e-all.sh is already under it and does not wait.
                    PODIUM_DB_LOCK_TIMEOUT_S=N gives up (exit 3) after N seconds of waiting. CI skips it.

Cypress itself is never installed: the image carries it. axe-core is mounted read-only from node_modules (a root dev dependency).
Exit code: 0 passed, 1 a spec or a check failed, 2 a setup error.
USAGE
}

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB_KIND="${E2E_DB:-sqlite}"
# The kinds and what each database container needs come from one table (scripts/db-adapters.mjs, #823).
DB_KINDS="$(node "$ROOT/scripts/db-adapters.mjs" kinds --e2e)" || { echo "could not read scripts/db-adapters.mjs (is node on PATH?)" >&2; exit 2; }
[[ " $DB_KINDS " == *" $DB_KIND "* ]] || { echo "E2E_DB must be one of $DB_KINDS, not \"$DB_KIND\" (see --help)" >&2; exit 2; }
[[ -z "${E2E_HANG_S:-}" || "$E2E_HANG_S" =~ ^[1-9][0-9]*$ ]] || { echo "E2E_HANG_S must be a whole number of seconds, 1 or more, not \"$E2E_HANG_S\" (see --help)" >&2; exit 2; }
CMD="run"
BUILD=1
ENGINE="${E2E_ENGINE:-}"
OUT="${E2E_OUT:-$ROOT/e2e/results}"
REST=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    run|build|down) CMD="$1"; shift ;;
    --no-build) BUILD=0; shift ;;
    --engine) ENGINE="${2:?--engine needs podman or docker}"; shift 2 ;;
    --out) OUT="${2:?--out needs a folder}"; shift 2 ;;
    --) shift; REST=("$@"); break ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done

if [[ -z "$ENGINE" ]]; then
  if command -v podman >/dev/null 2>&1; then ENGINE=podman; elif command -v docker >/dev/null 2>&1; then ENGINE=docker; fi
fi
[[ "$ENGINE" == podman || "$ENGINE" == docker ]] || { echo "need podman or docker on PATH (or --engine)" >&2; exit 2; }
E="$ENGINE"

LABEL="dev.podium.e2e"
# The issue, branch and worktree this run is for (#1619), on every container, volume, network and image it makes, beside LABEL.
# shellcheck disable=SC2154
labels_sh="$(node "$ROOT/scripts/container-labels.mjs" --shell)" || { echo "could not read scripts/container-labels.mjs (see the error above; node and git must be installed)" >&2; exit 2; }
eval "$labels_sh"
say(){ echo "e2e: $*"; }
fail() { echo "e2e: FAIL  $*" >&2; }

# Removes everything carrying our label. Used by teardown (this run's id) and by `down` (any run).
remove_labelled() {
  local filter="label=$LABEL${1:+=$1}" ids
  ids="$($E ps -aq --filter "$filter" 2>/dev/null)"
  # shellcheck disable=SC2086
  # -v takes each container's anonymous volumes with it: the postgres and mariadb images declare a data VOLUME that no label reaches.
  [[ -n "$ids" ]] && $E rm -f -v $ids >/dev/null 2>&1
  ids="$($E volume ls -q --filter "$filter" 2>/dev/null)"
  # shellcheck disable=SC2086
  [[ -n "$ids" ]] && $E volume rm -f $ids >/dev/null 2>&1
  ids="$($E network ls -q --filter "$filter" 2>/dev/null)"
  # shellcheck disable=SC2086
  [[ -n "$ids" ]] && $E network rm -f $ids >/dev/null 2>&1
  return 0
}
leftovers() {
  { $E ps -aq --filter "label=$LABEL${1:+=$1}"; $E volume ls -q --filter "label=$LABEL${1:+=$1}"; $E network ls -q --filter "label=$LABEL${1:+=$1}"; } 2>/dev/null
}

# Builds the server image of this checkout (unless --no-build) and pulls the pinned Cypress image if it is missing. Exit 2 on failure.
build_images() {
  if [[ "$BUILD" == 1 ]]; then
    say "building $SERVER_IMAGE from the Containerfile ($E build, cached layers)"
    $E build -q "${PODIUM_LABELS[@]}" --build-arg PODIUM_BUILD= -t "$SERVER_IMAGE" -f "$ROOT/Containerfile" "$ROOT" >/dev/null || { fail "image build failed"; exit 2; }
  fi
  $E image inspect "$SERVER_IMAGE" >/dev/null 2>&1 || { fail "$SERVER_IMAGE is not built; run without --no-build"; exit 2; }
  if ! $E image inspect "$CYPRESS_IMAGE" >/dev/null 2>&1; then
    say "pulling $CYPRESS_IMAGE (about 2.5 GB the first time)"
    $E pull -q "$CYPRESS_IMAGE" >/dev/null || { fail "could not pull the Cypress image"; exit 2; }
  fi
}

if [[ "$CMD" == down ]]; then
  remove_labelled ""
  if [[ -n "$(leftovers "")" ]]; then fail "something with label $LABEL is still there"; exit 1; fi
  say "nothing left"
  exit 0
fi

$E info >/dev/null 2>&1 || { fail "$E is not usable ($E info fails). Is it running? On a Mac: podman machine start"; exit 2; }
if [[ "$CMD" == build ]]; then build_images; say "images ready"; exit 0; fi
[[ -f "$ROOT/node_modules/axe-core/axe.min.js" ]] || { fail "node_modules/axe-core is missing: run npm ci --ignore-scripts at the repo root (axe-core is a frontend dev dependency)"; exit 2; }

# One heavy database job at a time on this machine (#1284). A run started by scripts/e2e-all.sh is already under its lock and does not wait.
# A run on SQLite starts no database container, so it takes no lock.
# shellcheck source=scripts/db-lock.sh
source "$ROOT/scripts/db-lock.sh"
if [[ "$DB_KIND" != sqlite ]]; then db_lock_acquire "scripts/e2e-up.sh run"; fi

RUN="$(date +%s)-$$"
# Names carry the issue when there is one (podium-e2e-1408-<run>-srv), so `podman ps` reads without a filter. The podium-e2e- prefix stays.
P="podium-e2e-"; [[ "$PODIUM_ISSUE" == none ]] || P+="$PODIUM_ISSUE-"; P+="$RUN"
NET="$P"
SRV="$P-srv"
VOL="$P-data"
DBV="$P-db-data"
CYC="$P-cy"
DBC="$P-db"
DB_USER=podium
DB_NAME=podium_e2e
PORT=4317
URL="http://$SRV:$PORT"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/podium-e2e.XXXXXX")"
CTL="$WORK/ctl"
mkdir -p "$CTL" "$OUT"
OUT="$(cd "$OUT" && pwd)"   # absolute: a relative --out would be mounted as a named volume
chmod 700 "$WORK"
chmod 777 "$CTL" "$OUT"
SECRET="${E2E_SECRET:-$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 40)}"
VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$ROOT/package.json" | head -1)"
CTL_PID=""
# The secret as a sed pattern, so a custom E2E_SECRET with a / or & in it still scrubs.
SECRET_RE="$(printf '%s' "$SECRET" | sed 's/[][\.*^$/&]/\\&/g')"
DB_PASS="$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 32)"
# A database server (E2E_DB other than sqlite): its image, env, readiness and reset commands, and the server's URL, from the table. The
# password goes to it in the environment, never as an argument.
if [[ "$DB_KIND" != sqlite ]]; then
  DB_SHELL="$(DB_PASSWORD="$DB_PASS" node "$ROOT/scripts/db-adapters.mjs" shell "$DB_KIND" e2e --set user="$DB_USER" --set db="$DB_NAME" --set host="$DBC")" \
    || { echo "could not read the $DB_KIND entry of scripts/db-adapters.mjs" >&2; exit 2; }
  eval "$DB_SHELL"
  unset DB_SHELL
fi
EXTRA_ENV=()
LIMITS=()
[[ -n "${E2E_CPUS:-}" ]] && LIMITS+=(--cpus "$E2E_CPUS")
[[ -n "${E2E_MEMORY:-}" ]] && LIMITS+=(--memory "$E2E_MEMORY")

( umask 077
  # TLS is on, the default (#684): a reporter connects with a certificate on the reporter port and nothing else (#683), so the seeding and the specs report as the people's config files do, to $SRV, a name the serving certificate carries.
  printf 'PORT=%s\nHOST=0.0.0.0\nPODIUM_TOKEN=%s\nPODIUM_ALLOWED_HOSTS=%s\nPODIUM_LOG=info\nPODIUM_FAILURE_LIMIT=100000\n' "$PORT" "$SECRET" "$SRV" >"$WORK/server.env"
  # A seeded session stays on the wall for the whole run: long stale, linger and drop times, so no spec depends on a clock.
  printf 'STALE_AFTER_MS=7200000\nHOOK_STALE_AFTER_MS=7200000\nDROP_AFTER_MS=14400000\nLINGER_MS=7200000\nDETACHED_HIDE_AFTER_MS=7200000\n' >>"$WORK/server.env"
  if [[ "$DB_KIND" != sqlite ]]; then
    # The image sets no PODIUM_DATA_DIR, and a database that is not a file has no folder for the TLS CA, so name /data here.
    printf 'PODIUM_DB=%s\nPODIUM_DATA_DIR=/data\n' "$DB_URL" >>"$WORK/server.env"
    printf '%s\n' "${DB_ENV[@]}" >"$WORK/db.env"
  fi
  printf 'PODIUM_E2E_SECRET=%s\n' "$SECRET" >"$WORK/seed.env"
  printf 'CYPRESS_ADMIN_SECRET=%s\nCYPRESS_E2E_SERVER=%s\nCYPRESS_baseUrl=%s\nCI=1\nNO_COLOR=1\n' "$SECRET" "$SRV" "$URL" >"$WORK/cypress.env"
)
# CI masks the secret by itself; this keeps it out of the log when the runner sets it.
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then echo "::add-mask::$SECRET"; [[ "$DB_KIND" != sqlite ]] && echo "::add-mask::$DB_PASS"; fi

teardown() {
  local code=$?
  trap - EXIT INT TERM
  db_lock_release
  if [[ -n "$CTL_PID" ]]; then
    # The control loop ends after the request it is on, which a stuck engine or database never answers: after 60 s it is ended, so the teardown still happens (#1461).
    touch "$CTL/stop"
    for _ in $(seq 1 600); do [[ -f "$CTL/stopped" ]] && break; sleep 0.1; done
    [[ -f "$CTL/stopped" ]] || { fail "the control loop did not end in 60 s (a server restart is stuck?)"; kill -9 "$CTL_PID" 2>/dev/null; }
    wait "$CTL_PID" 2>/dev/null
  fi
  # The server log, scrubbed of the secret, for the CI artifact. The repo is public and artifacts are world-readable.
  $E logs "$SRV" 2>&1 | sed -e "s/$SECRET_RE/[secret]/g" -e "s/$DB_PASS/[db password]/g" >"$OUT/server.log" 2>/dev/null
  chmod 666 "$OUT/server.log" 2>/dev/null
  if [[ "${E2E_KEEP:-0}" == 1 ]]; then
    $E rm -f -v "$CYC" >/dev/null 2>&1
    keep_db="" ; keep_dbv="" ; keep_vol=" $VOL"
    # A database whose data folder is a tmpfs has no volume: its data goes with the container, which stays up. The server's /data is a volume in a kept run.
    [[ "$DB_KIND" != sqlite ]] && { keep_db=" $DBC" ; [[ -n "$DB_DATA_TMPFS" ]] || keep_dbv=" $DBV" ; }
    # Names this run's own objects, never `down`, which removes every run's.
    vols="$keep_vol$keep_dbv"
    say "kept $WORK${keep_vol:+ and volume $VOL} (container $SRV is stopped); to remove exactly this run's objects: $E rm -f -v $SRV$keep_db;${vols:+ $E volume rm -f$vols;} $E network rm -f $NET; rm -rf $WORK"
    $E stop "$SRV" >/dev/null 2>&1
  else
    remove_labelled "$RUN"
    rm -rf "$WORK"
    # Leftovers fail a run that passed, but do not turn a setup error (2) into a spec failure (1).
    if [[ -n "$(leftovers "$RUN")" ]]; then fail "containers, volumes or networks of run $RUN are still there"; ((code == 0)) && code=1; else say "removed every container, network and volume of run $RUN"; fi
  fi
  exit "$code"
}
trap teardown EXIT
trap 'exit 130' INT TERM

# ---- the server -------------------------------------------------------------------------------------------------------

# Polls a health URL (node's first argument) from inside a container, in one node process, every 25 ms until it answers ok, for at
# most the milliseconds of its second argument, and prints its serverVersion. One process for the whole wait (#1623): a new `exec` and
# node for each try, with a 0.5 s sleep between tries, was about half of a restart's server time. The limit is elapsed time (#1580).
HEALTH_POLL='const [url, max] = process.argv.slice(1), end = performance.now() + Number(max);
const again = () => (performance.now() > end ? process.exit(1) : setTimeout(go, 25));
const go = () => fetch(url, { signal: AbortSignal.timeout(2000) })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((j) => { process.stdout.write(String(j.serverVersion)); process.exit(0); }, again);
go();'

# Checks the version server_up's poll printed ($1), or shows why the server did not answer.
server_check() {
  if [[ -z "$1" ]]; then fail "the server did not answer /api/fleet/health"; $E logs --tail 20 "$SRV" 2>&1 | sed "s/$SECRET_RE/[secret]/g" >&2; return 1; fi
  if [[ "$1" != "$VERSION" ]]; then fail "serverVersion is $1 but package.json says $VERSION: the image is stale (rebuild without --no-build)"; return 1; fi
}

# Waits for the running server to answer, in one exec.
server_wait() { server_check "$(server_up wait </dev/null)"; }

# ---- the database (E2E_DB other than sqlite) --------------------------------------------------------------------------
# What each kind runs is in scripts/db-adapters.mjs: DB_IMAGE with DB_ARGS, DB_READY (exits 0 once the final server answers: the
# official images first run a temporary socket-only server for their init, then restart) and DB_RESET (an empty database of the same
# name, run inside the container with the credentials it already holds).

db_create() {
  local data_mount
  if [[ -n "$DB_DATA_TMPFS" ]]; then
    # The data folder is memory: it overrides the image's VOLUME, so there is no volume at all, and it goes with the container (#1621).
    data_mount=(--tmpfs "$DB_DATA_DIR:$DB_DATA_TMPFS")
  else
    # The image declares its data folder a VOLUME, which the engine would make anonymous and label with nothing: a named, labelled one takes its place.
    $E volume rm -f "$DBV" >/dev/null 2>&1
    $E volume create --label "$LABEL=$RUN" "${PODIUM_LABELS[@]}" "$DBV" >/dev/null || return 1
    data_mount=(-v "$DBV:$DB_DATA_DIR")
  fi
  $E run -d --name "$DBC" --label "$LABEL=$RUN" "${PODIUM_LABELS[@]}" "${data_mount[@]}" --network "$NET" --network-alias "$DBC" ${LIMITS[@]+"${LIMITS[@]}"} \
    --env-file "$WORK/db.env" "$DB_IMAGE" ${DB_ARGS[@]+"${DB_ARGS[@]}"} >/dev/null || return 1
  local i
  for i in $(seq 1 120); do
    $E exec "$DBC" "${DB_READY[@]}" >/dev/null 2>&1 && return 0
    [[ "$($E inspect -f '{{.State.Running}}' "$DBC" 2>/dev/null)" == true ]] || break
    sleep 0.5
  done
  fail "$DB_LABEL did not answer"
  $E logs --tail 20 "$DBC" 2>&1 | sed "s/$DB_PASS/[db password]/g" >&2
  return 1
}

# An empty database of the same name, for a fresh start. The server is down (held) while this runs, so nothing is connected.
db_reset() {
  $E exec -i "$DBC" "${DB_RESET[@]}" </dev/null 2>&1 | sed "s/$DB_PASS/[db password]/g" >&2
  return "${PIPESTATUS[0]}"
}

# The server container is made once and lives for the whole run. Its PID 1 is a small supervisor that starts the server as a child, so a
# restart is a new server process in the same container, not a new container. That matters: removing and recreating the container
# tears down its network endpoint, and the proxy inside the Cypress container (and Chrome) keep pooled connections to the old one. On
# GitHub's Docker the first request on such a dead connection hung until the page-load or request timeout (30 s), on the first request
# after every restart. Killing the process instead closes every socket cleanly (FIN or RST) while the network is still there.
# Control files inside the container: /tmp/hold (do not start the server), /tmp/wipe (empty /data first), /tmp/next.env (variables for
# the next start, one NAME='VALUE' per line), /tmp/pid (the running server).
SUPERVISOR='cd /app
trap '"'"'kill -9 "$(cat /tmp/pid 2>/dev/null)" 2>/dev/null; exit 0'"'"' TERM INT
while :; do
  while [ -f /tmp/hold ]; do sleep 0.02; done
  if [ -f /tmp/wipe ]; then rm -rf /data/* /data/.[!.]* 2>/dev/null; rm -f /tmp/wipe; fi
  ( set -a; [ -f /tmp/next.env ] && . /tmp/next.env; exec node server/dist/index.js ) &
  echo $! >/tmp/pid
  wait $!
done'

# Changes the server process and waits for the new one in a single exec (#1623), printing its serverVersion. $1 is "hold" to kill it
# and keep it down until released (prints nothing and does not wait), "restart" to kill it and let the supervisor start it again (on
# an empty /data when $2 is "wipe", with the variables on stdin), "resume" to release a hold, "wait" only to wait. The kill returns
# once the process is gone, and the wait is HEALTH_POLL, at most 60 s. Every mode but "restart" is given </dev/null.
server_up() {
  $E exec -i "$SRV" sh -c '
    case "$1" in hold|restart)
      touch /tmp/hold
      [ "$2" = wipe ] && touch /tmp/wipe
      [ "$1" = restart ] && cat >/tmp/next.env
      p="$(cat /tmp/pid 2>/dev/null)"
      [ -n "$p" ] && kill -9 "$p" 2>/dev/null
      while [ -n "$p" ] && kill -0 "$p" 2>/dev/null; do sleep 0.02; done ;;
    esac
    [ "$1" = hold ] && exit 0
    [ "$1" = wait ] || rm -f /tmp/hold
    exec node -e "$3" "$4" 60000' sh "$1" "${2:-}" "$HEALTH_POLL" "http://127.0.0.1:$PORT/api/fleet/health"
}

# Proves the new server answers on the network from the Cypress container's side, through a fresh connection, before a spec runs: one
# exec of HEALTH_POLL, at most 30 s.
client_wait() {
  [[ "$($E inspect -f '{{.State.Running}}' "$CYC" 2>/dev/null)" == true ]] || return 0
  $E exec "$CYC" node -e "$HEALTH_POLL" "$URL/api/fleet/health" 30000 >/dev/null 2>&1 && return 0
  fail "the server answers inside its container but not from the Cypress container"
  return 1
}

# Creates the server container (first start only, with a fresh volume).
server_create() {
  $E rm -f -v "$SRV" >/dev/null 2>&1
  local data_mount
  if [[ "$DB_KIND" == sqlite && "${E2E_KEEP:-0}" != 1 ]]; then
    # SQLite's file is in /data, so /data is memory too (#1621): mode 1777 because the image runs as `node` and a tmpfs is root's. It goes with the container,
    # so a run kept for looking at (E2E_KEEP=1, whose server container is stopped) uses the named volume instead.
    data_mount=(--tmpfs "/data:rw,size=1g,mode=1777")
  else
    $E volume rm -f "$VOL" >/dev/null 2>&1
    $E volume create --label "$LABEL=$RUN" "${PODIUM_LABELS[@]}" "$VOL" >/dev/null || return 1
    data_mount=(-v "$VOL:/data")
  fi
  if [[ "$DB_KIND" != sqlite ]]; then db_create || return 1; fi
  # scripts/, plugin/core, package.json and /ctl are for server_seed, which runs in this container; the server reads none of them.
  $E run -d --name "$SRV" --label "$LABEL=$RUN" "${PODIUM_LABELS[@]}" --network "$NET" --ip "$SRV_IP" --network-alias "$SRV" ${LIMITS[@]+"${LIMITS[@]}"} \
    -v "$ROOT/scripts:/repo/scripts:ro" -v "$ROOT/plugin/core:/repo/plugin/core:ro" -v "$ROOT/package.json:/repo/package.json:ro" -v "$CTL:/ctl" \
    --env-file "$WORK/server.env" "${data_mount[@]}" --entrypoint sh "$SERVER_IMAGE" -c "$SUPERVISOR" >/dev/null || return 1
  server_wait
}

# A fresh database: a new server process on an empty /data, with this request's variables (EXTRA_ENV). With a database server, DB_MS
# is set to the milliseconds the database's drop and recreate took, for the control timing line.
server_fresh() {
  local e v vars="" q="'" qq="'\\''" t0
  DB_MS=0
  for e in ${EXTRA_ENV[@]+"${EXTRA_ENV[@]}"}; do v="${e#*=}"; vars+="${e%%=*}='${v//$q/$qq}'"$'\n'; done
  # With a database server the supervisor's wipe of /data does not empty the database: hold the server down, recreate it, then start.
  if [[ "$DB_KIND" != sqlite ]]; then
    t0="$(now_ms)"
    server_up hold </dev/null && db_reset || return 1
    DB_MS=$(($(now_ms) - t0))
  fi
  server_check "$(printf '%s' "$vars" | server_up restart wipe)" && client_wait
}

# The seed runs in the server's own container (#1623), which has scripts/, plugin/core and /ctl mounted for it (server_create), so a
# reseed is an exec and not a new container. The admin secret comes from seed.env, never from an argument.
server_seed() {
  # shellcheck disable=SC2086
  $E exec --env-file "$WORK/seed.env" "$SRV" node /repo/scripts/e2e-seed.mjs --url "$URL" --out /ctl/seed.json ${SEED_ARGS:-} </dev/null >"$WORK/seed.log" 2>&1 \
    || { fail "the seed failed"; sed "s/$SECRET_RE/[secret]/g" "$WORK/seed.log" >&2; return 1; }
}

# ---- the control channel -----------------------------------------------------------------------------------------------
# A spec asks for a server restart, pause or resume by writing a request file into the mounted folder; this loop does it and
# writes the answer. No port, no engine socket in the Cypress container. Request file: first line the command (restart, pause or
# resume), then optional lines: env=NAME=VALUE, seed=<seed arguments>, noseed=1.
# Each request logs one line with its time, a restart split into its parts, and the loop logs the count and total of each kind when
# the run ends (#1130), so a run's log shows how much of it went to restarts.

# Milliseconds since the epoch. perl's Time::HiRes is on macOS and ubuntu alike; date +%N is GNU only. Whole seconds without perl.
now_ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000' 2>/dev/null || echo "$(($(date +%s) * 1000))"; }
# Milliseconds as seconds with two decimals: 3420 -> 3.42s.
secs() { printf '%d.%02ds' $(($1 / 1000)) $((($1 % 1000) / 10)); }

# Totals per kind for the summary line (bash 3.2 has no associative arrays, and the kinds are fixed).
N_RESTART=0 MS_RESTART=0 MS_DB=0 MS_SERVER=0 MS_SEED=0 N_PAUSE=0 MS_PAUSE=0 N_RESUME=0 MS_RESUME=0 N_OTHER=0 MS_OTHER=0

handle() {
  local cmd="" line noseed=0 t0 t1 ms rc parts="" word=failed
  EXTRA_ENV=()
  SEED_ARGS=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      env=*) EXTRA_ENV+=("${line#env=}") ;;
      seed=*) SEED_ARGS="${line#seed=}" ;;
      noseed=1) noseed=1 ;;
      "") ;;
      *) [[ -z "$cmd" ]] && cmd="$line" ;;
    esac
  done <"$CTL/cur"
  t0="$(now_ms)"
  case "$cmd" in
    restart)
      server_fresh; rc=$?
      t1="$(now_ms)"
      ((DB_MS > 0)) && parts="database $(secs "$DB_MS"), "
      parts+="server $(secs $((t1 - t0 - DB_MS)))"
      MS_DB=$((MS_DB + DB_MS)) ; MS_SERVER=$((MS_SERVER + t1 - t0 - DB_MS))
      if ((rc == 0)) && [[ $noseed != 1 ]]; then
        server_seed; rc=$?
        ms=$(($(now_ms) - t1)) ; parts+=", seed $(secs "$ms")" ; MS_SEED=$((MS_SEED + ms))
      fi
      ;;
    pause) server_up hold </dev/null; rc=$? ;;
    resume) server_check "$(server_up resume </dev/null)" && client_wait; rc=$? ;;
    *) fail "unknown control command: $cmd"; rc=1 ;;
  esac
  ms=$(($(now_ms) - t0))
  case "$cmd" in
    restart) N_RESTART=$((N_RESTART + 1)) ; MS_RESTART=$((MS_RESTART + ms)) ;;
    pause) N_PAUSE=$((N_PAUSE + 1)) ; MS_PAUSE=$((MS_PAUSE + ms)) ;;
    resume) N_RESUME=$((N_RESUME + 1)) ; MS_RESUME=$((MS_RESUME + ms)) ;;
    *) N_OTHER=$((N_OTHER + 1)) ; MS_OTHER=$((MS_OTHER + ms)) ;;
  esac
  ((rc == 0)) && word=ok
  say "control ${cmd:-(empty)} $(secs "$ms")${parts:+ ($parts)} $word"
  return "$rc"
}

# One line at the end of the run: how many requests of each kind, and their total time (a restart's split into its parts).
control_summary() {
  local all=$((N_RESTART + N_PAUSE + N_RESUME + N_OTHER)) line=""
  if ((all == 0)); then say "control requests: none"; return; fi
  if ((N_RESTART)); then
    line="restart $N_RESTART in $(secs "$MS_RESTART") ("
    ((MS_DB > 0)) && line+="database $(secs "$MS_DB"), "
    line+="server $(secs "$MS_SERVER"), seed $(secs "$MS_SEED"))"
  fi
  ((N_PAUSE)) && line+="${line:+, }pause $N_PAUSE in $(secs "$MS_PAUSE")"
  ((N_RESUME)) && line+="${line:+, }resume $N_RESUME in $(secs "$MS_RESUME")"
  ((N_OTHER)) && line+="${line:+, }unknown $N_OTHER in $(secs "$MS_OTHER")"
  say "control requests: $line"
}

controller() {
  while [[ ! -f "$CTL/stop" ]]; do
    if [[ -f "$CTL/req" ]]; then
      mv "$CTL/req" "$CTL/cur"
      rm -f "$CTL/ack"
      if handle; then echo ok >"$CTL/ack.tmp"; else echo fail >"$CTL/ack.tmp"; fi
      mv "$CTL/ack.tmp" "$CTL/ack"
    fi
    # A restart waits on this before it starts, so it is short (#1623); an idle loop of 20 checks a second costs nothing worth counting.
    sleep 0.05
  done
  control_summary
  touch "$CTL/stopped"
}

# ---- run --------------------------------------------------------------------------------------------------------------

build_images

# The server container is recreated by a restart, and the browser (and Cypress's proxy) cache a name's address, so the server keeps a
# fixed address on a network of its own. A /24 is picked at random from 10.200.0.0 to 10.249.255.0 and retried if it is taken.
SRV_IP=""
for _ in 1 2 3 4 5 6 7 8; do
  SUBNET="10.$((200 + RANDOM % 50)).$((RANDOM % 256))"
  if $E network create --label "$LABEL=$RUN" "${PODIUM_LABELS[@]}" --subnet "$SUBNET.0/24" "$NET" >/dev/null 2>&1; then SRV_IP="$SUBNET.10"; break; fi
done
[[ -n "$SRV_IP" ]] || { fail "could not create the network"; exit 2; }
say "run $RUN: server $SRV, network $NET, database $DB_KIND"
# A server that does not start or seed (no memory for another container, a stale image) is a setup error, never a spec failure.
server_create || exit 2
server_seed || exit 2
say "server is $VERSION and seeded"

controller &
CTL_PID=$!

# What the Cypress container used of the CPU, and how often its limit held it back (#1656), from the copy of its own cgroup files it leaves
# in $CTL/cpu. It is the limit in force, not the one asked for: an engine that cannot limit CPU may ignore --cpus. $1 is the run's seconds.
cpu_report() {
  [[ -s "$CTL/cpu" ]] || { say "Cypress container CPU: not known (no cgroup v2 counters)"; return; }
  say "$(awk -v secs="$1" -v asked="${E2E_CPUS:-}" '
    NR == 1 { capped = $1 != "max"; limit = capped ? "limit " $1 / $2 " CPUs" : "no limit" (asked ? ", although E2E_CPUS=" asked " was asked for" : ""); next }
    { v[$1] = $2 }
    END {
      printf "Cypress container CPU: %s, used %.1f CPU-seconds in %ds", limit, v["usage_usec"] / 1e6, secs
      if (capped && v["nr_periods"]) printf ", held back in %d of %d periods (%.1f%%)", v["nr_throttled"], v["nr_periods"], 100 * v["nr_throttled"] / v["nr_periods"]
    }' "$CTL/cpu")"
}

say "running Cypress $CYPRESS_IMAGE"
cypress_start=$SECONDS
# The container is gone when Cypress ends (--rm), so a loop in it copies its CPU limit and counters to /ctl every 2 seconds for cpu_report.
# Cypress stays PID 1 (exec), so an interrupt still reaches it, and the loop ends with it.
# The watchdog copies the output to the log, and stops this container when nothing is printed for E2E_HANG_S seconds (#1461).
rm -f "$OUT/hang.txt" "$OUT/screenshots/hang.png"
node "$ROOT/scripts/e2e-watchdog.mjs" --engine "$E" --container "$CYC" --at "$CTL/at.json" --log "$WORK/cypress.log" --out "$OUT" -- \
  $E run --rm --name "$CYC" --label "$LABEL=$RUN" "${PODIUM_LABELS[@]}" --network "$NET" --shm-size=1g ${LIMITS[@]+"${LIMITS[@]}"} --env-file "$WORK/cypress.env" \
  -v "$ROOT/e2e:/e2e-src:ro" -v "$ROOT/scripts:/repo/scripts:ro" -v "$ROOT/plugin/core:/repo/plugin/core:ro" -v "$ROOT/package.json:/repo/package.json:ro" \
  -v "$ROOT/node_modules/axe-core/axe.min.js:/repo/axe.min.js:ro" -v "$CTL:/ctl" -v "$OUT:/out" \
  --entrypoint sh -w / "$CYPRESS_IMAGE" -c \
  '(cd /sys/fs/cgroup && while { cat cpu.max || echo max; } >/ctl/cpu.tmp && cat cpu.stat >>/ctl/cpu.tmp && mv /ctl/cpu.tmp /ctl/cpu; do sleep 2; done) >/dev/null 2>&1 &
  mkdir -p /e2e && cp -R /e2e-src/cypress /e2e-src/support /e2e-src/cypress.config.cjs /e2e/ && cd /e2e && exec cypress run --project . --config-file cypress.config.cjs --browser chrome "$@"' sh ${REST[@]+"${REST[@]}"}
code=$?
cpu_report $((SECONDS - cypress_start))
# Cypress exits with the number of failed tests, which can be any number, so the code alone cannot tell a spec failure from a container
# the engine could not start (125 to 127) or that was killed (137, out of memory). Cypress prints "(Run Finished)" and its summary
# only when it got through the run: a failure with that line is a spec failure (1), and one without it never finished, a setup error (2).
if ((code == 0)); then
  say "all specs passed"
elif [[ -s "$OUT/hang.txt" ]]; then
  fail "the run was stopped because it hung (above); what the container was doing is in $OUT/hang.txt"; code=2
elif grep -q '(Run Finished)' "$WORK/cypress.log"; then
  fail "Cypress reported failures (screenshots, if any, are in $OUT)"; code=1
else
  fail "the Cypress container exited $code before Cypress finished the run: the engine could not start it or it was killed (out of memory?)"; code=2
fi
exit $code
