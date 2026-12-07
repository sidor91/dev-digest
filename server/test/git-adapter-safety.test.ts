import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Socket } from 'node:net';
import { SimpleGitClient, UnsafeClonePathError } from '../src/adapters/git/simple-git.js';

/**
 * S1 (security hardening) — the adapter's own line of defence:
 * clone paths stay inside cloneDir, and the GitHub token never lands in a
 * clone's `.git/config`.
 */

const GIT = 'git';
const run = (cwd: string, ...args: string[]) =>
  execFileSync(GIT, args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    .toString()
    .trim();

let work: string;
let cloneDir: string;
let upstream: string;

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'dd-git-safety-'));
  cloneDir = join(work, 'clones');
  upstream = join(work, 'upstream');
  await mkdir(upstream);
  run(upstream, 'init', '-q', '-b', 'main');
  run(upstream, 'config', 'user.email', 't@example.com');
  run(upstream, 'config', 'user.name', 't');
  await writeFile(join(upstream, 'README.md'), 'hello\n');
  run(upstream, 'add', '.');
  run(upstream, 'commit', '-q', '-m', 'init');
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

describe('SimpleGitClient.clonePathFor', () => {
  const client = () => new SimpleGitClient('/tmp/dd-clones');

  it('maps owner/name under cloneDir', () => {
    expect(client().clonePathFor({ owner: 'acme', name: 'widgets' })).toBe('/tmp/dd-clones/acme/widgets');
  });

  it.each([
    { owner: '..', name: 'node_modules' },
    { owner: 'acme', name: '..' },
    { owner: '.', name: 'x' },
    { owner: 'a/b', name: 'c' },
    { owner: 'acme', name: '../../etc' },
    { owner: '', name: 'x' },
    { owner: 'acme', name: 'x\0y' },
  ])('throws for %o before touching the filesystem', (ref) => {
    expect(() => client().clonePathFor(ref)).toThrow(UnsafeClonePathError);
  });
});

describe('SimpleGitClient.clone', () => {
  it('clones with a token configured, without writing the token into .git/config', async () => {
    const token = 'ghp_TESTTOKENSHOULDNEVERPERSIST';
    const client = new SimpleGitClient(cloneDir, { getToken: async () => token });
    const { path } = await client.clone({ owner: 'acme', name: 'widgets' }, upstream, { depth: 1 });

    expect(path).toBe(join(cloneDir, 'acme', 'widgets'));
    expect(await readFile(join(path, 'README.md'), 'utf8')).toBe('hello\n');
    const config = await readFile(join(path, '.git', 'config'), 'utf8');
    expect(config).not.toContain(token);
    expect(config).not.toContain('extraHeader');
    expect(config).not.toContain('Authorization');
  });

  it('scrubs a PAT from a legacy origin before fetching with Git config in the parent environment', async () => {
    const dest = join(cloneDir, 'legacy', 'repo');
    const cleanUrl = 'https://github.com/legacy/repo.git';
    await mkdir(join(cloneDir, 'legacy'), { recursive: true });
    run(work, 'clone', '-q', upstream, dest);
    run(dest, 'remote', 'set-url', 'origin', 'https://x-access-token:ghp_OLD@github.com/legacy/repo.git');
    // Fetch from the local fixture only after origin has been scrubbed.
    run(dest, 'config', `url.${upstream}.insteadOf`, cleanUrl);
    run(dest, 'config', 'protocol.https.allow', 'never');

    const client = new SimpleGitClient(cloneDir);
    vi.stubEnv('GIT_CONFIG_COUNT', '2');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'color.ui');
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'false');
    vi.stubEnv('GIT_CONFIG_KEY_1', 'core.quotepath');
    vi.stubEnv('GIT_CONFIG_VALUE_1', 'true');
    try {
      await client.clone({ owner: 'legacy', name: 'repo' }, cleanUrl);
    } finally {
      vi.unstubAllEnvs();
    }

    expect(run(dest, 'config', '--local', '--get', 'remote.origin.url')).toBe(cleanUrl);
  });

  it('never removes anything outside cloneDir for a traversal ref', async () => {
    const sentinel = join(work, 'sentinel');
    await mkdir(sentinel);
    const client = new SimpleGitClient(cloneDir);
    await expect(client.clone({ owner: '..', name: 'sentinel' }, upstream)).rejects.toThrow(UnsafeClonePathError);
    await expect(access(sentinel)).resolves.toBeUndefined();
  });
});

