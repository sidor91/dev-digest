import { describe, it, expect } from 'vitest';
import {
  CiRunMeta,
  CiVerdict,
  CiRunStatus,
  CiTrigger,
  CiPostAs,
  CI_CHECK_NAME,
  CiPreviewInput,
  CiExportInput,
  CiWorkflowRule,
  CiWorkflowViolation,
  CiPreview,
  CiInstallation,
  CiExport,
  CiRun,
  CiCollectResult,
  AgentCiOverview,
  CiResultArtifact,
} from '@devdigest/shared';

const SHA = 'a'.repeat(40);

describe('CiRunMeta (AC-38)', () => {
  const valid = { commit_sha: SHA, repository: 'acme/widgets', pr_number: 7 };

  it('accepts a 40-char lower-case SHA, owner/name and a positive PR number', () => {
    expect(CiRunMeta.parse(valid)).toEqual(valid);
  });

  it('rejects a 39-char SHA', () => {
    expect(CiRunMeta.safeParse({ ...valid, commit_sha: 'a'.repeat(39) }).success).toBe(false);
  });

  it('rejects an upper-case SHA', () => {
    expect(CiRunMeta.safeParse({ ...valid, commit_sha: 'A'.repeat(40) }).success).toBe(false);
  });

  it('rejects a repository without a slash', () => {
    expect(CiRunMeta.safeParse({ ...valid, repository: 'widgets' }).success).toBe(false);
  });

  it('rejects pr_number 0, a negative and a non-integer', () => {
    for (const pr_number of [0, -1, 1.5]) {
      expect(CiRunMeta.safeParse({ ...valid, pr_number }).success).toBe(false);
    }
  });

  it('accepts the int32 maximum and rejects a PR number above it (Postgres integer)', () => {
    expect(CiRunMeta.safeParse({ ...valid, pr_number: 2 ** 31 - 1 }).success).toBe(true);
    expect(CiRunMeta.safeParse({ ...valid, pr_number: 2 ** 31 }).success).toBe(false);
  });

  it('rejects extra keys (strict)', () => {
    expect(CiRunMeta.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });
});

describe('CiVerdict (AC-37, AC-41)', () => {
  it('has exactly the four verdict values', () => {
    expect([...CiVerdict.options].sort()).toEqual(['blocked', 'error', 'passed', 'running']);
  });

  it('CiRunStatus is an alias of the verdict', () => {
    expect([...CiRunStatus.options].sort()).toEqual([...CiVerdict.options].sort());
  });
});

const REPO_ID = '3f2b8c9e-1d4a-4b6f-9a7e-5c0d2e8f1a34';

describe('closed sets and constants', () => {
  it('CiTrigger and CiPostAs are the closed sets of AC-21 and AC-22', () => {
    expect([...CiTrigger.options]).toEqual(['opened', 'synchronize', 'reopened']);
    expect([...CiPostAs.options]).toEqual(['github_review', 'pr_comment', 'none']);
  });

  it('CI_CHECK_NAME is the check name shown on the PR', () => {
    expect(CI_CHECK_NAME).toBe('DevDigest Review');
  });

  it('CiWorkflowRule names the five rules of AC-27', () => {
    expect([...CiWorkflowRule.options]).toEqual([
      'valid_yaml',
      'no_pull_request_target',
      'permissions',
      'pinned_actions',
      'no_expressions_in_run',
    ]);
  });

  it('CiWorkflowViolation carries the rule and a message', () => {
    expect(
      CiWorkflowViolation.parse({ rule: 'permissions', message: 'too broad' }),
    ).toEqual({ rule: 'permissions', message: 'too broad' });
    expect(CiWorkflowViolation.safeParse({ rule: 'other', message: 'x' }).success).toBe(false);
  });
});

describe('CiPreviewInput (AC-21, AC-22)', () => {
  const valid = { repo_id: REPO_ID, triggers: ['opened'] };

  it('defaults post_as to github_review', () => {
    expect(CiPreviewInput.parse(valid).post_as).toBe('github_review');
  });

  it('rejects empty triggers, an unknown trigger, an unknown post_as and a missing repo_id', () => {
    expect(CiPreviewInput.safeParse({ ...valid, triggers: [] }).success).toBe(false);
    expect(CiPreviewInput.safeParse({ ...valid, triggers: ['closed'] }).success).toBe(false);
    expect(CiPreviewInput.safeParse({ ...valid, post_as: 'email' }).success).toBe(false);
    expect(CiPreviewInput.safeParse({ triggers: ['opened'] }).success).toBe(false);
  });
});

describe('CiExportInput (AC-21, AC-22, AC-27)', () => {
  const valid = { repo_id: REPO_ID, workflow: 'name: DevDigest Review\n' };

  it('applies the defaults of the spec', () => {
    expect(CiExportInput.parse(valid)).toEqual({
      repo_id: REPO_ID,
      target: 'gha',
      action: 'open_pr',
      post_as: 'github_review',
      triggers: ['opened', 'synchronize'],
      workflow: valid.workflow,
      confirm_replace: false,
    });
  });

  it('rejects empty triggers, an unknown trigger, an unknown post_as and a missing repo_id', () => {
    expect(CiExportInput.safeParse({ ...valid, triggers: [] }).success).toBe(false);
    expect(CiExportInput.safeParse({ ...valid, triggers: ['closed'] }).success).toBe(false);
    expect(CiExportInput.safeParse({ ...valid, post_as: 'email' }).success).toBe(false);
    expect(CiExportInput.safeParse({ workflow: valid.workflow }).success).toBe(false);
  });

  it('rejects an unknown action and a repo_id that is not a uuid', () => {
    expect(CiExportInput.safeParse({ ...valid, action: 'push' }).success).toBe(false);
    expect(CiExportInput.safeParse({ ...valid, repo_id: 'acme/widgets' }).success).toBe(false);
  });

  it('caps the workflow text at 64 KiB', () => {
    expect(CiExportInput.safeParse({ ...valid, workflow: 'x'.repeat(65536) }).success).toBe(true);
    expect(CiExportInput.safeParse({ ...valid, workflow: 'x'.repeat(65537) }).success).toBe(false);
  });

  it('accepts an optional operation_id uuid and drops the old base field', () => {
    const opId = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
    expect(CiExportInput.parse({ ...valid, operation_id: opId }).operation_id).toBe(opId);
    expect(CiExportInput.safeParse({ ...valid, operation_id: 'nope' }).success).toBe(false);
    expect('base' in CiExportInput.parse({ ...valid, base: 'dev' })).toBe(false);
  });
});

describe('CiPreview (AC-8, AC-19, AC-7)', () => {
  const valid = {
    files: [{ path: '.github/workflows/devdigest-review.yml', contents: 'name: x\n', editable: true }],
    runner: { path: '.devdigest/runner/', file_count: 2, total_bytes: 1234, available: true },
    check_name: 'DevDigest Review',
    replaces: null,
  };

  it('parses a preview with the runner as one summary entry', () => {
    expect(CiPreview.parse(valid)).toEqual(valid);
  });

  it('parses a preview that replaces another agent', () => {
    const replaces = { agent_id: 'a-1', agent_name: 'Security' };
    expect(CiPreview.parse({ ...valid, replaces }).replaces).toEqual(replaces);
  });

  it('requires the runner summary and the replaces key', () => {
    const { runner: _r, ...noRunner } = valid;
    const { replaces: _p, ...noReplaces } = valid;
    expect(CiPreview.safeParse(noRunner).success).toBe(false);
    expect(CiPreview.safeParse(noReplaces).success).toBe(false);
  });
});

const lastRun = {
  verdict: 'passed',
  ran_at: '2026-12-17T10:00:00.000Z',
  github_url: 'https://github.com/acme/widgets/actions/runs/1',
};

const installation = {
  id: 'i-1',
  agent_id: 'a-1',
  agent_name: 'Security',
  repo_id: REPO_ID,
  repo: 'acme/widgets',
  target_type: 'gha',
  state: 'active',
  config_version: 3,
  outdated: false,
  ci_fail_on: 'critical',
  post_as: 'github_review',
  triggers: ['opened', 'synchronize'],
  pr_url: 'https://github.com/acme/widgets/pull/5',
  installed_at: '2026-12-17T09:00:00.000Z',
  last_run: lastRun,
};

describe('CiInstallation and CiExport (AC-52, AC-53, AC-54)', () => {
  it('parses an active installation with its last run', () => {
    expect(CiInstallation.parse(installation)).toEqual(installation);
  });

  it('allows no last run and no PR url, and a pending state', () => {
    const parsed = CiInstallation.parse({
      ...installation,
      state: 'pending',
      pr_url: null,
      last_run: null,
    });
    expect(parsed.state).toBe('pending');
    expect(parsed.last_run).toBeNull();
  });

  it('rejects an unknown state and a verdict outside the four values', () => {
    expect(CiInstallation.safeParse({ ...installation, state: 'removed' }).success).toBe(false);
    expect(
      CiInstallation.safeParse({ ...installation, last_run: { ...lastRun, verdict: 'failed' } })
        .success,
    ).toBe(false);
  });

  it('CiExport keeps installation, files and pr_url', () => {
    const out = CiExport.parse({
      installation,
      files: [{ path: '.devdigest/memory.jsonl', contents: '' }],
      pr_url: null,
    });
    expect(out.files[0]?.editable).toBe(true);
    expect(out.pr_url).toBeNull();
  });
});

const run = {
  id: 'r-1',
  ci_installation_id: 'i-1',
  repo_id: REPO_ID,
  repo: 'acme/widgets',
  pr_number: 5,
  pr_title: 'Add feature',
  pr_url: 'https://github.com/acme/widgets/pull/5',
  commit_sha: SHA,
  agent_id: 'a-1',
  agent: 'Security',
  verdict: 'blocked',
  error_reason: null,
  critical: 1,
  warning: 2,
  suggestion: 0,
  findings_count: 3,
  cost_usd: 0.04,
  duration_s: 42,
  github_url: 'https://github.com/acme/widgets/actions/runs/9',
  github_run_id: '9',
  ran_at: '2026-12-17T10:00:00.000Z',
};

describe('CiRun (AC-37, AC-40, AC-44)', () => {
  it('parses a collected run', () => {
    expect(CiRun.parse(run)).toEqual(run);
  });

  it('allows an error run with no counts, no PR and no installation', () => {
    const errorRun = {
      ...run,
      ci_installation_id: null,
      repo_id: null,
      pr_number: null,
      pr_title: null,
      pr_url: null,
      agent_id: null,
      verdict: 'error',
      error_reason: 'Pull request from a fork',
      critical: null,
      warning: null,
      suggestion: null,
      findings_count: null,
      cost_usd: null,
      duration_s: null,
    };
    expect(CiRun.parse(errorRun).verdict).toBe('error');
  });

  it('drops the old status and source columns and rejects an old status value', () => {
    expect('status' in CiRun.parse({ ...run, status: 'succeeded', source: 'ci' })).toBe(false);
    expect(CiRun.safeParse({ ...run, verdict: 'succeeded' }).success).toBe(false);
  });

  it('keeps the GitHub run id as a string', () => {
    expect(CiRun.safeParse({ ...run, github_run_id: 9 }).success).toBe(false);
  });
});

describe('CiCollectResult and AgentCiOverview (AC-35, AC-51, AC-55)', () => {
  it('parses a collect result with per-repository errors', () => {
    const r = { collected: 2, errors: [{ repo: 'acme/widgets', reason: 'Token cannot read Actions' }] };
    expect(CiCollectResult.parse(r)).toEqual(r);
    expect(CiCollectResult.safeParse({ collected: 1.5, errors: [] }).success).toBe(false);
  });

  it('parses an eligible overview', () => {
    const o = {
      eligible: true,
      reason: null,
      ci_fail_on: 'warning',
      installations: [installation],
      runs: [run],
    };
    expect(AgentCiOverview.parse(o)).toEqual(o);
  });

  it('parses an ineligible overview with the provider reason only', () => {
    const o = {
      eligible: false,
      reason: 'provider_not_openrouter',
      ci_fail_on: 'critical',
      installations: [],
      runs: [],
    };
    expect(AgentCiOverview.parse(o).reason).toBe('provider_not_openrouter');
    expect(AgentCiOverview.safeParse({ ...o, reason: 'other' }).success).toBe(false);
  });
});

describe('CiResultArtifact bounds (untrusted devdigest-result.json, AC-38)', () => {
  const ok = { findings_count: 3, critical: 1, warning: 1, suggestion: 1, cost_usd: 0.5, duration_ms: 10, agent: 'A' };

  it('accepts zero, the int32 maximum and a null cost', () => {
    expect(CiResultArtifact.safeParse({ ...ok, findings_count: 0, critical: 0, duration_ms: 2 ** 31 - 1 }).success).toBe(true);
    expect(CiResultArtifact.safeParse({ ...ok, cost_usd: null }).success).toBe(true);
    expect(CiResultArtifact.safeParse({ ...ok, pr_number: 2 ** 31 - 1 }).success).toBe(true);
  });

  it.each([
    ['a negative critical count', { critical: -1 }],
    ['a negative warning count', { warning: -1 }],
    ['a negative suggestion count', { suggestion: -1 }],
    ['a negative findings count', { findings_count: -1 }],
    ['a negative duration', { duration_ms: -1 }],
    ['a negative cost', { cost_usd: -0.5 }],
    ['a findings count above int32', { findings_count: 2 ** 31 }],
    ['a duration above int32', { duration_ms: 2 ** 31 }],
    ['a PR number above int32', { pr_number: 2 ** 31 }],
    ['an infinite cost', { cost_usd: Infinity }],
    ['an infinite cost parsed from 1e999', { cost_usd: JSON.parse('1e999') as number }],
  ])('refuses %s', (_label, patch) => {
    expect(CiResultArtifact.safeParse({ ...ok, ...patch }).success).toBe(false);
  });
});
