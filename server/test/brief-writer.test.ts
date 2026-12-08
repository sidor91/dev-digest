import { describe, expect, it } from 'vitest';
import type { ChatMessage, LLMProvider, StructuredRequest, StructuredResult } from '@devdigest/shared/adapters';
import { ConfigError, ExternalServiceError } from '../src/platform/errors.js';
import { TimeoutError } from '../src/platform/resilience.js';
import {
  BRIEF_ERROR_MESSAGES,
  BriefGenerationError,
  type BriefDraft,
} from '../src/modules/brief/application/ports.js';
import { BRIEF_MAX_OUTPUT_TOKENS, BRIEF_MODEL_TIMEOUT_MS } from '../src/modules/brief/domain/limits.js';
import { classifyBriefError, createBriefWriter } from '../src/modules/brief/infrastructure/brief-writer.js';

/**
 * T4 brief writer (AC-16, AC-20, AC-21; plan D6): exactly one structured
 * model call with temperature 0, no resend, a fixed timeout and output cap;
 * every failure maps to a code with a fixed message.
 */

const MODEL = 'openai/gpt-4.1-mini';
const MESSAGES: ChatMessage[] = [
  { role: 'system', content: 'system' },
  { role: 'user', content: 'user' },
];

const DRAFT: BriefDraft = {
  summary: 'Adds retry to the payment client.',
  risks: [
    {
      kind: 'reliability',
      title: 'Retries may double charge',
      explanation: 'A retried POST is not idempotent.',
      severity: 'high',
      file_refs: ['src/pay.ts'],
    },
  ],
  review_focus: [{ file: 'src/pay.ts', line: 12, reason: 'The retry loop.' }],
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
        tokensIn: 8200,
        tokensOut: 1300,
        costUsd: 0.014,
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
    return error instanceof BriefGenerationError
      ? { code: error.code, message: error.message }
      : { code: `not a BriefGenerationError: ${String(error)}`, message: '' };
  }
  return { code: 'resolved', message: '' };
}

class APIConnectionTimeoutError extends Error {}

describe('brief writer: the model call', () => {
  it('makes exactly one structured call with temperature 0, no resend, a timeout, and an output cap', async () => {
    const { llm, requests } = stubLlm();

    const result = await createBriefWriter(llm, MODEL).write(MESSAGES);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: MODEL,
      schemaName: 'PrBriefDraft',
      messages: MESSAGES,
      temperature: 0,
      maxRetries: 0,
      timeoutMs: BRIEF_MODEL_TIMEOUT_MS,
      maxTokens: BRIEF_MAX_OUTPUT_TOKENS,
    });
    expect(result).toEqual({ data: DRAFT, model: MODEL, tokensIn: 8200, tokensOut: 1300, costUsd: 0.014 });
  });

  it('reports the model id from Settings and no cost when the provider reports none', async () => {
    const { llm } = stubLlm(async () => ({ model: 'provider/resolved-name', costUsd: null }));

    const writer = createBriefWriter(llm, MODEL);
    const result = await writer.write(MESSAGES);

    expect(writer.model).toBe(MODEL);
    expect(result.model).toBe(MODEL);
    expect(result.costUsd).toBeNull();
  });

  it('sends a strict schema with loose caps: a sixth risk is valid, extra keys and an empty summary are not', async () => {
    const { llm, requests } = stubLlm();
    await createBriefWriter(llm, MODEL).write(MESSAGES);
    const schema = requests[0]!.schema;
    const risk = DRAFT.risks[0]!;
    const focus = DRAFT.review_focus[0]!;

    expect(schema.safeParse(DRAFT).success).toBe(true);
    expect(schema.safeParse({ ...DRAFT, risks: Array.from({ length: 20 }, () => risk) }).success).toBe(true);
    expect(schema.safeParse({ ...DRAFT, review_focus: Array.from({ length: 20 }, () => focus) }).success).toBe(true);
    expect(schema.safeParse({ ...DRAFT, risks: Array.from({ length: 21 }, () => risk) }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, review_focus: Array.from({ length: 21 }, () => focus) }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, summary: '' }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, summary: 'x'.repeat(1201) }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, extra: 'x' }).success).toBe(false);
    expect(schema.safeParse({ ...DRAFT, risks: [{ ...risk, severity: 'critical' }] }).success).toBe(false);
    expect(
      schema.safeParse({ ...DRAFT, risks: [{ ...risk, file_refs: Array.from({ length: 11 }, () => 'a.ts') }] }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...DRAFT, review_focus: [{ ...focus, line: 1.5 }] }).success).toBe(false);
    const { review_focus: _focus, ...withoutFocus } = DRAFT;
    expect(schema.safeParse(withoutFocus).success).toBe(false);
  });
});

