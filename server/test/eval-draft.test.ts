import { describe, it, expect, vi } from 'vitest';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { EvalCaseDraftService } from '../src/modules/eval/application/draft.js';
import type {
  EvalAgentReader,
  EvalFindingSource,
  SourceFinding,
  SourcePull,
  StoredEvalCase,
} from '../src/modules/eval/application/ports.js';

/**
 * The case draft use case (SPEC-2026-12-13-eval-pipeline, AC-1..AC-3,
 * AC-6..AC-9) with stub ports: which answer a finding gets, and what a draft
 * holds. The routes and the real readers are covered by
 * `eval-draft.it.test.ts`.
 */

const WORKSPACE = 'ws-1';
const FINDING = 'finding-1';
const AGENT = 'agent-1';
const PR = 'pr-1';
const DECIDED = new Date('2026-12-01T10:00:00Z');

/** `src/a.ts`, whose hunk covers new-side lines 10 to 12. */
const A = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,2 +10,3 @@', ' a', '+b', ' c'].join('\n');
const B = ['diff --git a/src/b.ts b/src/b.ts', '--- a/src/b.ts', '+++ b/src/b.ts', '@@ -1,1 +1,1 @@', '-x', '+y'].join('\n');

function sourceFinding(overrides: Partial<SourceFinding> = {}): SourceFinding {
  return {
    id: FINDING,
    pr_id: PR,
    agent_id: AGENT,
    file: 'src/a.ts',
    start_line: 11,
    end_line: 11,
    severity: 'CRITICAL',
    category: 'security',
    title: 'Hard-coded token',
    accepted_at: DECIDED,
    dismissed_at: null,
    ...overrides,
  };
}

function sourcePull(overrides: Partial<SourcePull> = {}): SourcePull {
  return {
    title: 'Add the payments client',
    description: 'Adds a client for the payments API.',
    diff: { raw: `${B}\n${A}`, changedFiles: ['src/a.ts', 'src/b.ts'] },
    ...overrides,
  };
}

function storedCase(name: string): StoredEvalCase {
  return {
    id: `case-${name}`,
    agent_id: AGENT,
    name,
    input_diff: A,
    pr_title: '',
    pr_description: '',
    expectations: [],
    expect_no_findings: true,
    notes: null,
    source_finding_id: null,
    source_pr_id: null,
    created_at: DECIDED,
    updated_at: DECIDED,
  };
}

interface Setup {
  finding?: SourceFinding;
  pull?: SourcePull;
  agentExists?: boolean;
  agentCases?: StoredEvalCase[];
  fromFinding?: { id: string; name: string }[];
}

function setup({
  finding = sourceFinding(),
  pull = sourcePull(),
  agentExists = true,
  agentCases = [],
  fromFinding = [],
}: Setup = {}) {
  const findings = {
    find: vi.fn<EvalFindingSource['find']>(async (workspaceId, id) =>
      workspaceId === WORKSPACE && id === finding.id ? finding : undefined),
    pull: vi.fn<EvalFindingSource['pull']>(async (workspaceId, id) =>
      workspaceId === WORKSPACE && id === PR ? pull : undefined),
  };
  const agents = { exists: vi.fn<EvalAgentReader['exists']>(async () => agentExists) };
  const store = {
    list: vi.fn(async () => agentCases),
    listFromFinding: vi.fn(async () => fromFinding),
  };
  const service = new EvalCaseDraftService({ findings, agents, store, parseDiff: parseUnifiedDiff });
  return { service, findings, agents, store };
}

describe('EvalCaseDraftService: answers without a draft', () => {
  it('answers not_found for a finding that is not in the workspace, and reads nothing else', async () => {
    const { service, agents, findings, store } = setup();

    const result = await service.draft('ws-other', FINDING);

    // A finding of another workspace is not found.
    expect(result).toEqual({ kind: 'not_found' });
    // Nothing else is read for it.
    expect(agents.exists).not.toHaveBeenCalled();
    expect(findings.pull).not.toHaveBeenCalled();
    expect(store.listFromFinding).not.toHaveBeenCalled();
  });

  it.each([
    ['a review with no agent', { finding: sourceFinding({ agent_id: null }), agentExists: true }],
    ['an agent that was deleted', { agentExists: false }],
    ['a deleted agent and an undecided finding', { finding: sourceFinding({ accepted_at: null }), agentExists: false }],
  ])('answers agent_missing for %s, without loading the pull request (AC-7)', async (_label, options) => {
    const { service, findings } = setup(options);

    const result = await service.draft(WORKSPACE, FINDING);

    // The agent that produced the finding no longer exists, whatever the decision.
    expect(result).toEqual({ kind: 'agent_missing' });
    // No diff is loaded for a draft that cannot be made.
    expect(findings.pull).not.toHaveBeenCalled();
  });

  it('checks that the review\'s agent exists in the workspace', async () => {
    const { service, agents } = setup();

    await service.draft(WORKSPACE, FINDING);

    // The agent is looked up in the finding's workspace.
    expect(agents.exists).toHaveBeenCalledWith(WORKSPACE, AGENT);
  });

  it('answers finding_undecided for a finding neither accepted nor dismissed, without loading the pull request (AC-1)', async () => {
    const { service, findings } = setup({ finding: sourceFinding({ accepted_at: null, dismissed_at: null }) });

    const result = await service.draft(WORKSPACE, FINDING);

    // An undecided finding cannot become a case yet.
    expect(result).toEqual({ kind: 'finding_undecided' });
    // No diff is loaded for it.
    expect(findings.pull).not.toHaveBeenCalled();
  });

  it('answers not_found when the finding\'s pull request is gone', async () => {
    const { service } = setup({ finding: sourceFinding({ pr_id: 'pr-gone' }) });

    // A finding whose pull request is not in the workspace has nothing to draft from.
    expect(await service.draft(WORKSPACE, FINDING)).toEqual({ kind: 'not_found' });
  });
});

