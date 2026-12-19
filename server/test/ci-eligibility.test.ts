import { describe, it, expect } from 'vitest';
import { CI_PROVIDER, isCiEligibleProvider } from '../src/modules/ci/domain/constants.js';

describe('isCiEligibleProvider (AC-2)', () => {
  it('accepts OpenRouter only', () => {
    expect(CI_PROVIDER).toBe('openrouter');
    expect(isCiEligibleProvider('openrouter')).toBe(true);
  });

  it.each(['openai', 'anthropic', 'github', 'OpenRouter', ''])('refuses %j', (provider) => {
    expect(isCiEligibleProvider(provider)).toBe(false);
  });
});
