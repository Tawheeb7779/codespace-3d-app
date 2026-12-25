#!/usr/bin/env bash
#
# Two sessions racing for the same invitation. Exactly one may win.
#
#   DATABASE=forge_rls_test supabase/tests/invitation_concurrency.sh
#
# `npm run test:rls` runs this after the SQL suites, against the same scratch
# database. It is a shell script rather than another `.sql` file because the
# property under test cannot be expressed in one session: redemption is made
# single-use by `update … where accepted_at is null`, and that statement is
# only interesting when two transactions reach it at once.
#
# A plain "call it twice" test — which the SQL suites also do — proves the
# second call fails after the first committed. It does not prove the harder
# case: two callers inside the window, before either has committed. This
# arranges exactly that window and holds it open, so the result is
# deterministic rather than a race the test might win by luck.
#
#   session A   BEGIN; SELECT … FOR UPDATE   -- takes the row lock
#   session B   accept_project_invitation()  -- blocks on A's lock
#   session A   accept_project_invitation(); COMMIT
#   session B   unblocks, re-reads under READ COMMITTED, finds accepted_at set
#
# Nothing is written that survives: the fixtures live in the scratch database
# the runner drops afterwards.
set -euo pipefail

DB="${DATABASE:-forge_rls_test}"
PSQL=(psql -v ON_ERROR_STOP=1 -q -t -A -d "$DB")
TOKEN=$(printf 'e%.0s' {1..64})

fail() { echo "ERROR: $*" >&2; exit 1; }

# --------------------------------------------------------------------------
# Start from nothing
#
# A run that fails partway leaves its fixtures behind, and the next run then
# fails on the invitation's unique token hash rather than on whatever it was
# meant to be testing. Clearing first — and again at the end — means the
# second failure is always the real one.
# --------------------------------------------------------------------------
cleanup_fixtures() {
  psql -q -d "$DB" >/dev/null 2>&1 <<'SQL' || true
delete from public.projects where id = 'prj_race';
delete from public.profiles where id in
  ('cccccccc-0000-0000-0000-00000000000a','cccccccc-0000-0000-0000-00000000000b');
delete from auth.users where id in
  ('cccccccc-0000-0000-0000-00000000000a','cccccccc-0000-0000-0000-00000000000b');
SQL
}
cleanup_fixtures

# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------
"${PSQL[@]}" >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at) values
  ('cccccccc-0000-0000-0000-00000000000a', 'race-host@test.dev', now()),
  ('cccccccc-0000-0000-0000-00000000000b', 'racer@test.dev',     now())
on conflict (id) do nothing;

-- username is NOT NULL and unique, as on the hosted database. The trigger
-- has already created these rows; ON CONFLICT makes this a no-op then.
-- (No backticks in this heredoc: it is unquoted, so the shell would run them.)
insert into public.profiles (id, username, display_name) values
  ('cccccccc-0000-0000-0000-00000000000a', 'race_host', 'Race host'),
  ('cccccccc-0000-0000-0000-00000000000b', 'racer',     'Racer')
on conflict (id) do nothing;

insert into public.projects (id, owner_id, name, description)
values ('prj_race', 'cccccccc-0000-0000-0000-00000000000a', 'Race', 'fixture')
on conflict (id) do nothing;

insert into public.project_invitations (project_id, token_hash, email, role, invited_by)
values ('prj_race', encode(sha256(convert_to('${TOKEN}', 'UTF8')), 'hex'),
        'racer@test.dev', 'editor', 'cccccccc-0000-0000-0000-00000000000a');
SQL

# As the invitee, in both sessions.
AS_RACER="select set_config('role','authenticated',true),
                 set_config('request.jwt.claims',
                   '{\"sub\":\"cccccccc-0000-0000-0000-00000000000b\",\"role\":\"authenticated\"}', true);"

B_OUT=$(mktemp)
trap 'rm -f "$B_OUT"' EXIT

# --------------------------------------------------------------------------
# Session A takes the row lock and holds it while B starts
# --------------------------------------------------------------------------
A_FIFO=$(mktemp -u); mkfifo "$A_FIFO"
"${PSQL[@]}" -f - <"$A_FIFO" >/dev/null &
A_PID=$!
exec 3>"$A_FIFO"

cat >&3 <<SQL
begin;
select 1 from public.project_invitations
 where token_hash = encode(sha256(convert_to('${TOKEN}', 'UTF8')), 'hex')
   for update;
SQL

# Give A time to take the lock before B asks for it.
sleep 1

# --------------------------------------------------------------------------
# Session B tries to redeem, and blocks
# --------------------------------------------------------------------------
(
  # One transaction: `set_config(…, true)` is transaction-local, so the
  # identity has to be set and used inside the same one. Autocommit would
  # drop it between statements and the call would arrive signed out.
  "${PSQL[@]}" <<SQL >"$B_OUT" 2>&1 || true
begin;
${AS_RACER}
select public.accept_project_invitation('${TOKEN}');
commit;
SQL
) &
B_PID=$!

sleep 1
if ! kill -0 "$B_PID" 2>/dev/null; then
  fail "the second session did not block; it said: $(tr '\n' ' ' <"$B_OUT")"
fi

# --------------------------------------------------------------------------
# A redeems and commits; B then wakes into a world where it is too late
# --------------------------------------------------------------------------
cat >&3 <<SQL
${AS_RACER}
select public.accept_project_invitation('${TOKEN}');
commit;
SQL
exec 3>&-
wait "$A_PID" || fail "the first session failed to redeem"
wait "$B_PID" || true

# --------------------------------------------------------------------------
# Exactly one winner
# --------------------------------------------------------------------------
if ! grep -q 'not valid, has expired, or has already been used' "$B_OUT"; then
  fail "the losing session did not get the generic refusal; it said: $(tr -d '\n' <"$B_OUT")"
fi

MEMBERS=$("${PSQL[@]}" -c "select count(*) from public.project_members
  where project_id = 'prj_race' and user_id = 'cccccccc-0000-0000-0000-00000000000b';")
[[ "$MEMBERS" == "1" ]] || fail "expected exactly one membership row, found ${MEMBERS}"

ACCEPTED=$("${PSQL[@]}" -c "select count(*) from public.project_invitations
  where project_id = 'prj_race' and accepted_at is not null;")
[[ "$ACCEPTED" == "1" ]] || fail "expected the invitation to be claimed once, found ${ACCEPTED}"

# Leave the scratch database as it was found.
cleanup_fixtures

echo "ok    two sessions race for one invitation and exactly one wins"
echo "ok    the loser gets the same message as every other refusal"
echo "ok    all invitation concurrency assertions passed"
