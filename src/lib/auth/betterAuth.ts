import * as api from '@/lib/auth/api';
import type { AuthBackend } from '@/lib/auth/backend';
import { forgetToken } from '@/lib/neon';
import type { AuthUser } from '@/types';

const CALLBACK = '/auth/callback';

/** The least time between two checks when somebody flicks between tabs. */
const RECHECK_MS = 30_000;

/** Tells this site's other tabs that somebody signed in or out here. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('elvocode-session');

function toUser(user: api.SessionUser, providers: string[] = []): AuthUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.name || user.email.split('@')[0] || 'Developer',
    avatarUrl: user.image ?? null,
    provider: providers.includes('google') ? 'google' : providers.includes('github') ? 'github' : 'email',
  };
}

async function load(): Promise<AuthUser | null> {
  const user = await api.getSession();
  if (!user) {
    forgetToken();
    return null;
  }
  // Only a label in Settings, so not knowing it must not keep anybody out.
  return toUser(user, await api.listProviders().catch(() => []));
}

const announce = () => {
  forgetToken();
  channel?.postMessage('changed');
};

export const betterAuth: AuthBackend = {
  restore: load,

  /*
   * The session is a cookie, so no event says when it ends: it is asked about
   * again when this tab comes back into view, and when another tab says so.
   */
  watch(changed) {
    let last = Date.now();
    const check = () => {
      last = Date.now();
      // Not being able to ask is not the same as being signed out.
      load().then(changed, () => undefined);
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - last > RECHECK_MS) check();
    });
    channel?.addEventListener('message', () => {
      forgetToken();
      check();
    });
  },

  async signUp(email, password, displayName) {
    const { token, user } = await api.signUpEmail({ email, password, name: displayName, callbackURL: CALLBACK });
    if (!token) return null;
    announce();
    return toUser(user);
  },

  async signIn(email, password) {
    const { user } = await api.signInEmail({ email, password });
    announce();
    return toUser(user);
  },

  async startOAuth(provider) {
    const { url } = await api.startSocial({ provider, callbackURL: CALLBACK, errorCallbackURL: CALLBACK });
    window.location.assign(url);
  },

  async signOut() {
    await api.endSession();
    announce();
  },

  recovery: {
    resendConfirmation: async (email) => void (await api.sendVerification(email, CALLBACK)),
    requestReset: async (email) => void (await api.requestReset(email, '/reset-password')),
    resetPassword: async (token, password) => void (await api.resetPassword(token, password)),
  },
};
