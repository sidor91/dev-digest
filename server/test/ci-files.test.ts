import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { strFromU8, unzipSync } from 'fflate';
import { zipFiles } from '../src/modules/ci/infrastructure/zip.js';
import { readRunnerBundle } from '../src/modules/ci/infrastructure/runner-bundle.js';
import { loadConfig } from '../src/platform/config.js';
import { buildWorkflowDocument } from '../src/modules/ci/domain/workflow.js';
import { checkWorkflowRules } from '../src/modules/ci/domain/workflow-rules.js';
import { checkWorkflowText, renderWorkflowYaml } from '../src/modules/ci/infrastructure/yaml-codec.js';
import { buildAgentManifest, renderManifestYaml } from '../src/modules/ci/infrastructure/manifest.js';
import {
  GeneratedSecretError,
  generateCiFiles,
  type CiFilesInput,
} from '../src/modules/ci/infrastructure/ci-files.js';
import { AgentManifest, CiResultArtifact } from '@devdigest/shared';

const workflowInput = {
  triggers: ['opened', 'synchronize'],
  postAs: 'github_review',
  manifestPath: '.devdigest/agents/security-reviewer.yaml',
};

describe('renderWorkflowYaml', () => {
  it('renders YAML that parses back to the generated workflow object and keeps every rule', () => {
    const document = buildWorkflowDocument(workflowInput);
    const text = renderWorkflowYaml(document);

    const parsed: unknown = parseYaml(text);
    expect(parsed).toEqual(document);
    expect(checkWorkflowRules(parsed)).toEqual([]);
  });

  it('renders byte-identical text for the same input, with a header comment and no date', () => {
    const first = renderWorkflowYaml(buildWorkflowDocument(workflowInput));
    const second = renderWorkflowYaml(buildWorkflowDocument({ ...workflowInput, triggers: ['synchronize', 'opened'] }));

    expect(second).toBe(first);
    expect(first.startsWith('#')).toBe(true);
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe('checkWorkflowText (AC-27)', () => {
  const generated = renderWorkflowYaml(buildWorkflowDocument(workflowInput));
  const rules = (text: string) => checkWorkflowText(text).map((v) => v.rule);

  it('accepts the generated workflow text', () => {
    expect(checkWorkflowText(generated)).toEqual([]);
  });

  it.each([
    ['broken syntax', 'name: [unclosed\non: pull_request\n'],
    ['a list at the top level', '- name: x\n'],
    ['a plain value at the top level', 'just text\n'],
    ['an empty text', ''],
    ['a duplicate key', `${generated}\npermissions: write-all\n`],
    ['two documents', `${generated}\n---\nname: other\n`],
  ])('reports only valid_yaml for %s', (_label, text) => {
    const violations = checkWorkflowText(text);
    expect(violations.map((v) => v.rule)).toEqual(['valid_yaml']);
    expect(violations[0]?.message).toMatch(/valid YAML/);
  });

  it('names the line of a syntax error without quoting the text', () => {
    const [violation] = checkWorkflowText('name: ok\njobs: [unclosed\n');
    expect(violation?.message).toMatch(/line \d+/i);
  });

  it('checks the rules of a parsed document and reports every broken rule', () => {
    const edited = generated
      .replace('  pull_request:\n', '  pull_request_target:\n')
      .replace('uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262', 'uses: actions/checkout@v4');
    expect(rules(edited)).toEqual(['no_pull_request_target', 'pinned_actions']);
  });

  it('reads the key "on" as text (YAML 1.2), so a pull_request_target trigger under it is found', () => {
    expect(rules('on: pull_request_target\npermissions:\n  contents: read\n  pull-requests: write\njobs: {}\n')).toEqual([
      'no_pull_request_target',
    ]);
  });
});

const agent = {
  name: 'Security Reviewer',
  provider: 'openrouter',
  model: 'anthropic/claude-sonnet-4',
  systemPrompt: 'Review for injection.\nQuote: "x" # not a comment',
  strategy: 'single-pass',
  ciFailOn: 'warning',
};

describe('agent manifest (AC-9)', () => {
  it('validates against AgentManifest and carries the agent fields at generation time', () => {
    const manifest = buildAgentManifest({ ...agent, skillSlugs: ['sql-injection', 'secrets'] });

    expect(AgentManifest.parse(manifest)).toEqual(manifest);
    expect(manifest).toEqual({
      name: 'Security Reviewer',
      provider: 'openrouter',
      model: 'anthropic/claude-sonnet-4',
      system_prompt: 'Review for injection.\nQuote: "x" # not a comment',
      skills: ['sql-injection', 'secrets'],
      strategy: 'single-pass',
      ci_fail_on: 'warning',
    });
  });

  it('refuses an agent that would give an invalid manifest', () => {
    expect(() => buildAgentManifest({ ...agent, model: '', skillSlugs: [] })).toThrow(/manifest/i);
    expect(() => buildAgentManifest({ ...agent, ciFailOn: 'sometimes', skillSlugs: [] })).toThrow(/manifest/i);
  });

  it('renders YAML that the runner can parse back into the same manifest, in a fixed key order', () => {
    const manifest = buildAgentManifest({ ...agent, name: 'x: "y"\n- z', skillSlugs: [] });
    const text = renderManifestYaml(manifest);

    expect(AgentManifest.parse(parseYaml(text))).toEqual(manifest);
    expect(text.split('\n')[0]).toMatch(/^name: /);
    expect(text).toMatch(/^skills: \[\]$/m);
    expect(renderManifestYaml(buildAgentManifest({ ...agent, name: 'x: "y"\n- z', skillSlugs: [] }))).toBe(text);
  });
});

describe('generateCiFiles (AC-8, AC-54, AC-58)', () => {
  const twoSkills = [
    { name: 'SQL Injection', body: '# SQL\nUse bound parameters.\n' },
    { name: 'sql injection', body: 'Second skill with the same slug.' },
  ];
  const generate = (over: Partial<CiFilesInput> = {}) =>
    generateCiFiles({ agent, skills: twoSkills, triggers: ['opened', 'synchronize'], postAs: 'pr_comment', secretValues: [], ...over });

  it('lists the manifest, the skills in link order, the empty memory file and the workflow; only the workflow is editable', () => {
    const { files, manifestPath } = generate();

    expect(files.map((f) => [f.path, f.editable])).toEqual([
      ['.devdigest/agents/security-reviewer.yaml', false],
      ['.devdigest/skills/sql-injection.md', false],
      ['.devdigest/skills/sql-injection-2.md', false],
      ['.devdigest/memory.jsonl', false],
      ['.github/workflows/devdigest-review.yml', true],
    ]);
    expect(manifestPath).toBe('.devdigest/agents/security-reviewer.yaml');
    expect(files[1]?.contents).toBe('# SQL\nUse bound parameters.\n');
    expect(files[2]?.contents).toBe('Second skill with the same slug.');
    expect(files[3]?.contents).toBe('');
    expect(AgentManifest.parse(parseYaml(files[0]?.contents ?? '')).skills).toEqual(['sql-injection', 'sql-injection-2']);
    expect(files[4]?.contents).toBe(
      renderWorkflowYaml(
        buildWorkflowDocument({ triggers: ['opened', 'synchronize'], postAs: 'pr_comment', manifestPath }),
      ),
    );
  });

  it('writes no skill files for an agent without skills', () => {
    const { files } = generate({ skills: [] });

    expect(files.map((f) => f.path)).toEqual([
      '.devdigest/agents/security-reviewer.yaml',
      '.devdigest/memory.jsonl',
      '.github/workflows/devdigest-review.yml',
    ]);
    expect(AgentManifest.parse(parseYaml(files[0]?.contents ?? '')).skills).toEqual([]);
  });

  it('gives identical files and digest for the same input', () => {
    const first = generate();
    const second = generate();

    expect(second).toEqual(first);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes the digest when the manifest or a skill changes, not when only the workflow choices change', () => {
    const base = generate().digest;

    expect(generate({ skills: [{ ...twoSkills[0]!, body: 'edited' }, twoSkills[1]!] }).digest).not.toBe(base);
    expect(generate({ agent: { ...agent, ciFailOn: 'critical' } }).digest).not.toBe(base);
    expect(generate({ triggers: ['reopened'], postAs: 'none' }).digest).toBe(base);
  });

  it('refuses to generate files that contain a configured secret value, naming the file but not the value', () => {
    const key = 'sk-or-v1-0123456789abcdef0123456789abcdef';
    const leak = () => generate({ agent: { ...agent, systemPrompt: `Use ${key} for calls` }, secretValues: [null, '', '   ', key] });

    expect(leak).toThrow(GeneratedSecretError);
    try {
      leak();
    } catch (error) {
      expect(error).toMatchObject({ code: 'ci_generated_secret', path: '.devdigest/agents/security-reviewer.yaml' });
      expect(String((error as Error).message)).not.toContain(key);
    }
  });

  it('ignores blank configured secret values', () => {
    expect(() => generate({ secretValues: [null, undefined, '', '  '] })).not.toThrow();
  });
});

const FIXTURE_BUNDLE = path.join(__dirname, 'fixtures', 'ci-runner-bundle');

describe('zipFiles (AC-30)', () => {
  const files = [
    { path: '.devdigest/agents/a.yaml', contents: 'name: A\n' },
    { path: '.devdigest/memory.jsonl', contents: '' },
    { path: '.github/workflows/devdigest-review.yml', contents: 'name: edited — ünïcode\n' },
  ];

  it('holds the same paths and contents, in order', () => {
    const unzipped = unzipSync(zipFiles(files));

    expect(Object.keys(unzipped)).toEqual(files.map((f) => f.path));
    expect(Object.values(unzipped).map((bytes) => strFromU8(bytes))).toEqual(files.map((f) => f.contents));
  });

  it('gives byte-identical archives for the same files, at any time', async () => {
    const first = zipFiles(files);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    expect(Buffer.from(zipFiles(files)).equals(Buffer.from(first))).toBe(true);
  });

  it('gives byte-identical archives in another time zone', () => {
    const script = `
      import { zipFiles } from ${JSON.stringify(path.join(__dirname, '..', 'src/modules/ci/infrastructure/zip.ts'))};
      import { createHash } from 'node:crypto';
      process.stdout.write(createHash('sha256').update(zipFiles(${JSON.stringify(files)})).digest('hex'));
    `;
    const hashIn = (tz: string) =>
      spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, TZ: tz },
        encoding: 'utf8',
      }).stdout;

    const utc = hashIn('UTC');
    expect(utc).toMatch(/^[0-9a-f]{64}$/);
    expect(hashIn('Pacific/Kiritimati')).toBe(utc);
  });
});

describe('CI_RUNNER_BUNDLE_DIR', () => {
  it('defaults to agent-runner/dist at the repository root', () => {
    expect(loadConfig({}).ciRunnerBundleDir).toBe(path.resolve(__dirname, '..', '..', 'agent-runner', 'dist'));
  });

  it('keeps an absolute path and resolves a relative one against the working directory', () => {
    expect(loadConfig({ CI_RUNNER_BUNDLE_DIR: FIXTURE_BUNDLE }).ciRunnerBundleDir).toBe(FIXTURE_BUNDLE);
    expect(loadConfig({ CI_RUNNER_BUNDLE_DIR: 'some/dist' }).ciRunnerBundleDir).toBe(path.resolve(process.cwd(), 'some/dist'));
  });

  it('falls back to the default for an empty value', () => {
    expect(loadConfig({ CI_RUNNER_BUNDLE_DIR: '' }).ciRunnerBundleDir).toBe(loadConfig({}).ciRunnerBundleDir);
  });
});

describe('readRunnerBundle (AC-8, AC-19)', () => {
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), 'ci-bundle-'));
  });
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  it('reads every file of the built bundle under .devdigest/runner/, sorted, with count and size', async () => {
    const bundle = await readRunnerBundle(FIXTURE_BUNDLE);
    const names = ['310.index.js', 'index.js', 'package.json'];
    const bytes = names.reduce((sum, name) => sum + statSync(path.join(FIXTURE_BUNDLE, name)).size, 0);

    expect(bundle).toEqual({
      available: true,
      files: names.map((name) => ({
        path: `.devdigest/runner/${name}`,
        contents: readFileSync(path.join(FIXTURE_BUNDLE, name), 'utf8'),
      })),
      fileCount: 3,
      totalBytes: bytes,
    });
  });

  it('reads nested folders with / separators', async () => {
    mkdirSync(path.join(scratch, 'lib', 'deep'), { recursive: true });
    writeFileSync(path.join(scratch, 'index.js'), 'a');
    writeFileSync(path.join(scratch, 'lib', 'deep', 'x.js'), 'bc');

    const bundle = await readRunnerBundle(scratch);
    expect(bundle.available && bundle.files.map((f) => f.path)).toEqual([
      '.devdigest/runner/index.js',
      '.devdigest/runner/lib/deep/x.js',
    ]);
    expect(bundle.totalBytes).toBe(3);
  });

  it.each<[string, (dir: string) => string]>([
    ['the folder is missing', (dir) => path.join(dir, 'missing')],
    ['the folder is empty', (dir) => dir],
    ['the path is a file', (dir) => (writeFileSync(path.join(dir, 'file'), 'x'), path.join(dir, 'file'))],
    ['there is no index.js', (dir) => (writeFileSync(path.join(dir, 'other.js'), 'x'), dir)],
    [
      'a file is not valid UTF-8',
      (dir) => (writeFileSync(path.join(dir, 'index.js'), 'x'), writeFileSync(path.join(dir, 'a.bin'), Buffer.from([0xff, 0xfe, 0x00])), dir),
    ],
    [
      'a file is a symbolic link',
      (dir) => (writeFileSync(path.join(dir, 'index.js'), 'x'), symlinkSync('/etc/hosts', path.join(dir, 'link.js')), dir),
    ],
  ])('is unavailable when %s', async (_label, setup) => {
    const bundle = await readRunnerBundle(setup(scratch));
    expect(bundle).toMatchObject({ available: false, fileCount: 0, totalBytes: 0 });
  });

  it('reads a configured folder that is itself a symbolic link', async () => {
    const link = path.join(scratch, 'dist-link');
    symlinkSync(FIXTURE_BUNDLE, link);
    expect(await readRunnerBundle(link)).toMatchObject({ available: true, fileCount: 3 });
  });

  it('is unavailable when the bundle is over the file count or size cap', async () => {
    writeFileSync(path.join(scratch, 'index.js'), '1234');
    writeFileSync(path.join(scratch, 'b.js'), '5678');

    expect(await readRunnerBundle(scratch, { maxFiles: 1, maxBytes: 100 })).toMatchObject({ available: false });
    expect(await readRunnerBundle(scratch, { maxFiles: 10, maxBytes: 7 })).toMatchObject({ available: false });
    expect(await readRunnerBundle(scratch, { maxFiles: 2, maxBytes: 8 })).toMatchObject({ available: true, fileCount: 2 });
  });

  it('the fixture stub writes a valid result and exits by DEVDIGEST_STUB_EXIT, without reading a secret', () => {
    for (const [exit, expected] of [['0', 0], ['1', 1]] as const) {
      const resultPath = path.join(scratch, `result-${exit}.json`);
      const run = spawnSync(process.execPath, [path.join(FIXTURE_BUNDLE, 'index.js')], {
        env: { PATH: process.env.PATH, DEVDIGEST_RESULT_PATH: resultPath, DEVDIGEST_STUB_EXIT: exit },
        encoding: 'utf8',
      });
      expect(run.status).toBe(expected);
      expect(CiResultArtifact.safeParse(JSON.parse(readFileSync(resultPath, 'utf8'))).success).toBe(true);
    }
    expect(readFileSync(path.join(FIXTURE_BUNDLE, 'index.js'), 'utf8')).not.toMatch(/OPENROUTER|GITHUB_TOKEN|secret/i);
  });
});
