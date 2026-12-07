import Anthropic from '@anthropic-ai/sdk';
import type {
  LLMProvider,
  ModelInfo,
  CompletionRequest,
  CompletionResult,
  StructuredRequest,
  StructuredResult,
  ChatMessage,
} from '@devdigest/shared';
import { defaultIsRetryable, withRetry, withTimeout, type RetryOptions } from '../../platform/resilience.js';
import { toJsonSchema, parseWithRepair } from '../../platform/structured.js';
import { estimateCost } from './pricing.js';
import { ExternalServiceError } from '../../platform/errors.js';

const DEFAULT_TIMEOUT = 60_000;
const DEFAULT_MAX_TOKENS = 4096;

/**
 * SDK request options for a caller-set deadline: the SDK aborts the HTTP
 * request itself at `timeoutMs`, with no SDK retries, so a timed-out call does
 * not keep running and billing behind `withTimeout` (which only stops
 * waiting). Without `timeoutMs` the SDK defaults stay. The adapter's own
 * `withRetry` is unchanged.
 */
function sdkRequestOptions(timeoutMs: number | undefined): { timeout: number; maxRetries: 0 } | undefined {
  return timeoutMs === undefined ? undefined : { timeout: timeoutMs, maxRetries: 0 };
}

/**
 * Adapter retry options. With `timeoutMs` set the SDK makes no retries of its
 * own (`sdkRequestOptions`), so `withRetry` also retries an SDK connection
 * error, which carries no status or `code` for `defaultIsRetryable` to see.
 * A connection timeout (a subclass) is not retried: the deadline ends the
 * call. Without `timeoutMs` the SDK still retries connections itself and the
 * defaults stay.
 */
function retryOptions(timeoutMs: number | undefined): RetryOptions | undefined {
  if (timeoutMs === undefined) return undefined;
  return {
    isRetryable: (err) =>
      !(err instanceof Anthropic.APIConnectionTimeoutError) &&
      (err instanceof Anthropic.APIConnectionError || defaultIsRetryable(err)),
  };
}

/** Anthropic has no embeddings API; embeddings come from the OpenAI Embedder. */
function splitSystem(messages: ChatMessage[]): {
  system: string;
  rest: Anthropic.MessageParam[];
} {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const rest = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  return { system, rest };
}

/**
 * Anthropic LLMProvider.
 * - listModels: dynamic via GET /models.
 * - completeStructured: FORCED tool-use (single tool, input_schema = our JSON
 *   schema, tool_choice forces it), parse tool_use.input, Zod validate + reprompt.
 * - embed: NOT supported (throws) — use the OpenAI Embedder for vectors.
 */
export class AnthropicProvider implements LLMProvider {
  readonly id = 'anthropic' as const;
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async listModels(): Promise<ModelInfo[]> {
    return withRetry(async () => {
      // SDK 0.33 exposes models.list()
      const res = await this.client.models.list();
      return res.data.map((m) => ({
        id: m.id,
        provider: 'anthropic' as const,
        label: m.display_name,
      }));
    });
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    return withRetry(
      () => withTimeout(this.doComplete(req), req.timeoutMs ?? DEFAULT_TIMEOUT),
      retryOptions(req.timeoutMs),
    );
  }

  private async doComplete(req: CompletionRequest): Promise<CompletionResult> {
    const { system, rest } = splitSystem(req.messages);
    const res = await this.client.messages.create({
      model: req.model,
      system: system || undefined,
      messages: rest,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: req.temperature ?? 0.2,
    }, sdkRequestOptions(req.timeoutMs));
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    const tokensIn = res.usage.input_tokens;
    const tokensOut = res.usage.output_tokens;
    return {
      text,
      model: req.model,
      tokensIn,
      tokensOut,
      costUsd: estimateCost(req.model, tokensIn, tokensOut),
    };
  }

  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const jsonSchema = toJsonSchema(req.schema, req.schemaName);
    const toolName = req.schemaName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const maxRetries = req.maxRetries ?? 2;
    const { system, rest } = splitSystem(req.messages);
    const messages: Anthropic.MessageParam[] = [...rest];
    let tokensIn = 0;
    let tokensOut = 0;
    let hasCompleteUsage = true;
    let lastRaw = '';

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      if (attempt > 1) req.onSchemaRetry?.({
        attempt,
        message_characters: system.length + messages.reduce((total, message) => total +
          (typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content).length), 0),
      });
      const res = await withRetry(() =>
        withTimeout(
          this.client.messages.create({
            model: req.model,
            system: system || undefined,
            messages,
            max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
            temperature: req.temperature ?? 0,
            tools: [
              {
                name: toolName,
                description: `Return the result as ${req.schemaName}.`,
                input_schema: jsonSchema.schema as Anthropic.Tool.InputSchema,
              },
            ],
            tool_choice: { type: 'tool', name: toolName },
          }, sdkRequestOptions(req.timeoutMs)),
          req.timeoutMs ?? DEFAULT_TIMEOUT,
        ),
        retryOptions(req.timeoutMs),
      );
      const promptTokens = res.usage?.input_tokens;
      const completionTokens = res.usage?.output_tokens;
      hasCompleteUsage &&= promptTokens != null && completionTokens != null;
      tokensIn += promptTokens ?? 0;
      tokensOut += completionTokens ?? 0;

      const toolUse = res.content.find(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      lastRaw = toolUse ? JSON.stringify(toolUse.input) : '';

      const parsed = parseWithRepair(req.schema, lastRaw);
      if (parsed.ok) {
        const costUsd = hasCompleteUsage ? estimateCost(req.model, tokensIn, tokensOut) : null;
        return {
          data: parsed.data,
          model: req.model,
          tokensIn,
          tokensOut,
          costUsd,
          ...(costUsd == null ? {} : { costSource: 'estimated' }),
          raw: lastRaw,
          attempts: attempt,
        };
      }
      messages.push({ role: 'assistant', content: res.content });
      messages.push({
        role: 'user',
        content: parsed.repromptMessage,
      });
    }

    throw new ExternalServiceError('Anthropic structured output failed schema validation', {
      raw: lastRaw,
    });
  }

  async embed(): Promise<number[][]> {
    throw new ExternalServiceError(
      'Anthropic does not provide embeddings; use the OpenAI Embedder.',
    );
  }
}