describe('EvalCaseDraftService: the draft', () => {
  it('pre-fills a case from an accepted finding (AC-2)', async () => {
    const { service, findings } = setup();

    const result = await service.draft(WORKSPACE, FINDING);

    // The draft is for the agent that produced the finding, with the file's diff, the PR meta and one must_find row.
    expect(result).toEqual({
      kind: 'draft',
      draft: {
        agent_id: AGENT,
        case: {
          name: 'Hard-coded token',
          input_diff: A,
          pr_title: 'Add the payments client',
          pr_description: 'Adds a client for the payments API.',
          expectations: [
            { kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11, severity: 'CRITICAL', category: 'security', title: 'Hard-coded token' },
          ],
          expect_no_findings: false,
          notes: null,
          source_finding_id: FINDING,
        },
        warnings: [],
        existing_cases: [],
      },
    });
    // The pull request is read in the finding's workspace.
    expect(findings.pull).toHaveBeenCalledWith(WORKSPACE, PR);
  });

  it('pre-fills a must_not_flag row from a dismissed finding (AC-3)', async () => {
    const { service } = setup({ finding: sourceFinding({ accepted_at: null, dismissed_at: DECIDED }) });

    const result = await service.draft(WORKSPACE, FINDING);

    // A dismissed finding gives one must_not_flag row at its place.
    expect(result.kind === 'draft' && result.draft.case.expectations.map(({ kind }) => kind)).toEqual(['must_not_flag']);
  });

  it('lists the cases already made from the finding and picks a free name (AC-9)', async () => {
    const existing = [{ id: 'case-1', name: 'Hard-coded token' }];
    const { service, store } = setup({ agentCases: [storedCase('Hard-coded token')], fromFinding: existing });

    const result = await service.draft(WORKSPACE, FINDING);

    // The draft links each case made from this finding.
    expect(result.kind === 'draft' && result.draft.existing_cases).toEqual(existing);
    // The name is free among the agent's cases, so the new case can still be saved.
    expect(result.kind === 'draft' && result.draft.case.name).toBe('Hard-coded token (2)');
    // Cases are looked up in the workspace: by finding, and by the finding's agent for names.
    expect(store.listFromFinding).toHaveBeenCalledWith(WORKSPACE, FINDING);
    expect(store.list).toHaveBeenCalledWith(WORKSPACE, AGENT);
  });

  it.each([
    ['no diff could be loaded', sourcePull({ diff: { raw: null, changedFiles: [] } }), '', ['diff_unavailable']],
    ['the diff has no patch of the file', sourcePull({ diff: { raw: B, changedFiles: ['src/a.ts', 'src/b.ts'] } }), '', ['diff_unavailable']],
    ['the pull request no longer changes the file', sourcePull({ diff: { raw: B, changedFiles: ['src/b.ts'] } }), '', ['file_not_in_diff']],
  ])('opens with an empty diff and a warning when %s (AC-6, AC-8)', async (_label, pull, diff, warnings) => {
    const { service } = setup({ pull });

    const result = await service.draft(WORKSPACE, FINDING);

    // The draft has an empty diff and names why.
    expect(result.kind === 'draft' && [result.draft.case.input_diff, result.draft.warnings]).toEqual([diff, warnings]);
  });

  it('warns lines_outside_hunks when the finding\'s lines touch no hunk of its file (AC-6)', async () => {
    const { service } = setup({ finding: sourceFinding({ start_line: 1, end_line: 3 }) });

    const result = await service.draft(WORKSPACE, FINDING);

    // The file's diff is still pre-filled, with a warning about the lines.
    expect(result.kind === 'draft' && [result.draft.case.input_diff, result.draft.warnings]).toEqual([A, ['lines_outside_hunks']]);
  });
});
