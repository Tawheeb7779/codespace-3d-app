#!/usr/bin/env bash
#
# Applying 0012 to a database that already has profiles, and applying it again.
#
#   DATABASE=forge_rls_test supabase/tests/migration_0012_apply.sh
#
# The other suites see the chain's end state. This one stops the chain at 0011,
# puts accounts and profiles in place the way 0010's trigger makes them, and
# then watches 0012 arrive — so it can say what happened to rows that existed
# before it, and what a second run does to them.
#
# It builds its own scratch database next to the runner's, from the same
# migrations, and drops it afterwards. Nothing else is touched.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="${DATABASE:-forge_rls_test}"

if [[ "$DB" == *"://"* ]]; then
  # Pointed at a connection string rather than a local name: there is no
  # sibling database to create there, and this suite will not create one.
  echo "SKIPPED  migration_0012_apply.sh needs a local scratch database"
  exit 0
fi

SCRATCH="${DB}_m12"
FAILURES=0
ok()   { echo "ok    $*"; }
fail() { echo "ERROR: FAIL  $*" >&2; FAILURES=$((FAILURES + 1)); }
q()    { psql -X -q -t -A -v ON_ERROR_STOP=1 -d "$SCRATCH" -c "$1"; }
apply(){ psql -X -q -v ON_ERROR_STOP=1 -d "$SCRATCH" "$@" >/dev/null 2>&1; }

dropdb --if-exists "$SCRATCH" >/dev/null 2>&1 || true
createdb "$SCRATCH"
trap 'dropdb --if-exists "$SCRATCH" >/dev/null 2>&1 || true' EXIT

