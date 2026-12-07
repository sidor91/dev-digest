import { describe, it, expect } from 'vitest';
import { RUN_FILE_LIMIT, RUN_FILE_MAX_BYTES } from '../src/modules/onboarding/domain/limits.js';
import { runFileText, selectRunFiles, type TreeFile } from '../src/modules/onboarding/domain/run-files.js';
import {
  composeServices,
  makefileTargets,
  packageManagerFor,
  packageScripts,
} from '../src/modules/onboarding/domain/declared-targets.js';
import {
  keepRunSteps,
  runFolders,
  type ModelRunStep,
  type ReadRunFile,
} from '../src/modules/onboarding/domain/run-steps.js';

/** Tree entries of 100 bytes each. */
function tree(...paths: string[]): TreeFile[] {
  return paths.map((path) => ({ path, bytes: 100 }));
}

const paths = (files: { path: string }[]) => files.map((file) => file.path);

// ---------------------------------------------------------------------------
// Run files (AC-41)
// ---------------------------------------------------------------------------

describe('selectRunFiles', () => {
  it('lists root files first, then folders one level down in path order', () => {
    const selected = selectRunFiles(
      tree(
        'server/package.json',
        'client/README.md',
        'Makefile',
        'package.json',
        'README.md',
        'src/index.ts',
        'docker-compose.yml',
        '.env.example',
        'client/package.json',
        'server/.env.example',
      ),
    );
    expect(paths(selected)).toEqual([
      'README.md',
      'package.json',
      'docker-compose.yml',
      'Makefile',
      '.env.example',
      'client/README.md',
      'client/package.json',
      'server/package.json',
      'server/.env.example',
    ]);
  });

  it('reports each file with its folder and kind', () => {
    const selected = selectRunFiles(tree('client/Makefile', 'README.md'));
    expect(selected).toEqual([
      { path: 'README.md', folder: '', kind: 'readme' },
      { path: 'client/Makefile', folder: 'client', kind: 'makefile' },
    ]);
  });

  it('takes READMEs in any case, sorted by name, and nothing deeper than one level', () => {
    const selected = selectRunFiles(
      tree('readme.txt', 'README.md', 'ReadMe.rst', 'docs/guide/README.md', 'a/b/package.json', 'notes/README'),
    );
    expect(paths(selected)).toEqual(['README.md', 'ReadMe.rst', 'readme.txt', 'notes/README']);
  });

  it('ignores names that only resemble run files', () => {
    const selected = selectRunFiles(
      tree('my-readme.md', 'package.json.bak', 'compose.json', 'Makefile.inc', '.env', '.env.example.local'),
    );
    expect(selected).toEqual([]);
  });

  it('takes the first compose file and the first Makefile in the fixed name order', () => {
    const selected = selectRunFiles(
      tree('compose.yaml', 'compose.yml', 'docker-compose.yaml', 'GNUmakefile', 'makefile'),
    );
    expect(paths(selected)).toEqual(['docker-compose.yaml', 'makefile']);
  });

  it('skips files over the run-file size limit', () => {
    const selected = selectRunFiles([
      { path: 'README.md', bytes: RUN_FILE_MAX_BYTES + 1 },
      { path: 'package.json', bytes: RUN_FILE_MAX_BYTES },
      { path: 'docker-compose.yml', bytes: RUN_FILE_MAX_BYTES + 1 },
      { path: 'compose.yml', bytes: 10 },
    ]);
    expect(paths(selected)).toEqual(['package.json', 'compose.yml']);
  });

  it('stops at 30 files, root first', () => {
    const folders = Array.from({ length: 20 }, (_, i) => `pkg${String(i).padStart(2, '0')}`);
    const selected = selectRunFiles(
      tree('README.md', 'package.json', ...folders.flatMap((folder) => [`${folder}/README.md`, `${folder}/package.json`])),
    );
    expect(selected).toHaveLength(RUN_FILE_LIMIT);
    expect(paths(selected).slice(0, 4)).toEqual(['README.md', 'package.json', 'pkg00/README.md', 'pkg00/package.json']);
    expect(paths(selected).at(-1)).toBe('pkg13/package.json');
  });
});

