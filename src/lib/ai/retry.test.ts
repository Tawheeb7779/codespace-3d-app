// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAgent } from '@/lib/ai/agent';
import {
  BASE_BACKOFF_MS,
  ProviderError,
  RETRY_LIMIT,
  complete,
  forgetStreamingRefusals,
  type ProviderConfig,
} from '@/lib/ai/provider';
import type { ToolContext } from '@/lib/ai/tools';

/**
 * Surviving a provider's bad minute.
 *
 * The turn this file exists for: a user asks for a website, the agent edits
 * several files, and the fourth model call in six seconds comes back 429.
 * Everything already done was real and already on disk; the turn died anyway,
 * and the only thing the user was told was that the key is rate limited.
 *
 * Two properties carry the whole design. A transient refusal is waited out
 * rather than surfaced, and the wait wraps *the model call alone* — so nothing
 * that already happened happens twice.
 */

const GEMINI: ProviderConfig = { kind: 'gemini', model: 'gemini-3.6-flash', baseUrl: '' };
const HOSTED = { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: {} };

const chunk = (delta: unknown, extra: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`;
const DONE = 'data: [DONE]\n\n';
const ANSWER = `${chunk({ content: 'done' }, { finish_reason: 'stop' })}${DONE}`;

/** Replies in order; the last is repeated once the list runs out. */
function replies(list: Array<{ status: number; body?: string; headers?: Record<string, string> }>) {
  const calls: number[] = [];
  const bodies: Array<Record<string, unknown>> = [];
  let index = 0;
  const impl = vi.fn(async (_url: string, init: RequestInit) => {
    const reply = list[Math.min(index, list.length - 1)];
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    calls.push(index);
    index += 1;
    return new Response(reply.body ?? '{}', {
      status: reply.status,
      headers: {
        'content-type': reply.status === 200 ? 'text/event-stream' : 'application/json',
        ...(reply.headers ?? {}),
      },
    });
  });
  vi.stubGlobal('fetch', impl);
  return { impl, bodies, count: () => calls.length };
}

const ask = (stream: boolean, signal = new AbortController().signal) =>
  complete(
    GEMINI,
    '',
    'system',
    [{ role: 'user', content: 'build me a site' }],
    [],
    signal,
    HOSTED,
    stream ? { onText: () => undefined } : null,
  );

/** Run `work`, letting every pending backoff elapse on fake timers. */
async function settle<T>(work: Promise<T>): Promise<T> {
  const guarded = work.then(
    (value) => ({ ok: true, value }) as const,
    (error) => ({ ok: false, error }) as const,
  );
  for (let tick = 0; tick < 10; tick += 1) await vi.advanceTimersByTimeAsync(60_000);
  const settled = await guarded;
  if (settled.ok) return settled.value;
  throw settled.error;
}

beforeEach(() => {
  forgetStreamingRefusals();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

describe('a rate-limited provider', () => {
  it('is retried rather than surfaced, and the call succeeds', async () => {
    replies([{ status: 429 }, { status: 200, body: ANSWER }]);

    const result = await settle(ask(true));

    expect(result.text).toBe('done');
  });

  it('retries a bounded number of times and then reports the failure', async () => {
    const { count } = replies([{ status: 429 }]);

    await expect(settle(ask(true))).rejects.toMatchObject({ kind: 'rate-limited' });
    expect(count()).toBe(RETRY_LIMIT + 1);
  });

  it('does not retry for ever', async () => {
    const { count } = replies([{ status: 429 }]);

    await settle(ask(true)).catch(() => undefined);

    expect(count()).toBeLessThanOrEqual(RETRY_LIMIT + 1);
  });

  /** The provider knows its own window; a guess of ours would be worse. */
  it("waits the provider's retry-after when it named one", async () => {
    replies([{ status: 429, headers: { 'retry-after': '5' } }, { status: 200, body: ANSWER }]);
    const started = Date.now();

    await settle(ask(true));

    // 5s honoured, not the 1s first backoff it would otherwise have used.
    expect(Date.now() - started).toBeGreaterThanOrEqual(5_000);
  });

  it('still backs off when the provider named nothing', async () => {
    replies([{ status: 429 }, { status: 200, body: ANSWER }]);
    const started = Date.now();

    await settle(ask(true));

    expect(Date.now() - started).toBeGreaterThanOrEqual(BASE_BACKOFF_MS);
  });

  it('is cancellable mid-backoff', async () => {
    replies([{ status: 429 }]);
    const controller = new AbortController();

    const pending = ask(true, controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await vi.advanceTimersByTimeAsync(100);
    const error = await pending;

    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe('AbortError');
  });
});

// ---------------------------------------------------------------------------
// Transient 5xx
// ---------------------------------------------------------------------------

describe('a transient upstream failure', () => {
  it('treats 503 as transient and recovers', async () => {
    replies([{ status: 503 }, { status: 200, body: ANSWER }]);

    expect((await settle(ask(true))).text).toBe('done');
  });

  it('treats 502 as transient too', async () => {
    replies([{ status: 502 }, { status: 200, body: ANSWER }]);

    expect((await settle(ask(true))).text).toBe('done');
  });

  it('reports a clear failure once retries are exhausted', async () => {
    replies([{ status: 503, body: JSON.stringify({ message: 'The assistant is unavailable.' }) }]);

    const error = (await settle(ask(true)).catch((caught: unknown) => caught)) as ProviderError;

    expect(error.kind).toBe('server');
    expect(error.message).toContain('HTTP 503');
  });

  /** A temporarily unavailable provider must not read as a bad credential. */
  it('never suggests the key is wrong', async () => {
    replies([{ status: 503 }]);

    const error = (await settle(ask(true)).catch((caught: unknown) => caught)) as ProviderError;

    expect(error.kind).not.toBe('unauthorized');
    expect(error.message).not.toMatch(/api key/i);
  });
});

// ---------------------------------------------------------------------------
// What must NOT be retried
// ---------------------------------------------------------------------------

describe('failures that are not transient', () => {
  it.each([
    ['a content 400', 400, JSON.stringify({ message: 'That model is not available here.' })],
    ['a rejected key (401)', 401, JSON.stringify({ error: { message: 'API key not valid' } })],
    ['a forbidden key (403)', 403, '{}'],
  ])('sends %s exactly once', async (_label, status, body) => {
    const { count } = replies([{ status, body }]);

    await settle(ask(true)).catch(() => undefined);

    expect(count()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The whole-answer fallback, narrowed
// ---------------------------------------------------------------------------

describe('the whole-answer fallback', () => {
  /** The production bug: two identical 400s, fourteen bytes apart. */
  it('does not fire for an ordinary content 400', async () => {
    const { count } = replies([
      { status: 400, body: JSON.stringify({ message: 'A request needs at least one message.' }) },
    ]);

    await settle(ask(true)).catch(() => undefined);

    expect(count()).toBe(1);
  });

  it('does fire when the provider says streaming is unsupported', async () => {
    const { bodies, count } = replies([
      { status: 400, body: JSON.stringify({ message: 'stream is not supported for this model' }) },
      { status: 200, body: JSON.stringify({ choices: [{ message: { content: 'whole' } }] }) },
    ]);

    const result = await settle(ask(true));

    expect(count()).toBe(2);
    expect(result.text).toBe('whole');
    // The retry is the same request without `stream` — the fourteen bytes that
    // told us, in production, that a fallback had fired.
    expect(bodies[0].stream).toBe(true);
    expect(bodies[1].stream).toBeUndefined();
  });

  it('leaves a non-streamed request alone entirely', async () => {
    const { count } = replies([{ status: 400, body: JSON.stringify({ message: 'bad payload' }) }]);

    await settle(ask(false)).catch(() => undefined);

    expect(count()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The agent turn — pacing, recovery, and no repeated side effects
// ---------------------------------------------------------------------------

function workspace(writes: string[]): ToolContext {
  const files: Record<string, string> = { 'a.ts': 'export const a = 1;\n' };
  return {
    get files() {
      return files;
    },
    dirs: [],
    canWrite: true,
    allowDestructive: false,
    writeFile: (path, content) => {
      writes.push(path);
      files[path] = content;
    },
    deletePath: (path) => {
      delete files[path];
    },
    runShell: async () => 'ok',
    terminalOutput: () => '',
    onChange: () => undefined,
  };
}

describe('an agent turn meeting a rate limit partway through', () => {
  const WRITE_STEP = `${chunk({
    tool_calls: [
      {
        index: 0,
        id: 'call_1',
        function: { name: 'write_file', arguments: '{"path":"index.html","content":"<h1>hi</h1>"}' },
      },
    ],
  })}${chunk({}, { finish_reason: 'tool_calls' })}${DONE}`;

  it('recovers and finishes the task', async () => {
    const writes: string[] = [];
    replies([
      { status: 200, body: WRITE_STEP }, // step 1 writes a file
      { status: 429 }, // step 2 is rate limited
      { status: 200, body: ANSWER }, // step 2 retried, succeeds
    ]);

    const result = await settle(
      runAgent(
        GEMINI,
        '',
        [{ role: 'user', content: 'make a site' }],
        workspace(writes),
        {
          onActivity: () => undefined,
          onText: () => undefined,
          pacingMs: 0,
          hostedEndpoint: async () => HOSTED,
        },
        new AbortController().signal,
      ),
    );

    expect(result.text).toBe('done');
    expect(result.steps).toBe(2);
  });

  /** The property the whole design rests on. */
  it('does not write the file twice while recovering', async () => {
    const writes: string[] = [];
    replies([{ status: 200, body: WRITE_STEP }, { status: 429 }, { status: 200, body: ANSWER }]);

    await settle(
      runAgent(
        GEMINI,
        '',
        [{ role: 'user', content: 'make a site' }],
        workspace(writes),
        {
          onActivity: () => undefined,
          onText: () => undefined,
          pacingMs: 0,
          hostedEndpoint: async () => HOSTED,
        },
        new AbortController().signal,
      ),
    );

    expect(writes).toEqual(['index.html']);
  });

  it('paces the calls it makes, and never the first', async () => {
    const { count } = replies([{ status: 200, body: WRITE_STEP }, { status: 200, body: ANSWER }]);
    const started = Date.now();

    await settle(
      runAgent(
        GEMINI,
        '',
        [{ role: 'user', content: 'make a site' }],
        workspace([]),
        {
          onActivity: () => undefined,
          onText: () => undefined,
          pacingMs: 500,
          hostedEndpoint: async () => HOSTED,
        },
        new AbortController().signal,
      ),
    );

    expect(count()).toBe(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
  });
});

describe('a single-turn chat', () => {
  /**
   * Awaited directly, with no clock advanced: if the default pacing applied to
   * the first call this would never settle, because nothing would move the
   * fake timer along. Finishing *is* the assertion.
   */
  it('is not delayed by pacing, because there is nothing to pace', async () => {
    replies([{ status: 200, body: ANSWER }]);
    const started = Date.now();

    const result = await runAgent(
      GEMINI,
      '',
      [{ role: 'user', content: 'كيفك؟' }],
      workspace([]),
      {
        onActivity: () => undefined,
        onText: () => undefined,
        hostedEndpoint: async () => HOSTED,
      },
      new AbortController().signal,
    );

    expect(result.text).toBe('done');
    expect(Date.now() - started).toBe(0);
  });
});
