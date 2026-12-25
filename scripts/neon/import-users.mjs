#!/usr/bin/env node
/**
 * Copy accounts from Supabase Auth to Better Auth, keeping every id.
 *
 *   SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… node scripts/neon/import-users.mjs           # rehearse
 *   SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… node scripts/neon/import-users.mjs --commit
 *
 * The source is opened in a read-only transaction and never written to.
 *
 * Everything lands in one transaction on the target, is read back, and is
 * compared with the source before it commits. Anything this does not know how
 * to carry stops the run and is named: an account left behind quietly is the
 * one mistake that cannot be noticed afterwards.
 *
 * Reports ids and counts. Never an address, a name or a hash.
 */
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { assertMigrationTarget } from './migrate.mjs';

const PROVIDERS = new Set(['email', 'google', 'github']);
const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const PROFILE_COLUMNS = ['id', 'username', 'display_name', 'avatar_url', 'plan', 'role', 'created_at', 'updated_at'];

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Work out every row to write, and every reason not to. Pure. */
export function plan({ users, identities, profiles }) {
  const problems = [];
  const accounts = [];
  const byUser = Map.groupBy(identities, (identity) => identity.user_id);
  const profileIds = new Map(profiles.map((profile) => [profile.id, profile]));
  const addresses = new Map();
  const claimed = new Map();
  const known = new Set(users.map((user) => user.id));

  const people = users.map((user) => {
    const problem = (why) => problems.push(`account ${user.id}: ${why}`);
    const email = text(user.email)?.toLowerCase() ?? null;
    if (!email) problem('has no email address, which Better Auth requires');
    else if (addresses.has(email)) problem(`has the same address as account ${addresses.get(email)}`);
    else addresses.set(email, user.id);
    if (user.deleted_at) problem('is marked deleted');
    if (user.banned_until && new Date(user.banned_until) > new Date()) problem('is banned, and a ban does not carry over');
    if (!profileIds.has(user.id)) problem('has no profile');

    const own = byUser.get(user.id) ?? [];
    for (const identity of own) {
      if (!PROVIDERS.has(identity.provider)) problem(`signs in with ${identity.provider}, which is not set up`);
    }
    const hash = text(user.encrypted_password);
    if (hash && !BCRYPT.test(hash)) problem('has a password hash in a format that cannot be verified');
    if (hash) {
      accounts.push({ providerId: 'credential', accountId: user.id, userId: user.id, password: hash, createdAt: user.created_at });
    }
    for (const identity of own.filter((entry) => entry.provider !== 'email' && PROVIDERS.has(entry.provider))) {
      const accountId = text(identity.identity_data?.sub) ?? text(identity.provider_id);
      if (!accountId) {
        problem(`has a ${identity.provider} identity with no provider id`);
        continue;
      }
      const key = `${identity.provider}:${accountId}`;
      if (claimed.has(key)) problem(`shares a ${identity.provider} identity with account ${claimed.get(key)}`);
      claimed.set(key, user.id);
      accounts.push({ providerId: identity.provider, accountId, userId: user.id, password: null, createdAt: identity.created_at ?? user.created_at });
    }
    if (!accounts.some((account) => account.userId === user.id)) problem('has no way to sign in');

    const meta = user.raw_user_meta_data ?? {};
    return {
      id: user.id,
      email,
      emailVerified: Boolean(user.email_confirmed_at),
      name:
        text(profileIds.get(user.id)?.display_name) ?? text(meta.full_name) ?? text(meta.name) ??
        text(meta.user_name) ?? text(email?.split('@')[0]) ?? 'Developer',
      image: text(profileIds.get(user.id)?.avatar_url) ?? text(meta.avatar_url) ?? text(meta.picture),
      createdAt: user.created_at,
      updatedAt: user.updated_at ?? user.created_at,
    };
  });

  for (const identity of identities) {
    if (!known.has(identity.user_id)) problems.push(`identity of missing account ${identity.user_id}`);
  }
  for (const profile of profiles) {
    if (!known.has(profile.id)) problems.push(`profile ${profile.id} has no account`);
  }
  return { people, accounts, profiles, problems };
}