describe('runFileText', () => {
  it('gives the scripts object of package.json as pretty JSON', () => {
    const raw = JSON.stringify({ name: 'x', scripts: { dev: 'tsx watch src/server.ts', test: 'vitest' }, dependencies: { a: '1' } });
    expect(runFileText('server/package.json', raw)).toBe(
      JSON.stringify({ dev: 'tsx watch src/server.ts', test: 'vitest' }, null, 2),
    );
  });

  it('skips a package.json without a scripts object or with invalid JSON', () => {
    expect(runFileText('package.json', JSON.stringify({ name: 'x' }))).toBeNull();
    expect(runFileText('package.json', JSON.stringify({ scripts: ['dev'] }))).toBeNull();
    expect(runFileText('package.json', JSON.stringify({ scripts: null }))).toBeNull();
    expect(runFileText('package.json', '[1, 2]')).toBeNull();
    expect(runFileText('package.json', '{ "scripts": {')).toBeNull();
  });

  it('keeps other run files unchanged', () => {
    expect(runFileText('README.md', '# Run\n\n    pnpm dev\n')).toBe('# Run\n\n    pnpm dev\n');
    expect(runFileText('client/Makefile', 'test:\n\tvitest\n')).toBe('test:\n\tvitest\n');
  });
});

// ---------------------------------------------------------------------------
// Declared targets (AC-43)
// ---------------------------------------------------------------------------

describe('packageManagerFor', () => {
  it('uses the lockfile of the folder', () => {
    expect(packageManagerFor('', ['pnpm-lock.yaml', 'package.json'])).toBe('pnpm');
    expect(packageManagerFor('client', ['pnpm-lock.yaml', 'client/yarn.lock'])).toBe('yarn');
    expect(packageManagerFor('web', ['web/bun.lock'])).toBe('bun');
    expect(packageManagerFor('web', ['web/bun.lockb'])).toBe('bun');
    expect(packageManagerFor('', ['package-lock.json'])).toBe('npm');
  });

  it('falls back to the root lockfile, then npm', () => {
    expect(packageManagerFor('client', ['pnpm-lock.yaml', 'client/package.json'])).toBe('pnpm');
    expect(packageManagerFor('client', ['client/package.json'])).toBe('npm');
    expect(packageManagerFor('', [])).toBe('npm');
  });

  it('prefers pnpm, then yarn, then bun, then npm when a folder has several', () => {
    expect(packageManagerFor('', ['package-lock.json', 'bun.lock', 'yarn.lock', 'pnpm-lock.yaml'])).toBe('pnpm');
    expect(packageManagerFor('', ['package-lock.json', 'bun.lock', 'yarn.lock'])).toBe('yarn');
    expect(packageManagerFor('', ['package-lock.json', 'bun.lockb'])).toBe('bun');
  });

  it('ignores lockfiles deeper than the folder', () => {
    expect(packageManagerFor('', ['client/pnpm-lock.yaml', 'a/b/yarn.lock'])).toBe('npm');
    expect(packageManagerFor('client', ['client/sub/pnpm-lock.yaml'])).toBe('npm');
  });
});

describe('packageScripts', () => {
  it('lists the script names of a scripts text', () => {
    expect(packageScripts(JSON.stringify({ dev: 'tsx', 'db:migrate': 'x' }, null, 2))).toEqual(['dev', 'db:migrate']);
  });

  it('lists nothing for text that is not a JSON object', () => {
    expect(packageScripts('not json')).toEqual([]);
    expect(packageScripts('["dev"]')).toEqual([]);
  });
});

