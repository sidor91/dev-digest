import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { TiktokenTokenizer } from '../src/adapters/tokenizer/index.js';
import cl100k from 'js-tiktoken/ranks/cl100k_base';
import {
  createProjectContextReader,
  MAX_BYTES_PER_TOKEN,
} from '../src/modules/reviews/infrastructure/project-context-reader.js';
import { selectWithinLimit } from '../src/modules/reviews/domain/project-context.js';
import type { ProjectDocumentRead } from '../src/modules/reviews/domain/project-context.js';

/**
 * T6 reader against real temp Git repositories. The upstream has `main`
 * (the local copy's HEAD after cloning) and a PR head commit published only
 * as `refs/pull/7/head`, so a clone over `file://` does not have it until
 * the PR head is fetched.
 */

const run = (cwd: string, args: string[], input?: string) =>
  execFileSync('git', args, { cwd, input, stdio: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    .toString()
    .trim();

/** Counts characters, so expected token counts are easy to read. */
const tokenizer = { count: (text: string) => text.length };

/** Read results with their tokens counted, for comparison with plain objects. */
function settled(docs: unknown) {
  if (!(docs instanceof Map)) return docs;
  return new Map([...(docs as Map<string, ProjectDocumentRead>)].map(([path, doc]) => [path, doc.status === 'read'
    ? { status: doc.status, version: doc.version, text: doc.text, tokens: doc.countTokens(Infinity) }
    : doc]));
}

const BIG_BYTES = 2 * 1024 * 1024 + 1;
/** Under the 2 MiB per-file cap, and under 16,000 × 128 bytes, so bytes alone cannot rule it out. */
const RUN_BYTES = Math.floor(1.9 * 1024 * 1024);
/**
 * About 1.9 MiB of pseudo-random 31-letter words. Neither the byte bound nor
 * the slice bound rules it out at the default limit, and a full count takes
 * seconds.
 */
const WORDS = (() => {
  const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let state = 11;
  const words: string[] = [];
  for (let bytes = 0; bytes < RUN_BYTES; bytes += 32) {
    let word = '';
    for (let i = 0; i < 31; i++) {
      state = (state * 1103515245 + 12345) % 2147483648;
      word += letters[state % letters.length];
    }
    words.push(word);
  }
  return words.join(' ');
})();
/** Ordinary Markdown prose, about 6 KB. */
const PROSE = Array.from({ length: 60 }, (_, i) =>
  `## Rule ${i}\n\nThe api/ module does not import db/ directly; it goes through the service layer.\n`).join('\n');

let work: string;
let cloneDir: string;
let upstream: string;
let headSha: string;

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'dd-project-context-'));
  cloneDir = join(work, 'clones');
  upstream = join(work, 'upstream');
  await mkdir(join(upstream, 'docs'), { recursive: true });
  const git = (...args: string[]) => run(upstream, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  git('init', '-q', '-b', 'main');
  await writeFile(join(upstream, 'docs', 'a.md'), 'base A\n');
  await writeFile(join(upstream, 'docs', 'deleted.md'), 'removed by the PR\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');

  git('checkout', '-q', '--detach');
  await writeFile(join(upstream, 'docs', 'a.md'), 'head A\n');
  await rm(join(upstream, 'docs', 'deleted.md'));
  await writeFile(join(upstream, 'docs', 'new.md'), 'added by the PR\n');
  await writeFile(join(upstream, 'docs', 'empty.md'), '');
  await writeFile(join(upstream, 'docs', 'latin1.md'), Buffer.from('# café\n', 'latin1'));
  await writeFile(join(upstream, 'docs', 'big.md'), 'x'.repeat(BIG_BYTES));
  await writeFile(join(upstream, 'docs', 'run.md'), 'a'.repeat(RUN_BYTES));
  await writeFile(join(upstream, 'docs', 'prose.md'), PROSE);
  await writeFile(join(upstream, 'docs', 'words.md'), WORDS);
  git('-c', 'core.autocrlf=false', 'add', '-A');
  const linkBlob = run(upstream, ['hash-object', '-w', '--stdin'], '../../etc/passwd');
  git('update-index', '--add', '--cacheinfo', `120000,${linkBlob},docs/link.md`);
  git('commit', '-q', '-m', 'pr head');
  headSha = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/7/head', headSha);
  git('checkout', '-q', 'main');
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

/** A fresh local copy of `main` under its own name, without the PR head commit. */
async function cloneAs(name: string) {
  const client = new SimpleGitClient(cloneDir);
  const repo = { owner: 'fixtures', name };
  await client.clone(repo, `file://${upstream}`);
  const fetchPullHead = vi.spyOn(client, 'fetchPullHead');
  return { client, repo, fetchPullHead };
}

describe('project context reader at the PR head (AC-24)', () => {
  it('reads each document as it is in the PR head commit, not the working copy', async () => {
    const { client, repo, fetchPullHead } = await cloneAs('head-local');
    await client.fetchPullHead(repo, 7);
    fetchPullHead.mockClear();
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({ repo, pullNumber: 7, headSha, paths: ['docs/a.md', 'docs/new.md'] });

    expect(settled(docs)).toEqual(new Map([
      ['docs/a.md', { status: 'read', version: 'head', text: 'head A\n', tokens: 7 }],
      ['docs/new.md', { status: 'read', version: 'head', text: 'added by the PR\n', tokens: 16 }],
    ]));
    expect(fetchPullHead).not.toHaveBeenCalled();
  });
});

describe('project context reader after fetching the PR head (AC-25)', () => {
  it('fetches the PR head when its commit is not in the local copy, then reads at the head', async () => {
    const { client, repo, fetchPullHead } = await cloneAs('head-fetched');
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({ repo, pullNumber: 7, headSha, paths: ['docs/a.md'] });

    expect(settled(docs)).toEqual(new Map([['docs/a.md', { status: 'read', version: 'head', text: 'head A\n', tokens: 7 }]]));
    expect(fetchPullHead).toHaveBeenCalledTimes(1);
  });

  it('reads the working copy as working_copy when the head commit is still absent after a failed fetch, fetching at most once per reader', async () => {
    const { client, repo, fetchPullHead } = await cloneAs('head-gone');
    const read = createProjectContextReader(client, tokenizer);
    const input = { repo, pullNumber: 99, headSha: 'f'.repeat(40), paths: ['docs/a.md'] };

    const first = await read(input);
    const second = await read(input);

    const expected = new Map([['docs/a.md', { status: 'read', version: 'working_copy', text: 'base A\n', tokens: 7 }]]);
    expect(settled(first)).toEqual(expected);
    expect(settled(second)).toEqual(expected);
    expect(fetchPullHead).toHaveBeenCalledTimes(1);
  });

  it('shares one fetch between concurrent reads of the same PR', async () => {
    const { client, repo, fetchPullHead } = await cloneAs('head-concurrent');
    const read = createProjectContextReader(client, tokenizer);
    const input = { repo, pullNumber: 99, headSha: 'f'.repeat(40), paths: ['docs/a.md'] };

    const results = await Promise.all([read(input), read({ ...input, paths: ['docs/deleted.md'] })]);

    expect(results.map((docs) => [...docs.values()].map((doc) => doc.version))).toEqual([['working_copy'], ['working_copy']]);
    expect(fetchPullHead).toHaveBeenCalledTimes(1);
  });

  it('reads the working copy without fetching when the PR has no known full head SHA', async () => {
    const { client, repo, fetchPullHead } = await cloneAs('head-unknown');
    const read = createProjectContextReader(client, tokenizer);

    for (const unknown of [null, '', headSha.slice(0, 12)]) {
      const docs = await read({ repo, pullNumber: 7, headSha: unknown, paths: ['docs/a.md'] });
      expect(settled(docs)).toEqual(new Map([['docs/a.md', { status: 'read', version: 'working_copy', text: 'base A\n', tokens: 7 }]]));
    }
    expect(fetchPullHead).not.toHaveBeenCalled();
  });
});

describe('project context reader for absent documents (AC-26)', () => {
  it('records a document absent from the head and the working copy as missing and reads the others', async () => {
    const { client, repo } = await cloneAs('absent-both');
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({
      repo, pullNumber: 99, headSha: 'f'.repeat(40), paths: ['docs/nowhere.md', 'docs/new.md', 'docs/a.md'],
    });

    expect(settled(docs)).toEqual(new Map([
      ['docs/nowhere.md', { status: 'missing', version: 'working_copy' }],
      ['docs/new.md', { status: 'missing', version: 'working_copy' }],
      ['docs/a.md', { status: 'read', version: 'working_copy', text: 'base A\n', tokens: 7 }],
    ]));
  });

  it('records a document deleted at an available head as missing, even though the working copy still has it', async () => {
    const { client, repo } = await cloneAs('deleted-at-head');
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({ repo, pullNumber: 7, headSha, paths: ['docs/deleted.md'] });

    expect(settled(docs)).toEqual(new Map([['docs/deleted.md', { status: 'missing', version: 'head' }]]));
  });

  it('records every document as missing without a version when the local copy cannot be read, and does not throw', async () => {
    const client = new SimpleGitClient(cloneDir);
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({
      repo: { owner: 'fixtures', name: 'never-cloned' }, pullNumber: 7, headSha, paths: ['docs/a.md', 'docs/b.md'],
    });

    expect(settled(docs)).toEqual(new Map([
      ['docs/a.md', { status: 'missing', version: null }],
      ['docs/b.md', { status: 'missing', version: null }],
    ]));
  });
});

describe('project context reader for unreadable documents (AC-27)', () => {
  it('records empty, invalid UTF-8, over 2 MiB and symlinked documents as unreadable and still reads the others', async () => {
    const { client, repo } = await cloneAs('unreadable');
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({
      repo,
      pullNumber: 7,
      headSha,
      paths: ['docs/empty.md', 'docs/latin1.md', 'docs/big.md', 'docs/link.md', 'docs/a.md'],
    });

    expect(settled(docs)).toEqual(new Map([
      ['docs/empty.md', { status: 'unreadable', version: 'head' }],
      ['docs/latin1.md', { status: 'unreadable', version: 'head' }],
      ['docs/big.md', { status: 'unreadable', version: 'head' }],
      ['docs/link.md', { status: 'unreadable', version: 'head' }],
      ['docs/a.md', { status: 'read', version: 'head', text: 'head A\n', tokens: 7 }],
    ]));
  });
});

describe('project context reader fetch deadline (AC-25)', () => {
  it('stops waiting for a PR head fetch that never finishes and reads the working copy', async () => {
    const checkout = join(work, 'stalled', 'fixtures', 'stalled');
    await mkdir(join(checkout, '.git'), { recursive: true });
    const fetchPullHead = vi.fn(() => new Promise<void>(() => {}));
    const git = {
      clonePathFor: () => checkout,
      resolveCommit: async () => { throw new Error('unknown revision'); },
      fetchPullHead,
      currentHead: async () => 'a'.repeat(40),
      readFilesAt: async () => new Map([['docs/a.md', 'base A\n']]),
    };
    const read = createProjectContextReader(git, tokenizer, { fetchTimeoutMs: 20 });

    const result = await Promise.race([
      read({ repo: { owner: 'fixtures', name: 'stalled' }, pullNumber: 7, headSha: headSha, paths: ['docs/a.md'] }),
      new Promise((resolve) => setTimeout(() => resolve('still waiting after 1 s'), 1_000)),
    ]);

    expect(settled(result)).toEqual(new Map([['docs/a.md', { status: 'read', version: 'working_copy', text: 'base A\n', tokens: 7 }]]));
    expect(fetchPullHead).toHaveBeenCalledTimes(1);
  });
});

describe('project context reader without its own checkout', () => {
  it('reports every document missing and makes no Git call when the clone folder has no .git inside an enclosing repository', async () => {
    const outer = join(work, 'enclosing');
    await mkdir(join(outer, 'docs'), { recursive: true });
    const git = (...args: string[]) => run(outer, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
    git('init', '-q', '-b', 'main');
    await writeFile(join(outer, 'docs', 'a.md'), 'enclosing A\n');
    git('add', '.');
    git('commit', '-q', '-m', 'enclosing');
    const outerHead = git('rev-parse', 'HEAD');
    const clones = join(outer, 'clones');
    await mkdir(join(clones, 'fixtures', 'no-git', 'docs'), { recursive: true });
    await writeFile(join(clones, 'fixtures', 'no-git', 'docs', 'a.md'), 'stray A\n');
    const client = new SimpleGitClient(clones);
    const calls = ['resolveCommit', 'fetchPullHead', 'currentHead', 'readFilesAt'] as const;
    const spies = calls.map((name) => vi.spyOn(client, name));
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({
      repo: { owner: 'fixtures', name: 'no-git' }, pullNumber: 7, headSha: outerHead, paths: ['docs/a.md', 'docs/b.md'],
    });

    expect(settled(docs)).toEqual(new Map([
      ['docs/a.md', { status: 'missing', version: null }],
      ['docs/b.md', { status: 'missing', version: null }],
    ]));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('project context token lower bound (AC-28)', () => {
  it('pins MAX_BYTES_PER_TOKEN to the longest cl100k_base token in UTF-8 bytes', () => {
    let longest = 0;
    for (const line of cl100k.bpe_ranks.split('\n')) {
      // Each line is "<prefix> <first rank> <base64 token> <base64 token> ...".
      for (const token of line.split(' ').slice(2)) longest = Math.max(longest, Buffer.from(token, 'base64').length);
    }
    expect(longest).toBe(MAX_BYTES_PER_TOKEN);
  });

  it('gives each read document a byte lower bound and counts tokens only when selection asks', async () => {
    const { client, repo } = await cloneAs('lower-bound');
    const count = vi.fn((text: string) => text.length);
    const read = createProjectContextReader(client, { count });

    const docs = await read({ repo, pullNumber: 7, headSha, paths: ['docs/big.md', 'docs/a.md'] });
    const doc = docs.get('docs/a.md');
    expect(doc).toMatchObject({ status: 'read', minTokens: 1 });
    expect(count).not.toHaveBeenCalled();

    // Selecting twice from the same reads counts the document once.
    for (let i = 0; i < 2; i++) {
      const selection = selectWithinLimit([{ path: 'docs/a.md', origin: 'agent' }], docs, 100);
      expect(selection.records[0]).toMatchObject({ status: 'read', tokens: 7 });
    }
    expect(count).toHaveBeenCalledTimes(1);
  });

  it('skips a working-copy document over the byte bound without calling the tokenizer', async () => {
    const { client, repo } = await cloneAs('lower-bound-skip');
    const count = vi.fn((text: string) => text.length);
    const read = createProjectContextReader(client, { count });

    // "base A\n" is 7 bytes: at least 1 token, which a limit of 0 cannot take.
    const docs = await read({ repo, pullNumber: 7, headSha: null, paths: ['docs/a.md'] });
    const selection = selectWithinLimit([{ path: 'docs/a.md', origin: 'agent' }], docs, 0);

    expect(selection.records).toEqual([
      { path: 'docs/a.md', origin: 'agent', status: 'over_limit', version: 'working_copy', tokens: null },
    ]);
    expect(count).not.toHaveBeenCalled();
  });
});

describe('project context slice lower bound (AC-28)', () => {
  it('skips a 1.9 MiB single-letter run at the default limit without counting it, and still counts ordinary prose', async () => {
    const { client, repo } = await cloneAs('slice-bound');
    await client.fetchPullHead(repo, 7);
    const count = vi.fn((text: string) => text.length);
    const read = createProjectContextReader(client, { count });

    const docs = await read({ repo, pullNumber: 7, headSha, paths: ['docs/run.md', 'docs/prose.md'] });
    // 16,000 is the default per-run limit (AC-29).
    const selection = selectWithinLimit(
      [{ path: 'docs/run.md', origin: 'agent' }, { path: 'docs/prose.md', origin: 'agent' }], docs, 16_000,
    );

    expect(selection.records).toEqual([
      { path: 'docs/run.md', origin: 'agent', status: 'over_limit', version: 'head', tokens: null },
      { path: 'docs/prose.md', origin: 'agent', status: 'read', version: 'head', tokens: PROSE.length },
    ]);
    expect(count.mock.calls.map(([text]) => text.length)).toEqual([PROSE.length]);
  });
});

describe('project context budgeted token count (AC-28)', () => {
  it('records a 1.9 MiB document of random words as over_limit at the default limit without counting all of it', async () => {
    const { client, repo } = await cloneAs('budgeted-count');
    await client.fetchPullHead(repo, 7);
    const tokenizer = new TiktokenTokenizer();
    tokenizer.count('warm up the encoder');
    const read = createProjectContextReader(client, tokenizer);

    const docs = await read({ repo, pullNumber: 7, headSha, paths: ['docs/words.md', 'docs/prose.md'] });
    const start = performance.now();
    // 16,000 is the default per-run limit (AC-29).
    const selection = selectWithinLimit(
      [{ path: 'docs/words.md', origin: 'agent' }, { path: 'docs/prose.md', origin: 'agent' }], docs, 16_000,
    );
    const ms = performance.now() - start;

    expect(selection.records).toEqual([
      { path: 'docs/words.md', origin: 'agent', status: 'over_limit', version: 'head', tokens: null },
      { path: 'docs/prose.md', origin: 'agent', status: 'read', version: 'head', tokens: tokenizer.count(PROSE) },
    ]);
    // A full count of this text took about 6 s; a count that stops past the
    // limit encodes about 16,000 tokens' worth of slices.
    expect(ms).toBeLessThan(1_500);
  }, 30_000);
});
