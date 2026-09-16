// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiStore } from '@/stores/aiStore';
import { useAgentStore } from '@/stores/agentStore';
import { useGitStore } from '@/stores/gitStore';

/**
 * The panel is never left spinning.
 *
 * `running` is set before the turn begins, so everything after it has to be
 * able to reach the cleanup. Building the request context reads the file
 * store, git, the editor and the terminal, and that work used to sit *outside*
 * the try: a throw from any of those stores escaped `send` entirely, leaving
 * `running: true`, no error text, and no Stop button that would help — a hang
 * indistinguishable from a provider that never answered.
 *
 * Failing to build the context is rare. Failing to report it is not acceptable
 * at all, because the user's only remaining move is reloading the tab.
 */

function reset() {
  useAgentStore.getState().finish('cancelled');
  useAgentStore.setState({ task: null, history: [], pending: null, lockedProjectId: null });
  useAiStore.setState({
    messages: [],
    transcript: [],
    running: false,
    error: null,
    errorKind: null,
    retryAt: null,
    lastPrompt: null,
    provider: { kind: 'openai', model: 'm', baseUrl: 'http://provider.test/v1' },
  });
}

beforeEach(() => {
  reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A store that throws when the context is assembled from it. */
function breakContext() {
  vi.spyOn(useGitStore, 'getState').mockImplementation(() => {
    throw new Error('git state unavailable');
  });
}

/** A completion the agent accepts, so a healthy turn still finishes. */
function succeed() {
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
}

describe('a failure while the request context is being built', () => {
  it('clears the loading state instead of leaving the panel spinning', async () => {
    succeed();
    breakContext();

    await useAiStore.getState().send('hello');

    expect(useAiStore.getState().running).toBe(false);
  });

  it('reports the failure, so the panel has something to show', async () => {
    succeed();
    breakContext();

    await useAiStore.getState().send('hello');

    expect(useAiStore.getState().error).toBeTruthy();
  });

  /**
   * The lock, not the task: a finished task is kept on purpose so the panel can
   * show what happened. What must not survive is the hold on the project, which
   * is what stops the next turn from starting at all.
   */
  it('releases the project lock, so the next turn is not refused', async () => {
    succeed();
    breakContext();

    await useAiStore.getState().send('hello');

    expect(useAgentStore.getState().lockedProjectId).toBeNull();
    expect(useAgentStore.getState().task?.phase).toBe('failed');
  });

  it('lets a following turn run once the context is buildable again', async () => {
    succeed();
    breakContext();
    await useAiStore.getState().send('hello');

    vi.restoreAllMocks();
    succeed();
    await useAiStore.getState().send('again');

    expect(useAiStore.getState().running).toBe(false);
    const sent = useAiStore.getState().messages;
    expect(sent[sent.length - 1]?.text).toBe('done');
  });

  /** Still recoverable: the prompt is kept, so Retry has something to resend. */
  it('keeps the prompt for a retry', async () => {
    succeed();
    breakContext();

    await useAiStore.getState().send('hello');

    expect(useAiStore.getState().lastPrompt).toBe('hello');
  });

  it('does not reject into the caller, which has no handler for it', async () => {
    succeed();
    breakContext();

    await expect(useAiStore.getState().send('hello')).resolves.toBeUndefined();
  });
});

describe('a healthy turn', () => {
  it('still completes and clears loading', async () => {
    succeed();

    await useAiStore.getState().send('hello');

    expect(useAiStore.getState().running).toBe(false);
    expect(useAiStore.getState().error).toBeNull();
  });

  it('leaves the assistant reply visible', async () => {
    succeed();

    await useAiStore.getState().send('hello');

    const messages = useAiStore.getState().messages;
    const last = messages[messages.length - 1];
    expect(last?.role).toBe('assistant');
    expect(last?.text).toBe('done');
  });
});
