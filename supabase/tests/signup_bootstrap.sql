-- Creating an account, on a database built by the whole migration chain.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/signup_bootstrap.sql
--
-- `npm run test:rls` applies every migration from zero into an empty database
-- and then runs this, so what it exercises is the chain's end state — 0001
-- through 0012 in order — rather than any one migration's intent.
--
-- That distinction is the reason this file exists. `0010_profile_bootstrap`
-- writes `public.profiles.email` in three places: twice inside
-- `handle_new_user()` and once in its backfill. On a database built from
-- these migrations the column is there, so 0010 is correct and its own tests
-- pass. On the hosted database the column has never existed, the installed
-- trigger is an older one that does not mention it, and applying 0010 there
-- would have made every signup fail with "Database error saving new user" —
-- an AFTER INSERT trigger that raises rolls the account back with it.
--
-- 0012 settles that by replacing the trigger function with one that does not
-- write the address, adding the hosted `username` column where it is missing,
-- and dropping `email`, so both databases end up the same shape. It leaves the
-- trigger itself alone. These assertions are what say the end state is the
-- intended one, and they would fail on the chain as it stood before 0012.

\set QUIET on
\pset tuples_only on
\pset format unaligned
\pset footer off

begin;

create or replace function pg_temp.assert(condition boolean, description text)
returns void language plpgsql as $$
begin
  if condition then
    raise notice 'ok    %', description;
  else
    raise exception 'FAIL  %', description;
  end if;
end;
$$;

-- --------------------------------------------------------------------------
-- The shape the chain leaves behind
-- --------------------------------------------------------------------------

select pg_temp.assert(
  not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'email'
  ),
  'the full chain leaves profiles with no email column');

-- The point of removing it, rather than a tidiness preference: collaborators
-- can read each other's profile rows, so a column holding addresses would
-- hand every member of a shared project every other member's address.
select pg_temp.assert(
  exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'profiles'
       and policyname = 'profiles_select_self_or_shared'
  ),
  'and collaborators can still read each other''s profiles, which is why');

select pg_temp.assert(
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name in ('mail', 'email_address', 'user_email', 'contact')) = 0,
  'with no column standing in for the one that was removed');

select pg_temp.assert(
  (select tgenabled from pg_trigger
    where tgname = 'on_auth_user_created'
      and tgrelid = 'auth.users'::regclass) = 'O',
  'the signup trigger is installed and enabled');

select pg_temp.assert(
  (select count(*) from pg_trigger
    where tgrelid = 'auth.users'::regclass and not tgisinternal) = 1
  and (select tgfoid::regproc::text from pg_trigger
        where tgname = 'on_auth_user_created'
          and tgrelid = 'auth.users'::regclass) = 'handle_new_user',
  'it is the only trigger on auth.users, and it calls handle_new_user');

-- The hosted column. NOT NULL with no default there, so a profile cannot be
-- created without one.
select pg_temp.assert(
  (select is_nullable from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'username') = 'NO'
  and (select column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'profiles'
          and column_name = 'username') is null,
  'profiles.username exists, NOT NULL, with no default, as on the hosted database');

select pg_temp.assert(
  exists (
    select 1 from pg_constraint
     where conrelid = 'public.profiles'::regclass and contype = 'u'
       and conname = 'profiles_username_key'
       and pg_get_constraintdef(oid) = 'UNIQUE (username)'
  ),
  'and is unique under the hosted constraint name');

-- It still *reads* `new.email`, to derive a display name from the local part
-- when a provider sends no name — that is the account's own address, arriving
-- on the row being inserted. What it must not do is write one into
-- `profiles`, and that is what this looks for: an insert into profiles whose
-- column list names email. The column being gone already makes it impossible;
-- this says so in a way a reader of the migration can check.
select pg_temp.assert(
  pg_get_functiondef('public.handle_new_user()'::regprocedure)
    !~* 'insert\s+into\s+public\.profiles\s*\([^)]*\bemail\b',
  'and the function it runs never writes an address into profiles');

select pg_temp.assert(
  pg_get_functiondef('public.handle_new_user()'::regprocedure) like '%new.email%',
  'though it still reads the account''s own address to derive a name');

-- --------------------------------------------------------------------------
-- A new account gets a profile
--
-- Each input below is one a real identity provider sends, and each made an
-- earlier version of this trigger raise — which does not merely skip the
-- profile, it rolls the whole account back.
-- --------------------------------------------------------------------------

