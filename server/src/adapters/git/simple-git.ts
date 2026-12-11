import { simpleGit, type SimpleGit } from 'simple-git';
import { join, resolve, sep } from 'node:path';
import { mkdir, readFile, access, rm, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import type {
  GitClient,
  GitFileReadOptions,
  GitTreeFile,
  RepoRef,
  CloneOptions,
  UnifiedDiff,
  BlameLine,
  GitCommit,
} from '@devdigest/shared';
import { parseUnifiedDiff } from './diff-parser.js';

/**
 * Depth fetched by `sync()`. Deeper than the shallow clone (CLONE_DEPTH=1) so the
 * previously-indexed sha is usually reachable, keeping the resync diff incremental;
 * when it isn't, the indexer falls back to a full reindex.
 */
const RESYNC_FETCH_DEPTH = 50;

/** Only origin whose clones/fetches ever receive the GitHub token. */
const GITHUB_ORIGIN = 'https://github.com/';

/**
 * Host variables needed by git subprocesses. Build the environment explicitly
 * so inherited Git config cannot interfere with local commands or fetches.
 */
const PASSTHROUGH_ENV = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'SYSTEMROOT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'GIT_SSL_CAINFO',
] as const;

/**
 * Longest a PR head fetch may run before its Git process is killed. A stalled
 * remote otherwise keeps the process, and any lock it holds in the clone, alive.
 */
export const PULL_HEAD_FETCH_TIMEOUT_MS = 30_000;

export interface SimpleGitClientOptions {
  /**
   * Resolves the GitHub token for network operations (clone/fetch). Read on
   * every call so a token saved in Settings applies without a restart.
   */
  getToken?: () => Promise<string | undefined>;
  /** Deadline for `fetchPullHead`; defaults to `PULL_HEAD_FETCH_TIMEOUT_MS`. */
  pullHeadFetchTimeoutMs?: number;
}

/** A repo ref whose owner/name is not a plain directory name. */
export class UnsafeClonePathError extends Error {
  constructor(repo: RepoRef) {
    super(`Refusing a clone path outside the clone directory for '${repo.owner}/${repo.name}'`);
    this.name = 'UnsafeClonePathError';
  }
}

/**
 * Git environment variables the adapter sets explicitly. simple-git 4's
 * environment guard requires them on its allow-list.
 */
const ALLOWED_GIT_ENV = [
  'GIT_TERMINAL_PROMPT',
  'GCM_INTERACTIVE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0',
];

/** `-c` keys this adapter passes itself (simple-git 4 warns on, and its next
 *  major blocks, config keys outside its known-safe list). */
const ALLOWED_GIT_CONFIG = ['core.symlinks'];

/**
 * Build an isolated, non-interactive Git instance with optional GitHub auth.
 * When `abort` fires, simple-git kills the running Git process and rejects.
 */
function gitAt(baseDir: string, token?: string, abort?: AbortSignal): SimpleGit {
  const env: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
  };
  for (const key of PASSTHROUGH_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = `http.${GITHUB_ORIGIN}.extraHeader`;
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return simpleGit({
    baseDir,
    allowEnvironment: ALLOWED_GIT_ENV,
    allowConfig: ALLOWED_GIT_CONFIG,
    ...(abort && { abort }),
  }).env(env);
}

/**
 * A full SHA-1 or SHA-256 object ID. Git accepts either hex case. Shared by
 * `listFilesAt` and `readFilesAt` so a page that lists a tree can also read it.
 */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * One `ls-tree -l -z` entry for a regular file: mode 100644 or 100755 and
 * object type blob. Groups: blob ID, size in bytes, path.
 */
const REGULAR_TREE_ENTRY = /^100(?:644|755) blob ([0-9a-f]{40}(?:[0-9a-f]{24})?) +([0-9]+)\t([\s\S]+)$/;

