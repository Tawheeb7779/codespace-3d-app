-- Redemption, against the schema the hosted database actually has.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/invitation_identity.sql
--
-- `npm run test:rls` runs this with the other suites. Like them it builds its
-- own fixtures, asserts, and rolls everything back.
--
-- It drops `public.profiles.email` before anything else, inside the
-- transaction that will be rolled back. Since 0012 that is a no-op — the
-- migration removes the column — and it is kept deliberately, so this suite
-- still reproduces the hosted schema if it is ever run against a database
-- that predates 0012. The column exists in `0001_init.sql` and in every
-- database built before 0012; it has never existed in production, because
-- `create table if not exists` cannot add a column to a table that already
-- exists. Redemption was broken there for exactly that reason while every
-- assertion in this repository was green.
--
-- What these pin, beyond that: identity comes from `auth.users` and only from
-- a confirmed address; nothing the caller sends is treated as identity; and
-- the properties the old function had — expiry, revocation, single use, the
-- role coming from the stored row, one uninformative message for every
-- invitation-related refusal — all survive the change.

\set QUIET on
\pset tuples_only on
\pset format unaligned
\pset footer off

begin;

-- --------------------------------------------------------------------------
-- Harness, matching rls.sql
-- --------------------------------------------------------------------------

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

create or replace function pg_temp.act_as(target uuid)
returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', target, 'role', 'authenticated')::text, true);
end;
$$;

create or replace function pg_temp.act_as_admin()
returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

/** True when `statement` raises, whatever it raises. */
create or replace function pg_temp.refuses(statement text)
returns boolean language plpgsql as $$
begin
  execute statement;
  return false;
exception
  when others then return true;
end;
$$;

/** The message a statement raised, or null when it did not raise. */
create or replace function pg_temp.refusal(statement text)
returns text language plpgsql as $$
begin
  execute statement;
  return null;
exception
  when others then return sqlerrm;
end;
$$;

/** The hash the browser sends: SHA-256 of the token's bytes, hex. */
create or replace function pg_temp.token_hash(raw text)
returns text language sql immutable as $$
  select encode(sha256(convert_to(raw, 'UTF8')), 'hex');
$$;

-- --------------------------------------------------------------------------
-- Reproduce the hosted schema
-- --------------------------------------------------------------------------

select pg_temp.act_as_admin();
alter table public.profiles drop column if exists email;

select pg_temp.assert(
  not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'email'
  ),
  'the suite runs against a profiles table with no email, as production has');

-- --------------------------------------------------------------------------
-- Fixtures
-- --------------------------------------------------------------------------

insert into auth.users (id, email, email_confirmed_at) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'host@test.dev',      now()),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'confirmed@test.dev', now()),
  -- Signed up, never proved they hold the address.
  ('bbbbbbbb-0000-0000-0000-000000000003', 'pending@test.dev',   null),
  ('bbbbbbbb-0000-0000-0000-000000000004', 'other@test.dev',     now()),
  ('bbbbbbbb-0000-0000-0000-000000000006', 'latecomer@test.dev', now())
on conflict (id) do nothing;

-- The trigger 0012 installs has already created these. Inserted directly as
-- well so the suite does not depend on it; `on conflict` makes that a no-op.
insert into public.profiles (id, username, display_name) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'ii_host',      'Host'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'ii_confirmed', 'Confirmed'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'ii_pending',   'Pending'),
  ('bbbbbbbb-0000-0000-0000-000000000004', 'ii_other',     'Other'),
  ('bbbbbbbb-0000-0000-0000-000000000006', 'ii_latecomer', 'Latecomer')
on conflict (id) do nothing;

insert into public.projects (id, owner_id, name, description)
values ('prj_identity', 'bbbbbbbb-0000-0000-0000-000000000001', 'Identity', 'fixture');

-- Four invitations: one to redeem, one for the unconfirmed account, one
-- expired, one revoked.
insert into public.project_invitations
  (project_id, token_hash, email, role, invited_by, expires_at, revoked_at)
values
  ('prj_identity', pg_temp.token_hash(repeat('a', 64)), 'confirmed@test.dev', 'editor',
   'bbbbbbbb-0000-0000-0000-000000000001', now() + interval '7 days', null),
  ('prj_identity', pg_temp.token_hash(repeat('b', 64)), 'pending@test.dev', 'editor',
   'bbbbbbbb-0000-0000-0000-000000000001', now() + interval '7 days', null),
  ('prj_identity', pg_temp.token_hash(repeat('c', 64)), 'confirmed@test.dev', 'viewer',
   'bbbbbbbb-0000-0000-0000-000000000001', now() - interval '1 day', null),
  ('prj_identity', pg_temp.token_hash(repeat('d', 64)), 'confirmed@test.dev', 'viewer',
   'bbbbbbbb-0000-0000-0000-000000000001', now() + interval '7 days', now()),
  -- Kept back for the privilege section, so that it ends by proving the
  -- function still works rather than only that nobody may call it.
  ('prj_identity', pg_temp.token_hash(repeat('f', 64)), 'latecomer@test.dev', 'viewer',
   'bbbbbbbb-0000-0000-0000-000000000001', now() + interval '7 days', null);

