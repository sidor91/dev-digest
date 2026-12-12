import { describe, it, expect } from 'vitest';
import { getEncoding } from 'js-tiktoken';
import { TiktokenTokenizer } from '../src/adapters/tokenizer/index.js';

/**
 * The tokenizer counts attached project documents read from a PR head, which an
 * attacker controls. js-tiktoken's byte-pair merge is quadratic in the length
 * of one pre-token, so one long run without a break used to block the API
 * process for minutes. These tests pin a linear bound and the exact counts for
 * ordinary text.
 */

/** Deterministic pseudo-random text of one character class. */
function run(length: number, alphabet: string, seed = 7): string {
  let state = seed;
  let out = '';
  for (let i = 0; i < length; i++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out += alphabet[state % alphabet.length];
  }
  return out;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function elapsedMs(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

/** Ordinary Markdown, code and prose in several scripts, about 60 KB. */
function ordinaryCorpus(): string {
  const parts: string[] = [];
  for (let i = 0; i < 120; i++) {
    parts.push(
      `## Section ${i}: Project context rules\r\n`,
      `The reviewer doesn't guess; it's told what the repository's rules are (rule ${i * 37}, v${i}.2.10).\n`,
      'Judge the diff against these rules, and name the document path in any finding that relies on one.\n\n',
      '- Item one: use `listFilesAt(repo, sha)` before `readFilesAt`.\n',
      '- Item two: 3.14159 and 1,000,000 tokens; e-mail t@example.com; URL https://example.com/docs/a_b-c.md?x=1#top\n\n',
      '| Name | Tokens | Status |\n|------|--------|--------|\n| spec.md | 1200 | included |\n\n',
      '```ts\nexport function count(text: string): number {\n    if (!text) return 0;\n\t\treturn text.length / 4;\n}\n```\n\n',
      'Правила проекта описаны в документах репозитория. Ревьюер сверяет изменения с ними.\n',
      '项目规则 在 文档 中。 Émile’s café — naïve façade… “quoted” 🙂 👍🏽 ✅\n',
      '   \n\n\n    indented line after blank lines\n',
    );
  }
  return parts.join('');
}

describe('TiktokenTokenizer', () => {
  const reference = getEncoding('cl100k_base');
  const exact = (text: string) => reference.encode(text).length;

  it('counts a long run without a break in linear time', () => {
    const tokenizer = new TiktokenTokenizer();
    tokenizer.count('warm up the encoder');

    // The small rung fails fast on a quadratic counter instead of hanging the suite.
    const cases: Array<[label: string, text: string, budgetMs: number]> = [
      ['10,000 letters', run(10_000, LETTERS), 1_000],
      ['200,000 letters', run(200_000, LETTERS), 2_000],
      ['200,000 punctuation characters', run(200_000, '!#$%&*+-./:;<=>?@^_|~'), 2_000],
      ['200,000 whitespace characters', run(200_000, ' \t\n'), 2_000],
    ];
    for (const [label, text, budgetMs] of cases) {
      let tokens = 0;
      const ms = elapsedMs(() => { tokens = tokenizer.count(text); });
      expect(ms, `${label} took ${Math.round(ms)} ms`).toBeLessThan(budgetMs);
      expect(tokens).toBeGreaterThan(0);
    }
  }, 120_000);

  it('gives the exact cl100k count for small and ordinary text', () => {
    const tokenizer = new TiktokenTokenizer();
    const samples = [
      '', ' ', '\n', '\r\n', 'hello world', "don't stop", '  leading and trailing  ', 'a.b(c);d=e+f',
      '🙂 emoji', 'Привет, мир', '中文文本', '1234567', `${'word '.repeat(2_000)}`,
      ordinaryCorpus(),
    ];
    for (const text of samples) {
      expect({ length: text.length, tokens: tokenizer.count(text) })
        .toEqual({ length: text.length, tokens: exact(text) });
    }
  });

  it('counts special-token text as ordinary text and keeps counting exactly afterwards', () => {
    const tokenizer = new TiktokenTokenizer();
    const plain = 'hello world foo bar';
    const before = tokenizer.count(plain);

    // "rule", " <|", "endo", "ft", "ext", "|", ">", " here" — no special token ID.
    expect(tokenizer.count('rule <|endoftext|> here')).toBe(8);
    expect(tokenizer.count('<|endoftext|><|fim_prefix|>')).toBe(13);
    expect(tokenizer.count(plain)).toBe(before);
    expect(before).toBe(exact(plain));
  });

  it('countUpTo returns the full count within the budget and null once the count passes it', () => {
    const tokenizer = new TiktokenTokenizer();
    const text = ordinaryCorpus();
    const full = tokenizer.count(text);

    expect(tokenizer.countUpTo(text, full)).toBe(full);
    expect(tokenizer.countUpTo(text, full - 1)).toBeNull();
    expect(tokenizer.countUpTo('', 0)).toBe(0);
  });

  it('stays close to the exact count when it has to cut a long run', () => {
    const tokenizer = new TiktokenTokenizer();
    const table = `| Name | Status |\n|${'-'.repeat(120)}|${'-'.repeat(80)}|\n| a | b |\n\n`;
    const document = `${table}${ordinaryCorpus()}${table}`;
    const letters = run(2_000, LETTERS);
    const relativeError = (text: string) => Math.abs(tokenizer.count(text) - exact(text)) / exact(text);

    expect(relativeError(document)).toBeLessThan(0.001);
    expect(relativeError(letters)).toBeLessThan(0.03);
  });
});
