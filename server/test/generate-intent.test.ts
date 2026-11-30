import { expect, it, vi } from 'vitest';
import { createGenerateIntent } from '../src/modules/reviews/application/generate-intent.js';

it('propagates the original diff capture error when refreshing pull detail also fails', async () => {
  const repo = { owner: 'example', name: 'service' };
  const captureError = new Error('Diff could not be loaded');
  const capture = vi.fn(async () => { throw captureError; });
  const refresh = vi.fn(async () => { throw new Error('Pull detail could not be refreshed'); });
  const prepare = vi.fn<Parameters<typeof createGenerateIntent>[0]['prepare']>();
  const generate = createGenerateIntent({
    findPull: async () => ({ status: 'ready', repo, number: 8 }),
    begin: async () => 1,
    capture,
    refresh,
    prepare,
  });

  await expect(generate('workspace', 'pull')).rejects.toBe(captureError);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(capture).toHaveBeenCalledWith('workspace', 'pull', repo);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledWith({ workspaceId: 'workspace', prId: 'pull', number: 8, repo });
  expect(prepare).not.toHaveBeenCalled();
});