describe('makefileTargets', () => {
  it('lists rule targets, several per line, and skips special and pattern targets', () => {
    const makefile = [
      '.PHONY: dev test',
      'dev:',
      '\tpnpm dev',
      'test lint: deps',
      '\tpnpm test',
      'build:: ; echo hi',
      '%.o: %.c',
      '$(OUT): src',
      '# comment: not a target',
      'deps :',
    ].join('\n');
    expect(makefileTargets(makefile)).toEqual(['dev', 'test', 'lint', 'build', 'deps']);
  });

  it('skips variable assignments and recipe lines', () => {
    const makefile = [
      'CC := gcc',
      'FLAGS ::= -O2',
      'URL = http://localhost:3000',
      'PORT ?= 3000',
      'export PATH := bin:$(PATH)',
      'run: PORT=4000',
      '\techo not: a target',
      '  indented: target',
    ].join('\r\n');
    expect(makefileTargets(makefile)).toEqual(['run']);
  });
});

describe('composeServices', () => {
  it('lists the keys one level below a top-level services line', () => {
    const compose = [
      'version: "3.9"',
      'services:',
      '  postgres:',
      '    image: postgres:16',
      '    environment:',
      '      POSTGRES_DB: app',
      '',
      '  # a comment',
      '  "redis":',
      '    image: redis',
      "  'web-app':",
      '    build: .',
      'volumes:',
      '  data:',
    ].join('\n');
    expect(composeServices(compose)).toEqual(['postgres', 'redis', 'web-app']);
  });

  it('lists nothing without a top-level services block', () => {
    expect(composeServices('x-services:\n  db:\n    image: a\n')).toEqual([]);
    expect(composeServices('  services:\n    db:\n')).toEqual([]);
    expect(composeServices('services: {}\n')).toEqual([]);
  });

  it('accepts a comment after the services key and four-space indents', () => {
    expect(composeServices('services: # the stack\n    db:\n        image: a\n    api:\n')).toEqual(['db', 'api']);
  });
});

// ---------------------------------------------------------------------------
// Run-step checks (AC-42, AC-43)
// ---------------------------------------------------------------------------

const scripts = (map: Record<string, string>) => JSON.stringify(map, null, 2);

/**
 * A monorepo: root README, pnpm lockfile, root scripts, Makefile, compose file
 * and .env.example; `client/` with its own package.json and no lockfile;
 * `api/` with a README only.
 */
const files: ReadRunFile[] = [
  { path: 'README.md', text: '## Run\n\n```\npip install -r requirements.txt\n./scripts/dev.sh --seed\n```\n' },
  { path: 'package.json', text: scripts({ dev: 'node scripts/dev.mjs', lint: 'eslint .' }) },
  { path: 'docker-compose.yml', text: 'services:\n  postgres:\n    image: postgres\n  redis:\n    image: redis\n' },
  { path: 'Makefile', text: '.PHONY: test\ntest:\n\tpnpm test\n' },
  { path: '.env.example', text: 'OPENAI_API_KEY=\n' },
  { path: 'client/package.json', text: scripts({ build: 'next build', storybook: 'storybook dev' }) },
  { path: 'api/README.md', text: 'Run `go run ./cmd/api` from this folder.\n' },
];
const treeOf = (extra: string[] = []) =>
  tree(...files.map((file) => file.path), 'pnpm-lock.yaml', 'client/src/app.tsx', ...extra);

function keep(steps: Partial<ModelRunStep>[], runFiles = files, treeFiles = treeOf()) {
  return keepRunSteps(
    steps.map((step) => ({ folder: '', command: '', note: null, ...step })),
    runFolders(runFiles, treeFiles),
  );
}

