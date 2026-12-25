import { supabase } from '@/lib/supabase';
import type { AuthBackend } from '@/lib/auth/backend';
import type { AuthUser } from '@/types';

function toUser(user: {
  id: string;
  email?: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}): AuthUser {
  const meta = user.user_metadata ?? {};
  const provider = (user.app_metadata?.provider as string) ?? 'email';
  return {
    id: user.id,
    email: user.email ?? '',
    displayName:
      (meta.full_name as string) ||
      (meta.name as string) ||
      (meta.user_name as string) ||
      user.email?.split('@')[0] ||
      'Developer',
    avatarUrl: (meta.avatar_url as string) ?? null,
    provider: provider === 'google' || provider === 'github' ? provider : 'email',
  };
}

/** Read at every call: the binding is what the tests replace. */
function client() {
  if (!supabase) throw new Error('Supabase is not configured.');
  return supabase;
}

export const supabaseAuth: AuthBackend = {
  async restore() {
    const { data, error } = await client().auth.getSession();
    if (error) throw error;
    return data.session?.user ? toUser(data.session.user) : null;
  },

  watch(changed) {
    client().auth.onAuthStateChange((_event, session) => changed(session?.user ? toUser(session.user) : null));
  },

  async signUp(email, password, displayName) {
    const { data, error } = await client().auth.signUp({
      email,
      password,
      options: { data: { full_name: displayName } },
    });
    if (error) throw error;
    return data.user && data.session ? toUser(data.user) : null;
  },

  async signIn(email, password) {
    const { data, error } = await client().auth.signInWithPassword({ email, password });
    if (error) throw error;
    return toUser(data.user);
  },

  async startOAuth(provider) {
    const { error } = await client().auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${window.location.origin}/auth/callback` },
    });
    if (error) throw error;
  },

  async signOut() {
    const { error } = await client().auth.signOut();
    if (error) throw error;
  },
};
