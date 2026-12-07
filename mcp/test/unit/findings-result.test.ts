import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { FindingRecord, Severity } from '../../src/application/ports.js';
import {
  containsSecret,
  WITHHELD_FINDING_TITLE,
  WITHHELD_PATH,
  WITHHELD_TEXT,
} from '../../src/application/secret-filter.js';
import { FINDINGS_NOTE, findingsResult, MAX_RESULT_BYTES, type FindingsView } from '../../src/tools/result.js';
import { recordedFindings } from '../fixtures/recorded-findings.js';
import { bytesOf, expectNoTrace, limited, MAX_BYTES, payloadOf } from '../support/results.js';
import { SECRETS, type Secret } from '../support/secrets.js';

const STUDIO = 'Open the PR in Studio for the rest.';
const NEXT = 'Call get_findings with the same repo and pr.';
const HEAD = {
  status: 'done',
  run_id: 'cccccccc-0001-4ccc-8ccc-cccccccccccc',
  agent: 'Security Reviewer',
  requested_head_sha: 'a1b2c3d4e5f6',
  verdict: 'request_changes',
  score: 61,
  blockers: 1,
};

const finding = (over: Partial<FindingRecord> = {}): FindingRecord => ({
  severity: 'WARNING',
  category: 'bug',
  file: 'src/a.ts',
  startLine: 3,
  endLine: 5,
  title: 'A title',
  rationale: 'A reason.',
  suggestion: 'A fix.',
  confidence: 0.5,
  dismissed: false,
  ...over,
});

const view = (over: Partial<FindingsView> = {}): FindingsView => ({ head: HEAD, findings: [], detail: true, ...over });
/** The payload of a findings result, which always has a findings list. */
const format = (over: Partial<FindingsView> = {}) => {
  const payload = payloadOf(findingsResult(view(over)));
  expect(payload.findings, 'no findings list').toBeInstanceOf(Array);
  return payload;
};
const shown = (over: Partial<FindingsView> = {}): Record<string, any>[] => format(over).findings;
const titles = (items: Record<string, any>[]) => items.map((f) => f.title);

let log: MockInstance<typeof console.error>;
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  expect(log).not.toHaveBeenCalled(); // formatting never logs finding text
  vi.restoreAllMocks();
});

describe('findingsResult: the payload', () => {
  it('has a limit of 16 000 bytes', () => {
    expect(MAX_RESULT_BYTES).toBe(MAX_BYTES);
  });

  it('is the head, summary, findings, counts, next and note, in that order', () => {
    const payload = format({
      summary: 'One blocker.',
      next: NEXT,
      findings: [
        finding({ severity: 'CRITICAL', category: 'security', file: 'src/config.ts', startLine: 12, endLine: 12 }),
        finding({ suggestion: null }),
      ],
    });
    expect(payload).toStrictEqual({
      ...HEAD,
      summary: 'One blocker.',
      findings: [
        {
          severity: 'CRITICAL',
          category: 'security',
          file: 'src/config.ts',
          lines: '12-12',
          title: 'A title',
          why: 'A reason.',
          fix: 'A fix.',
        },
        { severity: 'WARNING', category: 'bug', file: 'src/a.ts', lines: '3-5', title: 'A title', why: 'A reason.' },
      ],
      total: 2,
      omitted: 0,
      dismissed: 0,
      next: NEXT,
      note: FINDINGS_NOTE,
    });
    expect(Object.keys(payload)).toEqual([
      ...Object.keys(HEAD), 'summary', 'findings', 'total', 'omitted', 'dismissed', 'next', 'note',
    ]);
    expect(Object.keys(payload.findings[0])).toEqual(['severity', 'category', 'file', 'lines', 'title', 'why', 'fix']);
  });

  it('without detail has no why or fix, and no summary or next that was not given', () => {
    expect(format({ detail: false, findings: [finding()] })).toStrictEqual({
      ...HEAD,
      findings: [{ severity: 'WARNING', category: 'bug', file: 'src/a.ts', lines: '3-5', title: 'A title' }],
      total: 1,
      omitted: 0,
      dismissed: 0,
      note: FINDINGS_NOTE,
    });
  });

  it.each([null, 'Short.'])('keeps a given summary of %j, with and without detail', (summary) => {
    for (const detail of [true, false]) expect(format({ summary, detail })).toHaveProperty('summary', summary);
  });

  it('with no findings still has counts and the note', () => {
    expect(format()).toStrictEqual({ ...HEAD, findings: [], total: 0, omitted: 0, dismissed: 0, note: FINDINGS_NOTE });
  });

  it('keeps head values that are not strings', () => {
    const head = { status: 'running', score: null, blockers: 0, stale: false };
    expect(format({ head })).toStrictEqual({ ...head, findings: [], total: 0, omitted: 0, dismissed: 0, note: FINDINGS_NOTE });
  });

  it('hides dismissed findings and counts them apart', () => {
    const payload = format({
      next: NEXT,
      findings: [finding({ title: 'a', dismissed: true }), finding({ title: 'b' }), finding({ title: 'c', dismissed: true })],
    });
    expect(titles(payload.findings)).toEqual(['b']);
    expect(payload).toMatchObject({ total: 1, omitted: 0, dismissed: 2, next: NEXT });
  });

  it('does not change what it was given', () => {
    const findings = Object.freeze([
      Object.freeze(finding({ title: 'low', severity: 'SUGGESTION' })),
      Object.freeze(finding({ title: 'high', severity: 'CRITICAL' })),
    ]);
    const head = Object.freeze({ ...HEAD });
    expect(titles(shown({ head, findings }))).toEqual(['high', 'low']);
    expect(findings.map((f) => f.title)).toEqual(['low', 'high']);
    expect(head).toStrictEqual(HEAD);
  });
});

