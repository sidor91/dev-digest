import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CI_CHECK_NAME as SHARED_CHECK_NAME, CiPostAs, CiRunMeta, CiTrigger } from '@devdigest/shared';
import {
  AGENT_NOT_ON_BASE_NOTICE,
  CI_CHECK_NAME,
  CI_POST_AS,
  CI_TRIGGERS,
  MISSING_KEY_MESSAGE,
  NOT_INSTALLED_NOTICE,
  PINNED_ACTIONS,
} from '../src/modules/ci/domain/constants.js';
import { buildWorkflowDocument, type WorkflowDocument, type WorkflowStep } from '../src/modules/ci/domain/workflow.js';
import { hasSecretShapedValue } from '../src/modules/ci/domain/secrets.js';

const MANIFEST = '.devdigest/agents/security-reviewer.yaml';
const build = (over: Partial<{ triggers: string[]; postAs: string; manifestPath: string }> = {}) =>
  buildWorkflowDocument({
    triggers: ['opened', 'synchronize'],
    postAs: 'github_review',
    manifestPath: MANIFEST,
    ...over,
  });

/** Every string leaf of the document with its dotted path. */
function strings(value: unknown, at = ''): [string, string][] {
  if (typeof value === 'string') return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((item, i) => strings(item, `${at}.${i}`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => strings(child, at ? `${at}.${key}` : key));
  }
  return [];
}

function stepNamed(doc: WorkflowDocument, name: string): WorkflowStep {
  const step = doc.jobs.review.steps.find((s) => s.name === name);
  expect(step, `step "${name}"`).toBeDefined();
  return step!;
}

function stepIndex(doc: WorkflowDocument, name: string): number {
  return doc.jobs.review.steps.findIndex((s) => s.name === name);
}

const INSTALLED = "steps.base-config.outputs.installed == 'true'";

describe('domain constants', () => {
  it('match the shared contracts', () => {
    expect([...CI_TRIGGERS]).toEqual(CiTrigger.options);
    expect([...CI_POST_AS]).toEqual(CiPostAs.options);
    expect(CI_CHECK_NAME).toBe(SHARED_CHECK_NAME);
  });

  it('pin each external action to a full 40-character commit SHA', () => {
    for (const ref of Object.values(PINNED_ACTIONS)) expect(ref).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
  });

  it('F-2: pin the node24 releases checked with git ls-remote on 2026-12-17', () => {
    // GitHub removed Node 20 from Actions runners on 2026-09-23; the v4 pins ran on node20.
    expect(PINNED_ACTIONS).toEqual({
      checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', // v7.0.1
      setupNode: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', // v7.2.0
      uploadArtifact: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', // v7.0.2
    });
  });
});

