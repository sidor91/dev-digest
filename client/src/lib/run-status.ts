/** True for an agent run that has not ended: `queued` (waiting for a free slot) or `running`. */
export function isActiveRunStatus(status: string | null | undefined): boolean {
  return status === "queued" || status === "running";
}
