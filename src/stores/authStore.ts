import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import { isNeonConfigured } from '@/lib/neon';
import { isCloudConfigured } from '@/lib/cloud';
import { betterAuth } from '@/lib/auth/betterAuth';
import { supabaseAuth } from '@/lib/auth/supabaseAuth';
import type { AuthBackend } from '@/lib/auth/backend';
import { idbGet, idbSet, idbDelete } from '@/lib/idb';
import { errorMessage, uid } from '@/lib/utils';
import type { AuthUser } from '@/types';

/**
 * Authentication.
 *
 * With a shared backend configured this wraps its accounts: Better Auth on Neon,
 * or Supabase Auth (email/password plus Google and GitHub). Without one the app runs in Local Development Mode: a
 * local-only account is created on demand and everything persists to IndexedDB.
 * The mode is surfaced in the UI so nobody mistakes local data for cloud data.
 */

/** Whoever holds the accounts here, or null in Local Development Mode. */
export function authBackend(): AuthBackend | null {
  if (isNeonConfigured) return betterAuth;
  return supabase ? supabaseAuth : null;
}

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

/**
 * The host Supabase Auth is configured to talk to.
 *
 * Host only, the same rule the model provider follows: a full URL can carry a
 * key in a query string, and nothing here should ever put one in front of a
 * user. The host itself is in every request the browser already makes.
 */
function authHost(): string {
  if (isNeonConfigured) return window.location.host;
  try {
    return new URL(String(import.meta.env.VITE_SUPABASE_URL)).host;
  } catch {
    return 'the configured Supabase project';
  }
}

/**
 * Did this fail before Supabase could answer at all?
 *
 * `fetch` rejects with a `TypeError` when the request never completes — DNS,
 * TLS, a blocked network, a project that is paused or misaddressed. The wording
 * differs per engine, and supabase-js additionally wraps some of them, so both
 * shapes are recognised. A `TypeError` that is *not* one of these is a real
 * programming fault and must keep its own message rather than being dressed up
 * as a connectivity problem.
 */
function isUnreachable(error: unknown): boolean {
  const shape = error as { name?: string; status?: number } | null;
  if (shape?.name === 'AuthRetryableFetchError' || shape?.status === 0) return true;
  return (
    error instanceof TypeError &&
    /failed to fetch|fetch failed|networkerror|load failed|network connection/i.test(error.message)
  );
}

/**
 * The message the user sees when authentication fails.
 *
 * Every other failure — a wrong password, an unconfirmed address, a rate limit
 * — already arrives from Supabase in words a person can act on, and is passed
 * through untouched. Only the unreachable case is rewritten, because the raw
 * text for it is "Failed to fetch", which tells a customer nothing and reads
 * like a rejected password.
 */
export function authErrorMessage(error: unknown): string {
  if (!isUnreachable(error)) return errorMessage(error);
  return (
    `Could not reach the authentication service at ${authHost()}. ` +
    (isNeonConfigured
      ? 'Check your network connection, then try again.'
      : 'Check your network connection, and the Supabase URL this deployment points at.')
  );
}

interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  error: string | null;
  /** The last sign-in was refused only because the address is unconfirmed. */
  unconfirmed: string | null;
  /** True when running without a shared backend. */
  localMode: boolean;
  busy: boolean;
  initialize: () => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithOAuth: (provider: 'google' | 'github') => Promise<void>;
  signInLocally: (displayName?: string) => Promise<void>;
  signOut: () => Promise<void>;
  clearError: () => void;
}

/** The persisted local account. Survives sign-out so projects keep their owner. */
const LOCAL_ACCOUNT_KEY = 'local-account';
/** Whether that account currently has an active session. */
const LOCAL_SESSION_KEY = 'local-session';

/**
 * Leave the single-page app and load `path` fresh.
 *
 * Used when the account changes. Every other store — projects, workspaces,
 * editor tabs, version history, the GitHub connection — is scoped to whoever
 * was signed in, and a client-side navigation keeps all of it in memory for
 * the next person. A real load is the only way to be sure none of it survives.
 */
export function reloadInto(path: string): void {
  if (typeof window === 'undefined') return;
  window.location.assign(path);
}

