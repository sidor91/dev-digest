import type { Container } from '../../platform/container.js';
import type { UnifiedDiff } from '@devdigest/shared';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import * as schema from '../../db/schema.js';
import type { PullRow } from './repository.js';

/**
 * Load the unified diff for a PR. Prefers a real `git diff base...head`; falls
 * back to assembling a synthetic unified diff from the persisted pr_files
 * patches (so the reviewer works even before a clone completes / in tests).
 */
export async function loadDiff(
  container: Container,
  pull: PullRow,
  repoRow: typeof schema.repos.$inferSelect,
  files: (typeof schema.prFiles.$inferSelect)[],
  matchingDiff: boolean,
): Promise<{ diff: UnifiedDiff; baseSha: string | null }> {
  try {
    const repo = { owner: repoRow.owner, name: repoRow.name };
    const git = container.git;
    const baseSha = pull.baseSha ?? await git.resolveCommit(repo, pull.base);
    const diff = await git.diff(repo, baseSha, pull.headSha);
    if (diff.files.length > 0 || (matchingDiff && pull.detailHeadSha && pull.filesCount === 0)) return { diff, baseSha };
  } catch {
    /* fall through to pr_files reconstruction */
  }
  if (!matchingDiff || (!files.length && (!pull.detailHeadSha || pull.filesCount > 0))) {
    throw new Error('No local diff is available for this PR revision. Refresh the PR and try again.');
  }
  return { diff: diffFromPrFiles(files), baseSha: pull.baseSha };
}

/** Reconstruct a UnifiedDiff from persisted pr_files patches. */
function diffFromPrFiles(files: (typeof schema.prFiles.$inferSelect)[]): UnifiedDiff {
  const parts: string[] = [];
  for (const f of files) {
    if (!f.patch) continue;
    parts.push(`diff --git a/${f.path} b/${f.path}`);
    parts.push(`--- a/${f.path}`);
    parts.push(`+++ b/${f.path}`);
    parts.push(f.patch);
  }
  return parseUnifiedDiff(parts.join('\n'));
}
