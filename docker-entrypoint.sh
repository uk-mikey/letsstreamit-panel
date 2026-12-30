#!/bin/sh
# LetsStreamIt panel entrypoint.
#
# If DATABASE_URL is unset (or points at 127.0.0.1/localhost), start a private
# PostgreSQL on 127.0.0.1:5432 with its data in /var/lib/letsstreamit/pgdata,
# create the "letsstreamit" database on first start, and set DATABASE_URL.
# If DATABASE_URL names another host, start only the panel.
#
# The container starts as root so a mounted /var/lib/letsstreamit volume can be
# handed to the node user, then runs Postgres and the panel as node.
set -e

DATA_DIR=/var/lib/letsstreamit
PGDATA="$DATA_DIR/pgdata"

if [ "$(id -u)" = 0 ]; then
  mkdir -p "$DATA_DIR"
  if [ "$(stat -c %u:%g "$DATA_DIR")" != "1000:1000" ]; then
    chown -R node:node "$DATA_DIR" 2>/dev/null || true
  fi
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups "$0" "$@"
fi

if [ ! -w "$DATA_DIR" ]; then
  echo "[entrypoint] $DATA_DIR is not writable; check the volume mount" >&2
  exit 1
fi

PG_BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1)"
LOCAL_PG=0

case "${DATABASE_URL:-}" in
  "" | *127.0.0.1* | *localhost*) LOCAL_PG=1 ;;
esac

stop_pg() {
  if [ "$LOCAL_PG" = 1 ]; then
    "$PG_BIN/pg_ctl" -D "$PGDATA" -m fast -w stop >/dev/null 2>&1 || true
  fi
}

if [ "$LOCAL_PG" = 1 ]; then
  if [ -z "$PG_BIN" ]; then
    echo "[entrypoint] PostgreSQL not found" >&2
    exit 1
  fi
  if [ ! -s "$PGDATA/PG_VERSION" ]; then
    echo "[entrypoint] creating database in $PGDATA"
    mkdir -p "$PGDATA"
    "$PG_BIN/initdb" -D "$PGDATA" -U app --auth=trust --encoding=UTF8 --locale=C >/dev/null
    printf "%s\n" \
      "listen_addresses = '127.0.0.1'" \
      "port = 5432" \
      "unix_socket_directories = '/tmp'" >> "$PGDATA/postgresql.conf"
  fi
  if ! "$PG_BIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
    echo "[entrypoint] starting Postgres on 127.0.0.1:5432"
    "$PG_BIN/pg_ctl" -D "$PGDATA" -l "$PGDATA/postgres.log" -w -t 60 start >/dev/null
  fi
  if ! "$PG_BIN/psql" -h 127.0.0.1 -U app -d postgres -tAc \
      "SELECT 1 FROM pg_database WHERE datname='letsstreamit'" 2>/dev/null | grep -q 1; then
    "$PG_BIN/createdb" -h 127.0.0.1 -U app letsstreamit
  fi
  export DATABASE_URL="postgres://app@127.0.0.1:5432/letsstreamit"
fi

PANEL_PID=0
on_term() {
  if [ "$PANEL_PID" != 0 ]; then
    kill "$PANEL_PID" 2>/dev/null || true
    wait "$PANEL_PID" 2>/dev/null || true
  fi
  stop_pg
  exit 0
}
trap on_term TERM INT

"$@" &
PANEL_PID=$!
STATUS=0
wait "$PANEL_PID" || STATUS=$?
stop_pg
exit "$STATUS"
