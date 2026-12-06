import { isSupabaseConfigured } from '@/lib/supabase';
import { containerTerminalAvailable } from '@/lib/terminal/containerClient';

/**
 * What ElvoCode connects to, and whether it is connected *here*.
 *
 * Availability is read at runtime from the same values the features
 * themselves read, rather than written down. A page that says "Available" in
 * static text is a page that will eventually be wrong, and the wrong direction
 * is the one that wastes somebody's afternoon.
 */

export type Availability =
  /** Configured on this deployment and usable now. */
  | 'available'
  /** Implemented, but this deployment has not configured it. */
  | 'needs-configuration'
  /** Implemented and usable without any deployment configuration. */
  | 'bring-your-own-key';

export interface Integration {
  id: string;
  name: string;
  what: string;
  how: string;
  limitations: string[];
  availability: () => Availability;
  /** The setting an operator has to provide. Never a value, only a name. */
  requires?: string[];
}

export const INTEGRATIONS: Integration[] = [
  {
    id: 'supabase',
    name: 'Supabase',
    what: 'Accounts and project storage. Sign-in runs through Supabase Auth with PKCE; projects, files and version history are rows in Postgres, and row level security makes each one readable only by its owner and the members invited to it.',
    how: 'Configured by whoever deploys ElvoCode. Nothing to connect as a user — signing up is the connection.',
    limitations: [
      'Without it the app runs in Local Development Mode: projects live in that browser’s IndexedDB and do not follow you to another device.',
    ],
    availability: () => (isSupabaseConfigured ? 'available' : 'needs-configuration'),
    requires: ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'],
  },
  {
    id: 'github',
    name: 'GitHub',
    what: 'Connect a project to a repository and branch, then fetch, pull and push. Your token is held server-side and attached to outbound requests there — it is never returned to the browser, written to a log, or put in a URL.',
    how: 'Settings → Integrations → connect GitHub, then pick a repository and branch from the workspace.',
    limitations: [
      'The OAuth flow needs secrets on the deployment’s Edge Functions. Without them, connecting reports that the server is not configured.',
      'In Local Development Mode there is no server to hold a token, so GitHub is reached with a personal access token you paste in, held for that tab only.',
    ],
    availability: () => (isSupabaseConfigured ? 'available' : 'bring-your-own-key'),
    requires: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'FORGE_APP_ORIGIN'],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    what: 'The assistant, provided by the deployment. Requests go to an Edge Function that checks your session and your rate limit before spending the deployment’s credential, so there is no key for you to enter and none in your browser.',
    how: 'Nothing to connect. Open the assistant and it is already connected.',
    limitations: [
      'Fair-use rate limits apply per account, by the minute and by the day.',
      'The function records the model, the size of each request and reply and the status code. It does not record the prompt or the reply.',
    ],
    availability: () => (isSupabaseConfigured ? 'available' : 'bring-your-own-key'),
    // Named in prose rather than spelled out: the secret audit rejects any
    // server-only variable name appearing in client source, and it is right
    // to — a scanner cannot tell a mention from an attempt to read one.
    requires: ['the provider API key, set as an Edge Function secret — never in the browser'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    what: 'Claude models as the assistant’s provider, called directly from your browser with your own key.',
    how: 'Settings → Assistant → choose Anthropic and paste your key.',
    limitations: [
      'Your key is held in sessionStorage for that tab only — never written to disk, never synced — and is discarded when the tab closes.',
      'Usage is billed to you by Anthropic, not by this deployment.',
    ],
    availability: () => 'bring-your-own-key',
  },
  {
    id: 'openai-compatible',
    name: 'OpenAI-compatible endpoints',
    what: 'Any endpoint that speaks the OpenAI chat completions API — OpenAI itself, a gateway you run, or a local model server.',
    how: 'Settings → Assistant → choose the OpenAI-compatible provider, set the base URL and paste your key.',
    limitations: [
      'Tool use depends on the endpoint supporting it. One that does not will answer in prose instead of editing files.',
      'A local server must be reachable from your browser and allow this origin.',
    ],
    availability: () => 'bring-your-own-key',
  },
  {
    id: 'container-gateway',
    name: 'Linux container workspace',
    what: 'A real Linux container per project, for running the project’s actual commands and test suite rather than a shell implemented in the browser.',
    how: 'Deployed separately by the operator, on a host with Docker, and pointed at by a build-time setting.',
    limitations: [
      'Without it the terminal operates on the project’s virtual file system and does not run arbitrary binaries.',
      'Without it the assistant can write files but cannot run your tests, and reports that nothing was verified rather than claiming a pass.',
    ],
    availability: () => (containerTerminalAvailable() ? 'available' : 'needs-configuration'),
    requires: ['VITE_CONTAINER_GATEWAY_URL', 'a Linux host running the gateway service'],
  },
];

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  available: 'Available here',
  'needs-configuration': 'Not configured here',
  'bring-your-own-key': 'Available with your own key',
};
