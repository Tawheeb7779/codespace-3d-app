import pg from 'pg';
import { createAuth, type Auth } from './auth.js';
import { readAuthConfig } from './config.js';
import { smtpMailer } from './mailer.js';

const BASE = '/api/auth';

let auth: Auth | null = null;

function instance(): Auth | null {
  if (auth) return auth;
  const result = readAuthConfig(process.env);
  if (!result.ok) {
    console.error(`auth: not configured. ${result.problems.join(' ')}`);
    return null;
  }
  const { config } = result;
  // Small: every running copy of the function holds its own pool.
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  // Neon closes idle connections when it suspends. Without a listener that
  // error ends the process.
  pool.on('error', (error) => console.error(`auth: idle database connection lost (${error.name})`));
  auth = createAuth(config, pool, smtpMailer(config.smtpUrl, config.emailFrom));
  return auth;
}

/**
 * The path the browser asked for.
 *
 * `vercel.json` sends every `/api/auth/*` request to one function. The original
 * path normally survives that; if a platform hands over the destination
 * instead, the rest of it arrives as the `path` parameter.
 */
export function originalRequest(request: Request): Request {
  const url = new URL(request.url);
  const rest = url.searchParams.get('path');
  if (rest === null) return request;
  url.searchParams.delete('path');
  if (url.pathname === BASE) url.pathname = `${BASE}/${rest}`;
  return new Request(url, request);
}

export async function handleAuth(request: Request): Promise<Response> {
  const server = instance();
  if (!server) {
    return Response.json(
      { code: 'AUTH_NOT_CONFIGURED', message: 'Sign-in is not available on this deployment.' },
      { status: 503 },
    );
  }
  return server.handler(originalRequest(request));
}
