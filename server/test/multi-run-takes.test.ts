import { describe, expect, it } from 'vitest';
import {
  isConflict,
  takesFor,
  type AgentRunStatus,
  type RosterRun,
  type Severity,
  type Take,
} from '../src/modules/reviews/domain/multi-run/index.js';

function run(run_id: string, status: AgentRunStatus): RosterRun {
  return { run_id, status };
}

function flagged(run_id: string, severity: Severity) {
  return { run_id, severity };
}

describe('takesFor (AC-27)', () => {
  it('gives a done run with findings in the cluster the highest severity among them', () => {
    const takes = takesFor(
      [flagged('a', 'SUGGESTION'), flagged('a', 'CRITICAL'), flagged('a', 'WARNING')],
      [run('a', 'done')],
    );
    // The agent's take is its highest severity in the cluster.
    expect(takes).toEqual([{ run_id: 'a', take: 'CRITICAL' }]);
  });

  it('gives a done run with no finding in the cluster "did not flag"', () => {
    // A finished agent that did not report the issue did not flag it.
    expect(takesFor([flagged('a', 'WARNING')], [run('a', 'done'), run('b', 'done')])).toEqual([
      { run_id: 'a', take: 'WARNING' },
      { run_id: 'b', take: 'did_not_flag' },
    ]);
  });

  it.each<[AgentRunStatus, Take]>([
    ['failed', 'failed'],
    ['cancelled', 'failed'],
    ['queued', 'pending'],
    ['running', 'pending'],
  ])('gives a %s run with no finding the take %s', (status, take) => {
    // Failed and cancelled runs take "failed"; queued and running runs take "pending".
    expect(takesFor([flagged('a', 'WARNING')], [run('a', 'done'), run('b', status)])).toEqual([
      { run_id: 'a', take: 'WARNING' },
      { run_id: 'b', take },
    ]);
  });

  it('gives every roster run one take, in roster order', () => {
    const roster = [run('c', 'running'), run('a', 'done'), run('b', 'failed')];
    // One take per agent run of the multi-run, in the multi-run order.
    expect(takesFor([flagged('a', 'WARNING')], roster).map((take) => take.run_id)).toEqual(['c', 'a', 'b']);
  });

  it('gives no take to an agent outside the roster', () => {
    const takes = takesFor([flagged('a', 'WARNING'), flagged('outsider', 'CRITICAL')], [run('a', 'done')]);
    // Only agents of the multi-run get a take.
    expect(takes).toEqual([{ run_id: 'a', take: 'WARNING' }]);
  });

  it('gives no takes when the roster is empty', () => {
    // A multi-run whose agent runs were all deleted has no takes.
    expect(takesFor([flagged('a', 'WARNING')], [])).toEqual([]);
  });
});

describe('isConflict (AC-28)', () => {
  it.each<[string, boolean, Take[]]>([
    ['a severity and did not flag', true, ['WARNING', 'did_not_flag']],
    ['different severities', true, ['WARNING', 'CRITICAL']],
    ['different severities and did not flag', true, ['SUGGESTION', 'CRITICAL', 'did_not_flag']],
    ['equal severities and did not flag', true, ['WARNING', 'WARNING', 'did_not_flag']],
    ['equal severities', false, ['WARNING', 'WARNING']],
    ['one severity only', false, ['CRITICAL']],
    ['a severity and failed', false, ['WARNING', 'failed']],
    ['a severity and pending', false, ['WARNING', 'pending']],
    ['did not flag only', false, ['did_not_flag', 'did_not_flag']],
    ['no takes', false, []],
  ])('%s: conflict is %s', (_name, conflict, takes) => {
    // A conflict needs a severity with did not flag, or two different severities.
    expect(isConflict(takes)).toBe(conflict);
  });

  it('never marks a cluster of a one-agent multi-run as a conflict', () => {
    const takes = takesFor([flagged('a', 'CRITICAL'), flagged('a', 'SUGGESTION')], [run('a', 'done')]);
    // One agent gives one take, so there is nothing to disagree with.
    expect(isConflict(takes.map((take) => take.take))).toBe(false);
  });
});
