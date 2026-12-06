import {
  ProviderError,
  assistantMessage,
  complete,
  toolResultMessage,
  type ChatMessage,
  type CompletionUsage,
  type HostedResolver,
  type ProviderConfig,
} from '@/lib/ai/provider';
import { runTool, toolsForTurn, type ToolContext } from '@/lib/ai/tools';
import { errorMessage, uid } from '@/lib/utils';

/**
 * The agent loop: ask the model, run whatever tools it requests against the
 * real workspace, feed the real results back, repeat until it answers.
 *
 * Every tool call is reported through `onActivity` before and after it runs, so
 * the panel shows what actually happened rather than a scripted animation.
 */

export type ActivityState = 'pending' | 'running' | 'done' | 'error';

export interface AgentActivity {
  id: string;
  tool: string;
  detail: string;
  state: ActivityState;
  result?: string;
}

export interface AgentTurn {
  onActivity: (activity: AgentActivity) => void;
  /**
   * The assistant's text for the current step.
   *
   * Called repeatedly while a streamed step is being written, each time with
   * everything produced so far, and once more with the finished text. It is
   * cumulative rather than incremental, so a caller that renders whatever it
   * was last given is correct without keeping a buffer.
   */
  onText: (text: string) => void;
  /** Fired before a tool runs, so the task can move to the right phase. */
  onToolStart?: (tool: string, input: Record<string, unknown>) => void;
  /** The plan the agent stated before acting, when it produced one. */
  onPlan?: (plan: string[]) => void;
  /** Ask the agent to verify edits with a real build. Defaults to on. */
  verifyAfterEdits?: boolean;
  /**
   * Where to send the completion when the deployment hosts the credential.
   *
   * Called once per step rather than once per turn: a turn is up to
   * {@link MAX_STEPS} calls over minutes, long enough for a session token to
   * need refreshing. Absent — or resolving to null — is the bring-your-own-key
   * path, unchanged.
   */
  hostedEndpoint?: HostedResolver;
  /**
   * Told when a transient provider failure is being waited out.
   *
   * The turn is not stuck and has not failed; it is about to try the same call
   * again. Without this the panel shows "Working…" through a backoff and looks
   * frozen. Carries no credential — an attempt number, a wait, and the typed
   * reason.
   */
  onRetry?: (attempt: number, delayMs: number, error: ProviderError) => void;
  /**
   * Withhold the mutating tools for this turn.
   *
   * Set by a workflow that declares `mutates: false` — "Review", "Explain".
   * Narrowing only: a turn can never gain a tool the caller's role denies.
   */
  readOnly?: boolean;
  /**
   * Milliseconds to wait between model calls. Defaults to
   * {@link STEP_PACING_MS}; zero disables pacing, which is what a test that
   * drives many steps wants.
   */
  pacingMs?: number;
  /**
   * Ask for the answer as it is written. Defaults to on.
   *
   * Off makes each step one whole request, which is what a caller with nothing
   * to render progressively wants.
   */
  stream?: boolean;
}

/**
 * What a turn cost, as reported — never as estimated.
 *
 * `reported` is carried alongside the totals because a turn is many model
 * calls and providers are inconsistent about volunteering usage. A sum over
 * three of five steps is a floor, not a total, and the difference has to be
 * visible to whoever displays it or the number becomes a quiet lie.
 */
export interface UsageTally {
  inputTokens: number;
  outputTokens: number;
  /** Steps that reported usage. */
  reported: number;
  /** Steps that ran. */
  steps: number;
}

function addUsage(tally: UsageTally, usage: CompletionUsage | null | undefined): UsageTally {
  const next = { ...tally, steps: tally.steps + 1 };
  if (!usage) return next;
  return {
    ...next,
    inputTokens: next.inputTokens + (usage.inputTokens ?? 0),
    outputTokens: next.outputTokens + (usage.outputTokens ?? 0),
    reported: next.reported + 1,
  };
}

export const MAX_STEPS = 12;

/**
 * How long to leave between one step's model call and the next.
 *
 * A turn is a loop, and the loop had no spacing at all: production logged four
 * requests inside six seconds, and the fourth came back 429. The provider's
 * per-minute allowance is not a budget for a burst, and the agent was spending
 * it like one.
 *
 * A second is chosen to be small enough that a multi-step turn still feels
 * immediate and large enough that twelve steps cannot look like a flood. It is
 * applied *between* calls only, so the single call an ordinary chat question
 * makes is never delayed by it.
 */
export const STEP_PACING_MS = 1_000;

/** A pause that the Stop button ends, rather than one it has to outlast. */
function pace(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ms <= 0) return resolve();
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const done = () => {
      signal.removeEventListener('abort', cancel);
      resolve();
    };
    const cancel = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * How many times the agent may react to a failing verification before it has
 * to stop and explain. Without a bound, a model that cannot fix a build error
 * will keep editing and rebuilding until the step limit, burning tokens and
 * churning the project.
 */
export const MAX_FIX_ATTEMPTS = 3;

/**
 * Pull a plan out of the model's prose.
 *
 * The agent is asked for a numbered or bulleted plan before it acts on a
 * non-trivial task. This reads that back for the UI without a second model
 * call — a structured "plan tool" would cost a round trip for something the
 * text already contains.
 */
export function extractPlan(text: string): string[] {
  const lines = text.split('\n');
  const steps: string[] = [];
  for (const line of lines) {
    const match = /^\s*(?:\d+[.)]|[-*])\s+(.{3,200})$/.exec(line);
    if (match) steps.push(match[1].trim());
  }
  return steps.slice(0, 12);
}

