import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveNeonConfig } from '@/lib/neon';
import { rememberReturn, safePath, takeReturn } from '@/lib/auth/returnTo';

describe('choosing Neon', () => {
  it('needs only its public address', () => {
    expect(resolveNeonConfig(' https://ep-x.apirest.eu-central-1.aws.neon.tech/neondb/rest/v1/ ')).toMatchObject({
      selected: true, ok: true, dataApiUrl: 'https://ep-x.apirest.eu-central-1.aws.neon.tech/neondb/rest/v1',
    });
    expect(resolveNeonConfig(undefined)).toMatchObject({ selected: false, ok: false });
  });

  it.each(['postgresql://owner:hunter2@ep-x.neon.tech/neondb', 'https://owner:hunter2@ep-x.neon.tech', 'http://ep-x.neon.tech', 'hunter2'])(
    'refuses %s without repeating it', (value) => {
      const result = resolveNeonConfig(value);
      expect(result).toMatchObject({ selected: true, ok: false, dataApiUrl: '' });
      expect(result.detail).not.toContain('hunter2');
    });
});

describe('the database token', () => {
  const HOUR = 3600;
  const token = (name: string, seconds: number) =>
    ['{}', JSON.stringify({ sub: name, iat: 1_000, exp: 1_000 + seconds }), 's'].map((part) => btoa(part).replace(/=+$/, '')).join('.');
  let answers: Array<() => Response>;
  let issued: string[];
  const calls = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubEnv('VITE_NEON_DATA_API_URL', 'https://data.example.test/rest/v1');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://old.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'a.b.c');
    issued = [token('first', HOUR), token('second', HOUR), token('third', HOUR)];
    answers = [];
    calls.mockReset();
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls(url, new Headers(init?.headers).get('authorization'));
      if (url === '/api/auth/token') return Response.json({ token: issued.shift() });
      return (answers.shift() ?? (() => Response.json([])))();
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const trips = () => calls.mock.calls.filter(([url]) => url === '/api/auth/token').length;

  it('is fetched once for requests made together, then again before it lapses', async () => {
    const { neonToken } = await import('@/lib/neon');
    const [one, two] = await Promise.all([neonToken(), neonToken()]);
    expect(one).toBe(two);
    await neonToken();
    expect(trips()).toBe(1);
    vi.advanceTimersByTime((HOUR - 30) * 1000);
    expect(await neonToken()).not.toBe(one);
    expect(trips()).toBe(2);
  });

  it('is not kept when the person changed while it was on its way', async () => {
    const { neonToken, forgetToken } = await import('@/lib/neon');
    const late = neonToken();
    forgetToken();
    expect(await late).toBeNull();
    expect(atob((await neonToken())!.split('.')[1])).toContain('second');
  });

  it('is replaced once when the database refuses it, and the request goes again', async () => {
    const { neonDatabase } = await import('@/lib/neon');
    answers = [() => new Response('{}', { status: 401 }), () => Response.json([{ id: 1 }])];
    const { data } = await neonDatabase!.from('projects').select('id');
    expect(data).toEqual([{ id: 1 }]);
    expect(trips()).toBe(2);
    answers = [() => new Response('{"message":"no"}', { status: 401 }), () => new Response('{"message":"no"}', { status: 401 })];
    expect((await neonDatabase!.from('projects').select('id')).error).toBeTruthy();
    expect(trips()).toBe(3);
  });

  it('leaves Supabase out entirely', async () => {
    const [{ supabase }, cloud] = await Promise.all([import('@/lib/supabase'), import('@/lib/cloud')]);
    expect(supabase).toBeNull();
    expect(cloud.cloudKind()).toBe('neon');
    expect(cloud.realtime()).toBeNull();
    expect(cloud.functionUrl('ai-proxy')).toBe('/api/ai-proxy');
    expect(cloud.functionHeaders('t')).toEqual({ authorization: 'Bearer t' });
    expect((await cloud.cloudSession())?.user.id).toBe('first');
  });
});

describe('where to go after signing in', () => {
  it('is only ever a page of this site', () => {
    expect(safePath('/invite#token=abc')).toBe('/invite#token=abc');
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', '/\t/evil.example', 'javascript:alert(1)', '', null]) expect(safePath(bad)).toBeNull();
  });

  it('is used once', () => {
    rememberReturn('/project/p1');
    expect(takeReturn()).toBe('/project/p1');
    expect(takeReturn()).toBe('/dashboard');
  });
});
