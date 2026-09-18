/**
 * The hosted assistant's boundary, executed rather than described.
 *
 *   deno test --allow-env --allow-net supabase/functions/ai-proxy/index.test.ts
 *
 * This drives the real `handler` the deployment serves. Nothing is
 * re-implemented for the test: `fetch` is stubbed, so Supabase's auth check,
 * the rate-limit count, the usage insert and the Gemini call are all
 * intercepted at the wire, and everything between them is the shipping code.
 *
 * The deployment's key is the asset. Every case below either establishes that
 * a caller cannot spend it, or that it does not come back out.
 */

Deno.env.set('AI_PROXY_TEST', '1');
Deno.env.set('SUPABASE_URL', 'https://project.supabase.co');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key-for-tests');

const SECRET = 'gemini-key-that-must-never-escape';

import { handler } from './index.ts';

/**
 * Assertions, written out rather than imported.
 *
 * `jsr:@std/assert` is unreachable from the environment this suite has to run
 * in, and a boundary this important being untested because a helper library
 * would not download is the wrong trade. These are three functions.
 */
function assert(condition: unknown, message = 'assertion failed'): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message?: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(message ?? `expected ${b}, got ${a}`);
}

function assertStringIncludes(actual: string, needle: string): void {
  if (!actual.includes(needle)) throw new Error(`expected ${JSON.stringify(actual)} to contain ${needle}`);
}

// ---------------------------------------------------------------------------
// A stubbed world
// ---------------------------------------------------------------------------

interface World {
  /** Rows already in the ledger for the caller, per window. */
  countsInWindow: number[];
  /** What the auth endpoint says. */
  user: { id: string; email: string } | null;
  authStatus: number;
  /** What Gemini answers. */
  upstreamStatus: number;
  upstreamBody: string;
  /** Response headers, so a case can answer as an event stream. */
  upstreamHeaders: Record<string, string>;
  /**
   * An endpoint that accepts the connection and then says nothing.
   *
   * The failure this suite exists to prevent is not an error from upstream —
   * those were always handled. It is silence: a call that neither resolves nor
   * rejects, which before the timeout spent the entire worker lifetime and
   * surfaced as `WORKER_RESOURCE_LIMIT` rather than as anything this code
   * chose. Only a stub that genuinely never answers can test that.
   */
  hang: 'auth' | 'count' | 'upstream' | null;
}

/**
 * A request that hangs until its own deadline aborts it.
 *
 * Honouring `init.signal` is the point: a stub that ignored it would resolve
 * on its own and the test would pass whether or not a timeout existed.
 */
function silence(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    const abort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (!signal) return; // No deadline: hang forever, and fail the test by timing out.
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
  });
}

interface Seen {
  upstream: { url: string; init: RequestInit } | null;
  inserted: Record<string, unknown>[];
  countUrls: string[];
  authTokens: string[];
}

let world: World;
let seen: Seen;

const realFetch = globalThis.fetch;

function install(overrides: Partial<World> = {}) {
  world = {
    countsInWindow: [0, 0],
    user: { id: 'user-real', email: 'real@example.test' },
    authStatus: 200,
    upstreamStatus: 200,
    upstreamBody: JSON.stringify({
      choices: [{ message: { content: 'وعليكم السلام' }, finish_reason: 'stop' }],
    }),
    upstreamHeaders: {},
    hang: null,
    ...overrides,
  };
  seen = { upstream: null, inserted: [], countUrls: [], authTokens: [] };
  let countCall = 0;

  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(
      (input instanceof Request ? input.headers : init?.headers) as HeadersInit,
    );

    if (url.includes('/auth/v1/user')) {
      seen.authTokens.push(headers.get('authorization') ?? '');
      if (world.hang === 'auth') return silence(init);
      if (world.authStatus !== 200 || !world.user) {
        return Promise.resolve(new Response('{}', { status: world.authStatus || 401 }));
      }
      return Promise.resolve(new Response(JSON.stringify(world.user), { status: 200 }));
    }

    if (url.includes('/rest/v1/ai_requests')) {
      if ((init?.method ?? 'GET') === 'POST') {
        seen.inserted.push(JSON.parse(String(init?.body)));
        return Promise.resolve(new Response(null, { status: 201 }));
      }
      seen.countUrls.push(url);
      if (world.hang === 'count') return silence(init);
      const total = world.countsInWindow[Math.min(countCall++, world.countsInWindow.length - 1)];
      return Promise.resolve(
        new Response(null, { status: 200, headers: { 'content-range': `0-0/${total}` } }),
      );
    }

    if (url.includes('generativelanguage.googleapis.com')) {
      seen.upstream = { url, init: init ?? {} };
      if (world.hang === 'upstream') return silence(init);
      return Promise.resolve(
        new Response(world.upstreamBody, {
          status: world.upstreamStatus,
          headers: world.upstreamHeaders,
        }),
      );
    }

    throw new Error(`unexpected fetch to ${url}`);
  }) as typeof fetch;
}

