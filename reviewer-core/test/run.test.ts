import { describe, it, expect } from 'vitest';
import type { LLMProvider, PromptAssembly, StructuredResult } from '@devdigest/shared';
import { MockLLMProvider, MockGitClient } from '../../server/src/adapters/mocks.js';
import { reviewPullRequest } from '../src/index.js';

/**
 * Engine-level test for reviewPullRequest (the core lifted out of the server's
 * runOneAgent). Uses the server's mock LLM + git so we exercise the real
 * assemble → completeStructured → reduce → grounding pipeline with no DB/SSE.
 */
describe('reviewPullRequest (engine)', () => {
  // One grounded finding (line 11 is in the MockGitClient diff) + one
  // hallucinated finding (line 999) the grounding gate must drop.
  const fixture = {
    verdict: 'request_changes',
    summary: 'secret key committed',
    score: 38,
    findings: [
      {
        id: 'f1',
        severity: 'CRITICAL',
        category: 'security',
        title: 'Hardcoded Stripe secret key',
        file: 'src/config.ts',
        start_line: 11,
        end_line: 11,
        rationale: 'sk_live in diff',
        confidence: 0.98,
        kind: 'finding',
      },
      {
        id: 'f-hallucinated',
        severity: 'WARNING',
        category: 'bug',
        title: 'phantom finding on a line not in the diff',
        file: 'src/config.ts',
        start_line: 999,
        end_line: 999,
        rationale: 'not real',
        confidence: 0.3,
        kind: 'finding',
      },
    ],
  };

  it('single-pass: assembles, grounds, drops the hallucinated finding', async () => {
    const llm = new MockLLMProvider('openai', { structured: fixture });
    const diff = await new MockGitClient().diff();

    const events: string[] = [];
    const outcome = await reviewPullRequest({
      systemPrompt: 'security reviewer',
      model: 'gpt-4.1',
      diff,
      llm,
      task: 'Review PR #482',
      onEvent: (e) => events.push(e.msg),
    });

    expect(outcome.mode).toBe('single-pass');
    expect(outcome.grounding).toBe('1/2 passed');
    expect(outcome.review.findings).toHaveLength(1);
    expect(outcome.review.findings[0]!.start_line).toBe(11);
    expect(outcome.dropped).toHaveLength(1);
    // Score is derived from the SURVIVING findings, not the model's self-reported
    // 38: one CRITICAL remains after grounding ⇒ 100 − 35 = 65.
    expect(outcome.review.score).toBe(65);
    // progress is surfaced (server bridges this onto SSE; runner logs it)
    expect(events.some((m) => m.includes('Citation grounding'))).toBe(true);
  });

  it('sends the same untrusted intent to each map request and keeps a grounded critical finding outside scope', async () => {
    const llm = new MockLLMProvider('openai', { structured: fixture });
    const complete = llm.completeStructured.bind(llm);
    const sent: string[] = [];
    llm.completeStructured = async (req) => {
      sent.push(req.messages.map((message) => message.content).join('\n'));
      return complete(req);
    };
    const diff = await new MockGitClient().diff();
    const result = await reviewPullRequest({
      systemPrompt: 'security reviewer', model: 'mock', llm, strategy: 'map-reduce',
      diff: { ...diff, files: [...diff.files, { ...diff.files[0]!, path: 'other.ts' }] },
      prIdentity: { title: 'Add login', author: 'alice' },
      prIntent: { intent: 'Add login', in_scope: ['Login'], out_of_scope: ['Secrets'], confidence: 'high', reason: null },
    });
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request).toContain('<untrusted source="pr-intent">');
      expect(request).toContain('Secrets');
      expect(request).toContain('<untrusted source="pr-identity">');
      expect(request).toMatch(/never.*descope/i);
    }
    expect(result.review.findings.some((finding) => finding.severity === 'CRITICAL' && finding.file === 'src/config.ts')).toBe(true);
    expect(result.assembly.user).not.toContain('Secrets');
    expect(result.assembly.user).not.toContain('alice');
  });

  it('exposes the submitted Skills block to the trace even when the provider fails', async () => {
    const llm = new MockLLMProvider();
    const diff = await new MockGitClient().diff();
    const observed: PromptAssembly[] = [];
    let sentUser: string | undefined;
    llm.completeStructured = async ({ messages }) => {
      sentUser = messages.find(({ role }) => role === 'user')?.content;
      throw new Error('Provider failed');
    };

    await expect(reviewPullRequest({
      systemPrompt: 'reviewer',
      model: 'mock',
      diff,
      llm,
      skills: ['Check boundaries.', 'Check missing branches.'],
      onPrompt: (assembly) => observed.push(assembly),
    })).rejects.toThrow('Provider failed');

    const skills = '## Skills / rules\nCheck boundaries.\n\nCheck missing branches.';
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({ skills, user: sentUser });
    expect(sentUser).toContain(skills);
  });

  it('score is deterministic from findings: a clean approve scores 100', async () => {
    // Model "approves" but reports a nonsense low score (the cheap-model bug).
    // The engine must ignore that and score the zero findings as a perfect 100.
    const clean = { verdict: 'approve', summary: 'looks good', score: 10, findings: [] };
    const llm = new MockLLMProvider('openai', { structured: clean });
    const diff = await new MockGitClient().diff();

    const outcome = await reviewPullRequest({
      systemPrompt: 'security reviewer',
      model: 'deepseek/deepseek-v4-flash',
      diff,
      llm,
      task: 'Review PR #5',
    });

    expect(outcome.review.findings).toHaveLength(0);
    expect(outcome.review.score).toBe(100);
  });

  it('checkCancelled throwing aborts before the LLM call', async () => {
    const llm = new MockLLMProvider('openai', { structured: fixture });
    const diff = await new MockGitClient().diff();
    await expect(
      reviewPullRequest({
        systemPrompt: 's',
        model: 'gpt-4.1',
        diff,
        llm,
        checkCancelled: () => {
          throw new Error('cancelled');
        },
      }),
    ).rejects.toThrow('cancelled');
  });

  it('forwards sessionId to every LLM call (OpenRouter session grouping)', async () => {
    const seen: (string | undefined)[] = [];
    const recorder: LLMProvider = {
      id: 'openrouter',
      async completeStructured<T>(req): Promise<StructuredResult<T>> {
        seen.push(req.sessionId);
        return {
          data: fixture as unknown as T,
          model: req.model,
          tokensIn: 0,
          tokensOut: 0,
          costUsd: 0,
          raw: '',
          attempts: 1,
        };
      },
      async listModels() {
        return [];
      },
      async complete() {
        throw new Error('not used');
      },
      async embed() {
        return [];
      },
    };
    const diff = await new MockGitClient().diff();
    await reviewPullRequest({ systemPrompt: 's', model: 'm', diff, llm: recorder, sessionId: 'sess-abc' });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s === 'sess-abc')).toBe(true);
  });

  it.each([
    { chunkCost: 0.004, runCost: 0.004, runSource: 'estimated' },
    { chunkCost: null, runCost: null, runSource: null },
  ])('aggregates cost and its source over map-reduce chunks ($runSource)', async ({ chunkCost, runCost, runSource }) => {
    const llm = new MockLLMProvider('openai', { structured: fixture });
    const complete = llm.completeStructured.bind(llm);
    let call = 0;
    llm.completeStructured = async (req) => {
      const result = await complete(req);
      if (call++ === 0) return { ...result, costUsd: 0, costSource: 'reported' };
      return { ...result, costUsd: chunkCost, costSource: 'estimated' };
    };
    const diff = await new MockGitClient().diff();
    const otherFile = { ...diff.files[0]!, path: 'src/server.ts' };

    const result = await reviewPullRequest({
      systemPrompt: 'reviewer', model: 'test-model', llm, strategy: 'map-reduce',
      diff: { ...diff, files: [...diff.files, otherFile] },
    });

    expect(result.mode).toBe('map-reduce');
    expect(result.costUsd).toBe(runCost);
    expect(result.costSource).toBe(runSource);
  });
});
