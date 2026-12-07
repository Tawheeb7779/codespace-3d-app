import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The shape of the read, checked against the schema it runs against.
 *
 * This exists because of a failure that no amount of local testing would have
 * found. The client asked for `profiles.email`; `0001_init.sql` declares that
 * column, so every local database and every test fixture had it — and the
 * hosted database did not, because `create table if not exists` cannot add a
 * column to a table that already exists. A `profiles` created before the
 * column was written never received it, and the migration has been a silent
 * no-op on that table ever since.
 *
 * The result was `42703 column profiles_1.email does not exist` on every read
 * of the comments table: a feature that could not work, on the one deployment
 * that matters, while the suite was green.
 *
 * So these tests pin the two properties that keep the query runnable against a
 * schema that may be older than the migrations claim: ask for as little as
 * possible, and disambiguate the embed explicitly.
 */

const source = readFileSync('src/lib/collab/comments.ts', 'utf8');
const SELECT = (source.match(/const SELECT =\s*\n?\s*'([^']+)'/) ?? [])[1] ?? '';

describe('the comment read', () => {
  it('is found in the source, so the rest of this file means something', () => {
    expect(SELECT.length).toBeGreaterThan(20);
  });

  it('does not ask for profiles.email', () => {
    // Verified absent from the hosted database on 2026-12-07. Adding it back
    // breaks every read there, and nothing here needs it: `display_name` is
    // `not null default 'Developer'`.
    expect(SELECT).not.toContain('email');
  });

  it('names the foreign key for the embed, because two of them reach profiles', () => {
    // `author_id` and `resolved_by` both point at `profiles`. PostgREST
    // refuses an unqualified embed as ambiguous — PGRST201, confirmed against
    // the hosted database — so the column has to be named.
    expect(SELECT).toContain('profiles:author_id');
    expect(SELECT).not.toMatch(/(^|[\s,])profiles\s*\(/);
  });

  it('asks only for columns the comments table declares', () => {
    const migration = readFileSync('supabase/migrations/0011_project_comments.sql', 'utf8');
    const declared = new Set(
      [...migration.matchAll(/^ {2}([a-z_]+) +(uuid|text|integer|timestamptz|uuid\[\])/gm)].map(
        (match) => match[1],
      ),
    );
    expect(declared.size).toBeGreaterThan(8);

    const asked = SELECT.split(',')
      .map((part) => part.trim())
      .filter((part) => part && !part.includes('(') && !part.includes(')'));

    for (const column of asked) {
      expect(declared.has(column), `${column} is not a column of project_comments`).toBe(true);
    }
  });

  it('asks only for profile columns the profiles table has on the hosted database', () => {
    // Deliberately a shorter list than `0001_init.sql` declares. The migration
    // is the intent; this is what is actually there.
    const embedded = (SELECT.match(/profiles:author_id\s*\(([^)]*)\)/) ?? [])[1] ?? '';
    const asked = embedded.split(',').map((part) => part.trim()).filter(Boolean);
    expect(asked).toEqual(['display_name']);
  });
});

describe('the author name', () => {
  it('no longer falls back through a column that is not there', () => {
    expect(source).not.toMatch(/row\.profiles\?\.email/);
  });

  it('still tells a missing join apart from a deleted account', () => {
    // The distinction that survives: no join means "we cannot name them right
    // now", no author id means the account is gone.
    expect(source).toContain("row.author_id ? 'Someone' : 'Deleted account'");
  });
});