describe('SimpleGitClient.readFilesAt', () => {
  it('skips malformed UTF-8 and preserves exact text in a regular blob', async () => {
    const client = new SimpleGitClient(cloneDir);
    const ref = { owner: 'fixtures', name: 'blob-encoding' };
    const { path } = await client.clone(ref, upstream);
    const exact = '\uFEFF// literal replacement: \uFFFD\r\n';
    await writeFile(join(path, 'invalid.ts'), Buffer.from('// café\n', 'latin1'));
    await writeFile(join(path, 'valid.ts'), exact);
    run(path, '-c', 'core.autocrlf=false', 'add', 'invalid.ts', 'valid.ts');
    run(path, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Fixture bytes');
    const sha = await client.currentHead(ref);
    run(path, 'replace', run(path, 'rev-parse', 'HEAD:valid.ts'), run(path, 'rev-parse', 'HEAD:invalid.ts'));

    expect(await client.readFilesAt(ref, sha, ['invalid.ts', 'valid.ts'], { limit: 1, maxBytes: 1024 }))
      .toEqual(new Map([['valid.ts', exact]]));
  });
});

/** Commit a symlink and a submodule entry straight into the index of `path`. */
function addNonRegularEntries(path: string, link: string, submodule: string): void {
  const linkBlob = run(path, 'hash-object', '-w', '--stdin');
  run(path, 'update-index', '--add', '--cacheinfo', `120000,${linkBlob},${link}`);
  run(path, 'update-index', '--add', '--cacheinfo', `160000,${run(path, 'rev-parse', 'HEAD')},${submodule}`);
}

describe('SimpleGitClient.readFilesAt unreadable files', () => {
  const ref = { owner: 'fixtures', name: 'unreadable' };
  let sha: string;

  beforeAll(async () => {
    const client = new SimpleGitClient(cloneDir);
    const { path } = await client.clone(ref, upstream);
    await mkdir(join(path, 'docs'), { recursive: true });
    await writeFile(join(path, 'docs', 'ok.md'), '# Rules\n');
    await writeFile(join(path, 'docs', 'latin1.md'), Buffer.from('# café\n', 'latin1'));
    await writeFile(join(path, 'docs', 'empty.md'), '');
    await writeFile(join(path, 'docs', 'blank.md'), ' \n\t\n');
    await writeFile(join(path, 'docs', 'nul.md'), 'a\0b\n');
    await writeFile(join(path, 'docs', 'big.md'), 'x'.repeat(64));
    run(path, '-c', 'core.autocrlf=false', 'add', 'docs');
    addNonRegularEntries(path, 'docs/link.md', 'vendor/sub');
    run(path, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Unreadable fixture');
    sha = await client.currentHead(ref);
  });

  it('reports symlinks, submodules, invalid UTF-8, empty, blank and NUL files as unreadable and keeps the over-limit report', async () => {
    const client = new SimpleGitClient(cloneDir);
    const unreadable: string[] = [];
    const overLimit: string[] = [];

    const files = await client.readFilesAt(
      ref,
      sha,
      ['docs/ok.md', 'docs/latin1.md', 'docs/empty.md', 'docs/blank.md', 'docs/nul.md', 'docs/big.md',
        'docs/link.md', 'vendor/sub', 'docs/absent.md'],
      {
        limit: 20,
        maxBytes: 32,
        onFileUnreadable: (file) => unreadable.push(file),
        onFileOverLimit: (file) => overLimit.push(file),
      },
    );

    expect(files).toEqual(new Map([['docs/ok.md', '# Rules\n']]));
    expect(unreadable.sort()).toEqual([
      'docs/blank.md', 'docs/empty.md', 'docs/latin1.md', 'docs/link.md', 'docs/nul.md', 'vendor/sub',
    ]);
    expect(overLimit).toEqual(['docs/big.md']);
  });

  it('treats a folder at a requested path as absent, as Git lists it differently by batch', async () => {
    const client = new SimpleGitClient(cloneDir);
    const unreadable: string[] = [];

    const files = await client.readFilesAt(ref, sha, ['docs'], {
      limit: 1,
      maxBytes: 32,
      onFileUnreadable: (file) => unreadable.push(file),
    });

    expect(files.size).toBe(0);
    expect(unreadable).toEqual([]);
  });

  it('does not report a file that the accept filter rejects', async () => {
    const client = new SimpleGitClient(cloneDir);
    const unreadable: string[] = [];

    const files = await client.readFilesAt(ref, sha, ['docs/ok.md'], {
      limit: 1,
      maxBytes: 32,
      accept: () => false,
      onFileUnreadable: (file) => unreadable.push(file),
    });

    expect(files.size).toBe(0);
    expect(unreadable).toEqual([]);
  });
});

describe('SimpleGitClient.listFilesAt', () => {
  const ref = { owner: 'fixtures', name: 'tree-listing' };
  let path: string;
  let sha: string;

  beforeAll(async () => {
    const client = new SimpleGitClient(cloneDir);
    ({ path } = await client.clone(ref, upstream));
    await mkdir(join(path, 'docs', 'deep dir'), { recursive: true });
    await writeFile(join(path, 'docs', 'deep dir', 'naïve "quoted".md'), '# Notes\n');
    await writeFile(join(path, 'run.sh'), '#!/bin/sh\n');
    run(path, 'update-index', '--add', '--chmod=+x', 'run.sh');
    run(path, 'add', 'docs');
    addNonRegularEntries(path, 'docs/link.md', 'vendor/sub');
    run(path, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'Tree fixture');
    sha = await client.currentHead(ref);
  });

  it('lists regular files of the commit tree with blob IDs and sizes and skips symlinks and submodules', async () => {
    const client = new SimpleGitClient(cloneDir);
    const blob = (file: string) => run(path, 'rev-parse', `${sha}:${file}`);

    const files = await client.listFilesAt(ref, sha);

    expect([...files].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: 'README.md', blob: blob('README.md'), bytes: 6 },
      { path: 'docs/deep dir/naïve "quoted".md', blob: blob('docs/deep dir/naïve "quoted".md'), bytes: 8 },
      { path: 'run.sh', blob: blob('run.sh'), bytes: 10 },
    ]);
  });

  it('requires a full commit SHA and ignores replacement objects', async () => {
    const client = new SimpleGitClient(cloneDir);
    await expect(client.listFilesAt(ref, sha.slice(0, 12))).rejects.toThrow('Expected a full commit SHA');
    await expect(client.listFilesAt(ref, 'HEAD')).rejects.toThrow('Expected a full commit SHA');

    // Without GIT_NO_REPLACE_OBJECTS, Git would list the parent commit's tree.
    run(path, 'replace', sha, run(path, 'rev-parse', `${sha}~1`));
    try {
      expect((await client.listFilesAt(ref, sha)).map((file) => file.path)).toContain('run.sh');
    } finally {
      run(path, 'replace', '-d', sha);
    }
  });
});

