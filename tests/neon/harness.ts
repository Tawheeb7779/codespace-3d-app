import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { toNodeHandler } from 'better-auth/node';
import { createAuth, type Auth } from '../../server/auth';
import type { AuthConfig } from '../../server/config';
import { smtpMailer } from '../../server/mailer';
import { migrate } from '../../scripts/neon/migrate.mjs';

/**
 * The auth server as it will run, against a PostgreSQL that exists.
 *
 * Real: the migrations, the restricted database role, HTTP, cookies, SMTP.
 * Not real: Neon itself, Vercel, and Google's and GitHub's servers.
 */
export const ADMIN_URL = process.env.NEON_TEST_ADMIN_URL ?? '';
if (!ADMIN_URL) throw new Error('NEON_TEST_ADMIN_URL is not set. Run `npm run test:neon`.');
if (!/^(localhost|127\.0\.0\.1)$/.test(new URL(ADMIN_URL).hostname)) {
  throw new Error('These suites create and drop databases. They run against a local server only.');
}

const urlFor = (database: string, user?: string) => {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user;
    url.password = 'local-test-only';
  }
  return url.toString();
};

export interface Database {
  url: string;
  authUrl: string;
  admin: pg.Pool;
  drop: () => Promise<void>;
}

export async function createDatabase({ migrated = true } = {}): Promise<Database> {
  const name = `elvo_${randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  await root.query(`create database ${name}`);
  await root.end();
  const url = urlFor(name);
  if (migrated) await migrate(url, { log: () => undefined });
  const admin = new pg.Pool({ connectionString: url, max: 4 });
  if (migrated) {
    // Roles belong to the cluster, and suites run side by side.
    await admin.query(`select pg_advisory_lock(7); `);
    await admin.query(`alter role auth_service login password 'local-test-only'`).catch((error: { code?: string }) => {
      if (error.code !== 'XX000') throw error;
    });
    await admin.query(`select pg_advisory_unlock_all()`);
  }
  return {
    url,
    authUrl: urlFor(name, 'auth_service'),
    admin,
    drop: async () => {
      await admin.end();
      const closer = new pg.Client({ connectionString: ADMIN_URL });
      await closer.connect();
      await closer.query(`drop database if exists ${name} with (force)`);
      await closer.end();
    },
  };
}

/** A mail server that accepts everything and keeps it. */
export async function startMailbox(): Promise<{
  url: string;
  messages: Array<{ to: string; body: string }>;
  linkTo: (address: string) => string;
  close: () => void;
}> {
  const messages: Array<{ to: string; body: string }> = [];
  const server: TcpServer = createTcpServer((socket) => {
    let to = '';
    let body: string | null = null;
    let pending = '';
    socket.write('220 test\r\n');
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      for (let end = pending.indexOf('\r\n'); end !== -1; end = pending.indexOf('\r\n')) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (body !== null) {
          if (line === '.') {
            messages.push({ to, body });
            body = null;
            socket.write('250 ok\r\n');
          } else body += `${line}\n`;
        } else if (/^RCPT TO/i.test(line)) {
          to = /<([^>]*)>/.exec(line)?.[1] ?? '';
          socket.write('250 ok\r\n');
        } else if (/^DATA/i.test(line)) {
          body = '';
          socket.write('354 go\r\n');
        } else if (/^QUIT/i.test(line)) {
          socket.end('221 bye\r\n');
        } else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`,
    messages,
    linkTo(address) {
      const mail = [...messages].reverse().find((message) => message.to === address);
      if (!mail) throw new Error(`no mail for ${address}`);
      // Quoted-printable: soft line breaks, and `=` written as `=3D`.
      const text = mail.body.replace(/=\n/g, '').replace(/=3D/g, '=');
      const link = /https?:\/\/\S+/.exec(text)?.[0];
      if (!link) throw new Error('the mail holds no link');
      return link;
    },
    close: () => server.close(),
  };
}

export interface Running {
  url: string;
  auth: Auth;
  mailbox: Awaited<ReturnType<typeof startMailbox>>;
  close: () => Promise<void>;
}

export async function startAuth(database: Database, overrides: Partial<AuthConfig> = {}): Promise<Running> {
  const mailbox = await startMailbox();
  const pool = new pg.Pool({ connectionString: database.authUrl, max: 5 });
  let handler: ReturnType<typeof toNodeHandler> | null = null;
  const server: Server = createServer((request, response) => {
    // The platform sets this header and discards the client's.
    request.headers['x-test-client-ip'] = String(request.headers['x-test-act-as-ip'] ?? '203.0.113.7');
    void handler?.(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = createAuth(
    {
      url,
      secret: randomBytes(32).toString('hex'),
      databaseUrl: database.authUrl,
      trustedOrigins: [],
      google: { clientId: 'google-test', clientSecret: 'google-test-secret' },
      github: { clientId: 'github-test', clientSecret: 'github-test-secret' },
      smtpUrl: mailbox.url,
      emailFrom: 'ElvoCode <auth@example.test>',
      clientIpHeader: 'x-test-client-ip',
      ...overrides,
    },
    pool,
    smtpMailer(mailbox.url, 'ElvoCode <auth@example.test>'),
  );
  handler = toNodeHandler(auth);
  return {
    url,
    auth,
    mailbox,
    close: async () => {
      mailbox.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    },
  };
}

/** Whatever the server sent; each test says what it expects of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** One browser: keeps cookies, sends an Origin. */
export class Browser {
  private jar = new Map<string, string>();
  constructor(
    private base: string,
    private ip = '203.0.113.7',
  ) {}

  async request(path: string, init: { method?: string; body?: unknown; origin?: string } = {}) {
    const response = await fetch(path.startsWith('http') ? path : `${this.base}${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      redirect: 'manual',
      headers: {
        origin: init.origin ?? this.base,
        'x-test-act-as-ip': this.ip,
        cookie: [...this.jar].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      if (attributes.some((entry) => /max-age=0$/i.test(entry.trim()))) this.jar.delete(name);
      else this.jar.set(name, pair.slice(at + 1));
    }
    const text = await response.text();
    let json: Json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: a redirect or an HTML page.
    }
    return { status: response.status, json, text, location: response.headers.get('location'), headers: response.headers };
  }

  session = async () => (await this.request('/api/auth/get-session')).json as null | { user: Json; session: Json };
  token = async () => (await this.request('/api/auth/token')).json?.token as string | undefined;
}
