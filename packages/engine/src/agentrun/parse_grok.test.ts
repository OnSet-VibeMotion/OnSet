import { describe, expect, it } from 'vitest';
import { GrokAuthHint } from '../tools';
import { KindError, KindText, KindToolCall, newParser } from './parse';

describe('grok streaming-messages-json', () => {
  it('parses text, onset tool names, usage, and auth errors', () => {
    const parser = newParser('grok');
    const text = parser.parse(
      JSON.stringify({
        type: 'assistant',
        session_id: 's1',
        message: { content: [{ type: 'text', text: 'hello' }] },
      }),
    );
    expect(text.filter((event) => event.kind === KindText)).toEqual([{ kind: KindText, text: 'hello' }]);
    const calls = parser.parse(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'c1',
              name: 'onset__tool_call',
              input: { tool: 'sfx_search', arguments: { query: 'hit' } },
            },
            { type: 'tool_use', id: 'c2', name: 'onset__hyperframes', input: { subcommand: 'docs' } },
          ],
        },
      }),
    );
    expect(calls.filter((event) => event.kind === KindToolCall)).toEqual([
      { kind: KindToolCall, tool: 'mcp__onset__sfx_search', call_id: 'c1', input: { query: 'hit' } },
      { kind: KindToolCall, tool: 'mcp__onset__hyperframes', call_id: 'c2', input: { subcommand: 'docs' } },
    ]);
    parser.parse(
      JSON.stringify({
        type: 'result',
        total_cost_usd: 0.02,
        num_turns: 1,
        usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 },
      }),
    );
    expect(parser.usage()).toMatchObject({
      input_tokens: 4,
      output_tokens: 4,
      cached_input_tokens: 1,
      cost_usd: 0.02,
      turns: 1,
    });
    const auth = newParser('grok').parse(JSON.stringify({ type: 'error', message: 'Not signed in' }));
    expect(auth).toEqual([{ kind: KindError, text: `Not signed in\n${GrokAuthHint}` }]);
    const other = newParser('grok').parse(JSON.stringify({ type: 'error', message: 'model missing' }));
    expect(other).toEqual([{ kind: KindError, text: 'model missing' }]);
    const failed = newParser('grok').parse(JSON.stringify({ type: 'result', is_error: true, result: 'Please login' }));
    expect(failed[0]).toMatchObject({ kind: KindError, text: `Please login\n${GrokAuthHint}` });
  });
});
