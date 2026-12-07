/** Pure helpers for Project Context rows (shared by the page and the editor Context tabs). */

const ELLIPSIS = "…";

/**
 * Shortens `text` to at most `max` characters by replacing its middle with an
 * ellipsis, so both the start and the file-specific end of a path stay readable.
 */
export function truncateMiddle(text: string, max: number): string {
  if (max < 3 || text.length <= max) return text;
  const keep = max - ELLIPSIS.length;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${text.slice(0, head)}${ELLIPSIS}${text.slice(text.length - tail)}`;
}