describe('findingsResult: order', () => {
  /** Listed in the expected order; every later key would put them otherwise. */
  const ordered: [string, Partial<FindingRecord>][] = [
    ['1', { severity: 'CRITICAL', confidence: 0.1, file: 'z.ts', startLine: 90 }],
    ['2', { severity: 'WARNING', confidence: 0.9, file: 'z.ts', startLine: 90 }],
    ['3', { severity: 'WARNING', confidence: 0.5, file: 'Z.ts', startLine: 90 }],
    ['4', { severity: 'WARNING', confidence: 0.5, file: 'a.ts', startLine: 9 }],
    ['5', { severity: 'WARNING', confidence: 0.5, file: 'a.ts', startLine: 10 }],
    ['6', { severity: 'WARNING', confidence: 0.5, file: 'Ａ.ts', startLine: 90 }],
    ['7', { severity: 'WARNING', confidence: 0.5, file: '\u{1F600}.ts', startLine: 1 }],
    ['8', { severity: 'SUGGESTION', confidence: 1, file: 'A.ts', startLine: 1 }],
  ];
  const items = ordered.map(([title, over]) => finding({ title, ...over }));
  const expected = ordered.map(([title]) => title);

  it.each([
    ['reversed', [...items].reverse()],
    ['shuffled', [4, 7, 1, 6, 0, 3, 5, 2].map((i) => items[i]!)],
  ])('is severity, confidence, file by code point, then start line (%s input)', (_name, findings) => {
    expect(titles(shown({ findings }))).toEqual(expected);
  });
});

const many = (count: number, severity: Severity, prefix: string, over: Partial<FindingRecord> = {}) =>
  Array.from({ length: count }, (_, i) =>
    finding({ severity, title: `${prefix}${String(i).padStart(2, '0')}`, startLine: i + 1, endLine: i + 1, ...over }),
  );

describe('findingsResult: at most 20', () => {
  const mixed = [...many(5, 'SUGGESTION', 's'), ...many(18, 'WARNING', 'w'), ...many(7, 'CRITICAL', 'c')];

  it('keeps the CRITICAL ones first and counts the rest', () => {
    const payload = format({ findings: mixed, next: NEXT });
    expect(titles(payload.findings)).toEqual([...many(7, 'CRITICAL', 'c'), ...many(13, 'WARNING', 'w')].map((f) => f.title));
    expect(payload).toMatchObject({ total: 30, omitted: 10, dismissed: 0, next: `${NEXT} ${STUDIO}` });
  });

  it('says where the rest is when there was no next step', () => {
    expect(format({ findings: mixed })).toMatchObject({ omitted: 10, next: STUDIO });
  });

  it('omits nothing at exactly 20, whatever was dismissed', () => {
    const payload = format({ findings: [...many(20, 'WARNING', 'w'), ...many(4, 'CRITICAL', 'd', { dismissed: true })] });
    expect(payload.findings).toHaveLength(20);
    expect(payload).toMatchObject({ total: 20, omitted: 0, dismissed: 4 });
    expect(payload).not.toHaveProperty('next');
  });
});

