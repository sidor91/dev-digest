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
export function latestReviewBanner(reviews: readonly ReviewRecord[] | undefined): LatestReviewBanner | null {
  const latest = reviews?.find((r) => r.kind === "review");
  if (!latest) return null;
  return {
    verdict: latest.verdict,
    score: latest.score,
    findingsCount: latest.findings.length,
    blockers: latest.findings.filter((f) => f.severity === "CRITICAL" && !f.dismissed_at).length,
  };
}

/** Default length at which a path is shortened in the brief. */
export const SHORT_PATH_MAX = 48;

/** Shortens text longer than `max` characters in the middle with `…`, keeping its start and end.
    Counts code points, so a surrogate pair is never split. Show the full text in `title`. */
export function shortenMiddle(text: string, max = SHORT_PATH_MAX): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const keep = Math.max(max - 1, 2);
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}
