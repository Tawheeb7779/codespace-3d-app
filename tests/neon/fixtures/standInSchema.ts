import { readFileSync } from 'node:fs';
import type pg from 'pg';

/**
 * The project tables, for tests only.
 *
 * Taken from `supabase/migrations`, which are known to differ from the hosted
 * database. This shows that the application, the tokens and the policies work
 * together. It is not the schema that will be moved: that is written from the
 * real one.
 */
const read = (name: string) => readFileSync(`supabase/migrations/${name}`, 'utf8');

export async function applyStandInSchema(db: pg.Pool): Promise<void> {
  // Roles belong to the cluster, and suites run side by side.
  await db.query(`do $$ begin
    perform pg_advisory_xact_lock(8);
    if not exists (select 1 from pg_roles where rolname = 'anonymous') then create role anonymous nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticator') then
      create role authenticator login noinherit password 'local-test-only'; end if;
    grant anonymous, authenticated to authenticator;
  end $$`);

  // What Neon's Data API adds to a database: who is asking, from their token.
  await db.query(`create extension if not exists pgcrypto;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    grant usage on schema auth to anonymous, authenticated;`);

  const mine = (await db.query(`select pg_get_functiondef('public.handle_new_user()'::regprocedure) as text`)).rows[0].text;
  for (const name of [
    '0001_init.sql', '0002_github_remote.sql', '0003_workspaces.sql', '0004_invitations.sql', '0005_editor_saves.sql',
    '0006_restore_project_insert_policy.sql', '0007_project_select_on_new_row.sql', '0008_ai_requests.sql', '0011_project_comments.sql',
  ]) {
    await db.query(
      read(name)
        .replace(/(drop trigger if exists|create trigger) on_auth_user_created[^;]*;/g, '')
        .replace(/references auth\.users \(id\)/g, 'references better_auth."user" (id)')
        .replace(/\banon\b/g, 'anonymous'),
    );
  }
  await db.query(mine);

  const latest = read('0012_invitation_identity.sql');
  const start = latest.search(/create or replace function public\.accept_project_invitation/);
  await db.query(
    latest
      .slice(start, latest.indexOf('$$;', start) + 3)
      .replace('from auth.users u', 'from better_auth."user" u')
      .replace('u.email_confirmed_at is not null', 'u."emailVerified"'),
  );
}
