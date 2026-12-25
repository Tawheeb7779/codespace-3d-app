import { PostgrestClient } from '@supabase/postgrest-js';
import { fetchToken } from '@/lib/auth/api';

/**
 * The Neon backend: Better Auth on this site's own origin, and the project
 * database through Neon's Data API.
 *
 * One public setting chooses it, `VITE_NEON_DATA_API_URL`. When it is set the
 * Supabase settings are ignored, so a deployment is on one backend or the
 * other and never writes to both. `PostgrestClient` is the client for
 * PostgREST, the protocol the Data API speaks; it holds no Supabase address.
 */

export interface NeonConfig {
  /** Somebody asked for this backend, whether or not the address is usable. */
  selected: boolean;
  ok: boolean;
  dataApiUrl: string;
  detail: string;
}

/** Pure, so each branch can be tested. */
export function resolveNeonConfig(raw: string | undefined): NeonConfig {
  const value = raw?.trim() ?? '';
  if (!value) return { selected: false, ok: false, dataApiUrl: '', detail: 'VITE_NEON_DATA_API_URL is not set.' };
  const refuse = (detail: string): NeonConfig => ({ selected: true, ok: false, dataApiUrl: '', detail });
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // A connection string pasted here would ship its password to every
    // visitor, so the value is never repeated.
    return refuse('VITE_NEON_DATA_API_URL is not a valid URL.');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return refuse('VITE_NEON_DATA_API_URL must use https (or http on localhost). It is not the database connection string.');
  }
  if (url.username || url.password) return refuse('VITE_NEON_DATA_API_URL must not contain credentials.');
  return { selected: true, ok: true, dataApiUrl: url.href.replace(/\/+$/, ''), detail: 'Neon is configured.' };
}

const config = resolveNeonConfig(import.meta.env.VITE_NEON_DATA_API_URL);
if (config.selected && !config.ok) {
  console.error(`[elvocode] ${config.detail} Falling back to Local Development Mode.`);
}

export const neonSelected = config.selected;
export const isNeonConfigured = config.ok;
export const neonConfigDetail = config.detail;

export function neonHost(): string {
  return config.ok ? new URL(config.dataApiUrl).host : 'the configured Neon project';
}

/** Ask for a new token this long before the old one lapses. */
const MARGIN_MS = 60_000;

let held: { token: string; until: number } | null = null;
let asking: Promise<string | null> | null = null;

/** Lifetime rather than expiry, so a wrong clock on this machine changes nothing. */
function lifetimeMs(token: string): number {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '='))) as { exp?: number; iat?: number };
    return Math.max(0, ((claims.exp ?? 0) - (claims.iat ?? 0)) * 1000);
  } catch {
    return 0;
  }
}

/** Drop the held token. Called whenever the person signed in may have changed. */
export function forgetToken(): void {
  held = null;
  asking = null;
}

/**
 * The signed-in person's database token, or null when nobody is signed in.
 *
 * Held in memory only. Several requests at once share one trip for it.
 */
export async function neonToken(): Promise<string | null> {
  if (held && Date.now() < held.until) return held.token;
  if (!asking) {
    const mine = fetchToken()
      .then((token) => {
        // Somebody signed out, or in, while this was on its way.
        if (asking !== mine) return null;
        held = token ? { token, until: Date.now() + lifetimeMs(token) - MARGIN_MS } : null;
        return token;
      })
      .finally(() => {
        if (asking === mine) asking = null;
      });
    asking = mine;
  }
  return asking;
}

async function withToken(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const send = async () => {
    const headers = new Headers(init?.headers);
    const token = await neonToken();
    if (token) headers.set('authorization', `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  };
  const response = await send();
  // Refused before anything ran, so sending it again cannot write twice. A
  // laptop that slept through the token's life ends up here.
  if (response.status !== 401 || !held) return response;
  forgetToken();
  return send();
}

export const neonDatabase = config.ok ? new PostgrestClient(config.dataApiUrl, { fetch: withToken }) : null;
