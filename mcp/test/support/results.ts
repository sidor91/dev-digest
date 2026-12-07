import { expect } from 'vitest';
import type { Secret } from './secrets.js';

export const MAX_BYTES = 16_000;

/**
 * The payload of a success, asserting what every success must be: structured
 * content, one text block with the same compact JSON, and at most 16 000 bytes.
 */
export function payloadOf(result: { content?: unknown; structuredContent?: unknown; isError?: unknown }): Record<string, any> {
  expect(result.isError ?? false).toBe(false);
  const content = result.content as { type: string; text: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe('text');
  expect(result.structuredContent, 'no structured content').toBeDefined();
  expect(content[0]!.text === JSON.stringify(result.structuredContent), 'text differs from structured content').toBe(true);
  expect(Buffer.byteLength(content[0]!.text), 'bytes of the text block').toBeLessThanOrEqual(MAX_BYTES);
  return result.structuredContent as Record<string, any>;
}

export const bytesOf = (payload: unknown): number => Buffer.byteLength(JSON.stringify(payload));

/** The rule under test, stated once for expected values: at most `max` code points. */
export function limited(text: string, max: number): string {
  const points = [...text];
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : text;
}

/** Neither the secret nor any longer piece of it appears. */
export function expectNoTrace(haystack: unknown, ...secrets: readonly Secret[]): void {
  const text = typeof haystack === 'string' ? haystack : JSON.stringify(haystack);
  for (const { core } of secrets) {
    for (let at = 0; at + 12 <= core.length; at += 4) {
      expect(text.includes(core.slice(at, at + 12)), 'a piece of a secret is in the output').toBe(false);
    }
  }
}
