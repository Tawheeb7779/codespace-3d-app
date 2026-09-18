// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, complete, type ProviderConfig } from '@/lib/ai/provider';

/**
 * What a 5xx is allowed to hide.
 *
 * The hosted assistant answers 503 for five different reasons — an
 * unconfigured deployment, a Gemini key the provider refused, a session check
 * that could not be made, an allowance query that failed, a missing ledger
 * table — and each one carries its own message. The panel collapsed all five
 * into "Gemini is having trouble (HTTP 503). Try again.": the body was read and
 * then dropped on the floor.
 *
 * That sentence is wrong twice. It names Gemini for a fault that is often ours,
 * and it throws away the one piece of information that says which fault it is.
 * Everything here is about keeping the stage visible.
 */

const HOSTED = { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: {} };
const GEMINI: ProviderConfig = { kind: 'gemini', model: 'gemini-2.5-flash', baseUrl: '' };

/** Answer every request with one status and body, as the proxy would. */
function replyWith(status: number, body: string, contentType = 'application/json') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status, headers: { 'content-type': contentType } })),
  );
}

/** A hosted completion, returning whatever error it produced. */
async function hostedFailure(): Promise<ProviderError> {
  const error = await complete(
    GEMINI,
    '',
    'system',
    [{ role: 'user', content: 'هلا' }],
    [],
    new AbortController().signal,
    HOSTED,
  ).catch((caught: unknown) => caught);
  return error as ProviderError;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a 503 from the hosted proxy', () => {
  it('carries the stage the proxy named', async () => {
    replyWith(503, JSON.stringify({ message: 'The assistant is not configured. Contact the administrator.' }));

    const error = await hostedFailure();

    expect(error.message).toContain('The assistant is not configured');
  });

  it('still reports the status, so the class of failure is visible', async () => {
    replyWith(503, JSON.stringify({ message: 'Could not verify your session. Try again shortly.' }));

    const error = await hostedFailure();

    expect(error.message).toContain('HTTP 503');
    expect(error.message).toContain('Could not verify your session');
  });

  /** The five proxy messages must each survive, or the diagnosis is lost. */
  it.each([
    'The assistant is not configured. Contact the administrator.',
    'The assistant is not configured correctly. Contact the administrator.',
    'Could not verify your session. Try again shortly.',
    'The assistant is unavailable right now. Try again shortly.',
    'The assistant failed. Try again.',
  ])('distinguishes %s', async (message) => {
    replyWith(503, JSON.stringify({ message }));

    const error = await hostedFailure();

    expect(error.message).toContain(message.split('.')[0]);
  });

  it('is classified as a server fault, so retry advice stays correct', async () => {
    replyWith(503, JSON.stringify({ message: 'The assistant is unavailable right now.' }));

    expect((await hostedFailure()).kind).toBe('server');
  });

  it('reads Google\'s nested shape too', async () => {
    replyWith(500, JSON.stringify({ error: { message: 'Internal error encountered.' } }));

    expect((await hostedFailure()).message).toContain('Internal error encountered');
  });

  it('falls back to the bare status when the body explains nothing', async () => {
    replyWith(502, 'upstream gateway exploded', 'text/plain');

    const error = await hostedFailure();

    expect(error.message).toContain('HTTP 502');
    expect(error.message).toContain('Try again');
  });

  it('survives a body that is not JSON at all', async () => {
    replyWith(503, '<html><body>Service Unavailable</body></html>', 'text/html');

    const error = await hostedFailure();

    expect(error.kind).toBe('server');
    expect(error.message).toContain('HTTP 503');
  });

  /** A provider answering with a page must not fill the panel. */
  it('caps a very long explanation', async () => {
    replyWith(503, JSON.stringify({ message: 'x'.repeat(5_000) }));

    expect((await hostedFailure()).message.length).toBeLessThan(400);
  });

  it('collapses newlines, so the panel gets one line', async () => {
    replyWith(503, JSON.stringify({ message: 'first line\n\nsecond line' }));

    const error = await hostedFailure();

    expect(error.message).not.toContain('\n');
    expect(error.message).toContain('first line second line');
  });
});

describe('what a 5xx must never leak', () => {
  it('does not echo a credential the proxy mistakenly included', async () => {
    replyWith(503, JSON.stringify({ message: 'The assistant is not configured.', key: 'AIzaSECRET' }));

    // Only `message` is read; no other field of the body reaches the panel.
    expect((await hostedFailure()).message).not.toContain('AIzaSECRET');
  });
});

describe('statuses that are not 5xx are unaffected', () => {
  it('still reports a rejected key as unauthorized', async () => {
    replyWith(401, JSON.stringify({ error: { message: 'API key not valid' } }));

    const error = await hostedFailure();

    expect(error.kind).toBe('unauthorized');
    expect(error.message).toContain('rejected the API key');
  });

  it('still reports a rate limit as rate-limited', async () => {
    replyWith(429, JSON.stringify({ message: 'The assistant is busy.' }));

    expect((await hostedFailure()).kind).toBe('rate-limited');
  });

  it('still passes a 400 through as a request problem', async () => {
    replyWith(400, JSON.stringify({ message: 'That model is not available here.' }));

    const error = await hostedFailure();

    expect(error.kind).toBe('request');
    expect(error.message).toContain('That model is not available here');
  });
});
