import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AnthropicProvider } from '../src/adapters/llm/anthropic.js';
import { OpenAIProvider } from '../src/adapters/llm/openai.js';

/**
 * When a request sets `timeoutMs`, the OpenAI and Anthropic adapters pass it
 * to the SDK request itself with no SDK retries, so the SDK aborts the HTTP
 * request at the deadline. `withTimeout` alone only stops waiting, and the
 * SDK would keep a billed request (10-min default, 2 retries) running.
 * Without `timeoutMs` the SDK request options stay unchanged.
 */

const schema = z.object({ ok: z.boolean() });
const messages = [
  { role: 'system' as const, content: 'system' },
  { role: 'user' as const, content: 'user' },
];

/** Replaces the provider's private SDK client with a stub; records each `create` call's options. */
function stubClient(provider: object, client: (record: (options: unknown) => void) => unknown) {
  const options: unknown[] = [];
  (provider as { client: unknown }).client = client((value) => options.push(value));
  return options;
}

function openai() {
  const provider = new OpenAIProvider('test-key');
  const options = stubClient(provider, (record) => ({
    chat: {
      completions: {
        create: async (_body: unknown, requestOptions?: unknown) => {
          record(requestOptions);
          return {
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          };
        },
      },
    },
  }));
  return { provider, options };
}

function anthropic() {
  const provider = new AnthropicProvider('test-key');
  const options = stubClient(provider, (record) => ({
    messages: {
      create: async (_body: unknown, requestOptions?: unknown) => {
        record(requestOptions);
        return {
          content: [
            { type: 'tool_use', id: 't', name: 'Result', input: { ok: true } },
            { type: 'text', text: 'done' },
          ],
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
    },
  }));
  return { provider, options };
}

describe.each([
  ['OpenAI', openai],
  ['Anthropic', anthropic],
])('%s adapter: SDK request deadline', (_name, make) => {
  it('passes timeoutMs to the SDK with no SDK retries on a structured call', async () => {
    const { provider, options } = make();
    await provider.completeStructured({ model: 'm', schemaName: 'Result', schema, messages, timeoutMs: 1234, maxRetries: 0 });
    expect(options).toEqual([{ timeout: 1234, maxRetries: 0 }]);
  });

  it('leaves the SDK request options unchanged on a structured call without timeoutMs', async () => {
    const { provider, options } = make();
    await provider.completeStructured({ model: 'm', schemaName: 'Result', schema, messages, maxRetries: 0 });
    expect(options).toEqual([undefined]);
  });

  it('passes timeoutMs to the SDK with no SDK retries on a plain completion', async () => {
    const { provider, options } = make();
    await provider.complete({ model: 'm', messages, timeoutMs: 4321 });
    expect(options).toEqual([{ timeout: 4321, maxRetries: 0 }]);
  });

  it('leaves the SDK request options unchanged on a plain completion without timeoutMs', async () => {
    const { provider, options } = make();
    await provider.complete({ model: 'm', messages });
    expect(options).toEqual([undefined]);
  });
});
