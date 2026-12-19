import { describe, it, expect } from 'vitest';
import { CiWorkflowRule } from '@devdigest/shared';
import { buildWorkflowDocument } from '../src/modules/ci/domain/workflow.js';
import { WORKFLOW_RULES, checkWorkflowRules } from '../src/modules/ci/domain/workflow-rules.js';

// AC-27: the rules over a parsed workflow. `valid_yaml` for unparsable text is
// decided by the YAML codec (T3); here it covers a root that is not a mapping.

type Doc = Record<string, any>;
const generated = (): Doc =>
  JSON.parse(
    JSON.stringify(
      buildWorkflowDocument({
        triggers: ['opened', 'synchronize'],
        postAs: 'github_review',
        manifestPath: '.devdigest/agents/a.yaml',
      }),
    ),
  );
const rulesOf = (doc: unknown) => checkWorkflowRules(doc).map((v) => v.rule);

describe('checkWorkflowRules', () => {
  it('names the same rules as the contract', () => {
    expect([...WORKFLOW_RULES]).toEqual(CiWorkflowRule.options);
  });

  it('accepts the generated workflow', () => {
    expect(checkWorkflowRules(generated())).toEqual([]);
  });

  it.each([null, 'name: x', ['a'], 42])('reports valid_yaml when the root is not a mapping: %j', (root) => {
    expect(rulesOf(root)).toEqual(['valid_yaml']);
  });

  describe('no_pull_request_target', () => {
    it.each([
      ['a string', 'pull_request_target'],
      ['a list', ['pull_request', 'pull_request_target']],
      ['a map', { pull_request_target: { types: ['opened'] } }],
      ['a map with a null value', { pull_request_target: null }],
    ])('flags the trigger given as %s', (_label, on) => {
      const doc = generated();
      doc.on = on;
      expect(rulesOf(doc)).toEqual(['no_pull_request_target']);
    });

    it('flags the trigger under the YAML 1.1 boolean key form of `on`', () => {
      const doc = generated();
      delete doc.on;
      doc.true = { pull_request_target: {} };
      expect(rulesOf(doc)).toEqual(['no_pull_request_target']);
    });

    it('accepts other triggers', () => {
      const doc = generated();
      doc.on = ['pull_request', 'workflow_dispatch'];
      expect(rulesOf(doc)).toEqual([]);
    });
  });

  describe('permissions', () => {
    it.each([
      ['missing', undefined],
      ['write-all', 'write-all'],
      ['only contents', { contents: 'read' }],
      ['contents write', { contents: 'write', 'pull-requests': 'write' }],
      ['an extra entry', { contents: 'read', 'pull-requests': 'write', actions: 'write' }],
      ['a list', ['contents: read', 'pull-requests: write']],
    ])('flags top-level permissions that are %s', (_label, permissions) => {
      const doc = generated();
      if (permissions === undefined) delete doc.permissions;
      else doc.permissions = permissions;
      expect(rulesOf(doc)).toEqual(['permissions']);
    });

    it('flags job-level permissions, even when they equal the allowed ones', () => {
      const doc = generated();
      doc.jobs.review.permissions = { contents: 'read', 'pull-requests': 'write' };
      const violations = checkWorkflowRules(doc);
      expect(violations.map((v) => v.rule)).toEqual(['permissions']);
      expect(violations[0]?.message).toContain('review');
    });
  });

  describe('pinned_actions', () => {
    it.each([
      ['a tag', 'actions/checkout@v4'],
      ['a short SHA', `actions/checkout@${'a'.repeat(39)}`],
      ['no ref', 'actions/checkout'],
      ['a branch that looks long', `actions/checkout@${'g'.repeat(40)}`],
      ['a Docker image', 'docker://alpine:3.20'],
    ])('flags a step action pinned to %s', (_label, uses) => {
      const doc = generated();
      doc.jobs.review.steps[0].uses = uses;
      const violations = checkWorkflowRules(doc);
      expect(violations.map((v) => v.rule)).toEqual(['pinned_actions']);
      expect(violations[0]?.message).toContain(uses);
    });

    it('flags a job-level reusable workflow that is not pinned', () => {
      const doc = generated();
      doc.jobs.other = { uses: 'octo/workflows/.github/workflows/review.yml@main' };
      expect(rulesOf(doc)).toEqual(['pinned_actions']);
    });

    it('flags a uses value that is not text', () => {
      const doc = generated();
      doc.jobs.review.steps[0].uses = 123;
      expect(rulesOf(doc)).toEqual(['pinned_actions']);
    });

    it('accepts local actions and SHA-pinned job-level workflows', () => {
      const doc = generated();
      doc.jobs.review.steps.push({ uses: './.github/actions/local' });
      doc.jobs.other = { uses: `octo/workflows/.github/workflows/review.yml@${'0'.repeat(40)}` };
      expect(rulesOf(doc)).toEqual([]);
    });
  });

  describe('no_expressions_in_run', () => {
    it('flags an expression inside a run script', () => {
      const doc = generated();
      doc.jobs.review.steps.push({ run: 'echo "${{ github.event.pull_request.title }}"' });
      const violations = checkWorkflowRules(doc);
      expect(violations.map((v) => v.rule)).toEqual(['no_expressions_in_run']);
      expect(violations[0]?.message).toContain('review');
    });

    it('accepts expressions in env', () => {
      const doc = generated();
      doc.jobs.review.steps.push({ env: { TITLE: '${{ github.event.pull_request.title }}' }, run: 'echo "$TITLE"' });
      expect(rulesOf(doc)).toEqual([]);
    });
  });

  it('reports every broken rule, each once, not only the first', () => {
    const doc = generated();
    doc.on = { pull_request_target: {} };
    doc.permissions = 'write-all';
    doc.jobs.review.steps[0].uses = 'actions/checkout@v4';
    doc.jobs.review.steps[6].uses = 'actions/upload-artifact@v4';
    doc.jobs.review.steps.push({ run: 'echo ${{ github.head_ref }}' }, { run: 'echo ${{ github.base_ref }}' });
    const violations = checkWorkflowRules(doc);
    expect(violations.map((v) => v.rule)).toEqual([
      'no_pull_request_target',
      'permissions',
      'pinned_actions',
      'no_expressions_in_run',
    ]);
    for (const v of violations) expect(v.message.length).toBeGreaterThan(0);
    const pinned = violations.find((v) => v.rule === 'pinned_actions')!;
    expect(pinned.message).toContain('actions/checkout@v4');
    expect(pinned.message).toContain('actions/upload-artifact@v4');
  });

  it('does not throw on odd shapes of jobs and steps', () => {
    const doc = generated();
    doc.jobs = { a: null, b: 'x', c: { steps: 'not a list' }, d: { steps: [null, 'x', { run: 5 }] } };
    expect(() => checkWorkflowRules(doc)).not.toThrow();
    expect(rulesOf(doc)).toEqual([]);
  });
});
