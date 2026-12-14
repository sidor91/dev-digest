import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, expectTypeOf } from 'vitest';
import * as shared from '@devdigest/shared';
import {
  EvalCase,
  EvalCaseDraft,
  EvalCaseInput,
  EvalCaseListItem,
  EvalAgentDashboard,
  EvalCaseResult,
  EvalComparison,
  EvalDashboardOverview,
  EvalDatasetVersion,
  EvalExpectation,
  EvalFinding,
  EvalRun,
  EvalRunConfig,
  EvalRunDetail,
  EvalRunEstimate,
  EvalRunAllInput,
  EvalRunAllResponse,
  EvalRunMetrics,
  EvalRunStartInput,
  EvalTrendPoint,
  Finding,
} from '@devdigest/shared';

/** A valid expectation; each test overrides what it checks. */
function expectation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: 'must_find', file: 'src/auth.ts', start_line: 10, end_line: 12, ...overrides };
}

/** A valid case input; each test overrides what it checks. */
function caseInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Flags the raw SQL query',
    input_diff: 'diff --git a/src/auth.ts b/src/auth.ts\n@@ -1,1 +1,2 @@\n a\n+b\n',
    pr_title: 'Add login',
    pr_description: '',
    expectations: [expectation()],
    expect_no_findings: false,
    ...overrides,
  };
}

/** A valid stored case; each test overrides what it checks. */
function storedCase(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...caseInput(),
    id: 'case-1',
    agent_id: 'agent-1',
    source: null,
    created_at: '2026-12-13T10:00:00.000Z',
    updated_at: '2026-12-13T10:00:00.000Z',
    ...overrides,
  };
}

/** A full review finding, every optional field set. */
const finding = {
  id: 'f-1',
  severity: 'CRITICAL',
  category: 'security',
  title: 'SQL injection',
  file: 'src/auth.ts',
  start_line: 10,
  end_line: 12,
  rationale: 'Raw input reaches the query.',
  suggestion: 'Use a bound parameter.',
  confidence: 0.9,
  kind: 'lethal_trifecta',
  trifecta_components: ['untrusted_input'],
  evidence: [{ component: 'untrusted_input', file: 'src/auth.ts', line: 10 }],
};

/** Valid run metrics; each test overrides what it checks. */
function metrics(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    recall: 0.5,
    precision: 1,
    grounding_pass_rate: 0.75,
    invalid_citations: 1,
    case_trials_passed: 1,
    case_trials_scored: 2,
    case_trials_errored: 0,
    ...overrides,
  };
}

/** A valid finished run; each test overrides what it checks. */
function run(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'run-1',
    agent_id: 'agent-1',
    agent_name: 'Security Reviewer',
    status: 'succeeded',
    failure_reason: null,
    trials: 1,
    dataset_version: { number: 3, fingerprint: '1a2b3c4d' },
    case_count: 2,
    scoring_rule_version: 'file-line-overlap/1',
    config: {
      agent_version: 7,
      provider: 'openrouter',
      model: 'openai/gpt-4.1-mini',
      system_prompt: 'Review for security issues.',
      strategy: 'auto',
      skills: [
        { id: 'skill-2', name: 'OWASP', version: 4 },
        { id: 'skill-1', name: 'Secrets', version: 1 },
      ],
    },
    skills_changed_since_same_version: false,
    metrics: metrics(),
    progress: { done: 2, total: 2 },
    cost_usd: 0.0123,
    cost_partial: false,
    started_at: '2026-12-13T10:00:00.000Z',
    finished_at: '2026-12-13T10:01:00.000Z',
    duration_ms: 60000,
    ...overrides,
  };
}