/** Where each limited field of one finding ends up in the payload. */
const FIELDS: [string, number, (text: string) => Partial<FindingsView>, (payload: Record<string, any>) => unknown][] = [
  ['title', 160, (title) => ({ findings: [finding({ title })] }), (p) => p.findings[0]?.title],
  ['why', 400, (rationale) => ({ findings: [finding({ rationale })] }), (p) => p.findings[0]?.why],
  ['fix', 300, (suggestion) => ({ findings: [finding({ suggestion })] }), (p) => p.findings[0]?.fix],
  ['file', 300, (file) => ({ findings: [finding({ file })] }), (p) => p.findings[0]?.file],
  ['summary', 600, (summary) => ({ summary }), (p) => p.summary],
  ['head agent', 200, (agent) => ({ head: { ...HEAD, agent } }), (p) => p.agent],
  ['head requested_head_sha', 600, (sha) => ({ head: { ...HEAD, requested_head_sha: sha } }), (p) => p.requested_head_sha],
  ['head finished_at', 600, (at) => ({ head: { ...HEAD, finished_at: at } }), (p) => p.finished_at],
  ['head warning', 600, (warning) => ({ head: { ...HEAD, warning } }), (p) => p.warning],
];
/** A lone surrogate, which only a cut through a pair can produce. */
const LONE_SURROGATE = /\p{Cs}/u;

describe.each(FIELDS)('findingsResult: %s of at most %i code points', (_name, max, place, read) => {
  const result = (text: string) => read(format(place(text))) as string;

  it.each([
    ['Latin', 'a'],
    ['Cyrillic', 'ж'],
    ['surrogate pairs', '\u{1F600}'],
  ])('keeps exactly the limit and cuts one more (%s)', (_alphabet, unit) => {
    expect(result(unit.repeat(max - 1))).toBe(unit.repeat(max - 1));
    expect(result(unit.repeat(max))).toBe(unit.repeat(max));
    expect(result(unit.repeat(max + 1))).toBe(`${unit.repeat(max - 1)}…`);
  });

  it('does not split a surrogate pair at the cut', () => {
    const cut = result(`${'a'.repeat(max - 2)}\u{1F600}bcd`);
    expect(cut).toBe(`${'a'.repeat(max - 2)}\u{1F600}…`);
    expect(LONE_SURROGATE.test(cut)).toBe(false);
  });
});

it('findingsResult: cuts a 100 KB rationale', () => {
  const [item] = shown({ findings: [finding({ rationale: 'Because. '.repeat(12_000) })] });
  expect(item!.why).toBe(limited('Because. '.repeat(12_000), 400));
});

/** Findings that fit the field limits but not, all together, the result. */
const heavy = (count: number, unit: string, over: Partial<FindingRecord> = {}) =>
  Array.from({ length: count }, (_, i) =>
    finding({
      title: `${String(i).padStart(2, '0')} ${unit.repeat(150)}`,
      file: `src/${unit.repeat(40)}.ts`,
      rationale: unit.repeat(400),
      suggestion: unit.repeat(300),
      startLine: i + 1,
      endLine: i + 1,
      ...over,
    }),
  );

/** Whole items from the front are shown, and one more would not have fitted. */
function expectFilled(findings: FindingRecord[], over: Partial<FindingsView> = {}) {
  const payload = format({ findings, next: NEXT, ...over });
  const count = payload.findings.length as number;
  const visible = findings.filter((f) => !f.dismissed);
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(Math.min(visible.length, 20));
  expect(payload).toMatchObject({ total: visible.length, omitted: visible.length - count, next: `${NEXT} ${STUDIO}` });
  const alone = visible.slice(0, count + 1).map((f) => format({ findings: [f] }).findings[0]);
  expect(payload.findings).toStrictEqual(alone.slice(0, count));
  const oneMore = { ...payload, findings: alone, omitted: payload.omitted - 1 };
  expect(bytesOf(oneMore), 'one more finding would have fitted').toBeGreaterThan(MAX_BYTES);
  return payload;
}