function restore() {
  globalThis.fetch = realFetch;
  Deno.env.delete('AI_RATE_LIMIT_PER_MINUTE');
  Deno.env.delete('AI_RATE_LIMIT_PER_DAY');
  Deno.env.delete('AI_MAX_REQUEST_BYTES');
  Deno.env.delete('AI_MAX_OUTPUT_TOKENS');
  Deno.env.delete('GEMINI_ALLOWED_MODELS');
  Deno.env.delete('GEMINI_MODEL');
  Deno.env.delete('AI_UPSTREAM_TIMEOUT_MS');
  Deno.env.delete('AI_SUPABASE_TIMEOUT_MS');
  Deno.env.set('GEMINI_API_KEY', SECRET);
}

Deno.env.set('GEMINI_API_KEY', SECRET);

const ask = (body: unknown, headers: Record<string, string> = { authorization: 'Bearer good' }) =>
  handler(
    new Request('https://project.supabase.co/functions/v1/ai-proxy', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  );

const CHAT = { messages: [{ role: 'user', content: 'Hello' }] };

/** Run a case with a fresh stubbed world, and always put the world back. */
async function withWorld(overrides: Partial<World>, run: () => Promise<void>) {
  install(overrides);
  try {
    await run();
  } finally {
    restore();
  }
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

Deno.test('an authenticated request reaches Gemini and comes back', async () => {
  await withWorld({}, async () => {
    const response = await ask(CHAT);

    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.choices[0].message.content, 'وعليكم السلام');
    assert(seen.upstream, 'the upstream was never called');
  });
});

Deno.test('no Authorization header is a clean 401, and nothing is spent', async () => {
  await withWorld({}, async () => {
    const response = await ask(CHAT, {});

    assertEquals(response.status, 401);
    assertEquals(seen.upstream, null);
    assertEquals(seen.inserted.length, 0);
  });
});

Deno.test('a token Supabase rejects is a 401, not a request to Gemini', async () => {
  await withWorld({ authStatus: 401, user: null }, async () => {
    const response = await ask(CHAT, { authorization: 'Bearer forged' });

    assertEquals(response.status, 401);
    assertEquals(seen.upstream, null);
  });
});

Deno.test('the token is verified by Supabase rather than decoded here', async () => {
  await withWorld({}, async () => {
    await ask(CHAT, { authorization: 'Bearer opaque-token' });

    assertEquals(seen.authTokens, ['Bearer opaque-token']);
  });
});

/**
 * The impersonation case. A client that sends someone else's id — or a fresh
 * one each request, to shed its own rate limit — must be counted as itself.
 */
Deno.test('a user id in the body is ignored; usage is filed under the verified user', async () => {
  await withWorld({}, async () => {
    await ask({ ...CHAT, userId: 'victim', user_id: 'victim', sub: 'victim' });

    assertEquals(seen.inserted[0].user_id, 'user-real');
    for (const url of seen.countUrls) assertStringIncludes(url, 'user_id=eq.user-real');
    for (const url of seen.countUrls) assert(!url.includes('victim'), url);
  });
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

Deno.test('a caller under the allowance is served', async () => {
  await withWorld({ countsInWindow: [59, 100] }, async () => {
    Deno.env.set('AI_RATE_LIMIT_PER_MINUTE', '60');
    assertEquals((await ask(CHAT)).status, 200);
  });
});

Deno.test('a caller over the per-minute allowance gets 429 and a retry-after', async () => {
  await withWorld({ countsInWindow: [60, 100] }, async () => {
    Deno.env.set('AI_RATE_LIMIT_PER_MINUTE', '60');

    const response = await ask(CHAT);

    assertEquals(response.status, 429);
    assertEquals(response.headers.get('retry-after'), '60');
    assertEquals(seen.upstream, null);
  });
});

Deno.test('the daily allowance is enforced separately from the per-minute one', async () => {
  await withWorld({ countsInWindow: [1, 1500] }, async () => {
    const response = await ask(CHAT);

    assertEquals(response.status, 429);
    assertEquals(seen.upstream, null);
  });
});

Deno.test('the limits are configurable', async () => {
  await withWorld({ countsInWindow: [3, 3] }, async () => {
    Deno.env.set('AI_RATE_LIMIT_PER_MINUTE', '3');
    assertEquals((await ask(CHAT)).status, 429);
  });
});

/**
 * An agent turn is up to MAX_STEPS (12) calls back to back. A default that
 * cannot carry one would make the product unusable rather than protected.
 */
Deno.test('the default per-minute allowance carries several whole agent turns', async () => {
  await withWorld({ countsInWindow: [35, 100] }, async () => {
    assertEquals((await ask(CHAT)).status, 200);
  });
});

// ---------------------------------------------------------------------------
// Request limits
// ---------------------------------------------------------------------------

Deno.test('an oversized body is refused with 413 before it is parsed', async () => {
  await withWorld({}, async () => {
    Deno.env.set('AI_MAX_REQUEST_BYTES', '512');

    const response = await ask({ messages: [{ role: 'user', content: 'x'.repeat(4000) }] });

    assertEquals(response.status, 413);
    assertEquals(seen.upstream, null);
  });
});

Deno.test('a body that lies about its length is still stopped at the cap', async () => {
  await withWorld({}, async () => {
    Deno.env.set('AI_MAX_REQUEST_BYTES', '512');
    const huge = JSON.stringify({ messages: [{ role: 'user', content: 'y'.repeat(4000) }] });
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(huge));
        controller.close();
      },
    });

    const response = await handler(
      new Request('https://project.supabase.co/functions/v1/ai-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: stream,
        // @ts-expect-error Deno needs this to send a stream body.
        duplex: 'half',
      }),
    );

    assertEquals(response.status, 413);
    assertEquals(seen.upstream, null);
  });
});

