import { describe, expect, it, vi } from 'vitest';

const built = vi.hoisted(() => ({ adapters: 0 }));
// Counts constructions of the real adapter, otherwise unchanged.
vi.mock('../../src/api/client.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/api/client.js')>();
  return {
    DevDigestApi: class extends original.DevDigestApi {
      constructor(apiUrl: string) {
        super(apiUrl);
        built.adapters++;
      }
    },
  };
});

const { createServerFactory } = await import('../../src/composition.js');

describe('createServerFactory', () => {
  it('creates the API adapter once, outside the factory it returns', async () => {
    const factory = createServerFactory({ apiUrl: 'http://127.0.0.1:1' });
    expect(built.adapters).toBe(1);
    factory();
    factory();
    expect(built.adapters).toBe(1);
  });

  it('creates a new adapter for a new factory', () => {
    const before = built.adapters;
    createServerFactory({ apiUrl: 'http://127.0.0.1:1' });
    expect(built.adapters).toBe(before + 1);
  });
});
