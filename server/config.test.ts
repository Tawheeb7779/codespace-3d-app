// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readAuthConfig } from './config.js';
import { originalRequest } from './handler.js';

const env = {
  BETTER_AUTH_URL: 'https://www.elvocode.com/',
  BETTER_AUTH_SECRET: 's3cret-s3cret-s3cret-s3cret-s3cret',
  AUTH_DATABASE_URL: 'postgres://auth_service:hunter2@db.example.test/neondb',
  AUTH_SMTP_URL: 'smtps://user:hunter3@mail.example.test:465',
  AUTH_EMAIL_FROM: 'ElvoCode <no-reply@example.test>',
};

describe('auth configuration', () => {
  it('needs no OAuth provider to start', () => {
    const result = readAuthConfig(env);
    expect(result).toMatchObject({ ok: true, config: { url: 'https://www.elvocode.com', google: null, github: null } });
  });

  it.each([
    [{ BETTER_AUTH_SECRET: undefined }, /BETTER_AUTH_SECRET is not set/],
    [{ BETTER_AUTH_SECRET: 'short' }, /at least 32/],
    [{ BETTER_AUTH_URL: 'http://www.elvocode.com' }, /https/],
    [{ AUTH_GOOGLE_CLIENT_ID: 'only-half' }, /set together/],
    [{ AUTH_TRUSTED_ORIGINS: 'https://ok.example, *' }, /AUTH_TRUSTED_ORIGINS/],
  ])('refuses %o and says which variable', (change, expected) => {
    const result = readAuthConfig({ ...env, ...change });
    expect(result.ok).toBe(false);
    const said = result.ok ? '' : result.problems.join(' ');
    expect(said).toMatch(expected);
    expect(said).not.toMatch(/s3cret|hunter|only-half/);
  });
});

describe('the address behind the rewrite', () => {
  const path = (url: string) => new URL(originalRequest(new Request(url)).url);

  it('is left alone when it survived', () => {
    expect(path('https://x.test/api/auth/get-session?a=1').href).toBe('https://x.test/api/auth/get-session?a=1');
  });

  it('is put back when only the destination arrived', () => {
    const url = path('https://x.test/api/auth?path=callback/google&code=c&state=s');
    expect(url.pathname).toBe('/api/auth/callback/google');
    expect(url.search).toBe('?code=c&state=s');
  });
});
