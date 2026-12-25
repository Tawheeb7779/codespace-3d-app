#!/usr/bin/env bash
#
# A failed profile write is reported, and reported without personal data.
#
#   DATABASE=forge_rls_test supabase/tests/signup_failure_logging.sh
#
# `npm run test:rls` runs this after the SQL suites, against the same scratch
# database. It is a shell script because the property under test is what the
# database *says* — the WARNINGs it logs and the ERROR it hands its caller —
# and a SQL suite cannot read its own warnings. psql prints both on stderr,
# and with VERBOSITY verbose it prints every field the protocol carries:
# SQLSTATE, MESSAGE, DETAIL, HINT, CONTEXT. Whatever psql shows here is what
# any client of the database receives, GoTrue included.
#
# What this does NOT test is GoTrue itself: which of those fields it writes to
# its own log, and how it maps a SQLSTATE to the message a browser sees. There
# is no GoTrue in this environment. This proves what reaches it.
#
# Every case runs inside a transaction that is rolled back.
set -euo pipefail

DB="${DATABASE:-forge_rls_test}"
FAILURES=0
ok()   { echo "ok    $*"; }
fail() { echo "ERROR: FAIL  $*" >&2; FAILURES=$((FAILURES + 1)); }

hex()  { printf %s "${1//-/}"; }
short_fallback() { echo "developer_$(hex "$1" | cut -c1-12)"; }
long_fallback()  { echo "developer_$(hex "$1" | cut -c1-30)"; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# A signup that is kept, so its profile can be inspected.
signup_kept() {
  local name="$1" id="$2" setup="$3"
  psql -X -q -t -A -v ON_ERROR_STOP=0 -d "$DB" >"$WORK/$name.out" 2>"$WORK/$name.err" <<SQL
\set VERBOSITY verbose
-- A failed statement rolls back to an implicit savepoint rather than aborting
-- the transaction, so what exists afterwards can still be read.
\set ON_ERROR_ROLLBACK on
begin;
$setup
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
values ('$id', 'amina.private@example.test', now(),
        '{"full_name":"Amina Bello","avatar_url":"https://cdn.example.test/secret-token-abc"}');
select 'result=' || coalesce((select username || '|' || display_name from public.profiles where id = '$id'), 'none');
select 'accounts=' || count(*) from auth.users where id = '$id';
rollback;
SQL
}

# Nothing personal may appear anywhere on stderr: not in a WARNING, not in the
# ERROR's message, DETAIL, HINT or CONTEXT.
no_personal_data() {
  local name="$1" label="$2"
  if grep -qiE 'amina|bello|private@|example\.test|secret-token|full_name|avatar|raw_user_meta_data' "$WORK/$name.err"; then
    fail "$label: personal data reached the log or the caller"; cat "$WORK/$name.err" >&2
  else
    ok "$label: no name, username, address, avatar or metadata in any warning or error field"
  fi
}

# --------------------------------------------------------------------------
# A. The first attempt fails on a CHECK; the 12-character fallback is used
# --------------------------------------------------------------------------
ID_A='dddddddd-aaaa-0000-0000-00000000000a'
signup_kept a "$ID_A" "alter table public.profiles add constraint logging_test_reject check (display_name <> 'Amina Bello') not valid;"

grep -qE "WARNING:  01000: handle_new_user: profile for account $ID_A not created \(SQLSTATE 23514, constraint logging_test_reject, column -\); retrying" "$WORK/a.err" \
  && ok 'A: the failed first attempt is logged with SQLSTATE, constraint and column only' \
  || { fail 'A: the first attempt was not logged as expected'; cat "$WORK/a.err" >&2; }

grep -qx "result=$(short_fallback "$ID_A")|Developer" "$WORK/a.out" \
  && ok 'A: the account is created with developer_ and the first 12 characters of its id' \
  || { fail 'A: the 12-character fallback was not used'; cat "$WORK/a.out" >&2; }

[[ "$(grep -c 'WARNING' "$WORK/a.err")" == 1 && "$(grep -c '^ERROR' "$WORK/a.err" || true)" == 0 ]] \
  && ok 'A: one warning and no error, because the fallback succeeded' \
  || { fail 'A: expected exactly one warning and no error'; cat "$WORK/a.err" >&2; }

no_personal_data a 'A'

# --------------------------------------------------------------------------
# B. Both attempts fail; the caller gets P0001, not the original error
# --------------------------------------------------------------------------
ID_B='dddddddd-bbbb-0000-0000-00000000000b'
signup_kept b "$ID_B" "
create function public.logging_test_refuse() returns trigger language plpgsql as \$f\$
begin
  raise exception 'profiles is refusing rows for this test' using errcode = '22023';
end \$f\$;
create trigger logging_test_refuse before insert on public.profiles
  for each row execute function public.logging_test_refuse();"

grep -qE "WARNING:  01000: handle_new_user: profile for account $ID_B not created \(SQLSTATE 22023, constraint -, column -\)" "$WORK/b.err" &&
grep -qE "WARNING:  01000: handle_new_user: fallback profile for account $ID_B not created \(SQLSTATE 22023, constraint -, column -\); refusing" "$WORK/b.err" \
  && ok 'B: both attempts are logged, each with its own diagnostics' \
  || { fail 'B: the two failures were not both logged'; cat "$WORK/b.err" >&2; }

grep -qE "^ERROR:  P0001: handle_new_user: no profile could be created for account $ID_B\$" "$WORK/b.err" &&
grep -qE '^DETAIL:  SQLSTATE 22023, constraint -, column -$' "$WORK/b.err" \
  && ok 'B: the caller gets P0001 with a generic message, the cause only as identifiers' \
  || { fail 'B: the final error was not the generic P0001'; cat "$WORK/b.err" >&2; }

grep -q 'profiles is refusing rows' "$WORK/b.err" \
  && { fail 'B: the original error message reached the caller'; cat "$WORK/b.err" >&2; } \
  || ok 'B: the original error message is not passed on'

grep -qx 'accounts=0' "$WORK/b.out" \
  && ok 'B: no account exists without a profile' \
  || { fail 'B: an account was left behind without a profile'; cat "$WORK/b.out" >&2; }

no_personal_data b 'B'

# --------------------------------------------------------------------------
# C. Another trigger on profiles puts the name and username into its MESSAGE
#    and DETAIL, for the first attempt only. The fallback succeeds.
# --------------------------------------------------------------------------
ID_C='dddddddd-cccc-0000-0000-00000000000c'
signup_kept c "$ID_C" "
create function public.logging_test_leaky() returns trigger language plpgsql as \$f\$
begin
  if new.display_name <> 'Developer' then
    raise exception 'rejected name % / %', new.display_name, new.username
      using detail = 'row: ' || row_to_json(new)::text,
            hint   = 'avatar ' || coalesce(new.avatar_url, '');
  end if;
  return new;
end \$f\$;
create trigger logging_test_leaky before insert on public.profiles
  for each row execute function public.logging_test_leaky();"

grep -qx "result=$(short_fallback "$ID_C")|Developer" "$WORK/c.out" \
  && ok 'C: the account is still created, on the fallback' \
  || { fail 'C: the fallback was not used'; cat "$WORK/c.out" >&2; }

grep -q 'rejected' "$WORK/c.err" \
  && { fail 'C: the other trigger message reached the log'; cat "$WORK/c.err" >&2; } \
  || ok 'C: the other trigger message is not repeated in the warning'

no_personal_data c 'C'

# --------------------------------------------------------------------------
# D. The same trigger, refusing every row: both attempts fail
# --------------------------------------------------------------------------
ID_D='dddddddd-dddd-0000-0000-00000000000d'
signup_kept d "$ID_D" "
create function public.logging_test_leaky_all() returns trigger language plpgsql as \$f\$
begin
  raise exception 'rejected name % / %', new.display_name, new.username
    using detail = 'row: ' || row_to_json(new)::text;
end \$f\$;
create trigger logging_test_leaky_all before insert on public.profiles
  for each row execute function public.logging_test_leaky_all();"

grep -qE "^ERROR:  P0001: handle_new_user: no profile could be created for account $ID_D\$" "$WORK/d.err" \
  && ok 'D: the signup is refused with the generic P0001' \
  || { fail 'D: the final error was not the generic P0001'; cat "$WORK/d.err" >&2; }

grep -qE 'rejected|row: ' "$WORK/d.err" \
  && { fail 'D: the other trigger message or DETAIL reached the caller'; cat "$WORK/d.err" >&2; } \
  || ok 'D: neither the other trigger message nor its DETAIL reaches the caller'

grep -qx 'accounts=0' "$WORK/d.out" \
  && ok 'D: no account exists without a profile' \
  || { fail 'D: an account was left behind'; cat "$WORK/d.out" >&2; }

no_personal_data d 'D'

# --------------------------------------------------------------------------
# E. A UNIQUE failure in the fallback must not reach the caller as 23505
#
#    Both fallback names for this id are held by other accounts, so the
#    fallback insert itself raises 23505 on profiles_username_key.
# --------------------------------------------------------------------------
ID_E='dddddddd-eeee-0000-0000-00000000000e'
signup_kept e "$ID_E" "
alter table public.profiles add constraint logging_test_reject_e check (display_name <> 'Amina Bello') not valid;
insert into auth.users (id, email, email_confirmed_at) values
  ('dddddddd-eeee-1111-0000-000000000001', 'holder-one@test.dev', now()),
  ('dddddddd-eeee-2222-0000-000000000002', 'holder-two@test.dev', now());
update public.profiles set username = '$(short_fallback "$ID_E")' where id = 'dddddddd-eeee-1111-0000-000000000001';
update public.profiles set username = '$(long_fallback "$ID_E")'  where id = 'dddddddd-eeee-2222-0000-000000000002';"

grep -qE "WARNING:  01000: handle_new_user: fallback profile for account $ID_E not created \(SQLSTATE 23505, constraint profiles_username_key, column -\)" "$WORK/e.err" \
  && ok 'E: the uniqueness failure is logged, with the constraint it hit' \
  || { fail 'E: the uniqueness failure was not logged as expected'; cat "$WORK/e.err" >&2; }

if grep -qE '^ERROR:  23505' "$WORK/e.err"; then
  fail 'E: the caller received 23505'; cat "$WORK/e.err" >&2
elif grep -qE "^ERROR:  P0001: handle_new_user: no profile could be created for account $ID_E\$" "$WORK/e.err"; then
  ok 'E: the caller receives P0001, not 23505'
else
  fail 'E: unexpected final error'; cat "$WORK/e.err" >&2
fi

grep -qE "Key \(username\)|$(short_fallback "$ID_E")|$(long_fallback "$ID_E")" "$WORK/e.err" \
  && { fail 'E: the conflicting username reached the caller'; cat "$WORK/e.err" >&2; } \
  || ok 'E: the conflicting username is not in any field'

grep -qx 'accounts=0' "$WORK/e.out" \
  && ok 'E: and no account exists without a profile' \
  || { fail 'E: an account was left behind'; cat "$WORK/e.out" >&2; }

[[ "$FAILURES" -eq 0 ]] || exit 1
echo "ok    all signup failure logging assertions passed"
