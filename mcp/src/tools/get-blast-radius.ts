import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { errorResult } from './result.js';

// Only type and length are checked here: a format error raised by the SDK would
// replace the tool's own next step.
const inputSchema = z.object({
  repo: z.string().max(200),
  pr: z.int().positive(),
});

const NOT_IMPLEMENTED =
  'get_blast_radius is not implemented yet. No impact data was computed; do not treat this as no impact. Continue with run_agent_on_pr or get_findings.';

/** Takes no ports: the tool must not send any request. */
export function registerGetBlastRadius(server: McpServer): void {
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
    () => errorResult(NOT_IMPLEMENTED),
  );
}
