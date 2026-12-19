import { describe, expect, it } from 'vitest';
import {
  clusterFindings,
  titleWords,
  titlesSimilar,
  type ClusterFinding,
  type Severity,
} from '../src/modules/reviews/domain/multi-run/index.js';

const RUN_A = 'run-a';
const RUN_B = 'run-b';
const RUN_C = 'run-c';
const ORDER = [RUN_A, RUN_B, RUN_C];

function finding(
  id: string,
  run_id: string,
  file: string,
  start_line: number,
  end_line: number,
  title: string,
  severity: Severity = 'WARNING',
): ClusterFinding {
  return { id, run_id, severity, title, file, start_line, end_line };
}

/** Cluster membership as sorted id lists, sorted by their first id. */
function groups(clusters: { findings: ClusterFinding[] }[]): string[][] {
  return clusters
    .map((cluster) => cluster.findings.map((f) => f.id).sort())
    .sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
}

describe('titleWords', () => {
  it('takes the lowercase runs of letters and digits of at least 3 characters', () => {
    // Words are lowercased, split on punctuation, and short words are ignored.
    expect([...titleWords('Retry-After header omitted on 429')].sort()).toEqual(
      ['429', 'after', 'header', 'omitted', 'retry'],
    );
  });

  it('ignores words shorter than 3 characters', () => {
    // "on", "a" and "42" are shorter than 3 characters.
    expect([...titleWords('on a 42 key')]).toEqual(['key']);
  });

  it('splits words on any punctuation', () => {
    // Dots, slashes, underscores and colons all separate words.
    expect([...titleWords('user.name/path_value:token')].sort()).toEqual(['name', 'path', 'token', 'user', 'value']);
  });

  it('returns an empty set for a title with no word of 3 characters', () => {
    // An empty or short-word title has no words.
    expect(titleWords('').size).toBe(0);
    expect(titleWords('a b -- ?').size).toBe(0);
  });
});

describe('titlesSimilar', () => {
  it('treats the AC-24 example pair (4 of 7 words, 0.57) as similar', () => {
    // The spec example shares 4 of 7 words and is similar.
    expect(titlesSimilar('Retry-After header omitted on 429', '429 response missing Retry-After header')).toBe(true);
  });

  it('treats a Jaccard similarity of exactly 0.5 as similar', () => {
    // 2 shared of 4 words is exactly 0.5, the threshold is inclusive.
    expect(titlesSimilar('alpha beta gamma', 'alpha beta delta')).toBe(true);
  });

  it('treats a Jaccard similarity just below 0.5 as not similar', () => {
    // 2 shared of 5 words is 0.4.
    expect(titlesSimilar('alpha beta gamma', 'alpha beta delta epsilon')).toBe(false);
  });

  it('ignores case and short words when comparing', () => {
    // Only "missing" and "check" count, and they match in any case.
    expect(titlesSimilar('Missing CHECK on id', 'missing check in it')).toBe(true);
  });

  it('treats two titles with empty word sets as not similar', () => {
    // No words on either side gives no similarity.
    expect(titlesSimilar('a b', 'x y')).toBe(false);
  });

  it('treats a title with no words as not similar to one with words', () => {
    // An empty word set shares nothing.
    expect(titlesSimilar('on it', 'missing check')).toBe(false);
  });
});