function validate(email: string, password: string): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Enter a valid email address.';
  if (password.length < 8) return 'Password must be at least 8 characters.';
  return null;
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  status: 'loading',
  user: null,
  error: null,
  unconfirmed: null,
  localMode: !isCloudConfigured(),
  busy: false,

  async initialize() {
    // Restoring a session is asynchronous. If the user signs in while it is in
    // flight, a late result must not overwrite the newer, real session.
    const stillRestoring = () => get().status === 'loading';

    const backend = authBackend();
    if (!backend) {
      const active = await idbGet<boolean>('kv', LOCAL_SESSION_KEY);
      const account = active ? await idbGet<AuthUser>('kv', LOCAL_ACCOUNT_KEY) : null;
      if (!stillRestoring()) return;
      set({
        user: account ?? null,
        status: account ? 'authenticated' : 'anonymous',
        localMode: true,
      });
      return;
    }
    try {
      const user = await backend.restore();
      if (stillRestoring()) set({ user, status: user ? 'authenticated' : 'anonymous' });
      backend.watch((next) => {
        const previous = get().user;
        set({ user: next, status: next ? 'authenticated' : 'anonymous' });
        // A different person now holds this tab. Projects, workspaces, open
        // tabs, git state and the GitHub connection all belong to the account
        // that left, so start the next one from a clean process rather than
        // hoping every store remembered to clear itself.
        if (next && previous && next.id !== previous.id) reloadInto('/dashboard');
      });
    } catch (error) {
      if (stillRestoring()) set({ status: 'anonymous', error: authErrorMessage(error) });
    }
  },

  async signUp(email, password, displayName) {
    const invalid = validate(email, password);
    if (invalid) {
      set({ error: invalid });
      throw new Error(invalid);
    }
    const backend = authBackend();
    if (!backend) {
      await get().signInLocally(displayName || email.split('@')[0]);
      return;
    }
    set({ busy: true, error: null });
    try {
      const user = await backend.signUp(
        email.trim(),
        password,
        displayName.trim() || email.split('@')[0],
      );
      if (user) set({ user, status: 'authenticated' });
      else set({ error: 'Check your inbox to confirm this address, then sign in.' });
    } catch (error) {
      set({ error: authErrorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  async signIn(email, password) {
    const invalid = validate(email, password);
    if (invalid) {
      set({ error: invalid });
      throw new Error(invalid);
    }
    const backend = authBackend();
    if (!backend) {
      await get().signInLocally(email.split('@')[0]);
      return;
    }
    set({ busy: true, error: null, unconfirmed: null });
    try {
      const user = await backend.signIn(email.trim(), password);
      set({ user, status: 'authenticated' });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'EMAIL_NOT_VERIFIED') set({ unconfirmed: email.trim() });
      set({ error: authErrorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  async signInWithOAuth(provider) {
    const backend = authBackend();
    if (!backend) {
      const message = 'Signing in with a provider needs a shared backend. Continue in Local Development Mode.';
      set({ error: message });
      throw new Error(message);
    }
    set({ busy: true, error: null });
    try {
      await backend.startOAuth(provider);
      // The browser navigates away; state is restored by initialize() on return.
    } catch (error) {
      set({ error: authErrorMessage(error), busy: false });
      throw error;
    }
  },

  async signInLocally(displayName) {
    set({ busy: true, error: null });
    try {
      const existing = await idbGet<AuthUser>('kv', LOCAL_ACCOUNT_KEY);
      const user: AuthUser = existing ?? {
        id: uid('local-user'),
        email: 'you@localhost',
        displayName: displayName?.trim() || 'Local Developer',
        avatarUrl: null,
        provider: 'local',
      };
      if (displayName?.trim()) user.displayName = displayName.trim();
      await idbSet('kv', LOCAL_ACCOUNT_KEY, user);
      await idbSet('kv', LOCAL_SESSION_KEY, true);
      set({ user, status: 'authenticated', localMode: true });
    } catch (error) {
      set({ error: authErrorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  async signOut() {
    const { user } = get();
    set({ busy: true });
    try {
      if (user?.provider === 'local') {
        // Keep the account record so its projects keep an owner; end the session only.
        await idbDelete('kv', LOCAL_SESSION_KEY);
      } else {
        await authBackend()?.signOut();
      }
      set({ user: null, status: 'anonymous', error: null });
    } catch (error) {
      set({ error: authErrorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  clearError: () => set({ error: null, unconfirmed: null }),
}));