-- --------------------------------------------------------------------------
-- The function no longer reads identity out of a mirror table
-- --------------------------------------------------------------------------

select pg_temp.assert(
  pg_get_functiondef('public.accept_project_invitation(text)'::regprocedure)
    not like '%public.profiles%',
  'redemption no longer reads public.profiles');

select pg_temp.assert(
  pg_get_functiondef('public.accept_project_invitation(text)'::regprocedure)
    like '%auth.users%',
  'redemption reads auth.users instead');

select pg_temp.assert(
  pg_get_functiondef('public.accept_project_invitation(text)'::regprocedure)
    like '%email_confirmed_at%',
  'and requires the address to be confirmed');

select pg_temp.assert(
  (select prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'accept_project_invitation'),
  'it is still SECURITY DEFINER');

select pg_temp.assert(
  (select proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'accept_project_invitation')
    @> array['search_path=public, pg_temp'],
  'with its search_path still pinned');

-- --------------------------------------------------------------------------
-- An account that has not confirmed its address
-- --------------------------------------------------------------------------

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000003');

select pg_temp.assert(
  pg_temp.refusal($$select public.accept_project_invitation(repeat('b', 64))$$)
    like '%Confirm your email address%',
  'an unconfirmed account cannot redeem, and is told why');

select pg_temp.act_as_admin();
select pg_temp.assert(
  (select accepted_at is null from public.project_invitations
    where token_hash = pg_temp.token_hash(repeat('b', 64))),
  'and its invitation is left untouched, so the refusal came first');

-- Confirming the address is all that was missing.
update auth.users set email_confirmed_at = now()
 where id = 'bbbbbbbb-0000-0000-0000-000000000003';

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000003');
select pg_temp.assert(
  public.accept_project_invitation(repeat('b', 64)) = 'prj_identity',
  'once confirmed, the same account redeems the same invitation');

-- An account with no address at all — GoTrue allows one, for a phone-only
-- signup — is refused rather than matching an invitation with an empty string.
select pg_temp.act_as_admin();
insert into auth.users (id, email, email_confirmed_at)
values ('bbbbbbbb-0000-0000-0000-000000000005', null, now())
on conflict (id) do nothing;
insert into public.profiles (id, username, display_name)
values ('bbbbbbbb-0000-0000-0000-000000000005', 'ii_phone', 'Phone only')
on conflict (id) do nothing;

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000005');
select pg_temp.assert(
  pg_temp.refusal($$select public.accept_project_invitation(repeat('a', 64))$$)
    like '%Confirm your email address%',
  'an account with no address is refused, not matched against an empty one');

-- --------------------------------------------------------------------------
-- The addressed account, and only the addressed account
-- --------------------------------------------------------------------------

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000004');
select pg_temp.assert(
  pg_temp.refusal($$select public.accept_project_invitation(repeat('a', 64))$$)
    like '%not valid, has expired, or has already been used%',
  'another account holding the token is refused, with nothing to learn from it');

select pg_temp.act_as_admin();
select pg_temp.assert(
  (select accepted_at is null from public.project_invitations
    where token_hash = pg_temp.token_hash(repeat('a', 64))),
  'and the invitation it tried is still outstanding');

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000002');
select pg_temp.assert(
  public.accept_project_invitation(repeat('a', 64)) = 'prj_identity',
  'the addressed account redeems it');

select pg_temp.act_as_admin();
select pg_temp.assert(
  (select role::text from public.project_members
    where project_id = 'prj_identity' and user_id = 'bbbbbbbb-0000-0000-0000-000000000002')
    = 'editor',
  'with the role the invitation stored, not one the caller chose');

select pg_temp.assert(
  (select count(*) from public.project_activity
    where project_id = 'prj_identity' and action = 'member.added') >= 1,
  'and the acceptance is recorded in the activity log');

-- --------------------------------------------------------------------------
-- Single use, expiry, revocation
-- --------------------------------------------------------------------------

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000002');
select pg_temp.assert(
  pg_temp.refusal($$select public.accept_project_invitation(repeat('a', 64))$$)
    like '%not valid, has expired, or has already been used%',
  'a redeemed invitation cannot be redeemed again');

