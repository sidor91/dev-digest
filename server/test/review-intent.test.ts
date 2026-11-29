import { describe, expect, it, vi } from 'vitest';
import { prepareIntent, type Classification, type IntentPreparation } from '../src/modules/reviews/application/prepare-intent.js';
import { MockLLMProvider } from '../src/adapters/mocks.js';
import { classifyIntent } from '../src/modules/reviews/infrastructure/intent-classifier.js';

const sufficient: Classification = {
  assessment: 'sufficient',
  intent: 'Return the saved preference after a restart',
  in_scope: ['Restore preferences'],
  out_of_scope: [],
  confidence: 'high',
  reason: null,
  source_ids: [],
  conflict: false,
};

function setup(body: string, result: Classification = sufficient) {
  const classify = vi.fn(async () => ({ result, tokensIn: 20, tokensOut: 10, costUsd: 0.001, costSource: 'reported' as const }));
  const read = vi.fn<IntentPreparation['read']>(async () => ({ status: 'read', text: 'Restore only active preferences.', version: 'v1' }));
  const input: IntentPreparation = {
    title: 'Restore preferences', body,
    headSha: 'head', baseSha: 'base', diffHash: 'diff',
    commits: ['Restore active preferences'], files: ['settings.ts'],
    candidates: [{ id: 'ref-1', kind: 'public_page', label: 'Requirements', url: 'https://example.com/spec', required: false }],
    getClassifier: async () => classify, read, hash: (value) => value, provider: 'openrouter', model: 'intent-model',
  };
  return { input, classify, read };
}

