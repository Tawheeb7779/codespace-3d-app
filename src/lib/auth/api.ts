/**
 * Better Auth's endpoints, as this app uses them.
 *
 * The session is an HttpOnly cookie on this site's own origin. Nothing here
 * can read it, and nothing here stores it.
 */
const BASE = '/api/auth';

export class AuthRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'AuthRequestError';
  }
}

/** What to say for the answers whose own wording does not help. */
const WORDING: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'That email and password do not match an account.',
  EMAIL_NOT_VERIFIED: 'Confirm your email address first. We sent you a link when you signed up.',
  INVALID_TOKEN: 'That link has expired or was already used. Ask for a new one.',
  TOKEN_EXPIRED: 'That link has expired or was already used. Ask for a new one.',
  PROVIDER_NOT_FOUND: 'That way of signing in is not set up on this site yet.',
  AUTH_NOT_CONFIGURED: 'Sign-in is not available on this deployment.',
};

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let answer: unknown;
  try {
    answer = text ? JSON.parse(text) : null;
  } catch {
    // The site's own HTML instead of the auth server: a missing rewrite.
    throw new AuthRequestError('The sign-in service gave an answer that could not be read.', response.status, 'NOT_JSON');
  }
  if (response.ok) return answer as T;
  const { code = '', message } = (answer ?? {}) as { code?: string; message?: string };
  if (response.status === 429) {
    throw new AuthRequestError('Too many attempts. Wait a minute, then try again.', 429, 'RATE_LIMITED');
  }
  throw new AuthRequestError(
    WORDING[code] ?? message ?? 'Sign-in failed. Try again in a moment.',
    response.status,
    code,
  );
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
  emailVerified: boolean;
}

export const getSession = () => call<{ user: SessionUser } | null>('/get-session').then((answer) => answer?.user ?? null);

/** Which ways this account can sign in, e.g. `['google', 'credential']`. */
export const listProviders = () =>
  call<Array<{ providerId: string }>>('/list-accounts').then((rows) => rows.map((row) => row.providerId));

/** Null when nobody is signed in. Any other failure is a failure. */
export async function fetchToken(): Promise<string | null> {
  try {
    return (await call<{ token?: string } | null>('/token'))?.token ?? null;
  } catch (error) {
    if (error instanceof AuthRequestError && error.status === 401) return null;
    throw error;
  }
}

export const signUpEmail = (input: { email: string; password: string; name: string; callbackURL: string }) =>
  call<{ token: string | null; user: SessionUser }>('/sign-up/email', input);

export const signInEmail = (input: { email: string; password: string }) =>
  call<{ user: SessionUser }>('/sign-in/email', input);

export const startSocial = (input: { provider: string; callbackURL: string; errorCallbackURL: string }) =>
  call<{ url: string }>('/sign-in/social', input);

export const endSession = () => call<unknown>('/sign-out', {});

export const sendVerification = (email: string, callbackURL: string) =>
  call<unknown>('/send-verification-email', { email, callbackURL });

export const requestReset = (email: string, redirectTo: string) =>
  call<unknown>('/request-password-reset', { email, redirectTo });

export const resetPassword = (token: string, newPassword: string) =>
  call<unknown>('/reset-password', { token, newPassword });
