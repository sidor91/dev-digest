import { describe, it, expect } from 'vitest';
import { Review } from '@devdigest/shared';
import {
  MockLLMProvider,
  MockGitClient,
  MockGitHubClient,
  MockCodeIndex,
  MockEmbedder,
} from '../src/adapters/mocks.js';
import { assemblePrompt } from '../src/platform/prompt.js';
import { groundFindings } from '../src/platform/grounding.js';
import { estimateCost } from '../src/adapters/llm/pricing.js';

describe('mock adapters (no network)', () => {
  it('MockGitClient.diff parses into hunks with new line numbers', async () => {
    const git = new MockGitClient();
    const diff = await git.diff();
    expect(diff.files[0]!.path).toBe('src/config.ts');
    expect(diff.files[0]!.hunks[0]!.newLineNumbers.length).toBeGreaterThan(0);
  });

  it('MockGitClient lists its files as Git blobs and reports unreadable ones', async () => {
    const repo = { owner: 'a', name: 'b' };
    const git = new MockGitClient({
      files: { 'docs/a.md': '# A\n', 'docs/blank.md': ' \n', 'docs/nul.md': 'a\0b', 'docs/big.md': 'x'.repeat(40) },
      nonRegular: ['docs/link.md'],
    });

    expect(await git.listFilesAt(repo, 'a'.repeat(40))).toEqual([
      // `git hash-object` of '# A\n'.
      { path: 'docs/a.md', blob: '7f3b95d297183eca8f6cf38ceaa253bee8c2d7cd', bytes: 4 },
      { path: 'docs/blank.md', blob: expect.stringMatching(/^[0-9a-f]{40}$/), bytes: 2 },
      { path: 'docs/nul.md', blob: expect.stringMatching(/^[0-9a-f]{40}$/), bytes: 3 },
      { path: 'docs/big.md', blob: expect.stringMatching(/^[0-9a-f]{40}$/), bytes: 40 },
    ]);

    const unreadable: string[] = [];
    const overLimit: string[] = [];
    const files = await git.readFilesAt(
      repo,
      'a'.repeat(40),
      ['docs/a.md', 'docs/blank.md', 'docs/nul.md', 'docs/big.md', 'docs/link.md', 'docs/absent.md'],
      {
        limit: 10,
        maxBytes: 32,
        onFileUnreadable: (path) => unreadable.push(path),
        onFileOverLimit: (path) => overLimit.push(path),
      },
    );
    expect(files).toEqual(new Map([['docs/a.md', '# A\n']]));
    expect(unreadable).toEqual(['docs/blank.md', 'docs/nul.md', 'docs/link.md']);
    expect(overLimit).toEqual(['docs/big.md']);
  });

  it('MockGitHubClient records posted reviews and opened PRs', async () => {
    const gh = new MockGitHubClient();
    await gh.postReview({ owner: 'a', name: 'b' }, 482, { body: 'x', event: 'COMMENT' });
    expect(gh.posted).toHaveLength(1);
    const { url } = await gh.openPullRequest({ owner: 'a', name: 'b' }, {
      title: 't',
      head: 'h',
      base: 'main',
      body: 'b',
    });
    expect(url).toContain('github.com');
  });

  it('MockCodeIndex + MockEmbedder return deterministic shapes', async () => {
    const ci = new MockCodeIndex();
    expect((await ci.symbols({ owner: 'a', name: 'b' }))[0]!.name).toBe('rateLimit');
    const emb = await new MockEmbedder().embed(['a', 'b']);
    expect(emb[0]!).toHaveLength(1536);
  });
});

describe('structured review pipeline (mock LLM → grounding)', () => {
  it('runs assemble → completeStructured(Review) → groundFindings end-to-end', async () => {
    // a fixture review where one finding is grounded and one is hallucinated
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
    const llm = new MockLLMProvider('openai', { structured: fixture });
    const git = new MockGitClient();
    const diff = await git.diff();

    const { messages } = assemblePrompt({
      system: 'security reviewer',
      diff: diff.raw,
      task: 'Review PR #482',
    });
    const result = await llm.completeStructured({
      model: 'gpt-4.1',
      schema: Review,
      schemaName: 'Review',
      messages,
    });
    expect(result.data.findings).toHaveLength(2);

    const grounded = groundFindings(result.data.findings, diff);
    expect(grounded.kept).toHaveLength(1); // the real one survives
    expect(grounded.kept[0]!.id).toBe('f1');
    expect(grounded.dropped[0]!.finding.id).toBe('f-hallucinated');
    expect(llm.calls.find((c) => c.method === 'completeStructured')).toBeTruthy();
  });
});

describe('pricing / cost discipline', () => {
  it('estimates cost for known models and returns null for unknown', () => {
    expect(estimateCost('gpt-4o-mini', 1_000_000, 0)).toBeCloseTo(0.15, 5);
    expect(estimateCost('some-future-model', 1000, 1000)).toBeNull();
  });
});
