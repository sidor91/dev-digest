import type { CallToolResult } from '@modelcontextprotocol/server';
import { Failure, type FailureKind } from '../application/failures.js';

const FAILURE_TEXT: Record<FailureKind, string> = {
  unavailable:
    'DevDigest is not reachable. No run was started. Start it with ./scripts/dev.sh in the DevDigest checkout, then call the tool again.',
  incompatible:
    'The API returned a response this server does not understand. Another service may be using its address, or the versions do not match. Check DEVDIGEST_API_URL and rebuild mcp/ in the DevDigest checkout, then call the tool again.',
  internal:
    'The call failed because of an internal error. Ask the user to check the DevDigest API log and the stderr log of this MCP server before calling the tool again.',
};

/**
 * Clients give the model only the structured content of a success, so both
 * forms are built from the same object.
 */
export function successResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

/**
 * Text only: with structured content present, some clients would show the model
 * that instead of the next step.
 */
export function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Anything that is not a `Failure` is a defect, and its message may quote API
 * data. A cancelled call is expected, so it leaves no log line.
 */
export function failureResult(error: unknown, signal: AbortSignal): CallToolResult {
  const kind = error instanceof Failure ? error.kind : 'internal';
  if (kind === 'internal' && !signal.aborted) {
    const name = error instanceof Error ? error.name : typeof error;
    console.error(`devdigest-mcp: internal error (${name})`);
  }
  return errorResult(FAILURE_TEXT[kind]);
}
