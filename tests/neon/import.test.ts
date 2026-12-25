import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { importUsers } from '../../scripts/neon/import-users.mjs';
import { assertMigrationTarget, migrate } from '../../scripts/neon/migrate.mjs';
import { Browser, createDatabase, startAuth, type Database } from './harness';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Moving accounts, from a stand-in for Supabase's `auth` schema.
 *
 * The columns are GoTrue's and the hashes come from pgcrypto's `crypt`, the
 * same bcrypt GoTrue stores. The people mirror the real mix: Google, one with
 * GitHub as well, and an unconfirmed email signup.
 */
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const D = 'dddddddd-0000-4000-8000-000000000004';

let source: Database;
let target: Database;
beforeAll(async () => {
  source = await createDatabase({ migrated: false });
  await source.admin.query(`
    create extension pgcrypto;
    create schema auth;
    create table auth.users (id uuid primary key, email varchar, encrypted_password varchar, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb, banned_until timestamptz, deleted_at timestamptz, created_at timestamptz, updated_at timestamptz);
    create table auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users, provider text,
      provider_id text, identity_data jsonb, created_at timestamptz default now());
    create table public.profiles (id uuid primary key references auth.users on delete cascade, username text not null unique, display_name text,
      avatar_url text, plan text not null default 'free', role text not null default 'user', created_at timestamptz not null default now(), updated_at timestamptz not null default now());`);
});
beforeEach(async () => {
  await target?.drop();
  target = await createDatabase();
  await source.admin.query('truncate auth.users cascade');
  await source.admin.query(`
    insert into auth.users values
      ('${A}', 'Amina@Example.test', '', now(), '{"full_name":"Amina","avatar_url":"https://img.example.test/a"}', null, null, '2026-01-02 03:04:05.678+00', '2026-02-02'),
      ('${B}', 'bo@example.test', null, now(), '{"name":"Bo"}', null, null, '2026-01-03', '2026-02-03'),
      ('${C}', 'cy@example.test', crypt('a real password 1', gen_salt('bf', 10)), now(), '{}', null, null, '2026-01-04', '2026-02-04'),
      ('${D}', 'dee@example.test', crypt('never confirmed 1', gen_salt('bf', 10)), null, '{}', null, null, '2026-01-05', '2026-02-05');
    insert into auth.identities (user_id, provider, provider_id, identity_data) values
      ('${A}', 'google', '1001', '{"sub":"1001"}'), ('${A}', 'github', '2002', '{"sub":"2002"}'),
      ('${B}', 'google', '1002', '{"sub":"1002"}'), ('${C}', 'email', '${C}', '{"sub":"${C}"}'), ('${D}', 'email', '${D}', '{"sub":"${D}"}');
    insert into public.profiles (id, username, display_name, avatar_url, plan) values
      ('${A}', 'bo', 'Amina B', 'https://img.example.test/a', 'pro'), ('${B}', 'bo_1', 'Bo', null, 'free'), ('${C}', 'cy', null, null, 'free'), ('${D}', 'dee', 'Dee', null, 'free');`);
});
afterAll(async () => {
  await target?.drop();
  await source?.drop();
});
const run = (commit = true) => importUsers({ source: source.url, target: target.url, commit });
const users = async () => (await target.admin.query('select count(*)::int as n from better_auth."user"')).rows[0].n;
const profiles = (db: Database) => db.admin.query('select * from public.profiles order by id').then(({ rows }) => rows);

