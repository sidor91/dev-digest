import { z } from 'zod';
import type { LLMProvider } from '@devdigest/shared/adapters';
import { withTimeout } from '../../../platform/resilience.js';
import {
  BRIEF_ERROR_MESSAGES,
  BriefGenerationError,
  type BriefDraft,
  type BriefFailure,
  type BriefFailureCode,
  type BriefWriter,
} from '../application/ports.js';
import { BRIEF_MAX_OUTPUT_TOKENS, BRIEF_MODEL_TIMEOUT_MS } from '../domain/limits.js';

/**
 * The one model call of a PR Brief generation (AC-16, plan D6) and the
 * mapping of every generation failure to its code (AC-20, AC-21).
 */

/**
 * What the model returns (plan D6). Strict objects, every key required, as
 * OpenAI's strict `json_schema` needs. The caps are loose on purpose: the
 * output checks keep 5 risks and 6 focus items (AC-35), so a sixth risk is
 * not an `invalid_output`.
 */
export const PrBriefDraft = z
  .object({
    summary: z.string().min(1).max(1200),
    risks: z
      .array(
        z
          .object({
            kind: z.string(),
            title: z.string(),
            explanation: z.string(),
            severity: z.enum(['high', 'medium', 'low']),
            file_refs: z.array(z.string()).max(10),
          })
          .strict(),
      )
      .max(20),
    review_focus: z
      .array(z.object({ file: z.string(), line: z.number().int(), reason: z.string() }).strict())
      .max(20),
  })
  .strict();

// The port type and the schema must describe the same object.
const _draftMatchesPort: z.ZodType<BriefDraft> = PrBriefDraft;

export const BRIEF_DRAFT_SCHEMA_NAME = 'PrBriefDraft';

export interface BriefWriterOptions {
  /** Deadline of the call; the plan's constant unless a test shortens it. */
  timeoutMs?: number;
}

/**
 * A writer for one resolved model. `write` makes exactly one structured call:
 * temperature 0, `maxRetries: 0` (no resend on invalid output), `timeoutMs`
 * set, and an output cap. The call is also wrapped in `withTimeout`, so every
 * provider has the same fixed deadline. Every failure becomes a
 * `BriefGenerationError`; a timed-out call hands over its `settled` promise.
 */
export function createBriefWriter(
  llm: LLMProvider,
  model: string,
  { timeoutMs = BRIEF_MODEL_TIMEOUT_MS }: BriefWriterOptions = {},
): BriefWriter {
  return {
    model,
    async write(messages) {
      const call = llm.completeStructured({
        model,
        schemaName: BRIEF_DRAFT_SCHEMA_NAME,
        schema: PrBriefDraft,
        messages,
        temperature: 0,
        maxRetries: 0,
        timeoutMs,
        maxTokens: BRIEF_MAX_OUTPUT_TOKENS,
      });
      // Registered before `withTimeout`, so it runs before a rejection of the
      // call reaches the catch below: `pending` then tells a call that failed
      // on its own from one abandoned at the deadline.
      let pending = true;
      const settled = call.then(
        () => {
          pending = false;
        },
        () => {
          pending = false;
        },
      );
      let result;
      try {
        result = await withTimeout(call, timeoutMs);
      } catch (error) {
        // `withTimeout` only stops waiting: the provider request may still run
        // (and be billed). Hand its settling over so the caller stays busy.
        throw new BriefGenerationError(providerErrorCode(error), {
          cause: error,
          ...(pending ? { settled } : {}),
        });
      }
      // Adapters parse with the schema already; a provider that does not is caught here.
      const parsed = PrBriefDraft.safeParse(result.data);
      if (!parsed.success) {
        // The call finished and was billed: carry its usage for the log (AC-17).
        // Known limit: a schema failure inside an adapter ("structured output
        // failed schema validation") reaches the catch above as an error with
        // no result, so it carries no usage.
        throw new BriefGenerationError('invalid_output', {
          cause: parsed.error,
          usage: { tokensIn: result.tokensIn, tokensOut: result.tokensOut, costUsd: result.costUsd ?? null },
        });
      }
      return {
        data: parsed.data,
        // The requested model id from Settings, not the provider's echo.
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
 * not import it (server INSIGHTS 2026-12-08).
 */
export function classifyBriefError(error: unknown): BriefFailure {
  const code: BriefFailureCode =
    error instanceof BriefGenerationError
      ? error.code
      : hasCode(error, 'config_error')
        ? 'missing_api_key'
        : isTimeout(error)
          ? 'timeout'
          : isSchemaFailure(error)
            ? 'invalid_output'
            : 'internal';
  return { code, message: BRIEF_ERROR_MESSAGES[code] };
}

/** The code of an error thrown by the provider call. */
function providerErrorCode(error: unknown): BriefFailureCode {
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