describe('SimpleGitClient tree reads in a SHA-256 repository', () => {
  const ref = { owner: 'fixtures', name: 'sha256' };
  let sha: string;

  beforeAll(async () => {
    const source = join(work, 'upstream-sha256');
    await mkdir(source);
    run(source, 'init', '-q', '-b', 'main', '--object-format=sha256');
    await writeFile(join(source, 'README.md'), '# SHA-256\n');
    run(source, 'add', 'README.md');
    run(source, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
    await new SimpleGitClient(cloneDir).clone(ref, source);
    sha = await new SimpleGitClient(cloneDir).currentHead(ref);
  });

  it('lists and reads files at a 64-hex commit ID with the same full-SHA rule', async () => {
    const client = new SimpleGitClient(cloneDir);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);

    expect((await client.listFilesAt(ref, sha)).map((file) => file.path)).toEqual(['README.md']);
    expect(await client.readFilesAt(ref, sha, ['README.md'], { limit: 1, maxBytes: 1024 }))
      .toEqual(new Map([['README.md', '# SHA-256\n']]));
  });
});

describe('SimpleGitClient.fetchPullHead deadline', () => {
  const ref = { owner: 'fixtures', name: 'stalled-remote' };

  it('kills a fetch from a remote that never answers and rejects within the deadline', async () => {
    // A git:// server that accepts the connection and never replies: Git waits
    // for the first packet forever and writes nothing meanwhile.
    const sockets: Socket[] = [];
    const closed: Promise<void>[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      // Drain the request: an unread socket never reports that the peer closed.
      socket.resume();
      closed.push(new Promise((resolve) => socket.on('close', () => resolve())));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const client = new SimpleGitClient(cloneDir, { pullHeadFetchTimeoutMs: 300 });
      const { path } = await client.clone(ref, upstream);
      run(path, 'remote', 'set-url', 'origin', `git://127.0.0.1:${port}/stalled.git`);

      const started = Date.now();
      const outcome = await Promise.race([
        client.fetchPullHead(ref, 7).then(() => 'resolved', () => 'rejected'),
        new Promise((resolve) => setTimeout(() => resolve('still running after 3 s'), 3_000)),
      ]);

      expect(outcome).toBe('rejected');
      expect(Date.now() - started).toBeLessThan(3_000);
      // The Git process is gone: its connection to the server has closed.
      expect(sockets).toHaveLength(1);
      const gone = await Promise.race([
        Promise.all(closed).then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve('connection still open'), 2_000)),
      ]);
      expect(gone).toBe('closed');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
