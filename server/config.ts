/**
 * What the auth server needs from its environment, checked once.
 *
 * Nothing here is prefixed `VITE_`: every value is a server secret or
 * describes the server, and none of it may reach the browser.
 */
export interface OAuthCredentials {
  clientId: string;
  clientSecret: string;
}

export interface AuthConfig {
  /** Origin the browser sees, e.g. https://www.elvocode.com. Issuer of every token. */
  url: string;
  secret: string;
  databaseUrl: string;
  trustedOrigins: string[];
  google: OAuthCredentials | null;
  github: OAuthCredentials | null;
  smtpUrl: string;
  emailFrom: string;
  /** Header the platform itself sets with the client's address. */
  clientIpHeader: string;
}

export type AuthConfigResult = { ok: true; config: AuthConfig } | { ok: false; problems: string[] };

type Env = Record<string, string | undefined>;

const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1';

function origin(value: string): string | null {
  try {
    const url = new URL(value);
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(url.hostname));
    return secure ? url.origin : null;
  } catch {
    return null;
  }
}

/** Both halves or neither: half a credential fails only when somebody clicks the button. */
function oauth(env: Env, name: 'GOOGLE' | 'GITHUB', problems: string[]): OAuthCredentials | null {
  const clientId = env[`AUTH_${name}_CLIENT_ID`]?.trim();
  const clientSecret = env[`AUTH_${name}_CLIENT_SECRET`]?.trim();
  if (clientId && clientSecret) return { clientId, clientSecret };
  if (clientId || clientSecret) {
    problems.push(`AUTH_${name}_CLIENT_ID and AUTH_${name}_CLIENT_SECRET must be set together.`);
  }
  return null;
}

/** Problems name variables, never their values. */
export function readAuthConfig(env: Env): AuthConfigResult {
  const problems: string[] = [];
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) problems.push(`${name} is not set.`);
    return value ?? '';
  };

  const rawUrl = need('BETTER_AUTH_URL');
  const url = origin(rawUrl) ?? '';
  if (rawUrl && !url) problems.push('BETTER_AUTH_URL must be an https URL, or http on localhost.');

  const secret = need('BETTER_AUTH_SECRET');
  if (secret && secret.length < 32) problems.push('BETTER_AUTH_SECRET must be at least 32 characters.');

  const databaseUrl = need('AUTH_DATABASE_URL');
  const smtpUrl = need('AUTH_SMTP_URL');
  const emailFrom = need('AUTH_EMAIL_FROM');

  const trustedOrigins: string[] = [];
  for (const entry of (env.AUTH_TRUSTED_ORIGINS ?? '').split(',').map((part) => part.trim())) {
    if (!entry) continue;
    const parsed = origin(entry);
    if (parsed) trustedOrigins.push(parsed);
    else problems.push('AUTH_TRUSTED_ORIGINS holds an entry that is not an https origin.');
  }

  const google = oauth(env, 'GOOGLE', problems);
  const github = oauth(env, 'GITHUB', problems);

  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    config: {
      url,
      secret,
      databaseUrl,
      trustedOrigins,
      google,
      github,
      smtpUrl,
      emailFrom,
      // Vercel overwrites this one, so a client cannot choose its own address
      // and walk past the rate limits.
      clientIpHeader: env.AUTH_CLIENT_IP_HEADER?.trim() || 'x-vercel-forwarded-for',
    },
  };
}
