import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { GenerationError } from '../src/modules/onboarding/application/ports.js';
import { createCheckoutReader, hasCheckout } from '../src/modules/onboarding/infrastructure/checkout-reader.js';

/**
 * T6 checkout reader (AC-15, AC-41, AC-47): reads through the commit tree at
 * the tour commit, never the working tree, and reports `checkout_unavailable`
 * for a missing `.git` or an unknown commit.
 */

const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    .toString()
    .trim();
const commit = (cwd: string, message: string) =>
  run(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', message);

const repo = { owner: 'acme', name: 'tour' };
const noGitRepo = { owner: 'acme', name: 'nogit' };

let work: string;
let cloneDir: string;
let tourSha: string;
let enclosingSha: string;

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'dd-onboarding-reader-'));
  // The temporary folder is itself a work tree, so a Git call in a clone path
  // without its own `.git` would walk up and read this enclosing repository.
  run(work, 'init', '-q', '-b', 'main');
  await writeFile(join(work, 'README.md'), 'enclosing repository\n');
  run(work, 'add', 'README.md');
  commit(work, 'enclosing');
  enclosingSha = run(work, 'rev-parse', 'HEAD');

  cloneDir = join(work, 'clones');
  const path = join(cloneDir, repo.owner, repo.name);
  await mkdir(join(path, 'src'), { recursive: true });
  await mkdir(join(path, 'client'), { recursive: true });
  run(path, 'init', '-q', '-b', 'main');
  await writeFile(join(path, 'README.md'), 'Run `pnpm install` first.\n');
  await writeFile(join(path, 'package.json'), '{ "scripts": { "dev": "tsx src/server.ts" } }\n');
  await writeFile(join(path, 'src', 'server.ts'), '// TODO: add graceful shutdown\nexport {};\n');
  await writeFile(join(path, 'client', 'README.md'), Buffer.from('# Café client\n', 'latin1'));
  run(path, '-c', 'core.autocrlf=false', 'add', '.');
  const linkBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, input: 'README.md' })
    .toString()
    .trim();
  run(path, 'update-index', '--add', '--cacheinfo', `120000,${linkBlob},README.dev.md`);
  commit(path, 'tour commit');
  tourSha = run(path, 'rev-parse', 'HEAD');

  // A later commit and an uncommitted edit: neither may leak into the tour.
  await writeFile(join(path, 'README.md'), 'Run `yarn` first.\n');
  run(path, 'add', 'README.md');
  commit(path, 'later commit');
  await writeFile(join(path, 'README.md'), 'Run `npm ci` first.\n');
  await writeFile(join(path, 'src', 'server.ts'), '// FIXME: working tree only\n');

  // A clone folder with files but no `.git` of its own.
  await mkdir(join(cloneDir, noGitRepo.owner, noGitRepo.name), { recursive: true });
  await writeFile(join(cloneDir, noGitRepo.owner, noGitRepo.name, 'README.md'), 'no git here\n');
});

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

const reader = () => createCheckoutReader(new SimpleGitClient(cloneDir));

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return error instanceof GenerationError ? error.code : `not a GenerationError: ${String(error)}`;
  }
  return 'resolved';
}

describe('onboarding checkout reader', () => {
  it('lists the regular files of the tour commit, not the working tree, without symbolic links', async () => {
    const tree = await reader().listTree(repo, tourSha);

    expect(tree.map((file) => file.path).sort()).toEqual([
      'README.md',
      'client/README.md',
      'package.json',
      'src/server.ts',
    ]);
    expect(tree.find((file) => file.path === 'README.md')).toEqual({
      path: 'README.md',
      bytes: Buffer.byteLength('Run `pnpm install` first.\n'),
    });
  });

  it('reads run files and scan files at the tour commit, not the later commit or the working tree', async () => {
    const runFiles = await reader().readRunFiles(repo, tourSha, ['README.md', 'package.json']);
    const scanFiles = await reader().readScanFiles(repo, tourSha, ['src/server.ts']);

    expect(runFiles.get('README.md')).toBe('Run `pnpm install` first.\n');
    expect(runFiles.get('package.json')).toContain('"dev"');
    expect(scanFiles).toEqual(new Map([['src/server.ts', '// TODO: add graceful shutdown\nexport {};\n']]));
  });

  it('skips a symbolic-link README and an invalid UTF-8 README and keeps the readable run files', async () => {
    const runFiles = await reader().readRunFiles(repo, tourSha, [
      'README.dev.md',
      'README.md',
      'client/README.md',
    ]);

    expect([...runFiles.keys()]).toEqual(['README.md']);
  });

  it('reports checkout_unavailable for an unknown commit', async () => {
    const unknown = 'f'.repeat(40);

    expect(await codeOf(reader().listTree(repo, unknown))).toBe('checkout_unavailable');
    expect(await codeOf(reader().readRunFiles(repo, unknown, ['README.md']))).toBe('checkout_unavailable');
    expect(await codeOf(reader().readScanFiles(repo, unknown, ['src/server.ts']))).toBe('checkout_unavailable');
  });

  it('reports checkout_unavailable without reading the enclosing repository when the clone has no .git', async () => {
    expect(await codeOf(reader().listTree(noGitRepo, enclosingSha))).toBe('checkout_unavailable');
    expect(await codeOf(reader().readRunFiles(noGitRepo, enclosingSha, ['README.md']))).toBe('checkout_unavailable');
    expect(await codeOf(reader().readScanFiles(noGitRepo, enclosingSha, ['README.md']))).toBe('checkout_unavailable');
  });
});

describe('hasCheckout: the one rule for not_cloned and checkout_unavailable', () => {
  it('is true only for a clone with its own .git, and false for a missing .git or an unsafe clone path', async () => {
    const git = new SimpleGitClient(cloneDir);
    expect(await hasCheckout(git, repo)).toBe(true);
    expect(await hasCheckout(git, noGitRepo)).toBe(false);
    expect(await hasCheckout(git, { owner: 'acme', name: 'absent' })).toBe(false);
    expect(await hasCheckout(git, { owner: '..', name: 'tour' })).toBe(false);
  });
});
