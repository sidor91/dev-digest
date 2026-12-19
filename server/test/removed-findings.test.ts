import { describe, it, expect } from 'vitest';
import type { Finding } from '@devdigest/shared';
import type { FilteredFinding } from '@devdigest/reviewer-core';
import { removedFindings } from '../src/modules/reviews/domain/removed-findings.js';

function finding(overrides: Partial<Finding>): Finding {
  return {
    id: 'f-1',
    severity: 'WARNING',
    category: 'bug',
    title: 'Unchecked result',
    file: 'src/config.ts',
    start_line: 11,
    end_line: 12,
    rationale: 'The result is ignored.',
    suggestion: 'Check the result.',
    confidence: 0.8,
    kind: 'finding',
    ...overrides,
  };
}

const phantom = finding({ id: 'f-phantom', title: 'Phantom line', start_line: 999, end_line: 999 });
const GROUNDING_REASON = "lines 999-999 do not intersect any diff hunk in 'src/config.ts'";
const outside = finding({ id: 'f-outside', title: 'Unrelated style', file: 'src/other.ts', start_line: 3, end_line: 4, severity: 'SUGGESTION' });
const repeat = finding({ id: 'f-repeat', title: 'Hardcoded key again', severity: 'CRITICAL' });

describe('removedFindings (AC-64, AC-77)', () => {
  it('returns an empty list when the engine removed nothing', () => {
    // No removed finding gives an empty list.
    expect(removedFindings({ dropped: [], filtered: [] })).toEqual([]);
  });

  it('labels a grounding drop "grounding" with the gate reason', () => {
    // A finding dropped by the grounding gate keeps the gate's reason.
    expect(removedFindings({ dropped: [{ finding: phantom, reason: GROUNDING_REASON }] })).toEqual([{
      filter: 'grounding', file: 'src/config.ts', start_line: 999, end_line: 999,
      title: 'Phantom line', severity: 'WARNING', reason: GROUNDING_REASON,
    }]);
  });

  it('keeps the engine filter and reason for out-of-scope and repeated-critical findings', () => {
    const filtered: FilteredFinding[] = [
      { finding: outside, filter: 'out_of_scope', reason: "Outside the PR Intent's scope" },
      { finding: repeat, filter: 'repeated_critical', reason: 'Repeats the critical finding "Hardcoded key"' },
    ];
    // Each filtered finding keeps its filter, reason, location, title and severity.
    expect(removedFindings({ dropped: [], filtered })).toEqual([
      {
        filter: 'out_of_scope', file: 'src/other.ts', start_line: 3, end_line: 4,
        title: 'Unrelated style', severity: 'SUGGESTION', reason: "Outside the PR Intent's scope",
      },
      {
        filter: 'repeated_critical', file: 'src/config.ts', start_line: 11, end_line: 12,
        title: 'Hardcoded key again', severity: 'CRITICAL', reason: 'Repeats the critical finding "Hardcoded key"',
      },
    ]);
  });

  it('lists grounding drops first, then the filtered findings in engine order', () => {
    const removed = removedFindings({
      dropped: [{ finding: phantom, reason: GROUNDING_REASON }],
      filtered: [{ finding: outside, filter: 'out_of_scope', reason: "Outside the PR Intent's scope" }],
    });
    // The list follows the engine's order: the gate runs before the later filters.
    expect(removed.map(({ filter, title }) => [filter, title])).toEqual([
      ['grounding', 'Phantom line'],
      ['out_of_scope', 'Unrelated style'],
    ]);
  });

  it('reads a result without the filtered list as grounding drops only', () => {
    // An engine result without `filtered` still reports its grounding drops.
    expect(removedFindings({ dropped: [{ finding: phantom, reason: GROUNDING_REASON }] }).map(({ filter }) => filter))
      .toEqual(['grounding']);
  });

  it('keeps only the trace fields of a removed finding', () => {
    const [removed] = removedFindings({ dropped: [{ finding: phantom, reason: GROUNDING_REASON }] });
    // Rationale, suggestion and other finding fields stay out of the trace entry.
    expect(Object.keys(removed!).sort()).toEqual(['end_line', 'file', 'filter', 'reason', 'severity', 'start_line', 'title']);
  });
});