/**
 * One `ls-tree -l -z` entry that is neither a regular file nor a folder: a
 * symlink (120000 blob) or a submodule (160000 commit). Group: path. Folders
 * are left out because `ls-tree` lists a folder pathspec only when no other
 * pathspec in the same call lies inside it.
 */
const NON_REGULAR_FILE_ENTRY = /^(?:120000 blob|160000 commit) [0-9a-f]{40}(?:[0-9a-f]{24})? +(?:-|[0-9]+)\t([\s\S]+)$/;

function isPlainSegment(s: string): boolean {
  return (
    s.length > 0 && s !== '.' && s !== '..' && !s.includes('/') && !s.includes('\\') && !s.includes('\0')
  );
}

/**
 * GitClient over simple-git. Repos clone to
 * `<cloneDir>/<owner>/<repo>`. We NEVER execute repo code — only git ops.
 *
 * S1 (security hardening):
 *  - `clonePathFor` proves the path stays inside `cloneDir` before any
 *    `rm`/`clone` — the second line of defence behind `parseRepoUrl`.
 *  - The GitHub token goes in as an `http.https://github.com/.extraHeader`
 *    through `GIT_CONFIG_*` env for one command at a time. It is never put in
 *    the remote URL, so it never lands in the clone's `.git/config`, and it is
 *    scoped to github.com so a redirect cannot carry it to another host.
 */
export class SimpleGitClient implements GitClient {
  private readonly root: string;

  constructor(
    cloneDir: string,
    private opts: SimpleGitClientOptions = {},
  ) {
    this.root = resolve(cloneDir);
  }

  clonePathFor(repo: RepoRef): string {
    if (!isPlainSegment(repo.owner) || !isPlainSegment(repo.name)) {
      throw new UnsafeClonePathError(repo);
    }
    const dest = resolve(this.root, repo.owner, repo.name);
    if (!dest.startsWith(this.root + sep)) throw new UnsafeClonePathError(repo);
    return dest;
  }

  private git(repo: RepoRef): SimpleGit {
    return gitAt(this.clonePathFor(repo));
  }

  private async netGit(baseDir: string, abort?: AbortSignal): Promise<SimpleGit> {
    return gitAt(baseDir, await this.opts.getToken?.(), abort);
  }