async function readSource(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // One snapshot of all three tables, and the server refuses any write.
    await client.query('begin transaction isolation level repeatable read read only');
    const users = await client.query(`select id, email, encrypted_password, email_confirmed_at, raw_user_meta_data,
      banned_until, deleted_at, created_at, updated_at from auth.users order by id`);
    const identities = await client.query(`select user_id, provider, provider_id, identity_data, created_at
      from auth.identities order by user_id, provider`);
    const profiles = await client.query(`select ${PROFILE_COLUMNS.join(', ')} from public.profiles order by id`);
    await client.query('rollback');
    return { users: users.rows, identities: identities.rows, profiles: profiles.rows };
  } finally {
    await client.end();
  }
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export async function importUsers({ source, target, commit = false }) {
  assertMigrationTarget(target);
  const planned = plan(await readSource(source));
  if (planned.problems.length) {
    throw new Error(`Nothing was written. ${planned.problems.length} problem(s):\n  ${planned.problems.join('\n  ')}`);
  }

  const client = new pg.Client({ connectionString: target });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('lock table better_auth."user" in access exclusive mode');
    const { rows: existing } = await client.query('select count(*)::int as n from better_auth."user"');
    if (existing[0].n) throw new Error(`Nothing was written. The target already has ${existing[0].n} account(s).`);

    // Real profiles are being copied, so the trigger must not invent any: its
    // generated username could take one that belongs to somebody else.
    await client.query('alter table better_auth."user" disable trigger on_auth_user_created');
    for (const person of planned.people) {
      await client.query(
        `insert into better_auth."user" ("id","name","email","emailVerified","image","createdAt","updatedAt")
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [person.id, person.name, person.email, person.emailVerified, person.image, person.createdAt, person.updatedAt],
      );
    }
    for (const account of planned.accounts) {
      await client.query(
        `insert into better_auth."account" ("accountId","providerId","userId","password","createdAt","updatedAt")
         values ($1,$2,$3,$4,$5,$5)`,
        [account.accountId, account.providerId, account.userId, account.password, account.createdAt],
      );
    }
    for (const profile of planned.profiles) {
      await client.query(
        `insert into public.profiles (${PROFILE_COLUMNS.join(', ')}) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        PROFILE_COLUMNS.map((column) => profile[column]),
      );
    }
    await client.query('alter table better_auth."user" enable trigger on_auth_user_created');

    const people = await client.query(
      'select "id","email","emailVerified","name","image","createdAt","updatedAt" from better_auth."user" order by id');
    const accounts = await client.query(
      'select "providerId","accountId","userId","password" from better_auth."account" order by "userId","providerId"');
    const profiles = await client.query(`select ${PROFILE_COLUMNS.join(', ')} from public.profiles order by id`);
    const byKey = (left, right) => `${left.userId}${left.providerId}`.localeCompare(`${right.userId}${right.providerId}`);
    const wanted = planned.accounts.map(({ providerId, accountId, userId, password }) => ({ providerId, accountId, userId, password }));
    if (
      !same(people.rows, planned.people) ||
      !same([...accounts.rows].sort(byKey), wanted.sort(byKey)) ||
      !same(profiles.rows, planned.profiles)
    ) {
      throw new Error('Nothing was written. What was read back does not match the source.');
    }
    await client.query(commit ? 'commit' : 'rollback');
    return {
      committed: commit,
      users: planned.people.length,
      confirmed: planned.people.filter((person) => person.emailVerified).length,
      passwords: planned.accounts.filter((account) => account.providerId === 'credential').length,
      google: planned.accounts.filter((account) => account.providerId === 'google').length,
      github: planned.accounts.filter((account) => account.providerId === 'github').length,
      profiles: planned.profiles.length,
    };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SOURCE_DATABASE_URL: source, TARGET_DATABASE_URL: target } = process.env;
  if (!source || !target) {
    console.error('Set SOURCE_DATABASE_URL (Supabase, read only) and TARGET_DATABASE_URL (a Neon branch, direct).');
    process.exit(2);
  }
  importUsers({ source, target, commit: process.argv.includes('--commit') })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.committed) console.log('Rehearsal only: everything matched and was rolled back. Add --commit to keep it.');
    })
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
