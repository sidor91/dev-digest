/** Longest path shown whole; a longer one is shortened in the middle to this many characters. */
export const MAX_PATH_CHARS = 56;
/** First-task text is cut to this many characters (AC-49). */
export const MAX_TASK_CHARS = 200;

const ELLIPSIS = "…";

/** Shortens a long path in the middle so the folder start and the file name both stay visible. */
export function shortenPath(path: string): string {
  if (path.length <= MAX_PATH_CHARS) return path;
  const keep = MAX_PATH_CHARS - ELLIPSIS.length;
  const tail = Math.ceil(keep * 0.6);
  return `${path.slice(0, keep - tail)}${ELLIPSIS}${path.slice(path.length - tail)}`;
}

/** Cuts text to at most `MAX_TASK_CHARS` code points; the cut ends with an ellipsis that counts in the limit. */
export function truncateText(text: string): string {
  const chars = Array.from(text);
  if (chars.length <= MAX_TASK_CHARS) return text;
  return `${chars.slice(0, MAX_TASK_CHARS - ELLIPSIS.length).join("")}${ELLIPSIS}`;
}
