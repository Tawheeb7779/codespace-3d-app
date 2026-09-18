// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAgent } from '@/lib/ai/agent';
import { complete, forgetStreamingRefusals, type ProviderConfig } from '@/lib/ai/provider';
import { toolsFor, toolsForTurn, type ToolContext } from '@/lib/ai/tools';
import { WORKFLOWS } from '@/lib/ai/workflows';

/**
 * What survives the trip out to a provider and back.
 *
 * Two separate properties, both about not losing information the architecture
 * already had. A tool call must come back carrying whatever the provider put on
 * it, and a turn must carry only the tools that turn is allowed to use.
 */

const GEMINI: ProviderConfig = { kind: 'gemini', model: 'gemini-3.6-flash', baseUrl: '' };
const HOSTED = { url: 'https://project.supabase.co/functions/v1/ai-proxy', headers: {} };

const frame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
const DONE = 'data: [DONE]\n\n';

function stream(frames: string[]) {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response(frames.join(''), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }),
  );
  return bodies;
}

type ToolCallPart = {
  id: string;
  type: string;
  thought_signature?: string;
  function: { name: string; arguments: string; thought_signature?: string };
};

beforeEach(() => {
  forgetStreamingRefusals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Fix 8 — provider fields on a streamed tool call
// ---------------------------------------------------------------------------

describe('a tool call that arrives over a stream', () => {
  /**
   * Google's OpenAI-compatible surface attaches a `thought_signature` to a
   * function call and refuses the next turn if the call comes back without one:
   * "Function call is missing a thought_signature in functionCall parts."
   * Rebuilding the call from an id, a name and an argument string dropped it.
   */
  it('keeps a field the provider added beside the call', async () => {
    stream([
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  thought_signature: 'sig-abc',
                  function: { name: 'list_files', arguments: '{}' },
                },
              ],
            },
          },
        ],
      }),
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      DONE,
    ]);

    const result = await complete(
      GEMINI,
      '',
      'system',
      [{ role: 'user', content: 'what files are there' }],
      [],
      new AbortController().signal,
      HOSTED,
      { onText: () => undefined },
    );

    const raw = result.raw as { tool_calls: ToolCallPart[] };
    expect(raw.tool_calls[0].thought_signature).toBe('sig-abc');
  });

  it('keeps one added inside the function object too', async () => {
    stream([
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'list_files', arguments: '{}', thought_signature: 'sig-inner' },
                },
              ],
            },
          },
        ],
      }),
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      DONE,
    ]);

    const result = await complete(
      GEMINI,
      '',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      HOSTED,
      { onText: () => undefined },
    );

    const raw = result.raw as { tool_calls: ToolCallPart[] };
    expect(raw.tool_calls[0].function.thought_signature).toBe('sig-inner');
  });

  it('still assembles the call itself correctly', async () => {
    stream([
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', thought_signature: 's', function: { name: 'read_file' } },
              ],
            },
          },
        ],
      }),
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"pa' } }] } }] }),
      frame({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.ts"}' } }] } }],
      }),
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      DONE,
    ]);

    const result = await complete(
      GEMINI,
      '',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      HOSTED,
      { onText: () => undefined },
    );

    expect(result.toolCalls[0]).toMatchObject({ id: 'call_1', name: 'read_file', input: { path: 'a.ts' } });
    // The split argument string is not corrupted by the extra-field merge.
    const raw = result.raw as { tool_calls: ToolCallPart[] };
    expect(raw.tool_calls[0].function.arguments).toBe('{"path":"a.ts"}');
  });

  /** The property that matters: it reaches the provider on the next turn. */
  it('sends it back when the conversation continues', async () => {
    const bodies = stream([
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  thought_signature: 'sig-abc',
                  function: { name: 'list_files', arguments: '{}' },
                },
              ],
            },
          },
        ],
      }),
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      DONE,
    ]);

    const files: Record<string, string> = { 'a.ts': 'x' };
    const ctx: ToolContext = {
      get files() {
        return files;
      },
      dirs: [],
      canWrite: true,
      allowDestructive: false,
      writeFile: () => undefined,
      deletePath: () => undefined,
      runShell: async () => 'ok',
      terminalOutput: () => '',
      onChange: () => undefined,
    };

    await runAgent(
      GEMINI,
      '',
      [{ role: 'user', content: 'what files are there' }],
      ctx,
      {
        onActivity: () => undefined,
        onText: () => undefined,
        pacingMs: 0,
        hostedEndpoint: async () => HOSTED,
      },
      new AbortController().signal,
    ).catch(() => undefined);

    // The second request carries the assistant message from the first.
    const second = bodies[1]?.messages as Array<{ role: string; tool_calls?: ToolCallPart[] }>;
    const assistant = second?.find((m) => m.role === 'assistant' && m.tool_calls);
    expect(assistant?.tool_calls?.[0].thought_signature).toBe('sig-abc');
  });

  /** The whole-response path always did this; it must keep doing it. */
  it('is preserved on the non-streamed path as before', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'call_1',
                        type: 'function',
                        thought_signature: 'sig-whole',
                        function: { name: 'list_files', arguments: '{}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    const result = await complete(
      GEMINI,
      '',
      'system',
      [{ role: 'user', content: 'hi' }],
      [],
      new AbortController().signal,
      HOSTED,
    );

    const raw = result.raw as { tool_calls: ToolCallPart[] };
    expect(raw.tool_calls[0].thought_signature).toBe('sig-whole');
  });
});

