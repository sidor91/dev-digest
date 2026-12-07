/**
 * Path rules of the onboarding tour. Pure string checks on repository-relative
 * paths with `/` separators, as the index stores them.
 */

/** Folders whose files are test code wherever they appear (decision 4, Q3 (a)). */
const TEST_FOLDERS = new Set(['test', 'tests', '__tests__', '__mocks__', '__fixtures__']);

/** Folders whose files are migrations or fixtures wherever they appear (AC-29). */
const MIGRATION_OR_FIXTURE_FOLDERS = new Set(['migrations', 'fixtures']);

/** File stems that name an entry point (AC-31). */
const ENTRY_STEMS = new Set(['app', 'server', 'main', 'index']);

/**
 * A test file: its name contains `.test.` or `.spec.`, or one of its folders
 * is `test`, `tests`, `__tests__`, `__mocks__`, or `__fixtures__`, or its
 * top-level folder is `e2e`. Case-sensitive, as the folder names are written.
 * Local to onboarding on purpose: repo-intel's junk filter misses a root-level
 * `test/` folder and the smart-diff rule belongs to another module.
 */
export function isTestPath(path: string): boolean {
  const parts = path.split('/');
  const name = parts[parts.length - 1] ?? '';
  if (name.includes('.test.') || name.includes('.spec.')) return true;
  const folders = parts.slice(0, -1);
  if (folders[0] === 'e2e') return true;
  return folders.some((folder) => TEST_FOLDERS.has(folder));
}

/**
 * A migration or fixture file: one of its folders, at any depth, is
 * `migrations` or `fixtures`. Case-sensitive. repo-intel's junk filter only
 * matches `/migrations/` after another folder and has no `fixtures/` rule, so
 * root-level `migrations/` and any plain `fixtures/` folder pass it. Kept apart
 * from `isTestPath` on purpose: AC-29 excludes these from Critical paths (and
 * so from the rank rule, AC-33), while the name and endpoint entry rules
 * (AC-31, AC-32) and the TODO scan (AC-47) exclude only test files.
 */
export function isMigrationOrFixturePath(path: string): boolean {
  return path.split('/').slice(0, -1).some((folder) => MIGRATION_OR_FIXTURE_FOLDERS.has(folder));
}

/**
 * The file is named `app`, `server`, `main`, or `index` with one extension,
 * such as `src/index.ts`. `app.module.ts` and `index.d.ts` do not match, and
 * the match is case-sensitive.
 */
export function isEntryName(path: string): boolean {
  return ENTRY_STEMS.has(fileStem(path));
}

/** How many folders the path has: `a/b/c.ts` → 2, `c.ts` → 0. */
export function folderDepth(path: string): number {
  return path.split('/').length - 1;
}

/** The file name starts with `styles.` or `constants.` (AC-29). */
export function isStylesOrConstants(path: string): boolean {
  const name = baseName(path);
  return name.startsWith('styles.') || name.startsWith('constants.');
}

function baseName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** The file name without its last extension: `src/index.ts` → `index`. */
function fileStem(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? name : name.slice(0, dot);
}
