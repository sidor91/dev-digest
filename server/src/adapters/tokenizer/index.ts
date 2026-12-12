/**
 * Token estimates for prompt tracing, the repo-map budget and project context
 * documents.
 *
 * The repo-map renderer (pipeline/repo-map.ts) binary-searches the largest set
 * of symbols that fits a token budget; that loop calls `count()` ≤ ~13 times.
 *
 * Default impl: js-tiktoken `cl100k_base` (pure-JS, no natives). The encoder is
 * lazy-initialised (loading the BPE ranks is the heavy part) and any failure
 * falls back to the `ceil(chars / 4)` heuristic — the renderer must never throw.
 *
 * js-tiktoken's byte-pair merge is quadratic (or worse) in the length of one
 * pre-token, and project documents come from an untrusted PR head. A 20,000
 * letter run took 18 s. `count()` therefore encodes bounded slices (see
 * `tokenSlices`) and sums them, which keeps the work linear in the text length.
 * `countUpTo()` stops once a budget is passed, so a large document that cannot
 * fit a limit costs about as much as the limit, not its own length.
 *
 * Runs in-process. Swappable in tests via a
 * mock counter (ContainerOverrides.tokenizer).
 */
import { getEncoding, type Tiktoken } from 'js-tiktoken';

export interface Tokenizer {
  count(text: string): number;
  /**
   * Token count of `text` when it is at most `max`, or null once the count
   * passes `max`. Encoding stops there, so the cost follows `max`, not the
   * text length. Optional: the exported `countUpTo` function falls back to a
   * full `count` without it.
   */
  countUpTo?(text: string, max: number): number | null;
}

/**
 * Token count of `text` when it is at most `max`, or null when it is larger.
 * Uses the tokenizer's own budgeted count when it has one.
 */
export function countUpTo(tokenizer: Tokenizer, text: string, max: number): number | null {
  if (tokenizer.countUpTo) return tokenizer.countUpTo(text, max);
  const tokens = tokenizer.count(text);
  return tokens <= max ? tokens : null;
}

const within = (tokens: number, max: number) => (tokens <= max ? tokens : null);

/** Heuristic fallback used before/instead of a real encoder. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Longest run of one character class, in UTF-8 bytes, encoded without a cut.
 * The merge cost of one run grows with the square of its length, so this
 * bounds the cost per character. Ordinary words, identifiers and indentation
 * stay below it.
 */
const MAX_RUN_BYTES = 32;

/** Longest slice, in UTF-16 code units, passed to one `encode` call. */
const MAX_SLICE = 4096;

/** Character classes of the cl100k pre-tokenizer pattern. */
const CharClass = { None: 0, Space: 1, Letter: 2, Digit: 3, Other: 4 } as const;
type CharClass = (typeof CharClass)[keyof typeof CharClass];

const SPACE = /\s/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;

function classOf(text: string, i: number, code: number): CharClass {
  if (code < 0x80) {
    if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) return CharClass.Space;
    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) return CharClass.Letter;
    if (code >= 0x30 && code <= 0x39) return CharClass.Digit;
    return CharClass.Other;
  }
  const char = String.fromCodePoint(text.codePointAt(i)!);
  if (SPACE.test(char)) return CharClass.Space;
  if (LETTER.test(char)) return CharClass.Letter;
  if (DIGIT.test(char)) return CharClass.Digit;
  return CharClass.Other;
}

/** UTF-8 bytes of one UTF-16 code unit; a surrogate pair counts 2 + 2. */
function utf8Bytes(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800 || (code >= 0xd800 && code <= 0xdfff)) return 2;
  return 3;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
const isNewline = (code: number) => code === 0x0a || code === 0x0d;

/**
 * Split `text` into slices whose token counts add up to the count of the whole
 * text for ordinary input.
 *
 * A slice ends where the cl100k pattern also ends a pre-token and the next one
 * starts fresh:
 * - before a whitespace character other than CR or LF that follows a
 *   non-space character;
 * - after CR or LF, before a non-space character.
 * The pattern has no look-behind, so these cuts give the same pieces as the
 * whole text.
 *
 * Two hard cuts bound the work and may change the count by a token or so:
 * - a run of letters, punctuation or whitespace longer than `MAX_RUN_BYTES` is
 *   cut where it reaches the limit (digits pre-tokenize in groups of three);
 * - a slice that reaches `MAX_SLICE` with no safe cut is cut there.
 * Cuts never split a surrogate pair.
 */
export function* tokenSlices(text: string): Generator<string> {
  let start = 0;
  let safeCut = -1;
  let runClass: CharClass = CharClass.None;
  let runBytes = 0;
  let prevCode = -1;
  let prevClass: CharClass = CharClass.None;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isLowSurrogate(code)) {
      // The high surrogate already classified this character.
      runBytes += 2;
      prevCode = code;
      continue;
    }
    const cls = classOf(text, i, code);
    if (i > start) {
      const startsAfterBreak = cls === CharClass.Space
        ? !isNewline(code) && prevClass !== CharClass.Space
        : isNewline(prevCode);
      if (startsAfterBreak) safeCut = i;
    }
    if (cls !== runClass) {
      runClass = cls;
      runBytes = 0;
    }
    const bytes = utf8Bytes(code);
    let cut = -1;
    if (cls !== CharClass.Digit && runBytes > 0 && runBytes + bytes > MAX_RUN_BYTES) {
      cut = i;
      runBytes = 0;
    } else if (i - start >= MAX_SLICE) {
      cut = safeCut > start ? safeCut : i;
    }
    if (cut > start) {
      yield text.slice(start, cut);
      start = cut;
      safeCut = -1;
    }
    runBytes += bytes;
    prevCode = code;
    prevClass = cls;
  }
  if (start < text.length) yield text.slice(start);
}

export class TiktokenTokenizer implements Tokenizer {
  private enc?: Tiktoken;
  private broken = false;

  count(text: string): number {
    return this.countUpTo(text, Infinity) ?? 0;
  }

  /**
   * Encodes slice by slice and stops once the total passes `max`. Every slice
   * gives at least one token, so at most `max + 1` slices are encoded.
   */
  countUpTo(text: string, max: number): number | null {
    const enc = this.encoder();
    if (!enc) return within(approxTokens(text), max);
    try {
      let tokens = 0;
      for (const slice of tokenSlices(text)) {
        // Empty allowed and disallowed sets: special-token text such as
        // `<|endoftext|>` in a document is counted as ordinary text. The
        // default throws on it.
        tokens += enc.encode(slice, [], []).length;
        if (tokens > max) return null;
      }
      return tokens;
    } catch {
      // An encode failure concerns this text only; later counts still use BPE.
      return within(approxTokens(text), max);
    }
  }

  private encoder(): Tiktoken | undefined {
    if (this.broken) return undefined;
    try {
      this.enc ??= getEncoding('cl100k_base');
      return this.enc;
    } catch {
      // BPE load failed once — don't retry per call; stick to the heuristic.
      this.broken = true;
      return undefined;
    }
  }
}
