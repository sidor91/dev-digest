import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/platform/config.js';

/**
 * The eval boot sweep switch (SPEC-2026-12-13-eval-pipeline AC-34): a real
 * API marks runs left by a stopped API "Interrupted"; a test app does not,
 * since it may point at the dev database.
 */
describe('evalInterruptedSweep', () => {
  it.each([
    { nodeEnv: undefined, sweep: true },
    { nodeEnv: 'development', sweep: true },
    { nodeEnv: 'production', sweep: true },
    { nodeEnv: 'test', sweep: false },
  ])('is $sweep when NODE_ENV is $nodeEnv', ({ nodeEnv, sweep }) => {
    const env = nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv };
    // Only a test app skips the boot sweep.
    expect(loadConfig(env).evalInterruptedSweep).toBe(sweep);
  });
});