/** Create an account the way GoTrue does, and report the profile's name. */
create or replace function pg_temp.signup(meta jsonb, address text)
returns text language plpgsql as $$
declare
  created uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (created, address, now(), meta);
  return (select display_name from public.profiles where id = created);
end;
$$;

/** The same, with a chosen id, reporting the username instead. */
create or replace function pg_temp.signup_as(created uuid, meta jsonb, address text)
returns text language plpgsql as $$
begin
  insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
  values (created, address, now(), meta);
  return (select username from public.profiles where id = created);
end;
$$;

select pg_temp.assert(
  pg_temp.signup('{"full_name":"Amina Bello"}'::jsonb, 'amina@example.test') = 'Amina Bello',
  'a provider that sends a full name');

select pg_temp.assert(
  pg_temp.signup('{"name":"Bo Lindqvist"}'::jsonb, 'bo@example.test') = 'Bo Lindqvist',
  'a provider that sends `name` instead');

select pg_temp.assert(
  pg_temp.signup('{"user_name":"octocat"}'::jsonb, 'octo@example.test') = 'octocat',
  'GitHub, which sends the login when no display name is set');

select pg_temp.assert(
  pg_temp.signup('{"preferred_username":"kai"}'::jsonb, 'kai@example.test') = 'kai',
  'an OIDC provider sending preferred_username');

select pg_temp.assert(
  pg_temp.signup('{}'::jsonb, 'nameless@example.test') = 'nameless',
  'no name at all falls back to the local part of the address');

select pg_temp.assert(
  pg_temp.signup('{"full_name":"   "}'::jsonb, 'spaces@example.test') = 'spaces',
  'a whitespace-only name falls through rather than being written');

select pg_temp.assert(
  pg_temp.signup('{"full_name":""}'::jsonb, 'empty@example.test') = 'empty',
  'and so does an empty one');

select pg_temp.assert(
  pg_temp.signup('{}'::jsonb, null) = 'Developer',
  'an account with neither a name nor an address is still created');

select pg_temp.assert(
  char_length(pg_temp.signup(
    ('{"full_name":"' || repeat('x', 200) || '"}')::jsonb, 'long@example.test')) = 80,
  'an over-long name is clamped, not rejected');

select pg_temp.assert(
  pg_temp.signup('{"avatar_url":"https://example.test/a.png","full_name":"Ada"}'::jsonb,
                 'ada@example.test') = 'Ada',
  'an avatar comes across with the name');

select pg_temp.assert(
  (select avatar_url from public.profiles where display_name = 'Ada')
    = 'https://example.test/a.png',
  'and is stored');

-- --------------------------------------------------------------------------
-- Display-name precedence
-- --------------------------------------------------------------------------

select pg_temp.assert(
  pg_temp.signup('{"full_name":"Full","name":"Name","user_name":"handle","preferred_username":"pref"}'::jsonb,
                 'prec1@example.test') = 'Full',
  'full_name wins over every other source');

select pg_temp.assert(
  pg_temp.signup('{"name":"Name","user_name":"handle","preferred_username":"pref"}'::jsonb,
                 'prec2@example.test') = 'Name',
  'then name');

select pg_temp.assert(
  pg_temp.signup('{"user_name":"handle","preferred_username":"pref"}'::jsonb,
                 'prec3@example.test') = 'handle',
  'then user_name');

select pg_temp.assert(
  pg_temp.signup('{"preferred_username":"pref"}'::jsonb, 'prec4@example.test') = 'pref',
  'then preferred_username, and only then the address');

-- --------------------------------------------------------------------------
-- Usernames
--
-- The hosted column is NOT NULL and unique with no default, so a username is
-- what decides whether a profile — and therefore the account — can exist.
-- These encode the deployed function's rules: derived from the display name;
-- lowercased; each run of characters outside a-z, 0-9 and underscore becomes
-- one underscore; underscores trimmed from the ends; `developer` if nothing
-- is left; at most 40; collisions numbered _1, _2, … within those 40.
-- --------------------------------------------------------------------------

select pg_temp.assert(
  not exists (select 1 from public.profiles where username is null or username = ''),
  'every profile created so far has a username');

