import { describe, it, expect } from 'vitest';
import type { LLMProvider, PromptAssembly, StructuredResult } from '@devdigest/shared';
import { MockLLMProvider, MockGitClient } from '../../server/src/adapters/mocks.js';
import { PROJECT_CONTEXT_PREAMBLE, reviewPullRequest, wrapUntrusted } from '../src/index.js';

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

  it('reviews the whole diff, keeping one grounded finding per serious issue and filtering ordinary findings outside scope', async () => {
    const critical = { ...fixture.findings[0]!, issue_id: 'hardcoded-key', scope: 'out_of_scope' };
    const ordinary = { ...critical, id: 'unrelated-style', severity: 'SUGGESTION', title: 'Reformat this line' };
    const distinct = { ...critical, id: 'distinct-issue', title: 'Disables required configuration', issue_id: 'configuration' };
    const ungrounded = { ...critical, id: 'bad-citation', start_line: 999, end_line: 999, confidence: 1 };
    const duplicate = { ...critical, id: 'duplicate', title: 'Credential included in source' };
    const llm = new MockLLMProvider('openai', { structured: {
      ...fixture, findings: [ungrounded, critical, duplicate, ordinary, distinct],
    } });
    const complete = llm.completeStructured.bind(llm);
    const sent: string[] = [];
    llm.completeStructured = async (req) => {
      sent.push(req.messages.map((message) => message.content).join('\n'));
      return complete(req);
    };
    const { raw } = await new MockGitClient().diff();
    const other = raw.replaceAll('src/config.ts', 'src/config.ts.bak').replaceAll('stripeKey', 'otherSetting');
    const diff = await new MockGitClient({ diff: `${raw}\n${other}` }).diff();
    const result = await reviewPullRequest({
      systemPrompt: 'security reviewer', model: 'mock', llm, strategy: 'map-reduce',
      diff,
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
    expect(sent[0]).toContain('stripeKey');
    expect(sent[0]).not.toContain('otherSetting');
    expect(sent[1]).toContain('otherSetting');
    expect(sent[1]).not.toContain('stripeKey');
    expect(result.review.findings).toHaveLength(2);
    expect(result.review.findings.map(({ issue_id }) => issue_id)).toEqual(expect.arrayContaining(['hardcoded-key', 'configuration']));
    expect(result.review.findings.every(({ severity, start_line }) => severity === 'CRITICAL' && start_line === 11)).toBe(true);
    expect(result.assembly.user).not.toContain('Secrets');
    expect(result.assembly.user).not.toContain('alice');
  });

  it('retains distinct serious findings when separate map calls share an issue id', async () => {
    const primary = { ...fixture.findings[0]!, issue_id: 'configuration-issue', scope: 'in_scope' };
    const secondary = {
      ...primary, id: 'f2', file: 'src/network.ts', title: 'Disables TLS verification',
      rationale: 'certificate validation is disabled',
    };
    const first = new MockLLMProvider('openai', { structured: { ...fixture, findings: [primary] } });
    const second = new MockLLMProvider('openai', { structured: { ...fixture, findings: [secondary] } });
    const llm = new MockLLMProvider();
    llm.completeStructured = (request) => {
      const provider = request.messages.some(({ content }) => content.includes('rejectUnauthorized')) ? second : first;
      return provider.completeStructured(request);
    };
    const { raw } = await new MockGitClient().diff();
    const network = raw.replaceAll('src/config.ts', 'src/network.ts')
      .replace('stripeKey: "sk_live_xxx"', 'rejectUnauthorized: false');
    const diff = await new MockGitClient({ diff: `${raw}\n${network}` }).diff();
    const result = await reviewPullRequest({
      systemPrompt: 'security reviewer', model: 'mock', llm, strategy: 'map-reduce', diff,
      prIntent: { intent: 'Change configuration', in_scope: ['Configuration'], out_of_scope: [], confidence: 'high', reason: null },
    });

    expect(first.calls).toHaveLength(1);
    expect(second.calls).toHaveLength(1);
    expect(result.review.findings.map(({ id, file, severity }) => ({ id, file, severity }))).toEqual([
      { id: primary.id, file: primary.file, severity: 'CRITICAL' },
      { id: secondary.id, file: secondary.file, severity: 'CRITICAL' },
    ]);
  });

  it('collapses exact serious duplicates when there is no saved Intent', async () => {
    const critical = fixture.findings[0]!;
    const llm = new MockLLMProvider('openai', { structured: {
      ...fixture, findings: [critical, { ...critical, id: 'duplicate' }],
    } });
    const diff = await new MockGitClient().diff();
    const result = await reviewPullRequest({ systemPrompt: 'security reviewer', model: 'mock', llm, diff });

    expect(result.review.findings).toHaveLength(1);
    expect(result.review.score).toBe(65);
  });

  it('retains distinct serious defects at the same location when their explanations differ', async () => {
    const critical = {
      ...fixture.findings[0]!, issue_id: 'unsafe-config', scope: 'in_scope', title: 'Unsafe service configuration',
    };
    const duplicate = { ...critical, id: 'duplicate' };
    const distinct = { ...critical, id: 'disabled-authorization', rationale: 'Authorization checks are disabled' };
    const llm = new MockLLMProvider('openai', { structured: {
      ...fixture, findings: [critical, duplicate, distinct],
    } });
    const { raw } = await new MockGitClient().diff();
    const diff = await new MockGitClient({ diff: raw.replace('"sk_live_xxx",', '"sk_live_xxx", authorizationEnabled: false,') }).diff();
    const result = await reviewPullRequest({
      systemPrompt: 'security reviewer', model: 'mock', llm, diff,
      prIntent: { intent: 'Update configuration', in_scope: ['Configuration'], out_of_scope: [], confidence: 'high', reason: null },
    });

    expect(result.review.findings).toHaveLength(2);
    expect(result.review.findings.map(({ rationale }) => rationale)).toEqual([critical.rationale, distinct.rationale]);
  });

  it('reports rendered section lengths for each submitted map prompt', async () => {
    const { raw } = await new MockGitClient().diff();
    const second = raw.replaceAll('src/config.ts', 'src/another.ts');
    const diff = await new MockGitClient({ diff: `${raw}\n${second}` }).diff();
    const description = '🙂'.repeat(1_000) + 'x'.repeat(2_100);
    const task = 'Review a change 🙂';
    const descriptions: unknown[] = [];
    const submitted: string[] = [];
    const provider = new MockLLMProvider('openai', { structured: fixture });
    const llm: LLMProvider = {
      id: 'openai',
      completeStructured(request) {
        expect(descriptions).toHaveLength(submitted.length + 1);
        submitted.push(request.messages[1]!.content);
        return provider.completeStructured(request);
      },
    };

    await reviewPullRequest({
      systemPrompt: 'reviewer', model: 'gpt-4.1', task, diff, llm, strategy: 'map-reduce',
      skills: ['   '], prDescription: description, specs: [{ path: 'docs/private.md', text: 'PRIVATE_SPECIFICATION' }],
      onModelCall: (_call, sections) => descriptions.push(sections),
    });

    expect(descriptions).toHaveLength(2);
    for (const [index, prompt] of submitted.entries()) {
      const diffSection = prompt.slice(prompt.indexOf('## Diff to review'));
      expect(descriptions[index]).toEqual(expect.arrayContaining([
        { name: 'task', source: 'review_task', characters: [...task].length, status: 'included' },
        { name: 'skills', source: 'agent_skills', characters: 0, status: 'omitted' },
        { name: 'pr-description', source: 'pull_request', characters: [...`## PR description\n${wrapUntrusted('pr-description', description.slice(0, 4_000))}`].length, status: 'truncated' },
        { name: 'diff', source: 'git_diff', characters: [...diffSection].length, status: 'included' },
      ]));
    }
    expect(JSON.stringify(descriptions)).not.toContain('PRIVATE_SPECIFICATION');
    expect(JSON.stringify(descriptions)).not.toContain('stripeKey');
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

describe('reviewPullRequest — usage reported after each model call (G-6, AC-77)', () => {
  const review = { verdict: 'approve', summary: 'ok', score: 100, findings: [] };

  async function twoFileDiff() {
    const diff = await new MockGitClient().diff();
    return { ...diff, files: [...diff.files, { ...diff.files[0]!, path: 'src/server.ts' }] };
  }

  it('reports the running usage of the run after each completed model call', async () => {
    const llm = new MockLLMProvider('openai', { structured: review });
    const reported: unknown[] = [];

    await reviewPullRequest({
      systemPrompt: 'reviewer', model: 'test-model', llm, strategy: 'map-reduce', diff: await twoFileDiff(),
      onUsage: (usage) => reported.push(usage),
    });

    // Each map call adds its tokens and price to the run total reported right after it.
    expect(reported).toEqual([
      { tokensIn: 100, tokensOut: 50, costUsd: 0.001, costSource: 'estimated' },
      { tokensIn: 200, tokensOut: 100, costUsd: 0.002, costSource: 'estimated' },
    ]);
  });

  it('keeps the usage of a finished map call when the run is cancelled before the next one', async () => {
    const llm = new MockLLMProvider('openai', { structured: review });
    const reported: unknown[] = [];
    let checks = 0;

    const run = reviewPullRequest({
      systemPrompt: 'reviewer', model: 'test-model', llm, strategy: 'map-reduce', diff: await twoFileDiff(),
      onUsage: (usage) => reported.push(usage),
      checkCancelled: () => {
        if (checks++ === 1) throw new Error('cancelled');
      },
    });

    // The cancel stops the run before the second map call.
    await expect(run).rejects.toThrow('cancelled');
    expect(llm.calls.filter(({ method }) => method === 'completeStructured')).toHaveLength(1);
    // The paid first call is still reported.
    expect(reported).toEqual([{ tokensIn: 100, tokensOut: 50, costUsd: 0.001, costSource: 'estimated' }]);
  });

  it('reports an unknown price once a call returns no price', async () => {
    const llm = new MockLLMProvider('openai', { structured: review });
    const complete = llm.completeStructured.bind(llm);
    llm.completeStructured = async (req) => ({ ...(await complete(req)), costUsd: null });
    const reported: unknown[] = [];

    await reviewPullRequest({
      systemPrompt: 'reviewer', model: 'test-model', llm, diff: await new MockGitClient().diff(),
      onUsage: (usage) => reported.push(usage),
    });

    // Tokens are still counted; the price and its source are unknown.
    expect(reported).toEqual([{ tokensIn: 100, tokensOut: 50, costUsd: null, costSource: null }]);
  });

  it('reports no usage when the model call fails', async () => {
    const llm = new MockLLMProvider('openai', { structured: review });
    llm.completeStructured = async () => { throw new Error('provider down'); };
    const reported: unknown[] = [];

    const run = reviewPullRequest({
      systemPrompt: 'reviewer', model: 'test-model', llm, diff: await new MockGitClient().diff(),
      onUsage: (usage) => reported.push(usage),
    });

    // A call that returned nothing adds nothing to the reported usage.
    await expect(run).rejects.toThrow('provider down');
    expect(reported).toEqual([]);
  });
});

describe('reviewPullRequest — project context adds no model call (AC-32)', () => {
  const clean = { verdict: 'approve', summary: 'ok', score: 100, findings: [] };
  const specs = [
    { path: 'docs/architecture.md', text: 'api/ does not import db/.' },
    { path: 'INSIGHTS.md', text: 'Keep reads pure.' },
  ];

  function countingProvider() {
    const inner = new MockLLMProvider('openai', { structured: clean });
    const calls = { listModels: 0, complete: 0, completeStructured: 0, embed: 0 };
    const users: string[] = [];
    const llm: LLMProvider = {
      id: 'openai',
      listModels: () => { calls.listModels++; return inner.listModels(); },
      complete: (request) => { calls.complete++; return inner.complete(request); },
      completeStructured: (request) => {
        calls.completeStructured++;
        users.push(request.messages[1]!.content);
        return inner.completeStructured(request);
      },
      embed: (texts) => { calls.embed++; return inner.embed(texts); },
    };
    return { llm, calls, users };
  }

  it('single-pass: one structured call carrying the block, and no other model call', async () => {
    const { llm, calls, users } = countingProvider();
    const diff = await new MockGitClient().diff();

    const outcome = await reviewPullRequest({ systemPrompt: 'reviewer', model: 'mock', diff, llm, specs, strategy: 'single-pass' });

    expect(calls).toEqual({ listModels: 0, complete: 0, completeStructured: 1, embed: 0 });
    expect(outcome.assembly.specs).toContain(PROJECT_CONTEXT_PREAMBLE);
    expect(users[0]).toContain(outcome.assembly.specs!);
  });

  it('map-reduce: one structured call per chunk, each carrying the same block with the preamble', async () => {
    const { llm, calls, users } = countingProvider();
    const { raw } = await new MockGitClient().diff();
    const diff = await new MockGitClient({ diff: `${raw}\n${raw.replaceAll('src/config.ts', 'src/other.ts')}` }).diff();

    const outcome = await reviewPullRequest({ systemPrompt: 'reviewer', model: 'mock', diff, llm, specs, strategy: 'map-reduce' });

    expect(outcome.chunks).toHaveLength(2);
    expect(calls).toEqual({ listModels: 0, complete: 0, completeStructured: 2, embed: 0 });
    const block = outcome.assembly.specs!;
    expect(block.startsWith(`## Project context\n${PROJECT_CONTEXT_PREAMBLE}\n\n`)).toBe(true);
    for (const user of users) expect(user).toContain(block);
  });
});

/**
 * AC-64 (engine part): findings removed by the out-of-scope and repeated-critical
 * filters are reported in `filtered` with the filter name and a reason. Findings
 * dropped by grounding stay in `dropped` and never appear in `filtered`.
 */
describe('reviewPullRequest — findings removed by the scope and repeat filters (AC-64)', () => {
  const grounded = {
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
    issue_id: 'hardcoded-key',
    scope: 'in_scope',
  };
  const outOfScopeWarning = {
    ...grounded,
    id: 'style',
    severity: 'WARNING',
    category: 'style',
    title: 'Reformat this line',
    issue_id: 'formatting',
    scope: 'out_of_scope',
  };
  const intent = {
    intent: 'Add login',
    in_scope: ['Login'],
    out_of_scope: ['Secrets'],
    confidence: 'high' as const,
    reason: null,
  };

  async function run(findings: unknown[], withIntent: boolean) {
    const llm = new MockLLMProvider('openai', {
      structured: { verdict: 'comment', summary: 'review', score: 50, findings },
    });
    const diff = await new MockGitClient().diff();
    return reviewPullRequest({
      systemPrompt: 'security reviewer',
      model: 'mock',
      llm,
      diff,
      ...(withIntent ? { prIntent: intent } : {}),
    });
  }

  it('reports a non-critical out-of-scope finding with the out_of_scope filter and a fixed reason', async () => {
    const result = await run([grounded, outOfScopeWarning], true);

    // The out-of-scope warning is removed from the kept findings.
    expect(result.review.findings.map(({ id }) => id)).toEqual(['f1']);
    // It is reported once, with the filter that removed it and the scope reason.
    expect(result.filtered).toHaveLength(1);
    expect(result.filtered![0]!.filter).toBe('out_of_scope');
    expect(result.filtered![0]!.reason).toBe("Outside the PR Intent's scope");
    expect(result.filtered![0]!.finding.id).toBe('style');
  });

  it('keeps an out-of-scope finding and reports nothing when the PR has no saved Intent', async () => {
    const result = await run([grounded, outOfScopeWarning], false);

    // Without a PR Intent the scope filter does not run, so both findings are kept.
    expect(result.review.findings.map(({ id }) => id).sort()).toEqual(['f1', 'style']);
    // Nothing was removed, so the list is present and empty.
    expect(result.filtered).toEqual([]);
  });

  it('never filters a CRITICAL finding for being out of scope', async () => {
    const result = await run([{ ...grounded, scope: 'out_of_scope' }], true);

    // A critical finding outside the scope is still kept.
    expect(result.review.findings).toHaveLength(1);
    expect(result.filtered).toEqual([]);
  });

  it('reports a repeated critical with the repeated_critical filter and the earlier title in the reason', async () => {
    const repeat = { ...grounded, id: 'repeat', title: 'Credential included in source' };
    const result = await run([grounded, repeat], true);

    // One of the two criticals survives; the other is reported as a repeat of it.
    expect(result.review.findings).toHaveLength(1);
    const kept = result.review.findings[0]!;
    expect(result.filtered).toHaveLength(1);
    const [entry] = result.filtered!;
    expect(entry!.filter).toBe('repeated_critical');
    // The reason names the title of the earlier critical it repeats (the kept one).
    expect(entry!.reason).toBe(`Repeats the critical finding "${kept.title}"`);
    // The removed finding is the other one.
    expect(entry!.finding.id).not.toBe(kept.id);
  });

  it('keeps a grounding-dropped finding in dropped only, never in filtered', async () => {
    const phantom = { ...outOfScopeWarning, id: 'phantom', start_line: 999, end_line: 999 };
    const result = await run([grounded, phantom], true);

    // The citation gate drops the phantom finding with its own reason.
    expect(result.dropped.map(({ finding }) => finding.id)).toEqual(['phantom']);
    // It never reaches the filters, so it is not reported a second time.
    expect(result.filtered).toEqual([]);
    expect(result.review.findings.map(({ id }) => id)).toEqual(['f1']);
  });
});
