import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import type {
  CaseReviewOutcome,
  EvalCaseContent,
  RunConfig,
  StoredEvalCase,
} from '../src/modules/eval/application/ports.js';
import { CASE_TRIAL_TIMEOUT_MS, EvalRunService, TIMED_OUT_REASON } from '../src/modules/eval/application/runs.js';
import { EvalTrialService } from '../src/modules/eval/application/trial.js';
import {
  AGENT,
  DIFF_A,
  MemoryRunStore,
  STARTED_AT,
  ScriptedEngine,
  WORKSPACE,
  failing,
  finding,
  found,
  liveConfig,
  manualClock,
  sha,
  silentLog,
} from './helpers/eval-runs.js';

/**
 * Trial runs (SPEC-2026-12-13-eval-pipeline, AC-20, AC-21, AC-30): one
 * execution of the editor's content or of a saved case with the agent's
 * current configuration, the inputs of AC-26 and the limit of AC-32. A trial
 * run stores nothing and does not wait for runs. Stub ports, no model call.
 */

const CASE_ID = 'case-saved-1';

function content(overrides: Partial<EvalCaseContent> = {}): EvalCaseContent {
  return {
    name: 'Hard-coded token',
    input_diff: DIFF_A,
    pr_title: 'Add the payments client',
    pr_description: 'Adds a client for the payments API.',
    expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 }],
    expect_no_findings: false,
    notes: null,
    ...overrides,
  };
}

function savedCase(overrides: Partial<StoredEvalCase> = {}): StoredEvalCase {
  return {
    ...content({ name: 'Saved token case', pr_title: 'Saved title' }),
    id: CASE_ID,
    agent_id: AGENT,
    source_finding_id: null,
    source_pr_id: null,
    created_at: STARTED_AT,
    updated_at: STARTED_AT,
    ...overrides,
  };
}

/** `config` null: the agent is gone. */
function setup(engine: ScriptedEngine, config: RunConfig | null = liveConfig()) {
  const clock = manualClock();
  const store = new MemoryRunStore();
  const runs = new EvalRunService({ store, engine, clock, hash: sha, log: silentLog() });
  const configs = {
    calls: [] as { workspaceId: string; agentId: string }[],
    async current(workspaceId: string, agentId: string) {
      this.calls.push({ workspaceId, agentId });
      return workspaceId === WORKSPACE && agentId === AGENT ? (config ?? undefined) : undefined;
    },
  };
  const cases = {
    async find(workspaceId: string, caseId: string) {
      return workspaceId === WORKSPACE && caseId === CASE_ID ? savedCase() : undefined;
    },
  };
  const trials = new EvalTrialService({ configs, cases, runner: runs, parseDiff: parseUnifiedDiff });
  return { clock, store, runs, configs, trials };
}

