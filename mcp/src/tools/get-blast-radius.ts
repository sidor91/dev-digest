import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type BlastRadiusPorts, readBlastRadius } from '../application/blast-radius.js';
import type { BlastDegradedReason, BlastRadiusRecord } from '../application/ports.js';
import { failureResult } from './result.js';

// Only type and length are checked here: a format error raised by the SDK would
// replace the tool's own next step.
const inputSchema = z.object({
  repo: z.string().max(200),
  pr: z.int().positive(),
});

export function registerGetBlastRadius(server: McpServer, ports: BlastRadiusPorts): void {
  server.registerTool(
    'get_blast_radius',
    {
      description:
        'Get what a pull request can break: direct callers of its changed symbols, with the endpoints and crons they reach. Call before reviewing or changing its code.',
      inputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ repo, pr }, ctx) => {
      try {
        return toResult(await readBlastRadius(ports, repo, pr, ctx.mcpReq.signal));
      } catch (error) {
        return failureResult(error, ctx.mcpReq.signal);
      }
    },
  );
}

// Fixed texts: each names the reason code, why the map is incomplete and what the user can do.
const DEGRADED_TEXT: Record<BlastDegradedReason, string> = {
  flag_off: 'The map is incomplete (flag_off): repository intelligence is off in DevDigest.',
  index_failed: 'The map is incomplete (index_failed): the last index failed. Resync the repository in DevDigest Studio.',
  index_partial: 'The map is incomplete (index_partial): the repository index is partial.',
  repo_too_large: 'The map is incomplete (repo_too_large): the repository is too large to index fully.',
  no_data: "The map is incomplete (no_data): there is no index data for this pull request's changes yet.",
};
const DEGRADED_FALLBACK = 'The map is incomplete.';
const NOT_EMPTY_WARNING = 'Do not read this as "nothing is affected".';

/**
 * The map as structured content, and only its summary as text, so that the text
 * stays short. A degraded map adds why it is incomplete.
 */
function toResult(map: BlastRadiusRecord): CallToolResult {
  const text =
    map.degraded === true
      ? `${map.summary} ${map.reason === undefined ? DEGRADED_FALLBACK : DEGRADED_TEXT[map.reason]} ${NOT_EMPTY_WARNING}`
      : map.summary;
  return {
    content: [{ type: 'text', text }],
    structuredContent: { ...map },
  };
}