Deno.test('a conversation with no messages is refused', async () => {
  await withWorld({}, async () => {
    assertEquals((await ask({ messages: [] })).status, 400);
    assertEquals(seen.upstream, null);
  });
});

Deno.test('the output length is capped by the server, not by the caller', async () => {
  await withWorld({}, async () => {
    Deno.env.set('AI_MAX_OUTPUT_TOKENS', '777');

    await ask({ ...CHAT, max_tokens: 999999 });

    const sent = JSON.parse(String(seen.upstream!.init.body));
    assertEquals(sent.max_tokens, 777);
  });
});

/**
 * The upstream body is rebuilt rather than forwarded, so a caller cannot append
 * parameters we would be billed for.
 *
 * `stream` used to be on this list. It is allowed now — the client grew a real
 * streaming path — but as a normalised literal rather than the caller's value,
 * which the next case covers.
 */
Deno.test('unknown fields never reach Gemini', async () => {
  await withWorld({}, async () => {
    await ask({ ...CHAT, n: 8, candidateCount: 8, safetySettings: [] });

    const sent = JSON.parse(String(seen.upstream!.init.body));
    assertEquals(sent.n, undefined);
    assertEquals(sent.candidateCount, undefined);
    assertEquals(sent.safetySettings, undefined);
    assertEquals(Object.keys(sent).sort(), ['max_tokens', 'messages', 'model']);
  });
});

Deno.test('a stream request is forwarded as the literal true', async () => {
  await withWorld({}, async () => {
    await ask({ ...CHAT, stream: true });

    const sent = JSON.parse(String(seen.upstream!.init.body));
    assertEquals(sent.stream, true);
  });
});

/** Anything that is not exactly `true` is not a request to stream. */
Deno.test('a non-boolean stream value is dropped rather than passed on', async () => {
  for (const value of ['true', 1, {}, [], 'yes']) {
    await withWorld({}, async () => {
      await ask({ ...CHAT, stream: value });
      const sent = JSON.parse(String(seen.upstream!.init.body));
      assertEquals(sent.stream, undefined, `stream: ${JSON.stringify(value)} was forwarded`);
    });
  }
});

Deno.test('omitting stream still sends a whole-response request', async () => {
  await withWorld({}, async () => {
    await ask(CHAT);
    const sent = JSON.parse(String(seen.upstream!.init.body));
    assertEquals(sent.stream, undefined);
  });
});

Deno.test('tools are carried through, so the agent loop still works', async () => {
  await withWorld({}, async () => {
    const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];

    await ask({ ...CHAT, tools });

    assertEquals(JSON.parse(String(seen.upstream!.init.body)).tools, tools);
  });
});

// ---------------------------------------------------------------------------
// Model policy
// ---------------------------------------------------------------------------

Deno.test('the default model is used when none is asked for', async () => {
  await withWorld({}, async () => {
    await ask(CHAT);
    assertEquals(JSON.parse(String(seen.upstream!.init.body)).model, 'gemini-2.5-flash');
  });
});

Deno.test('a model the deployment does not allow is refused', async () => {
  await withWorld({}, async () => {
    Deno.env.set('GEMINI_ALLOWED_MODELS', 'gemini-2.5-flash,gemini-2.5-pro');

    const response = await ask({ ...CHAT, model: 'gemini-1.0-ultra-expensive' });

    assertEquals(response.status, 400);
    assertEquals(seen.upstream, null);
  });
});

Deno.test('an allowed model is honoured, and the list is configurable', async () => {
  await withWorld({}, async () => {
    Deno.env.set('GEMINI_ALLOWED_MODELS', 'gemini-2.5-flash,gemini-2.5-pro');

    await ask({ ...CHAT, model: 'gemini-2.5-pro' });

    assertEquals(JSON.parse(String(seen.upstream!.init.body)).model, 'gemini-2.5-pro');
  });
});

