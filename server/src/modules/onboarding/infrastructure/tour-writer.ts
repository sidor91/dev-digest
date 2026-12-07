import { z } from 'zod';
import type { LLMProvider } from '@devdigest/shared/adapters';
import { withTimeout } from '../../../platform/resilience.js';
import {
  GENERATION_ERROR_MESSAGES,
  GenerationError,
  type GenerationErrorCode,
  type GenerationFailure,
  type TourDraft,
  type TourWriter,
} from '../application/ports.js';
import { MODEL_MAX_OUTPUT_TOKENS, ONBOARDING_MODEL_TIMEOUT_MS } from '../domain/limits.js';

/**
 * The one model call of a tour generation (AC-10) and the mapping of every
 * generation failure to its code (plan decision 9; AC-15, AC-16).
 */

const Reason = z.object({ path: z.string(), reason: z.string().min(1).max(300) }).strict();

/**
 * What the model returns (plan decision 10). Strict, with `.nullable()`
 * instead of `.optional()`: OpenAI's strict `json_schema` needs every key.
 */
export const OnboardingTourDraft = z
  .object({
    architecture_md: z.string().min(1).max(8000),
    diagram: z.string().max(4000).nullable(),
    critical_path_reasons: z.array(Reason).max(20),
    reading_path_reasons: z.array(Reason).max(20),
    run_steps: z
      .array(
        z
          .object({
            folder: z.string().max(200),
            command: z.string().min(1).max(500),
            note: z.string().max(200).nullable(),
          })
          .strict(),
      )
      .max(30),
  })
  .strict();

// The port type and the schema must describe the same object.
const _draftMatchesPort: z.ZodType<TourDraft> = OnboardingTourDraft;

export const TOUR_DRAFT_SCHEMA_NAME = 'OnboardingTourDraft';

export interface TourWriterOptions {
  /** Deadline of the call; the plan's constant unless a test shortens it. */
  timeoutMs?: number;
}

/**
 * A writer for one resolved model. `write` makes exactly one structured call:
 * temperature 0, `maxRetries: 0` (no schema re-prompt), `timeoutMs` set (on
 * OpenRouter this also turns off SDK transport retries), and an output cap.
 * The call is also wrapped in `withTimeout`, so every provider has the same
 * fixed deadline. Every failure becomes a `GenerationError`.
 */
export function createTourWriter(
  llm: LLMProvider,
  model: string,
  { timeoutMs = ONBOARDING_MODEL_TIMEOUT_MS }: TourWriterOptions = {},
): TourWriter {
  return {
    model,
    async write(messages) {
      const call = llm.completeStructured({
        model,
        schemaName: TOUR_DRAFT_SCHEMA_NAME,
        schema: OnboardingTourDraft,
        messages,
        temperature: 0,
        maxRetries: 0,
        timeoutMs,
        maxTokens: MODEL_MAX_OUTPUT_TOKENS,
      });
      let result;
      try {
        result = await withTimeout(call, timeoutMs);
      } catch (error) {
        // `withTimeout` only stops waiting: the provider request may still run
        // (and be billed). Hand its settling over so the caller stays busy.
        const settled = call.then(
          () => undefined,
          () => undefined,
        );
        throw new GenerationError(providerErrorCode(error), { cause: error, settled });
      }
      // Adapters parse with the schema already; a provider that does not is caught here.
      const parsed = OnboardingTourDraft.safeParse(result.data);
      if (!parsed.success) throw new GenerationError('invalid_output', { cause: parsed.error });
      return {
        data: parsed.data,
        // The requested model id from Settings (assumption A10), not the provider's echo.
        model,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        costUsd: result.costUsd,
      };
    },
  };
}

/**
 * The code and fixed message of any error thrown by a generation. Raw error
 * text is never returned. `ConfigError` (from `platform/errors.ts`, an HTTP
 * layer file) is recognised by its `config_error` code so this adapter does
 * not import it.
 */
export function classifyGenerationError(error: unknown): GenerationFailure {
  const code: GenerationErrorCode =
    error instanceof GenerationError
      ? error.code
      : hasCode(error, 'config_error')
        ? 'missing_api_key'
        : isTimeout(error)
          ? 'timeout'
          : isSchemaFailure(error)
            ? 'invalid_output'
            : 'internal';
  return { code, message: GENERATION_ERROR_MESSAGES[code] };
}

/** The code of an error thrown by the provider call. */
function providerErrorCode(error: unknown): GenerationErrorCode {
  if (isTimeout(error)) return 'timeout';
  if (isSchemaFailure(error)) return 'invalid_output';
  return 'provider_error';
}

/** `TimeoutError` from `withTimeout`, or the OpenAI or Anthropic SDK's connection timeout. */
function isTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'TimeoutError' ||
    error.name === 'APIConnectionTimeoutError' ||
    error.constructor.name === 'APIConnectionTimeoutError'
  );
}

/** All three adapters say this when the output does not match the schema. */
function isSchemaFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes('structured output failed schema validation');
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;
}
