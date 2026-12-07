import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyDatabaseError,
  describeDatabaseError,
  type DatabaseError,
  type DatabaseFailure,
} from '@/lib/repo/errors';

/**
 * What a person is told when the database refuses, and what they are not.
 *
 * `fail()` used to append the database's own sentence and SQLSTATE to every
 * message it threw — "for whoever is reading logs". Five panels render those
 * messages, so the reader got the log line too:
 *
 *   Could not load members: permission denied for table project_members (42501)
 *   Could not load project: Could not find the table 'public.x' in the schema cache
 *
 * Useless to them, and a description of the schema to anybody who can make a
 * request fail. The cause was narrow: `describeDatabaseError` had no sentence
 * for `not-authorized`, so the most common refusal of all fell through to the
 * raw text.
 *
 * These tests pin both halves. Nothing from the database may appear in a
 * thrown message, and nothing may be lost either — an unplaced failure still
 * logs its sentence and still says so rather than going quiet.
 */

vi.mock('@/lib/supabase', () => ({
  requireSupabase: () => client,
  supabaseHost: () => 'example-project.supabase.co',
  isSupabaseConfigured: () => true,
}));

const { supabaseRepository } = await import('@/lib/repo/supabaseRepository');

type Result = { data: unknown; error: unknown };
let plan: Result[];
let client: ReturnType<typeof makeClient>;
let logged: ReturnType<typeof vi.spyOn>;

const next = (): Result => plan.shift() ?? { data: [], error: null };

/** Every builder method is the chain, as the other repository tests do it. */
function makeClient() {
  return {
    from() {
      const builder: Record<string, unknown> = {};
      for (const name of ['select', 'insert', 'upsert', 'update', 'delete', 'eq', 'in', 'order', 'limit']) {
        builder[name] = () => builder;
      }
      builder.maybeSingle = () => Promise.resolve(next());
      builder.single = () => Promise.resolve(next());
      builder.then = (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve);
      return builder;
    },
  };
}

/** The shapes the hosted database actually answers with. */
const DENIED: DatabaseError = {
  code: '42501',
  details: undefined,
  hint: 'Grant the required privileges to the current role with: GRANT SELECT ON public.project_members TO anon;',
  message: 'permission denied for table project_members',
};
const MISSING_TABLE: DatabaseError = {
  code: 'PGRST205',
  details: undefined,
  hint: undefined,
  message: "Could not find the table 'public.project_comments' in the schema cache",
};
const CONSTRAINT: DatabaseError = {
  code: '23505',
  message: 'duplicate key value violates unique constraint "project_members_pkey"',
};
const UNPLACEABLE: DatabaseError = { code: 'XX000', message: 'internal error: tuple concurrently updated' };

/** Strings that could only have come from the database. */
const LEAKS = [
  'permission denied',
  'schema cache',
  'project_members',
  'project_comments',
  'grant select',
  'to anon',
  'pgrst',
  '42501',
  '23505',
  'xx000',
  'duplicate key',
  'unique constraint',
  'tuple concurrently',
];

const assertClean = (text: string) => {
  for (const leak of LEAKS) {
    expect(text.toLowerCase(), `leaked "${leak}"`).not.toContain(leak.toLowerCase());
  }
};

beforeEach(() => {
  client = makeClient();
  plan = [];
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

/** Several call sites, so this is not one method's good manners. */
const CALLS: Array<[string, () => Promise<unknown>]> = [
  ['listMembers', () => supabaseRepository.listMembers('p1')],
  ['listProjects', () => supabaseRepository.listProjects('u1')],
  ['getProject', () => supabaseRepository.getProject('p1')],
];

describe.each(CALLS)('%s', (_name, call) => {
  it.each([
    ['a refusal', DENIED],
    ['a missing table', MISSING_TABLE],
    ['a constraint violation', CONSTRAINT],
    ['something it cannot place', UNPLACEABLE],
  ])('says nothing of the database when it hits %s', async (_label, error) => {
    plan = [{ data: null, error }];
    // One call, and its message read from the rejection itself. An earlier
    // version called twice — once to assert it rejected, once to read the
    // message — and the second call found the plan already consumed, resolved
    // instead, and left the assertion inspecting `undefined`. It passed
    // against the unfixed code, which is the only thing a leak test must not
    // do.
    const thrown = await call().then(
      () => null,
      (caught: Error) => caught.message,
    );
    expect(thrown, 'the call did not fail, so nothing was checked').not.toBeNull();
    assertClean(String(thrown));
  });
});

describe('a refused read', () => {
  it('tells the reader what they can actually do', async () => {
    plan = [{ data: null, error: DENIED }];
    const message = await supabaseRepository.listMembers('p1').catch((e: Error) => e.message);

    expect(message).toContain('Could not load members');
    expect(message).toContain('do not have permission');
    expect(message).toMatch(/administrator|sign in again/i);
  });

  it('has a sentence at all, which is the bug that caused the leak', () => {
    expect(classifyDatabaseError(DENIED)).toBe('not-authorized');
    expect(describeDatabaseError(DENIED)).not.toBe('');
  });
});

describe('nothing is lost', () => {
  it('logs the database\'s own words, where somebody reading logs looks', async () => {
    plan = [{ data: null, error: DENIED }];
    await supabaseRepository.listMembers('p1').catch(() => undefined);

    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('permission denied for table project_members'),
    );
    expect(logged.mock.calls[0][0]).toContain('42501');
  });

  it('points at the console when it has no sentence of its own', async () => {
    plan = [{ data: null, error: UNPLACEABLE }];
    const message = await supabaseRepository.listProjects('u1').catch((e: Error) => e.message);

    // Not silent, and not a guess at a cause either.
    expect(message).toContain('console');
    assertClean(String(message));
  });
});

describe('every failure this can place has something to say', () => {
  const EXAMPLES: Array<[DatabaseFailure, DatabaseError]> = [
    ['not-authorized', DENIED],
    ['session', { code: 'PGRST301', message: 'JWT expired' }],
    ['network', { code: '', message: 'TypeError: Failed to fetch' }],
    ['schema', MISSING_TABLE],
    ['conflict', CONSTRAINT],
    ['missing-reference', { code: '23503', message: 'violates foreign key constraint' }],
    ['invalid', { code: '23502', message: 'null value in column violates not-null' }],
  ];

  it.each(EXAMPLES)('%s', (expected, error) => {
    expect(classifyDatabaseError(error)).toBe(expected);
    const sentence = describeDatabaseError(error);
    expect(sentence.length, `${expected} has no sentence`).toBeGreaterThan(0);
    assertClean(sentence);
  });

  it('leaves only "unknown" without one, and that case says where to look', () => {
    expect(classifyDatabaseError(UNPLACEABLE)).toBe('unknown');
    expect(describeDatabaseError(UNPLACEABLE)).toBe('');
  });
});