describe('clusterFindings membership (AC-23)', () => {
  it('returns no clusters for no findings', () => {
    // No findings give no clusters.
    expect(clusterFindings([], ORDER)).toEqual([]);
  });

  it('makes a finding that matches nothing a cluster of one', () => {
    // A lone finding is its own cluster.
    const clusters = clusterFindings([finding('f1', RUN_A, 'a.ts', 1, 2, 'Missing null check')], ORDER);
    expect(groups(clusters)).toEqual([['f1']]);
  });

  it('joins A and C through B even when A and C do not match each other', () => {
    const a = finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check');
    const b = finding('f2', RUN_B, 'a.ts', 5, 10, 'Missing null check');
    const c = finding('f3', RUN_C, 'a.ts', 10, 15, 'Missing null check');
    // A (1-5) and C (10-15) share no line, but both overlap B, so all three are one cluster.
    expect(groups(clusterFindings([a, b, c], ORDER))).toEqual([['f1', 'f2', 'f3']]);
  });

  it('does not match findings with the same title and lines in different files', () => {
    const a = finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check');
    const b = finding('f2', RUN_B, 'b.ts', 1, 5, 'Missing null check');
    // Different files never match.
    expect(groups(clusterFindings([a, b], ORDER))).toEqual([['f1'], ['f2']]);
  });

  it('matches touching ranges where one ends on the line the other starts', () => {
    const a = finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check');
    const b = finding('f2', RUN_B, 'a.ts', 5, 9, 'Missing null check');
    // Line 5 is shared, both ends inclusive.
    expect(groups(clusterFindings([a, b], ORDER))).toEqual([['f1', 'f2']]);
  });

  it('does not match adjacent ranges that share no line', () => {
    const a = finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check');
    const b = finding('f2', RUN_B, 'a.ts', 6, 9, 'Missing null check');
    // Lines 1-5 and 6-9 share no line.
    expect(groups(clusterFindings([a, b], ORDER))).toEqual([['f1'], ['f2']]);
  });

  it('does not match overlapping findings whose titles are not similar', () => {
    const a = finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check');
    const b = finding('f2', RUN_B, 'a.ts', 1, 5, 'SQL injection in query builder');
    // Same place, different issue: the title rule keeps them apart.
    expect(groups(clusterFindings([a, b], ORDER))).toEqual([['f1'], ['f2']]);
  });

  it('puts two findings of the same agent in one cluster', () => {
    const a = finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check');
    const b = finding('f2', RUN_A, 'a.ts', 3, 8, 'Missing null check here');
    // The clustering rule does not look at the author.
    expect(groups(clusterFindings([a, b], ORDER))).toEqual([['f1', 'f2']]);
  });

  it('returns every finding exactly once', () => {
    const findings = [
      finding('f1', RUN_A, 'a.ts', 1, 5, 'Missing null check'),
      finding('f2', RUN_B, 'a.ts', 2, 3, 'Missing null check'),
      finding('f3', RUN_C, 'b.ts', 1, 1, 'Unbounded loop'),
      finding('f4', RUN_A, 'a.ts', 40, 41, 'Missing null check'),
    ];
    const ids = clusterFindings(findings, ORDER).flatMap((cluster) => cluster.findings.map((f) => f.id));
    // Each original finding appears in exactly one cluster.
    expect(ids.sort()).toEqual(['f1', 'f2', 'f3', 'f4']);
  });

  it('keeps the caller fields of each finding', () => {
    const extended = { ...finding('f1', RUN_A, 'a.ts', 1, 2, 'Missing null check'), rationale: 'why' };
    const [cluster] = clusterFindings([extended], ORDER);
    // The original finding is returned as given, with its extra fields.
    expect(cluster!.findings[0]).toBe(extended);
  });
});