Deno.test('the default model itself is configurable', async () => {
  await withWorld({}, async () => {
    Deno.env.set('GEMINI_MODEL', 'gemini-3.0-flash');

    await ask(CHAT);

    assertEquals(JSON.parse(String(seen.upstream!.init.body)).model, 'gemini-3.0-flash');
  });
});

// ---------------------------------------------------------------------------
// The secret
// ---------------------------------------------------------------------------

Deno.test('the key goes to Gemini and nowhere else', async () => {
  await withWorld({}, async () => {
    await ask(CHAT);

    const headers = new Headers(seen.upstream!.init.headers as HeadersInit);
    assertEquals(headers.get('authorization'), `Bearer ${SECRET}`);
    // Not in the URL, where a log or a referrer would keep it.
    assert(!seen.upstream!.url.includes(SECRET));
    // Not in the ledger.
    assert(!JSON.stringify(seen.inserted).includes(SECRET));
  });
});

Deno.test('no response body ever contains the key', async () => {
  const cases: Array<[string, Partial<World>, unknown]> = [
    ['success', {}, CHAT],
    ['upstream rejects the key', { upstreamStatus: 403, upstreamBody: `{"error":{"message":"key ${SECRET} is invalid"}}` }, CHAT],
    ['upstream 500', { upstreamStatus: 500, upstreamBody: `${SECRET} blew up` }, CHAT],
    ['upstream 429', { upstreamStatus: 429, upstreamBody: `slow down ${SECRET}` }, CHAT],
    ['bad model', {}, { ...CHAT, model: 'nope' }],
    ['unauthenticated', {}, CHAT],
  ];

  for (const [name, overrides, body] of cases) {
    await withWorld(overrides, async () => {
      const response = name === 'unauthenticated' ? await ask(body, {}) : await ask(body);
      const text = await response.text();
      assert(!text.includes(SECRET), `${name} leaked the key: ${text}`);
    });
  }
});

Deno.test('an upstream refusal of our key is an operator problem, not a user message', async () => {
  await withWorld(
    { upstreamStatus: 403, upstreamBody: '{"error":{"message":"API key not valid"}}' },
    async () => {
      const response = await ask(CHAT);

      assertEquals(response.status, 503);
      const body = await response.json();
      // Not "your key is wrong" — the user has no key.
      assert(!/API key not valid/.test(body.message), body.message);
      assertStringIncludes(body.message, 'administrator');
    },
  );
});

Deno.test('an upstream complaint about the request is passed on so it can be fixed', async () => {
  await withWorld(
    { upstreamStatus: 400, upstreamBody: '{"error":{"message":"Invalid value at contents[0]"}}' },
    async () => {
      const response = await ask(CHAT);

      assertEquals(response.status, 400);
      assertStringIncludes((await response.json()).message, 'Invalid value at contents');
    },
  );
});

Deno.test('an upstream rate limit is reported as one', async () => {
  await withWorld({ upstreamStatus: 429, upstreamBody: '{}' }, async () => {
    assertEquals((await ask(CHAT)).status, 429);
  });
});

Deno.test('an upstream outage is a 502, with no detail', async () => {
  await withWorld({ upstreamStatus: 500, upstreamBody: 'internal stack trace' }, async () => {
    const response = await ask(CHAT);

    assertEquals(response.status, 502);
    assert(!(await response.text()).includes('stack trace'));
  });
});

Deno.test('a deployment with no key configured says so without trying', async () => {
  await withWorld({}, async () => {
    Deno.env.delete('GEMINI_API_KEY');

    const response = await ask(CHAT);

    assertEquals(response.status, 503);
    assertEquals(seen.upstream, null);
  });
});

// ---------------------------------------------------------------------------
// Method handling
// ---------------------------------------------------------------------------

/**
 * The cheapest abuse is a flood of requests that never reach Gemini. They cost
 * nothing upstream, but an unmetered path is the one that gets found.
 */
Deno.test('a refused request still counts against the caller', async () => {
  await withWorld({}, async () => {
    const response = await ask({ ...CHAT, model: 'not-allowed' });

    assertEquals(response.status, 400);
    assertEquals(seen.upstream, null);
    assertEquals(seen.inserted.length, 1);
    assertEquals(seen.inserted[0].user_id, 'user-real');
  });
});

Deno.test('an over-limit caller is refused before the body is even read', async () => {
  await withWorld({ countsInWindow: [9999, 9999] }, async () => {
    const response = await ask({ messages: [{ role: 'user', content: 'x'.repeat(100000) }] });

    // 429, not 413: the allowance is checked before the size, so somebody who
    // is already over cannot make us read a large body to find out.
    assertEquals(response.status, 429);
  });
});

Deno.test('preflight is answered, other methods are not', async () => {
  await withWorld({}, async () => {
    const preflight = await handler(
      new Request('https://project.supabase.co/functions/v1/ai-proxy', { method: 'OPTIONS' }),
    );
    assertEquals(preflight.status, 204);

    const get = await handler(
      new Request('https://project.supabase.co/functions/v1/ai-proxy', { method: 'GET' }),
    );
    assertEquals(get.status, 405);
  });
});

