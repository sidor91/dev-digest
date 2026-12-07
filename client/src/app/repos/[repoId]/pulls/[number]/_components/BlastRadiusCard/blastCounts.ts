import type { BlastRadius } from "@devdigest/shared";

export interface BlastCounts {
  symbols: number;
  callers: number;
  endpoints: number;
  crons: number;
}

/**
 * Header counts derived from the same data the rows show, so they always match.
 * Endpoints and crons are unique across all downstream entries.
 */
export function blastCounts(blast: BlastRadius): BlastCounts {
  const endpoints = new Set<string>();
  const crons = new Set<string>();
  let callers = 0;
  for (const impact of blast.downstream) {
    callers += impact.callers.length;
    for (const endpoint of impact.endpoints_affected) endpoints.add(endpoint);
    for (const cron of impact.crons_affected) crons.add(cron);
  }
  return {
    symbols: blast.changed_symbols.length,
    callers,
    endpoints: endpoints.size,
    crons: crons.size,
  };
}
