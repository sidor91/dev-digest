import { expect, it, vi } from 'vitest';
import { createPromptAssemblyReporter } from '../src/modules/reviews/application/prompt-logging.js';
import { classifyIntent } from '../src/modules/reviews/infrastructure/intent-classifier.js';
import { loadConfig, shouldWriteVerbosePromptLog } from '../src/platform/config.js';
import { MockLLMProvider } from '../src/adapters/mocks.js';
import type { StructuredRequest } from '@devdigest/shared/adapters';

it('publishes the safe assembly once and keeps numbered diagnostics in the terminal', () => {
  const publish = vi.fn();
  const writeVerbose = vi.fn();
  const report = createPromptAssemblyReporter('review', 'run-1', publish, writeVerbose);
  const modelCall = { model: 'PRIVATE_MODEL_OR_SECRET', estimated_tokens: 20, blocks: ['diff'], source_ids: ['diff'] };
  const diff = { name: 'diff', source: 'git_diff', characters: 80, status: 'truncated', text: 'PRIVATE_DIFF' } as const;
  const missing = { name: 'specs', source: 'project_specification', characters: 0, status: 'omitted' } as const;

  report(modelCall, [diff, missing]);
  report(modelCall, [diff]);

  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenNthCalledWith(1, expect.objectContaining({
    event: 'prompt_assembly', operation: 'review', model: 'custom', correlation_id: 'run-1',
    sections: [{ name: 'diff', source: 'git_diff', characters: 80 }],
  }), expect.stringContaining('diff (git_diff, 80 chars)'));
  expect(JSON.stringify(publish.mock.calls)).not.toMatch(/PRIVATE|omitted|truncated|call_number/);
  expect(writeVerbose).toHaveBeenNthCalledWith(1, expect.objectContaining({
    event: 'prompt_assembly_verbose', correlation_id: 'run-1', model: 'custom', call_number: 1,
    sections: [{ name: 'diff', source: 'git_diff', characters: 80, status: 'truncated' }, missing],
  }));
  expect(writeVerbose).toHaveBeenNthCalledWith(2, expect.objectContaining({ call_number: 2 }));
  expect(JSON.stringify(writeVerbose.mock.calls)).not.toContain('PRIVATE');
});

it('measures the submitted Intent excerpts and title after their input limits', async () => {
  const llm = new MockLLMProvider('openai', { structured: {
    assessment: 'sufficient', summary: 'Update settings', in_scope: [], out_of_scope: [],
    confidence: 'high', reason: null, source_ids: [], conflict: false,
  } });
  const observe = vi.fn();
  await classifyIntent(llm, 'gpt-4.1', {
    title: '🙂'.repeat(251), body: 'PRIVATE_PR_BODY', candidates: [], commits: [], files: [],
    sources: [{ id: 'ref-1', text: 'PRIVATE_REQUIREMENT 🙂', truncated: true }], onModelCall: observe,
  });

  const request = llm.calls[0]!.req as StructuredRequest<unknown>;
  const [pull, , , excerpt] = request.messages[1]!.content.split('\n\n');
  expect(observe).toHaveBeenCalledWith(expect.anything(), expect.arrayContaining([
    { name: 'pull-request', source: 'pull_request', characters: [...pull!].length, status: 'truncated' },
    { name: 'source-excerpt', source: 'document_excerpt', characters: [...excerpt!].length, status: 'truncated' },
  ]));
  expect(JSON.stringify(observe.mock.calls)).not.toContain('PRIVATE');
});

it.each([
  { env: {}, address: '127.0.0.1', tty: true, expected: false },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1' }, address: '127.0.0.1', tty: true, expected: true },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1', API_HOST: 'localhost' }, address: '::1', tty: true, expected: true },
  { env: { PROMPT_ASSEMBLY_VERBOSE: 'true' }, address: '127.0.0.1', tty: true, expected: false },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1', CI: 'true' }, address: '127.0.0.1', tty: true, expected: false },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1', NODE_ENV: 'production' }, address: '127.0.0.1', tty: true, expected: false },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1', API_HOST: '0.0.0.0' }, address: '127.0.0.1', tty: true, expected: false },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1' }, address: '0.0.0.0', tty: true, expected: false },
  { env: { PROMPT_ASSEMBLY_VERBOSE: '1' }, address: '127.0.0.1', tty: false, expected: false },
])('keeps verbose output local ($env, $address, tty=$tty)', ({ env, address, tty, expected }) => {
  expect(shouldWriteVerbosePromptLog(loadConfig(env), address, tty)).toBe(expected);
});
