/**
 * The HTTP shapes every TA CODE Edge Function shares.
 *
 * Deliberately dependency-free — no imports at all. Everything here can run
 * anywhere a `Request` and a `Response` exist, which is what lets the functions
 * that use it be executed by a test rather than only deployed and hoped for.
 */

/**
 * `FORGE_APP_ORIGIN` when set, so a browser refuses a response meant for
 * another site. `*` is the fallback rather than the intent: these functions
 * authenticate by an `Authorization` header and never by a cookie, so a
 * cross-origin page cannot make an authenticated call with ambient
 * credentials. `access-control-allow-credentials` is deliberately absent.
 */
export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': Deno.env.get('FORGE_APP_ORIGIN') ?? '*',
  'access-control-allow-headers': 'authorization, content-type, apikey',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '600',
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS, ...headers },
  });
}

export function fail(status: number, message: string): Response {
  return json({ message }, status);
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

/** An upstream that accepted the connection and then did not answer in time. */
export class UpstreamTimeout extends Error {
  constructor(readonly label: string) {
    super(`${label} did not respond in time`);
    this.name = 'UpstreamTimeout';
  }
}

/**
 * A fetch that cannot outlive its deadline.
 *
 * Every outbound call from an Edge Function needs one. A worker has a wall
 * clock, and an `await fetch()` with no bound hands that budget to whoever is
 * on the other end: if they never answer, the worker is killed by the platform
 * rather than returning, and the caller sees a resource limit instead of the
 * fault. That is exactly how `ai-proxy` failed — `WORKER_RESOURCE_LIMIT` after
 * about 151 seconds, which is the platform's limit and not a timeout anyone in
 * this codebase chose.
 *
 * The deadline covers the *headers* only, and that is deliberate rather than an
 * oversight. `fetch` resolves as soon as the response line arrives, and the
 * timer is cleared there, so a streamed body is free to arrive over the
 * following seconds — aborting once headers land would cancel the passthrough
 * this function exists to perform. What is bounded is the part that hangs.
 *
 * The timer is cleared on every path. An armed `setTimeout` is itself a reason
 * a worker stays alive after its response has been sent.
 */
export async function fetchWithin(
  input: string | URL,
  init: RequestInit,
  timeoutMs: number,
  label: string,
  caller?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // A caller that has gone away is not worth waiting for. Relayed only until
  // the headers land: after that the deadline is over and the body is someone
  // else's to read, and cancelling here would cut a healthy stream short.
  const relay = () => controller.abort();
  caller?.addEventListener('abort', relay);
  if (caller?.aborted) controller.abort();
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    // Whose abort it was decides what this is. A caller who disconnected is not
    // an upstream that timed out, and reporting one as the other would blame
    // the provider for a browser that closed its tab.
    if (caller?.aborted) throw error;
    // Only this call's own deadline becomes a timeout. Anything else — DNS, TLS,
    // a refused connection — stays the network error it was.
    if (controller.signal.aborted) throw new UpstreamTimeout(label);
    throw error;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', relay);
  }
}

/** An integer from the environment, or the default when unset or nonsense. */
export function envInt(name: string, fallback: number): number {
  const raw = Deno.env.get(name);
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}