/** A valid scored case-trial result; each test overrides what it checks. */
function caseResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    case_id: 'case-1',
    case_name: 'Flags the raw SQL query',
    case_deleted: false,
    trial: 1,
    status: 'scored',
    error: null,
    expectations: [
      { ...expectation(), outcome: 'found' },
      { ...expectation({ kind: 'must_not_flag', file: 'src/db.ts' }), outcome: 'not_hit' },
    ],
    kept_findings: [finding],
    dropped_findings: [{ finding: { ...finding, id: 'f-2', file: 'src/other.ts' }, reason: 'file not in diff' }],
    pass: true,
    cost_usd: 0.006,
    duration_ms: 30000,
    ...overrides,
  };
}

describe('shared eval contracts', () => {
  it('are byte-identical in the server and client copies', () => {
    const contract = (packageDir: string) =>
      readFileSync(path.resolve(import.meta.dirname, '../..', packageDir, 'src/vendor/shared/contracts/eval.ts'));
    const server = contract('server');
    const client = contract('client');
    // The client copy of contracts/eval.ts has exactly the bytes of the server copy.
    expect({ sameBytes: client.equals(server), text: client.toString('utf8') }).toEqual({
      sameBytes: true,
      text: server.toString('utf8'),
    });
  });

  it('no longer exports the unused template eval shapes', () => {
    const exported = Object.keys(shared);
    // The template shapes that the eval contracts replace are gone from the barrel.
    expect(
      ['EvalPerTrace', 'EvalOwnerKind', 'EvalRunRecord', 'EvalRunResult', 'EvalDashboard'].filter((name) =>
        exported.includes(name),
      ),
    ).toEqual([]);
  });
});

