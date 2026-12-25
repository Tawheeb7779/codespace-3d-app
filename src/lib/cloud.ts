import type { SupabaseClient } from '@supabase/supabase-js';
import type { PostgrestClient } from '@supabase/postgrest-js';
import { isNeonConfigured, neonConfigDetail, neonDatabase, neonHost, neonSelected, neonToken } from '@/lib/neon';
import { functionUrl as supabaseFunctionUrl, isSupabaseConfigured, requireSupabase, supabase, supabaseConfigDetail, supabaseHost } from '@/lib/supabase';

/**
 * The shared backend, whichever one this deployment has.
 *
 * Everything outside sign-in asks here rather than naming a vendor. Neon when
 * it is configured, Supabase otherwise, and nothing at all in Local
 * Development Mode. When the move is finished the Supabase half goes, and only
 * this file and `lib/auth` change.
 *
 * Functions rather than constants, so a test can swap what is underneath.
 */
export type CloudKind = 'neon' | 'supabase';

export function cloudKind(): CloudKind | null {
  if (isNeonConfigured) return 'neon';
  return isSupabaseConfigured ? 'supabase' : null;
}

export const isCloudConfigured = (): boolean => cloudKind() !== null;

/** What to tell an operator whose deployment has no backend. */
export const cloudConfigDetail = (): string => (neonSelected ? neonConfigDetail : supabaseConfigDetail);

/** Host only: a full address can carry a key. */
export const cloudHost = (): string => (isNeonConfigured ? neonHost() : supabaseHost());

/** The part of a database client the application uses. */
export type Database = Pick<PostgrestClient, 'from' | 'rpc'>;

export function database(): Database | null {
  return isNeonConfigured ? neonDatabase : (supabase as Database | null);
}

export function requireDatabase(): Database {
  return neonDatabase ?? (requireSupabase() as unknown as Database);
}

/**
 * Live channels between browsers, or null.
 *
 * Neon has nothing that does this for tables with row level security, so on
 * Neon it is null and the interface says the feature is not there. Editing
 * alone, saving and comments do not need it.
 */
export function realtime(): SupabaseClient | null {
  return isNeonConfigured ? null : supabase;
}

/** The signed-in person's token, fresh enough to use now. Null when nobody is. */
export async function accessToken(): Promise<string | null> {
  if (isNeonConfigured) return neonToken();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** The token with the id it was issued to. */
export async function cloudSession(): Promise<{ access_token: string; user: { id: string } } | null> {
  if (!isNeonConfigured) return (await requireSupabase().auth.getSession()).data.session;
  const token = await neonToken();
  if (!token) return null;
  const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const { sub } = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '='))) as { sub: string };
  return { access_token: token, user: { id: sub } };
}

/** Where a server function answers, or null when there is no server. */
export function functionUrl(name: string): string | null {
  return isNeonConfigured ? `/api/${name}` : supabaseFunctionUrl(name);
}

/** Headers every call to a server function carries. */
export function functionHeaders(token?: string): Record<string, string> {
  return {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    // Supabase's gateway routes on the publishable key.
    ...(isNeonConfigured ? {} : { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '' }),
  };
}

/** Call a server function as the signed-in person. */
export async function invokeFunction<T>(name: string, body: unknown): Promise<T> {
  if (!isNeonConfigured) {
    const { data, error } = await requireSupabase().functions.invoke<T>(name, { body: body as Record<string, unknown> });
    if (error) throw error;
    return data as T;
  }
  const token = await neonToken();
  if (!token) throw new Error('Your ElvoCode session has expired. Sign in again.');
  const response = await fetch(`/api/${name}`, {
    method: 'POST',
    headers: { ...functionHeaders(token), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !answer) throw new Error(answer?.error ?? `The server answered ${response.status}.`);
  return answer;
}
