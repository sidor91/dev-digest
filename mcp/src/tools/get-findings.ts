import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { Failure } from '../application/failures.js';
import { type FindingsOutcome, type FindingsPorts, type FindingsRequest, readFindings } from '../application/findings.js';
import { REPO_NAME } from '../application/resolve.js';
import { failureResult, findingsResult, successResult } from './result.js';

// Only type and length are checked here: a format error raised by the SDK would
// replace the tool's own next step.
const inputSchema = z.object({
  repo: z.string().max(200),
  pr: z.int().positive(),
  agent: z.string().max(200).optional(),
  run_id: z.string().max(200).optional(),
});

const idFormat = z.guid();

const STILL_RUNNING = 'Call get_findings with the same repo and pr and this run_id. Do not start another run.';
const OTHER_RUN_ACTIVE =
  'Another run is still active, and this result is not from it. Call get_findings with the same repo and pr and run_id set to running_run_id.';

export function registerGetFindings(server: McpServer, ports: FindingsPorts): void {
  server.registerTool(
    'get_findings',
    {
      description:
        'Get the saved verdict and findings with reasons and fixes. Call after run_agent_on_pr, or to read an earlier review without paying.',
      inputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ repo, pr, agent, run_id: runId }, ctx) => {
      try {
        const request = { repo, pr, agent, runId };
        checkFormats(request);
        return toResult(await readFindings(ports, request, ctx.mcpReq.signal));
      } catch (error) {
        return failureResult(error, ctx.mcpReq.signal);
      }
    },
  );
}

/** Refuses a value that cannot match anything, before any request. An empty string is not an absent one. */
function checkFormats({ repo, agent, runId }: FindingsRequest): void {
  if (!REPO_NAME.test(repo)) throw new Failure('invalid_repo');
  if (agent !== undefined && !idFormat.safeParse(agent).success) throw new Failure('agent_not_found');
  if (runId !== undefined && !idFormat.safeParse(runId).success) throw new Failure('run_not_in_pull');
}

function toResult(outcome: FindingsOutcome): CallToolResult {
  if (outcome.status === 'running') {
    return successResult({ status: 'running', run_id: outcome.runId, next: STILL_RUNNING });
  }
  const { review, agentName, blockers, runningRunId } = outcome;
  const otherRunActive = runningRunId !== undefined;
  return findingsResult({
    head: {
      status: 'done',
      run_id: review.runId,
      agent: agentName,
      finished_at: review.createdAt,
      verdict: review.verdict,
      score: review.score,
      blockers,
      ...(otherRunActive && { running_run_id: runningRunId }),
    },
    summary: review.summary,
    findings: review.findings,
    detail: true,
    next: otherRunActive ? OTHER_RUN_ACTIVE : undefined,
  });
}
