import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import { getMigrations } from 'better-auth/db/migration';
import { Browser, createDatabase, startAuth, type Database, type Running } from './harness';

let db: Database;
let app: Running;
beforeAll(async () => {
  db = await createDatabase();
  app = await startAuth(db);
});
afterAll(async () => {
  await app?.close();
  await db?.drop();
});

let nextIp = 1;
/** A fresh address each, so one test's rate limit is not another's failure. */
const browser = () => new Browser(app.url, `198.51.100.${nextIp++}`);
const profileOf = async (id: string) =>
  (await db.admin.query('select * from public.profiles where id = $1', [id])).rows[0];
const userBy = async (email: string) =>
  (await db.admin.query('select * from better_auth."user" where email = $1', [email])).rows[0];

async function signUp(email: string, password = 'correct horse 1', name = 'Amina Bello') {
  const who = browser();
  const reply = await who.request('/api/auth/sign-up/email', { body: { email, password, name, callbackURL: '/dashboard' } });
  return { who, reply };
}
async function confirmed(email: string, password = 'correct horse 1', name = 'Amina Bello') {
  const { who } = await signUp(email, password, name);
  await who.request(app.mailbox.linkTo(email));
  return who;
}

describe('the schema', () => {
  it('has everything Better Auth wants, so an upgrade cannot outgrow it unnoticed', async () => {
    const pending = await getMigrations(app.auth.options);
    expect(pending.toBeCreated).toEqual([]);
    expect(pending.toBeAdded).toEqual([]);
  });

  it('lets the auth server reach its own tables and nothing else', async () => {
    const { rows } = await db.admin.query(`
      select has_table_privilege('auth_service', 'better_auth."user"', 'insert') as own,
             has_table_privilege('auth_service', 'public.profiles', 'select') as profiles,
             has_schema_privilege('auth_service', 'elvocode_migrations', 'usage') as ledger,
             (select rolbypassrls or rolsuper from pg_roles where rolname = 'auth_service') as bypass`);
    expect(rows[0]).toEqual({ own: true, profiles: false, ledger: false, bypass: false });
  });
});

