import { cloudHost, cloudKind, functionHeaders, functionUrl, isCloudConfigured } from '@/lib/cloud';
import { containerTerminalAvailable } from '@/lib/terminal/containerClient';

/**
 * Service checks that actually check something.
 *
 * There is no monitoring service behind this and no history: each check is a
 * request made from the reader's own browser, right now. That is a weaker
 * thing than a status page usually implies, and the page says so — but it is
 * a real measurement, which is more than a permanently green dot is.
 *
 * It also measures the right thing for this product. What matters to someone
 * who cannot use the assistant is whether the endpoint answers *their*
 * browser, which is exactly what a server-side monitor cannot see: the CORS
 * failure that broke the assistant for every visitor would have left a
 * server-side check green throughout.
 */

export type Health =
  /** Answered, and answered correctly. */
  | 'operational'
  /** Answered, but not with what it should have. */
  | 'degraded'
  /** Did not answer at all. */
  | 'unavailable'
  /** Not part of this deployment, so there is nothing to be up or down. */
  | 'not-configured';

export interface CheckResult {
  id: string;
  name: string;
  /** What this check actually makes a request to, in words. */
  probe: string;
  health: Health;
  /** Round trip in milliseconds, when there was one. */
  ms?: number;
  /** One sentence on what was observed. Never a raw error. */
  detail: string;
}

const TIMEOUT_MS = 8_000;

async function timed(request: () => Promise<Response>): Promise<{ response: Response; ms: number }> {
  const started = performance.now();
  const response = await request();
  return { response, ms: Math.round(performance.now() - started) };
}

function withDeadline(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

/** Where each service answers on the backend this deployment has. */
function endpoints(): { auth: string; database: string } {
  if (cloudKind() === 'neon') {
    return { auth: '/api/auth/ok', database: `${import.meta.env.VITE_NEON_DATA_API_URL?.trim().replace(/\/+$/, '')}/` };
  }
  const project = functionUrl('ai-proxy')?.replace(/\/functions\/v1\/.*$/, '');
  return { auth: `${project}/auth/v1/health`, database: `${project}/rest/v1/` };
}

/** The site itself: if this runs at all, the build was served and started. */
export async function checkSite(): Promise<CheckResult> {
  return {
    id: 'site',
    name: 'Website',
    probe: 'this page',
    health: 'operational',
    detail: 'You are reading it, so the build was served and the application started.',
  };
}

export async function checkAuth(): Promise<CheckResult> {
  const base = { id: 'auth', name: 'Authentication', probe: cloudKind() === 'neon' ? 'this site, /api/auth' : `${cloudHost()} /auth/v1/health` };
  if (!isCloudConfigured()) {
    return {
      ...base,
      health: 'not-configured',
      detail: 'This deployment has no shared backend, so accounts run locally in your browser.',
    };
  }
  try {
    const { response, ms } = await timed(() =>
      withDeadline(endpoints().auth, { headers: functionHeaders() }),
    );
    if (!response.ok) {
      return { ...base, health: 'degraded', ms, detail: `The service answered ${response.status}.` };
    }
    return { ...base, health: 'operational', ms, detail: 'Answered, and reported itself healthy.' };
  } catch {
    return { ...base, health: 'unavailable', detail: 'No answer from your browser within 8 seconds.' };
  }
}

export async function checkDatabase(): Promise<CheckResult> {
  const base = { id: 'database', name: 'Database', probe: `${cloudHost()} /rest/v1/` };
  if (!isCloudConfigured()) {
    return {
      ...base,
      health: 'not-configured',
      detail: 'Projects are stored in this browser, so there is no database to reach.',
    };
  }
  try {
    const { response, ms } = await timed(() =>
      withDeadline(endpoints().database, { headers: functionHeaders() }),
    );
    // 401 and 404 are still answers from a live API. Only a request that never
    // completes means the database layer is unreachable.
    if (response.status >= 500) {
      return { ...base, health: 'degraded', ms, detail: `The API answered ${response.status}.` };
    }
    return { ...base, health: 'operational', ms, detail: 'The data API answered.' };
  } catch {
    return { ...base, health: 'unavailable', detail: 'No answer from your browser within 8 seconds.' };
  }
}

/**
 * The assistant, checked the way the assistant itself calls it.
 *
 * An unauthenticated POST is expected to be refused — that refusal is the
 * proof the function is alive *and* that its CORS answer lets this origin read
 * the reply. A thrown request means the browser blocked it, which is the
 * failure a server-side monitor cannot see.
 */
export async function checkAssistant(): Promise<CheckResult> {
  const url = functionUrl('ai-proxy');
  const base = { id: 'assistant', name: 'AI assistant', probe: 'ai-proxy, unauthenticated' };
  if (!url) {
    return {
      ...base,
      health: 'not-configured',
      detail: 'No hosted assistant on this deployment. Bring your own key in Settings → Assistant.',
    };
  }
  try {
    const { response, ms } = await timed(() =>
      withDeadline(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...functionHeaders() },
        body: '{}',
      }),
    );
    if (response.status === 401 || response.status === 403) {
      return {
        ...base,
        health: 'operational',
        ms,
        detail: 'Answered, and correctly refused a request with no session.',
      };
    }
    if (response.status >= 500) {
      return { ...base, health: 'degraded', ms, detail: `The function answered ${response.status}.` };
    }
    return { ...base, health: 'operational', ms, detail: `Answered ${response.status}.` };
  } catch {
    return {
      ...base,
      health: 'unavailable',
      detail: 'Your browser could not read a reply. This is usually the function refusing this origin, not your network.',
    };
  }
}

