import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { ConventionRecord } from '../../src/application/ports.js';
import { WITHHELD_PATH, WITHHELD_TEXT } from '../../src/application/secret-filter.js';
import { CONVENTIONS_NOTE, conventionsResult, type ConventionsView } from '../../src/tools/result.js';
import { bytesOf, expectNoTrace, limited, MAX_BYTES, payloadOf } from '../support/results.js';
import { SECRETS } from '../support/secrets.js';

const STUDIO = 'Open DevDigest Studio for the rest.';
const NEXT = 'Follow these rules.';
const HEAD = { repo: 'acme/payments-api', pending: 5 };

const convention = (over: Partial<ConventionRecord> = {}): ConventionRecord => ({
  rule: 'Store money in cents.',
  status: 'accepted',
  evidencePath: 'src/money.ts',
  evidenceStartLine: 12,
  evidenceEndLine: 18,
  ...over,
});
/** The payload of a conventions result, which always has a rule list. */
const format = (over: Partial<ConventionsView> = {}) => {
  const payload = payloadOf(conventionsResult({ head: HEAD, conventions: [], ...over }));
  expect(payload.conventions, 'no conventions list').toBeInstanceOf(Array);
  return payload;
};
const only = (over: Partial<ConventionRecord>) => {
  const { conventions } = format({ conventions: [convention(over)] });
  expect(conventions).toHaveLength(1);
  return conventions[0];
};
const numbered = (count: number, rule = 'r') =>
  Array.from({ length: count }, (_, i) => convention({ rule: `${String(i).padStart(2, '0')} ${rule}` }));

let log: MockInstance<typeof console.error>;
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(log).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('conventionsResult: the payload', () => {
  it('is the head, rules, counts, next and note, in that order', () => {
    const payload = format({ next: NEXT, conventions: [convention()] });
    expect(payload).toStrictEqual({
      ...HEAD,
      conventions: [{ rule: 'Store money in cents.', evidence: 'src/money.ts:12-18' }],
      total: 1,
      omitted: 0,
      next: NEXT,
      note: CONVENTIONS_NOTE,
    });
    expect(Object.keys(payload)).toEqual(['repo', 'pending', 'conventions', 'total', 'omitted', 'next', 'note']);
  });

  it('with no rules still has counts and the note, and no next that was not given', () => {
    expect(format()).toStrictEqual({ ...HEAD, conventions: [], total: 0, omitted: 0, note: CONVENTIONS_NOTE });
  });

  it('keeps the given order and does not filter by status', () => {
    const conventions = [
      convention({ rule: 'z', status: 'pending' }),
      convention({ rule: 'a', status: 'rejected' }),
      convention({ rule: 'm' }),
    ];
    expect(format({ conventions }).conventions.map((c: any) => c.rule)).toEqual(['z', 'a', 'm']);
  });

  it.each([
    ['both lines', {}, 'src/money.ts:12-18'],
    ['one line twice', { evidenceEndLine: 12 }, 'src/money.ts:12-12'],
    ['no start line', { evidenceStartLine: null }, 'src/money.ts'],
    ['no end line', { evidenceEndLine: null }, 'src/money.ts'],
    ['no lines', { evidenceStartLine: null, evidenceEndLine: null }, 'src/money.ts'],
  ])('writes evidence with %s', (_name, over, evidence) => {
    expect(only(over)).toStrictEqual({ rule: 'Store money in cents.', evidence });
  });

  it('has no evidence key without a path', () => {
    expect(only({ evidencePath: null })).toStrictEqual({ rule: 'Store money in cents.' });
  });
});

