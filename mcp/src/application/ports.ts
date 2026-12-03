export interface AgentRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly model: string;
  readonly enabled: boolean;
  /** Average cost of priced runs. `null` means the cost is unknown, not zero. */
  readonly avgCostUsd: number | null;
}

/** Read port of the agent listing use case. */
export interface AgentDirectory {
  listAgents(signal: AbortSignal): Promise<readonly AgentRecord[]>;
}

/**
 * The only port that changes anything: it starts a paid run. Kept apart from
 * the read ports so that a read tool cannot receive it. It takes no abort
 * signal because the run ID of a started review must not be lost.
 */
export interface ReviewStarter {
  startReview(pullId: string, agentId: string): Promise<{ readonly runId: string }>;
}
