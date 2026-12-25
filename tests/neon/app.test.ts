import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as forward, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrowserContext, Browser as Chromium, Page } from 'playwright';
import { applyStandInSchema } from './fixtures/standInSchema';
import { createDatabase, startAuth, type Database, type Running } from './harness';

/**
 * The built application in a real browser, on the new backend.
 *
 * Real: the production build, Chromium, Better Auth, cookies, tokens, email,
 * PostgREST, PostgreSQL and its row level security. Standing in: PostgREST for
 * Neon's Data API, a small server for Vercel, and the schema (see the fixture).
 */
const POSTGREST = process.env.POSTGREST_BIN ?? '';
const require = createRequire(import.meta.url);

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createTcpServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2',
};

/** Vercel's part: files, then the rewrites in `vercel.json`, then 404. */
function serve(dist: string, authUrl: string): Server {
  const { rewrites } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { rewrites: Array<{ source: string; destination: string }> };
  const rules = rewrites.map(({ source, destination }) => ({
    destination,
    match: new RegExp(`^${source.replace(/:\w+\*/g, '.*').replace(/:\w+/g, '[^/]+')}$`),
  }));
  return createServer((incoming, outgoing) => {
    const { pathname } = new URL(incoming.url ?? '/', 'http://x');
    const file = join(dist, pathname);
    const send = (path: string, status = 200) => {
      outgoing.writeHead(status, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
      outgoing.end(readFileSync(path));
    };
    if (pathname !== '/' && existsSync(file) && statSync(file).isFile()) return send(file);
    const rule = rules.find(({ match }) => match.test(pathname));
    if (rule?.destination === '/api/auth') {
      const upstream = forward(authUrl + incoming.url, { method: incoming.method, headers: incoming.headers }, (reply) => {
        outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(outgoing);
      });
      return void incoming.pipe(upstream);
    }
    return pathname === '/' || rule ? send(join(dist, 'index.html')) : send(join(dist, '404.html'), 404);
  });
}

describe.skipIf(!POSTGREST)('the application on the new backend', () => {
  let db: Database;
  let auth: Running;
  let site: Server;
  let api: ChildProcess;
  let chromium: Chromium;
  let origin: string;
  let dataUrl: string;
  const work = mkdtempSync(join(tmpdir(), 'elvo-app-'));
  const errors: string[] = [];
  const pages: Page[] = [];

  beforeAll(async () => {
    const [sitePort, dataPort] = [await freePort(), await freePort()];
    origin = `http://127.0.0.1:${sitePort}`;
    dataUrl = `http://127.0.0.1:${dataPort}`;

    const built = new Promise<void>((resolve, reject) => {
      const vite = spawn('npx', ['vite', 'build', '--outDir', join(work, 'dist'), '--logLevel', 'error'], {
        // Supabase settings are there on purpose: Neon must win over them.
        env: { ...process.env, NODE_ENV: 'production', VITE_NEON_DATA_API_URL: dataUrl, VITE_SUPABASE_URL: 'https://must-not-be-used.supabase.co', VITE_SUPABASE_ANON_KEY: 'x.y.z' },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      vite.on('exit', (code) => (code ? reject(new Error(`vite build exited ${code}`)) : resolve()));
    });

    db = await createDatabase();
    await applyStandInSchema(db.admin);
    auth = await startAuth(db, { url: origin });
    const keys = await (await fetch(`${auth.url}/api/auth/jwks`)).text();
    const dbUri = new URL(db.url);
    dbUri.username = 'authenticator';
    dbUri.password = 'local-test-only';
    writeFileSync(join(work, 'postgrest.conf'), [
      `db-uri = "${dbUri}"`, 'db-schemas = "public"', 'db-anon-role = "anonymous"', `jwt-secret = "${keys.replace(/"/g, '\\"')}"`,
      `jwt-aud = "${origin}"`, 'server-host = "127.0.0.1"', `server-port = ${dataPort}`, 'log-level = "error"',
    ].join('\n'));
    api = spawn(POSTGREST, [join(work, 'postgrest.conf')], { stdio: ['ignore', 'ignore', 'inherit'] });
    await vi.waitFor(() => fetch(dataUrl), { timeout: 15_000 });

    await built;
    site = serve(join(work, 'dist'), auth.url);
    await new Promise<void>((resolve) => site.listen(sitePort, '127.0.0.1', resolve));
    const playwright = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright') as typeof import('playwright');
    chromium = await playwright.chromium.launch();
  }, 180_000);

  afterAll(async () => {
    await chromium?.close();
    site?.closeAllConnections();
    site?.close();
    api?.kill();
    await auth?.close();
    await db?.drop();
    rmSync(work, { recursive: true, force: true });
  });

  async function open(): Promise<{ context: BrowserContext; page: Page }> {
    const context = await chromium.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    pages.push(page);
    page.on('pageerror', (error) => {
      if (!/^Canceled/.test(error.message)) errors.push(error.message);
    });
    context.on('request', (request) => {
      if (/supabase\.co/.test(request.url())) errors.push(`asked Supabase for ${request.url()}`);
    });
    return { context, page };
  }
  const one = async (sql: string, values: unknown[] = []) => (await db.admin.query(sql, values)).rows[0];
  const signIn = async (page: Page, email: string, password: string) => {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  /** Two first-run guides: one on the dashboard, one in the workspace. */
  const skipGuide = (page: Page) =>
    page.getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 5_000 }).catch(() => undefined);

  // What was on screen, for a failure nobody can watch.
  afterEach(async ({ task }) => {
    if (task.result?.state !== 'fail') return;
    for (const page of pages.filter((entry) => !entry.isClosed())) {
      console.error(`${page.url()}\n${(await page.locator('body').innerText().catch(() => '')).slice(-700)}`);
    }
  });

  let owner: Page;
  let ownerContext: BrowserContext;
  let projectId = '';
  let invitation = '';

  it('signs up, waits for the address to be confirmed, and then opens the dashboard', async () => {
    ({ page: owner, context: ownerContext } = await open());
    await owner.goto(`${origin}/signup`);
    await owner.getByLabel('Display name').fill('Olga Owner');
    await owner.getByLabel('Email').fill('olga@example.test');
    await owner.getByLabel('Password', { exact: true }).fill('correct horse 1');
    await owner.getByRole('button', { name: 'Create account' }).click();
    await owner.getByText('Check your inbox').waitFor();

    await owner.goto(`${origin}/signin`);
    await signIn(owner, 'olga@example.test', 'correct horse 1');
    await owner.getByText('Confirm your email address first').waitFor();
    await owner.getByRole('button', { name: 'Send it again' }).click();
    await owner.getByText('Open the newest email').waitFor();

    await owner.goto(auth.mailbox.linkTo('olga@example.test'));
    await owner.waitForURL('**/dashboard');
    await owner.getByRole('button', { name: /New project/i }).first().waitFor();
    await skipGuide(owner);
    await expect(owner.getByText('Local Mode').count()).resolves.toBe(0);
  }, 90_000);

  it('creates a project, saves an edit by itself, and has it after a reload', async () => {
    await owner.getByRole('button', { name: /New project/i }).first().click();
    await owner.getByLabel(/name/i).first().fill('Moved house');
    await owner.getByRole('button', { name: /Create project/i }).click();
    await owner.waitForURL('**/project/**');
    projectId = new URL(owner.url()).pathname.split('/')[2];
    await owner.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 60_000 });
    await skipGuide(owner);
    expect(await one(`select p.name, u.email from projects p join better_auth."user" u on u.id = p.owner_id where p.id = $1`, [projectId])).toEqual({ name: 'Moved house', email: 'olga@example.test' });

    await owner.locator('.monaco-editor .view-lines').first().click();
    await owner.keyboard.press('Control+Home');
    await owner.keyboard.type('saved by itself ');
    await expect
      .poll(async () => (await one(`select count(*)::int as n from project_files where project_id = $1 and content like '%saved by itself%'`, [projectId])).n, { timeout: 20_000 })
      .toBe(1);
    await owner.reload();
    await expect.poll(async () => (await owner.locator('.monaco-editor .view-lines').first().innerText()).replace(/\u00a0/g, ' '), { timeout: 60_000 }).toContain('saved by itself');
  }, 150_000);

  it('keeps a comment', async () => {
    await owner.getByRole('button', { name: 'Comments', exact: true }).first().click();
    await owner.getByText('Not receiving live updates').waitFor();
    await owner.getByRole('textbox', { name: /comment/i }).or(owner.locator('textarea[placeholder*="omment"]')).first().fill('Looks right to me');
    await owner.getByRole('button', { name: /^(Comment|Post|Send)$/ }).first().click();
    await expect.poll(async () => (await one('select body from project_comments where project_id = $1', [projectId]))?.body).toBe('Looks right to me');
  }, 60_000);

  it('invites somebody by address', async () => {
    await owner.getByRole('button', { name: 'Members', exact: true }).first().click();
    await owner.getByRole('button', { name: 'Invite someone' }).click();
    await owner.getByLabel('Email address').fill('gus@example.test');
    await owner.getByRole('button', { name: 'Create invitation' }).click();
    await expect.poll(async () => /https?:\/\/\S+\/invite#\S+/.exec(await owner.locator('body').evaluate((body) => `${body.innerText} ${[...body.querySelectorAll('input')].map((i) => i.value).join(' ')}`))?.[0] ?? '').not.toBe('');
    invitation = /https?:\/\/\S+\/invite#\S+/.exec(await owner.locator('body').evaluate((body) => `${body.innerText} ${[...body.querySelectorAll('input')].map((i) => i.value).join(' ')}`))![0];
    // Only its hash is kept.
    const token = invitation.split(/[#=]/).pop()!;
    expect((await one('select token_hash from project_invitations where project_id = $1', [projectId])).token_hash).not.toBe(token);
  }, 60_000);

  it('brings the invited person from the link, through signing in, into the project', async () => {
    await auth.auth.api.signUpEmail({ body: { email: 'gus@example.test', password: 'correct horse 2', name: 'Gus Guest' } });
    await db.admin.query(`update better_auth."user" set "emailVerified" = true where email = 'gus@example.test'`);
    const { page, context } = await open();
    await page.goto(invitation);
    await page.getByRole('button', { name: 'Sign in' }).click();
    expect(page.url()).not.toContain(invitation.split(/[#=]/).pop()!);
    await signIn(page, 'gus@example.test', 'correct horse 2');
    await page.waitForURL(`**/project/${projectId}`);
    await skipGuide(page);
    await expect.poll(async () => (await page.locator('.monaco-editor .view-lines').first().innerText()).replace(/\u00a0/g, ' '), { timeout: 60_000 }).toContain('saved by itself');
    expect(await one(`select m.role from project_members m join better_auth."user" u on u.id = m.user_id where u.email = 'gus@example.test' and m.project_id = $1`, [projectId])).toEqual({ role: 'editor' });

    // The link is spent.
    await page.goto(`${origin}/dashboard`);
    await page.goto(invitation);
    await page.getByText('This invitation cannot be used').waitFor();
    await context.close();
  }, 120_000);

  it('shows nothing of it to anybody else', async () => {
    await auth.auth.api.signUpEmail({ body: { email: 'eve@example.test', password: 'correct horse 3', name: 'Eve' } });
    await db.admin.query(`update better_auth."user" set "emailVerified" = true where email = 'eve@example.test'`);
    const { page, context } = await open();
    await page.goto(`${origin}/signin`);
    await signIn(page, 'eve@example.test', 'correct horse 3');
    await page.waitForURL('**/dashboard');
    const token = await page.evaluate(async () => ((await (await fetch('/api/auth/token')).json()) as { token: string }).token);
    const ask = (path: string, init: RequestInit = {}) => fetch(`${dataUrl}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation', ...init.headers } });
    for (const table of ['projects', 'project_files', 'project_comments', 'project_members', 'project_invitations']) {
      expect(await (await ask(`/${table}?select=*`)).json(), table).toEqual([]);
    }
    expect(await (await ask(`/projects?id=eq.${projectId}`, { method: 'PATCH', body: '{"name":"mine"}' })).json()).toEqual([]);
    expect((await ask('/project_members', { method: 'POST', body: JSON.stringify({ project_id: projectId, user_id: (await one(`select id from better_auth."user" where email = 'eve@example.test'`)).id, role: 'admin' }) })).status).toBe(403);
    // Accounts are not reachable at all, and nobody signed out reaches anything.
    expect((await ask('/user', { headers: { 'accept-profile': 'better_auth' } })).status).toBe(406);
    expect((await fetch(`${dataUrl}/projects`)).status).toBe(401);
    expect((await fetch(`${dataUrl}/projects`, { headers: { authorization: `Bearer ${token.slice(0, -6)}AAAAAA` } })).status).toBe(401);
    await context.close();
  }, 60_000);

  it('resets a forgotten password from the email, and signs the old session out', async () => {
    const { page, context } = await open();
    await page.goto(`${origin}/signin`);
    await page.getByRole('link', { name: 'Forgot your password?' }).click();
    await page.getByRole('heading', { name: 'Reset your password' }).waitFor();
    await page.getByLabel('Email').fill('olga@example.test');
    await page.getByRole('button', { name: 'Email me a link' }).click();
    await page.getByText('a link is on its way').waitFor();
    await page.goto(auth.mailbox.linkTo('olga@example.test'));
    await page.getByLabel('New password').fill('a different horse 1');
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByText('Password changed').waitFor();
    expect(page.url()).toBe(`${origin}/reset-password`);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await signIn(page, 'olga@example.test', 'a different horse 1');
    await page.waitForURL('**/dashboard');
    await page.getByText('Moved house').first().waitFor();

    await owner.goto(`${origin}/dashboard`);
    await owner.waitForURL('**/signin');
    await ownerContext.close();
    await context.close();
  }, 90_000);

  it('explains a sign-in the provider refused, without repeating what the address says', async () => {
    const { page, context } = await open();
    await page.goto(`${origin}/auth/callback?error=account_not_linked&error_description=Call+555-0100`);
    await page.getByText('An account already uses that email address').waitFor();
    expect(await page.locator('body').innerText()).not.toContain('555');
    await context.close();
  }, 30_000);

  it('raised no page error, and never spoke to Supabase', () => expect(errors).toEqual([]));
});