/** An engine answer that waits until `release` is called. */
function held(outcome: CaseReviewOutcome) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release: () => release(),
    answer: async () => {
      await gate;
      return outcome;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('trial run of the editor content (AC-20)', () => {
  it('runs the agent current configuration once with only the AC-26 inputs', async () => {
    const config = liveConfig({ system_prompt: 'Current prompt.', model: 'm-current', strategy: 'map-reduce' });
    const engine = new ScriptedEngine([found()]);
    const { trials } = setup(engine, config);

    await trials.tryContent(WORKSPACE, AGENT, content());

    // One review with the agent's provider, the editor diff and PR text, and the current prompt, skills, model and strategy.
    expect(engine.prepared).toEqual(['openrouter']);
    expect(engine.requests).toEqual([
      {
        diff: DIFF_A,
        pr_title: 'Add the payments client',
        pr_description: 'Adds a client for the payments API.',
        system_prompt: 'Current prompt.',
        skills: ['Flag hard-coded keys.'],
        model: 'm-current',
        strategy: 'map-reduce',
        checkCancelled: expect.any(Function),
      },
    ]);
  });

  it('answers the expectation outcomes, kept and dropped findings, duration and cost, as an unsaved trial', async () => {
    const { clock, trials } = setup(
      new ScriptedEngine([
        async () => {
          clock.advance(1_500);
          return {
            kept: [finding(11)],
            dropped: [{ finding: finding(40), reason: 'line outside the diff' }],
            cost_usd: 0.0007,
          };
        },
      ]),
    );

    const outcome = await trials.tryContent(
      WORKSPACE,
      AGENT,
      content({
        expectations: [
          { kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 },
          { kind: 'must_not_flag', file: 'src/a.ts', start_line: 10, end_line: 10 },
        ],
      }),
    );

    // The trial is scored like a run's case-trial; the case has no id until it is saved.
    expect(outcome).toEqual({
      kind: 'done',
      result: {
        case_id: null,
        case_name: 'Hard-coded token',
        trial: 1,
        status: 'scored',
        error: null,
        expectations: [
          { kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11, outcome: 'found' },
          { kind: 'must_not_flag', file: 'src/a.ts', start_line: 10, end_line: 10, outcome: 'not_hit' },
        ],
        kept_findings: [finding(11)],
        dropped_findings: [{ finding: finding(40), reason: 'line outside the diff' }],
        pass: true,
        cost_usd: 0.0007,
        duration_ms: 1_500,
      },
    });
  });

  it('stores nothing in runs', async () => {
    const { store, trials } = setup(new ScriptedEngine([found()]));

    await trials.tryContent(WORKSPACE, AGENT, content());

    // No run and no result is stored for a trial run.
    expect(store.runs.size).toBe(0);
    expect(store.finishes).toEqual([]);
  });

  it('rejects content that fails the case rules, as a save does, without a model call', async () => {
    const engine = new ScriptedEngine([found()]);
    const { trials } = setup(engine);

    const outcome = await trials.tryContent(
      WORKSPACE,
      AGENT,
      content({ expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 50, end_line: 50 }] }),
    );

    // The row outside the diff's hunks is reported as it is on save, and the model is not called.
    expect(outcome).toEqual({
      kind: 'invalid',
      issues: [expect.objectContaining({ code: 'lines_outside_hunks', path: ['expectations', 0] })],
    });
    expect(engine.prepared).toEqual([]);
  });

  it('answers not_found for an agent that is not in the workspace, before judging the content', async () => {
    const engine = new ScriptedEngine([found()]);
    const { trials } = setup(engine);

    // An unknown agent and another workspace's agent are not found, even with invalid content.
    expect(await trials.tryContent(WORKSPACE, 'agent-unknown', content({ input_diff: 'not a diff' }))).toEqual({
      kind: 'not_found',
    });
    expect(await trials.tryContent('ws-other', AGENT, content())).toEqual({ kind: 'not_found' });
    // No model call is made.
    expect(engine.prepared).toEqual([]);
  });

  it('answers an errored trial with the reason when the case-trial fails', async () => {
    const { trials } = setup(new ScriptedEngine([failing('Provider answered 429')]));

    const outcome = await trials.tryContent(WORKSPACE, AGENT, content());

    // The failure is an errored trial with its reason, no score and no cost.
    expect(outcome).toEqual({
      kind: 'done',
      result: expect.objectContaining({
        status: 'errored',
        error: 'Provider answered 429',
        expectations: [],
        kept_findings: [],
        dropped_findings: [],
        pass: null,
        cost_usd: null,
      }),
    });
  });

  it('answers an errored trial with the reason when the provider cannot be resolved', async () => {
    const { trials } = setup(new ScriptedEngine([], new Error('OPENROUTER_API_KEY is not configured')));

    const outcome = await trials.tryContent(WORKSPACE, AGENT, content());

    // A missing provider key errors the trial with the provider's reason.
    expect(outcome).toEqual({
      kind: 'done',
      result: expect.objectContaining({
        case_id: null,
        case_name: 'Hard-coded token',
        trial: 1,
        status: 'errored',
        error: 'OPENROUTER_API_KEY is not configured',
        pass: null,
        cost_usd: null,
        duration_ms: 0,
      }),
    });
  });

  it('stops waiting after 5 minutes and answers "Timed out after 5 minutes" (AC-32)', async () => {
    vi.useFakeTimers();
    const never = held({ kept: [], dropped: [], cost_usd: null });
    const { trials, runs } = setup(new ScriptedEngine([never.answer]));

    const pending = trials.tryContent(WORKSPACE, AGENT, content());
    await vi.advanceTimersByTimeAsync(CASE_TRIAL_TIMEOUT_MS);
    const outcome = await pending;

    // The trial is errored with the time-limit reason.
    expect(outcome).toEqual({
      kind: 'done',
      result: expect.objectContaining({ status: 'errored', error: TIMED_OUT_REASON }),
    });
    never.release();
    await runs.idle();
  });
});

