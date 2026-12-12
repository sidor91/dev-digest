import type { ReviewRecord, Verdict } from "@devdigest/shared";

/** What the brief banner shows of the latest review (D12): verdict, findings, blockers, score. */
export interface LatestReviewBanner {
  verdict: Verdict | null;
  score: number | null;
  findingsCount: number;
  blockers: number;
}

/** The newest review of kind `review` (reviews arrive newest first), as the Files changed tab
    selects it. Blockers are CRITICAL findings that are not dismissed, as the run accordion counts
    them. Null when the pull request has no such review. */
export function latestReviewBanner(
  reviews: readonly ReviewRecord[] | undefined,
): LatestReviewBanner | null {
  const latest = reviews?.find((r) => r.kind === "review");
  if (!latest) return null;
  return {
    verdict: latest.verdict,
    score: latest.score,
    findingsCount: latest.findings.length,
    blockers: latest.findings.filter((f) => f.severity === "CRITICAL" && !f.dismissed_at).length,
  };
}