describe('findingsResult: at most 16 000 bytes', () => {
  it.each([
    ['Cyrillic', 'ж'],
    ['surrogate pairs', '\u{1F600}'],
    ['characters that JSON escapes', '"'],
    ['control characters', '\u0001'],
  ])('removes whole findings from the end (%s)', (_name, unit) => {
    expectFilled(heavy(20, unit));
  });

  it('counts what the cap and the size removed together', () => {
    const findings = [...heavy(30, 'ж'), ...heavy(3, 'ж', { dismissed: true })];
    expect(expectFilled(findings).dismissed).toBe(3);
  });

  it('keeps the CRITICAL findings', () => {
    const findings = [
      ...heavy(15, 'ж', { severity: 'SUGGESTION' }),
      ...heavy(3, 'ж', { severity: 'CRITICAL', file: 'critical.ts' }),
    ];
    const payload = format({ findings });
    expect(payload.omitted).toBeGreaterThan(0);
    expect(payload.findings.slice(0, 3).map((f: any) => f.severity)).toEqual(['CRITICAL', 'CRITICAL', 'CRITICAL']);
  });

  it('keeps room for a long summary', () => {
    const summary = '\u{1F600}'.repeat(600);
    expect(expectFilled(heavy(20, 'ж'), { summary }).summary).toBe(summary);
  });

  it('leaves out a finding that can never fit instead of cutting the JSON', () => {
    const payload = format({ findings: [finding({ category: 'x'.repeat(20_000) })] });
    expect(payload).toMatchObject({ findings: [], total: 1, omitted: 1, next: STUDIO, note: FINDINGS_NOTE });
  });
});

describe('findingsResult: huge strings in the head', () => {
  it.each([
    ['Cyrillic', 'ж'],
    ['surrogate pairs', '\u{1F600}'],
    ['control characters', '\u0001'],
  ])('stays within 16 000 bytes (%s)', (_name, unit) => {
    // The strings of a head that come from the API.
    const huge = unit.repeat(100_000);
    const head = { ...HEAD, agent: huge, requested_head_sha: huge, finished_at: huge };
    const payload = format({ head, summary: huge, findings: heavy(20, 'ж'), next: NEXT });
    expect(payload).toMatchObject({
      status: 'done',
      run_id: HEAD.run_id,
      agent: limited(huge, 200),
      requested_head_sha: limited(huge, 600),
      finished_at: limited(huge, 600),
      summary: limited(huge, 600),
      total: 20,
    });
    expect(payload.findings.length + payload.omitted).toBe(20);
  });

  it.each([
    ['far beyond the limit', 100_000],
    ['across the limit', 590],
  ])('checks the whole string for a secret before limiting it, with the secret %s', (_name, padding) => {
    const warning = `${'a'.repeat(padding)} ${SECRETS.github.text}`;
    const payload = format({ head: { ...HEAD, warning } });
    expect(payload).toHaveProperty('warning', WITHHELD_TEXT);
    expectNoTrace(payload, SECRETS.github);
  });
});

const TEXT_FIELDS = ['title', 'rationale', 'suggestion', 'file', 'category'] as const;
const withheldItem = (over: Record<string, unknown> = {}) => ({
  severity: 'WARNING',
  category: 'bug',
  file: 'src/a.ts',
  lines: '3-5',
  title: WITHHELD_FINDING_TITLE,
  withheld: true,
  ...over,
});
const expectedFor = (field: (typeof TEXT_FIELDS)[number]) =>
  withheldItem(field === 'file' || field === 'category' ? { [field]: WITHHELD_PATH } : {});

