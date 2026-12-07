import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitClient, RepoRef } from '@devdigest/shared/adapters';
import { PULL_HEAD_FETCH_TIMEOUT_MS } from '../../../adapters/git/simple-git.js';
import { countUpTo, tokenSlices, type Tokenizer } from '../../../adapters/tokenizer/index.js';
import { MAX_CHECKOUT_FILE_BYTES } from '../../../platform/contained-read.js';
import type { ReadProjectDocuments } from '../application/project-context.js';
import type { ProjectDocumentRead, ProjectDocumentVersion } from '../domain/project-context.js';

export type ProjectContextGit = Pick<
  GitClient,
  'clonePathFor' | 'resolveCommit' | 'fetchPullHead' | 'currentHead' | 'readFilesAt'
>;

/** A full SHA-1 or SHA-256 commit ID, as Git prints it. */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

type Source = { sha: string; version: ProjectDocumentVersion } | null;

/**
 * UTF-8 length of the longest cl100k_base token (a run of 128 spaces), so a
 * text of `n` bytes has at least `ceil(n / 128)` tokens. The heuristic
 * fallback, `ceil(chars / 4)`, never goes below that bound either.
 */
export const MAX_BYTES_PER_TOKEN = 128;

/**
 * A token count `text` cannot go below, found in linear time without BPE.
 * The tokenizer encodes each of its slices separately and every non-empty
 * slice gives at least one token, so the slice count is a bound; long runs of
 * one character class split into many slices. Each token also holds at most
 * `MAX_BYTES_PER_TOKEN` bytes.
 */
export function minTokens(text: string): number {
  let slices = 0;
  for (const _slice of tokenSlices(text)) slices++;
  return Math.max(Math.ceil(Buffer.byteLength(text) / MAX_BYTES_PER_TOKEN), slices);
}

/**
 * A memoized budgeted count of `text`: an exact count is kept, and so is the
 * largest budget the text is known to exceed, so repeated selections from the
 * same reads do not count again.
 */
function budgetedCount(tokenizer: Tokenizer, text: string): (max: number) => number | null {
  let exact: number | undefined;
  let exceeds = -Infinity;
  return (max) => {
    if (exact !== undefined) return exact <= max ? exact : null;
    if (max <= exceeds) return null;
    const tokens = countUpTo(tokenizer, text, max);
    if (tokens === null) exceeds = max;
    else exact = tokens;
    return tokens;
  };
}

/**
 * How long a run waits for the PR head fetch before reading the working copy.
 * The Git adapter kills the fetch at `PULL_HEAD_FETCH_TIMEOUT_MS`; this outer
 * bound adds a margin and covers a client without its own deadline.
 */
export const PR_HEAD_FETCH_TIMEOUT_MS = PULL_HEAD_FETCH_TIMEOUT_MS + 5_000;

export interface ProjectContextReaderOptions {
  fetchTimeoutMs?: number;
}

/** Resolves when `work` settles or after `ms`, whichever comes first; never rejects. */
function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return Promise.race([work.then(() => undefined, () => undefined), deadline]).finally(() => clearTimeout(timer));
}

/**
 * Read attached documents from the local copy of the PR's repository.
 *
 * - A known full head SHA whose commit is in the local copy is read as `head`.
 * - Otherwise the PR head is fetched, at most once per PR for this reader and
 *   for at most `fetchTimeoutMs`, and the head commit is checked again.
 * - If it is still absent, or the PR has no known full head SHA, the local
 *   copy's current HEAD tree is read as `working_copy`.
 *
 * - Without the local copy's own `.git` folder, no Git command runs and every
 *   document is `missing`.
 *
 * Create one reader per launch batch: concurrent and repeated reads for the
 * same PR share one head resolution and one fetch.
 */
export function createProjectContextReader(
  git: ProjectContextGit,
  tokenizer: Tokenizer,
  { fetchTimeoutMs = PR_HEAD_FETCH_TIMEOUT_MS }: ProjectContextReaderOptions = {},
): ReadProjectDocuments {
  const fetches = new Map<string, Promise<void>>();
  const sources = new Map<string, Promise<Source>>();

  /** Without its own `.git`, Git would walk up and read an enclosing repository. */
  const hasCheckout = async (repo: RepoRef) => {
    try {
      await access(join(git.clonePathFor(repo), '.git'));
      return true;
    } catch {
      return false;
    }
  };

  const hasCommit = (repo: RepoRef, sha: string) =>
    git.resolveCommit(repo, sha).then((resolved) => resolved === sha, () => false);

  const fetchOnce = (repo: RepoRef, pullNumber: number) => {
    const key = JSON.stringify([repo.owner, repo.name, pullNumber]);
    let fetch = fetches.get(key);
    if (!fetch) {
      // A failed or stalled fetch (dead fork, no network) leaves the
      // working-copy fallback. The adapter kills a stalled fetch at its own deadline.
      fetch = settleWithin(git.fetchPullHead(repo, pullNumber), fetchTimeoutMs);
      fetches.set(key, fetch);
    }
    return fetch;
  };

  const locate = async (repo: RepoRef, pullNumber: number, headSha: string | null): Promise<Source> => {
    if (!(await hasCheckout(repo))) return null;
    if (headSha && FULL_SHA.test(headSha)) {
      if (await hasCommit(repo, headSha)) return { sha: headSha, version: 'head' };
      await fetchOnce(repo, pullNumber);
      if (await hasCommit(repo, headSha)) return { sha: headSha, version: 'head' };
    }
    const local = await git.currentHead(repo).catch(() => null);
    return local ? { sha: local, version: 'working_copy' } : null;
  };

  const sourceFor = (repo: RepoRef, pullNumber: number, headSha: string | null) => {
    const key = JSON.stringify([repo.owner, repo.name, pullNumber, headSha]);
    let source = sources.get(key);
    if (!source) {
      source = locate(repo, pullNumber, headSha);
      sources.set(key, source);
    }
    return source;
  };

  return async ({ repo, pullNumber, headSha, paths }) => {
    const requested = [...new Set(paths)];
    const docs = new Map<string, ProjectDocumentRead>();
    if (!requested.length) return docs;
    // No readable commit: nothing can be read, and no tree was consulted.
    const noCommit = () =>
      new Map<string, ProjectDocumentRead>(requested.map((path) => [path, { status: 'missing', version: null }]));
    try {
      const source = await sourceFor(repo, pullNumber, headSha);
      if (!source) return noCommit();
      // Over the per-file limit, a symlink or submodule entry, invalid UTF-8,
      // empty or whitespace-only text, or a NUL byte: present but not readable.
      const unreadable = new Set<string>();
      const files = await git.readFilesAt(repo, source.sha, requested, {
        limit: requested.length,
        maxBytes: MAX_CHECKOUT_FILE_BYTES,
        onFileOverLimit: (path) => unreadable.add(path),
        onFileUnreadable: (path) => unreadable.add(path),
      });
      for (const path of requested) {
        const text = files.get(path);
        if (text !== undefined) {
          docs.set(path, {
            status: 'read',
            version: source.version,
            text,
            minTokens: minTokens(text),
            countTokens: budgetedCount(tokenizer, text),
          });
        } else {
          docs.set(path, { status: unreadable.has(path) ? 'unreadable' : 'missing', version: source.version });
        }
      }
      return docs;
    } catch {
      return noCommit();
    }
  };
}
