/**
 * The part of a raw unified diff that belongs to one file path, exactly as it
 * appears there, or null when no file has that path.
 *
 * A section starts at a `diff --git` line and runs up to the next one; a diff
 * without such headers is one section. A section's path is the one the diff
 * parser (`parseUnifiedDiff`) gives the file: its `+++` path without `b/`, so
 * a renamed file is found by its new path and a deleted file (`+++ /dev/null`)
 * is not found. Paths match exactly, unlike `sliceDiff` in reviewer-core,
 * which matches by substring and falls back to the whole diff.
 */
export function sliceFileDiff(raw: string, path: string): string | null {
  for (const lines of sections(raw.split('\n'))) {
    if (sectionPath(lines) === path) return lines.join('\n');
  }
  return null;
}

function sections(lines: string[]): string[][] {
  const result: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith('diff --git') && current.length > 0) {
      result.push(current);
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) result.push(current);
  return result;
}

/** The section's new path as the diff parser reads it, or null for a deleted file or no `+++` line. */
function sectionPath(lines: string[]): string | null {
  const header = lines.find((line) => line.startsWith('+++ '));
  if (header === undefined) return null;
  const path = header.slice(4).replace(/^b\//, '').trim();
  return path === '/dev/null' || path === '' ? null : path;
}
