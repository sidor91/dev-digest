import { describe, expect, it } from 'vitest';
import {
  caseRunResult,
  dashboardAlert,
  latestFinished,
  metricDrops,
  periodStart,
  previousComparable,
  runsInPeriod,
  skillsChangedRuns,
  trendRuns,
  type HistoryRun,
} from '../src/modules/eval/domain/history.js';

/**
 * Run history rules (SPEC-2026-12-13-eval-pipeline, T11): the asterisk of
 * AC-47, the latest and previous comparable finished runs of AC-62/AC-67, the
 * alert banners of AC-62/AC-63, and the period and trend runs of AC-46/AC-64.
 * Pure functions; no clock is read.
 */

const T0 = Date.parse('2026-12-01T00:00:00Z');
const at = (day: number) => new Date(T0 + day * 86_400_000);

const SECRETS = { id: 'skill-secrets', version: 1 };
const SECRETS_V2 = { id: 'skill-secrets', version: 2 };
const ENV = { id: 'skill-env', version: 3 };

function run(id: string, day: number, overrides: Partial<HistoryRun> = {}): HistoryRun {
  return {
    id,
    agent_id: 'agent-1',
    status: 'succeeded',
    failure_reason: null,
    started_at: at(day),
    dataset: { fingerprint: 'fp-a' },
    scoring_rule_version: 'file-line-overlap/1',
    config: { agent_version: 7, skills: [SECRETS, ENV] },
    metrics: { recall: 0.8, precision: 0.9, grounding_pass_rate: 1 },
    ...overrides,
  };
}

const withSkills = (agentVersion: number, skills: HistoryRun['config']['skills']) => ({
  config: { agent_version: agentVersion, skills },
});

describe('skillsChangedRuns: the asterisk of AC-47', () => {
  it('marks no run whose skills match the previous run of the same agent version', () => {
    const runs = [run('r1', 1), run('r2', 2), run('r3', 3, withSkills(7, [ENV, SECRETS]))];
    // The first run of a version has nothing to differ from, and equal skills in another order are not a change.
    expect([...skillsChangedRuns(runs)]).toEqual([]);
  });

  it.each([
    ['a skill version changed', [SECRETS_V2, ENV]],
    ['a skill was added', [SECRETS, ENV, { id: 'skill-sql', version: 1 }]],
    ['a skill was removed', [SECRETS]],
  ])('marks a run when %s since the previous run of the same agent version', (_name, skills) => {
    const runs = [run('r1', 1), run('r2', 2, withSkills(7, skills))];
    // Ids or versions that differ from the previous v7 run give the later run the asterisk.
    expect([...skillsChangedRuns(runs)]).toEqual(['r2']);
  });

  it('compares with the previous run of the same agent version, not the run just before', () => {
    const runs = [
      run('v7-a', 1),
      run('v6', 2, withSkills(6, [SECRETS_V2])),
      run('v7-b', 3),
      run('v8', 4, withSkills(8, [SECRETS_V2])),
    ];
    // v7-b matches v7-a; v6 and v8 are the first runs of their versions.
    expect([...skillsChangedRuns(runs)]).toEqual([]);
  });

  it('orders runs by start time whatever the input order, and counts a failed run as a previous run', () => {
    const runs = [
      run('r3', 3, withSkills(7, [SECRETS_V2, ENV])),
      run('r1', 1),
      run('r2', 2, { ...withSkills(7, [SECRETS_V2, ENV]), status: 'failed', failure_reason: 'Interrupted' }),
    ];
    // r2 (failed) changed the skills after r1; r3 has the same skills as r2.
    expect([...skillsChangedRuns(runs)]).toEqual(['r2']);
  });

  it('keeps the runs of different agents apart', () => {
    const runs = [run('a1', 1), run('b1', 2, { agent_id: 'agent-2', ...withSkills(7, [SECRETS_V2]) })];
    // Agent 2's first v7 run is not compared with agent 1's run.
    expect([...skillsChangedRuns(runs)]).toEqual([]);
  });
});

describe('latestFinished and previousComparable (AC-62, AC-67)', () => {
  it('takes the newest succeeded run as the latest finished run', () => {
    const runs = [
      run('old', 1),
      run('new', 3),
      run('failed', 4, { status: 'failed', failure_reason: 'No case could be scored' }),
      run('running', 5, { status: 'running' }),
      run('mid', 2),
    ];
    // Failed, queued and running runs have no measured metrics, so the newest succeeded run is the latest.
    expect(latestFinished(runs)?.id).toBe('new');
  });

  it('has no latest finished run without a succeeded run', () => {
    // Only a failed run: no finished run to show.
    expect(latestFinished([run('f', 1, { status: 'failed', failure_reason: 'Interrupted' })])).toBeUndefined();
  });

  it('takes the newest earlier succeeded run with the same dataset and scoring rule version', () => {
    const latest = run('latest', 10);
    const runs = [
      latest,
      run('same-old', 1),
      run('same', 5),
      run('other-dataset', 6, { dataset: { fingerprint: 'fp-b' } }),
      run('other-rule', 7, { scoring_rule_version: 'file-line-overlap/2' }),
      run('failed', 8, { status: 'failed', failure_reason: 'Interrupted' }),
      run('later', 11),
    ];
    // Only `same` and `same-old` are comparable and earlier; `same` is the newer of them.
    expect(previousComparable(runs, latest)?.id).toBe('same');
  });

  it('has no previous comparable run when only other case sets were run before', () => {
    const latest = run('latest', 10);
    // AC-67: no such run, so the card shows "New case set".
    expect(previousComparable([latest, run('other', 1, { dataset: { fingerprint: 'fp-b' } })], latest)).toBeUndefined();
  });
});

