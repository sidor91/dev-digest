import { describe, expect, it } from 'vitest';
import { classifyFile } from '../src/modules/reviews/domain/smart-diff/index.js';

describe('Smart Diff file classification', () => {
  it.each([
    ['client/src/__tests__/__snapshots__/x.snap', 'boilerplate'],
    ['.claude/skills/security/SKILL.md', 'wiring'],
    ['e2e/README.md', 'tests'],
    ['client/pnpm-lock.yaml', 'boilerplate'],
    ['client/dist/index.js', 'boilerplate'],
    ['server/test/reviews.it.test.ts', 'tests'],
    ['client/src/widgets/example.test.tsx', 'tests'],
    ['client/next.config.mjs', 'wiring'],
    ['server/src/tester/index.ts', 'wiring'],
    ['server/src/tester/review.ts', 'core'],
    ['client/README.md', 'docs'],
    ['server/src/modules/reviews/service.ts', 'core'],
  ])('classifies %s as %s', (path, role) => {
    expect(classifyFile(path)).toBe(role);
  });
});