describe('brief writer: failures', () => {
  it.each([
    ['a TimeoutError', () => new TimeoutError(10), 'timeout'],
    ['an SDK connection timeout', () => new APIConnectionTimeoutError('Request timed out.'), 'timeout'],
    [
      'an OpenRouter schema failure',
      () => new Error('OpenRouter structured output failed schema validation for PrBriefDraft'),
      'invalid_output',
    ],
    [
      'an OpenAI schema failure',
      () => new ExternalServiceError('OpenAI structured output failed schema validation', { raw: '{' }),
      'invalid_output',
    ],
    ['an HTTP error', () => Object.assign(new Error('402 secret provider text'), { status: 402 }), 'provider_error'],
  ] as const)('maps %s from the provider to its code with a fixed message', async (_name, error, code) => {
    const { llm, requests } = stubLlm(async () => {
      throw error();
    });

    const failure = await failureOf(createBriefWriter(llm, MODEL).write(MESSAGES));

    expect(failure).toEqual({ code, message: BRIEF_ERROR_MESSAGES[code] });
    expect(requests).toHaveLength(1);
  });

  it('reports invalid_output, with one call, when the provider returns data that does not match the schema', async () => {
    const { llm, requests } = stubLlm(async () => ({ data: { summary: 'only this' } }));

    expect((await failureOf(createBriefWriter(llm, MODEL).write(MESSAGES))).code).toBe('invalid_output');
    expect(requests).toHaveLength(1);
  });

  it('times out a slow provider with timeout at its own deadline', async () => {
    const { llm, requests } = stubLlm(() => new Promise(() => {}));
    const started = Date.now();

    const failure = await failureOf(createBriefWriter(llm, MODEL, { timeoutMs: 30 }).write(MESSAGES));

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
      await createBriefWriter(llm, MODEL, { timeoutMs: 20 }).write(MESSAGES);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BriefGenerationError);
    expect((caught as BriefGenerationError).code).toBe('timeout');
    const settled = (caught as BriefGenerationError).settled;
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

describe('brief writer: a provider call that already failed', () => {
  it('hands over no `settled` promise, so the pull request does not stay generating', async () => {
    const { llm } = stubLlm(async () => {
      throw Object.assign(new Error('500 provider text'), { status: 500 });
    });

    let caught: unknown;
    try {
      await createBriefWriter(llm, MODEL).write(MESSAGES);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BriefGenerationError);
    expect((caught as BriefGenerationError).code).toBe('provider_error');
    expect((caught as BriefGenerationError).settled).toBeUndefined();
  });
});

describe('classifyBriefError', () => {
  it.each([
    ['a BriefGenerationError keeps its code', (): unknown => new BriefGenerationError('invalid_output'), 'invalid_output'],
    ['a missing provider key', (): unknown => new ConfigError('OPENAI_API_KEY is not configured'), 'missing_api_key'],
    ['a TimeoutError', (): unknown => new TimeoutError(5), 'timeout'],
    ['any other error', (): unknown => new Error('database said: secret detail'), 'internal'],
    ['a thrown non-error', (): unknown => 'boom', 'internal'],
  ] as const)('%s gets its code and fixed message', (_name, error, code) => {
    expect(classifyBriefError(error())).toEqual({ code, message: BRIEF_ERROR_MESSAGES[code] });
  });
});
