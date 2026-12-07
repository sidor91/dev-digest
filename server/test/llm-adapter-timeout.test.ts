import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import AnthropicSdk from '@anthropic-ai/sdk';
import OpenAISdk from 'openai';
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

/**
 * With `timeoutMs` set the SDK makes no retries of its own (`maxRetries: 0`),
 * so the adapter's `withRetry` must retry a dropped connection itself. A
 * connection timeout must still end the call: retrying it would start a new
 * billed request after the caller's deadline.
 */
type ConnectionErrors = { connection: () => Error; timeout: () => Error };

function failingOnce(provider: object, kind: 'openai' | 'anthropic', error: () => Error, failures: number) {
  let calls = 0;
  const create = async () => {
    calls += 1;
    if (calls <= failures) throw error();
    return kind === 'openai'
      ? { choices: [{ message: { content: JSON.stringify({ ok: true }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }
      : { content: [{ type: 'tool_use', id: 't', name: 'Result', input: { ok: true } }], usage: { input_tokens: 1, output_tokens: 1 } };
  };
  (provider as { client: unknown }).client =
    kind === 'openai' ? { chat: { completions: { create } } } : { messages: { create } };
  return () => calls;
}

describe.each([
  [
    'OpenAI',
    'openai' as const,
    () => new OpenAIProvider('test-key'),
    {
      connection: () => new OpenAISdk.APIConnectionError({ message: 'Connection error.' }),
      timeout: () => new OpenAISdk.APIConnectionTimeoutError(),
    } satisfies ConnectionErrors,
  ],
  [
    'Anthropic',
    'anthropic' as const,
    () => new AnthropicProvider('test-key'),
    {
      connection: () => new AnthropicSdk.APIConnectionError({ message: 'Connection error.' }),
      timeout: () => new AnthropicSdk.APIConnectionTimeoutError(),
    } satisfies ConnectionErrors,
  ],
])('%s adapter: connection errors with SDK retries off', (_name, kind, make, errors) => {
  it('retries a dropped connection once and succeeds', async () => {
    const provider = make();
    const calls = failingOnce(provider, kind, errors.connection, 1);
    const result = await provider.completeStructured({
      model: 'm', schemaName: 'Result', schema, messages, timeoutMs: 5000, maxRetries: 0,
    });
    expect(result.data).toEqual({ ok: true });
    expect(calls()).toBe(2);
  });

  it('leaves connection retries to the SDK when no timeoutMs is set', async () => {
    const provider = make();
    const calls = failingOnce(provider, kind, errors.connection, 1);
    await expect(provider.completeStructured({
      model: 'm', schemaName: 'Result', schema, messages, maxRetries: 0,
    })).rejects.toBeInstanceOf(Error);
    expect(calls()).toBe(1);
  });

  it('does not retry a connection timeout', async () => {
    const provider = make();
    const calls = failingOnce(provider, kind, errors.timeout, 1);
    await expect(provider.completeStructured({
      model: 'm', schemaName: 'Result', schema, messages, timeoutMs: 5000, maxRetries: 0,
    })).rejects.toBeInstanceOf(Error);
    expect(calls()).toBe(1);
  });
});