const BASE_RULES = `You are the coding assistant inside ElvoCode, working on the user's project.

Rules:
- Inspect before you change. Read the files you intend to touch.
- Use edit_file for targeted changes and write_file only for new or fully rewritten files.
- Never claim you changed a file unless a tool call actually succeeded.
- Keep answers short. Point at file paths and line numbers instead of pasting large blocks.
- If a request needs a capability you do not have, say so plainly.
- For anything beyond a one-line change, state a short numbered plan first, then carry it out.
- There is no Node process here, so npm test, tsc and npm run <script> do not exist. run_build and
  get_diagnostics are the real checks available. Never claim to have run anything else.
- You can drive the interface. When the user asks to open, show or go to something, call open_file,
  open_panel, open_preview or open_problems rather than describing where it is. Open the file you
  just changed when it helps the user see the change.`;

const VERIFY_RULES = `
- Verify your work: after editing code, call run_build (a real compile) or get_diagnostics, and
  read the result. Only say a change works once a check has actually passed.
- If a check fails twice and you still cannot fix it, stop and explain what is wrong.`;

/**
 * Verification is on by default and can be turned off in settings, for a
 * project where a build is slow or meaningless. Turning it off relaxes what
 * the agent is asked to run — never what it is allowed to claim.
 */
const NO_VERIFY_RULES = `
- Automatic verification is turned off for this project, so do not run a build unless the user
  asks. Say what you changed; do not claim it builds or passes when you have not checked.`;

export function systemPrompt(verifyAfterEdits = true): string {
  return BASE_RULES + (verifyAfterEdits ? VERIFY_RULES : NO_VERIFY_RULES);
}

function describe(tool: string, input: Record<string, unknown>): string {
  const path = typeof input.path === 'string' ? input.path : '';
  switch (tool) {
    case 'read_file':
      return `Reading ${path}`;
    case 'write_file':
      return `Writing ${path}`;
    case 'edit_file':
      return `Editing ${path}`;
    case 'delete_file':
      return `Deleting ${path}`;
    case 'search_files':
      return `Searching for "${String(input.query ?? '')}"`;
    case 'run_command':
      return `Running ${String(input.command ?? '')}`;
    case 'list_files':
      return 'Listing project files';
    case 'get_project_structure':
      return 'Reading project structure';
    case 'get_terminal_output':
      return 'Reading terminal output';
    case 'run_build':
      return 'Building the project';
    case 'get_diagnostics':
      return 'Reading editor problems';
    case 'open_file':
      return `Opening ${path}`;
    case 'open_panel':
      return `Opening the ${String(input.panel ?? '')} panel`;
    case 'open_preview':
      return 'Opening the preview';
    case 'open_problems':
      return 'Opening the Problems panel';
    default:
      return tool;
  }
}

export interface AgentResult {
  text: string;
  transcript: ChatMessage[];
  steps: number;
  usage: UsageTally;
}

export async function runAgent(
  config: ProviderConfig,
  apiKey: string,
  transcript: ChatMessage[],
  ctx: ToolContext,
  turn: AgentTurn,
  signal: AbortSignal,
): Promise<AgentResult> {
  const messages = [...transcript];
  // Narrowed by the turn as well as by the role. A read-only workflow says in
  // its prompt that it will not change anything; withholding the four mutating
  // tools is what makes that a control rather than a request.
  const tools = toolsForTurn(ctx.canWrite, turn.readOnly ?? false);
  let finalText = '';
  let steps = 0;
  let usage: UsageTally = { inputTokens: 0, outputTokens: 0, reported: 0, steps: 0 };

  while (steps < MAX_STEPS) {
    // Between calls, never before the first: a one-step turn — every ordinary
    // chat question — is as fast as it ever was.
    if (steps > 0) await pace(turn.pacingMs ?? STEP_PACING_MS, signal);
    steps += 1;
    const response = await complete(
      config,
      apiKey,
      systemPrompt(turn.verifyAfterEdits ?? true),
      messages,
      tools,
      signal,
      (await turn.hostedEndpoint?.()) ?? null,
      // The same callback the finished text goes to, given the text so far, so
      // the panel shows the answer being written instead of a spinner.
      turn.stream === false ? null : { onText: turn.onText },
      turn.onRetry,
    );
    usage = addUsage(usage, response.usage);

    if (response.text) {
      finalText = response.text;
      turn.onText(response.text);
      // The first substantive message is where a plan appears, if there is one.
      if (steps === 1 && turn.onPlan) {
        const plan = extractPlan(response.text);
        if (plan.length > 1) turn.onPlan(plan);
      }
    }

    if (!response.toolCalls.length) {
      messages.push(assistantMessage(config.kind, response.raw));
      return { text: finalText, transcript: messages, steps, usage };
    }

    messages.push(assistantMessage(config.kind, response.raw));

    for (const call of response.toolCalls) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const activityId = uid('act');
      const detail = describe(call.name, call.input);
      turn.onToolStart?.(call.name, call.input);
      turn.onActivity({ id: activityId, tool: call.name, detail, state: 'running' });

      let result: string;
      let isError = false;
      try {
        result = await runTool(call.name, call.input, ctx);
        turn.onActivity({ id: activityId, tool: call.name, detail, state: 'done', result });
      } catch (error) {
        isError = true;
        result = errorMessage(error);
        turn.onActivity({ id: activityId, tool: call.name, detail, state: 'error', result });
      }

      // A tool that resolved while the user was cancelling must not feed its
      // result back and provoke another model call.
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      messages.push(
        toolResultMessage(
          config.kind,
          call.id,
          call.name,
          result.slice(0, 20_000),
          isError,
        ) as ChatMessage,
      );
    }
  }

  throw new Error(
    `The assistant stopped after ${MAX_STEPS} steps without finishing. Narrow the request and try again.`,
  );
}
