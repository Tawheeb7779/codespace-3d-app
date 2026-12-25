#!/usr/bin/env node
/**
 * Apply the migrations in `neon/migrations`, once each, and remember it.
 *
 *   MIGRATION_DATABASE_URL=postgres://… node scripts/neon/migrate.mjs
 *
 * The hosted Supabase database had no record of what had been applied to it,
 * and working that out afterwards took weeks. This keeps one from the first
 * file: name, SHA-256, time. A file that changed after it was applied stops
 * the run, because the database would no longer match what the repository
 * says it is.
 *
 * Each file runs in its own transaction together with its ledger entry, so a
 * failure leaves neither.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const MIGRATIONS = fileURLToPath(new URL('../../neon/migrations', import.meta.url));

/** Refuse a connection this must never be pointed at. */
export function assertMigrationTarget(url) {
  const { hostname } = new URL(url);
  if (/supabase\.(co|com|net)$/i.test(hostname)) {
    throw new Error('Refusing to run: this connection is a Supabase database, not Neon.');
  }
  if (/-pooler\./.test(hostname)) {
    throw new Error('Refusing to run: use the direct connection string, not the pooled one.');
  }
}

export async function migrate(url, { directory = MIGRATIONS, log = console.log } = {}) {
  assertMigrationTarget(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // Two runs at once would both see a file as pending.
    await client.query("select pg_advisory_lock(hashtext('elvocode.migrations'))");
    await client.query('create schema if not exists elvocode_migrations');
    await client.query('revoke all on schema elvocode_migrations from public');
    await client.query(`create table if not exists elvocode_migrations.applied (
      name text primary key, sha256 text not null, applied_at timestamptz not null default now())`);
    const { rows } = await client.query('select name, sha256 from elvocode_migrations.applied');
    const applied = new Map(rows.map((row) => [row.name, row.sha256]));

    const files = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
    const ran = [];
    for (const name of files) {
      const sql = readFileSync(join(directory, name), 'utf8');
      const sha256 = createHash('sha256').update(sql).digest('hex');
      if (applied.has(name)) {
        if (applied.get(name) !== sha256) {
          throw new Error(`${name} changed after it was applied. Add a new migration instead.`);
        }
        continue;
      }
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into elvocode_migrations.applied (name, sha256) values ($1, $2)', [name, sha256]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`${name} failed and was rolled back: ${error.message}`, { cause: error });
      }
      log(`applied ${name}`);
      ran.push(name);
    }
    if (!ran.length) log('nothing to apply');
    return ran;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    console.error('Set MIGRATION_DATABASE_URL to the direct connection string of a Neon branch.');
    process.exit(2);
  }
  migrate(url).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
