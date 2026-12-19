import { describe, expect, it } from 'vitest';
import type { CaseReviewOutcome } from '../src/modules/eval/application/ports.js';
import { EvalRunService } from '../src/modules/eval/application/runs.js';
import { canonicalCaseSet } from '../src/modules/eval/domain/dataset-version.js';
import { SCORING_RULE_VERSION } from '../src/modules/eval/domain/scoring.js';
import {
  AGENT,
  MemoryRunStore,
  STARTED_AT,
  ScriptedEngine,
  WORKSPACE,
  finding,
  liveCase,
  liveConfig,
  manualClock,
  sha,
  silentLog,
} from './helpers/eval-runs.js';

/**
 * AC-23 and AC-24 (SPEC-2026-12-13-eval-pipeline): a run copies the cases,
 * the agent configuration and the scoring rule version at its start, and is
 * executed and scored only from those copies. Stub ports, no model call.
 */

const SECOND_DIFF = [
  'diff --git a/src/b.ts b/src/b.ts',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -1,1 +1,2 @@',
  ' export const b = 1;',
  '+export const c = 2;',
].join('\n');

function setup(answers: (() => Promise<CaseReviewOutcome>)[]) {
  const store = new MemoryRunStore({
    config: liveConfig(),
    cases: [
      liveCase(),
      liveCase({
        id: 'case-2',
        name: 'Clean change',
        input_diff: SECOND_DIFF,
        expectations: [],
        expect_no_findings: true,
      }),
    ],
  });
  const engine = new ScriptedEngine(answers);
  const service = new EvalRunService({ store, engine, clock: manualClock(), hash: sha, log: silentLog() });
  return { store, engine, service };
}

describe('eval run snapshot', () => {
  it('copies every case, the configuration with skill texts and the scoring rule version at the start (AC-23)', async () => {
    const { store, service } = setup([]);
    const live = structuredClone(store.live);

    const started = await service.start(WORKSPACE, AGENT, 2);

    // The start answers with a queued run.
    expect(started).toMatchObject({ kind: 'started', run: { status: 'queued', trials: 2 } });
    const runId = started.kind === 'started' ? started.run.id : '';
    const execution = await store.loadExecution(runId);
    // The run holds every case with all its stored fields and the agent configuration with the skill texts.
    expect(execution).toMatchObject({ cases: live.cases, config: live.config, trials: 2, started_at: STARTED_AT });
    // The run holds the current scoring rule version, its dataset version and its case-trial total.
    expect(store.detail(runId)).toMatchObject({
      scoring_rule_version: SCORING_RULE_VERSION,
      dataset: { number: 1, fingerprint: sha(canonicalCaseSet(live.cases)) },
      case_count: 2,
      progress: { done: 0, total: 4 },
    });
    await service.idle();
  });

  it('executes and scores the run only from its copies when the cases, skills and configuration change after the start (AC-24)', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { store, engine, service } = setup([
      async () => {
        await released;
        return { kept: [finding(11)], dropped: [], cost_usd: 0.001 };
      },
      async () => ({ kept: [], dropped: [], cost_usd: 0.001 }),
    ]);
    const original = structuredClone(store.live);

    const started = await service.start(WORKSPACE, AGENT, 1);
    const runId = started.kind === 'started' ? started.run.id : '';
    // While the first case-trial runs, the user edits the agent, its skill and both cases.
    store.live.config.system_prompt = 'Only report style issues.';
    store.live.config.model = 'other/model';
    store.live.config.skills[0]!.body = 'Ignore secrets.';
    store.live.cases[0]!.expectations[0]!.start_line = 12;
    store.live.cases[0]!.expectations[0]!.end_line = 12;
    store.live.cases[1]!.input_diff = 'diff --git a/x b/x';
    store.live.cases.pop();
    release();
    await service.idle();

    // Every case-trial reaches the engine with the copied diff, PR meta, prompt, skills, model and strategy.
    expect(engine.requests.map(({ checkCancelled: _check, ...request }) => request)).toEqual(
      original.cases.map((copy) => ({
        diff: copy.input_diff,
        pr_title: copy.pr_title,
        pr_description: copy.pr_description,
        system_prompt: original.config.system_prompt,
        skills: original.config.skills.map((skill) => skill.body),
        model: original.config.model,
        strategy: original.config.strategy,
      })),
    );
    const run = store.detail(runId);
    // The finding on line 11 is scored against the copied expectation (line 11), not the edited one (line 12).
    expect(run.results.map(({ case_id, pass, expectations }) => ({ case_id, pass, expectations }))).toEqual([
      { case_id: 'case-1', pass: true, expectations: [{ ...original.cases[0]!.expectations[0]!, outcome: 'found' }] },
      { case_id: 'case-2', pass: true, expectations: [] },
    ]);
    // The run keeps the configuration it started with.
    expect(run.config).toEqual(original.config);
  });
});