select pg_temp.assert(
  (select username from public.profiles where display_name = 'Bo Lindqvist') = 'bo_lindqvist',
  'a name becomes a lowercase, underscore-separated username');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000002',
    '{"full_name":"Zq Handle Probe","user_name":"octo_handle"}'::jsonb, 'oc@example.test') = 'zq_handle_probe',
  'the username comes from the display name, not from a separate provider handle');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000003',
    '{"full_name":"__.. Mixed   CASE --__"}'::jsonb, 'mixed@example.test') = 'mixed_case',
  'a run of other characters becomes one underscore, and none survive at either end');

-- An underscore the person typed is a permitted character, not a separator,
-- so it is kept beside the ones the spaces become. The deployed function does
-- not merge them, and neither does this.
select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000006',
    '{"full_name":"Ada _ Lovelace"}'::jsonb, 'adal@example.test') = 'ada___lovelace',
  'underscores the person typed are kept, not merged with separators');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000004',
    ('{"full_name":"' || repeat('abcdefghij', 8) || '"}')::jsonb, 'len@example.test')
    = left(repeat('abcdefghij', 8), 40),
  'a long name is cut to 40 characters');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000005',
    '{"full_name":"محمد"}'::jsonb, null) ~ '^developer(_[0-9]+)?$',
  'a name with nothing usable in it becomes developer, never an empty string');

select pg_temp.assert(
  (select display_name from public.profiles where id = 'dddddddd-0000-0000-0000-000000000005') = 'محمد',
  'while the display name keeps the name exactly as given');

select pg_temp.assert(
  not exists (select 1 from public.profiles where username !~ '^[a-z0-9_]{1,40}$'),
  'every username holds only lowercase letters, digits and underscores, at most 40');

-- Collisions.
select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000010',
    '{"full_name":"Zq Collision Probe"}'::jsonb, 's1@example.test') = 'zq_collision_probe',
  'the first account with a name gets it as is');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000011',
    '{"full_name":"Zq Collision Probe"}'::jsonb, 's2@example.test') = 'zq_collision_probe_1',
  'the second gets _1');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000012',
    '{"full_name":"Zq Collision Probe"}'::jsonb, 's3@example.test') = 'zq_collision_probe_2',
  'and the third _2');

-- At the 40-character limit the base gives way to the number.
select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000013',
    ('{"full_name":"' || repeat('zq', 23) || '"}')::jsonb, 'q1@example.test') = left(repeat('zq', 23), 40),
  'a 40-character base is used whole when it is free');

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000014',
    ('{"full_name":"' || repeat('zq', 23) || '"}')::jsonb, 'q2@example.test') = left(repeat('zq', 23), 38) || '_1',
  'and cut to 38 so that _1 fits within 40');

do $$
declare
  n integer;
begin
  -- Nine more, to reach a two-digit number.
  for n in 2 .. 10 loop
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values (('dddddddd-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid,
            'q' || n || '@example.test', now(),
            jsonb_build_object('full_name', repeat('zq', 23)));
  end loop;
end $$;

select pg_temp.assert(
  (select username from public.profiles
    where id = 'dddddddd-0000-0000-0001-000000000010') = left(repeat('zq', 23), 37) || '_10',
  'and to 37 so that _10 fits');

select pg_temp.assert(
  (select count(*) from public.profiles where username like 'zqzq%') = 11
  and (select max(char_length(username)) from public.profiles where username like 'zqzq%') = 40,
  'eleven accounts with the same long name, eleven distinct usernames, none over 40');

-- --------------------------------------------------------------------------
-- When the first attempt fails
--
-- Forced with a constraint that rejects one display name and nothing else, so
-- the first insert fails for a reason that is not a uniqueness conflict and
-- the fallback, which writes `Developer`, succeeds.
-- --------------------------------------------------------------------------

alter table public.profiles
  add constraint signup_test_reject_primary check (display_name <> 'Reject Me') not valid;

select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000030',
    '{"full_name":"Reject Me"}'::jsonb, 'reject@example.test')
    = 'developer_dddddddd0000',
  'a failed first attempt falls back to developer_ and the first 12 characters of the id');

select pg_temp.assert(
  (select display_name from public.profiles where id = 'dddddddd-0000-0000-0000-000000000030') = 'Developer',
  'with the fallback display name, so the account still has a profile');

-- The 12-character fallback taken. This id starts with the same twelve
-- characters as the one above, so `developer_dddddddd0000` is already held,
-- and the fallback moves to thirty characters.
select pg_temp.assert(
  pg_temp.signup_as('dddddddd-0000-0000-0000-000000000031',
    '{"full_name":"Reject Me"}'::jsonb, 'reject2@example.test')
    = 'developer_' || left(replace('dddddddd-0000-0000-0000-000000000031', '-', ''), 30),
  'when the 12-character fallback is taken, developer_ and the first 30 characters are used');