describe('EvalExpectation', () => {
  it('accepts both kinds with the display fields absent, null, or set', () => {
    // A must_find row without severity, category or title is valid.
    expect(EvalExpectation.safeParse(expectation()).success).toBe(true);
    // A must_not_flag row with null display fields is valid.
    expect(
      EvalExpectation.safeParse(
        expectation({ kind: 'must_not_flag', severity: null, category: null, title: null }),
      ).success,
    ).toBe(true);
    // Display fields keep the values a finding gave them.
    expect(
      EvalExpectation.parse(expectation({ severity: 'CRITICAL', category: 'security', title: 'SQL injection' })),
    ).toEqual(expectation({ severity: 'CRITICAL', category: 'security', title: 'SQL injection' }));
  });

  it.each([
    ['start line 1', { start_line: 1, end_line: 1 }, true],
    ['start line 0', { start_line: 0, end_line: 1 }, false],
    ['end line equal to the start line', { start_line: 10, end_line: 10 }, true],
    ['end line one below the start line', { start_line: 10, end_line: 9 }, false],
    ['a fractional line', { start_line: 1.5, end_line: 2 }, false],
    ['an unknown kind', { kind: 'should_find' }, false],
    ['an unknown severity', { severity: 'INFO' }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // Lines start at 1, the end is not before the start, and kind and severity are closed sets.
    expect(EvalExpectation.safeParse(expectation(overrides)).success).toBe(ok);
  });

  it('reports an end line before the start line on the end_line field', () => {
    const result = EvalExpectation.safeParse(expectation({ start_line: 10, end_line: 9 }));
    // The editor can mark the row's end line with the reason.
    expect(result.success ? [] : result.error.issues.map((issue) => issue.path)).toEqual([['end_line']]);
  });
});

describe('EvalCaseInput', () => {
  it('keeps every field of a full case, notes and source finding included', () => {
    const full = caseInput({ notes: 'From PR 482', source_finding_id: 'finding-1' });
    // A parsed case input is the same case input.
    expect(EvalCaseInput.parse(full)).toEqual(full);
  });

  it('accepts notes and source finding absent or null', () => {
    // Both optional fields may be left out.
    expect(EvalCaseInput.safeParse(caseInput()).success).toBe(true);
    // Both optional fields may be null.
    expect(EvalCaseInput.safeParse(caseInput({ notes: null, source_finding_id: null })).success).toBe(true);
  });

  it.each([
    ['an empty name', { name: '' }, false],
    ['a 1-character name', { name: 'a' }, true],
    ['a 120-character name', { name: 'a'.repeat(120) }, true],
    ['a 121-character name', { name: 'a'.repeat(121) }, false],
    ['an empty diff', { input_diff: '' }, false],
    ['no expectations with "Expect no findings" on', { expectations: [], expect_no_findings: true }, true],
    ['a missing "Expect no findings" switch', { expect_no_findings: undefined }, false],
    ['a missing PR title', { pr_title: undefined }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // The name has 1 to 120 characters, the diff is not empty, and the switch and PR meta are required.
    expect(EvalCaseInput.safeParse(caseInput(overrides)).success).toBe(ok);
  });

  it('reports an invalid expectation row by its position', () => {
    const result = EvalCaseInput.safeParse(
      caseInput({ expectations: [expectation(), expectation({ start_line: 10, end_line: 9 })] }),
    );
    // The editor can mark the second row.
    expect(result.success ? [] : result.error.issues.map((issue) => issue.path)).toEqual([
      ['expectations', 1, 'end_line'],
    ]);
  });
});

describe('EvalCase and EvalCaseListItem', () => {
  it('parses a stored case without a source and one made from a finding', () => {
    // A case typed by hand has no source.
    expect(EvalCase.parse(storedCase())).toEqual(storedCase());
    // A case made from a finding keeps the finding and its pull request.
    const fromFinding = storedCase({ source_finding_id: 'finding-1', source: { finding_id: 'finding-1', pr_id: 'pr-1' } });
    expect(EvalCase.parse(fromFinding)).toEqual(fromFinding);
  });

  it('requires the source field and the input rules', () => {
    // The source is null or set, never missing.
    expect(EvalCase.safeParse(storedCase({ source: undefined })).success).toBe(false);
    // A stored case follows the case input rules too.
    expect(EvalCase.safeParse(storedCase({ name: '' })).success).toBe(false);
  });

  it.each([
    ['passed', true],
    ['failed', true],
    ['errored', true],
    ['not_run', true],
    ['running', false],
  ])('a list item with latest result %s is valid: %s', (latest_result, ok) => {
    // The latest result is one of passed, failed, errored and not_run.
    expect(EvalCaseListItem.safeParse(storedCase({ latest_result })).success).toBe(ok);
  });
});

describe('EvalCaseDraft', () => {
  const draft = {
    agent_id: 'agent-1',
    case: caseInput({ source_finding_id: 'finding-1' }),
    warnings: ['file_not_in_diff', 'lines_outside_hunks'],
    existing_cases: [{ id: 'case-1', name: 'Flags the raw SQL query' }],
  };

  it('parses a draft with warnings and the cases already made from the finding', () => {
    // A parsed draft is the same draft.
    expect(EvalCaseDraft.parse(draft)).toEqual(draft);
  });

  it('accepts the empty diff of a draft whose file diff is unavailable', () => {
    // AC-8: the editor opens with an empty diff when no diff is available.
    expect(
      EvalCaseDraft.safeParse({ ...draft, case: caseInput({ input_diff: '' }), warnings: ['diff_unavailable'] })
        .success,
    ).toBe(true);
  });

  it('rejects an unknown warning', () => {
    // Warnings are file_not_in_diff, lines_outside_hunks and diff_unavailable.
    expect(EvalCaseDraft.safeParse({ ...draft, warnings: ['file_missing'] }).success).toBe(false);
  });
});

describe('EvalFinding', () => {
  it('has the same fields as the review Finding contract', () => {
    // The inline copy of the finding shape lists the fields of Finding.
    expect(Object.keys(EvalFinding.shape).sort()).toEqual(Object.keys(Finding.shape).sort());
  });

  it.each([
    ['a full finding', finding],
    ['a finding without optional fields', { ...finding, suggestion: undefined, kind: undefined, trifecta_components: undefined, evidence: undefined }],
    ['a finding with null optional fields', { ...finding, suggestion: null, kind: null, trifecta_components: null, evidence: null }],
    ['an unknown severity', { ...finding, severity: 'INFO' }],
    ['an unknown category', { ...finding, category: 'docs' }],
    ['an unknown kind', { ...finding, kind: 'note' }],
    ['a confidence above 1', { ...finding, confidence: 1.01 }],
    ['a fractional line', { ...finding, start_line: 1.5 }],
    ['an unknown trifecta component', { ...finding, trifecta_components: ['network'] }],
    ['evidence without a line', { ...finding, evidence: [{ component: 'exfil_path', file: 'a.ts' }] }],
  ])('treats %s as Finding does', (_label, input) => {
    const ours = EvalFinding.safeParse(input);
    const theirs = Finding.safeParse(input);
    // The eval finding accepts and rejects what Finding does, with the same parsed value.
    expect({ ok: ours.success, data: ours.data }).toEqual({ ok: theirs.success, data: theirs.data });
  });
});

describe('EvalDatasetVersion and EvalRunEstimate', () => {
  it.each([
    [1, true],
    [0, false],
    [1.5, false],
  ])('a dataset version number %s is valid: %s', (number, ok) => {
    // Dataset version numbers are whole numbers from 1.
    expect(EvalDatasetVersion.safeParse({ number, fingerprint: '1a2b3c' }).success).toBe(ok);
  });

  it('parses a full estimate and a partial one without a cost', () => {
    const full = { trials: 3, reviews: 24, estimated_cost_usd: 0.42, estimate_partial: false };
    // A known estimate keeps its numbers.
    expect(EvalRunEstimate.parse(full)).toEqual(full);
    // An unknown cost is null and may come with a partial flag.
    expect(EvalRunEstimate.safeParse({ ...full, estimated_cost_usd: null, estimate_partial: true }).success).toBe(true);
  });
});

describe('EvalRunConfig', () => {
  const config = run().config as Record<string, unknown>;

  it('keeps the skills in link order', () => {
    // The skills keep the order the run linked them in.
    expect(EvalRunConfig.parse(config).skills.map((skill) => skill.id)).toEqual(['skill-2', 'skill-1']);
  });

  it.each([
    ['provider openai', { provider: 'openai' }, true],
    ['provider anthropic', { provider: 'anthropic' }, true],
    ['an unknown provider', { provider: 'mistral' }, false],
    ['strategy single-pass', { strategy: 'single-pass' }, true],
    ['strategy map-reduce', { strategy: 'map-reduce' }, true],
    ['an unknown strategy', { strategy: 'parallel' }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // Provider and strategy are the agent's closed sets.
    expect(EvalRunConfig.safeParse({ ...config, ...overrides }).success).toBe(ok);
  });
});

describe('EvalRunMetrics', () => {
  it('accepts null rates when nothing was scored', () => {
    const empty = metrics({ recall: null, precision: null, grounding_pass_rate: null, case_trials_scored: 0 });
    // A rate with an empty denominator is null, not 0.
    expect(EvalRunMetrics.parse(empty)).toEqual(empty);
  });

  it.each([
    ['a recall of 0', { recall: 0 }, true],
    ['a recall of 1', { recall: 1 }, true],
    ['a recall below 0', { recall: -0.01 }, false],
    ['a precision above 1', { precision: 1.01 }, false],
    ['a negative invalid citation count', { invalid_citations: -1 }, false],
    ['a fractional passed count', { case_trials_passed: 1.5 }, false],
    ['a missing errored count', { case_trials_errored: undefined }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // Rates are fractions from 0 to 1 or null, and counts are whole numbers from 0.
    expect(EvalRunMetrics.safeParse(metrics(overrides)).success).toBe(ok);
  });
});

describe('EvalRun and EvalRunDetail', () => {
  it('parses a finished run and a queued one', () => {
    // A finished run keeps every field.
    expect(EvalRun.parse(run())).toEqual(run());
    // A queued run has no finish time, duration or cost yet.
    expect(
      EvalRun.safeParse(
        run({ status: 'queued', finished_at: null, duration_ms: null, cost_usd: null, progress: { done: 0, total: 2 } }),
      ).success,
    ).toBe(true);
  });

  it.each([
    ['status queued', { status: 'queued' }, true],
    ['status running', { status: 'running' }, true],
    ['status failed with a reason', { status: 'failed', failure_reason: 'Agent deleted' }, true],
    ['an unknown status', { status: 'cancelled' }, false],
    ['1 trial', { trials: 1 }, true],
    ['5 trials', { trials: 5 }, true],
    ['0 trials', { trials: 0 }, false],
    ['6 trials', { trials: 6 }, false],
    ['a dataset version 0', { dataset_version: { number: 0, fingerprint: 'x' } }, false],
    ['a missing skills-changed flag', { skills_changed_since_same_version: undefined }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // Status is a closed set and a run has 1 to 5 trials.
    expect(EvalRun.safeParse(run(overrides)).success).toBe(ok);
  });

  it('parses a run detail with its case-trial results', () => {
    const detail = { ...run(), results: [caseResult()] };
    // A run detail is the run plus its results.
    expect(EvalRunDetail.parse(detail)).toEqual(detail);
  });
});

describe('EvalCaseResult', () => {
  it('parses a scored result and an errored one of a deleted case', () => {
    // A scored result keeps outcomes, kept and dropped findings.
    expect(EvalCaseResult.parse(caseResult())).toEqual(caseResult());
    const errored = caseResult({
      case_id: null,
      case_deleted: true,
      status: 'errored',
      error: 'Timed out after 5 minutes',
      expectations: [],
      kept_findings: [],
      dropped_findings: [],
      pass: null,
      cost_usd: null,
    });
    // An errored case-trial of a deleted case has no pass, cost or case id.
    expect(EvalCaseResult.parse(errored)).toEqual(errored);
  });

  it.each([
    ['outcome missed', [{ ...expectation(), outcome: 'missed' }], true],
    ['outcome hit', [{ ...expectation({ kind: 'must_not_flag' }), outcome: 'hit' }], true],
    ['an unknown outcome', [{ ...expectation(), outcome: 'partial' }], false],
    ['no outcome', [expectation()], false],
    ['an end line before the start line', [{ ...expectation({ start_line: 5, end_line: 4 }), outcome: 'found' }], false],
  ])('an expectation with %s (%j) is valid: %s', (_label, expectations, ok) => {
    // Each expectation carries one of found, missed, hit and not_hit, and the line rules still hold.
    expect(EvalCaseResult.safeParse(caseResult({ expectations })).success).toBe(ok);
  });

  it.each([
    ['status scored', { status: 'scored' }, true],
    ['an unknown status', { status: 'skipped' }, false],
    ['a dropped finding without a reason', { dropped_findings: [{ finding }] }, false],
    ['a kept finding with an unknown severity', { kept_findings: [{ ...finding, severity: 'INFO' }] }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // Status is scored or errored, and findings follow the Finding shape.
    expect(EvalCaseResult.safeParse(caseResult(overrides)).success).toBe(ok);
  });
});

describe('EvalComparison', () => {
  const comparison = {
    base: run({ id: 'run-1' }),
    head: run({ id: 'run-2', started_at: '2026-12-13T11:00:00.000Z' }),
    same_dataset: true,
    same_scoring_rule: true,
    deltas: { recall: -0.25, precision: null, grounding_pass_rate: 0, invalid_citations: -1, cost_usd: 0.002 },
    skills_changed: [
      { id: 'skill-1', name: 'Secrets', base_version: 1, head_version: 2, base_position: 1, head_position: 0 },
      { id: 'skill-3', name: 'New', base_version: null, head_version: 1, base_position: null, head_position: 1 },
    ],
    case_changes: [
      { case_id: 'case-1', case_name: 'A', base: { passed: 1, trials: 1 }, head: { passed: 0, trials: 1 } },
      { case_id: 'case-2', case_name: 'Only in head', base: null, head: { passed: 1, trials: 1 } },
      { case_id: 'case-3', case_name: 'Only in base', base: { passed: 1, trials: 1 }, head: null },
    ],
    promote: { base: 'available', head: 'already_current' },
  };

  it('parses a comparison with negative and null deltas and one-sided cases', () => {
    // A parsed comparison is the same comparison.
    expect(EvalComparison.parse(comparison)).toEqual(comparison);
  });

  it.each([
    ['promote skill_missing', { promote: { base: 'skill_missing', head: 'available' } }, true],
    ['an unknown promote status', { promote: { base: 'stale', head: 'available' } }, false],
    ['a fractional invalid citation delta', { deltas: { ...comparison.deltas, invalid_citations: 0.5 } }, false],
    ['a missing cost delta', { deltas: { ...comparison.deltas, cost_usd: undefined } }, false],
  ])('with %s (%j) is valid: %s', (_label, overrides, ok) => {
    // Promote states are a closed set, and every delta is present, null when unknown.
    expect(EvalComparison.safeParse({ ...comparison, ...overrides }).success).toBe(ok);
  });
});

describe('EvalTrendPoint, EvalAgentDashboard and EvalDashboardOverview', () => {
  const point = {
    run_id: 'run-1',
    started_at: '2026-12-13T10:00:00.000Z',
    recall: null,
    precision: 0.5,
    grounding_pass_rate: 1,
    dataset_version: { number: 3, fingerprint: '1a2b3c4d' },
    scoring_rule_version: 'file-line-overlap/1',
    model: 'openai/gpt-4.1-mini',
    agent_version: 7,
    skills_changed_since_same_version: true,
    cost_usd: null,
    cost_partial: false,
    trials: 2,
  };
  const dashboard = {
    agent_id: 'agent-1',
    period_days: 30,
    latest: run({ id: 'run-2' }),
    previous_comparable: run({ id: 'run-1' }),
    alert: { kind: 'drop', drops: [{ metric: 'precision', points: 2 }], agent_version: 7 },
    trend: [point],
    runs: [run({ id: 'run-2' }), run({ id: 'run-1' })],
  };

  it('parses a trend point with a null rate as a gap', () => {
    // A null rate stays null.
    expect(EvalTrendPoint.parse(point)).toEqual(point);
  });

  it('rejects a trend point without cost_partial', () => {
    const { cost_partial: _partial, ...withoutPartial } = point;
    // Every point says whether its cost is partial, so the tooltip can mark it.
    expect(EvalTrendPoint.safeParse(withoutPartial).success).toBe(false);
  });

  it('parses an agent dashboard with a drop alert, a failed alert, or none', () => {
    // A drop alert names the metric, the points and the agent version.
    expect(EvalAgentDashboard.parse(dashboard)).toEqual(dashboard);
    // A failed latest run gives an alert with its reason.
    expect(EvalAgentDashboard.safeParse({ ...dashboard, alert: { kind: 'failed', reason: 'Agent deleted' } }).success).toBe(true);
    // An agent without runs has no latest run and no alert.
    expect(
      EvalAgentDashboard.safeParse({ ...dashboard, latest: null, previous_comparable: null, alert: null, trend: [], runs: [] })
        .success,
    ).toBe(true);
  });

  it.each([
    ['a drop of recall', { kind: 'drop', drops: [{ metric: 'recall', points: 5 }], agent_version: 2 }, true],
    ['a drop of the grounding pass rate', { kind: 'drop', drops: [{ metric: 'grounding_pass_rate', points: 1 }], agent_version: 2 }, true],
    ['a drop of an unknown metric', { kind: 'drop', drops: [{ metric: 'cost', points: 1 }], agent_version: 2 }, false],
    ['a failed alert without a reason', { kind: 'failed' }, false],
    ['an unknown alert kind', { kind: 'rise', reason: 'x' }, false],
  ])('an alert with %s (%j) is valid: %s', (_label, alert, ok) => {
    // Alerts are a drop of recall, precision or grounding pass rate, or a failed run.
    expect(EvalAgentDashboard.safeParse({ ...dashboard, alert }).success).toBe(ok);
  });

  it('parses an overview with agents, recall series with gaps, and recent runs', () => {
    const overview = {
      period_days: 7,
      agents: [
        { agent_id: 'agent-1', name: 'Security Reviewer', model: 'openai/gpt-4.1-mini', enabled: true, latest: run(), latest_finished: run(), recall_trend: [0.5, null, 1] },
        { agent_id: 'agent-2', name: 'Docs', model: 'gpt-4.1', enabled: false, latest: null, latest_finished: null, recall_trend: [] },
      ],
      recent_runs: [run()],
    };
    // A parsed overview is the same overview.
    expect(EvalDashboardOverview.parse(overview)).toEqual(overview);
  });

  it('rejects an overview agent without latest_finished', () => {
    const agent = { agent_id: 'agent-1', name: 'Security Reviewer', model: 'm', enabled: true, latest: null, recall_trend: [] };
    // Every agent row names its latest succeeded run, or null when it has none.
    expect(EvalDashboardOverview.safeParse({ period_days: 7, agents: [agent], recent_runs: [] }).success).toBe(false);
  });
});

describe('run start and run all bodies', () => {
  it.each([
    ['no trial count', {}, true],
    ['1 trial', { trials: 1 }, true],
    ['5 trials', { trials: 5 }, true],
    ['0 trials', { trials: 0 }, false],
    ['6 trials', { trials: 6 }, false],
    ['a fractional trial count', { trials: 1.5 }, false],
    ['a trial count as text', { trials: '2' }, false],
  ])('with %s (%j) is valid: %s', (_label, body, ok) => {
    // The trial count is optional and, when given, a whole number from 1 to 5.
    expect([EvalRunStartInput.safeParse(body).success, EvalRunAllInput.safeParse(body).success]).toEqual([ok, ok]);
  });

  it('parses a run all response with started runs and skipped agents', () => {
    const response = {
      started: [run({ status: 'queued' })],
      skipped: [
        { agent_id: 'agent-2', agent_name: 'Docs', reason: 'disabled' },
        { agent_id: 'agent-3', agent_name: 'Perf', reason: 'no_cases' },
        { agent_id: 'agent-4', agent_name: 'Style', reason: 'run_active' },
      ],
    };
    // A parsed response is the same response.
    expect(EvalRunAllResponse.parse(response)).toEqual(response);
    // A skip reason is disabled, no_cases or run_active.
    expect(
      EvalRunAllResponse.safeParse({ ...response, skipped: [{ agent_id: 'a', agent_name: 'A', reason: 'busy' }] }).success,
    ).toBe(false);
  });
});

describe('inferred expectation types', () => {
  /** An expectation row as the spec's Contracts section defines it. */
  type ExpectationRow = {
    kind: 'must_find' | 'must_not_flag';
    file: string;
    start_line: number;
    end_line: number;
    severity?: 'CRITICAL' | 'WARNING' | 'SUGGESTION' | null;
    category?: string | null;
    title?: string | null;
  };

  /** One object type with the same fields; `toEqualTypeOf` tells an intersection from it. */
  type Flat<T> = { [K in keyof T]: T[K] };

  it('keep every field of a row, not only the line fields the order rule reads', () => {
    // The checked end-line order does not narrow the inferred expectation type.
    expectTypeOf<EvalExpectation>().toEqualTypeOf<ExpectationRow>();
    // A case input's rows have the full expectation type.
    expectTypeOf<EvalCaseInput['expectations'][number]>().toEqualTypeOf<ExpectationRow>();
    // A case result's rows add the outcome to the full expectation type.
    expectTypeOf<EvalCaseResult['expectations'][number]>().toEqualTypeOf<
      Flat<ExpectationRow & { outcome: 'found' | 'missed' | 'hit' | 'not_hit' }>
    >();
  });
});
