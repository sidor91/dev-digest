import { describe, expect, it } from 'vitest';
import type { ChatMessage, LLMProvider, StructuredRequest, StructuredResult } from '@devdigest/shared/adapters';
import { ConfigError, ExternalServiceError } from '../src/platform/errors.js';
import { TimeoutError } from '../src/platform/resilience.js';
import {
  GENERATION_ERROR_MESSAGES,
  GenerationError,
  type TourDraft,
} from '../src/modules/onboarding/application/ports.js';
import { MODEL_MAX_OUTPUT_TOKENS, ONBOARDING_MODEL_TIMEOUT_MS } from '../src/modules/onboarding/domain/limits.js';
import { classifyGenerationError, createTourWriter } from '../src/modules/onboarding/infrastructure/tour-writer.js';

/**
 * T6 tour writer (AC-10, AC-14, AC-15, AC-16): exactly one structured model
 * call with temperature 0, no schema re-prompt, and a fixed timeout; every
 * failure maps to a generation error code with a fixed message.
 */

const MODEL = 'openai/gpt-4.1-mini';
const MESSAGES: ChatMessage[] = [
  { role: 'system', content: 'system' },
  { role: 'user', content: 'user' },
];

const DRAFT: TourDraft = {
  architecture_md: '**api** serves the routes.',
  diagram: 'flowchart LR\n  A --> B',
  critical_path_reasons: [{ path: 'src/server.ts', reason: 'Builds the app.' }],
  reading_path_reasons: [{ path: 'src/server.ts', reason: 'Start here.' }],
  run_steps: [{ folder: '', command: 'pnpm install', note: null }],
};

type Answer = (req: StructuredRequest<unknown>) => Promise<Partial<StructuredResult<unknown>>>;

/** An LLM stub that records each structured request and answers with `answer`. */
function stubLlm(answer: Answer = async () => ({ data: DRAFT })) {
  const requests: StructuredRequest<unknown>[] = [];
  const llm = {
    id: 'openrouter',
    listModels: async () => [],
    complete: async () => {
      throw new Error('complete must not be called');
    },
    embed: async () => [],
    async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
      requests.push(req as StructuredRequest<unknown>);
      const partial = await answer(req as StructuredRequest<unknown>);
      return {
        data: DRAFT,
        model: req.model,
        tokensIn: 1200,
        tokensOut: 340,
        costUsd: 0.0042,
        raw: '{}',
        attempts: 1,
        ...partial,
      } as StructuredResult<T>;
    },
  } satisfies LLMProvider;
  return { llm, requests };
}

async function failureOf(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    return error instanceof GenerationError
      ? { code: error.code, message: error.message }
      : { code: `not a GenerationError: ${String(error)}`, message: '' };
  }
  return { code: 'resolved', message: '' };
}

class APIConnectionTimeoutError extends Error {}

describe('onboarding tour writer: the model call', () => {
  it('makes exactly one structured call with temperature 0, no re-prompt, a timeout, and an output cap', async () => {
    const { llm, requests } = stubLlm();

    const result = await createTourWriter(llm, MODEL).write(MESSAGES);

    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req).toMatchObject({
      model: MODEL,
      schemaName: 'OnboardingTourDraft',
      messages: MESSAGES,
      temperature: 0,
      maxRetries: 0,
      timeoutMs: ONBOARDING_MODEL_TIMEOUT_MS,
      maxTokens: MODEL_MAX_OUTPUT_TOKENS,
    });
    expect(result).toEqual({ data: DRAFT, model: MODEL, tokensIn: 1200, tokensOut: 340, costUsd: 0.0042 });
  });

  it('reports the model id from Settings and no cost when the provider reports none', async () => {
    const { llm } = stubLlm(async () => ({ model: 'provider/resolved-name', costUsd: null }));

    const writer = createTourWriter(llm, MODEL);
    const result = await writer.write(MESSAGES);

    expect(writer.model).toBe(MODEL);
    expect(result.model).toBe(MODEL);
    expect(result.costUsd).toBeNull();
  });

  it('sends a strict schema: every key present, null instead of a missing value, no extra keys', async () => {
    const { llm, requests } = stubLlm();
    await createTourWriter(llm, MODEL).write(MESSAGES);
    const schema = requests[0]!.schema;

    expect(schema.safeParse(DRAFT).success).toBe(true);
    expect(schema.safeParse({ ...DRAFT, diagram: null }).success).toBe(true);
    const { diagram: _diagram, ...withoutDiagram } = DRAFT;
    expect(schema.safeParse(withoutDiagram).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, extra: 'x' }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, architecture_md: '' }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, run_steps: [{ folder: '', command: '', note: null }] }).success).toBe(false);
    expect(
      schema.safeParse({ ...DRAFT, run_steps: Array.from({ length: 31 }, () => DRAFT.run_steps[0]) }).success,
    ).toBe(false);
  });
});