describe('metricDrops: the drop of AC-62 in whole percentage points', () => {
  it('names each metric that dropped with its drop rounded to whole points', () => {
    const previous = run('p', 1, { metrics: { recall: 0.8, precision: 0.981, grounding_pass_rate: 0.9 } });
    const latest = run('l', 2, { metrics: { recall: 0.7, precision: 0.96, grounding_pass_rate: 0.95 } });
    // Recall fell 10 points and precision 2.1 points (shown as 2); grounding rose, so it is not named.
    expect(metricDrops(latest, previous)).toEqual([
      { metric: 'recall', points: 10 },
      { metric: 'precision', points: 2 },
    ]);
  });

  it('names no metric that stayed the same, is null on either side, or fell by less than half a point', () => {
    const previous = run('p', 1, { metrics: { recall: 0.8, precision: null, grounding_pass_rate: 0.9 } });
    const latest = run('l', 2, { metrics: { recall: 0.8, precision: 0.5, grounding_pass_rate: 0.897 } });
    // Equal recall, a null precision and a 0.3-point grounding drop make no whole-point drop.
    expect(metricDrops(latest, previous)).toEqual([]);
  });

  it.each([
    { name: 'just under one point (0.8 to 0.794)', before: 0.8, now: 0.794, drops: [] },
    { name: 'exactly one point (0.8 to 0.79)', before: 0.8, now: 0.79, drops: [{ metric: 'recall', points: 1 }] },
    { name: 'exactly one point that floating point puts under 0.01 (0.3 to 0.29)', before: 0.3, now: 0.29, drops: [{ metric: 'recall', points: 1 }] },
  ])('names a recall drop of $name only from one whole point', ({ before, now, drops }) => {
    const previous = run('p', 1, { metrics: { recall: before, precision: 0.9, grounding_pass_rate: 0.9 } });
    const latest = run('l', 2, { metrics: { recall: now, precision: 0.9, grounding_pass_rate: 0.9 } });
    // A drop under one percentage point is not shown (user decision, review round 1 R-S5).
    expect(metricDrops(latest, previous)).toEqual(drops);
  });
});

describe('dashboardAlert: the banners of AC-62 and AC-63', () => {
  it('shows the failure reason when the newest ended run failed', () => {
    const runs = [
      run('ok', 1),
      run('failed', 2, { status: 'failed', failure_reason: 'No case could be scored' }),
      run('queued', 3, { status: 'queued' }),
    ];
    // AC-63: the queued run has not ended, so the failed run is the latest run.
    expect(dashboardAlert(runs)).toEqual({ kind: 'failed', reason: 'No case could be scored' });
  });

  it('names the dropped metrics and the agent version of the latest finished run', () => {
    const runs = [
      run('old-failed', 0, { status: 'failed', failure_reason: 'Interrupted' }),
      run('previous', 1, { metrics: { recall: 0.8, precision: 0.9, grounding_pass_rate: 1 } }),
      run('latest', 2, { ...withSkills(8, [SECRETS]), metrics: { recall: 0.8, precision: 0.88, grounding_pass_rate: 1 } }),
    ];
    // AC-62: "Precision dropped 2 pts on v8"; an older failed run does not raise the failure banner.
    expect(dashboardAlert(runs)).toEqual({ kind: 'drop', drops: [{ metric: 'precision', points: 2 }], agent_version: 8 });
  });

  it('shows no banner without a drop, without a comparable run, or without runs', () => {
    const steady = [run('a', 1), run('b', 2)];
    const newSet = [run('a', 1), run('b', 2, { dataset: { fingerprint: 'fp-b' }, metrics: { recall: 0, precision: 0, grounding_pass_rate: 0 } })];
    // Equal metrics, a new case set and an empty history all give no alert.
    expect([dashboardAlert(steady), dashboardAlert(newSet), dashboardAlert([])]).toEqual([null, null, null]);
  });
});

describe('the selected period (AC-46, AC-64)', () => {
  it('starts the period the given number of days before now', () => {
    // A 30-day period ending on day 40 starts on day 10.
    expect(periodStart(at(40), 30)).toEqual(at(10));
  });

  it('lists every run started in the period, newest first', () => {
    const runs = [run('before', 9), run('first', 10), run('third', 12, { status: 'running' }), run('second', 11, { status: 'failed', failure_reason: 'x' })];
    // AC-46: runs of any status from the period start on, newest first.
    expect(runsInPeriod(runs, at(10)).map((r) => r.id)).toEqual(['third', 'second', 'first']);
  });

  it('plots the succeeded runs of the period in start order', () => {
    const runs = [run('c', 13), run('before', 9), run('a', 10), run('failed', 11, { status: 'failed', failure_reason: 'x' }), run('b', 12)];
    // AC-64: finished runs only, oldest first, so the chart reads left to right.
    expect(trendRuns(runs, at(10)).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('caseRunResult: a case in the latest finished run (AC-57)', () => {
  const trial = (pass: boolean | null, caseId = 'c1') => ({
    case_id: caseId,
    status: pass === null ? ('errored' as const) : ('scored' as const),
    pass,
  });

  it.each<[string, ReturnType<typeof trial>[], string]>([
    ['every trial passed', [trial(true), trial(true)], 'passed'],
    ['a scored trial failed', [trial(true), trial(false), trial(null)], 'failed'],
    ['every trial errored', [trial(null), trial(null)], 'errored'],
    ['the passed trials sit beside an errored one', [trial(true), trial(null)], 'errored'],
    ['the run has no trial of the case', [trial(true, 'other')], 'not_run'],
  ])('is the right result when %s', (_name, trials, expected) => {
    // A failed trial makes the case failed; otherwise an errored trial makes it errored; no trial is "not run".
    expect(caseRunResult(trials, 'c1')).toBe(expected);
  });
});