describe('buildWorkflowDocument', () => {
  it('AC-11: triggers only on pull_request with the chosen types in canonical order', () => {
    const doc = build({ triggers: ['reopened', 'opened', 'opened'] });
    expect(doc.on).toEqual({ pull_request: { types: ['opened', 'reopened'] } });
    expect(JSON.stringify(doc)).not.toContain('pull_request_target');
  });

  it('AC-11: refuses an unknown or empty trigger list instead of guessing', () => {
    expect(() => build({ triggers: ['opened', 'issue_comment'] })).toThrow(/trigger/i);
    expect(() => build({ triggers: [] })).toThrow(/trigger/i);
  });

  it('AC-22: refuses an unknown post-as value', () => {
    expect(() => build({ postAs: 'github_review\nrun: curl evil' })).toThrow(/post/i);
  });

  it('refuses a manifest path outside .devdigest/agents', () => {
    expect(() => build({ manifestPath: '../etc/passwd' })).toThrow(/manifest/i);
    expect(() => build({ manifestPath: '.devdigest/agents/a.yaml\n' })).toThrow(/manifest/i);
  });

  it('AC-12: permissions are exactly contents read and pull-requests write, none per job', () => {
    const doc = build();
    expect(doc.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    expect(Object.keys(doc.permissions)).toEqual(['contents', 'pull-requests']);
    expect(doc.jobs.review).not.toHaveProperty('permissions');
  });

  it('AC-13: references OPENROUTER_API_KEY only as the secret expression in step env', () => {
    const doc = build();
    const mentions = strings(doc).filter(([, v]) => v.includes('OPENROUTER_API_KEY'));
    const secretRefs = mentions.filter(([, v]) => v.includes('secrets.OPENROUTER_API_KEY'));
    expect(secretRefs.length).toBeGreaterThan(0);
    for (const [at, v] of secretRefs) {
      expect(v).toBe('${{ secrets.OPENROUTER_API_KEY }}');
      expect(at).toMatch(/^jobs\.review\.steps\.\d+\.env\.OPENROUTER_API_KEY$/);
    }
    // The only other mention is the variable read in the check script and the message.
    for (const [at] of mentions.filter(([, v]) => !v.includes('secrets.'))) expect(at).toMatch(/\.run$/);
    expect(hasSecretShapedValue(doc)).toBe(false);
  });

  it('AC-14: pins every action, runs the bundled runner with node, uses no DevDigest action', () => {
    const doc = build();
    const uses = doc.jobs.review.steps.flatMap((s) => (s.uses ? [s.uses] : []));
    expect(uses).toEqual([PINNED_ACTIONS.checkout, PINNED_ACTIONS.setupNode, PINNED_ACTIONS.uploadArtifact]);
    for (const ref of uses) {
      expect(ref).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
      expect(ref.toLowerCase()).not.toContain('devdigest');
    }
    expect(stepNamed(doc, 'Review').run).toBe('node .devdigest/runner/index.js');
    // setup-node v5+ caches npm on its own when package.json names npm; the job installs nothing.
    expect(stepNamed(doc, 'Set up Node.js').with).toEqual({ 'node-version': '22', 'package-manager-cache': 'false' });
  });

  it('AC-15, AC-22: passes PR number, head SHA, repository and post-as only through env', () => {
    const doc = build({ postAs: 'pr_comment' });
    for (const [at] of strings(doc).filter(([, v]) => v.includes('${{'))) {
      expect(at).toMatch(/^(?:concurrency\.group|jobs\.review\.steps\.\d+\.env\.[A-Z_]+)$/);
    }
    for (const step of doc.jobs.review.steps) expect(step.run ?? '').not.toContain('${{');

    const review = stepNamed(doc, 'Review');
    expect(review.env).toEqual({
      OPENROUTER_API_KEY: '${{ secrets.OPENROUTER_API_KEY }}',
      GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
      PR_NUMBER: '${{ github.event.pull_request.number }}',
      DEVDIGEST_DIR: '.devdigest',
      DEVDIGEST_MANIFEST: MANIFEST,
      DEVDIGEST_RESULT_PATH: 'devdigest-result.json',
      DEVDIGEST_POST_AS: 'pr_comment',
    });
    expect(stepNamed(doc, 'Write run metadata').env).toEqual({
      DEVDIGEST_COMMIT_SHA: '${{ github.event.pull_request.head.sha }}',
      DEVDIGEST_REPOSITORY: '${{ github.repository }}',
      DEVDIGEST_PR_NUMBER: '${{ github.event.pull_request.number }}',
    });
  });

  it('AC-16: writes run metadata and uploads both files even when the review fails', () => {
    const doc = build();
    const meta = stepNamed(doc, 'Write run metadata');
    const upload = stepNamed(doc, 'Upload result');
    expect(stepIndex(doc, 'Write run metadata')).toBeGreaterThan(stepIndex(doc, 'Review'));
    expect(stepIndex(doc, 'Upload result')).toBeGreaterThan(stepIndex(doc, 'Write run metadata'));
    expect(meta.if).toBe(`always() && ${INSTALLED}`);
    expect(upload.if).toBe(`always() && ${INSTALLED}`);
    expect(upload.uses).toBe(PINNED_ACTIONS.uploadArtifact);
    expect(upload.with).toEqual({
      name: 'devdigest-result',
      path: 'devdigest-result.json\ndevdigest-run.json',
      'if-no-files-found': 'warn',
    });
  });

  it('AC-16: the metadata script writes a devdigest-run.json that passes CiRunMeta', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ci-meta-'));
    try {
      const meta = stepNamed(build(), 'Write run metadata');
      execFileSync('bash', ['-c', meta.run!], {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          DEVDIGEST_COMMIT_SHA: 'a'.repeat(40),
          DEVDIGEST_REPOSITORY: 'octo/repo',
          DEVDIGEST_PR_NUMBER: '42',
        },
      });
      const written = JSON.parse(readFileSync(path.join(dir, 'devdigest-run.json'), 'utf8'));
      expect(CiRunMeta.parse(written)).toEqual({ commit_sha: 'a'.repeat(40), repository: 'octo/repo', pr_number: 42 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AC-17: the workflow and its only job are named DevDigest Review', () => {
    const doc = build();
    expect(doc.name).toBe('DevDigest Review');
    expect(Object.keys(doc.jobs)).toEqual(['review']);
    expect(doc.jobs.review.name).toBe('DevDigest Review');
    expect(doc.jobs.review['runs-on']).toBe('ubuntu-latest');
  });

  it('AC-64: the review job stops after 15 minutes', () => {
    expect(build().jobs.review['timeout-minutes']).toBe(15);
  });

  it('AC-65: one concurrency group per pull request cancels the older review', () => {
    expect(build().concurrency).toEqual({
      group: 'devdigest-review-${{ github.event.pull_request.number }}',
      'cancel-in-progress': true,
    });
  });

  it('AC-63, AC-66, AC-18: restores base config first and gates every later step on it', () => {
    const doc = build();
    const names = doc.jobs.review.steps.map((s) => s.name);
    expect(names).toEqual([
      'Checkout',
      'Use DevDigest config from the base commit',
      'Check the OpenRouter key and fork',
      'Set up Node.js',
      'Review',
      'Write run metadata',
      'Upload result',
    ]);
    const base = stepNamed(doc, 'Use DevDigest config from the base commit');
    expect(base.id).toBe('base-config');
    expect(base.env).toEqual({
      BASE_SHA: '${{ github.event.pull_request.base.sha }}',
      DEVDIGEST_MANIFEST: MANIFEST,
      GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
    });
    expect(base.if).toBeUndefined();
    for (const name of ['Check the OpenRouter key and fork', 'Set up Node.js', 'Review']) {
      expect(stepNamed(doc, name).if).toBe(INSTALLED);
    }
    expect(stepNamed(doc, 'Check the OpenRouter key and fork').env).toEqual({
      OPENROUTER_API_KEY: '${{ secrets.OPENROUTER_API_KEY }}',
      HEAD_REPO: '${{ github.event.pull_request.head.repo.full_name }}',
      BASE_REPO: '${{ github.repository }}',
    });
  });

  it('checks out without leaving the token in the Git config', () => {
    expect(stepNamed(build(), 'Checkout').with).toEqual({ 'persist-credentials': 'false' });
  });

  it('is deterministic for the same inputs', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });
});

// ---------------------------------------------------------------------------
// The two fixed scripts, run for real with bash and git (AC-18, AC-63, AC-66).
// ---------------------------------------------------------------------------

describe('secret and fork check script (AC-18)', () => {
  const key = `sk-or-v1-${'f'.repeat(64)}`;
  const run = (env: Record<string, string>) => {
    const script = stepNamed(build(), 'Check the OpenRouter key and fork').run!;
    return spawnSync('bash', ['-c', script], { env: { PATH: process.env.PATH!, ...env }, encoding: 'utf8' });
  };

  it('fails with the AC-18 message when the key is empty', () => {
    const result = run({ OPENROUTER_API_KEY: '', HEAD_REPO: 'octo/repo', BASE_REPO: 'octo/repo' });
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain(MISSING_KEY_MESSAGE);
  });

  it('fails with the AC-18 message for a fork, without printing the key', () => {
    const result = run({ OPENROUTER_API_KEY: key, HEAD_REPO: 'someone/repo', BASE_REPO: 'octo/repo' });
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain(MISSING_KEY_MESSAGE);
    expect(result.stdout + result.stderr).not.toContain(key);
  });

  it('treats a deleted head repository as a fork', () => {
    const result = run({ OPENROUTER_API_KEY: key, HEAD_REPO: '', BASE_REPO: 'octo/repo' });
    expect(result.status).toBe(1);
  });

  it('passes silently for a same-repository pull request with a key', () => {
    const result = run({ OPENROUTER_API_KEY: key, HEAD_REPO: 'octo/repo', BASE_REPO: 'octo/repo' });
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(key);
  });
});

describe('base config script (AC-63, AC-66)', () => {
  let root: string;
  let origin: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    }).trim();
  const write = (dir: string, file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ci-base-'));
    origin = path.join(root, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** Commits `base` files, then `head` files on top; clones the head shallowly as checkout does. */
  function prCheckout(name: string, base: Record<string, string>, head: Record<string, string>) {
    git(origin, 'rm', '-rq', '--ignore-unmatch', '.');
    for (const [file, text] of Object.entries(base)) write(origin, file, text);
    write(origin, `${name}.txt`, name);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', `base ${name}`);
    const baseSha = git(origin, 'rev-parse', 'HEAD');
    for (const [file, text] of Object.entries(head)) write(origin, file, text);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', `head ${name}`);
    const work = path.join(root, `work-${name}`);
    git(root, 'clone', '-q', '--depth=1', `file://${origin}`, work);
    return { work, baseSha };
  }

  const TOKEN = `ghs_${'T'.repeat(36)}`;

  /** Runs the step's script with the step's own fixed env values, the given base SHA and a fake token. */
  function runScript(
    work: string,
    baseSha: string,
    manifestPath = '.devdigest/agents/a.yaml',
    extraEnv: Record<string, string> = {},
  ) {
    const output = path.join(work, '..', `${path.basename(work)}.out`);
    writeFileSync(output, '');
    const step = stepNamed(build({ manifestPath }), 'Use DevDigest config from the base commit');
    const fixedEnv = Object.fromEntries(Object.entries(step.env ?? {}).filter(([, v]) => !v.includes('${{')));
    const result = spawnSync('bash', ['-c', step.run!], {
      cwd: work,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH!,
        HOME: root,
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_TOKEN: TOKEN,
        ...fixedEnv,
        ...extraEnv,
        BASE_SHA: baseSha,
        GITHUB_OUTPUT: output,
      },
    });
    return { ...result, outputs: readFileSync(output, 'utf8') };
  }

  const installedBase = { '.devdigest/agents/a.yaml': 'base manifest', '.devdigest/runner/index.js': 'base runner' };

  it('replaces the pull request’s .devdigest with the base commit’s copy', () => {
    const { work, baseSha } = prCheckout('installed', installedBase, {
      '.devdigest/agents/a.yaml': 'PR manifest',
      '.devdigest/skills/evil.md': 'PR skill',
    });
    expect(readFileSync(path.join(work, '.devdigest/agents/a.yaml'), 'utf8')).toBe('PR manifest');
    const result = runScript(work, baseSha);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toContain('installed=true');
    expect(result.outputs).not.toContain('installed=false');
    expect(readFileSync(path.join(work, '.devdigest/agents/a.yaml'), 'utf8')).toBe('base manifest');
    expect(readFileSync(path.join(work, '.devdigest/runner/index.js'), 'utf8')).toBe('base runner');
    expect(existsSync(path.join(work, '.devdigest/skills/evil.md'))).toBe(false);
  });

  it('ends with the AC-66 notice and installed=false when the base has no .devdigest', () => {
    const { work, baseSha } = prCheckout('fresh', { 'README.md': 'x' }, { '.devdigest/agents/a.yaml': 'install PR' });
    const result = runScript(work, baseSha);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toContain('installed=false');
    expect(result.stdout).toContain(`::notice::${NOT_INSTALLED_NOTICE}`);
  });

  it('authenticates only its own fetch with the token, without printing or storing it', () => {
    // checkout runs with persist-credentials: false, so a private repository needs the token here.
    const { work, baseSha } = prCheckout('auth', installedBase, { 'x.txt': 'x' });
    const realGit = execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const bin = path.join(root, 'shim-bin');
    const log = path.join(root, 'fetch-config.log');
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      path.join(bin, 'git'),
      [
        '#!/bin/bash',
        'if [ "$1" = fetch ]; then',
        '  printf "%s\\n%s\\n%s\\n" "${GIT_CONFIG_COUNT:-}" "${GIT_CONFIG_KEY_0:-}" "${GIT_CONFIG_VALUE_0:-}" > "$FETCH_LOG"',
        'fi',
        `exec "${realGit}" "$@"`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const result = runScript(work, baseSha, '.devdigest/agents/a.yaml', {
      PATH: `${bin}:${process.env.PATH}`,
      FETCH_LOG: log,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toContain('installed=true');

    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    expect(readFileSync(log, 'utf8')).toBe(`1\nhttp.https://github.com/.extraheader\nAUTHORIZATION: basic ${basic}\n`);
    for (const secret of [TOKEN, basic]) {
      expect(result.stdout + result.stderr).not.toContain(secret);
      expect(readFileSync(path.join(work, '.git/config'), 'utf8')).not.toContain(secret);
    }
  });

  it('F-3: ends with a notice and installed=false when the base has .devdigest but not this agent', () => {
    // An install pull request that replaces the agent or renames it (new slug).
    const { work, baseSha } = prCheckout('renamed', installedBase, {
      '.devdigest/agents/b.yaml': 'new agent',
    });
    const result = runScript(work, baseSha, '.devdigest/agents/b.yaml');
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toContain('installed=false');
    expect(result.outputs).not.toContain('installed=true');
    expect(result.stdout).toContain(`::notice::${AGENT_NOT_ON_BASE_NOTICE}`);
  });

  it('F-3: ends with a notice and installed=false when the base has the manifest but no runner', () => {
    const { work, baseSha } = prCheckout(
      'no-runner',
      { '.devdigest/agents/a.yaml': 'base manifest' },
      { '.devdigest/runner/index.js': 'PR runner' },
    );
    const result = runScript(work, baseSha);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toContain('installed=false');
    expect(result.outputs).not.toContain('installed=true');
    expect(result.stdout).toContain(`::notice::${AGENT_NOT_ON_BASE_NOTICE}`);
  });
});