apply -f "$ROOT/supabase/tests/00-bootstrap.sql"
for migration in "$ROOT"/supabase/migrations/*.sql; do
  [[ "$(basename "$migration")" < "0012" ]] || continue
  apply -f "$migration"
done

# --------------------------------------------------------------------------
# Accounts that exist before 0012, made by 0010's trigger
# --------------------------------------------------------------------------
q "insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
     ('eeeeeeee-0000-0000-0000-000000000001', 'one@example.test',   now(), '{\"full_name\":\"Same Name\"}'),
     ('eeeeeeee-0000-0000-0000-000000000002', 'two@example.test',   now(), '{\"full_name\":\"Same Name\"}'),
     ('eeeeeeee-0000-0000-0000-000000000003', 'three@example.test', now(), '{}')" >/dev/null

[[ "$(q "select count(*) from public.profiles")" == 3 ]] \
  && ok 'precondition: three profiles exist before 0012, made by 0010' \
  || fail 'precondition: 0010 did not create the profiles'

# Everything 0012 must leave alone, fingerprinted.
KEPT="select md5(string_agg(id::text || '|' || display_name || '|' || coalesce(avatar_url, '') || '|' ||
                            created_at::text || '|' || updated_at::text, ',' order by id))
        from public.profiles"
BEFORE_KEPT=$(q "$KEPT")
BEFORE_TRIGGER=$(q "select oid::text || ':' || tgenabled::text || ':' || tgfoid::regproc::text from pg_trigger
                     where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created'")

# --------------------------------------------------------------------------
# First application, as it would be applied by hand: one file, one transaction
# --------------------------------------------------------------------------
apply -1 -f "$ROOT/supabase/migrations/0012_invitation_identity.sql" \
  && ok '0012 applies in a single transaction on a database with existing profiles' \
  || fail '0012 failed to apply'

[[ "$(q "select count(*) from public.profiles
          where username = 'user_' || replace(id::text, '-', '')")" == 3 ]] \
  && ok 'every existing profile is backfilled with user_ and its whole id' \
  || fail 'the backfill did not produce the expected usernames'

[[ "$(q "select count(distinct username) = count(*) and bool_and(username ~ '^[a-z0-9_]{1,40}\$')
          from public.profiles")" == t ]] \
  && ok 'the backfilled usernames are distinct and valid' \
  || fail 'the backfilled usernames are not distinct and valid'

[[ "$(q "select is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles' and column_name = 'username'")" == NO ]] \
  && ok 'username is NOT NULL' || fail 'username is nullable'

[[ "$(q "select pg_get_constraintdef(oid) from pg_constraint
          where conrelid = 'public.profiles'::regclass and conname = 'profiles_username_key'")" == 'UNIQUE (username)' ]] \
  && ok 'and unique, under the hosted constraint name' || fail 'username is not unique'

[[ "$(q "$KEPT")" == "$BEFORE_KEPT" ]] \
  && ok 'no other value in any existing profile changed (id, name, avatar, timestamps)' \
  || fail 'an existing profile was changed beyond its new username'

[[ "$(q "select count(*) from information_schema.columns
          where table_schema = 'public' and table_name = 'profiles' and column_name = 'email'")" == 0 ]] \
  && ok 'and the address column is gone' || fail 'profiles still has email'

AFTER_TRIGGER=$(q "select oid::text || ':' || tgenabled::text || ':' || tgfoid::regproc::text from pg_trigger
                    where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created'")
[[ "$AFTER_TRIGGER" == "$BEFORE_TRIGGER" && "$AFTER_TRIGGER" == *":O:handle_new_user" ]] \
  && ok 'the trigger is the same object, still enabled, still calling handle_new_user' \
  || fail "the trigger changed: $BEFORE_TRIGGER -> $AFTER_TRIGGER"

# A name chosen afterwards, the way a hosted profile already has one.
q "update public.profiles set username = 'hosted_name' where id = 'eeeeeeee-0000-0000-0000-000000000002'" >/dev/null

# --------------------------------------------------------------------------
# Second application: a retry must change nothing
# --------------------------------------------------------------------------
ALL="select md5(string_agg(to_jsonb(p)::text, ',' order by id)) from public.profiles p"
BEFORE_ALL=$(q "$ALL")
BEFORE_ACL=$(q "select proacl::text from pg_proc where oid = 'public.accept_project_invitation(text)'::regprocedure")

apply -1 -f "$ROOT/supabase/migrations/0012_invitation_identity.sql" \
  && ok '0012 applies a second time without error' || fail '0012 failed on a second run'

[[ "$(q "$ALL")" == "$BEFORE_ALL" ]] \
  && ok 'a second run leaves every profile byte-identical' || fail 'a second run changed profiles'

[[ "$(q "select username from public.profiles where id = 'eeeeeeee-0000-0000-0000-000000000002'")" == hosted_name ]] \
  && ok 'an existing username is left exactly as it was' || fail 'an existing username was overwritten'

[[ "$(q "select oid::text || ':' || tgenabled::text || ':' || tgfoid::regproc::text from pg_trigger
          where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created'")" == "$BEFORE_TRIGGER" ]] \
  && ok 'and the trigger is still the same object' || fail 'the trigger was recreated on the second run'

[[ "$(q "select proacl::text from pg_proc where oid = 'public.accept_project_invitation(text)'::regprocedure")" == "$BEFORE_ACL" ]] \
  && ok 'and the redemption ACL is unchanged by the second run' || fail 'the redemption ACL changed'

# --------------------------------------------------------------------------
# The trigger works on the converged table
# --------------------------------------------------------------------------
q "insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
     ('eeeeeeee-0000-0000-0000-000000000004', 'four@example.test', now(), '{\"full_name\":\"Same Name\"}'),
     ('eeeeeeee-0000-0000-0000-000000000005', 'five@example.test', now(), '{\"full_name\":\"Same Name\"}')" >/dev/null

[[ "$(q "select string_agg(username, ',' order by id) from public.profiles
          where id in ('eeeeeeee-0000-0000-0000-000000000004', 'eeeeeeee-0000-0000-0000-000000000005')")" \
   == 'same_name,same_name_1' ]] \
  && ok 'new signups after the backfill get same_name, then same_name_1' \
  || fail 'new signups did not get the expected usernames'

[[ "$FAILURES" -eq 0 ]] || exit 1
echo "ok    all migration 0012 apply assertions passed"
