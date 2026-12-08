/* Text helpers shared by the PR Brief components (PrBriefBlock, RiskAreasList, ReviewFocusList). */

/** Default length at which a path is shortened in the brief. */
export const SHORT_PATH_MAX = 48;

/** Shortens text longer than `max` characters in the middle with `…`, keeping its start and end.
    Counts code points, so a surrogate pair is never split. Show the full text in `title`. */
export function shortenMiddle(text: string, max = SHORT_PATH_MAX): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const keep = Math.max(max - 1, 2);
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}
