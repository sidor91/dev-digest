import type { CallToolResult, McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { Failure } from '../application/failures.js';
import { REPO_NAME } from '../application/resolve.js';
import type { ReviewRun, ReviewRunOutcome, ReviewRunProgress, ReviewRunRequest } from '../application/review-run.js';
import { failureResult, findingsResult, safeHead, STILL_RUNNING, successResult } from './result.js';

// Only type and length are checked here: a format error raised by the SDK would
// replace the tool's own next step.
const inputSchema = z.object({
  repo: z.string().max(200),
  pr: z.int().positive(),
  agent: z.string().max(200),
});

const idFormat = z.guid();

const DETAILS = 'Call get_findings with the same repo and pr and this run_id for the summary, reasons and fixes.';
/** For a joined run made elsewhere. */
const FOREIGN_WARNING =
  'This run was started outside this session and may cover an earlier commit. Compare with the PR head before relying on it.';
// A finished run is no longer joined, so the next call would pay for one.
const DONE_FOREIGN_WARNING = `${FOREIGN_WARNING} Calling run_agent_on_pr again will start a new paid run.`;
/** For a recovered run, after the usual next step. */
const EARLIER_RESULT =
  'This is an earlier result for the same commit. Call run_agent_on_pr again only if the user wants a new paid run.';

/** The one tool that writes. It gets the bound use case, and so never the starter. */
export function registerRunAgentOnPr(server: McpServer, run: ReviewRun): void {
  server.registerTool(
    'run_agent_on_pr',
    {
      description:
        'Review a GitHub pull request with one agent and wait for findings. Each run costs money, so call only with an agent the user named or confirmed; otherwise ask first. After a timeout, call get_findings first.',
      inputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (request, ctx) => {
      try {
        checkFormats(request);
        // The use case builds the reply, so that only a reply that was built delivers the run.
        return await run(request, ctx.mcpReq.signal, progressNotifier(ctx), toResult);
      } catch (error) {
        return failureResult(error, ctx.mcpReq.signal);
      }
    },
  );
}

/**
 * Sends progress to a request that asked for it with a token, and 0 is a token.
 * A notification is never awaited, so a slow or failed one holds nothing up.
 * The use case catches what `notify` throws.
 */
function progressNotifier({ mcpReq }: ServerContext): (progress: ReviewRunProgress) => void {
  const progressToken = mcpReq._meta?.progressToken;
  if (progressToken === undefined) return () => {};
  let sent = 0;
  return (progress) => {
    // The value has to grow with every notification, so it counts them.
    const params = { progressToken, progress: ++sent, message: progressMessage(progress) };
    mcpReq.notify({ method: 'notifications/progress', params }).catch(() => {});
  };
}

function progressMessage(progress: ReviewRunProgress): string {
  switch (progress.stage) {
    case 'preparing':
      return 'Preparing PR';
    case 'started':
      return 'Run started';
    case 'waiting':
      return `Waiting, ${progress.seconds} s`;
  }
}

/** Refuses a value that cannot match anything, before any request. */
function checkFormats({ repo, agent }: ReviewRunRequest): void {
  if (!REPO_NAME.test(repo)) throw new Failure('invalid_repo');
  if (!idFormat.safeParse(agent).success) throw new Failure('agent_not_found');
}

/** Short on purpose: get_findings gives the summary, reasons and fixes. */
function toResult(outcome: ReviewRunOutcome): CallToolResult {
  const { runId, reuse, requestedHeadSha, startedAt } = outcome;
  // No head means that the run was made elsewhere.
  const foreign = requestedHeadSha === null;
  const recovered = reuse === 'recovered';
  if (outcome.status === 'running') {
    return successResult({
      status: 'running',
      run_id: runId,
      reuse,
      ...(foreign && { requested_head_sha: null, warning: FOREIGN_WARNING }),
      ...(recovered && safeHead({ started_at: startedAt })),
      next: STILL_RUNNING,
    });
  }
  const { review, agentName, blockers } = outcome;
  return findingsResult({
    head: {
      status: 'done',
      run_id: runId,
      reuse,
      agent: agentName,
      requested_head_sha: requestedHeadSha,
      ...(foreign && { warning: DONE_FOREIGN_WARNING }),
      ...(recovered && { started_at: startedAt }),
      verdict: review.verdict,
      score: review.score,
      blockers,
    },
    findings: review.findings,
    detail: false,
    next: recovered ? `${DETAILS} ${EARLIER_RESULT}` : DETAILS,
  });
}
