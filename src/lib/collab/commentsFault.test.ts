import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommentsUnavailable,
  classifyCommentsError,
  commentsError,
  unconfiguredFault,
} from '@/lib/collab/commentsFault';

/**
 * Telling the reasons comments fail apart from one another.
 *
 * The production failure this was written for is a missing table: the
 * migration that creates `project_comments` has not been applied, so every
 * read comes back `PGRST205`. The panel used to render that error's own words.
 *
 * The risk in fixing it is over-correcting — catching everything and calling
 * it "unavailable", which would hide a revoked grant, an expired session and a
 * dropped network behind a sentence that says the service is not configured.
 * So the cases are pinned separately here, and the catch-all is pinned too: an
 * unplaced failure must stay `unknown` rather than be absorbed.
 */

afterEach(() => vi.restoreAllMocks());

/** What supabase-js hands back for a table PostgREST cannot see. */
const missingTable = {
  code: 'PGRST205',
  details: null,
  hint: null,
  message: "Could not find the table 'public.project_comments' in the schema cache",
};

describe('a missing table', () => {
  it('is recognised by its PostgREST code', () => {
    expect(classifyCommentsError(missingTable).kind).toBe('unavailable');
  });

  it('is also recognised by PostgreSQL\'s own undefined-table code', () => {
    // Which of the two arrives depends on where the request stopped; both
    // mean the same thing to somebody reading comments.
    expect(classifyCommentsError({ code: '42P01', message: 'relation does not exist' }).kind).toBe(
      'unavailable',
    );
  });

  it('is not offered a retry, because another request cannot create a table', () => {
    expect(classifyCommentsError(missingTable).retryable).toBe(false);
  });

  it('says the rest of the workspace still works', () => {
    const { message } = classifyCommentsError(missingTable);
    expect(message).toContain('temporarily unavailable');
    expect(message).toContain('remain available');
  });

  it('keeps the database\'s own words out of what the person is shown', () => {
    const fault = classifyCommentsError(missingTable);
    expect(fault.message).not.toContain('schema cache');
    expect(fault.message).not.toContain('public.project_comments');
    expect(fault.message).not.toContain('PGRST205');
    // Not discarded, though: the raw text is kept for the console.
    expect(fault.detail).toContain('PGRST205');
    expect(fault.detail).toContain('schema cache');
  });
});

describe('being refused', () => {
  it('is a different kind from a missing table', () => {
    // The live database answers an unauthenticated read with exactly this.
    const fault = classifyCommentsError({
      code: '42501',
      message: 'permission denied for table project_comments',
    });
    expect(fault.kind).toBe('forbidden');
    expect(fault.kind).not.toBe('unavailable');
  });

  it('covers a rejected session as well as a missing grant', () => {
    expect(classifyCommentsError({ code: 'PGRST301', message: 'JWT expired' }).kind).toBe(
      'forbidden',
    );
  });

  it('is recognised from an HTTP status when there is no code', () => {
    expect(classifyCommentsError({ status: 403, message: 'Forbidden' }).kind).toBe('forbidden');
  });

  it('is retryable, because signing in again changes the answer', () => {
    expect(classifyCommentsError({ code: '42501', message: 'denied' }).retryable).toBe(true);
  });

  it('does not name the table in what the person is shown', () => {
    const fault = classifyCommentsError({ code: '42501', message: 'permission denied for table project_comments' });
    expect(fault.message).not.toContain('project_comments');
    expect(fault.message).toMatch(/do not have access/i);
  });
});

describe('a request that never arrived', () => {
  it('is reported as a connection problem', () => {
    const fault = classifyCommentsError({ message: 'TypeError: Failed to fetch', code: '' });
    expect(fault.kind).toBe('offline');
    expect(fault.retryable).toBe(true);
    expect(fault.message).toMatch(/connection/i);
  });

  it('is recognised from a thrown TypeError as well as a returned error', () => {
    expect(classifyCommentsError(new TypeError('Failed to fetch')).kind).toBe('offline');
  });

  it('is not confused with a database error that happens to mention the network', () => {
    // A code means the request reached PostgREST, so it was not offline.
    expect(
      classifyCommentsError({ code: 'PGRST205', message: 'failed to fetch relation' }).kind,
    ).toBe('unavailable');
  });
});

describe('anything else', () => {
  it('stays unknown rather than being absorbed into a friendlier case', () => {
    const fault = classifyCommentsError({ code: '23505', message: 'duplicate key value' });
    expect(fault.kind).toBe('unknown');
    expect(fault.retryable).toBe(true);
  });

  it('is not hidden: the raw text is kept and logged', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = commentsError({ code: '23505', message: 'duplicate key value' });
    expect(error).toBeInstanceOf(CommentsUnavailable);
    expect(error.fault.detail).toContain('duplicate key value');
    expect(logged).toHaveBeenCalledWith('[comments]', expect.stringContaining('23505'));
  });

  it('does not log the two faults that are expected and already explained', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    commentsError(missingTable);
    commentsError({ code: '42501', message: 'denied' });
    expect(logged).not.toHaveBeenCalled();
  });

  it('points the person at the console rather than at a SQL string', () => {
    const fault = classifyCommentsError({ code: '23505', message: 'duplicate key value violates unique constraint "x"' });
    expect(fault.message).not.toContain('duplicate key');
    expect(fault.message).toContain('console');
  });
});

describe('the shapes an error can arrive in', () => {
  it('reads supabase-js\'s own `{ data, error }` envelope', () => {
    expect(classifyCommentsError({ data: null, error: missingTable }).kind).toBe('unavailable');
  });

  it('survives a string, a null and an undefined', () => {
    expect(classifyCommentsError('something went wrong').kind).toBe('unknown');
    expect(classifyCommentsError(null).kind).toBe('unknown');
    expect(classifyCommentsError(undefined).kind).toBe('unknown');
  });

  it('keeps its classification when a classified error is classified again', () => {
    // The store receives what the library layer threw; re-reading it must not
    // turn a placed fault back into an unplaced one.
    const once = commentsError(missingTable);
    expect(classifyCommentsError(once).kind).toBe('unavailable');
  });

  it('carries the message on the Error itself, so a plain catch still reads well', () => {
    const error = commentsError(missingTable);
    expect(error.message).toBe(error.fault.message);
    expect(error.name).toBe('CommentsUnavailable');
  });
});

describe('a deployment with no shared backend', () => {
  it('is its own kind, and not an error', () => {
    const fault = unconfiguredFault();
    expect(fault.kind).toBe('unconfigured');
    expect(fault.retryable).toBe(false);
    expect(fault.message).toMatch(/local development/i);
  });
});