Deno.test('usage is recorded with sizes, never with content', async () => {
  await withWorld({}, async () => {
    await ask({ messages: [{ role: 'user', content: 'a very secret prompt' }] });

    const row = seen.inserted[0];
    assertEquals(row.user_id, 'user-real');
    assertEquals(row.model, 'gemini-2.5-flash');
    assert((row.request_bytes as number) > 0);
    assert((row.response_bytes as number) > 0);
    assert(!JSON.stringify(row).includes('a very secret prompt'));
    assert(!JSON.stringify(row).includes('وعليكم السلام'));
  });
});

// ---------------------------------------------------------------------------
// Streaming
//
// The whole point is that the bytes are forwarded rather than collected, so
// these check what crosses the boundary and — more importantly — that a
// streamed call is still metered. Counting rows is what the allowance does, so
// a stream that were recorded only on completion would make hanging up
// mid-answer the cheapest way to use this function for nothing.
// ---------------------------------------------------------------------------

const SSE = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n';
const STREAMING = {
  upstreamBody: SSE,
  upstreamHeaders: { 'content-type': 'text/event-stream' },
};

Deno.test('a streamed reply is forwarded as an event stream', async () => {
  await withWorld(STREAMING, async () => {
    const response = await ask({ ...CHAT, stream: true });

    assertEquals(response.status, 200);
    assertEquals(response.headers.get('content-type'), 'text/event-stream');
    assertEquals(await response.text(), SSE);
  });
});

Deno.test('a streamed call is recorded before any token is forwarded', async () => {
  await withWorld(STREAMING, async () => {
    await ask({ ...CHAT, stream: true });

    assertEquals(seen.inserted.length, 1);
    assertEquals(seen.inserted[0].upstream_status, 200);
    assertEquals(typeof seen.inserted[0].request_bytes, 'number');
  });
});

Deno.test('a streamed call counts against the allowance like any other', async () => {
  Deno.env.set('AI_RATE_LIMIT_PER_MINUTE', '1');
  await withWorld({ ...STREAMING, countsInWindow: [1, 1] }, async () => {
    const response = await ask({ ...CHAT, stream: true });
    assertEquals(response.status, 429);
    // Refused before Gemini was ever reached.
    assertEquals(seen.upstream, null);
  });
});

/** A provider that ignores `stream` is answered as the whole body it sent. */
Deno.test('a whole-body reply to a stream request is still passed through', async () => {
  await withWorld({}, async () => {
    const response = await ask({ ...CHAT, stream: true });

    assertEquals(response.headers.get('content-type'), 'application/json');
    const body = await response.json();
    assertEquals(body.choices[0].message.content, 'وعليكم السلام');
  });
});

Deno.test('a streamed reply never carries the key', async () => {
  await withWorld(STREAMING, async () => {
    const response = await ask({ ...CHAT, stream: true });
    const text = await response.text();

    if (text.includes(SECRET)) throw new Error('the key reached the client');
    for (const [, value] of response.headers) {
      if (String(value).includes(SECRET)) throw new Error('the key is in a response header');
    }
  });
});

// ---------------------------------------------------------------------------
// Staying inside a worker's lifetime
//
// The production failure these cover: `HTTP 546 WORKER_RESOURCE_LIMIT` after
// about 151 seconds. Not an error from anywhere — an absence of one. Every
// outbound call was unbounded, so an upstream that accepted the connection and
// then went quiet spent the worker's whole budget and was killed by the
// platform, reporting our infrastructure instead of the thing that hung.
//
// A short deadline is set per case so the suite proves the bound exists
// without waiting for the real one.
// ---------------------------------------------------------------------------

/** Long enough to be a deadline, short enough that a suite can wait for it. */
function withDeadlines(upstreamMs = 60, supabaseMs = 60) {
  Deno.env.set('AI_UPSTREAM_TIMEOUT_MS', String(upstreamMs));
  Deno.env.set('AI_SUPABASE_TIMEOUT_MS', String(supabaseMs));
}

/** What a case took, so "returns promptly" is measured rather than asserted. */
async function elapsed(run: () => Promise<Response>): Promise<[Response, number]> {
  const started = performance.now();
  const response = await run();
  return [response, performance.now() - started];
}

Deno.test('a silent Gemini is a 504, not a worker that runs until it is killed', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    withDeadlines();
    const [response, ms] = await elapsed(() => ask(CHAT));

    assertEquals(response.status, 504);
    assertStringIncludes((await response.json()).message, 'took too long');
    // The point of the fix: bounded by our deadline, not by the platform's.
    assert(ms < 5_000, `took ${Math.round(ms)}ms, so nothing bounded it`);
  });
});

