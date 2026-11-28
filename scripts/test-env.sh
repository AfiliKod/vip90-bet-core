#!/bin/sh
# One loopback-only replica set per checkout. Runtime files are never committed.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
STATE=$ROOT/.test-mongo
DATA=$STATE/data
COMMAND=${1:-status}
PURGE=${2:-}
case "$COMMAND:$PURGE" in
    up:|down:|down:--purge|status:|uri:) ;;
    *) echo 'Usage: sh scripts/test-env.sh {up|down [--purge]|status|uri}' >&2; exit 2 ;;
esac

fail() { echo "test-env: $*" >&2; exit 1; }
PORT=${TEST_MONGO_PORT:-$(printf '%s' "$ROOT" | cksum | awk '{ print 27100 + ($1 % 100) }')}
# Persist the selection, including overrides, so later commands address the same instance.
if [ -f "$STATE/port" ]; then
    SAVED_PORT=$(cat "$STATE/port")
    [ -z "${TEST_MONGO_PORT:-}" ] || [ "$PORT" = "$SAVED_PORT" ] || fail 'port override differs from saved instance; run down --purge first'
    PORT=$SAVED_PORT
fi
case "$PORT" in 271[0-9][0-9]) ;; *) fail 'TEST_MONGO_PORT must be in 27100–27199' ;; esac
REPLICA=rs-test-$PORT
URI=mongodb://127.0.0.1:$PORT/\?replicaSet=$REPLICA
CONTROL=mongodb://127.0.0.1:$PORT/admin\?directConnection=true\&serverSelectionTimeoutMS=1000

if [ "$COMMAND" = uri ]; then printf '%s\n' "$URI"; exit 0; fi
command -v mongosh >/dev/null 2>&1 || fail 'mongosh is required'
if [ "$COMMAND" = up ]; then command -v mongod >/dev/null 2>&1 || fail 'mongod is required'; fi
mkdir -p "$STATE"
mkdir "$STATE/lock" 2>/dev/null || fail 'another test-env command is running (or a stale .test-mongo/lock exists)'
trap 'rmdir "$STATE/lock" 2>/dev/null || :' EXIT
trap 'exit 1' HUP INT TERM
export TEST_MONGO_DBPATH="$DATA" TEST_MONGO_REPLICA="$REPLICA"

shell_eval() { mongosh "$CONTROL" --quiet --eval "$1"; }
ping() { shell_eval 'db.adminCommand({ping:1})' >/dev/null 2>&1; }
owned() {
    shell_eval '
      const opts = db.adminCommand({getCmdLineOpts:1}).parsed;
      if (opts.storage?.dbPath !== process.env.TEST_MONGO_DBPATH ||
          (opts.replication?.replSetName ?? opts.replication?.replSet) !== process.env.TEST_MONGO_REPLICA ||
          opts.net?.bindIp !== "127.0.0.1") quit(2);
    ' >/dev/null 2>&1
}
pid_alive() {
    [ -f "$STATE/mongod.pid" ] || return 1
    PID=$(cat "$STATE/mongod.pid")
    case "$PID" in ''|*[!0-9]*) fail 'invalid mongod PID file' ;; esac
    kill -0 "$PID" 2>/dev/null
}

case "$COMMAND" in
    up)
        if ping; then
            owned || fail 'port belongs to another MongoDB; choose a different TEST_MONGO_PORT'
        else
            pid_alive && fail 'recorded mongod is alive but unreachable; refusing to start another instance'
            mkdir -p "$DATA"
            printf '%s\n' "$PORT" > "$STATE/port"
            # --fork is available on macOS/Linux MongoDB. Only fall back when the
            # option itself is unsupported; a bind/dbpath failure must stay fatal.
            if mongod --replSet "$REPLICA" --port "$PORT" --bind_ip 127.0.0.1 \
                --dbpath "$DATA" --wiredTigerCacheSizeGB 0.5 --pidfilepath "$STATE/mongod.pid" \
                --logpath "$STATE/mongod.log" --fork > "$STATE/start.log" 2>&1; then
                :
            elif LC_ALL=C grep -Ei '(unknown|unrecogni[sz]ed|unsupported|not supported|not allowed).*fork|fork.*(unsupported|not supported|not allowed)' "$STATE/start.log" >/dev/null; then
                nohup mongod --replSet "$REPLICA" --port "$PORT" --bind_ip 127.0.0.1 \
                    --dbpath "$DATA" --wiredTigerCacheSizeGB 0.5 --pidfilepath "$STATE/mongod.pid" \
                    --logpath "$STATE/mongod.log" > "$STATE/start.log" 2>&1 < /dev/null &
                printf '%s\n' "$!" > "$STATE/mongod.pid"
            else
                cat "$STATE/start.log" >&2
                fail 'mongod failed to start'
            fi
            ATTEMPT=0
            until ping; do
                ATTEMPT=$((ATTEMPT + 1))
                [ "$ATTEMPT" -lt 30 ] || fail 'MongoDB did not become reachable; inspect .test-mongo/mongod.log'
                sleep 1
            done
            owned || fail 'MongoDB ownership check failed'
        fi
        shell_eval '
          const name = process.env.TEST_MONGO_REPLICA;
          try {
            const status = rs.status();
            if (status.set !== name) throw new Error("Unexpected replica set");
          } catch (error) {
            if (error.code !== 94) throw error; // NotYetInitialized only
            const port = db.adminCommand({getCmdLineOpts:1}).parsed.net.port;
            const result = rs.initiate({_id:name, members:[{_id:0, host:`127.0.0.1:${port}`}]});
            if (!result.ok) throw new Error("Replica set initiation failed");
          }
          let primary = false;
          for (let attempt = 0; attempt < 60; attempt++) {
            if (db.hello().isWritablePrimary) { primary = true; break; }
            sleep(500);
          }
          if (!primary) throw new Error("Replica set did not become PRIMARY");
        ' >/dev/null
        # export makes both `. ./.test-mongo/env` and automatic preload discovery work.
        printf 'export TEST_MONGO_URI=%s\n' "$URI" > "$STATE/env.tmp"
        mv "$STATE/env.tmp" "$STATE/env"
        printf 'test-env: PRIMARY on 127.0.0.1:%s (%s)\n' "$PORT" "$REPLICA"
        ;;
    status)
        ping || fail 'stopped'
        owned || fail 'port belongs to another MongoDB'
        shell_eval 'print(db.hello().isWritablePrimary ? "PRIMARY" : "not PRIMARY")'
        ;;
    down)
        if ping; then
            owned || fail 'refusing to shut down another MongoDB'
            # The shell may exit nonzero when the server closes its connection.
            shell_eval 'db.adminCommand({shutdown:1})' >/dev/null 2>&1 || :
            ATTEMPT=0
            while pid_alive; do
                ATTEMPT=$((ATTEMPT + 1))
                [ "$ATTEMPT" -lt 60 ] || fail 'mongod did not shut down; refusing to purge'
                sleep 1
            done
            ping && fail 'MongoDB is still reachable; refusing to purge'
        elif pid_alive; then
            fail 'recorded mongod is alive but unreachable; refusing to purge'
        fi
        rm -f "$STATE/env"
        if [ "$PURGE" = --purge ]; then rm -rf "$STATE"; fi
        echo 'test-env: stopped'
        ;;
esac
