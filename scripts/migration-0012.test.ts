import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * What 0012 may and may not do, read from the file itself.
 *
 * The SQL suites prove the end state on a database built from the chain. These
 * prove properties of the migration text that a built database cannot show:
 * that it never touches `auth.users` beyond replacing a function the existing
 * trigger calls, and that no failure in the signup path is thrown away.
 */
const MIGRATION = 'supabase/migrations/0012_invitation_identity.sql';

/** The executable SQL, with every comment removed. */
function code(): string {
  return readFileSync(MIGRATION, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '');
}

/** The body of `handle_new_user`, between its dollar quotes. */
function handleNewUser(): string {
  const source = code();
  const start = source.indexOf('create or replace function public.handle_new_user()');
  expect(start, 'handle_new_user is defined').toBeGreaterThan(-1);
  const open = source.indexOf('$$', start);
  const close = source.indexOf('$$', open + 2);
  return source.slice(open + 2, close);
}

describe('0012 and the auth trigger', () => {
  it('does not drop or recreate any trigger', () => {
    expect(code()).not.toMatch(/\bdrop\s+trigger\b/i);
    expect(code()).not.toMatch(/\bcreate\s+(or\s+replace\s+)?trigger\b/i);
  });

  it('does not alter auth.users or anything else in the auth schema', () => {
    expect(code()).not.toMatch(/\balter\s+table\s+(if\s+exists\s+)?auth\./i);
    expect(code()).not.toMatch(/\bon\s+auth\.users\b/i);
  });

  it('changes no ownership', () => {
    expect(code()).not.toMatch(/\bowner\s+to\b/i);
  });
});

describe('0012 handle_new_user', () => {
  it('keeps SECURITY DEFINER with a pinned search_path', () => {
    const source = code();
    const header = source.slice(
      source.indexOf('create or replace function public.handle_new_user()'),
      source.indexOf('$$', source.indexOf('create or replace function public.handle_new_user()')),
    );
    expect(header).toMatch(/security\s+definer/i);
    expect(header).toMatch(/set\s+search_path\s*=\s*public,\s*pg_temp/i);
  });

  it('never inserts a profile without a username', () => {
    const inserts = [...handleNewUser().matchAll(/insert\s+into\s+public\.profiles\s*\(([^)]*)\)/gi)];
    expect(inserts.length).toBeGreaterThanOrEqual(2);
    for (const [, columns] of inserts) {
      expect(columns.split(',').map((column) => column.trim())).toContain('username');
    }
  });

  it('never writes an address into profiles', () => {
    for (const [, columns] of handleNewUser().matchAll(/insert\s+into\s+public\.profiles\s*\(([^)]*)\)/gi)) {
      expect(columns).not.toMatch(/\bemail\b/i);
    }
  });

  it('does not silently swallow a failure', () => {
    expect(handleNewUser()).not.toMatch(/when\s+others\s+then\s+null/i);
  });

  it('logs every caught failure with its SQLSTATE, constraint and column, and nothing else', () => {
    const body = handleNewUser();
    const handlers = body.match(/when\s+others\s+then/gi) ?? [];
    const warnings =
      body.match(/raise\s+warning\s+'[^']*\(SQLSTATE %, constraint %, column %\)[^']*'/gi) ?? [];
    expect(handlers.length).toBe(2);
    expect(warnings.length).toBe(handlers.length);
  });

  it('reads each handler its own diagnostics: SQLSTATE, constraint and column only', () => {
    const blocks = handleNewUser().split(/when\s+others\s+then/i).slice(1);
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      const diagnostics = block.match(/get\s+stacked\s+diagnostics([\s\S]*?);/i);
      expect(diagnostics, 'each handler reads its own diagnostics').not.toBeNull();
      const items = [...diagnostics![1].matchAll(/=\s*([a-z_]+)/gi)].map((m) => m[1].toLowerCase());
      expect(items.sort()).toEqual(['column_name', 'constraint_name', 'returned_sqlstate']);
    }
  });

  it('never reads or prints a message, DETAIL, HINT or CONTEXT', () => {
    const body = handleNewUser();
    expect(body).not.toMatch(/\bmessage_text\b/i);
    expect(body).not.toMatch(/\bpg_exception_(detail|hint|context)\b/i);
    expect(body).not.toMatch(/\bsqlerrm\b/i);
  });

  it('never re-raises the original error', () => {
    expect(handleNewUser()).not.toMatch(/\braise\s*;/i);
  });

  it('refuses a signup it cannot give a profile with its own P0001', () => {
    const body = handleNewUser();
    const fallback = body.slice(body.lastIndexOf('when others then'));
    expect(fallback).toMatch(/raise\s+exception\s+'handle_new_user: no profile could be created for account %'/i);
    expect(fallback).toMatch(/errcode\s*=\s*'P0001'/i);
  });

  it('tries the 12-character fallback, then the 30-character one', () => {
    const body = handleNewUser();
    expect(body).toMatch(/'developer_'\s*\|\|\s*left\(replace\(new\.id::text, '-', ''\), 12\)/);
    expect(body).toMatch(/'developer_'\s*\|\|\s*left\(replace\(new\.id::text, '-', ''\), 30\)/);
    const short = body.indexOf('values (new.id, fallback_short,');
    const long = body.indexOf('values (new.id, fallback_long,');
    expect(short, 'the 12-character fallback is inserted').toBeGreaterThan(-1);
    expect(long, 'the 30-character fallback is inserted').toBeGreaterThan(-1);
    expect(short, 'and the 12-character one is tried first').toBeLessThan(long);
  });
});