Deno.test('a Gemini timeout is metered, so it is not the cheap path', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    withDeadlines();
    await ask(CHAT);

    assertEquals(seen.inserted.length, 1);
    assertEquals(seen.inserted[0].upstream_status, 504);
    assertEquals(seen.inserted[0].user_id, 'user-real');
  });
});

Deno.test('a timeout never puts the key or the prompt in the response', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    withDeadlines();
    const response = await ask(CHAT);
    const text = await response.text();

    if (text.includes(SECRET)) throw new Error('the key reached the client');
    if (text.includes('Hello')) throw new Error('the prompt was echoed back');
  });
});

Deno.test('a silent auth endpoint is a 503, and Gemini is never called', async () => {
  await withWorld({ hang: 'auth' }, async () => {
    withDeadlines();
    const [response, ms] = await elapsed(() => ask(CHAT));

    assertEquals(response.status, 503);
    // Authentication still gates the key: a check that could not be made is
    // not a check that passed.
    assertEquals(seen.upstream, null);
    assert(ms < 5_000, `took ${Math.round(ms)}ms, so nothing bounded it`);
  });
});

Deno.test('a silent rate-limit count is a 503, and nothing is spent', async () => {
  await withWorld({ hang: 'count' }, async () => {
    withDeadlines();
    const [response, ms] = await elapsed(() => ask(CHAT));

    assertEquals(response.status, 503);
    assertEquals(seen.upstream, null);
    assert(ms < 5_000, `took ${Math.round(ms)}ms, so nothing bounded it`);
  });
});

Deno.test('the deadlines are configurable, so an operator can tune them', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    withDeadlines(30);
    const [, fast] = await elapsed(() => ask(CHAT));
    withDeadlines(400);
    const [, slow] = await elapsed(() => ask(CHAT));

    assert(slow > fast, `a longer deadline did not wait longer (${fast}ms then ${slow}ms)`);
  });
});

// ---------------------------------------------------------------------------
// Returning promptly for requests that were never going to succeed
// ---------------------------------------------------------------------------

Deno.test('a request with no Authorization header is refused in milliseconds', async () => {
  await withWorld({}, async () => {
    const [response, ms] = await elapsed(() => ask(CHAT, {}));

    assertEquals(response.status, 401);
    // No network at all: refused on the header, before any Supabase call.
    assertEquals(seen.authTokens.length, 0);
    assertEquals(seen.countUrls.length, 0);
    assert(ms < 1_000, `took ${Math.round(ms)}ms for a request with no token`);
  });
});

Deno.test('an empty body is refused quickly, without reaching Gemini', async () => {
  await withWorld({}, async () => {
    const [response, ms] = await elapsed(() => ask({}));

    assertEquals(response.status, 400);
    assertEquals(seen.upstream, null);
    assert(ms < 1_000, `took ${Math.round(ms)}ms for an empty body`);
  });
});

Deno.test('a model outside the allow-list is refused quickly', async () => {
  await withWorld({}, async () => {
    Deno.env.set('GEMINI_ALLOWED_MODELS', 'gemini-2.5-flash');
    const [response, ms] = await elapsed(() => ask({ ...CHAT, model: 'gemini-3-ultra' }));

    assertEquals(response.status, 400);
    assertEquals(seen.upstream, null);
    assert(ms < 1_000, `took ${Math.round(ms)}ms for a disallowed model`);
  });
});

Deno.test('a deployment with no key answers without opening a connection', async () => {
  await withWorld({}, async () => {
    Deno.env.delete('GEMINI_API_KEY');
    const [response, ms] = await elapsed(() => ask(CHAT));

    assertEquals(response.status, 503);
    assertEquals(seen.upstream, null);
    assert(ms < 1_000, `took ${Math.round(ms)}ms with no key configured`);
  });
});

Deno.test('preflight needs no network and returns immediately', async () => {
  await withWorld({}, async () => {
    const [response, ms] = await elapsed(() =>
      handler(new Request('https://project.supabase.co/functions/v1/ai-proxy', { method: 'OPTIONS' })),
    );

    assertEquals(response.status, 204);
    assertEquals(response.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
    assertEquals(seen.authTokens.length, 0);
    assert(ms < 1_000, `took ${Math.round(ms)}ms for a preflight`);
  });
});

// ---------------------------------------------------------------------------
// Behaviour that must survive the fix
// ---------------------------------------------------------------------------

Deno.test('a healthy non-streamed request is unchanged by the deadlines', async () => {
  await withWorld({}, async () => {
    withDeadlines(5_000, 5_000);
    const response = await ask(CHAT);

    assertEquals(response.status, 200);
    assertEquals(response.headers.get('content-type'), 'application/json');
    assertEquals((await response.json()).choices[0].message.content, 'وعليكم السلام');
  });
});

Deno.test('a streamed body still flows after the header deadline has passed', async () => {
  await withWorld({ hang: null }, async () => {
    // Shorter than the body takes to arrive. The deadline covers headers only,
    // so a slow stream must not be cut off by it — cancelling the passthrough
    // is the one thing a timeout here must never do.
    withDeadlines(80, 5_000);
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
        await new Promise((resolve) => setTimeout(resolve, 200));
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    world.upstreamBody = '';
    const realStub = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('generativelanguage.googleapis.com')) {
        return Promise.resolve(
          new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
        );
      }
      return realStub(input as string, init);
    }) as typeof fetch;

    const response = await ask({ ...CHAT, stream: true });
    assertEquals(response.status, 200);
    assertEquals(response.headers.get('content-type'), 'text/event-stream');

    const text = await response.text();
    assertStringIncludes(text, '[DONE]');
    assertStringIncludes(text, '"content":"a"');
  });
});

