/**
 * Telling apart the reasons comments cannot be read.
 *
 * The hosted database does not currently have `project_comments`: the
 * migration that creates it exists in `supabase/migrations/0011` and has not
 * been applied. Until it is, every read returns PostgREST's `PGRST205`, and
 * the panel showed that error's own words to the user —
 * "Could not find the table 'public.project_comments' in the schema cache" —
 * beside a Retry button that could never succeed.
 *
 * Two things were wrong with that, and they pull in opposite directions. The
 * message is the database's internals, which a person reading code review
 * comments has no use for and should not be shown. But collapsing every
 * failure into one friendly sentence is worse: a permission error, a dropped
 * network and an unprovisioned table need different reactions, and a panel
 * that says the same thing for all three teaches the reader to ignore it.
 *
 * So each failure is classified, and the classification decides what the
 * person is told, whether retrying is offered, and whether another request is
 * worth making at all. Nothing is swallowed: a fault this module cannot place
 * keeps its own kind and its raw text goes to the console for whoever is
 * debugging, rather than being presented as if comments were simply empty.
 *
 * **This is a fallback, not a fix.** The table is still missing in production.
 * Applying the migration is a database change, and nothing here does it or
 * pretends it has been done.
 */

/** Why comments could not be read or written. */
export type CommentsFaultKind =
  /** No shared backend at all — local development, or a build with no keys. */
  | 'unconfigured'
  /** The backend is reachable but the comments table is not provisioned. */
  | 'unavailable'
  /** The table is there and this person may not touch it. */
  | 'forbidden'
  /** The request never reached the database. */
  | 'offline'
  /** Something else. Reported as itself rather than guessed at. */
  | 'unknown';

export interface CommentsFault {
  kind: CommentsFaultKind;
  /** Shown to the person. Never contains database text. */
  message: string;
  /** The underlying text, for the console and for tests. Never rendered. */
  detail: string;
  /** Whether asking again could plausibly produce a different answer. */
  retryable: boolean;
}

/**
 * An error carrying its classification, so the store does not have to
 * re-derive it from a string that has already lost the code.
 */
export class CommentsUnavailable extends Error {
  readonly fault: CommentsFault;

  constructor(fault: CommentsFault) {
    super(fault.message);
    this.name = 'CommentsUnavailable';
    this.fault = fault;
  }
}

/**
 * PostgREST's code for a relation that is not in its schema cache.
 *
 * This is what a missing table actually produces through the REST API — not
 * PostgreSQL's own `42P01`, which only appears when the statement reaches the
 * server. Both are treated the same because both mean the same thing to a
 * reader, and which one arrives depends on where the request stopped.
 */
const MISSING_TABLE_CODES = new Set(['PGRST205', 'PGRST202', '42P01']);

/**
 * Permission, as opposed to absence.
 *
 * `42501` is PostgreSQL's insufficient-privilege, which is what a missing
 * `grant` produces; `PGRST301` is a rejected or expired JWT. Row-level
 * security denying a row is not an error at all — it returns no rows — so a
 * reader seeing nothing and a reader being refused are genuinely different
 * cases and only the second one lands here.
 */
const FORBIDDEN_CODES = new Set(['42501', 'PGRST301', '401', '403']);

/** A request that never arrived. */
const OFFLINE_PATTERN = /failed to fetch|network\s?error|load failed|ERR_(NAME|CONNECTION|INTERNET)/i;

interface MaybePostgrestError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
  status?: number | null;
}

const UNAVAILABLE_MESSAGE =
  "Comments are temporarily unavailable because this workspace's comments service is not configured yet. Your project and other workspace features remain available.";

/**
 * Place a PostgREST error, or anything else that came back instead of data.
 *
 * `code` is trusted first because it is the only part of a PostgREST error
 * that is stable; the message is matched only when there is no code to go on,
 * which is the shape a network failure arrives in.
 */
export function classifyCommentsError(error: unknown): CommentsFault {
  // Already placed. The store classifies what the library layer threw, so
  // without this every fault would arrive here a second time with its code
  // replaced by its own kind and come out `unknown` — which is exactly the
  // path a missing table takes, and it would have undone the whole fix.
  if (error instanceof CommentsUnavailable) return error.fault;

  const raw = asError(error);
  const detail = [raw.code, raw.message, raw.details].filter(Boolean).join(' · ') || 'no detail';
  const code = String(raw.code ?? '').trim();
  const status = raw.status == null ? '' : String(raw.status);

  if (MISSING_TABLE_CODES.has(code)) {
    return { kind: 'unavailable', message: UNAVAILABLE_MESSAGE, detail, retryable: false };
  }

  if (FORBIDDEN_CODES.has(code) || FORBIDDEN_CODES.has(status)) {
    return {
      kind: 'forbidden',
      message:
        'You do not have access to the comments on this project. Ask a project administrator, or sign in again if your session has expired.',
      detail,
      retryable: true,
    };
  }

  if (!code && OFFLINE_PATTERN.test(String(raw.message ?? ''))) {
    return {
      kind: 'offline',
      message: 'Comments could not be reached. Check your connection and try again.',
      detail,
      retryable: true,
    };
  }

  // Deliberately not folded into one of the above. An unplaced failure is a
  // real failure, and saying so — while keeping its text out of the panel and
  // in the console — is the honest handling.
  return {
    kind: 'unknown',
    message: 'Comments could not be loaded. The details are in the browser console.',
    detail,
    retryable: true,
  };
}

/** The fault for a deployment with no shared backend. */
export function unconfiguredFault(): CommentsFault {
  return {
    kind: 'unconfigured',
    message:
      'Comments need a shared backend. In local development mode this workspace is yours alone.',
    detail: 'no Supabase client',
    retryable: false,
  };
}

function asError(error: unknown): MaybePostgrestError {
  if (error && typeof error === 'object') {
    const candidate = error as MaybePostgrestError & { error?: MaybePostgrestError };
    // supabase-js returns `{ data, error }`; a caller may hand either along.
    if (candidate.error && typeof candidate.error === 'object') return candidate.error;
    return candidate;
  }
  return { message: typeof error === 'string' ? error : String(error ?? '') };
}

/**
 * Wrap whatever came back so the classification travels with it.
 *
 * The previous code did `throw new Error(error.message)`, which threw the
 * code away at the first opportunity and left the store with nothing but a
 * sentence to pattern-match on.
 */
export function commentsError(error: unknown): CommentsUnavailable {
  const fault = classifyCommentsError(error);
  if (fault.kind === 'unknown' || fault.kind === 'offline') {
    // Not hidden: an unplaced database failure belongs somewhere a developer
    // will see it, since it is deliberately kept out of the panel.
    console.error('[comments]', fault.detail);
  }
  return new CommentsUnavailable(fault);
}
