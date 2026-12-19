import { reviewPullRequest } from '@devdigest/reviewer-core';
import type { LLMProvider, UnifiedDiff } from '@devdigest/shared/adapters';
import { parseUnifiedDiff } from '../../../adapters/git/diff-parser.js';
import type { CaseReviewer, CaseReviewOutcome, CaseReviewRequest, ReviewEnginePort, RunProvider } from '../application/ports.js';

/**
 * The most new-side lines that hunks without body lines may declare in one
 * case diff. Grounding (`buildLineIndex` in reviewer-core) walks such a
 * hunk's declared range line by line into a `Set`, about 120 ms per million
 * lines, and throws past about 16 million (reviewer-core INSIGHTS
 * 2026-12-13). A saved case diff may declare billions, since the case rules
 * check spans; `git diff` never writes a hunk without lines.
 */
export const MAX_DECLARED_LINES = 1_000_000;

/** The lines grounding would walk for hunks that list no line numbers. */
function declaredLines(diff: UnifiedDiff): number {
  let total = 0;
  for (const file of diff.files) {
    for (const hunk of file.hunks) {
      if (hunk.newLineNumbers.length === 0) total += Math.max(hunk.newLines, 1);
    }
  }
  return total;
}

/**
 * One case-trial through the review engine with only the AC-26 inputs: the
 * case diff, the PR title and description (wrapped as untrusted by the
 * engine), the copied system prompt and skill texts, model and strategy. No
 * repository map, callers, project documents, memory, Intent or task line.
 */
async function reviewCase(llm: LLMProvider, request: CaseReviewRequest): Promise<CaseReviewOutcome> {
  const diff = parseUnifiedDiff(request.diff);
  if (declaredLines(diff) > MAX_DECLARED_LINES) {
    throw new Error('The case diff declares too many lines to check its findings');
  }
  const outcome = await reviewPullRequest({
    systemPrompt: request.system_prompt,
    model: request.model,
    diff,
    llm,
    strategy: request.strategy,
    skills: request.skills,
    ...(request.pr_description ? { prDescription: request.pr_description } : {}),
    prIdentity: { title: request.pr_title, author: '' },
    checkCancelled: request.checkCancelled,
  });
  return { kept: outcome.review.findings, dropped: outcome.dropped, cost_usd: outcome.costUsd };
}

/** The review engine port over `reviewPullRequest`; `resolve` is the container's provider lookup. */
export function createReviewEngine(resolve: (provider: RunProvider) => Promise<LLMProvider>): ReviewEnginePort {
  return {
    async prepare(provider): Promise<CaseReviewer> {
      const llm = await resolve(provider);
      return { review: (request) => reviewCase(llm, request) };
    },
  };
}
