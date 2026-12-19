import { describe, expect, it } from 'vitest';
import {
  caseChanges,
  orderRuns,
  promoteState,
  runDeltas,
  skillChanges,
  type ComparedRun,
  type CurrentAgentConfig,
  type RunCaseResults,
} from '../src/modules/eval/domain/comparison.js';

/**
 * Comparison of two runs (SPEC-2026-12-13-eval-pipeline, T11): the run order
 * and metric deltas of AC-49, the changed skills, the per-case changes of
 * AC-50, and the Promote button state of AC-54 and AC-56. Pure functions.
 */

const T0 = Date.parse('2026-12-01T00:00:00Z');

function run(id: string, minute: number, overrides: Partial<ComparedRun> = {}): ComparedRun {
  return {
    id,
    started_at: new Date(T0 + minute * 60_000),
    trials: 5,
    dataset: { fingerprint: 'fp-a' },
    scoring_rule_version: 'file-line-overlap/1',
    config: { skills: [] },
    metrics: { recall: 0.8, precision: 0.9, grounding_pass_rate: 1, invalid_citations: 0 },
    cost_usd: 0.01,
    ...overrides,
  };
}

describe('orderRuns: the older run is the base (AC-49)', () => {
  it('puts the run started first as the base whatever the argument order', () => {
    const older = run('older', 1);
    const newer = run('newer', 2);
    // Both argument orders give older → newer.
    expect([orderRuns(newer, older), orderRuns(older, newer)].map(([b, h]) => [b.id, h.id])).toEqual([
      ['older', 'newer'],
      ['older', 'newer'],
    ]);
  });

  it('orders runs started at the same instant by id', () => {
    // Equal start times still give one stable order.
    expect(orderRuns(run('b', 1), run('a', 1)).map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('runDeltas: newer minus older (AC-49)', () => {
  it('subtracts each metric and the cost', () => {
    const base = run('b', 1, { metrics: { recall: 0.6, precision: 0.9, grounding_pass_rate: 0.75, invalid_citations: 3 }, cost_usd: 0.02 });
    const head = run('h', 2, { metrics: { recall: 0.8, precision: 0.85, grounding_pass_rate: 1, invalid_citations: 1 }, cost_usd: 0.015 });
    const deltas = runDeltas(base, head);
    // Recall +0.2, precision -0.05, grounding +0.25, invalid citations -2, cost -0.005.
    expect(deltas.recall).toBeCloseTo(0.2, 10);
    expect(deltas.precision).toBeCloseTo(-0.05, 10);
    expect(deltas.grounding_pass_rate).toBeCloseTo(0.25, 10);
    expect(deltas.invalid_citations).toBe(-2);
    expect(deltas.cost_usd).toBeCloseTo(-0.005, 10);
  });

  it('has no difference where either side is null', () => {
    const base = run('b', 1, { metrics: { recall: null, precision: 0.9, grounding_pass_rate: 1, invalid_citations: 0 }, cost_usd: null });
    const head = run('h', 2, { metrics: { recall: 0.5, precision: null, grounding_pass_rate: 1, invalid_citations: 0 } });
    // A null metric ("—") or an unknown cost on either side gives a null difference.
    expect(runDeltas(base, head)).toEqual({
      recall: null,
      precision: null,
      grounding_pass_rate: 0,
      invalid_citations: 0,
      cost_usd: null,
    });
  });
});

describe('skillChanges: skills whose id, version or position differ (AC-49)', () => {
  it('lists changed versions, moved skills and skills used by one run only, with 1-based positions', () => {
    const base = [
      { id: 's-keep', name: 'Keep', version: 1 },
      { id: 's-bump', name: 'Bump', version: 1 },
      { id: 's-gone', name: 'Gone', version: 2 },
      { id: 's-move', name: 'Move', version: 4 },
    ];
    const head = [
      { id: 's-keep', name: 'Keep', version: 1 },
      { id: 's-bump', name: 'Bump (renamed)', version: 2 },
      { id: 's-move', name: 'Move', version: 4 },
      { id: 's-new', name: 'New', version: 1 },
    ];
    // Keep is unchanged; Bump changed version (named as in the newer run); Move moved from 4 to 3;
    // New is only in the newer run and Gone only in the older one.
    expect(skillChanges(base, head)).toEqual([
      { id: 's-bump', name: 'Bump (renamed)', base_version: 1, head_version: 2, base_position: 2, head_position: 2 },
      { id: 's-move', name: 'Move', base_version: 4, head_version: 4, base_position: 4, head_position: 3 },
      { id: 's-new', name: 'New', base_version: null, head_version: 1, base_position: null, head_position: 4 },
      { id: 's-gone', name: 'Gone', base_version: 2, head_version: null, base_position: 3, head_position: null },
    ]);
  });

  it('lists nothing when both runs used the same skills in the same order', () => {
    const skills = [{ id: 's1', name: 'One', version: 1 }];
    // Equal skills give no row.
    expect(skillChanges(skills, [...skills])).toEqual([]);
  });
});

describe('caseChanges: cases whose passed trials differ (AC-50)', () => {
  const results = (caseId: string, passes: (boolean | null)[]) => passes.map((pass) => ({ case_id: caseId, pass }));

  it('lists a case whose passed trials differ as passed of trials in each run, matched by saved case id', () => {
    const base: RunCaseResults = {
      trials: 5,
      cases: [{ id: 'c1', name: 'Old name' }, { id: 'c2', name: 'Same' }],
      results: [...results('c1', [true, true, false, false, null]), ...results('c2', [true, true, true, true, true])],
    };
    const head: RunCaseResults = {
      trials: 5,
      cases: [{ id: 'c2', name: 'Same' }, { id: 'c1', name: 'Head name' }],
      results: [...results('c1', [true, true, true, true, true]), ...results('c2', [true, true, true, true, true])],
    };
    // `2/5 → 5/5` for c1 under its current name; c2 passed 5 of 5 in both and is not listed; an errored trial is not passed.
    expect(caseChanges(base, head, new Map([['c1', 'Current name'], ['c2', 'Same']]))).toEqual([
      { case_id: 'c1', case_name: 'Current name', base: { passed: 2, trials: 5 }, head: { passed: 5, trials: 5 } },
    ]);
  });

  it('lists cases present in one run only, in the newer run order and then the older one', () => {
    const base: RunCaseResults = { trials: 1, cases: [{ id: 'gone', name: 'Gone' }, { id: 'both', name: 'Both' }], results: [] };
    const head: RunCaseResults = { trials: 2, cases: [{ id: 'both', name: 'Both' }, { id: 'added', name: 'Added' }], results: results('added', [true, false]) };
    // "only in newer run" has no base tally, "only in older run" no head tally; a deleted case keeps its copied name.
    expect(caseChanges(base, head, new Map([['both', 'Both'], ['added', 'Added now']]))).toEqual([
      { case_id: 'added', case_name: 'Added now', base: null, head: { passed: 1, trials: 2 } },
      { case_id: 'gone', case_name: 'Gone', base: { passed: 0, trials: 1 }, head: null },
    ]);
  });

  it('matches a case deleted since both runs by its saved id and names it as the newer run copied it', () => {
    const base: RunCaseResults = { trials: 1, cases: [{ id: 'del', name: 'Before' }], results: results('del', [false]) };
    const head: RunCaseResults = { trials: 1, cases: [{ id: 'del', name: 'After' }], results: results('del', [true]) };
    // The deleted case is still one row, `0/1 → 1/1`.
    expect(caseChanges(base, head, new Map())).toEqual([
      { case_id: 'del', case_name: 'After', base: { passed: 0, trials: 1 }, head: { passed: 1, trials: 1 } },
    ]);
  });
});

describe('promoteState: the Promote button of a run (AC-54, AC-56)', () => {
  const runConfig = {
    provider: 'openrouter',
    model: 'deepseek/deepseek-v4-flash',
    system_prompt: 'Find security issues.',
    strategy: 'single-pass',
    skills: [{ id: 's1' }, { id: 's2' }],
  };
  const current: CurrentAgentConfig = {
    provider: 'openrouter',
    model: 'deepseek/deepseek-v4-flash',
    system_prompt: 'Find security issues.',
    strategy: 'single-pass',
    links: [
      { skill_id: 's1', enabled: true },
      { skill_id: 's2', enabled: true },
    ],
  };
  const existing = new Set(['s1', 's2']);

  it('is already current when the fields and the ordered, enabled skill links equal the run', () => {
    // AC-54: nothing would change.
    expect(promoteState(runConfig, current, existing)).toBe('already_current');
  });

  it('is already current for a run without skills on an agent without links', () => {
    // No skills on either side, equal fields.
    expect(promoteState({ ...runConfig, skills: [] }, { ...current, links: [] }, new Set())).toBe('already_current');
  });

  it.each<[string, CurrentAgentConfig]>([
    ['the provider differs', { ...current, provider: 'openai' }],
    ['the model differs', { ...current, model: 'other/model' }],
    ['the system prompt differs', { ...current, system_prompt: 'Find bugs.' }],
    ['the strategy differs', { ...current, strategy: 'map-reduce' }],
    ['a link is disabled', { ...current, links: [{ skill_id: 's1', enabled: true }, { skill_id: 's2', enabled: false }] }],
    ['the links are in another order', { ...current, links: [{ skill_id: 's2', enabled: true }, { skill_id: 's1', enabled: true }] }],
    ['the agent has an extra link', { ...current, links: [...current.links, { skill_id: 's3', enabled: false }] }],
    ['a link is missing', { ...current, links: [{ skill_id: 's1', enabled: true }] }],
  ])('is available when %s', (_name, agent) => {
    // Promote would change the agent.
    expect(promoteState(runConfig, agent, existing)).toBe('available');
  });

  it('is skill_missing when a skill the run used no longer exists', () => {
    // AC-56: the deleted skill blocks the promotion, before any equality check.
    expect(promoteState(runConfig, { ...current, links: [{ skill_id: 's1', enabled: true }] }, new Set(['s1']))).toBe('skill_missing');
  });
});
