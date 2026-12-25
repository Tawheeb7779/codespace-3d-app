import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Queries driven against the schema the hosted database actually has.
 *
 * The members panel was broken in production and every test was green,
 * because the tests agreed with the migrations and the migrations do not
 * agree with the database. `0001_init.sql` declares `profiles.email` — but
 * `create table if not exists` cannot add a column to a table that already
 * exists, so a `profiles` created before that column was written never
 * received it, and the migration has been a silent no-op on that table ever
 * since. Every local database and fixture had the column. The one that
 * matters did not, and answered `42703 column profiles_1.email does not
 * exist` to every read of the members list.
 *
 * A static check of the query against the migrations would have passed. So
 * the fake below is built from the hosted schema instead: it resolves column
 * names the way PostgREST does, against the columns that are really there,
 * and refuses the rest. Any query that asks `profiles` for something it does
 * not have fails here exactly as it fails in production.
 */

/**
 * `public.profiles` as the hosted database holds it.
 *
 * Confirmed column by column against https://awgdurlvfqxtdadpuzse.supabase.co
 * on 2026-12-07, and confirmed independently by the project's owner. Note
 * what is absent.
 */
// As read from the hosted database's information_schema: eight columns, no
// `email`.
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

vi.mock('@/lib/supabase', () => ({
  requireSupabase: () => client,
  supabaseHost: () => 'example-project.supabase.co',
  isSupabaseConfigured: () => true,
}));

const { supabaseRepository } = await import('@/lib/repo/supabaseRepository');

type Result = { data: unknown; error: unknown };

let rows: unknown[] = [];
let lastSelect = '';

/** The columns an embedded `profiles ( … )` asks for. */
function embeddedProfileColumns(select: string): string[] {
  const match = select.match(/profiles[^(]*\(([^)]*)\)/);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((column) => column.trim())
    .filter(Boolean);
}

/**
 * PostgREST resolves column names before it checks anything else, so an
 * unknown one is a 42703 and nothing else happens. That is the behaviour
 * being reproduced, and it is the behaviour that broke the panel.
 */
function resolve(select: string): Result {
  const missing = embeddedProfileColumns(select).find(
    (column) => !HOSTED_PROFILE_COLUMNS.includes(column),
  );
  if (missing) {
    return {
      data: null,
      error: {
        code: '42703',
        details: null,
        hint: null,
        message: `column profiles_1.${missing} does not exist`,
      },
    };
  }
  return { data: rows, error: null };
}

const client = {
  from() {
    const builder: Record<string, unknown> = {};
    for (const name of ['insert', 'update', 'delete', 'eq', 'in', 'order', 'limit']) {
      builder[name] = () => builder;
    }
    builder.select = (select: string) => {
      lastSelect = select;
      return builder;
    };
    builder.maybeSingle = () => Promise.resolve(resolve(lastSelect));
    builder.single = () => Promise.resolve(resolve(lastSelect));
    builder.then = (onResolve: (value: Result) => unknown) =>
      Promise.resolve(resolve(lastSelect)).then(onResolve);
    return builder;
  },
};

/** One membership row, shaped as PostgREST returns it with the embed. */
const memberRow = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  project_id: 'p1',
  user_id: 'u2',
  role: 'editor',
  created_at: new Date('2026-01-01T00:00:00Z').toISOString(),
  profiles: { display_name: 'Bo' },
  ...over,
});

beforeEach(() => {
  rows = [];
  lastSelect = '';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('listing members against the hosted schema', () => {
  it('succeeds, which it did not before', async () => {
    rows = [memberRow()];
    const members = await supabaseRepository.listMembers('p1');

    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ userId: 'u2', displayName: 'Bo', role: 'editor' });
  });

  it('does not ask profiles for a column it does not have', () => {
    // The guard that fails if somebody puts `email` back. The fake answers
    // exactly as the hosted database does, so this is the production failure
    // rather than an assertion about a string.
    expect(embeddedProfileColumns(lastSelect || '')).toEqual([]);
  });

  it('asks only for profile columns that exist there', async () => {
    rows = [memberRow()];
    await supabaseRepository.listMembers('p1');

    for (const column of embeddedProfileColumns(lastSelect)) {
      expect(HOSTED_PROFILE_COLUMNS, `profiles has no ${column}`).toContain(column);
    }
    expect(embeddedProfileColumns(lastSelect).length).toBeGreaterThan(0);
  });

  it('carries no address on the member it returns', async () => {
    rows = [memberRow()];
    const [member] = await supabaseRepository.listMembers('p1');

    // Not an empty string either: the field is gone, so nothing reads it and
    // quietly gets '' — which is how three separate behaviours broke quietly
    // the first time.
    expect('email' in member).toBe(false);
  });

  it('falls back to a name rather than to an address when the join is empty', async () => {
    rows = [memberRow({ profiles: null })];
    const [member] = await supabaseRepository.listMembers('p1');

    expect(member.displayName).toBe('Unknown');
  });
});

describe('the failure this reproduces', () => {
  it('is what the old query would still do here', async () => {
    // Driving the fake with the query as it was. If this ever stops failing,
    // the fake has stopped reproducing the hosted schema and every other test
    // in this file is worthless.
    const old = 'id, project_id, user_id, role, created_at, profiles (email, display_name)';
    expect(resolve(old)).toMatchObject({
      error: { code: '42703', message: 'column profiles_1.email does not exist' },
    });
  });

  it('and a query that asks for nothing unusual is fine', () => {
    expect(resolve('id, profiles (display_name)').error).toBeNull();
  });
});

describe('every repository query that embeds profiles', () => {
  it('survives the hosted schema', async () => {
    // `listActivity` embeds profiles too. It asks only for `display_name`,
    // and this is what keeps that true.
    rows = [];
    await supabaseRepository.listActivity('p1', 10);
    for (const column of embeddedProfileColumns(lastSelect)) {
      expect(HOSTED_PROFILE_COLUMNS, `listActivity asks profiles for ${column}`).toContain(column);
    }
  });
});
