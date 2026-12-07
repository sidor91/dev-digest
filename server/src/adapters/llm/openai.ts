import OpenAI from 'openai';
import type {
  LLMProvider,
  ModelInfo,
  CompletionRequest,
  CompletionResult,
  StructuredRequest,
  StructuredResult,
} from '@devdigest/shared';
import { defaultIsRetryable, withRetry, withTimeout, type RetryOptions } from '../../platform/resilience.js';
import { toJsonSchema, parseWithRepair } from '../../platform/structured.js';
import { estimateCost } from './pricing.js';
import { ExternalServiceError } from '../../platform/errors.js';

const DEFAULT_TIMEOUT = 60_000;
const EMBED_MODEL = 'text-embedding-3-small';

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
      !(err instanceof OpenAI.APIConnectionTimeoutError) &&
      (err instanceof OpenAI.APIConnectionError || defaultIsRetryable(err)),
  };
}

/**
 * GPT-5 and the o-series reasoning models reject a custom `temperature` (only
 * the default is allowed) and use `max_completion_tokens` instead of
 * `max_tokens`. Detect them so we can omit/remap those params.
 */
function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o1|o3|o4)/.test(model);
}

/** Build the temperature + token-cap params appropriate for the given model. */
function tuningParams(
  model: string,
  temperature: number | undefined,
  maxTokens: number | undefined,
): Record<string, number> {
  if (isReasoningModel(model)) {
    return maxTokens ? { max_completion_tokens: maxTokens } : {};
  }
  const p: Record<string, number> = { temperature: temperature ?? 0 };
  if (maxTokens) p.max_tokens = maxTokens;
  return p;
}

/**
 * OpenAI LLMProvider.
 * - listModels: dynamic via GET /models (not hardcoded).
 * - completeStructured: response_format json_schema + Zod validate + reprompt.
 * - embed: text-embedding-3-small (1536 dims).
 */
export class OpenAIProvider implements LLMProvider {
  readonly id = 'openai' as const;
  private client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey });
  }

  async listModels(): Promise<ModelInfo[]> {
    return withRetry(async () => {
      const res = await this.client.models.list();
      return res.data
        .filter((m) => m.id.startsWith('gpt') || m.id.includes('o1') || m.id.includes('o3'))
        .map((m) => ({ id: m.id, provider: 'openai' as const, created: m.created }));
    });
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    return withRetry(
      () => withTimeout(this.doComplete(req), req.timeoutMs ?? DEFAULT_TIMEOUT),
      retryOptions(req.timeoutMs),
    );
  }

  private async doComplete(req: CompletionRequest): Promise<CompletionResult> {
    const res = await this.client.chat.completions.create({
      model: req.model,
      messages: req.messages,
      ...tuningParams(req.model, req.temperature ?? 0.2, req.maxTokens),
    }, sdkRequestOptions(req.timeoutMs));
    const text = res.choices?.[0]?.message?.content ?? '';
    const tokensIn = res.usage?.prompt_tokens ?? 0;
    const tokensOut = res.usage?.completion_tokens ?? 0;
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
    const maxRetries = req.maxRetries ?? 2;
    const messages = [...req.messages];
    let tokensIn = 0;
    let tokensOut = 0;
    let hasCompleteUsage = true;
    let lastRaw = '';

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      if (attempt > 1) req.onSchemaRetry?.({
        attempt,
        message_characters: messages.reduce((total, message) => total + message.content.length, 0),
      });
      const res = await withRetry(() =>
        withTimeout(
          this.client.chat.completions.create({
            model: req.model,
            messages,
            ...tuningParams(req.model, req.temperature, req.maxTokens),
            response_format: {
              type: 'json_schema',
              json_schema: { name: req.schemaName, schema: jsonSchema.schema, strict: true },
            },
          }, sdkRequestOptions(req.timeoutMs)),
          req.timeoutMs ?? DEFAULT_TIMEOUT,
        ),
        retryOptions(req.timeoutMs),
      );
      lastRaw = res.choices?.[0]?.message?.content ?? '';
      const promptTokens = res.usage?.prompt_tokens;
      const completionTokens = res.usage?.completion_tokens;
      hasCompleteUsage &&= promptTokens != null && completionTokens != null;
      tokensIn += promptTokens ?? 0;
      tokensOut += completionTokens ?? 0;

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
      // reprompt-on-error
      messages.push({ role: 'assistant', content: lastRaw });
      messages.push({ role: 'user', content: parsed.repromptMessage });
    }

    throw new ExternalServiceError('OpenAI structured output failed schema validation', {
      raw: lastRaw,
    });
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    return withRetry(async () => {
      const res = await withTimeout(
        this.client.embeddings.create({ model: EMBED_MODEL, input: texts }),
        DEFAULT_TIMEOUT,
      );
      return res.data.map((d) => d.embedding);
    });
  }
}