describe('trial run of a saved case (AC-21)', () => {
  it('runs the saved case with the configuration of its agent and answers with the case id', async () => {
    const engine = new ScriptedEngine([found(0.0002)]);
    const { trials, configs } = setup(engine);

    const outcome = await trials.trySaved(WORKSPACE, CASE_ID);

    // The case's agent configuration is read in the case's workspace.
    expect(configs.calls).toEqual([{ workspaceId: WORKSPACE, agentId: AGENT }]);
    // The model gets the saved case's diff and PR text.
    expect(engine.requests).toEqual([expect.objectContaining({ diff: DIFF_A, pr_title: 'Saved title' })]);
    // The result names the saved case and passes.
    expect(outcome).toEqual({
      kind: 'done',
      result: expect.objectContaining({
        case_id: CASE_ID,
        case_name: 'Saved token case',
        trial: 1,
        status: 'scored',
        pass: true,
        cost_usd: 0.0002,
      }),
    });
  });

  it('answers not_found for a case that is not in the workspace, without a model call', async () => {
    const engine = new ScriptedEngine([found()]);
    const { trials } = setup(engine);

    // An unknown case and another workspace's case are not found.
    expect(await trials.trySaved(WORKSPACE, 'case-unknown')).toEqual({ kind: 'not_found' });
    expect(await trials.trySaved('ws-other', CASE_ID)).toEqual({ kind: 'not_found' });
    expect(engine.prepared).toEqual([]);
  });

  it('answers not_found when the case agent is gone', async () => {
    const engine = new ScriptedEngine([found()]);
    const { trials } = setup(engine, null);

    // A case whose agent was deleted since it was read is not found.
    expect(await trials.trySaved(WORKSPACE, CASE_ID)).toEqual({ kind: 'not_found' });
    expect(engine.prepared).toEqual([]);
  });
});

describe('trial runs beside runs (AC-30)', () => {
  it('answers a trial run while a run of the same agent is still executing', async () => {
    const runCall = held({ kept: [finding(11)], dropped: [], cost_usd: 0.0004 });
    const engine = new ScriptedEngine([runCall.answer, found()]);
    const { trials, runs, store } = setup(engine);
    const started = await runs.start(WORKSPACE, AGENT, 1);
    if (started.kind !== 'started') throw new Error(started.kind);
    await vi.waitFor(() => expect(engine.requests).toHaveLength(1));

    const outcome = await trials.tryContent(WORKSPACE, AGENT, content());

    // The trial finished while the run's case-trial is still waiting for the model.
    expect(outcome).toMatchObject({ kind: 'done', result: { status: 'scored' } });
    expect(store.detail(started.run.id).status).toBe('running');
    runCall.release();
    await runs.idle();
  });

  it('keeps the service busy until a trial in flight settles, so shutdown waits for it', async () => {
    const trialCall = held({ kept: [], dropped: [], cost_usd: null });
    const engine = new ScriptedEngine([trialCall.answer]);
    const { trials, runs } = setup(engine);
    let idle = false;

    const pending = trials.tryContent(WORKSPACE, AGENT, content());
    await vi.waitFor(() => expect(engine.requests).toHaveLength(1));
    const waiting = runs.idle().then(() => {
      idle = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    // The service is not idle while the trial waits for the model.
    expect(idle).toBe(false);
    trialCall.release();
    await pending;
    await waiting;
    // Once the trial settled, the service is idle.
    expect(idle).toBe(true);
  });
});