select pg_temp.act_as_admin();
select pg_temp.assert(
  (select count(*) from public.project_members
    where project_id = 'prj_identity' and user_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 1,
  'and the second attempt created no second membership');

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000002');
select pg_temp.assert(
  pg_temp.refuses($$select public.accept_project_invitation(repeat('c', 64))$$),
  'an expired invitation is refused');
select pg_temp.assert(
  pg_temp.refuses($$select public.accept_project_invitation(repeat('d', 64))$$),
  'a revoked invitation is refused');

select pg_temp.assert(
  pg_temp.refuses($$select public.accept_project_invitation('not-a-token')$$),
  'a malformed token is refused before anything is read');

-- Every invitation-related refusal says the same thing.
select pg_temp.assert(
  pg_temp.refusal($$select public.accept_project_invitation(repeat('c', 64))$$)
  = pg_temp.refusal($$select public.accept_project_invitation(repeat('d', 64))$$),
  'expired and revoked are indistinguishable from outside');

-- --------------------------------------------------------------------------
-- What the caller may do, and what it learns
-- --------------------------------------------------------------------------

-- It hands back a project id and nothing else: one text value, no row type,
-- no out parameters that could carry an address or an invitation back with it.
select pg_temp.assert(
  (select pg_get_function_result(p.oid) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'accept_project_invitation') = 'text',
  'redemption returns a single text value');

select pg_temp.assert(
  (select pg_get_function_arguments(p.oid) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'accept_project_invitation') = 'raw_token text',
  'and takes only the token, so no address can be supplied by the caller');

-- --------------------------------------------------------------------------
-- Effective privileges, as the database computes them after the migration
--
-- `has_function_privilege` is the question that matters — it resolves the
-- grant list, PUBLIC, and role inheritance together, which reading the ACL
-- by eye does not. The raw ACL is checked too, because the two can disagree
-- in one specific way worth catching: a grant to PUBLIC satisfies every role
-- at once, so `authenticated can execute` would pass while the function was
-- in fact open to everybody.
-- --------------------------------------------------------------------------

select pg_temp.act_as_admin();

select pg_temp.assert(
  not has_function_privilege('anon', 'public.accept_project_invitation(text)', 'execute'),
  'anon cannot execute redemption');

select pg_temp.assert(
  not has_function_privilege('service_role', 'public.accept_project_invitation(text)', 'execute'),
  'service_role cannot either, having been revoked by name');

select pg_temp.assert(
  has_function_privilege('authenticated', 'public.accept_project_invitation(text)', 'execute'),
  'authenticated can');

-- An ACL entry with an empty grantee is the grant to PUBLIC. If one is there,
-- every role above would pass for the wrong reason.
select pg_temp.assert(
  not exists (
    select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace,
           unnest(coalesce(p.proacl, '{}'::aclitem[])) as entry
     where n.nspname = 'public'
       and p.proname = 'accept_project_invitation'
       and split_part(entry::text, '=', 1) = ''
  ),
  'and nothing is granted to PUBLIC, so no role holds it by default');

-- Exactly one role is named in the grant list, and it is the right one.
select pg_temp.assert(
  (select array_agg(distinct split_part(entry::text, '=', 1) order by split_part(entry::text, '=', 1))
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace,
          unnest(coalesce(p.proacl, '{}'::aclitem[])) as entry
    where n.nspname = 'public'
      and p.proname = 'accept_project_invitation'
      and split_part(entry::text, '=', 1) <> pg_get_userbyid(p.proowner))
    = array['authenticated'],
  'authenticated is the only grantee besides the owner');

-- And it still works. A privilege test that passed because the function was
-- broken would be the easiest way to get all of the above green.
select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000006');
select pg_temp.assert(
  public.accept_project_invitation(repeat('f', 64)) = 'prj_identity',
  'a confirmed, authenticated caller still redeems an invitation');

select pg_temp.act_as_admin();
select pg_temp.assert(
  (select role::text from public.project_members
    where project_id = 'prj_identity' and user_id = 'bbbbbbbb-0000-0000-0000-000000000006')
    = 'viewer',
  'and is placed on the project with the invited role');

-- A signed-out caller is stopped by the function itself, not only by the grant.
select set_config('role', 'authenticated', true);
select set_config('request.jwt.claims', '', true);
select pg_temp.assert(
  pg_temp.refusal($$select public.accept_project_invitation(repeat('a', 64))$$)
    like '%signed in%',
  'a session with no subject is refused before anything else');

select pg_temp.act_as_admin();
select pg_temp.assert(true, 'all invitation identity assertions passed');

rollback;
