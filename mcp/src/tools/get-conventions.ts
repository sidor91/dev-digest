import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type ConventionPorts, readConventions, type RepositoryConventions } from '../application/conventions.js';
import { conventionsResult, failureResult } from './result.js';

// Only type and length are checked here: a format error raised by the SDK would
// replace the tool's own next step.
const inputSchema = z.object({
  repo: z.string().max(200),
});

const NONE_ACCEPTED = 'Accept conventions for this repository in DevDigest Studio.';

export function registerGetConventions(server: McpServer, ports: ConventionPorts): void {
  server.registerTool(
    'get_conventions',
    {
      description:
        "Get a repository's coding conventions accepted in DevDigest. Call before writing or reviewing its code.",
      inputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ repo }, ctx) => {
      try {
        return toResult(await readConventions(ports, repo, ctx.mcpReq.signal));
      } catch (error) {
        return failureResult(error, ctx.mcpReq.signal);
      }
    },
  );
}

function toResult({ repo, accepted, pending }: RepositoryConventions): CallToolResult {
  if (accepted.length > 0) return conventionsResult({ head: { repo }, conventions: accepted });
  return conventionsResult({ head: { repo, pending }, conventions: accepted, next: NONE_ACCEPTED });
}
