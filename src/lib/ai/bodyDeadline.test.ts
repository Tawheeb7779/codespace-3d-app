// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderError,
  REQUEST_TIMEOUT_MS,
  complete,
  forgetStreamingRefusals,
  type ProviderConfig,
} from '@/lib/ai/provider';

/**
 * What happens after the headers arrive.
 *
 * `fetch` settles on the response line, not on the body, so a deadline
 * released there covers only the easy half of a request. A provider that
 * answered `200 OK` and then stopped sending left `response.text()` with
 * nothing to end it: no deadline, no abort, no error — the panel simply stayed
 * on "processing" until the tab was closed. That is the failure mode with no
 * message attached to it, and the one a user cannot tell from a hung app.
 *
 * Every case here delivers real headers and then stalls the body, so what is
 * under test is the deadline's *ownership* rather than its value. The stalls
 * are driven by fake timers: waiting out the real two minutes would make this
 * suite useless.
 */

const OPENAI: ProviderConfig = { kind: 'openai', model: 'm', baseUrl: 'http://provider.test/v1' };
const GEMINI: ProviderConfig = { kind: 'gemini', model: 'gemini-2.5-flash', baseUrl: '' };

const chunk = (delta: unknown, extra: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`;
const DONE = 'data: [DONE]\n\n';

/**
 * A body that opens, optionally says something, and then never finishes.
 *
 * `cancel` matters: aborting the request must actually release the reader, and
 * a stream that ignored cancellation would hang the test rather than fail it.
 */
function stalling(contentType: string, opening: string[] = []) {
  let cancelled = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          const encoder = new TextEncoder();
          for (const frame of opening) controller.enqueue(encoder.encode(frame));
          // And then nothing, deliberately: the stream is never closed.
        },
        cancel() {
          cancelled = true;
        },
      });
      // What a real `fetch` does, and the whole point of the test: aborting the
      // request rejects the pending body read. A stub that ignored the signal
      // would hang whether or not the deadline reached the body, which is to
      // say it would test nothing.
      init.signal?.addEventListener('abort', () => {
        cancelled = true;
        try {
          stream?.error(new DOMException('Aborted', 'AbortError'));
        } catch {
          // Already closed or errored; nothing left to interrupt.
        }
      });
      return new Response(body, { status: 200, headers: { 'content-type': contentType } });
    }),
  );
  return { wasCancelled: () => cancelled };
}

/** Run `complete`, advancing fake time past the deadline while it waits. */
async function raceTheDeadline<T>(run: () => Promise<T>): Promise<unknown> {
  const pending = run().then(
    (value) => ({ ok: true, value }) as const,
    (error) => ({ ok: false, error }) as const,
  );
  await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1_000);
  const settled = await pending;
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
// Test B — a genuinely stalled request terminates predictably
// ---------------------------------------------------------------------------

describe('a whole-response body that never finishes', () => {
  it('ends as a timeout rather than waiting forever', async () => {
    stalling('application/json');

    await expect(
      raceTheDeadline(() =>
        complete(OPENAI, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal),
      ),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('reports the stage as a timeout, not as a malformed answer', async () => {
    stalling('application/json');

    const error = await raceTheDeadline(() =>
      complete(OPENAI, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal),
    ).catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('timeout');
  });

  it('releases the body rather than leaving the read open', async () => {
    const { wasCancelled } = stalling('application/json');

    await raceTheDeadline(() =>
      complete(OPENAI, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal),
    ).catch(() => undefined);

    expect(wasCancelled()).toBe(true);
  });

  it('does the same on the hosted Gemini path', async () => {
    stalling('application/json');

    const error = await raceTheDeadline(() =>
      complete(
        GEMINI,
        '',
        'system',
        [{ role: 'user', content: 'hi' }],
        [],
        new AbortController().signal,
        { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: { authorization: 'Bearer t' } },
      ),
    ).catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('timeout');
  });
});

describe('a stream that opens and then goes quiet', () => {
  it('ends as a timeout once the deadline passes', async () => {
    stalling('text/event-stream', [chunk({ content: 'half an ans' })]);

    const error = await raceTheDeadline(() =>
      complete(
        OPENAI,
        'key',
        'system',
        [{ role: 'user', content: 'hi' }],
        [],
        new AbortController().signal,
        null,
        { onText: () => undefined },
      ),
    ).catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('timeout');
  });

  it('still delivered what had arrived, so the partial answer is not lost', async () => {
    stalling('text/event-stream', [chunk({ content: 'half an ans' })]);
    const seen: string[] = [];

    await raceTheDeadline(() =>
      complete(
        OPENAI,
        'key',
        'system',
        [{ role: 'user', content: 'hi' }],
        [],
        new AbortController().signal,
        null,
        { onText: (text) => seen.push(text) },
      ),
    ).catch(() => undefined);

    expect(seen).toEqual(['half an ans']);
  });
});

// ---------------------------------------------------------------------------
// Test G — cancelling reads as cancellation, never as a provider fault
// ---------------------------------------------------------------------------

describe('pressing Stop', () => {
  it('rejects as an AbortError, not as a provider failure', async () => {
    stalling('text/event-stream', [chunk({ content: 'writing' })]);
    const controller = new AbortController();

    const pending = complete(
      OPENAI,
      'key',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      controller.signal,
      null,
      { onText: () => undefined },
    ).catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    const error = await pending;

    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe('AbortError');
  });

  it('is not reported as a timeout, which would blame the provider', async () => {
    stalling('application/json');
    const controller = new AbortController();

    const pending = complete(
      OPENAI,
      'key',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      controller.signal,
    ).catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    const error = await pending;

    expect(error).not.toBeInstanceOf(ProviderError);
  });
});

// ---------------------------------------------------------------------------
// Test D — a finished stream does not leave the client waiting
// ---------------------------------------------------------------------------

describe('a stream that finishes properly', () => {
  /** Real timers here: these must complete on their own, not be pushed along. */
  beforeEach(() => {
    vi.useRealTimers();
  });

  function replyWith(frames: string[], contentType = 'text/event-stream') {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                const encoder = new TextEncoder();
                for (const frame of frames) controller.enqueue(encoder.encode(frame));
                controller.close();
              },
            }),
            { status: 200, headers: { 'content-type': contentType } },
          ),
      ),
    );
  }

  it('returns as soon as the sentinel arrives', async () => {
    replyWith([chunk({ content: 'done' }), DONE]);

    const result = await complete(
      OPENAI,
      'key',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      null,
      { onText: () => undefined },
    );

    expect(result.text).toBe('done');
  });

  /** A provider that reports a finish reason and simply closes is finished. */
  it('returns on a finish reason even without the sentinel', async () => {
    replyWith([chunk({ content: 'done' }, { finish_reason: 'stop' })]);

    const result = await complete(
      OPENAI,
      'key',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      null,
      { onText: () => undefined },
    );

    expect(result.stopReason).toBe('stop');
    expect(result.text).toBe('done');
  });

  it('leaves no timer armed once it has returned', async () => {
    replyWith([chunk({ content: 'done' }), DONE]);
    vi.useFakeTimers();

    await complete(
      OPENAI,
      'key',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      null,
      { onText: () => undefined },
    );

    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('leaves no timer armed after a whole-response reply either', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    vi.useFakeTimers();

    await complete(OPENAI, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal);

    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  /**
   * A 400 rather than a 500, deliberately: a 5xx is transient and is now
   * retried, so it legitimately arms a backoff timer before it settles. What
   * this case is about is the deadline, and a permanent failure is the one that
   * proves it disarms.
   */
  it('leaves no timer armed after a failure, so an error cannot keep the tab busy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'nope' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    vi.useFakeTimers();

    await complete(OPENAI, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal).catch(
      () => undefined,
    );

    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// Tests A and C — the first hosted request, end to end through the transport
// ---------------------------------------------------------------------------

describe('a first hosted Gemini request', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('produces visible assistant text from accumulated deltas', async () => {
    // Split across three deltas on purpose: what is under test is that the
    // panel is handed the accumulated text, not each fragment on its own.
    const frames = [chunk({ content: 'Elvo' }), chunk({ content: 'Code ' }), chunk({ content: 'AI OK' }), DONE];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                const encoder = new TextEncoder();
                for (const frame of frames) controller.enqueue(encoder.encode(frame));
                controller.close();
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
      ),
    );
    const seen: string[] = [];

    const result = await complete(
      GEMINI,
      '',
      'system',
      [{ role: 'user', content: 'Reply with exactly: ElvoCode AI OK' }],
      [],
      new AbortController().signal,
      { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: { authorization: 'Bearer t' } },
      { onText: (text) => seen.push(text) },
    );

    expect(result.text).toBe('ElvoCode AI OK');
    // Cumulative, so the last value the panel was given is the whole answer.
    expect(seen[seen.length - 1]).toBe('ElvoCode AI OK');
    expect(seen.length).toBeGreaterThan(1);
  });

  it('sends the session header and never a provider key', async () => {
    let seenInit: RequestInit | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        seenInit = init;
        return new Response(`${chunk({ content: 'ok' })}${DONE}`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    );

    await complete(
      GEMINI,
      'a-key-that-must-not-travel',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: { authorization: 'Bearer session' } },
      { onText: () => undefined },
    );

    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer session');
    expect(JSON.stringify(seenInit)).not.toContain('a-key-that-must-not-travel');
  });

  it('asks for a stream, which is what the proxy forwards', async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(`${chunk({ content: 'ok' })}${DONE}`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    );

    await complete(
      GEMINI,
      '',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: {} },
      { onText: () => undefined },
    );

    expect(body.stream).toBe(true);
    expect(body.model).toBe('gemini-2.5-flash');
  });
});