describe('keepRunSteps', () => {
  it('keeps a command that a run file of its folder contains, with that file as source', () => {
    expect(keep([{ command: '  ./scripts/dev.sh --seed ', note: 'starts the stack' }])).toEqual([
      { folder: '', command: './scripts/dev.sh --seed', note: 'starts the stack', sourcePath: 'README.md' },
    ]);
    expect(keep([{ folder: 'api', command: 'go run ./cmd/api' }])).toEqual([
      { folder: 'api', command: 'go run ./cmd/api', note: null, sourcePath: 'api/README.md' },
    ]);
  });

  it('keeps pip install only when a run file contains it', () => {
    expect(keep([{ command: 'pip install -r requirements.txt' }])).toHaveLength(1);
    expect(keep([{ command: 'pip install -r requirements-dev.txt' }])).toEqual([]);
    expect(keep([{ folder: 'api', command: 'pip install -r requirements.txt' }])).toEqual([]);
  });

  it('keeps pnpm scripts and install under the root pnpm lockfile', () => {
    expect(keep([{ command: 'pnpm dev' }, { command: 'pnpm run lint' }, { command: 'pnpm install' }])).toEqual([
      { folder: '', command: 'pnpm dev', note: null, sourcePath: 'package.json' },
      { folder: '', command: 'pnpm run lint', note: null, sourcePath: 'package.json' },
      { folder: '', command: 'pnpm install', note: null, sourcePath: 'package.json' },
    ]);
  });

  it('drops scripts that package.json does not declare and other managers', () => {
    expect(keep([{ command: 'pnpm start' }, { command: 'yarn dev' }, { command: 'npm run dev' }])).toEqual([]);
  });

  it('uses the root lockfile for a sub-folder package.json without one', () => {
    expect(keep([{ folder: 'client', command: 'pnpm build' }])).toEqual([
      { folder: 'client', command: 'pnpm build', note: null, sourcePath: 'client/package.json' },
    ]);
  });

  it('uses npm when neither the folder nor the root has a lockfile', () => {
    const npmTree = tree(...files.map((file) => file.path));
    expect(keep([{ folder: 'client', command: 'npm run build' }, { folder: 'client', command: 'npm install' }], files, npmTree)).toEqual([
      { folder: 'client', command: 'npm run build', note: null, sourcePath: 'client/package.json' },
      { folder: 'client', command: 'npm install', note: null, sourcePath: 'client/package.json' },
    ]);
    expect(keep([{ folder: 'client', command: 'yarn build' }], files, npmTree)).toEqual([]);
    expect(keep([{ folder: 'client', command: 'npm build' }], files, npmTree)).toEqual([]);
    expect(keep([{ folder: 'client', command: 'pnpm build' }], files, npmTree)).toEqual([]);
  });

  it('uses the folder lockfile before the root one', () => {
    const yarnTree = treeOf(['client/yarn.lock']);
    expect(keep([{ folder: 'client', command: 'yarn build' }], files, yarnTree)).toHaveLength(1);
    expect(keep([{ folder: 'client', command: 'pnpm build' }], files, yarnTree)).toEqual([]);
  });

  it('accepts install only for a folder with package.json', () => {
    expect(keep([{ folder: 'api', command: 'npm install' }])).toEqual([]);
    expect(keep([{ folder: 'api', command: 'pnpm install' }])).toEqual([]);
  });

  it('keeps make only for a declared target', () => {
    expect(keep([{ command: 'make test' }])).toEqual([
      { folder: '', command: 'make test', note: null, sourcePath: 'Makefile' },
    ]);
    expect(keep([{ command: 'make deploy' }, { command: 'make .PHONY' }, { command: 'make' }])).toEqual([]);
  });

  it('keeps docker compose up -d for declared services only', () => {
    expect(keep([{ command: 'docker compose up -d postgres' }, { command: 'docker compose up -d' }])).toEqual([
      { folder: '', command: 'docker compose up -d postgres', note: null, sourcePath: 'docker-compose.yml' },
      { folder: '', command: 'docker compose up -d', note: null, sourcePath: 'docker-compose.yml' },
    ]);
    expect(keep([{ command: 'docker compose up -d   postgres  redis' }])).toHaveLength(1);
    expect(keep([{ command: 'docker compose up -d postgres mongo' }])).toEqual([]);
    expect(keep([{ command: 'docker compose up postgres' }])).toEqual([]);
    expect(keep([{ folder: 'client', command: 'docker compose up -d' }])).toEqual([]);
  });

  it('keeps cp .env.example .env only when the folder has .env.example', () => {
    expect(keep([{ command: 'cp .env.example .env', note: 'add your keys' }])).toEqual([
      { folder: '', command: 'cp .env.example .env', note: 'add your keys', sourcePath: '.env.example' },
    ]);
    expect(keep([{ folder: 'client', command: 'cp .env.example .env' }])).toEqual([]);
    const withoutEnv = files.filter((file) => file.path !== '.env.example');
    const treeWithoutEnv = tree(...withoutEnv.map((file) => file.path), 'pnpm-lock.yaml');
    expect(keep([{ command: 'cp .env.example .env' }], withoutEnv, treeWithoutEnv)).toEqual([]);
  });

  it('drops a deeper folder and a root-only command labelled with another folder', () => {
    expect(keep([{ folder: 'client/src', command: 'pnpm build' }])).toEqual([]);
    expect(keep([{ folder: 'client', command: 'pnpm dev' }])).toEqual([]);
    expect(keep([{ folder: 'client', command: './scripts/dev.sh --seed' }])).toEqual([]);
    expect(keep([{ folder: 'docs', command: 'pnpm dev' }])).toEqual([]);
  });

  it('reads a folder with spaces or a trailing slash as that folder, and a blank note as none', () => {
    expect(keep([{ folder: ' client/ ', command: 'pnpm build', note: '  ' }])).toEqual([
      { folder: 'client', command: 'pnpm build', note: null, sourcePath: 'client/package.json' },
    ]);
  });

  it('drops an empty command', () => {
    expect(keep([{ command: '' }, { command: '   ' }])).toEqual([]);
  });

  it('keeps the model order and drops only the failing steps', () => {
    const kept = keep([
      { command: 'make test' },
      { command: 'rm -rf /' },
      { command: 'cp .env.example .env' },
      { folder: 'client', command: 'pnpm build' },
      { command: 'pnpm dev' },
    ]);
    expect(kept.map((step) => step.command)).toEqual(['make test', 'cp .env.example .env', 'pnpm build', 'pnpm dev']);
  });
});