describe('clusterFindings summary (AC-26)', () => {
  it('gives the cluster its highest severity, the title of that finding, its file and the covering range', () => {
    const findings = [
      finding('f1', RUN_A, 'a.ts', 10, 12, 'Null check missing in handler', 'SUGGESTION'),
      finding('f2', RUN_B, 'a.ts', 12, 20, 'Missing null check in handler', 'CRITICAL'),
      finding('f3', RUN_C, 'a.ts', 4, 11, 'Handler null check missing', 'WARNING'),
    ];
    const [cluster] = clusterFindings(findings, ORDER);
    // Highest severity CRITICAL, title of the CRITICAL finding, file, and lines 4-20 cover all three.
    expect(cluster).toMatchObject({
      severity: 'CRITICAL',
      title: 'Missing null check in handler',
      file: 'a.ts',
      start_line: 4,
      end_line: 20,
    });
  });

  it('takes the title from the first agent in the multi-run order when severities tie', () => {
    const findings = [
      finding('f1', RUN_C, 'a.ts', 1, 5, 'Null check missing from run C', 'WARNING'),
      finding('f2', RUN_B, 'a.ts', 3, 8, 'Null check missing from run B', 'WARNING'),
    ];
    const [cluster] = clusterFindings(findings, ORDER);
    // Run B comes before run C in the multi-run order.
    expect(cluster!.title).toBe('Null check missing from run B');
  });

  it('takes the title with the lowest start line when the same agent ties on severity', () => {
    const findings = [
      finding('f1', RUN_A, 'a.ts', 6, 9, 'Null check missing later', 'WARNING'),
      finding('f2', RUN_A, 'a.ts', 2, 6, 'Null check missing earlier', 'WARNING'),
    ];
    const [cluster] = clusterFindings(findings, ORDER);
    // Same agent and severity: the lowest start line wins.
    expect(cluster!.title).toBe('Null check missing earlier');
  });

  it('prefers the earlier agent over a lower start line in a severity tie', () => {
    const findings = [
      finding('f1', RUN_B, 'a.ts', 1, 9, 'Null check missing at top', 'WARNING'),
      finding('f2', RUN_A, 'a.ts', 5, 9, 'Null check missing below', 'WARNING'),
    ];
    const [cluster] = clusterFindings(findings, ORDER);
    // The agent order decides before the start line.
    expect(cluster!.title).toBe('Null check missing below');
  });

  it('uses the smallest finding id as the cluster key', () => {
    const findings = [
      finding('f9', RUN_A, 'a.ts', 1, 5, 'Missing null check'),
      finding('f3', RUN_B, 'a.ts', 2, 5, 'Missing null check'),
    ];
    // The key is the smallest id of the cluster, stable for the same set.
    expect(clusterFindings(findings, ORDER)[0]!.key).toBe('f3');
  });

  it('lists the findings of a cluster in multi-run order, then by start line', () => {
    const findings = [
      finding('f1', RUN_C, 'a.ts', 1, 9, 'Missing null check'),
      finding('f2', RUN_A, 'a.ts', 5, 9, 'Missing null check'),
      finding('f3', RUN_A, 'a.ts', 2, 9, 'Missing null check'),
      finding('f4', RUN_B, 'a.ts', 3, 9, 'Missing null check'),
    ];
    // Run A's findings first (lines 2 then 5), then run B, then run C.
    expect(clusterFindings(findings, ORDER)[0]!.findings.map((f) => f.id)).toEqual(['f3', 'f2', 'f4', 'f1']);
  });

  it('orders clusters by file, then start line, then key', () => {
    const findings = [
      finding('f5', RUN_A, 'b.ts', 1, 1, 'Unbounded loop'),
      finding('f4', RUN_A, 'a.ts', 30, 31, 'Missing null check'),
      finding('f3', RUN_B, 'a.ts', 10, 11, 'SQL injection in builder'),
      finding('f2', RUN_A, 'a.ts', 10, 11, 'Missing null check'),
    ];
    // a.ts line 10 (keys f2, f3), a.ts line 30, then b.ts.
    expect(clusterFindings(findings, ORDER).map((cluster) => cluster.key)).toEqual(['f2', 'f3', 'f4', 'f5']);
  });
});

describe('clusterFindings cost', () => {
  it('clusters 500 findings across 20 files well under 1 second', () => {
    const titles = ['Missing null check', 'Unbounded loop over input', 'SQL injection in builder', 'Retry header omitted'];
    const findings: ClusterFinding[] = [];
    for (let i = 0; i < 500; i += 1) {
      const start = (i * 7) % 200;
      findings.push(
        finding(`f${String(i).padStart(3, '0')}`, ORDER[i % 3]!, `file-${i % 20}.ts`, start, start + 5, titles[i % 4]!),
      );
    }
    const started = performance.now();
    const clusters = clusterFindings(findings, ORDER);
    const elapsed = performance.now() - started;
    // Every finding is clustered, within the 1 second budget of the spec (with a wide margin).
    expect(clusters.flatMap((cluster) => cluster.findings)).toHaveLength(500);
    expect(elapsed).toBeLessThan(250);
  });
});
