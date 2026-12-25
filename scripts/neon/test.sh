#!/usr/bin/env bash
#
# Runs tests/neon against a real PostgreSQL server.
#
#   npm run test:neon                                        # starts a throwaway server
#   NEON_TEST_ADMIN_URL=postgres://… npm run test:neon       # uses one you name
#
# Each suite creates its own database there and drops it. The role needs
# CREATEDB and CREATEROLE. Never name a production server.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [[ -z "${NEON_TEST_ADMIN_URL:-}" ]]; then
  BIN="$(pg_config --bindir 2>/dev/null || true)"
  [[ -x "$BIN/initdb" ]] || BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
  [[ -x "$BIN/initdb" ]] || { echo "PostgreSQL server binaries not found. Install them, or set NEON_TEST_ADMIN_URL." >&2; exit 2; }
  DATA="$(mktemp -d)"
  # PostgreSQL refuses to run as root.
  as() { if [[ "$(id -u)" == 0 ]]; then su postgres -s /bin/bash -c "$1"; else bash -c "$1"; fi; }
  [[ "$(id -u)" != 0 ]] || chown postgres "$DATA"
  PORT="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
  trap 'as "\"$BIN/pg_ctl\" -D \"$DATA/db\" stop -m immediate" >/dev/null 2>&1 || true; rm -rf "$DATA"' EXIT
  as "\"$BIN/initdb\" -D \"$DATA/db\" -U postgres -A trust -E UTF8 --locale=C.UTF-8" >/dev/null
  as "\"$BIN/pg_ctl\" -D \"$DATA/db\" -w -l \"$DATA/log\" -o \"-p $PORT -h 127.0.0.1 -k $DATA -c fsync=off\" start" >/dev/null
  export NEON_TEST_ADMIN_URL="postgres://postgres@127.0.0.1:$PORT/postgres"
fi
npx vitest run -c vitest.neon.config.ts "$@"
