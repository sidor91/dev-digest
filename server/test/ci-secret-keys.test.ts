import { describe, it, expect } from 'vitest';
import { ciSecretKeys } from '../src/modules/ci/composition.js';
import { SECRET_KEY_BY_PROVIDER } from '../src/modules/settings/constants.js';

describe('ciSecretKeys (AC-58)', () => {
  it('covers every secret key a connection can persist, GitHub token included', () => {
    const keys = ciSecretKeys();
    for (const key of Object.values(SECRET_KEY_BY_PROVIDER)) expect(keys).toContain(key);
    expect(keys).toContain('GITHUB_TOKEN');
  });

  it('follows the settings map, so a new provider key is covered without editing the CI list', () => {
    const extended = { ...SECRET_KEY_BY_PROVIDER, google: 'GOOGLE_API_KEY' as never };
    expect(ciSecretKeys(extended)).toContain('GOOGLE_API_KEY');
  });

  it('lists each key once', () => {
    const keys = ciSecretKeys();
    expect(new Set(keys).size).toBe(keys.length);
  });
});
