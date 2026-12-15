#!/bin/bash
# Live check of session recording (#353) with a real Claude Code session in tmux against a THROWAWAY Podium server.
# It never touches your own Podium: the server binds 127.0.0.1 on its own port with a temp data dir and a random
# secret, and the test session loads no user settings (--setting-sources project), so an installed podium-reporter
# is not loaded. The session reports as a person the `server` step makes (Live353), with the reporter config the server hands out for
# them, named by PODIUM_REPORTER_CONFIG (a reporter takes a certificate only, #683; no config from your ~/.podium/ is read or sent). Run `--help` for the steps. Needs tmux, jq, curl, node 22+, and `claude` logged in.

usage() {
  cat <<'EOF'
Usage: scripts/podium-live-recording.sh <command> [args]

  server [port]           start a throwaway server (default port 4793) in the background and make the person Live353 (their token and reporter
                          config go in 0600 files in the work dir); prints the work dir
  session <dir> [name]    start one contained Claude Code session in tmux (default name p353-live-a) on haiku,
                          with the mod from this checkout, respond=everything, activityFeed and sessionRecording on
  api <dir> <METHOD> <path> [json]
                          call the server (respond and admin headers sent): Admin for /api/admin, and the person Live353 for respond routes
  verify <dir>            fail when a session shows an option `session` did not set (needs a session that has reported, #931)
  stop <dir> [name]       kill that tmux session; with no name, kills every p353-live-* session
  clean <dir>             stop the server and delete the work dir (only if it was made by `server`); drops its throwaway database (PostgreSQL or MariaDB), if any

Claude Code only: `session` starts the claude binary with its own flags (--plugin-dir, --setting-sources). To record an OpenCode
session, start one with `scripts/podium-peers-e2e.sh up --harness opencode --opencode-model <provider/model> --session-recording`.

With PODIUM_DB set to a postgres:// or mariadb:// URL, `server` runs on a new database on that server instead of a SQLite file.

Steps: server, then `session`, answer the folder-trust prompt (tmux send-keys -t <name> Down Enter), send one prompt
(the mod reports after a session's first turn), find the session id with
  api <dir> GET /api/fleet/state | jq -r '.sessions[].id'
then start recording with
  api <dir> PUT /api/fleet/respond/sessions/<id>/recording '{"loops":["@orchestrator"]}'
and drive prompts with tmux send-keys / paste-buffer and read them back with
  api <dir> GET '/api/fleet/respond/sessions/<id>/recording?limit=50'
Admin unlock lasts 10 idle minutes; sign in again with `api <dir> SIGNIN` when a call answers "locked" or 401.
EOF
}

die() { echo "podium-live-recording: $*" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")/.." && pwd)"

case "${1:-}" in
  -h|--help|"") usage ;;
  server)
    port="${2:-4793}"
    dir="$(mktemp -d)" || die "no temp dir"
    mkdir "$dir/data" "$dir/work"
    openssl rand -hex 24 > "$dir/secret"
    echo "$port" > "$dir/port"
    [[ -f "$HERE/server/dist/index.js" ]] || die "run npm run build first"
    # A SQLite file in the work dir, or, when PODIUM_DB is a postgres:// or mariadb:// URL, a database of its own on that server (its URL, with the
    # password, in a file in the 0700 work dir; `clean` drops it).
    db="$dir/data/podium.sqlite"
    if node "$HERE/scripts/throwaway-db.mjs" is-server "${PODIUM_DB:-}"; then
      db="$(node "$HERE/scripts/throwaway-db.mjs" create "$PODIUM_DB" live)" || die "could not make a database on the database server in PODIUM_DB"
      printf '%s\n' "$db" > "$dir/database-url"
      echo "database: $(node "$HERE/scripts/throwaway-db.mjs" label "$db") (throwaway)"
    fi
    PODIUM_TLS_PORT=$((port + 1)) HOST=127.0.0.1 PORT="$port" PODIUM_DB="$db" PODIUM_DATA_DIR="$dir/data" PODIUM_TOKEN="$(cat "$dir/secret")" \
      nohup node "$HERE/server/dist/index.js" > "$dir/server.log" 2>&1 &
    echo $! > "$dir/server.pid"
    sleep 2
    "$0" api "$dir" SIGNIN > /dev/null
    # The person the session reports as: their reporter config is what the session reports with (a token is no way in, #683).
    made="$("$0" api "$dir" POST /api/admin/people '{"name":"Live353"}')"
    ( umask 077
      printf '%s' "$made" | jq -r '.config.content // empty' > "$dir/reporter-config.pem"
      printf '%s' "$made" | jq -r '.token // empty' > "$dir/person-token" )
    [[ -s "$dir/reporter-config.pem" && -s "$dir/person-token" ]] || die "the server did not make the person Live353 with a reporter config (is its TLS up?): $made"
    "$0" api "$dir" SIGNIN > /dev/null
    "$0" api "$dir" PUT /api/admin/settings '{"features":{"respond":true}}' > /dev/null
    "$0" api "$dir" PUT /api/admin/settings '{"features":{"session-recording":true}}' > /dev/null
    echo "work dir: $dir  (server pid $(cat "$dir/server.pid"), port $port, flags respond and session-recording on)"
    ;;
  api)
    dir="$2"; method="$3"; path="$4"; body="${5:-}"
    [[ -f "$dir/secret" ]] || die "not a work dir: $dir"
    port="$(cat "$dir/port")"; base="http://127.0.0.1:$port"
    if [[ "$method" == "SIGNIN" ]]; then
      # The Admin unlocks with the admin secret. Respond signs in as the person the session reports as, once `server` has made them.
      admin_creds="{\"name\":\"Admin\",\"token\":\"$(cat "$dir/secret")\"}"
      respond_creds="$admin_creds"
      [[ -s "$dir/person-token" ]] && respond_creds="{\"name\":\"Live353\",\"token\":\"$(cat "$dir/person-token")\"}"
      for pair in "/api/fleet/respond/sign-in|$respond_creds" "/api/admin/unlock|$admin_creds"; do
        curl -s -m 20 -X POST -b "$dir/jar" -c "$dir/jar" -H 'X-Podium-Respond: 1' -H 'X-Podium-Admin: 1' \
          -H 'Content-Type: application/json' -H "Origin: $base" --data "${pair#*|}" "$base${pair%%|*}"; echo
      done
      exit 0
    fi
    args=(-s -m 20 -X "$method" -b "$dir/jar" -c "$dir/jar" -H 'X-Podium-Respond: 1' -H 'X-Podium-Admin: 1' -H "Origin: $base")
    [[ -n "$body" ]] && args+=(-H 'Content-Type: application/json' --data "$body")
    curl "${args[@]}" "$base$path"; echo
    ;;
  session)
    dir="$2"; name="${3:-p353-live-a}"
    [[ -f "$dir/secret" ]] || die "not a work dir: $dir"
    case "$name" in p353-live-*) ;; *) die "name must start with p353-live-" ;; esac
    port="$(cat "$dir/port")"
    # Settings for this session only: the installed reporter off, this mod's options, the person's reporter config named in the env.
    [[ -s "$dir/reporter-config.pem" ]] || die "no reporter config in $dir: start the server with 'server' first"
    # Every option of the mod is written, the rest at its default, so nothing of your own ~/.claude/settings.json decides one (#931).
    options="$(node "$HERE/scripts/podium-session-options.mjs" options "serverUrl=http://127.0.0.1:$port" respond=everything activityFeed=true sessionRecording=true flushIntervalMs=500 heartbeatMs=2000)" || die "could not build the options"
    printf '%s' "$options" > "$dir/options.json"
    cat > "$dir/settings.json" <<EOF
{
  "enabledPlugins": { "podium-reporter@eengelking-marketplace": false },
  "pluginConfigs": { "podium-reporter": { "options": $options } },
  "env": { "PODIUM_REPORTER_CONFIG": "$dir/reporter-config.pem" }
}
EOF
    echo '{"mcpServers":{}}' > "$dir/mcp.json"
    # A plugin loads only from a self-contained folder, so run the built one (#927).
    node "$HERE/scripts/plugin-build.mjs" claudecode --dev-stamp >/dev/null || die "plugin build failed"
    # env -i: nothing of the parent's PODIUM_*/CLAUDE* variables reaches the session.
    tmux new-session -d -s "$name" -x 200 -y 50 -c "$dir/work" \
      "env -i HOME=$HOME USER=$USER LOGNAME=$USER SHELL=/bin/zsh TMPDIR=${TMPDIR:-/tmp} PATH=$PATH TERM=xterm-256color claude --permission-mode default --plugin-dir $HERE/dist-dev/claudecode --settings $dir/settings.json --setting-sources project --strict-mcp-config --mcp-config $dir/mcp.json --model haiku --add-dir $dir/work"
    echo "started tmux session $name in $dir/work"
    ;;
  verify)
    # Fails when a session the server heard from shows an option `session` did not set (#931). Run it after the first turn.
    dir="$2"
    [[ -s "$dir/options.json" ]] || die "no session options in $dir: start one with 'session' first"
    node "$HERE/scripts/podium-session-options.mjs" check --url "http://127.0.0.1:$(cat "$dir/port")" --expect "$(cat "$dir/options.json")" --secret "$(cat "$dir/secret")"
    ;;
  stop)
    dir="$2"; name="${3:-}"
    if [[ -n "$name" ]]; then tmux kill-session -t "$name"
    else tmux ls -F '#{session_name}' 2>/dev/null | grep '^p353-live-' | while read -r s; do tmux kill-session -t "$s"; done; fi
    ;;
  clean)
    dir="$2"
    [[ -f "$dir/server.pid" && -f "$dir/secret" ]] || die "not a work dir made by 'server': $dir"
    kill "$(cat "$dir/server.pid")" 2>/dev/null
    if [[ -f "$dir/database-url" ]]; then node "$HERE/scripts/throwaway-db.mjs" drop "$(cat "$dir/database-url")" || echo "could not drop the throwaway database; its URL is in $dir/database-url"; fi
    rm -r "$dir"
    echo "removed $dir"
    ;;
  *) usage; exit 1 ;;
esac