select pg_temp.assert(
  char_length((select username from public.profiles
                where id = 'dddddddd-0000-0000-0000-000000000031')) = 40,
  'which is exactly the 40-character limit');

select pg_temp.assert(
  (select username from public.profiles where id = 'dddddddd-0000-0000-0000-000000000030')
    = 'developer_dddddddd0000',
  'and the account that held the shorter name keeps it');

-- Both taken. This id shares its first thirty characters with the one above,
-- so both of its fallback names are already held: the insert raises 23505,
-- and the caller must see the function's own P0001 instead.
do $$
declare
  refused_with   text;
  refused_detail text;
begin
  begin
    perform pg_temp.signup_as('dddddddd-0000-0000-0000-000000000032',
      '{"full_name":"Reject Me"}'::jsonb, 'reject3@example.test');
  exception
    when others then
      get stacked diagnostics refused_with = returned_sqlstate,
                              refused_detail = pg_exception_detail;
  end;

  perform pg_temp.assert(refused_with = 'P0001',
    'when both fallback names are taken, the signup fails with P0001, not 23505');
  perform pg_temp.assert(
    refused_detail = 'SQLSTATE 23505, constraint profiles_username_key, column -',
    'with the uniqueness failure named only by its constraint');
  perform pg_temp.assert(
    not exists (select 1 from auth.users where id = 'dddddddd-0000-0000-0000-000000000032'),
    'and no account is left behind without a profile');
end $$;

alter table public.profiles drop constraint signup_test_reject_primary;

-- --------------------------------------------------------------------------
-- When both attempts fail
--
-- A profiles table that refuses every row. The account must not be created:
-- every table here has a foreign key to profiles, so an account without one
-- could sign in and then do nothing, which is worse than a signup that says
-- it failed.
-- --------------------------------------------------------------------------

create or replace function public.signup_test_refuse_profiles()
returns trigger language plpgsql as $$
begin
  -- Not P0001, so the cause can be told apart from the function's own
  -- refusal in the DETAIL it reports.
  raise exception 'profiles is refusing rows for this test' using errcode = '22023';
end;
$$;
create trigger signup_test_refuse_profiles before insert on public.profiles
  for each row execute function public.signup_test_refuse_profiles();

do $$
declare
  refused_with    text;
  refused_message text;
  refused_detail  text;
begin
  begin
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values ('dddddddd-0000-0000-0000-000000000040', 'doomed@example.test', now(),
            '{"full_name":"Doomed"}'::jsonb);
  exception
    when others then
      get stacked diagnostics refused_with    = returned_sqlstate,
                              refused_message = message_text,
                              refused_detail  = pg_exception_detail;
  end;

  perform pg_temp.assert(refused_with = 'P0001',
    'when no profile can be written at all, the signup fails with the function''s own P0001');
  perform pg_temp.assert(
    refused_message = 'handle_new_user: no profile could be created for account dddddddd-0000-0000-0000-000000000040',
    'with a generic message naming only the account id');
  perform pg_temp.assert(
    refused_detail = 'SQLSTATE 22023, constraint -, column -',
    'and the fallback attempt''s own cause, as identifiers only');
  perform pg_temp.assert(
    not exists (select 1 from auth.users where id = 'dddddddd-0000-0000-0000-000000000040'),
    'and no account is left behind without a profile');
end $$;

drop trigger signup_test_refuse_profiles on public.profiles;
drop function public.signup_test_refuse_profiles();

select pg_temp.assert(
  not exists (
    select 1 from auth.users u
     where not exists (select 1 from public.profiles p where p.id = u.id)
  ),
  'every account created in this suite has a profile');

-- --------------------------------------------------------------------------
-- Nothing is left holding an address
-- --------------------------------------------------------------------------

select pg_temp.assert(
  (select count(*) from public.profiles) >= 10,
  'every one of those accounts produced a profile row');

select pg_temp.assert(
  not exists (
    select 1
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.table_name = 'profiles'
       and c.data_type in ('text', 'character varying')
       and exists (
         select 1 from public.profiles p
          where (to_jsonb(p) ->> c.column_name) like '%@example.test'
       )
  ),
  'and not one of them stored the address it signed up with');

select pg_temp.assert(true, 'all signup bootstrap assertions passed');

rollback;
