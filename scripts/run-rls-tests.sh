#!/usr/bin/env bash
#
# Runs the SQL suites under supabase/tests against a PostgreSQL database.
#
#   npm run test:rls                       # uses a local throwaway database
#   DATABASE_URL=postgres://… npm run test:rls
#
# With DATABASE_URL set, the suite runs against that database. It wraps
# everything in a transaction and rolls back, so it is safe against a
# development database — but never point it at production.
#
# Without DATABASE_URL, a scratch database is created locally and dropped
# afterwards. That needs a running PostgreSQL and a role that can create
# databases.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BOOTSTRAP="$ROOT/supabase/tests/00-bootstrap.sql"

# Every suite under tests/, in name order, the bootstrap excluded. A suite
# added to that directory is picked up by being there, rather than by also
# being named here — which is how the deletion suite would otherwise have been
# written and never run.
mapfile -t SUITES < <(find "$ROOT/supabase/tests" -name '*.sql' ! -name '00-*' | sort)

# Every migration, in order, so the suite tests the schema as deployed.
apply_migrations() {
  local target="$1"
  for migration in "$ROOT"/supabase/migrations/*.sql; do
    run_sql -d "$target" -f "$migration" >/dev/null
  done
}

run_sql() { psql -q -v ON_ERROR_STOP=1 "$@"; }

# Run every suite, and fail the script if any of them does. Without the
# accumulator a later green suite would hide an earlier red one.
run_suites() {
  local target="$1" status=0
  for suite in "${SUITES[@]}"; do
    echo "==> $(basename "$suite")"
    psql -v ON_ERROR_STOP=1 -d "$target" -f "$suite" 2>&1 |
      grep -E 'NOTICE|ERROR' | sed 's/.*NOTICE:  //; s/.*ERROR:  /ERROR: /'
    [[ "${PIPESTATUS[0]}" -eq 0 ]] || status=1
  done

  # Scripted suites, for properties one session cannot express. Redemption is
  # made single-use by `update … where accepted_at is null`, and that is only
  # worth testing with two transactions inside the window at once.
  for script in "$ROOT"/supabase/tests/*.sh; do
    [[ -e "$script" ]] || continue
    echo "==> $(basename "$script")"
    DATABASE="$target" bash "$script" || status=1
  done

  return "$status"
}

if [[ -n "${DATABASE_URL:-}" ]]; then
  echo "==> Using DATABASE_URL"
  run_sql -d "$DATABASE_URL" -f "$BOOTSTRAP" >/dev/null
  apply_migrations "$DATABASE_URL"
  run_suites "$DATABASE_URL"
  exit "$?"
fi

DB="${FORGE_RLS_DB:-forge_rls_test}"
echo "==> Creating scratch database $DB"
dropdb --if-exists "$DB"
createdb "$DB"
trap 'dropdb --if-exists "$DB" >/dev/null 2>&1 || true' EXIT

run_sql -d "$DB" -f "$BOOTSTRAP" >/dev/null
apply_migrations "$DB"
echo "==> Running SQL suites"
run_suites "$DB"
exit "$?"
