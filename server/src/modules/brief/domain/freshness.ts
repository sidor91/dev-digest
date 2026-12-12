/**
 * A stored brief is out of date while the pull request's head commit differs
 * from the head commit stored with the brief (AC-13). Reading reports it; it
 * never triggers a generation (AC-15).
 */
export function isOutOfDate(prHead: string, briefHead: string): boolean {
  return prHead !== briefHead;
}
