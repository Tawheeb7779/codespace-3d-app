// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAgent } from '@/lib/ai/agent';
import {
  assistantMessage,
  complete,
  forgetStreamingRefusals,
  type ProviderConfig,
} from '@/lib/ai/provider';
import type { ToolContext } from '@/lib/ai/tools';

/**
 * What the model's own reply looks like when it goes back to the provider.
 *
 * The bug this file exists for: every provider's `raw` was wrapped in
 * `{ role: 'assistant', content: … }`, which is right for Anthropic — whose
 * `raw` is a block array — and wrong for everything OpenAI-compatible, whose
 * `raw` is already a whole message. The result was a message nested inside a
 * message, and a `tool_calls` array one level below where the provider looks
 * for it.
 *
 * It is invisible on a first message and fatal on everything after one, which
 * is why it survived: the transcript is only sent back on the *second* call.
 */

const OPENAI: ProviderConfig = { kind: 'openai', model: 'm', baseUrl: 'http://provider.test/v1' };
const GEMINI: ProviderConfig = { kind: 'gemini', model: 'gemini-2.5-flash', baseUrl: '' };
const ANTHROPIC: ProviderConfig = { kind: 'anthropic', model: 'm', baseUrl: '' };

const chunk = (delta: unknown, extra: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`;
const DONE = 'data: [DONE]\n\n';

/** One reply per model call, in order, recording what was sent each time. */
function stubSteps(steps: string[][]) {
  const bodies: Array<Record<string, unknown>> = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const frames = steps[Math.min(index, steps.length - 1)];
      index += 1;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            for (const frame of frames) controller.enqueue(encoder.encode(frame));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }),
  );
  return bodies;
}

function workspace(): ToolContext {
  const files: Record<string, string> = { 'a.ts': 'export const a = 1;\n' };
  return {
    get files() {
      return files;
    },
    dirs: [],
    canWrite: true,
    allowDestructive: false,
    writeFile: (path, content) => {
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

type Message = { role: string; content: unknown; tool_calls?: unknown };

beforeEach(() => {
  forgetStreamingRefusals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Test E — a second request does not nest assistant content
// ---------------------------------------------------------------------------

describe('the assistant message that goes back to the provider', () => {
  it('carries the text directly, not a message wrapped in a message', () => {
    const raw = { role: 'assistant', content: 'hello' };

    expect(assistantMessage('openai', raw)).toEqual({ role: 'assistant', content: 'hello' });
  });

  it('does the same for Gemini, which speaks the same protocol', () => {
    const raw = { role: 'assistant', content: 'hello' };

    expect(assistantMessage('gemini', raw)).toEqual({ role: 'assistant', content: 'hello' });
  });

  /** The shape the investigation reproduced. It must not come back. */
  it('never produces content whose value is itself a message', () => {
    const message = assistantMessage('gemini', { role: 'assistant', content: 'hello' }) as Message;

    expect(typeof message.content).toBe('string');
    expect(message.content).not.toHaveProperty('role');
  });

  /**
   * The half that actually breaks a turn. A buried `tool_calls` is a tool call
   * the provider never saw, followed by a tool result citing an id it does not
   * know — a 400, not a degraded answer.
   */
  it('keeps tool calls at the top level where the provider reads them', () => {
    const raw = {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
    };

    const message = assistantMessage('openai', raw) as Message;

    expect(message.tool_calls).toEqual(raw.tool_calls);
    expect(message.content).toBeNull();
  });

  it('reasserts the role, so a provider that omitted it still yields a valid entry', () => {
    const message = assistantMessage('openai', { content: 'hi' }) as Message;

    expect(message.role).toBe('assistant');
  });

  it('still wraps a reply that is not a message object at all', () => {
    expect(assistantMessage('openai', 'bare text')).toEqual({
      role: 'assistant',
      content: 'bare text',
    });
    expect(assistantMessage('openai', null)).toEqual({ role: 'assistant', content: null });
  });

  /** Anthropic's blocks are content, and wrapping them is correct. */
  it('leaves the Anthropic content-block representation alone', () => {
    const blocks = [{ type: 'text', text: 'hello' }];

    expect(assistantMessage('anthropic', blocks)).toEqual({
      role: 'assistant',
      content: blocks,
    });
  });
});

describe('a second message in the same conversation', () => {
  it('sends the first answer back as ordinary assistant text', async () => {
    const bodies = stubSteps([
      [chunk({ content: 'first answer' }, { finish_reason: 'stop' }), DONE],
    ]);

    const first = await runAgent(
      GEMINI,
      'key',
      [{ role: 'user', content: 'one' }],
      workspace(),
      { onActivity: () => undefined, onText: () => undefined },
      new AbortController().signal,
    );

    await runAgent(
      GEMINI,
      'key',
      [...first.transcript, { role: 'user', content: 'two' }],
      workspace(),
      { onActivity: () => undefined, onText: () => undefined },
      new AbortController().signal,
    );

    const sent = (bodies[1].messages as Message[]).filter((m) => m.role === 'assistant');
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toBe('first answer');
  });

  it('produces a transcript of plain role/content entries', async () => {
    stubSteps([[chunk({ content: 'ok' }, { finish_reason: 'stop' }), DONE]]);

    const { transcript } = await runAgent(
      GEMINI,
      'key',
      [{ role: 'user', content: 'one' }],
      workspace(),
      { onActivity: () => undefined, onText: () => undefined },
      new AbortController().signal,
    );

    expect(transcript).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'ok' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Test F — tool continuation produces valid provider messages
// ---------------------------------------------------------------------------

describe('a turn that uses a tool', () => {
  const TOOL_STEP = [
    chunk({
      tool_calls: [
        { index: 0, id: 'call_1', function: { name: 'list_files', arguments: '{}' } },
      ],
    }),
    chunk({}, { finish_reason: 'tool_calls' }),
    DONE,
  ];
  const ANSWER_STEP = [chunk({ content: 'there is one file' }, { finish_reason: 'stop' }), DONE];

  it('announces the tool call at the top level of the assistant message', async () => {
    const bodies = stubSteps([TOOL_STEP, ANSWER_STEP]);

    await runAgent(
      GEMINI,
      'key',
      [{ role: 'user', content: 'what files are there' }],
      workspace(),
      { onActivity: () => undefined, onText: () => undefined },
      new AbortController().signal,
    );

    const second = bodies[1].messages as Message[];
    const assistant = second.find((m) => m.role === 'assistant');
    expect(assistant?.tool_calls).toBeDefined();
    expect((assistant?.tool_calls as Array<{ id: string }>)[0].id).toBe('call_1');
  });

  /**
   * The invariant an OpenAI-compatible provider enforces: every `tool` message
   * answers a call the preceding assistant message actually declared.
   */
  it('pairs every tool result with a call the provider can see', async () => {
    const bodies = stubSteps([TOOL_STEP, ANSWER_STEP]);

    await runAgent(
      GEMINI,
      'key',
      [{ role: 'user', content: 'what files are there' }],
      workspace(),
      { onActivity: () => undefined, onText: () => undefined },
      new AbortController().signal,
    );

    const second = bodies[1].messages as Array<Message & { tool_call_id?: string }>;
    const declared = new Set(
      second
        .filter((m) => m.role === 'assistant' && m.tool_calls)
        .flatMap((m) => (m.tool_calls as Array<{ id: string }>).map((call) => call.id)),
    );
    const answered = second.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);

    expect(answered.length).toBeGreaterThan(0);
    for (const id of answered) expect(declared.has(String(id))).toBe(true);
  });

  it('reaches a final answer, so the whole continuation is accepted', async () => {
    stubSteps([TOOL_STEP, ANSWER_STEP]);

    const { text, steps } = await runAgent(
      GEMINI,
      'key',
      [{ role: 'user', content: 'what files are there' }],
      workspace(),
      { onActivity: () => undefined, onText: () => undefined },
      new AbortController().signal,
    );

    expect(steps).toBe(2);
    expect(text).toBe('there is one file');
  });
});

// ---------------------------------------------------------------------------
// The same property, through the whole-response path rather than the stream
// ---------------------------------------------------------------------------

describe('a whole-response reply', () => {
  it('is appended without nesting either', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: 'whole' }, finish_reason: 'stop' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    const result = await complete(OPENAI, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal);
    const message = assistantMessage(OPENAI.kind, result.raw) as Message;

    expect(message).toEqual({ role: 'assistant', content: 'whole' });
  });

  it('keeps Anthropic blocks under content on the same path', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ content: [{ type: 'text', text: 'whole' }], stop_reason: 'end_turn' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    const result = await complete(ANTHROPIC, 'key', 'system', [{ role: 'user', content: 'hi' }], [], new AbortController().signal);
    const message = assistantMessage(ANTHROPIC.kind, result.raw) as Message;

    expect(Array.isArray(message.content)).toBe(true);
    expect(message.content).toEqual([{ type: 'text', text: 'whole' }]);
  });
});