describe('email and password', () => {
  it('creates the account and its profile, and no session until the address is confirmed', async () => {
    const { who, reply } = await signUp('amina@example.test');
    expect(reply.status).toBe(200);
    expect(reply.json.token).toBeNull();
    expect(await who.session()).toBeNull();

    const user = await userBy('amina@example.test');
    expect(user.emailVerified).toBe(false);
    expect(await profileOf(user.id)).toMatchObject({ username: 'amina_bello', display_name: 'Amina Bello', plan: 'free', role: 'user' });

    const early = await browser().request('/api/auth/sign-in/email', { body: { email: 'amina@example.test', password: 'correct horse 1' } });
    expect(early.status).toBe(403);
    expect(early.json.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('signs in through the link in the email, then with the password from anywhere', async () => {
    const who = await confirmed('bo@example.test');
    expect((await who.session())?.user.email).toBe('bo@example.test');

    const elsewhere = browser();
    const reply = await elsewhere.request('/api/auth/sign-in/email', { body: { email: 'BO@example.test', password: 'correct horse 1' } });
    expect(reply.status).toBe(200);
    expect((await elsewhere.session())?.user.id).toBe((await who.session())?.user.id);
  });

  it('refuses a wrong password, and says the same for an address nobody has', async () => {
    await confirmed('cy@example.test');
    const wrong = await browser().request('/api/auth/sign-in/email', { body: { email: 'cy@example.test', password: 'not the password' } });
    const nobody = await browser().request('/api/auth/sign-in/email', { body: { email: 'nobody@example.test', password: 'not the password' } });
    expect(wrong.status).toBe(401);
    expect(nobody.status).toBe(401);
    expect(nobody.json).toEqual(wrong.json);
  });

  it('does not reveal that an address is taken, or touch the account that has it', async () => {
    await confirmed('dee@example.test');
    const before = await userBy('dee@example.test');
    const { reply } = await signUp('dee@example.test', 'a different one 2', 'Somebody Else');
    expect(reply.status).toBe(200);
    expect(await userBy('dee@example.test')).toEqual(before);
    expect((await db.admin.query('select count(*)::int as n from public.profiles where display_name = $1', ['Somebody Else'])).rows[0].n).toBe(0);
  });

  it('ends the session on sign-out', async () => {
    const who = await confirmed('eli@example.test');
    expect((await who.request('/api/auth/sign-out', { body: {} })).status).toBe(200);
    expect(await who.session()).toBeNull();
    expect((await who.request('/api/auth/token')).status).toBe(401);
  });

  it('stores no password anybody could read', async () => {
    await confirmed('fay@example.test', 'plainly visible 3');
    const { rows } = await db.admin.query('select password from better_auth."account" where "userId" = $1', [(await userBy('fay@example.test')).id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].password).not.toContain('plainly');
  });
});

describe('password reset', () => {
  it('changes the password once, and signs every device out', async () => {
    const who = await confirmed('gus@example.test', 'the old one 1');
    const ask = await browser().request('/api/auth/request-password-reset', { body: { email: 'gus@example.test', redirectTo: '/reset-password' } });
    expect(ask.status).toBe(200);

    const opened = await browser().request(app.mailbox.linkTo('gus@example.test'));
    const landing = new URL(opened.location ?? '', app.url);
    expect(landing.pathname).toBe('/reset-password');
    const token = landing.searchParams.get('token');

    expect((await browser().request('/api/auth/reset-password', { body: { newPassword: 'the new one 2', token } })).status).toBe(200);
    expect(await who.session()).toBeNull();
    expect((await browser().request('/api/auth/sign-in/email', { body: { email: 'gus@example.test', password: 'the old one 1' } })).status).toBe(401);
    expect((await browser().request('/api/auth/sign-in/email', { body: { email: 'gus@example.test', password: 'the new one 2' } })).status).toBe(200);
    expect((await browser().request('/api/auth/reset-password', { body: { newPassword: 'a third one 3', token } })).status).toBe(400);
  });

  it('answers the same for an address nobody has, and sends nothing', async () => {
    const sent = app.mailbox.messages.length;
    const real = await browser().request('/api/auth/request-password-reset', { body: { email: 'gus@example.test' } });
    const nobody = await browser().request('/api/auth/request-password-reset', { body: { email: 'nobody@example.test' } });
    expect([nobody.status, nobody.json]).toEqual([real.status, real.json]);
    expect(app.mailbox.messages.slice(sent).map((mail) => mail.to)).toEqual(['gus@example.test']);
  });
});

describe('the token the database trusts', () => {
  it('verifies against the published key and names the user and the role', async () => {
    const who = await confirmed('hal@example.test');
    const token = (await who.token())!;
    expect(decodeProtectedHeader(token).alg).toBe('EdDSA');
    const { payload } = await jwtVerify(token, createRemoteJWKSet(new URL(`${app.url}/api/auth/jwks`)), { issuer: app.url, audience: app.url });
    expect(payload).toMatchObject({ sub: (await userBy('hal@example.test')).id, role: 'authenticated', email: 'hal@example.test', email_verified: true });
    expect(payload.exp! - payload.iat!).toBe(900);
  });

  it('is not given to a visitor, and the private key is neither published nor stored readably', async () => {
    expect((await browser().request('/api/auth/token')).status).toBe(401);
    const { json } = await browser().request('/api/auth/jwks');
    expect(json.keys.length).toBeGreaterThan(0);
    for (const key of json.keys) {
      expect(key).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
      expect(key).not.toHaveProperty('d');
    }
    const { rows } = await db.admin.query('select "privateKey" from better_auth."jwks"');
    for (const row of rows) expect(row.privateKey).not.toMatch(/"d"\s*:/);
  });
});

describe('requests from elsewhere', () => {
  it('refuses another site using the visitor\'s cookies', async () => {
    const who = await confirmed('ida@example.test');
    expect((await who.request('/api/auth/sign-out', { body: {}, origin: 'https://evil.example' })).status).toBe(403);
    expect(await who.session()).not.toBeNull();
  });

  it('refuses to redirect to another site after the email link', async () => {
    const reply = await browser().request('/api/auth/sign-up/email', { body: { email: 'jo@example.test', password: 'correct horse 1', name: 'Jo', callbackURL: 'https://evil.example/' } });
    expect(reply.status).toBe(403);
  });

  it('slows down somebody guessing passwords, counted in the database', async () => {
    await confirmed('kim@example.test');
    const guesser = browser();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await guesser.request('/api/auth/sign-in/email', { body: { email: 'kim@example.test', password: `guess number ${i}` } })).status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
    expect((await db.admin.query('select count(*)::int as n from better_auth."rateLimit"')).rows[0].n).toBeGreaterThan(0);
  });
});