describe('findingsResult: secrets', () => {
  it('uses samples that the detector knows', () => {
    for (const [name, secret] of Object.entries(SECRETS)) expect(containsSecret(`x ${secret.text} y`), name).toBe(true);
  });

  describe.each(TEXT_FIELDS)('in the %s', (field) => {
    it.each(Object.entries(SECRETS))('withholds the finding (%s), with and without detail', (_kind, secret) => {
      for (const detail of [true, false]) {
        const payload = format({
          detail,
          summary: 'A clean summary.',
          findings: [finding({ [field]: `see ${secret.text} here` })],
        });
        expect(payload.findings).toStrictEqual([expectedFor(field)]);
        expect(Object.keys(payload.findings[0])).toEqual(['severity', 'category', 'file', 'lines', 'title', 'withheld']);
        expect(payload).toMatchObject({ summary: null, total: 1, omitted: 0 });
        expectNoTrace(payload, secret);
      }
    });

    it.each([
      ['far beyond every limit', 100_000],
      ['across a limit', 150],
    ])('withholds it when the secret sits %s', (_name, padding) => {
      for (const length of [padding, 290, 390]) {
        const payload = format({ findings: [finding({ [field]: `${'a'.repeat(length)} ${SECRETS.github.text}` })] });
        const item = expectedFor(field);
        expect(payload.findings).toStrictEqual([item]);
        expectNoTrace(payload, SECRETS.github);
      }
    });
  });

  it('keeps the other findings as they are, and limits the file of a withheld one', () => {
    const file = `src/${'d'.repeat(400)}.ts`;
    const items = shown({
      findings: [
        finding({ severity: 'CRITICAL', title: `key ${SECRETS.stripe.text}`, file }),
        finding({ title: 'clean' }),
      ],
    });
    expect(items[0]).toStrictEqual(withheldItem({ severity: 'CRITICAL', file: limited(file, 300) }));
    expect(items[1]).toMatchObject({ title: 'clean', why: 'A reason.', fix: 'A fix.' });
    expect(items[1]).not.toHaveProperty('withheld');
  });

  it('leaks nothing when every free text field holds a different secret', () => {
    const used: Secret[] = Object.values(SECRETS);
    const [a, b, c, d, e, f, g, h] = used as [Secret, Secret, Secret, Secret, Secret, Secret, Secret, Secret];
    const payload = format({
      head: { ...HEAD, agent: `agent ${a.text}`, warning: `warn ${b.text}` },
      summary: `summary ${c.text}`,
      findings: [
        finding({ title: d.text, rationale: e.text, suggestion: f.text, file: g.text, category: h.text }),
        finding({ title: a.text, dismissed: true }),
      ],
    });
    expect(payload).toMatchObject({ agent: WITHHELD_TEXT, warning: WITHHELD_TEXT, summary: null, dismissed: 1 });
    expect(payload.findings).toStrictEqual([withheldItem({ file: WITHHELD_PATH, category: WITHHELD_PATH })]);
    expectNoTrace(payload, ...used);
  });

  it.each([
    ['dismissed', (secret: string) => [finding(), finding({ rationale: secret, dismissed: true })]],
    ['beyond the 20th', (secret: string) => [...many(20, 'CRITICAL', 'c'), finding({ severity: 'SUGGESTION', suggestion: secret })]],
    ['removed for size', (secret: string) => [...heavy(19, 'ж'), finding({ severity: 'SUGGESTION', file: secret })]],
  ])('drops the summary when a finding that is %s holds a secret', (_name, findings) => {
    const payload = format({ summary: 'It quotes the value.', findings: findings(SECRETS.anthropic.text) });
    expect(payload).toHaveProperty('summary', null);
    expectNoTrace(payload, SECRETS.anthropic);
  });

  it.each([
    ['in it', `Remove ${SECRETS.url.text} now.`],
    ['beyond its limit', `${'a'.repeat(2_000)} ${SECRETS.url.text}`],
    ['across its limit', `${'a'.repeat(570)} ${SECRETS.url.text}`],
  ])('drops a summary with a secret %s, and nothing else', (_name, summary) => {
    const payload = format({ summary, findings: [finding()] });
    expect(payload).toHaveProperty('summary', null);
    expect(payload.findings[0]).toMatchObject({ title: 'A title', why: 'A reason.' });
    expectNoTrace(payload, SECRETS.url);
  });

  it('adds no summary where none was given', () => {
    const payload = format({ findings: [finding({ title: SECRETS.aws.text })] });
    expect(payload.findings).toHaveLength(1);
    expect(payload).not.toHaveProperty('summary');
  });

  it.each(['agent', 'run_id', 'requested_head_sha', 'warning', 'finished_at'])('replaces a head %s that holds a secret', (key) => {
    const payload = format({ head: { ...HEAD, [key]: `v ${SECRETS.bearer.text}` } });
    expect(payload).toHaveProperty(key, WITHHELD_TEXT);
    expectNoTrace(payload, SECRETS.bearer);
  });

  it('checks the whole agent name before limiting it', () => {
    const payload = format({ head: { ...HEAD, agent: `${'n'.repeat(500)} ${SECRETS.github.text}` } });
    expect(payload).toHaveProperty('agent', WITHHELD_TEXT);
  });
});

describe('findingsResult: the six recorded findings of kind secret_leak', () => {
  it('keep their text', () => {
    const findings = recordedFindings.map((r, i) =>
      finding({
        title: r.title,
        file: r.file,
        rationale: r.rationale,
        suggestion: r.suggestion,
        category: 'test',
        confidence: 1 - i / 10,
      }),
    );
    const items = shown({ summary: 'Tests are missing.', findings });
    expect(items.map((f) => [f.title, f.why, f.fix])).toEqual(
      recordedFindings.map((r) => [r.title, limited(r.rationale, 400), limited(r.suggestion, 300)]),
    );
    for (const item of items) expect(item).not.toHaveProperty('withheld');
    expect(format({ summary: 'Tests are missing.', findings })).toHaveProperty('summary', 'Tests are missing.');
  });
});
