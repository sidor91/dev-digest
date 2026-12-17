/** Takes and conflicts of a finding cluster (spec AC-27, AC-28). */
import { higherSeverity, type Severity } from './clustering.js';

export type AgentRunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** One agent's stance on one cluster. */
export type Take = Severity | 'did_not_flag' | 'failed' | 'pending';

/** An agent run of the multi-run, in multi-run order. */
export interface RosterRun {
  run_id: string;
  status: AgentRunStatus;
}

export interface RunTake {
  run_id: string;
  take: Take;
}

const SEVERITIES: ReadonlySet<Take> = new Set<Take>(['CRITICAL', 'WARNING', 'SUGGESTION']);

function takeWithoutFinding(status: AgentRunStatus): Take {
  if (status === 'done') return 'did_not_flag';
  if (status === 'failed' || status === 'cancelled') return 'failed';
  return 'pending';
}

/**
 * AC-27: one take per agent run of the roster, in roster order, and none for
 * any other run. A run with findings in the cluster takes their highest severity.
 */
export function takesFor(
  findings: readonly { run_id: string; severity: Severity }[],
  roster: readonly RosterRun[],
): RunTake[] {
  const highest = new Map<string, Severity>();
  for (const finding of findings) {
    const current = highest.get(finding.run_id);
    highest.set(finding.run_id, current ? higherSeverity(current, finding.severity) : finding.severity);
  }
  return roster.map((run) => ({ run_id: run.run_id, take: highest.get(run.run_id) ?? takeWithoutFinding(run.status) }));
}

/**
 * AC-28: a conflict when a severity take meets a `did_not_flag` take, or when
 * the severity takes differ. `failed` and `pending` takes count for neither.
 */
export function isConflict(takes: readonly Take[]): boolean {
  const severities = new Set(takes.filter((take) => SEVERITIES.has(take)));
  if (severities.size > 1) return true;
  return severities.size === 1 && takes.includes('did_not_flag');
}
