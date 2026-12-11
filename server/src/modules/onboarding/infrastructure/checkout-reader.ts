import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitClient, RepoRef } from '@devdigest/shared/adapters';
import { GenerationError, type CheckoutReader } from '../application/ports.js';
import { RUN_FILE_MAX_BYTES, SCAN_MAX_FILE_BYTES } from '../domain/limits.js';
import type { TreeFile } from '../domain/run-files.js';

export type CheckoutGit = Pick<GitClient, 'clonePathFor' | 'listFilesAt' | 'readFilesAt'>;

/**
 * The clone has its own `.git` folder. The one rule behind both the
 * `not_cloned` availability reason and `checkout_unavailable`: without it Git
 * would walk up and read an enclosing work tree (server INSIGHTS 2026-12-06).
 * An unsafe clone path counts as no checkout.
 */
export async function hasCheckout(git: Pick<GitClient, 'clonePathFor'>, repo: RepoRef): Promise<boolean> {
  try {
    await access(join(git.clonePathFor(repo), '.git'));
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the tour's repository files through the Git tree of the tour commit,
 * never the working tree (server INSIGHTS 2026-11-28 and 2026-12-06):
 * `listFilesAt` lists regular files only, and `readFilesAt` skips symbolic
 * links, empty files, and invalid UTF-8.
 *
 * Every call first checks the clone's own `.git` folder. Without it Git would
 * walk up and read an enclosing work tree (server INSIGHTS 2026-12-06,
 * `SimpleGitClient` sets no `GIT_CEILING_DIRECTORIES`). A missing `.git`, an
 * unsafe clone path, an unknown commit, or any Git failure becomes
 * `GenerationError('checkout_unavailable')`.
 */
export function createCheckoutReader(git: CheckoutGit): CheckoutReader {
  const withCheckout = async <T>(repo: RepoRef, work: () => Promise<T>): Promise<T> => {
    if (!(await hasCheckout(git, repo))) throw new GenerationError('checkout_unavailable');
    try {
      return await work();
    } catch (error) {
      throw new GenerationError('checkout_unavailable', { cause: error });
    }
  };

  const read = (repo: RepoRef, sha: string, paths: readonly string[], maxBytes: number) =>
    withCheckout(repo, () => git.readFilesAt(repo, sha, [...paths], { limit: paths.length, maxBytes }));

  return {
    listTree: (repo, sha) =>
      withCheckout(repo, async (): Promise<TreeFile[]> =>
        (await git.listFilesAt(repo, sha)).map(({ path, bytes }) => ({ path, bytes })),
      ),
    readRunFiles: (repo, sha, paths) => read(repo, sha, paths, RUN_FILE_MAX_BYTES),
    readScanFiles: (repo, sha, paths) => read(repo, sha, paths, SCAN_MAX_FILE_BYTES),
  };
}
