import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The conformance script's idea of `profiles`, against the real thing.
 *
 * `check-schema-conformance.mjs` builds a database from the migrations and
 * checks the columns the application depends on exist there. That proves the
 * migrations agree with the code; it cannot prove either agrees with the
 * hosted database. Its list expected `profiles.email` for months — a column the
 * hosted database never had — and nothing noticed, because nothing compared
 * the list with the deployment.
 *
 * These are the hosted columns as read from that database's
 * `information_schema`. If the hosted schema changes, this is the line to
 * update, and the failure is the prompt to do it.
 */
const HOSTED_PROFILE_COLUMNS = [
  'id',
  'username',
  'display_name',
  'avatar_url',
  'plan',
  'role',
  'created_at',
  'updated_at',
];

/** The `profiles: [...]` entry of the script's EXPECTED table. */
function expectedProfileColumns(): string[] {
  const source = readFileSync('scripts/check-schema-conformance.mjs', 'utf8');
  const entry = source.match(/^\s*profiles:\s*\[([^\]]*)\]/m);
  if (!entry) throw new Error('check-schema-conformance.mjs has no profiles entry');
  return [...entry[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

describe('schema conformance: profiles', () => {
  it('no longer expects profiles.email', () => {
    expect(expectedProfileColumns()).not.toContain('email');
  });

  it('expects only columns the hosted database really has', () => {
    for (const column of expectedProfileColumns()) {
      expect(HOSTED_PROFILE_COLUMNS, `hosted profiles has no ${column}`).toContain(column);
    }
  });

  it('expects username, which a profile cannot be created without', () => {
    expect(expectedProfileColumns()).toContain('username');
  });

  it('no longer claims the whole chain can be replayed', () => {
    const source = readFileSync('scripts/check-schema-conformance.mjs', 'utf8');
    expect(source).not.toMatch(/migrations are idempotent/);
  });
});