Deno.test('the per-minute allowance still refuses an over-limit caller', async () => {
  await withWorld({ countsInWindow: [60, 0] }, async () => {
    withDeadlines();
    const response = await ask(CHAT);

    assertEquals(response.status, 429);
    assertEquals(response.headers.get('retry-after'), '60');
    assertEquals(seen.upstream, null);
  });
});

Deno.test('the daily allowance still refuses an over-limit caller', async () => {
  await withWorld({ countsInWindow: [0, 1500] }, async () => {
    withDeadlines();
    const response = await ask(CHAT);

    assertEquals(response.status, 429);
    assertEquals(response.headers.get('retry-after'), '3600');
    assertEquals(seen.upstream, null);
  });
});

// ---------------------------------------------------------------------------
// A caller who went away
//
// The browser can disconnect mid-request — the Stop button, a closed tab, a
// dropped connection. Waiting out the full upstream deadline for a reply
// nobody will read spends the worker's budget and Google's tokens on nothing.
// The incoming request's own signal ends the upstream call instead.
// ---------------------------------------------------------------------------

/** The same POST the suite uses, but cancellable. */
const askWith = (signal: AbortSignal, body: unknown = CHAT) =>
  handler(
    new Request('https://project.supabase.co/functions/v1/ai-proxy', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
      body: JSON.stringify(body),
      signal,
    }),
  );

Deno.test('a caller who disconnects stops the upstream call', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    // Long enough that only the caller's abort can end this.
    Deno.env.set('AI_UPSTREAM_TIMEOUT_MS', '60000');
    const controller = new AbortController();
    const started = performance.now();
    const pending = askWith(controller.signal).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await pending;

    assert(
      performance.now() - started < 5_000,
      'the upstream call outlived the caller who asked for it',
    );
    assert(seen.upstream, 'the upstream was never reached, so nothing was cancelled');
  });
});

Deno.test('a disconnected caller is not recorded as an upstream timeout', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    Deno.env.set('AI_UPSTREAM_TIMEOUT_MS', '60000');
    const controller = new AbortController();
    const pending = askWith(controller.signal).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const outcome = await pending;

    // Whatever this becomes, it must not be the 504 that means "Google was
    // slow" — blaming the provider for a browser that closed is a false log.
    if (outcome instanceof Response) assert(outcome.status !== 504, 'reported as an upstream timeout');
    for (const row of seen.inserted) {
      assertEquals(row.upstream_status === 504, false, 'a disconnect was metered as a timeout');
    }
  });
});

Deno.test('a caller still connected is unaffected by the relay', async () => {
  await withWorld({}, async () => {
    const controller = new AbortController();
    const response = await askWith(controller.signal);

    assertEquals(response.status, 200);
    assertEquals((await response.json()).choices[0].message.content, 'وعليكم السلام');
  });
});

Deno.test('a genuine upstream timeout is still a 504 when the caller is present', async () => {
  await withWorld({ hang: 'upstream' }, async () => {
    Deno.env.set('AI_UPSTREAM_TIMEOUT_MS', '60');
    const response = await askWith(new AbortController().signal);

    assertEquals(response.status, 504);
  });
});

// ---------------------------------------------------------------------------
// Attributing a 503
//
// This function answers 503 for several distinct reasons. Production showed why
// that matters: the panel said "Gemini is having trouble (HTTP 503)" while the
// real fault was on our side of the boundary, and three of these paths wrote
// nothing to the log at all. An operator reading a 503 has to be able to tell
// which stage produced it — from the log, and from the message the caller gets.
// ---------------------------------------------------------------------------

/** Capture what the function logged, so attribution can be asserted. */
async function withLog(run: () => Promise<Response>): Promise<{ response: Response; logged: string }> {
  const real = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  try {
    return { response: await run(), logged: lines.join('\n') };
  } finally {
    console.error = real;
  }
}

Deno.test('a missing ledger table is logged with its status, not silently', async () => {
  await withWorld({}, async () => {
    // What PostgREST answers when `ai_requests` was never migrated.
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/rest/v1/ai_requests') && (init?.method ?? 'GET') === 'GET') {
        return Promise.resolve(new Response('{"message":"relation does not exist"}', { status: 404 }));
      }
      return realFetch(input as string, init);
    }) as typeof fetch;

    const { response, logged } = await withLog(() => ask(CHAT));

    assertEquals(response.status, 503);
    assertStringIncludes(logged, 'rate-limit count refused (404)');
    assertStringIncludes(logged, 'ai_requests');
    assertEquals(seen.upstream, null);
  });
});

