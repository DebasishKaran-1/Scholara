#!/bin/zsh
# A private, disposable PostgreSQL for development and tests. It never touches any other Postgres on this machine:
# its own data directory (.local/postgres), its own port (54329), trust authentication on localhost only.
#   scripts/dev-postgres.sh start|stop|status|reset|url
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$ROOT/.local/postgres"
PORT="${SCHOLARA_PG_PORT:-54329}"
BIN="${PG_BIN:-$(dirname "$(command -v pg_ctl)")}"
case "$1" in
  start)
    [ -d "$DATA" ] || { mkdir -p "$DATA"; "$BIN/initdb" -D "$DATA" -U postgres -A trust --no-locale -E UTF8 >/dev/null; }
    "$BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1 || "$BIN/pg_ctl" -D "$DATA" -o "-p $PORT -c listen_addresses=127.0.0.1 -k $DATA" -l "$DATA/server.log" -w start >/dev/null
    "$BIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -d postgres -Atc "select 1 from pg_database where datname='scholara_dev'" | grep -q 1 || "$BIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres scholara_dev
    echo "postgres://postgres@127.0.0.1:$PORT/scholara_dev" ;;
  stop) "$BIN/pg_ctl" -D "$DATA" -m fast stop ;;
  status) "$BIN/pg_ctl" -D "$DATA" status ;;
  reset) "$BIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; "$0" start ;;
  url) echo "postgres://postgres@127.0.0.1:$PORT/scholara_dev" ;;
  *) echo "usage: $0 start|stop|status|reset|url"; exit 2 ;;
esac