describe('onboarding tour writer: failures', () => {
  it.each([
    ['a TimeoutError', () => new TimeoutError(10), 'timeout'],
    ['an SDK connection timeout', () => new APIConnectionTimeoutError('Request timed out.'), 'timeout'],
    [
      'an OpenRouter schema failure',
      () => new Error('OpenRouter structured output failed schema validation for OnboardingTourDraft'),
      'invalid_output',
    ],
    [
      'an OpenAI schema failure',
      () => new ExternalServiceError('OpenAI structured output failed schema validation', { raw: '{' }),
      'invalid_output',
    ],
    ['an HTTP error', () => Object.assign(new Error('402 secret provider text'), { status: 402 }), 'provider_error'],
  ] as const)('maps %s from the provider to its code with a fixed message', async (_name, error, code) => {
    const { llm } = stubLlm(async () => {
      throw error();
    });

    const failure = await failureOf(createTourWriter(llm, MODEL).write(MESSAGES));

    expect(failure).toEqual({ code, message: GENERATION_ERROR_MESSAGES[code] });
  });

  it('reports invalid_output when the provider returns data that does not match the schema', async () => {
    const { llm } = stubLlm(async () => ({ data: { architecture_md: 'only this' } }));

    expect((await failureOf(createTourWriter(llm, MODEL).write(MESSAGES))).code).toBe('invalid_output');
  });

  it('times out a slow provider with timeout at its own deadline', async () => {
    const { llm, requests } = stubLlm(() => new Promise(() => {}));
    const started = Date.now();

    const failure = await failureOf(createTourWriter(llm, MODEL, { timeoutMs: 30 }).write(MESSAGES));

    expect(failure.code).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(requests[0]!.timeoutMs).toBe(30);
  });

  it('hands over the abandoned provider call on timeout: `settled` resolves only once that call settles', async () => {
    let finish!: () => void;
    const inner = new Promise<Partial<StructuredResult<unknown>>>((resolve) => {
      finish = () => resolve({});
    });
    const { llm } = stubLlm(() => inner);

    let caught: unknown;
    try {
      await createTourWriter(llm, MODEL, { timeoutMs: 20 }).write(MESSAGES);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GenerationError);
    expect((caught as GenerationError).code).toBe('timeout');
    const settled = (caught as { settled?: Promise<void> }).settled;
    expect(settled).toBeInstanceOf(Promise);

    let done = false;
    void settled!.then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(done).toBe(false);

    finish();
    await settled;
    expect(done).toBe(true);
  });
});

describe('classifyGenerationError', () => {
  it.each([
    ['a GenerationError keeps its code', (): unknown => new GenerationError('checkout_unavailable'), 'checkout_unavailable'],
    ['a missing provider key', (): unknown => new ConfigError('OPENAI_API_KEY is not configured'), 'missing_api_key'],
    ['a TimeoutError', (): unknown => new TimeoutError(5), 'timeout'],
    ['any other error', (): unknown => new Error('database said: secret detail'), 'internal'],
    ['a thrown non-error', (): unknown => 'boom', 'internal'],
  ] as const)('%s gets its code and fixed message', (_name, error, code) => {
    expect(classifyGenerationError(error())).toEqual({ code, message: GENERATION_ERROR_MESSAGES[code] });
  });
});