// ---------------------------------------------------------------------------
// Fix 5 — the tools a turn actually receives
// ---------------------------------------------------------------------------

describe('the tools a turn is given', () => {
  const MUTATING = ['write_file', 'edit_file', 'delete_file', 'run_command'];

  it('gives an ordinary writable turn everything it may need', () => {
    const names = toolsForTurn(true, false).map((tool) => tool.name);

    for (const required of MUTATING) expect(names).toContain(required);
    expect(names).toContain('read_file');
    expect(names).toContain('run_build');
    expect(names).toContain('get_diagnostics');
    expect(names.length).toBe(toolsFor(true).length);
  });

  it('withholds only the mutating tools from a read-only turn', () => {
    const readOnly = toolsForTurn(true, true).map((tool) => tool.name);

    for (const withheld of MUTATING) expect(readOnly).not.toContain(withheld);
    // Everything a review or explanation legitimately needs is still there.
    for (const kept of [
      'read_file',
      'search_files',
      'list_files',
      'get_project_structure',
      'get_diagnostics',
      'get_diff',
      'get_project_intelligence',
      'find_related_code',
    ]) {
      expect(readOnly).toContain(kept);
    }
  });

  it('never lets a read-only turn regain what the role denies', () => {
    expect(toolsForTurn(false, true).map((t) => t.name)).not.toContain('write_file');
    expect(toolsForTurn(false, false).map((t) => t.name)).not.toContain('write_file');
  });

  /** The declaration the wiring reads, so a workflow cannot drift from it. */
  it('has workflows that declare whether they mutate', () => {
    expect(WORKFLOWS.length).toBeGreaterThan(0);
    for (const workflow of WORKFLOWS) expect(typeof workflow.mutates).toBe('boolean');
    expect(WORKFLOWS.some((w) => !w.mutates)).toBe(true);
    expect(WORKFLOWS.some((w) => w.mutates)).toBe(true);
  });
});

describe('an agent turn marked read-only', () => {
  function ctx(): ToolContext {
    const files: Record<string, string> = { 'a.ts': 'x' };
    return {
      get files() {
        return files;
      },
      dirs: [],
      canWrite: true,
      allowDestructive: false,
      writeFile: () => undefined,
      deletePath: () => undefined,
      runShell: async () => 'ok',
      terminalOutput: () => '',
      onChange: () => undefined,
    };
  }

  const answer = [frame({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }), DONE];

  it('sends no mutating tool to the provider', async () => {
    const bodies = stream(answer);

    await runAgent(
      GEMINI,
      '',
      [{ role: 'user', content: 'explain this' }],
      ctx(),
      {
        onActivity: () => undefined,
        onText: () => undefined,
        readOnly: true,
        pacingMs: 0,
        hostedEndpoint: async () => HOSTED,
      },
      new AbortController().signal,
    );

    const sent = (bodies[0].tools as Array<{ function: { name: string } }>).map(
      (tool) => tool.function.name,
    );
    for (const withheld of ['write_file', 'edit_file', 'delete_file', 'run_command']) {
      expect(sent).not.toContain(withheld);
    }
    expect(sent).toContain('read_file');
  });

  it('still sends every tool on an ordinary turn', async () => {
    const bodies = stream(answer);

    await runAgent(
      GEMINI,
      '',
      [{ role: 'user', content: 'build me a page' }],
      ctx(),
      {
        onActivity: () => undefined,
        onText: () => undefined,
        pacingMs: 0,
        hostedEndpoint: async () => HOSTED,
      },
      new AbortController().signal,
    );

    const sent = (bodies[0].tools as Array<{ function: { name: string } }>).map(
      (tool) => tool.function.name,
    );
    expect(sent).toContain('write_file');
    expect(sent.length).toBe(toolsFor(true).length);
  });
});