describe('conventionsResult: limits', () => {
  it.each(['a', 'ж', '\u{1F600}'])('keeps a rule of 500 %s and cuts one more', (unit) => {
    expect(only({ rule: unit.repeat(500) }).rule).toBe(unit.repeat(500));
    expect(only({ rule: unit.repeat(501) }).rule).toBe(`${unit.repeat(499)}…`);
  });

  it('limits the path to 300 code points and keeps the line numbers', () => {
    expect(only({ evidencePath: 'p'.repeat(300) }).evidence).toBe(`${'p'.repeat(300)}:12-18`);
    expect(only({ evidencePath: 'p'.repeat(301) }).evidence).toBe(`${'p'.repeat(299)}…:12-18`);
    expect(only({ evidencePath: `${'p'.repeat(298)}\u{1F600}qqq` }).evidence).toBe(`${'p'.repeat(298)}\u{1F600}…:12-18`);
  });

  it('shows at most 50 rules and says where the rest is', () => {
    const payload = format({ next: NEXT, conventions: numbered(60) });
    expect(payload.conventions.map((c: any) => c.rule)).toEqual(numbered(50).map((c) => c.rule));
    expect(payload).toMatchObject({ total: 60, omitted: 10, next: `${NEXT} ${STUDIO}` });
    expect(format({ conventions: numbered(51) })).toMatchObject({ total: 51, omitted: 1, next: STUDIO });
  });

  it('omits nothing at exactly 50', () => {
    const payload = format({ conventions: numbered(50) });
    expect(payload.conventions).toHaveLength(50);
    expect(payload).toMatchObject({ total: 50, omitted: 0 });
    expect(payload).not.toHaveProperty('next');
  });

  it.each(['ж', '\u{1F600}', '"'])('removes whole rules from the end until 16 000 bytes fit (%s)', (unit) => {
    const conventions = numbered(60, unit.repeat(490));
    const payload = format({ next: NEXT, conventions });
    const count = payload.conventions.length as number;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(50);
    expect(payload).toMatchObject({ total: 60, omitted: 60 - count, next: `${NEXT} ${STUDIO}` });
    const expected = conventions
      .slice(0, count + 1)
      .map((c) => ({ rule: limited(c.rule, 500), evidence: 'src/money.ts:12-18' }));
    expect(payload.conventions).toStrictEqual(expected.slice(0, count));
    const oneMore = { ...payload, conventions: expected, omitted: payload.omitted - 1 };
    expect(bytesOf(oneMore), 'one more rule would have fitted').toBeGreaterThan(MAX_BYTES);
  });
});

describe('conventionsResult: strings in the head', () => {
  it.each(['a', 'ж', '\u{1F600}'])('keeps 600 %s and cuts one more', (unit) => {
    expect(format({ head: { repo: unit.repeat(600) } }).repo).toBe(unit.repeat(600));
    expect(format({ head: { repo: unit.repeat(601) } }).repo).toBe(`${unit.repeat(599)}…`);
  });

  it('does not split a surrogate pair at the cut', () => {
    expect(format({ head: { repo: `${'a'.repeat(598)}\u{1F600}bcd` } }).repo).toBe(`${'a'.repeat(598)}\u{1F600}…`);
  });

  it.each(['ж', '\u{1F600}', '\u0001'])('stays within 16 000 bytes when they are huge (%s)', (unit) => {
    const huge = unit.repeat(100_000);
    const payload = format({ head: { repo: huge, pending: 5 }, conventions: numbered(50, 'ж'.repeat(490)) });
    expect(payload).toMatchObject({ repo: limited(huge, 600), pending: 5, total: 50 });
    expect(payload.conventions.length).toBeGreaterThan(0);
    expect(payload.conventions.length + payload.omitted).toBe(50);
  });

  it.each([
    ['in it', 0],
    ['far beyond the limit', 100_000],
    ['across the limit', 590],
  ])('is checked whole for a secret, with the secret %s', (_name, padding) => {
    const payload = format({ head: { repo: `${'a'.repeat(padding)} ${SECRETS.github.text}` } });
    expect(payload).toHaveProperty('repo', WITHHELD_TEXT);
    expectNoTrace(payload, SECRETS.github);
  });
});

describe('conventionsResult: secrets', () => {
  it.each(Object.entries(SECRETS))('replaces a rule that holds one (%s)', (_kind, secret) => {
    const item = only({ rule: `Never copy ${secret.text} into code.` });
    expect(item).toStrictEqual({ rule: WITHHELD_TEXT, evidence: 'src/money.ts:12-18' });
    expectNoTrace(item, secret);
  });

  it.each(Object.entries(SECRETS))('replaces the evidence of a path that holds one (%s)', (_kind, secret) => {
    const item = only({ evidencePath: `src/${secret.text}.ts` });
    expect(item).toStrictEqual({ rule: 'Store money in cents.', evidence: WITHHELD_PATH });
    expectNoTrace(item, secret);
  });

  it.each([
    ['far beyond the limit', 5_000],
    ['across the limit', 480],
  ])('checks the whole rule, with the secret %s', (_name, padding) => {
    const item = only({ rule: `${'a'.repeat(padding)} ${SECRETS.github.text}` });
    expect(item.rule).toBe(WITHHELD_TEXT);
    expectNoTrace(item, SECRETS.github);
  });

  it.each([5_000, 290])('checks the whole path, with the secret after %i characters', (padding) => {
    const item = only({ evidencePath: `${'a'.repeat(padding)}/${SECRETS.github.text}` });
    expect(item.evidence).toBe(WITHHELD_PATH);
    expectNoTrace(item, SECRETS.github);
  });

  it('leaves the other rules alone', () => {
    const payload = format({ conventions: [convention({ rule: SECRETS.stripe.text }), convention()] });
    expect(payload.conventions).toStrictEqual([
      { rule: WITHHELD_TEXT, evidence: 'src/money.ts:12-18' },
      { rule: 'Store money in cents.', evidence: 'src/money.ts:12-18' },
    ]);
  });
});