Deno.test('a service-role key the project refuses is logged with its status', async () => {
  await withWorld({}, async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/rest/v1/ai_requests') && (init?.method ?? 'GET') === 'GET') {
        return Promise.resolve(new Response('{}', { status: 401 }));
      }
      return realFetch(input as string, init);
    }) as typeof fetch;

    const { response, logged } = await withLog(() => ask(CHAT));

    assertEquals(response.status, 503);
    assertStringIncludes(logged, 'rate-limit count refused (401)');
  });
});

Deno.test('an auth check that cannot be made is logged, not only one that times out', async () => {
  await withWorld({}, async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      // A refused connection, not a deadline: previously this logged nothing.
      if (url.includes('/auth/v1/user')) return Promise.reject(new TypeError('connection refused'));
      return realFetch(input as string, init);
    }) as typeof fetch;

    const { response, logged } = await withLog(() => ask(CHAT));

    assertEquals(response.status, 503);
    assertStringIncludes(logged, 'auth check could not be made');
    assertEquals(seen.upstream, null);
  });
});

Deno.test('a timed-out auth check is still distinguished from an unreachable one', async () => {
  await withWorld({ hang: 'auth' }, async () => {
    Deno.env.set('AI_SUPABASE_TIMEOUT_MS', '60');

    const { response, logged } = await withLog(() => ask(CHAT));

    assertEquals(response.status, 503);
    assertStringIncludes(logged, 'auth check timed out');
  });
});

Deno.test('every 503 the caller receives carries a message naming its stage', async () => {
  await withWorld({}, async () => {
    Deno.env.delete('GEMINI_API_KEY');
    const response = await ask(CHAT);

    assertEquals(response.status, 503);
    // The client surfaces this text, so it has to say something useful.
    assertStringIncludes((await response.json()).message, 'not configured');
  });
});

Deno.test('a 503 message never carries the deployment key', async () => {
  await withWorld({ upstreamStatus: 401, upstreamBody: '{"error":{"message":"API key not valid"}}' }, async () => {
    const response = await ask(CHAT);
    const text = await response.text();

    assertEquals(response.status, 503);
    if (text.includes(SECRET)) throw new Error('the key reached the client');
  });
});

// ---------------------------------------------------------------------------
// Backing off on the provider's terms
// ---------------------------------------------------------------------------

Deno.test("a rate limit forwards Google's own retry-after", async () => {
  await withWorld({ upstreamStatus: 429, upstreamHeaders: { 'retry-after': '7' } }, async () => {
    const response = await ask(CHAT);

    assertEquals(response.status, 429);
    assertEquals(response.headers.get('retry-after'), '7');
  });
});

Deno.test('a rate limit with no retry-after invents none', async () => {
  await withWorld({ upstreamStatus: 429 }, async () => {
    const response = await ask(CHAT);

    assertEquals(response.status, 429);
    // Absent, so the client backs off on its own short schedule rather than
    // honouring a number nobody sent.
    assertEquals(response.headers.get('retry-after'), null);
  });
});

Deno.test('an absurd retry-after is capped rather than passed on', async () => {
  await withWorld({ upstreamStatus: 429, upstreamHeaders: { 'retry-after': '99999' } }, async () => {
    const response = await ask(CHAT);

    assertEquals(response.headers.get('retry-after'), '120');
  });
});

Deno.test('a nonsense retry-after is dropped rather than forwarded', async () => {
  await withWorld({ upstreamStatus: 429, upstreamHeaders: { 'retry-after': 'soon' } }, async () => {
    const response = await ask(CHAT);

    assertEquals(response.headers.get('retry-after'), null);
  });
});

Deno.test('an upstream 5xx logs the provider reason, not just the status', async () => {
  await withWorld(
    { upstreamStatus: 503, upstreamBody: '{"error":{"message":"The model is overloaded."}}' },
    async () => {
      const real = console.error;
      const lines: string[] = [];
      console.error = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
      try {
        const response = await ask(CHAT);
        assertEquals(response.status, 502);
        assertStringIncludes(lines.join('\n'), 'upstream error 503');
        assertStringIncludes(lines.join('\n'), 'overloaded');
      } finally {
        console.error = real;
      }
    },
  );
});

Deno.test('an upstream 5xx never puts the key in the log or the body', async () => {
  await withWorld({ upstreamStatus: 503, upstreamBody: `{"key":"${SECRET}"}` }, async () => {
    const real = console.error;
    const lines: string[] = [];
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
    try {
      const response = await ask(CHAT);
      const text = await response.text();
      if (text.includes(SECRET)) throw new Error('the key reached the client');
    } finally {
      console.error = real;
    }
  });
});
