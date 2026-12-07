const ABBREVIATIONS = /\b(e\.g|i\.e|etc|vs|cf|approx)\./gi;

/**
 * Counts sentences. A sentence ends at `.`, `!` or `?` followed by whitespace and
 * a capital letter, quote or backtick, or by the end of the text. A dot inside a
 * token (`owner/name`, `v1.2`, `a.b`) and common abbreviations do not end one.
 */
export function countSentences(text: string): number {
  const trimmed = text.replace(ABBREVIATIONS, (m) => m.replace(/\./g, '')).trim();
  if (trimmed === '') return 0;
  const ends = trimmed.match(/[.!?]+(?=\s+[A-Z`"'(]|\s*$)/g)?.length ?? 0;
  return /[.!?]\s*$/.test(trimmed) ? ends : ends + 1;
}
