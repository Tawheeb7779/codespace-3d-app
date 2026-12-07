-- What happens to a conversation when somebody leaves.
--
-- Run against a database that has every migration applied:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/comments_deletion.sql
--
-- `npm run test:rls` applies the schema to a scratch database and runs this
-- alongside the authorization suite. Like that suite it builds its own
-- fixtures, asserts, and rolls everything back, so it is safe to run
-- repeatedly against a development database — and never against production.
--
-- Two defects in the first version of `0011_project_comments.sql` are pinned
-- here, because both were invisible until an account was actually deleted and
-- both destroyed something:
--
--   * `resolved_by` was `on delete set null` while the pair constraint
--     refused a resolution without a resolver. Deleting anybody who had
--     resolved a thread aborted the deletion. An account that cannot be
--     deleted is not a cosmetic problem.
--
--   * `author_id` cascaded, and `parent_id` cascades. Removing one person's
--     account deleted their comments and every reply underneath — other
--     people's words, destroyed by somebody else leaving.
--
-- The assertions below would fail on that first version. They are the reason
-- to believe the fix, rather than the argument for it.

\set QUIET on
\pset tuples_only on
\pset format unaligned
\pset footer off

begin;

-- --------------------------------------------------------------------------
-- Harness, matching rls.sql so the two read the same way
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

-- --------------------------------------------------------------------------
-- Fixtures — an owner who stays, an opener, a replier, and a resolver
-- --------------------------------------------------------------------------
--
-- The owner is deliberately a fourth person. `projects.owner_id` cascades, so
-- deleting a project's owner deletes the project and every comment on it —
-- which is correct, and is a different question from the one here. A fixture
-- where the thread's author also owned the project would have been measuring
-- that instead, and the first version of this file did exactly that and
-- failed for a reason that had nothing to do with the fix.

select pg_temp.act_as_admin();

insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-000000000000', 'owner@test.dev',    '{"full_name":"Owner"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'opener@test.dev',   '{"full_name":"Opener"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'replier@test.dev',  '{"full_name":"Replier"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'resolver@test.dev', '{"full_name":"Resolver"}'::jsonb)
on conflict (id) do nothing;

insert into public.profiles (id, email, display_name) values
  ('aaaaaaaa-0000-0000-0000-000000000000', 'owner@test.dev',    'Owner'),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'opener@test.dev',   'Opener'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'replier@test.dev',  'Replier'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'resolver@test.dev', 'Resolver')
on conflict (id) do nothing;

insert into public.projects (id, owner_id, name, description)
values ('prj_comments_del', 'aaaaaaaa-0000-0000-0000-000000000000', 'Deletion', 'fixture');

insert into public.project_members (project_id, user_id, role) values
  ('prj_comments_del', 'aaaaaaaa-0000-0000-0000-000000000001', 'editor'),
  ('prj_comments_del', 'aaaaaaaa-0000-0000-0000-000000000002', 'editor'),
  ('prj_comments_del', 'aaaaaaaa-0000-0000-0000-000000000003', 'admin');

-- A thread: the owner opens it, the editor replies twice.
insert into public.project_comments (id, project_id, parent_id, author_id, path, line, body) values
  ('cccccccc-0000-0000-0000-000000000001', 'prj_comments_del', null,
   'aaaaaaaa-0000-0000-0000-000000000001', 'src/main.ts', 3, 'This branch is never taken.'),
  ('cccccccc-0000-0000-0000-000000000002', 'prj_comments_del', 'cccccccc-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000002', '', null, 'It is, when the flag is off.'),
  ('cccccccc-0000-0000-0000-000000000003', 'prj_comments_del', 'cccccccc-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000002', '', null, 'Here is the failing input.');

-- --------------------------------------------------------------------------
-- Deleting the account that resolved a thread
-- --------------------------------------------------------------------------

select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000003');
update public.project_comments
   set resolved_at = now(), resolved_by = 'aaaaaaaa-0000-0000-0000-000000000003'
 where id = 'cccccccc-0000-0000-0000-000000000001';

select pg_temp.assert(
  (select resolved_by from public.project_comments
    where id = 'cccccccc-0000-0000-0000-000000000001') = 'aaaaaaaa-0000-0000-0000-000000000003',
  'an administrator resolves a thread they did not open');

select pg_temp.act_as_admin();

-- The deletion that used to abort. Through `auth.users`, which is how an
-- account is actually removed: it cascades to `profiles`, and the comment
-- table's foreign keys fire from there.
delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000003';