describe('review intent', () => {
  it('keeps only scope exclusions with an excerpt from a supplied source', async () => {
    const llm = new MockLLMProvider('openai', { structured: {
      ...sufficient,
      out_of_scope: [
        { text: 'Remove the export feature', source_id: 'invented', quote: 'Remove the export feature.' },
        { text: 'Replace the UI', source_id: 'pr', quote: 'Replacing the UI is excluded.' },
        { text: 'Change the import format', source_id: 'spec', quote: 'Changing the import format is outside this PR.' },
      ],
    } });
    const response = await classifyIntent(llm, 'intent-model', {
      title: 'Restore settings', body: 'Read saved settings at startup.', candidates: [], files: [], commits: [],
      sources: [{ id: 'spec', text: 'Supported preferences stay. Changing the import format is outside this PR.' }],
    });
    expect(response.result.out_of_scope).toEqual(['Changing the import format is outside this PR.']);
    expect(response.result.source_ids).toContain('spec');
  });
  it('uses a self-contained description without requesting references', async () => {
    const { input, read, classify } = setup('We lose saved preferences. Restore them on restart. See the reference guide.');
    const result = await prepareIntent(input);
    expect(result.snapshot).toMatchObject({ status: 'ready', confidence: 'high' });
    expect(result.snapshot.sources.map((source) => source.kind)).toEqual(['pull_request']);
    expect(read).not.toHaveBeenCalled();
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('reads delegated requirements, refines once, and accepts only supplied source IDs', async () => {
    const { input, classify } = setup('Restore preferences. Requirements are in the specification.', {
      ...sufficient, assessment: 'delegated', source_ids: ['ref-1'],
    });
    classify.mockImplementationOnce(async () => ({
      result: { ...sufficient, assessment: 'delegated', source_ids: ['ref-1'] },
      tokensIn: 20, tokensOut: 10, costUsd: 0.001, costSource: 'reported',
    })).mockImplementationOnce(async () => ({
      result: { ...sufficient, source_ids: ['ref-1', 'fabricated'] },
      tokensIn: 30, tokensOut: 8, costUsd: 0.002, costSource: 'estimated',
    }));
    const result = await prepareIntent(input);
    expect(result.snapshot.sources.map((source) => source.id)).toEqual(['pr', 'ref-1']);
    expect(classify.mock.calls).toHaveLength(2);
    expect(result.trace).toMatchObject({ tokens_in: 50, cost_usd: 0.003, cost_source: 'estimated' });
  });

  it('shows a missing required source without a second model call', async () => {
    const { input, read, classify } = setup('See the specification for requirements.', {
      ...sufficient, assessment: 'delegated', source_ids: ['ref-1'],
    });
    read.mockResolvedValue({ status: 'blocked', reason: 'Destination blocked' });
    const result = await prepareIntent(input);
    expect(result.snapshot).toMatchObject({ status: 'incomplete', confidence: 'low', reason: expect.stringContaining('Destination blocked') });
    expect(result.trace.source_failures).toEqual({ blocked: 1 });
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('reports disagreement alongside an unreadable required source', async () => {
    const { input, read, classify } = setup('Requirements are in two specifications.', {
      ...sufficient, assessment: 'delegated', source_ids: ['ref-1', 'ref-2'],
    });
    input.candidates.push({ ...input.candidates[0]!, id: 'ref-2', url: 'https://example.com/other-spec' });
    read.mockResolvedValueOnce({ status: 'unavailable', reason: 'Source unavailable' });
    classify.mockImplementationOnce(async () => ({
      result: { ...sufficient, assessment: 'delegated', source_ids: ['ref-1', 'ref-2'] },
      tokensIn: 20, tokensOut: 10, costUsd: 0.001,
    })).mockImplementationOnce(async () => ({
      result: { ...sufficient, source_ids: ['ref-2'], conflict: true, reason: 'The PR and specification disagree about retries.' },
      tokensIn: 20, tokensOut: 10, costUsd: 0.001,
    }));
    const { snapshot } = await prepareIntent(input);
    expect(snapshot).toMatchObject({ status: 'incomplete', confidence: 'low' });
    expect(snapshot.reason).toContain('Source unavailable');
    expect(snapshot.reason).toContain('disagree about retries');
  });

  it('uses a linked issue when an insufficient description only includes a reference guide', async () => {
    const { input, classify } = setup('See the reference guide.', { ...sufficient, assessment: 'insufficient' });
    const issue = { id: 'linked-1', kind: 'github_issue', label: 'Issue #12', url: 'https://github.com/org/repo/issues/12', required: false } as const;
    input.discover = vi.fn(async () => [issue]);
    input.read = vi.fn(async (candidate) => candidate.id === issue.id
      ? { status: 'read', text: 'The settings reset after a restart. Restore them on boot.', version: 'issue-v1' }
      : { status: 'unavailable', reason: 'Reference guide unavailable' });
    classify.mockImplementationOnce(async () => ({
      result: { ...sufficient, assessment: 'insufficient', source_ids: [] },
      tokensIn: 20, tokensOut: 10, costUsd: 0.001,
    })).mockImplementationOnce(async () => ({
      result: { ...sufficient, source_ids: [issue.id] },
      tokensIn: 20, tokensOut: 10, costUsd: 0.001,
    }));
    const result = await prepareIntent(input);
    expect(result.snapshot.sources).toContainEqual(expect.objectContaining({ id: issue.id, status: 'used' }));
    expect((await prepareIntent({ ...input, cached: result.cache })).trace.cache_hit).toBe(true);
    expect(classify).toHaveBeenCalledTimes(2);
  });

  it('marks readable but inadequate required material as incomplete', async () => {
    const { input, read, classify } = setup('Requirements are in the specification.', {
      ...sufficient, assessment: 'delegated', source_ids: ['ref-1'],
    });
    read.mockResolvedValue({ status: 'read', text: 'Sign in to see this page.', version: 'login' });
    classify.mockImplementationOnce(async () => ({
      result: { ...sufficient, assessment: 'delegated', source_ids: ['ref-1'] },
      tokensIn: 20, tokensOut: 10, costUsd: 0.001, costSource: 'reported',
    })).mockImplementationOnce(async () => ({
      result: { ...sufficient, assessment: 'insufficient', source_ids: [] },
      tokensIn: 30, tokensOut: 8, costUsd: 0.001, costSource: 'reported',
    }));
    expect((await prepareIntent(input)).snapshot).toMatchObject({
      status: 'incomplete', reason: expect.stringContaining('Readable text did not resolve the requirements'),
    });
  });

  it('uses indirect evidence at low confidence when description and linked text are absent', async () => {
    const { input } = setup('', { ...sufficient, assessment: 'insufficient' });
    const result = await prepareIntent({ ...input, candidates: [] });
    expect(result.snapshot.confidence).toBe('low');
    expect(result.snapshot.sources.map((source) => source.kind)).toEqual(['pull_request', 'commits', 'diff']);
  });

  it('refreshes used sources before reuse and invalidates title or body changes at the same SHA', async () => {
    const { input, read, classify } = setup('Requirements are in the specification.', {
      ...sufficient, assessment: 'delegated', source_ids: ['ref-1'],
    });
    const initial = await prepareIntent(input);
    expect((await prepareIntent({ ...input, cached: initial.cache })).trace.cache_hit).toBe(true);
    read.mockResolvedValue({ status: 'read', text: 'Restore all preferences.', version: 'v2' });
    expect((await prepareIntent({ ...input, cached: initial.cache })).trace.cache_hit).toBe(false);
    expect((await prepareIntent({ ...input, body: 'Changed requirements', cached: initial.cache })).trace.cache_hit).toBe(false);
    expect(classify.mock.calls).toHaveLength(6);
  });

  it('returns unavailable when the classifier fails', async () => {
    const { input, classify } = setup('Restore preferences.');
    classify.mockRejectedValue(new Error('sensitive provider response'));
    const result = await prepareIntent(input);
    expect(result.snapshot).toMatchObject({ status: 'unavailable', intent: null });
    expect(result.trace.error).toBe('classifier');
    expect(JSON.stringify(result)).not.toContain('sensitive provider response');
  });
});
