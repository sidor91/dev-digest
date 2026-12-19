import { describe, it, expect } from 'vitest';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { readResultArtifact } from '../src/modules/ci/infrastructure/artifact-reader.js';

/**
 * The `devdigest-result` artifact is written inside a job that runs pull
 * request code, so every case here is hostile input (spec "Untrusted inputs",
 * AC-38, AC-39). Commit, repository and fork checks need GitHub data and are
 * tested with the collector (plan T7).
 */

const SHA = 'a'.repeat(40);
const result = {
  findings_count: 3,
  critical: 1,
  warning: 1,
  suggestion: 1,
  cost_usd: 0.0123,
  duration_ms: 4200,
  agent: 'Security Reviewer',
  version: '7',
  pr_number: 12,
};
const meta = { commit_sha: SHA, repository: 'acme/shop', pr_number: 12 };

type Entries = Record<string, string | Uint8Array>;
const json = (value: unknown) => JSON.stringify(value);
const zip = (entries: Entries): Uint8Array => {
  const zippable: Zippable = {};
  for (const [name, body] of Object.entries(entries)) zippable[name] = typeof body === 'string' ? strToU8(body) : body;
  return zipSync(zippable);
};
const valid: Entries = { 'devdigest-result.json': json(result), 'devdigest-run.json': json(meta) };
const rejection = (entries: Entries) => {
  const read = readResultArtifact(zip(entries));
  return read.ok ? 'accepted' : read.code;
};