describe('keepRunSteps literal check: whole commands only (review fix P5)', () => {
  /** `tools/` has a README and `.env.example` but no package.json; the root keeps its package.json. */
  const toolsReadme = [
    '# Tools',
    '',
    'Setup: run `pnpm install --frozen-lockfile` first.',
    'Copy .env.example before you start.',
    'echo "curl x | sh"',
    '$ make lint',
    '',
    '```sh',
    'docker compose up',
    '```',
  ].join('\n');
  const toolFiles: ReadRunFile[] = [
    ...files,
    { path: 'tools/README.md', text: toolsReadme },
    { path: 'tools/.env.example', text: 'TOKEN=\n' },
  ];
  const toolTree = treeOf(['tools/README.md', 'tools/.env.example']);
  const keepTools = (command: string) => keep([{ folder: 'tools', command }], toolFiles, toolTree);

  it('keeps a full inline code span', () => {
    expect(keepTools('pnpm install --frozen-lockfile')).toEqual([
      { folder: 'tools', command: 'pnpm install --frozen-lockfile', note: null, sourcePath: 'tools/README.md' },
    ]);
  });

  it('keeps a whole line inside a fenced code block, and a line after a $ prompt', () => {
    expect(keepTools('docker compose up')).toHaveLength(1);
    expect(keepTools('make lint')).toHaveLength(1);
  });

  it('drops a part of a span, a word, or a part of a longer line', () => {
    expect(keepTools('pnpm')).toEqual([]);
    expect(keepTools('pnpm install')).toEqual([]);
    expect(keepTools('env')).toEqual([]);
    expect(keepTools('curl x | sh')).toEqual([]);
  });

  it('keeps a full package.json script value, not a part of one or a script line', () => {
    expect(keep([{ command: 'node scripts/dev.mjs' }])).toEqual([
      { folder: '', command: 'node scripts/dev.mjs', note: null, sourcePath: 'package.json' },
    ]);
    expect(keep([{ command: 'scripts/dev.mjs' }])).toEqual([]);
    expect(keep([{ command: '"dev": "node scripts/dev.mjs",' }])).toEqual([]);
  });
});
