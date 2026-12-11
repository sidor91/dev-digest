import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { GitClient, RepoRef } from '@devdigest/shared/adapters';
import { MAX_CHECKOUT_FILE_BYTES } from '../../../platform/contained-read.js';
import type { CheckoutTree, ScanRepo } from '../application/list-documents.js';

/**
 * Reads a repository's local copy through Git only: the committed HEAD tree
 * and blobs of that tree. It runs no write operation (no clone, fetch, sync,
 * checkout or reset), so the local copy stays as it is (AC-11).
 */
export class GitScan implements ScanRepo {
  constructor(private readonly git: GitClient) {}

  async headTree(repo: RepoRef): Promise<CheckoutTree | undefined> {
    let head: string;
    try {
      const checkout = this.git.clonePathFor(repo);
      // Without its own `.git`, Git would walk up and read an enclosing repository.
      await access(join(checkout, '.git'));
      head = await this.git.currentHead(repo);
    } catch {
      return undefined;
    }
    return { head, files: await this.git.listFilesAt(repo, head) };
  }

  read(repo: RepoRef, sha: string, paths: string[]): Promise<Map<string, string>> {
    if (paths.length === 0) return Promise.resolve(new Map());
    return this.git.readFilesAt(repo, sha, paths, { limit: paths.length, maxBytes: MAX_CHECKOUT_FILE_BYTES });
  }
}