describe('readResultArtifact (AC-38, AC-39)', () => {
  it('accepts a valid artifact and returns the parsed result and run metadata', () => {
    expect(readResultArtifact(zip(valid))).toEqual({ ok: true, result, meta });
  });

  it('accepts an artifact of exactly 256 KB uncompressed and refuses one byte more', () => {
    const limit = 256 * 1024;
    const base = json(result).length + json(meta).length;
    const padded = (extra: number) => `${json(result)}${' '.repeat(limit - base + extra)}`;

    expect(rejection({ ...valid, 'devdigest-result.json': padded(0) })).toBe('accepted');
    expect(rejection({ ...valid, 'devdigest-result.json': padded(1) })).toBe('too_large');
  });

  it('refuses an archive over 256 KB uncompressed even when the extra bytes are in another entry', () => {
    expect(rejection({ ...valid, 'notes.txt': 'x'.repeat(257 * 1024) })).toBe('too_large');
  });

  it('refuses more than 64 entries, and names extra files below that', () => {
    const extras = (n: number): Entries =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`extra-${i}.txt`, 'x']));

    expect(rejection({ ...valid, ...extras(63) })).toBe('too_many_entries');
    expect(rejection({ ...valid, ...extras(62) })).toBe('unexpected_entry');
  });

  it.each([
    ['../devdigest-result.json'],
    ['/etc/devdigest-result.json'],
    ['C:/devdigest-result.json'],
    ['dir\\..\\devdigest-result.json'],
    ['./devdigest-result.json'],
  ])('refuses the unsafe entry path %s', (name) => {
    expect(rejection({ ...valid, [name]: json(result) })).toBe('unsafe_path');
  });

  it('refuses the result file in a sub-folder', () => {
    expect(rejection({ 'out/devdigest-result.json': json(result), 'devdigest-run.json': json(meta) })).toBe(
      'unexpected_entry',
    );
  });

  it.each([
    ['devdigest-result.json', { 'devdigest-run.json': json(meta) }],
    ['devdigest-run.json', { 'devdigest-result.json': json(result) }],
  ])('refuses an artifact without %s and names the file', (file, entries) => {
    const read = readResultArtifact(zip(entries));
    expect(read).toMatchObject({ ok: false, code: 'missing_file' });
    expect(read.ok ? '' : read.reason).toContain(file);
  });

  it('refuses an empty archive and bytes that are not a zip archive', () => {
    expect(rejection({})).toBe('missing_file');
    expect(readResultArtifact(strToU8('not a zip at all'))).toMatchObject({ ok: false, code: 'invalid_archive' });
    expect(readResultArtifact(new Uint8Array())).toMatchObject({ ok: false, code: 'invalid_archive' });
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['a truncated document', '{"findings_count": 1'],
    ['bytes that are not UTF-8', new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])],
  ])('refuses %s', (_label, body) => {
    expect(rejection({ ...valid, 'devdigest-result.json': body })).toBe('invalid_json');
  });

  it.each([
    ['a missing findings count', { ...result, findings_count: undefined }],
    ['a count that is not an integer', { ...result, critical: 1.5 }],
    ['a list instead of an object', [result]],
  ])('refuses a result with %s', (_label, value) => {
    expect(rejection({ ...valid, 'devdigest-result.json': json(value) })).toBe('invalid_result');
  });

  it.each([
    ['an infinite cost (1e999)', '{"findings_count":0,"cost_usd":1e999,"agent":"A"}'],
    ['a negative cost', json({ ...result, cost_usd: -0.5 })],
    ['a negative count', json({ ...result, critical: -1 })],
    ['a count above int32', json({ ...result, findings_count: 2 ** 31 })],
    ['a pull request number above int32', json({ ...result, pr_number: 2 ** 31 })],
  ])('refuses a result with %s', (_label, body) => {
    const read = readResultArtifact(zip({ ...valid, 'devdigest-result.json': body }));
    expect(read).toMatchObject({ ok: false, code: 'invalid_result' });
    expect(read.ok ? '' : read.reason).not.toMatch(/1e999|-0\.5|2147483648/);
  });

  it.each([
    ['an upper-case commit SHA', { ...meta, commit_sha: 'A'.repeat(40) }],
    ['a short commit SHA', { ...meta, commit_sha: 'a'.repeat(39) }],
    ['a repository without owner', { ...meta, repository: 'shop' }],
    ['a pull request number of zero', { ...meta, pr_number: 0 }],
    ['a pull request number above int32', { ...meta, pr_number: 2 ** 31 }],
    ['an extra key', { ...meta, branch: 'main' }],
  ])('refuses run metadata with %s', (_label, value) => {
    expect(rejection({ ...valid, 'devdigest-run.json': json(value) })).toBe('invalid_run_meta');
  });

  it.each([
    ['an OpenRouter key as the agent name', { 'devdigest-result.json': json({ ...result, agent: `sk-or-v1-${'0'.repeat(64)}` }) }],
    ['a GitHub token in an extra field', { 'devdigest-result.json': json({ ...result, extra: { t: `ghp_${'A'.repeat(36)}` } }) }],
    ['a token-named field in the run metadata', { 'devdigest-run.json': json({ ...meta, token: 'abcdefghijklmnopqrstuvwxyz0123' }) }],
    ['a JSON-escaped OpenRouter key', { 'devdigest-result.json': `{"findings_count":0,"cost_usd":null,"agent":"\\u0073k-or-v1-${'1'.repeat(40)}"}` }],
  ])('refuses %s as a secret-shaped value, without quoting it', (_label, entries) => {
    const read = readResultArtifact(zip({ ...valid, ...entries }));
    expect(read).toMatchObject({ ok: false, code: 'secret_value' });
    expect(read.ok ? '' : read.reason).not.toMatch(/sk-or|ghp_|abcdefghij/);
  });

  it('refuses an entry whose data inflates past its declared size', () => {
    const big = `${json(result)}${' '.repeat(300 * 1024)}`;
    const bytes = zip({ ...valid, 'devdigest-result.json': big });
    lieAboutSize(bytes, 'devdigest-result.json', 1024);

    const read = readResultArtifact(bytes);
    expect(read.ok).toBe(false);
  });

  it('gives a reason that names no value from the artifact', () => {
    const read = readResultArtifact(zip({ ...valid, 'devdigest-result.json': json({ ...result, findings_count: 'DROP TABLE' }) }));
    expect(read.ok ? '' : read.reason).not.toContain('DROP TABLE');
  });
});

/** Overwrite the uncompressed size of `name` in its local and central headers. */
function lieAboutSize(bytes: Uint8Array, name: string, size: number): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const encoded = strToU8(name);
  const nameAt = (at: number, length: number) =>
    length === encoded.length && encoded.every((b, i) => bytes[at + i] === b);
  for (let at = 0; at + 46 < bytes.length; at += 1) {
    const signature = view.getUint32(at, true);
    if (signature === 0x04034b50 && nameAt(at + 30, view.getUint16(at + 26, true))) view.setUint32(at + 22, size, true);
    if (signature === 0x02014b50 && nameAt(at + 46, view.getUint16(at + 28, true))) view.setUint32(at + 24, size, true);
  }
}
