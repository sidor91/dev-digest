import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type BlastRadiusPorts, readBlastRadius } from '../application/blast-radius.js';
import type { BlastRadiusRecord } from '../application/ports.js';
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
      description: 'Not implemented yet. Will return the impact map of a pull request.',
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

/** The map as structured content, and only its summary as text, so that the text stays short. */
function toResult(map: BlastRadiusRecord): CallToolResult {
  return {
    content: [{ type: 'text', text: map.summary }],
    structuredContent: { ...map },
  };
}
