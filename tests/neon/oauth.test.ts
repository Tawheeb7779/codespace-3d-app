import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Browser, createDatabase, startAuth, type Database, type Running } from './harness';

/**
 * Sign-in with Google and GitHub, with the two providers played by a stub.
 *
 * Better Auth's half is real: the state, the cookies, the callback, linking.
 * Whether Google and GitHub accept our credentials and redirect address can
 * only be shown with real ones, and is not shown here.
 */
interface Person { id: string; email: string; verified: boolean; name: string | null; login?: string }

let db: Database;
let app: Running;
let person: Person;
const realFetch = globalThis.fetch;
const jwtOf = (claims: object) => ['{"alg":"none"}', JSON.stringify(claims), 'x'].map((part) => Buffer.from(part).toString('base64url')).join('.');

beforeAll(async () => {
  db = await createDatabase();
  app = await startAuth(db);
});
afterAll(async () => {
  await app?.close();
  await db?.drop();
});
beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(app.url)) return realFetch(input, init);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return Response.json({ access_token: 'google-access', expires_in: 3600, token_type: 'Bearer', scope: 'openid email', id_token: jwtOf({
        sub: person.id, email: person.email, email_verified: person.verified, name: person.name, picture: 'https://img.example.test/a.png',
        iss: 'https://accounts.google.com', aud: 'google-test', exp: Math.floor(Date.now() / 1000) + 3600 }) });
    }
    if (url.startsWith('https://github.com/login/oauth/access_token')) return Response.json({ access_token: 'github-access', token_type: 'bearer', scope: 'user:email' });
    if (url === 'https://api.github.com/user') return Response.json({ id: Number(person.id), login: person.login, name: person.name, email: null, avatar_url: 'https://img.example.test/b.png' });
    if (url === 'https://api.github.com/user/emails') return Response.json([{ email: person.email, primary: true, verified: person.verified }]);
    throw new Error(`unexpected request to ${url}`);
  });
});
afterEach(() => vi.unstubAllGlobals());

let ip = 1;
const browser = () => new Browser(app.url, `198.51.101.${ip++}`);
async function signIn(provider: 'google' | 'github', who = browser()) {
  const start = await who.request('/api/auth/sign-in/social', { body: { provider, callbackURL: '/auth/callback', errorCallbackURL: '/signin' } });
  const authorize = new URL(start.json.url);
  const back = await who.request(`/api/auth/callback/${provider}?code=test-code&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`);
  return { who, authorize, back, landed: new URL(back.location ?? '/', app.url) };
}
const count = async (table: string) => (await db.admin.query(`select count(*)::int as n from ${table}`)).rows[0].n as number;

describe('Google', () => {
  it('creates an account, a profile and a session, and finds the same account next time', async () => {
    person = { id: '1001', email: 'lea@example.test', verified: true, name: 'Lea' };
    const { who, authorize, landed } = await signIn('google');
    expect(authorize.origin).toBe('https://accounts.google.com');
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${app.url}/api/auth/callback/google`);
    expect(landed.pathname).toBe('/auth/callback');
    const first = (await who.session())!.user;
    expect(first).toMatchObject({ email: 'lea@example.test', emailVerified: true });
    expect((await db.admin.query('select username, avatar_url from public.profiles where id = $1', [first.id])).rows[0]).toEqual({ username: 'lea', avatar_url: 'https://img.example.test/a.png' });

    const before = await count('better_auth."user"');
    expect((await (await signIn('google')).who.session())!.user.id).toBe(first.id);
    expect(await count('better_auth."user"')).toBe(before);
  });

  it('keeps no provider token anybody could read', async () => {
    const { rows } = await db.admin.query(`select "accessToken", "idToken" from better_auth."account" where "providerId" = 'google'`);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.accessToken).not.toBe('google-access');
      expect(row.idToken).toBeNull();
    }
  });
});

describe('GitHub', () => {
  it('joins the account that already confirmed the same address', async () => {
    person = { id: '2002', email: 'lea@example.test', verified: true, name: 'Lea', login: 'lea-gh' };
    const { who } = await signIn('github');
    const user = (await who.session())!.user;
    const { rows } = await db.admin.query('select "providerId" from better_auth."account" where "userId" = $1 order by 1', [user.id]);
    expect(rows.map((row) => row.providerId)).toEqual(['github', 'google']);
  });

  it('uses the login when the account has no name', async () => {
    person = { id: '2003', email: 'max@example.test', verified: true, name: null, login: 'max-gh' };
    const user = (await (await signIn('github')).who.session())!.user;
    expect((await db.admin.query('select username, display_name from public.profiles where id = $1', [user.id])).rows[0]).toEqual({ username: 'max_gh', display_name: 'max-gh' });
  });
});

describe('what it refuses', () => {
  it('does not hand an account to a provider that has not verified the address', async () => {
    person = { id: '3003', email: 'lea@example.test', verified: false, name: 'Impostor', login: 'impostor' };
    const { who, landed } = await signIn('github');
    expect(landed.searchParams.get('error')).toBeTruthy();
    expect(await who.session()).toBeNull();
  });

  it('does not join an account whose own address was never confirmed', async () => {
    await browser().request('/api/auth/sign-up/email', { body: { email: 'ned@example.test', password: 'set by somebody else', name: 'Squatter' } });
    person = { id: '3004', email: 'ned@example.test', verified: true, name: 'Ned' };
    const { who, landed } = await signIn('google');
    expect(landed.searchParams.get('error')).toBeTruthy();
    expect(await who.session()).toBeNull();
  });

  it('does not accept a callback another browser started', async () => {
    person = { id: '3005', email: 'oli@example.test', verified: true, name: 'Oli' };
    const start = await browser().request('/api/auth/sign-in/social', { body: { provider: 'google', callbackURL: '/auth/callback' } });
    const state = new URL(start.json.url).searchParams.get('state')!;
    const victim = browser();
    await victim.request(`/api/auth/callback/google?code=test-code&state=${encodeURIComponent(state)}`);
    expect(await victim.session()).toBeNull();
  });
});