select pg_temp.assert(
  (select count(*) from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000003') = 0,
  'the account of somebody who resolved a thread can be deleted at all');

select pg_temp.assert(
  (select resolved_at is not null and resolved_by is null
     from public.project_comments where id = 'cccccccc-0000-0000-0000-000000000001'),
  'the thread stays resolved, by an account that is gone');

select pg_temp.assert(
  (select count(*) from public.project_comments where project_id = 'prj_comments_del') = 3,
  'no comment was lost to that deletion');

-- --------------------------------------------------------------------------
-- Deleting the account that opened the thread
-- --------------------------------------------------------------------------

select pg_temp.act_as_admin();
delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000001';

select pg_temp.assert(
  (select count(*) from public.project_comments
    where id = 'cccccccc-0000-0000-0000-000000000001') = 1,
  'the comment survives its author''s account');

select pg_temp.assert(
  (select author_id is null from public.project_comments
    where id = 'cccccccc-0000-0000-0000-000000000001'),
  'its author reads as nobody, which the panel shows as a deleted account');

select pg_temp.assert(
  (select body from public.project_comments
    where id = 'cccccccc-0000-0000-0000-000000000001') = 'This branch is never taken.',
  'the words themselves are untouched');

-- The defect that mattered most: one person leaving must not erase another's.
select pg_temp.assert(
  (select count(*) from public.project_comments
    where author_id = 'aaaaaaaa-0000-0000-0000-000000000002') = 2,
  'the other person''s replies are still there');

select pg_temp.assert(
  (select count(*) from public.project_comments
    where parent_id = 'cccccccc-0000-0000-0000-000000000001') = 2,
  'and they are still attached to the thread they answered');

-- --------------------------------------------------------------------------
-- What is still refused
-- --------------------------------------------------------------------------

-- A comment can never be created without an author: the insert policy
-- requires `author_id = auth.uid()`, which no null satisfies.
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000002');
select pg_temp.assert(
  pg_temp.refuses($$
    insert into public.project_comments (project_id, author_id, path, body)
    values ('prj_comments_del', null, 'src/main.ts', 'from nobody')
  $$),
  'a comment cannot be created with no author');

-- The owner, who is still here: naming a deleted account would be refused by
-- the foreign key instead of by the policy, which would pass for the wrong
-- reason and stop testing authorship at all.
select pg_temp.assert(
  pg_temp.refuses($$
    insert into public.project_comments (project_id, author_id, path, body)
    values ('prj_comments_del', 'aaaaaaaa-0000-0000-0000-000000000000', 'src/main.ts', 'as somebody else')
  $$),
  'a comment cannot be filed under another account''s name');

-- Anonymising is one-way. Nothing may adopt an authorless comment.
select pg_temp.act_as_admin();
select pg_temp.assert(
  pg_temp.refuses($$
    update public.project_comments
       set author_id = 'aaaaaaaa-0000-0000-0000-000000000002'
     where id = 'cccccccc-0000-0000-0000-000000000001'
  $$),
  'a null author cannot be filled back in');

select pg_temp.assert(
  pg_temp.refuses($$
    update public.project_comments
       set author_id = 'aaaaaaaa-0000-0000-0000-000000000001'
     where id = 'cccccccc-0000-0000-0000-000000000002'
  $$),
  'a comment still cannot be moved from one author to another');

select pg_temp.assert(
  pg_temp.refuses($$
    update public.project_comments set project_id = 'prj_comments_del_other'
     where id = 'cccccccc-0000-0000-0000-000000000002'
  $$),
  'a comment still cannot move between projects');

-- The direction of the pair constraint that is a real hole in the record: a
-- row naming who closed a thread that is not closed.
select pg_temp.assert(
  pg_temp.refuses($$
    update public.project_comments
       set resolved_at = null, resolved_by = 'aaaaaaaa-0000-0000-0000-000000000002'
     where id = 'cccccccc-0000-0000-0000-000000000001'
  $$),
  'a resolver without a resolution is still refused');

-- Reopening clears both, and is still allowed.
update public.project_comments set resolved_at = null, resolved_by = null
 where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.assert(
  (select resolved_at is null and resolved_by is null
     from public.project_comments where id = 'cccccccc-0000-0000-0000-000000000001'),
  'a thread can still be reopened');

-- --------------------------------------------------------------------------
-- Deleting a comment on purpose is a different act, and still cascades
-- --------------------------------------------------------------------------

select pg_temp.act_as_admin();
delete from public.project_comments where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.assert(
  (select count(*) from public.project_comments where project_id = 'prj_comments_del') = 0,
  'deleting a thread on purpose still takes its replies');

-- --------------------------------------------------------------------------
-- Deleting the project's owner is a third act, and still takes everything
-- --------------------------------------------------------------------------
--
-- Pinned because it is the behaviour the fix must *not* have changed:
-- `projects.owner_id` cascades, so an owner leaving removes their projects and
-- the conversations on them. That is what deleting the thing being discussed
-- means, and it is not the case the author fix was about.

select pg_temp.act_as_admin();
insert into public.project_comments (id, project_id, author_id, path, body)
values ('cccccccc-0000-0000-0000-000000000009', 'prj_comments_del',
        'aaaaaaaa-0000-0000-0000-000000000002', 'src/main.ts', 'One more, after the rest went.');

delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000000';

select pg_temp.assert(
  (select count(*) from public.projects where id = 'prj_comments_del') = 0,
  'deleting the owner still removes the project');

select pg_temp.assert(
  (select count(*) from public.project_comments where project_id = 'prj_comments_del') = 0,
  'and the comments on it go with the project, not with their authors');

select pg_temp.assert(true, 'all comment deletion assertions passed');

rollback;
