/**
 * Project context discovery rules (spec AC-2, AC-3): which repository paths
 * count as project context documents.
 *
 * Patterns are globs over repository-relative paths with `/` separators:
 * - `**` as a whole path segment matches zero or more segments (`**` at the
 *   end matches everything below);
 * - `*` matches any run of characters within one segment;
 * - `?` matches one character within one segment;
 * - `{a,b}` matches one of the comma-separated alternatives (no nesting).
 * Every other character, regex metacharacters and `\` included, is literal.
 * Matching is case-sensitive, as Git paths are.
 */

export type CompiledPatterns = readonly RegExp[];

export class InvalidProjectContextPatternError extends Error {
  constructor(
    readonly pattern: string,
    reason: string,
  ) {
    super(`Invalid project context pattern '${pattern}': ${reason}`);
    this.name = 'InvalidProjectContextPatternError';
  }
}

/** Patterns used when the server setting is empty or unset (AC-3). */
export const DEFAULT_PROJECT_CONTEXT_PATTERNS: readonly string[] = Object.freeze([
  '**/{specs,docs,insights}/**/*.md',
  '**/INSIGHTS.md',
]);

/**
 * Read the pattern setting: globs separated by whitespace, because a glob may
 * contain commas. Empty or unset gives the defaults. Throws
 * `InvalidProjectContextPatternError` for the first invalid glob.
 */
export function parsePatterns(raw: string | undefined): string[] {
  const patterns = (raw ?? '').split(/\s+/).filter((pattern) => pattern.length > 0);
  if (patterns.length === 0) return [...DEFAULT_PROJECT_CONTEXT_PATTERNS];
  compilePatterns(patterns);
  return patterns;
}

const REGEX_META = /[.*+?^${}()|[\]\\/]/;

function compilePattern(pattern: string): RegExp {
  const invalid = (reason: string) => new InvalidProjectContextPatternError(pattern, reason);
  if (pattern.length === 0) throw invalid('the pattern is empty');
  if (pattern.includes('\0')) throw invalid('the pattern contains a NUL character');
  if (pattern.startsWith('/')) throw invalid('the pattern must be relative to the repository root');

  let source = '';
  let inBraces = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '*' && pattern[i + 1] === '*') {
      if (inBraces) throw invalid('"**" cannot appear inside braces');
      const next = pattern[i + 2];
      const startsSegment = i === 0 || pattern[i - 1] === '/';
      if (!startsSegment || (next !== undefined && next !== '/')) {
        throw invalid('"**" must be a whole path segment');
      }
      if (next === '/') {
        source += '(?:[^/]+/)*';
        i += 2;
      } else {
        source += '.+';
        i += 1;
      }
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '{') {
      if (inBraces) throw invalid('braces cannot be nested');
      inBraces = true;
      source += '(?:';
    } else if (char === '}') {
      if (!inBraces) throw invalid('"}" has no matching "{"');
      inBraces = false;
      source += ')';
    } else if (char === ',' && inBraces) {
      source += '|';
    } else {
      source += REGEX_META.test(char) ? `\\${char}` : char;
    }
  }
  if (inBraces) throw invalid('"{" has no matching "}"');
  return new RegExp(`^${source}$`);
}

/** Compile globs to anchored regular expressions. Throws `InvalidProjectContextPatternError`. */
export function compilePatterns(patterns: readonly string[]): CompiledPatterns {
  return patterns.map(compilePattern);
}

/**
 * True for a Markdown file whose path matches one of the patterns and has no
 * folder whose name starts with `.` and no `node_modules` folder (AC-2).
 */
export function isProjectContextPath(path: string, compiled: CompiledPatterns): boolean {
  if (!/\.md$/i.test(path)) return false;
  const folders = path.split('/').slice(0, -1);
  if (folders.some((folder) => folder.startsWith('.') || folder === 'node_modules')) return false;
  return compiled.some((pattern) => pattern.test(path));
}