export async function checkGithub(): Promise<CheckResult> {
  const url = functionUrl('github-proxy');
  const base = { id: 'github', name: 'GitHub integration', probe: 'github-proxy, unauthenticated' };
  if (!url) {
    return {
      ...base,
      health: 'not-configured',
      detail: 'No server-side GitHub on this deployment. A personal access token can be used instead.',
    };
  }
  try {
    const { response, ms } = await timed(() =>
      withDeadline(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...functionHeaders() },
        body: '{}',
      }),
    );
    if (response.status >= 500) {
      return { ...base, health: 'degraded', ms, detail: `The function answered ${response.status}.` };
    }
    return { ...base, health: 'operational', ms, detail: `Answered ${response.status}.` };
  } catch {
    return {
      ...base,
      health: 'unavailable',
      detail: 'Your browser could not read a reply from the GitHub proxy.',
    };
  }
}

/**
 * The preview sandbox, checked by actually making one.
 *
 * This runs entirely in the reader's browser, so it is the one check on the
 * page that cannot be affected by anything on a server.
 */
export async function checkPreview(): Promise<CheckResult> {
  const base = { id: 'preview', name: 'Project preview', probe: 'a sandboxed frame in this tab' };
  if (typeof document === 'undefined') {
    return { ...base, health: 'not-configured', detail: 'No browser to run a frame in.' };
  }
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  const started = performance.now();
  try {
    const loaded = new Promise<boolean>((resolve) => {
      frame.onload = () => resolve(true);
      frame.onerror = () => resolve(false);
      setTimeout(() => resolve(false), 4_000);
    });
    frame.srcdoc = '<!doctype html><title>probe</title>';
    document.body.appendChild(frame);
    const ok = await loaded;
    const ms = Math.round(performance.now() - started);
    return ok
      ? {
          ...base,
          health: 'operational',
          ms,
          detail: 'A sandboxed frame was created and rendered in this browser.',
        }
      : { ...base, health: 'degraded', ms, detail: 'A sandboxed frame did not finish loading.' };
  } finally {
    frame.remove();
  }
}

export async function checkContainers(): Promise<CheckResult> {
  const base = {
    id: 'containers',
    name: 'Linux container workspace',
    probe: 'the configured gateway',
  };
  if (!containerTerminalAvailable()) {
    return {
      ...base,
      health: 'not-configured',
      detail: 'No gateway is configured, so the terminal runs in your browser and tests cannot be run.',
    };
  }
  return {
    ...base,
    health: 'operational',
    detail: 'A gateway is configured. Its health is reported inside the workspace when you connect.',
  };
}

export const CHECKS = [
  checkSite,
  checkAuth,
  checkDatabase,
  checkAssistant,
  checkGithub,
  checkPreview,
  checkContainers,
];

/** The worst state among the checks, for the headline. */
export function overall(results: CheckResult[]): Health {
  if (results.some((result) => result.health === 'unavailable')) return 'unavailable';
  if (results.some((result) => result.health === 'degraded')) return 'degraded';
  return 'operational';
}
