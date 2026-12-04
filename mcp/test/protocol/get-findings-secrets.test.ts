/**
 * Which review text `get_findings` withholds and which it keeps. Expected values
 * come from plan section 5 (secrets) and criteria C18 and C20.
 */
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi } from '../fake-api.js';
import { ARGS, findingRow, historyFake, reviewRow, runRow } from '../fixtures/history.js';
import { recordedFindings } from '../fixtures/recorded-findings.js';
import { call, closeSessions, connect, ERAS } from '../support/protocol.js';
import { expectNoTrace, limited, payloadOf } from '../support/results.js';
import { SECRETS } from '../support/secrets.js';

const WITHHELD_TITLE = 'Possible secret. Open this finding in DevDigest Studio.';
const WITHHELD_TEXT = 'Withheld: possible secret. Open DevDigest Studio.';

let log: MockInstance<typeof console.error>;
const fakes: FakeApi[] = [];
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

describe.each(ERAS)('get_findings and secrets over the %s protocol', (era) => {
  async function ask(review: Record<string, unknown>, run = runRow()) {
    const fake = historyFake({ runs: [run], reviews: [reviewRow(review)] });
    fakes.push(await fake.start());
    return call(await connect(era, createServerFactory({ apiUrl: fake.url })), 'get_findings', { ...ARGS });
  }
  /** Nothing of any secret in the result or on stderr. */
  function expectClean(result: unknown): void {
    const written = log.mock.calls.map((args) => format(...args)).join('\n');
    expectNoTrace(`${JSON.stringify(result)}\n${written}`, ...Object.values(SECRETS));
  }

  it('withholds every finding that holds a secret in any field, and the summary with them', async () => {
    // Descending confidence keeps the findings in this order.
    const findings = [
      { title: `Token ${SECRETS.github.text}` },
      { rationale: SECRETS.anthropic.text },
      { suggestion: SECRETS.aws.text },
      { file: `src/${SECRETS.stripe.text}.ts` },
      { category: SECRETS.bearer.text },
      // The secret crosses the 400 character limit of `why`.
      { rationale: `${'a '.repeat(190)}${SECRETS.url.text}` },
      {},
    ].map((over, i) => findingRow({ ...over, confidence: 0.9 - i / 100 }));
    const result = await ask({
      summary: 'A clean summary of a review that quotes secrets.',
      findings: [...findings, findingRow({ rationale: SECRETS.assignment.text, dismissed_at: '2026-11-30T12:00:00.000Z' })],
    });
    const hidden = {
      severity: 'CRITICAL', category: 'security', file: 'src/config.ts', lines: '12-14',
      title: WITHHELD_TITLE, withheld: true,
    };
    const payload = payloadOf(result);
    expect(payload.summary).toBeNull();
    expect(payload.findings).toStrictEqual([
      hidden,
      hidden,
      hidden,
      { ...hidden, file: '[withheld]' },
      { ...hidden, category: '[withheld]' },
      hidden,
      {
        severity: 'CRITICAL', category: 'security', file: 'src/config.ts', lines: '12-14', title: 'Hardcoded key',
        why: 'The key is committed.', fix: 'Read it from the environment.',
      },
    ]);
    expect(payload.dismissed).toBe(1);
    expectClean(result);
  });

  it('withholds a summary that holds a secret, and an agent name that does', async () => {
    const result = await ask({ summary: `See ${SECRETS.pem.text}`, agent_name: SECRETS.github.text, findings: [] });
    expect(payloadOf(result)).toMatchObject({ summary: null, agent: WITHHELD_TEXT });
    expectClean(result);
  });

  it('withholds an agent name taken from the run', async () => {
    const result = await ask({ agent_name: null, findings: [] }, runRow({ agent_name: SECRETS.aws.text }));
    expect(payloadOf(result)).toMatchObject({ agent: WITHHELD_TEXT });
    expectClean(result);
  });

  it('keeps the text of the recorded findings, although their kind is secret_leak', async () => {
    const findings = recordedFindings.map((recorded, i) => findingRow({ ...recorded, confidence: 0.9 - i / 100 }));
    const payload = payloadOf(await ask({ summary: 'Tests miss the boundary.', findings }));
    expect(payload.summary).toBe('Tests miss the boundary.');
    expect(payload.findings).toHaveLength(recordedFindings.length);
    for (const [i, recorded] of recordedFindings.entries()) {
      expect(payload.findings[i]).toMatchObject({
        file: recorded.file,
        title: limited(recorded.title, 160),
        why: limited(recorded.rationale, 400),
        fix: limited(recorded.suggestion, 300),
      });
      expect(payload.findings[i]).not.toHaveProperty('withheld');
      expect(payload.findings[i]).not.toHaveProperty('kind');
    }
  });
});
