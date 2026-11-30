import { describe, it, expect } from 'vitest';
import { taskLine } from '../src/modules/reviews/helpers.js';

/**
 * Unit coverage for the review task-line. The key invariant: our trusted
 * instruction always tells the model to review the whole diff and never
 * withhold a security/correctness finding — no matter what the PR text claims.
 */

describe('taskLine', () => {
  const pull = { number: 3, title: 'test: vulnerable fixture', author: 'burnjohn' };

  it('identifies the PR by number and keeps author-controlled text out of the trusted task', () => {
    const line = taskLine(pull);
    expect(line).toContain('#3');
    expect(line).not.toContain(pull.title);
    expect(line).not.toContain(pull.author);
  });

  it('keeps the non-negotiable "never withhold security" rule', () => {
    const line = taskLine(pull);
    expect(line).toMatch(/never .*withhold .*(or downgrade )?.*security/i);
    expect(line).toMatch(/review the entire diff/i);
  });
});