  /**
   * Clones made before S1 carry the PAT inside `origin`
   * (`https://x-access-token:<pat>@github.com/...`). Rewrite such a remote to
   * the canonical credential-free URL; auth now comes from `netGit`.
   */
  private async scrubRemote(dest: string, repo: RepoRef): Promise<void> {
    const g = gitAt(dest);
    const current = await g.remote(['get-url', 'origin']).catch(() => undefined);
    if (typeof current === 'string' && /^https:\/\/[^/]*@/.test(current.trim())) {
      await g.remote(['set-url', 'origin', `${GITHUB_ORIGIN}${repo.owner}/${repo.name}.git`]);
    }
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await access(path, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  async clone(repo: RepoRef, url: string, opts?: CloneOptions): Promise<{ path: string }> {
    const dest = this.clonePathFor(repo);
    await mkdir(join(this.root, repo.owner), { recursive: true });
    if (await this.exists(join(dest, '.git'))) {
      // already cloned → fetch latest
      await this.scrubRemote(dest, repo);
      await (await this.netGit(dest)).fetch();
      return { path: dest };
    }
    // A prior clone may have timed out mid-write, leaving a partial dir without
    // a .git — git clone refuses a non-empty dest, so clear it first.
    if (await this.exists(dest)) await rm(dest, { recursive: true, force: true });
    // `core.symlinks=false`: a symlink committed to the (untrusted) repo is
    // checked out as a small text file holding its target, not a live link
    // out of the clone (S6). Reads are containment-checked regardless, since
    // clones made before this change still have real symlinks.
    const args: string[] = ['clone', '-c', 'core.symlinks=false'];
    if (opts?.depth) args.push('--depth', String(opts.depth));
    if (opts?.branch) args.push('--branch', opts.branch);
    // `--end-of-options`: the URL and destination can never be read as flags.
    args.push('--end-of-options', url, dest);
    await (await this.netGit(this.root)).raw(args);
    return { path: dest };
  }

  async fetchPullHead(repo: RepoRef, n: number): Promise<void> {
    // Fetch the PR head ref into a local ref (GitHub exposes pull/<n>/head).
    const dest = this.clonePathFor(repo);
    await this.scrubRemote(dest, repo);
    // Kill the fetch at its deadline so a stalled remote cannot keep the
    // process and its ref or shallow locks alive across launch batches.
    const deadline = AbortSignal.timeout(this.opts.pullHeadFetchTimeoutMs ?? PULL_HEAD_FETCH_TIMEOUT_MS);
    await (await this.netGit(dest, deadline)).fetch(['origin', `pull/${n}/head:pr-${n}`]);
  }

  async sync(repo: RepoRef, branch: string): Promise<{ head: string }> {
    // Resync the read-only mirror to upstream. A bare `fetch` only moves
    // `origin/<branch>`, so we `reset --hard` to advance local HEAD + worktree —
    // safe here because we never commit to or run code from the clone.
    // Fetch a bounded depth (> the shallow CLONE_DEPTH) so the prior indexed sha
    // is usually reachable for an incremental diff; the indexer falls back to a
    // full reindex when it isn't.
    const dest = this.clonePathFor(repo);
    await this.scrubRemote(dest, repo);
    await (await this.netGit(dest)).fetch(['origin', branch, '--depth', String(RESYNC_FETCH_DEPTH)]);
    const g = this.git(repo);
    await g.reset(['--hard', `origin/${branch}`]);
    return { head: (await g.revparse(['HEAD'])).trim() };
  }

  async currentHead(repo: RepoRef): Promise<string> {
    return (await this.git(repo).revparse(['HEAD'])).trim();
  }

  async resolveCommit(repo: RepoRef, ref: string): Promise<string> {
    const sha = (await this.git(repo).env('GIT_NO_REPLACE_OBJECTS', '1')
      .raw(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new Error('Could not resolve Git commit');
    return sha;
  }

  async diff(repo: RepoRef, base: string, head: string): Promise<UnifiedDiff> {
    const raw = await this.git(repo).env('GIT_NO_REPLACE_OBJECTS', '1').diff([
      '--no-ext-diff', '--no-textconv', `${base}...${head}`, '--',
    ]);
    return parseUnifiedDiff(raw);
  }

  /**
   * `git diff --name-only base..head` — used by the incremental indexer to
   * pick the file set that changed since `last_indexed_sha`. Two-dot is
   * intentional (commits reachable from `head` but not `base`), unlike the
   * three-dot symmetric form `diff()` uses for review diffs.
   */
  async diffNameOnly(repo: RepoRef, base: string, head: string): Promise<string[]> {
    if (base === head) return [];
    const raw = await this.git(repo).raw(['diff', '--name-only', `${base}..${head}`]);
    return raw
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  async blame(repo: RepoRef, path: string): Promise<BlameLine[]> {
    const raw = await this.git(repo).raw(['blame', '--line-porcelain', '--', path]);
    return parseBlamePorcelain(raw);
  }

  async log(repo: RepoRef, path?: string): Promise<GitCommit[]> {
    const log = await this.git(repo).log(path ? { file: path } : undefined);
    return log.all.map((c) => ({
      sha: c.hash,
      message: c.message,
      author: c.author_name,
      date: c.date,
    }));
  }

  async readFile(repo: RepoRef, path: string): Promise<string> {
    // S6 — the clone is untrusted: prove the real path (after symlinks) is
    // still inside it before reading.
    const root = await realpath(this.clonePathFor(repo));
    const target = await realpath(resolve(root, path));
    if (!target.startsWith(root + sep)) {
      throw new Error(`Path escapes the repository checkout: ${path}`);
    }
    return readFile(target, 'utf8');
  }

  async listFilesAt(repo: RepoRef, sha: string): Promise<GitTreeFile[]> {
    if (!FULL_SHA.test(sha)) throw new Error('Expected a full commit SHA');
    const tree = await this.git(repo).env('GIT_NO_REPLACE_OBJECTS', '1').raw([
      '--literal-pathspecs', 'ls-tree', '-r', '-z', '-l', '--full-tree', sha,
    ]);
    const files: GitTreeFile[] = [];
    for (const entry of tree.split('\0')) {
      // Check tree mode as well as object type. Symlinks also have blob objects.
      const match = REGULAR_TREE_ENTRY.exec(entry);
      if (match) files.push({ path: match[3]!, blob: match[1]!, bytes: Number(match[2]) });
    }
    return files;
  }

  async readFilesAt(
    repo: RepoRef,
    sha: string,
    paths: string[],
    { limit, maxBytes, accept, onFileOverLimit, onFileUnreadable }: GitFileReadOptions,
  ): Promise<Map<string, string>> {
    if (!FULL_SHA.test(sha)) throw new Error('Expected a full commit SHA');
    const git = this.git(repo).env('GIT_NO_REPLACE_OBJECTS', '1');
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const files = new Map<string, string>();
    // Limit each Git command's argument list when looking up many config paths.
    const batchSize = 32;
    for (let i = 0; i < paths.length && files.size < limit; i += batchSize) {
      const batch = paths.slice(i, i + batchSize);
      const requested = new Set(batch);
      const tree = await git.raw([
        '--literal-pathspecs', 'ls-tree', '-zl', '--full-tree', sha, '--', ...batch,
      ]);
      const blobs = new Map<string, string>();
      for (const entry of tree.split('\0')) {
        // Check tree mode as well as object type. Symlinks also have blob objects.
        const match = REGULAR_TREE_ENTRY.exec(entry);
        if (match) {
          if (Number(match[2]) > maxBytes) onFileOverLimit?.(match[3]!);
          else blobs.set(match[3]!, match[1]!);
          continue;
        }
        // A symlink or submodule at a requested path exists but is not a readable file.
        const other = NON_REGULAR_FILE_ENTRY.exec(entry);
        if (other && requested.has(other[1]!)) onFileUnreadable?.(other[1]!);
      }
      for (const path of batch) {
        if (files.size === limit) break;
        const blob = blobs.get(path);
        if (!blob) continue;
        const bytes: Buffer = await git.binaryCatFile(['blob', blob]);
        let content: string;
        try {
          content = decoder.decode(bytes);
        } catch {
          // Lossy decoding would allow evidence that does not occur in this blob.
          onFileUnreadable?.(path);
          continue;
        }
        if (!content.trim() || content.includes('\0')) onFileUnreadable?.(path);
        else if (!accept || accept(path, content)) files.set(path, content);
      }
    }
    return files;
  }
}

function parseBlamePorcelain(raw: string): BlameLine[] {
  const out: BlameLine[] = [];
  const lines = raw.split('\n');
  let sha = '';
  let author = '';
  let date = '';
  let summary = '';
  let lineNo = 0;
  for (const line of lines) {
    const header = line.match(/^([0-9a-f]{40})\s+\d+\s+(\d+)/);
    if (header) {
      sha = header[1]!;
      lineNo = Number(header[2]);
    } else if (line.startsWith('author ')) author = line.slice(7);
    else if (line.startsWith('author-time '))
      date = new Date(Number(line.slice(12)) * 1000).toISOString();
    else if (line.startsWith('summary ')) summary = line.slice(8);
    else if (line.startsWith('\t')) {
      out.push({ line: lineNo, sha, author, date, summary });
    }
  }
  return out;
}