describe('importing accounts', () => {
  it('rehearses without leaving anything', async () => {
    expect(await run(false)).toEqual({ committed: false, users: 4, confirmed: 3, passwords: 2, google: 2, github: 1, profiles: 4 });
    expect(await users()).toBe(0);
  });

  it('keeps every id, address, date and profile', async () => {
    const before = await profiles(source);
    await run();
    expect(await profiles(target)).toEqual(before);
    const { rows } = await target.admin.query('select "id", "email", "emailVerified", "createdAt" from better_auth."user" order by id');
    expect(rows.map((row) => row.id)).toEqual([A, B, C, D]);
    expect(rows[0]).toMatchObject({ email: 'amina@example.test', emailVerified: true, createdAt: new Date('2026-01-02T03:04:05.678Z') });
    expect(rows[3].emailVerified).toBe(false);
    expect(await profiles(source)).toEqual(before);
  });

  it('lets people in with the password they already have, and still not before confirming', async () => {
    await run();
    const app = await startAuth(target);
    try {
      const who = new Browser(app.url, '198.51.102.1');
      expect((await who.request('/api/auth/sign-in/email', { body: { email: 'cy@example.test', password: 'a real password 2' } })).status).toBe(401);
      expect((await who.request('/api/auth/sign-in/email', { body: { email: 'cy@example.test', password: 'a real password 1' } })).status).toBe(200);
      expect((await who.session())!.user.id).toBe(C);
      expect((await who.request('/api/auth/sign-in/email', { body: { email: 'dee@example.test', password: 'never confirmed 1' } })).json.code).toBe('EMAIL_NOT_VERIFIED');
    } finally {
      await app.close();
    }
  });

  it('leaves the profile trigger working for the next person', async () => {
    await run();
    await target.admin.query(`insert into better_auth."user" ("name","email","emailVerified") values ('Bo','new@example.test',true)`);
    expect((await profiles(target)).find((row) => row.display_name === 'Bo' && row.id !== B)?.username).toBe('bo_2');
  });

  it('refuses a second run', async () => {
    await run();
    await expect(run()).rejects.toThrow(/already has 4/);
  });

  it.each([
    ['no address', `update auth.users set email = null where id = '${B}'`, /no email address/],
    ['the same address twice', `update auth.users set email = 'AMINA@example.test' where id = '${B}'`, /same address/],
    ['a deleted account', `update auth.users set deleted_at = now() where id = '${B}'`, /marked deleted/],
    ['a ban', `update auth.users set banned_until = now() + interval '1 year' where id = '${B}'`, /banned/],
    ['a provider we do not have', `update auth.identities set provider = 'gitlab' where user_id = '${B}'`, /gitlab/],
    ['no profile', `delete from public.profiles where id = '${B}'`, /no profile/],
    ['a hash nothing can verify', `update auth.users set encrypted_password = 'md5:abc' where id = '${C}'`, /cannot be verified/],
  ])('writes nothing when it meets %s, and names the account without its address', async (_what, change, expected) => {
    await source.admin.query(change);
    const error = await run().then(() => null, (reason: Error) => reason);
    expect(error?.message).toMatch(expected);
    expect(error?.message).not.toMatch(/example\.test|\$2/i);
    expect(await users()).toBe(0);
  });
});

describe('the migration runner', () => {
  it('applies each file once and notices an edit afterwards', async () => {
    const db = await createDatabase({ migrated: false });
    const directory = mkdtempSync(join(tmpdir(), 'neon-'));
    const quiet = { directory, log: () => undefined };
    try {
      writeFileSync(join(directory, '0001_a.sql'), 'create table a (n int);');
      expect(await migrate(db.url, quiet)).toEqual(['0001_a.sql']);
      expect(await migrate(db.url, quiet)).toEqual([]);
      writeFileSync(join(directory, '0002_b.sql'), 'create table b (n int); select 1/0;');
      await expect(migrate(db.url, quiet)).rejects.toThrow(/0002_b.sql failed and was rolled back/);
      expect((await db.admin.query(`select to_regclass('b') as b, (select count(*)::int from elvocode_migrations.applied) as n`)).rows[0]).toEqual({ b: null, n: 1 });
      writeFileSync(join(directory, '0001_a.sql'), 'create table a (n bigint);');
      await expect(migrate(db.url, quiet)).rejects.toThrow(/changed after it was applied/);
    } finally {
      await db.drop();
    }
  });

  it('will not touch Supabase, or go through a pooler', () => {
    expect(() => assertMigrationTarget('postgres://u:p@db.abc.supabase.co:5432/postgres')).toThrow(/Supabase/);
    expect(() => assertMigrationTarget('postgres://u:p@aws-0.pooler.supabase.com:6543/postgres')).toThrow(/Supabase/);
    expect(() => assertMigrationTarget('postgres://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db')).toThrow(/direct/);
    expect(() => assertMigrationTarget('postgres://u:p@ep-x.eu-central-1.aws.neon.tech/db')).not.toThrow();
  });
});
