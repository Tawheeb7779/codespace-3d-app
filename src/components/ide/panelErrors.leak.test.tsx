import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorState } from '@/components/ui/Primitives';

/**
 * The display half of the leak.
 *
 * `src/lib/repo/errorLeak.test.ts` proves the repository no longer builds a
 * message containing the database's own words — seventeen of its assertions
 * fail against the unfixed code. This file covers what happens to that message
 * afterwards: it is rendered, unchanged, by `ErrorState`, in five places.
 *
 * The messages are not written by hand here. They are the ones the real
 * repository produces from the real PostgREST shapes, so if the wording at the
 * source changes this follows it instead of pinning a copy that goes stale.
 */

vi.mock('@/lib/supabase', () => ({
  requireSupabase: () => client,
  supabaseHost: () => 'example-project.supabase.co',
  isSupabaseConfigured: () => true,
}));

const { supabaseRepository } = await import('@/lib/repo/supabaseRepository');

type Result = { data: unknown; error: unknown };
let plan: Result[] = [];
const next = (): Result => plan.shift() ?? { data: [], error: null };

const client = {
  from() {
    const builder: Record<string, unknown> = {};
    for (const name of ['select', 'insert', 'update', 'delete', 'eq', 'in', 'order', 'limit']) {
      builder[name] = () => builder;
    }
    builder.maybeSingle = () => Promise.resolve(next());
    builder.single = () => Promise.resolve(next());
    builder.then = (resolve: (value: Result) => unknown) => Promise.resolve(next()).then(resolve);
    return builder;
  },
};

const DENIED = {
  code: '42501',
  details: undefined,
  hint: 'Grant the required privileges to the current role with: GRANT SELECT ON public.project_members TO anon;',
  message: 'permission denied for table project_members',
};
const MISSING_TABLE = {
  code: 'PGRST205',
  details: undefined,
  hint: undefined,
  message: "Could not find the table 'public.project_members' in the schema cache",
};
const UNPLACEABLE = { code: 'XX000', message: 'internal error: tuple concurrently updated' };

const LEAKS = [
  'permission denied',
  'schema cache',
  'project_members',
  'grant select',
  'to anon',
  'pgrst',
  '42501',
  'xx000',
  'tuple concurrently',
];

/** The message a store would hold after this database error. */
const messageFor = async (error: unknown): Promise<string> => {
  plan = [{ data: null, error }];
  const caught = await supabaseRepository
    .listMembers('p1')
    .then(() => null, (failure: Error) => failure.message);
  expect(caught, 'the repository did not fail').not.toBeNull();
  return String(caught);
};

beforeEach(() => {
  plan = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('what a panel renders for a database failure', () => {
  it.each([
    ['a refusal', DENIED],
    ['a missing table', MISSING_TABLE],
    ['something it cannot place', UNPLACEABLE],
  ])('%s puts nothing from the database on the screen', async (_label, error) => {
    render(<ErrorState title="Could not load members" detail={await messageFor(error)} />);

    const shown = (document.body.textContent ?? '').toLowerCase();
    for (const leak of LEAKS) {
      expect(shown, `leaked "${leak}"`).not.toContain(leak.toLowerCase());
    }
  });

  it('shows a refusal as something the reader can act on', async () => {
    render(<ErrorState title="Could not load members" detail={await messageFor(DENIED)} />);

    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('Could not load members');
    expect(alert).toMatch(/do not have permission/i);
    expect(alert).toMatch(/administrator|sign in again/i);
  });

  it('points a missing table at the migrations, not at the table', async () => {
    render(<ErrorState title="Could not load members" detail={await messageFor(MISSING_TABLE)} />);

    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toMatch(/migrations/i);
    expect(alert.toLowerCase()).not.toContain('schema cache');
  });

  it('says where to look when it has no sentence of its own', async () => {
    render(<ErrorState title="Could not load members" detail={await messageFor(UNPLACEABLE)} />);

    expect(screen.getByRole('alert').textContent).toMatch(/console/i);
  });

  it('sets the detail as prose, since that is what every caller now passes', async () => {
    render(<ErrorState title="Could not load members" detail={await messageFor(DENIED)} />);

    const detail = screen.getByRole('alert').querySelector('p:nth-of-type(2)');
    // It used to be monospaced, which was honest when the string was a log
    // line and wrong now that it is a sentence written for the reader.
    expect(detail?.className ?? '').not.toContain('font-mono');
  });
});

/**
 * The guard. Every panel named in the leak report renders a store's `error`,
 * which the repository now writes safely. One that reached around the store
 * for a caught error instead would be a new leak that no behavioural test here
 * would notice.
 */
describe('no panel renders a caught error directly', () => {
  const PANELS = [
    'src/components/ide/MembersPanel.tsx',
    'src/components/ide/ActivityPanel.tsx',
    'src/components/ide/WorkspaceGitPanel.tsx',
    'src/routes/DashboardPage.tsx',
    'src/routes/WorkspacePage.tsx',
  ];

  it.each(PANELS)('%s', (file) => {
    const source = readFileSync(file, 'utf8');
    const offenders = [...source.matchAll(/detail=\{[^}]*errorMessage\(/g)].map((m) => m[0]);
    expect(offenders).toEqual([]);
  });
});
