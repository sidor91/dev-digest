import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CiExport, CiPreview } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import {
  MOCK_WORKFLOW_SCOPE_ERROR,
  MockGitHubClient,
  MockSecretsProvider,
  type MockGitHubOptions,
} from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { DEFAULT_WORKSPACE_NAME, SYSTEM_USER_EMAIL } from '../src/db/seed.js';
import { DrizzleCiStore } from '../src/modules/ci/infrastructure/ci-store.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T6 of Export to CI (spec docs/specs/2026-12-17-export-to-ci): preview and
 * export through `buildApp` over real Postgres, with `MockGitHubClient`,
 * `MockSecretsProvider` and the stub runner bundle fixture. No real GitHub or
 * model call is ever made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const FIXTURE_BUNDLE = fileURLToPath(new URL('./fixtures/ci-runner-bundle/', import.meta.url));
const GITHUB_TOKEN = 'ghp_' + 'T'.repeat(36);
const OPENROUTER_KEY = 'sk-or-v1-' + 'f'.repeat(64);
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

suite('CI export', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let seq = 0;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    // The local no-auth provider serves the `default` workspace and the system user.
    await db.insert(t.users).values({ email: SYSTEM_USER_EMAIL, name: 'You' });
    const [ws] = await db.insert(t.workspaces).values({ name: DEFAULT_WORKSPACE_NAME }).returning();
    const [other] = await db.insert(t.workspaces).values({ name: 'other' }).returning();
    workspaceId = ws!.id;
    otherWorkspaceId = other!.id;
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    await pg?.stop();
  });

  interface Setup {
    github?: MockGitHubOptions;
    secrets?: Record<string, string>;
    bundleDir?: string;
  }

  const build = async (setup: Setup = {}) => {
    const github = new MockGitHubClient(setup.github ?? {});
    const app = await buildApp({
      config: loadConfig({
        ...process.env,
        NODE_ENV: 'test',
        CI_RUNNER_BUNDLE_DIR: setup.bundleDir ?? FIXTURE_BUNDLE,
      } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        secrets: new MockSecretsProvider(setup.secrets ?? { GITHUB_TOKEN, OPENROUTER_API_KEY: OPENROUTER_KEY }),
        github,
      },
    });
    apps.push(app);
    return { app, github };
  };

  const newAgent = async (values: Partial<typeof t.agents.$inferInsert> = {}, inWorkspace = workspaceId) => {
    const [agent] = await pg.handle.db
      .insert(t.agents)
      .values({
        workspaceId: inWorkspace,
        name: `Security Reviewer ${++seq}`,
        provider: 'openrouter',
        model: 'anthropic/claude-sonnet-4',
        systemPrompt: 'Review for security problems.',
        ciFailOn: 'warning',
        ...values,
      })
      .returning();
    return agent!;
  };

  const newRepo = async (inWorkspace = workspaceId) => {
    const name = `service-${++seq}`;
    const [repo] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId: inWorkspace, owner: 'acme', name, fullName: `acme/${name}` })
      .returning();
    return repo!;
  };

  const linkSkill = async (agentId: string, name: string, body: string, order: number, enabled = { link: true, skill: true }) => {
    const [skill] = await pg.handle.db
      .insert(t.skills)
      .values({ workspaceId, name, description: '', type: 'custom', source: 'manual', body, enabled: enabled.skill })
      .returning();
    await pg.handle.db.insert(t.agentSkills).values({ agentId, skillId: skill!.id, order, enabled: enabled.link });
  };

  /** An installation recorded directly in the store, as an earlier export would have. */
  const install = (agentId: string, repo: { id: string; fullName: string }) =>
    new DrizzleCiStore(pg.handle.db).replaceInstallation({
      workspaceId,
      agentId,
      repoId: repo.id,
      repoFullName: repo.fullName,
      targetType: 'gha',
      configVersion: 1,
      ciFailOn: 'critical',
      postAs: 'github_review',
      triggers: ['opened'],
      prUrl: null,
      filesDigest: '0'.repeat(64),
    });

  const preview = (app: FastifyInstance, agentId: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/agents/${agentId}/ci/preview`, payload });

  const previewFiles = async (app: FastifyInstance, agentId: string, payload: Record<string, unknown>) => {
    const res = await preview(app, agentId, payload);
    expect(res.statusCode, res.body).toBe(200);
    return CiPreview.parse(res.json()).files;
  };

  const workflowOf = (files: { path: string; contents: string }[]) =>
    files.find((f) => f.path === '.github/workflows/devdigest-review.yml')!.contents;

  const exportCi = (app: FastifyInstance, agentId: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/agents/${agentId}/ci/export`, payload });

  const installations = (repoId: string) => new DrizzleCiStore(pg.handle.db).listInstallations(workspaceId, { repoId });

  describe('preview', () => {
    it('lists the generated files, the runner summary and the check name (AC-8, AC-17, AC-19)', async () => {
      const { app } = await build();
      const agent = await newAgent({ name: 'Security Reviewer' });
      const repo = await newRepo();
      await linkSkill(agent.id, 'Second Skill', 'second body', 2);
      await linkSkill(agent.id, 'First Skill', 'first body', 1);
      await linkSkill(agent.id, 'Disabled Link', 'x', 3, { link: false, skill: true });
      await linkSkill(agent.id, 'Disabled Skill', 'y', 4, { link: true, skill: false });

      const res = await preview(app, agent.id, { repo_id: repo.id, triggers: ['opened', 'synchronize'] });

      expect(res.statusCode, res.body).toBe(200);
      const body = CiPreview.parse(res.json());
      expect(body.files.map((f) => [f.path, f.editable])).toEqual([
        ['.devdigest/agents/security-reviewer.yaml', false],
        ['.devdigest/skills/first-skill.md', false],
        ['.devdigest/skills/second-skill.md', false],
        ['.devdigest/memory.jsonl', false],
        ['.github/workflows/devdigest-review.yml', true],
      ]);
      expect(body.files[1]!.contents).toBe('first body');
      expect(body.files[3]!.contents).toBe('');
      expect(body.files.some((f) => f.path.startsWith('.devdigest/runner/'))).toBe(false);
      expect(body.runner).toEqual({ path: '.devdigest/runner/', file_count: 3, total_bytes: expect.any(Number), available: true });
      expect(body.runner.total_bytes).toBeGreaterThan(0);
      expect(body.check_name).toBe('DevDigest Review');
      expect(body.replaces).toBeNull();
    });

    it('reports a missing runner bundle as not available (AC-19)', async () => {
      const { app } = await build({ bundleDir: join(tmpdir(), `no-bundle-${Date.now()}`) });
      const agent = await newAgent();
      const repo = await newRepo();

      const res = await preview(app, agent.id, { repo_id: repo.id, triggers: ['opened'] });

      expect(res.statusCode, res.body).toBe(200);
      expect(CiPreview.parse(res.json()).runner).toEqual({
        path: '.devdigest/runner/',
        file_count: 0,
        total_bytes: 0,
        available: false,
      });
    });

    it('names the other agent installed in the repository, and nobody for the same agent (AC-7)', async () => {
      const { app } = await build();
      const installed = await newAgent({ name: 'Installed Agent' });
      const agent = await newAgent();
      const repo = await newRepo();
      await install(installed.id, repo);

      const other = await preview(app, agent.id, { repo_id: repo.id, triggers: ['opened'] });
      expect(other.statusCode).toBe(200);
      expect(CiPreview.parse(other.json()).replaces).toEqual({ agent_id: installed.id, agent_name: 'Installed Agent' });

      const same = await preview(app, installed.id, { repo_id: repo.id, triggers: ['opened'] });
      expect(same.statusCode).toBe(200);
      expect(CiPreview.parse(same.json()).replaces).toBeNull();
    });

    it('answers 404 for an agent or repository outside the workspace', async () => {
      const { app } = await build();
      const agent = await newAgent();
      const repo = await newRepo();
      const foreignAgent = await newAgent({}, otherWorkspaceId);
      const foreignRepo = await newRepo(otherWorkspaceId);

      const cases = [
        [foreignAgent.id, repo.id, 'Agent not found'],
        [UNKNOWN_ID, repo.id, 'Agent not found'],
        [agent.id, foreignRepo.id, 'Repository not found'],
        [agent.id, UNKNOWN_ID, 'Repository not found'],
      ] as const;
      for (const [agentId, repoId, message] of cases) {
        const res = await preview(app, agentId, { repo_id: repoId, triggers: ['opened'] });
        expect(res.statusCode, res.body).toBe(404);
        expect(res.json().error).toMatchObject({ code: 'not_found', message });
      }
    });
  });

  describe('export as zip', () => {
    it('sends the preview files with the edited workflow and the runner, and records a pending installation (AC-30, AC-33)', async () => {
      const { app, github } = await build();
      const agent = await newAgent({ version: 4 });
      const repo = await newRepo();
      await linkSkill(agent.id, 'Only Skill', 'skill body', 1);
      const choices = { repo_id: repo.id, triggers: ['synchronize', 'opened'], post_as: 'pr_comment' };
      const shown = await previewFiles(app, agent.id, choices);
      const edited = `${workflowOf(shown)}# edited by hand\n`;

      const res = await exportCi(app, agent.id, { ...choices, action: 'files', workflow: edited });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      expect(res.headers['content-disposition']).toBe('attachment; filename="devdigest-ci.zip"');
      const entries = unzipSync(new Uint8Array(res.rawPayload));
      const text = (path: string) => strFromU8(entries[path]!);
      expect(Object.keys(entries).sort()).toEqual(
        [
          ...shown.map((f) => f.path),
          '.devdigest/runner/310.index.js',
          '.devdigest/runner/index.js',
          '.devdigest/runner/package.json',
        ].sort(),
      );
      expect(text('.github/workflows/devdigest-review.yml')).toBe(edited);
      for (const file of shown.filter((f) => !f.editable)) expect(text(file.path)).toBe(file.contents);
      expect(text('.devdigest/runner/index.js')).toBe(
        await readFile(join(FIXTURE_BUNDLE, 'index.js'), 'utf8'),
      );

      expect(await installations(repo.id)).toEqual([
        expect.objectContaining({
          agentId: agent.id,
          repoFullName: repo.fullName,
          targetType: 'gha',
          state: 'pending',
          configVersion: 4,
          ciFailOn: 'warning',
          postAs: 'pr_comment',
          triggers: ['opened', 'synchronize'],
          prUrl: null,
        }),
      ]);
      expect(github.calls).toEqual([]);
    });
  });

  describe('export by pull request', () => {
    it("commits to devdigest/ci from GitHub's default branch, opens the pull request and records it (AC-28, AC-33)", async () => {
      const { app, github } = await build({ github: { defaultBranch: 'trunk' } });
      const agent = await newAgent({ name: 'Security Reviewer', version: 7 });
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened', 'reopened'], post_as: 'none' };
      const shown = await previewFiles(app, agent.id, choices);
      const edited = `${workflowOf(shown)}# edited\n`;

      const res = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow: edited });

      expect(res.statusCode, res.body).toBe(200);
      const body = CiExport.parse(res.json());
      expect(body.pr_url).toBe('https://github.com/mock/mock/pull/1');
      expect(body.files.map((f) => f.path)).toEqual(shown.map((f) => f.path));
      expect(workflowOf(body.files)).toBe(edited);
      expect(body.installation).toMatchObject({
        agent_id: agent.id,
        agent_name: 'Security Reviewer',
        repo_id: repo.id,
        repo: repo.fullName,
        target_type: 'gha',
        state: 'pending',
        config_version: 7,
        outdated: false,
        ci_fail_on: 'warning',
        post_as: 'none',
        triggers: ['opened', 'reopened'],
        pr_url: 'https://github.com/mock/mock/pull/1',
        last_run: null,
      });

      const ref = { owner: repo.owner, name: repo.name };
      expect(github.calls).toEqual([
        { method: 'getRepository', repo: ref },
        { method: 'commitFiles', repo: ref },
        { method: 'openPullRequest', repo: ref },
      ]);
      const [commit] = github.committed;
      // The commit replaces .devdigest/agents/, so another agent's manifest left by an earlier install is deleted (AC-7).
      expect(commit).toMatchObject({
        branch: 'devdigest/ci',
        base: 'trunk',
        message: 'Add DevDigest CI review',
        replaceFolders: ['.devdigest/agents/'],
      });
      expect(commit!.files.map((f) => f.path).sort()).toEqual(
        [...shown.map((f) => f.path), '.devdigest/runner/310.index.js', '.devdigest/runner/index.js', '.devdigest/runner/package.json'].sort(),
      );
      expect(commit!.files.find((f) => f.path === '.github/workflows/devdigest-review.yml')!.contents).toBe(edited);
      const [pr] = github.openedPrs;
      expect(pr).toMatchObject({ title: 'Add DevDigest CI review', head: 'devdigest/ci', base: 'trunk' });
      expect(pr!.body).not.toContain('Security Reviewer');
      expect(pr!.body).not.toContain(repo.name);
      expect(pr!.body).not.toContain('@');

      expect(await installations(repo.id)).toEqual([
        expect.objectContaining({ agentId: agent.id, state: 'pending', prUrl: 'https://github.com/mock/mock/pull/1' }),
      ]);
    });
    it('adds a commit on devdigest/ci and reuses the open pull request on a second export (AC-29)', async () => {
      const { app, github } = await build();
      const agent = await newAgent();
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, agent.id, choices));

      const first = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow });
      const second = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow: `${workflow}# v2\n` });

      expect(first.statusCode, first.body).toBe(200);
      expect(second.statusCode, second.body).toBe(200);
      expect(github.committed.map((c) => c.branch)).toEqual(['devdigest/ci', 'devdigest/ci']);
      expect(github.openedPrs).toHaveLength(1);
      expect(CiExport.parse(second.json()).pr_url).toBe(CiExport.parse(first.json()).pr_url);
      expect(await installations(repo.id)).toHaveLength(1);
    });
    it('refuses the pull request without a GitHub token and keeps the zip available (AC-32)', async () => {
      const { app, github } = await build({ secrets: { OPENROUTER_API_KEY: OPENROUTER_KEY } });
      const agent = await newAgent();
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, agent.id, choices));

      const refused = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow });
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().error.code).toBe('github_token_missing');
      expect(github.calls).toEqual([]);
      expect(await installations(repo.id)).toEqual([]);

      const zip = await exportCi(app, agent.id, { ...choices, action: 'files', workflow });
      expect(zip.statusCode, zip.body).toBe(200);
      expect(await installations(repo.id)).toHaveLength(1);
    });
    it('reports a refusal to write the workflow file as a missing workflow scope, by its message (AC-31)', async () => {
      for (const commitFilesError of [MOCK_WORKFLOW_SCOPE_ERROR, { ...MOCK_WORKFLOW_SCOPE_ERROR, status: 403 }]) {
        const { app, github } = await build({ github: { commitFilesError } });
        const agent = await newAgent();
        const repo = await newRepo();
        const choices = { repo_id: repo.id, triggers: ['opened'] };
        const workflow = workflowOf(await previewFiles(app, agent.id, choices));

        const res = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow });

        expect(res.statusCode, res.body).toBe(422);
        const error = res.json().error;
        expect(error.code).toBe('workflow_scope_required');
        expect(error.message).toContain('`workflow` scope');
        expect(error.message).toContain('Workflows: write');
        expect(github.openedPrs).toEqual([]);
        expect(await installations(repo.id)).toEqual([]);
      }
    });
    it("answers any other GitHub refusal with GitHub's message and records nothing (AC-34)", async () => {
      const failures: [MockGitHubOptions, (repo: { fullName: string }) => MockGitHubOptions, string][] = [
        [{ openPullRequestError: { status: 422, message: 'Validation Failed: base branch is protected' } }, () => ({}), 'Validation Failed: base branch is protected'],
        [{ commitFilesError: { status: 409, message: 'Git Repository is empty.' } }, () => ({}), 'Git Repository is empty.'],
        [{}, (repo) => ({ repoErrors: { [repo.fullName]: { status: 404, message: 'Not Found' } } }), 'Not Found'],
      ];
      for (const [options, perRepo, message] of failures) {
        const repo = await newRepo();
        const { app } = await build({ github: { ...options, ...perRepo(repo) } });
        const agent = await newAgent();
        const choices = { repo_id: repo.id, triggers: ['opened'] };
        const workflow = workflowOf(await previewFiles(app, agent.id, choices));

        const res = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow });

        expect(res.statusCode, res.body).toBe(502);
        expect(res.json().error).toMatchObject({ code: 'external_service_error', message });
        expect(await installations(repo.id)).toEqual([]);
      }
    });
  });

  describe('secrets (AC-25, AC-58)', () => {
    it('refuses files that would carry a configured secret value, in the prompt, the edited workflow or the runner', async () => {
      const bundleDir = await mkdtemp(join(tmpdir(), 'ci-bundle-'));
      try {
        await cp(FIXTURE_BUNDLE, bundleDir, { recursive: true });
        const { app, github } = await build({ bundleDir });
        const repo = await newRepo();
        const choices = { repo_id: repo.id, triggers: ['opened'] };
        const expectRefused = (res: { statusCode: number; body: string; json: () => { error: { code: string; message: string } } }, path: string) => {
          expect(res.statusCode, res.body).toBe(422);
          expect(res.json().error.code).toBe('generated_secret');
          expect(res.json().error.message).toContain(path);
          expect(res.body).not.toContain(OPENROUTER_KEY);
          expect(res.body).not.toContain(GITHUB_TOKEN);
        };

        const leaky = await newAgent({ systemPrompt: `Use the key ${OPENROUTER_KEY} when asked.`, name: 'Leaky' });
        expectRefused(await preview(app, leaky.id, choices), '.devdigest/agents/leaky.yaml');

        const agent = await newAgent();
        const workflow = workflowOf(await previewFiles(app, agent.id, choices));
        expectRefused(
          await exportCi(app, leaky.id, { ...choices, action: 'files', workflow }),
          '.devdigest/agents/leaky.yaml',
        );
        expectRefused(
          await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow: `${workflow}# ${GITHUB_TOKEN}\n` }),
          '.github/workflows/devdigest-review.yml',
        );
        await writeFile(join(bundleDir, '310.index.js'), `export const STUB_VERSION = '${GITHUB_TOKEN}';\n`);
        expectRefused(
          await exportCi(app, agent.id, { ...choices, action: 'files', workflow }),
          '.devdigest/runner/310.index.js',
        );

        expect(await installations(repo.id)).toEqual([]);
        expect(github.calls).toEqual([]);
      } finally {
        await rm(bundleDir, { recursive: true, force: true });
      }
    });
  });

  describe('secret-free output (AC-25, AC-58)', () => {
    it('keeps the token and the key out of responses, progress lines and logs, and reads no Actions secret', async () => {
      const echoed = { status: 401, message: `Bad credentials: ${GITHUB_TOKEN} (key ${OPENROUTER_KEY})` };
      const repo = await newRepo();
      const agent = await newAgent();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const outputs: string[] = [];
      const allowed = new Set(['getRepository', 'commitFiles', 'openPullRequest']);

      for (const github of [{}, { commitFilesError: echoed }]) {
        const { app, github: mock } = await build({ github });
        const logged: unknown[] = [];
        for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
          vi.spyOn(app.log, level).mockImplementation((...args: unknown[]) => {
            logged.push(args);
          });
        }
        const workflow = workflowOf(await previewFiles(app, agent.id, choices));
        const operationId = randomUUID();
        const res = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow, operation_id: operationId, confirm_replace: true });
        const stream = await app.inject({ method: 'GET', url: `/agents/${agent.id}/ci/export/events/${operationId}` });
        outputs.push(res.body, stream.body, JSON.stringify(logged));
        expect(stream.body).toContain('data: ');
        for (const call of mock.calls) expect(allowed.has(call.method)).toBe(true);
      }

      expect(outputs[3]).toContain('Bad credentials: [redacted]');
      for (const output of outputs) {
        expect(output).not.toContain(GITHUB_TOKEN);
        expect(output).not.toContain(OPENROUTER_KEY);
      }
    });
  });

  describe('install progress', () => {
    const events = async (app: FastifyInstance, agentId: string, operationId: string) => {
      const res = await app.inject({ method: 'GET', url: `/agents/${agentId}/ci/export/events/${operationId}` });
      expect(res.statusCode, res.body).toBe(200);
      return res.body
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice('data: '.length)) as { kind: string; msg: string });
    };

    it('replays the steps of an install by pull request, ending with the result or the error (AC-68)', async () => {
      const { app } = await build({ github: { defaultBranch: 'trunk' } });
      const agent = await newAgent();
      // Setup: one skill, so the install commits 4 generated and 3 runner files.
      await linkSkill(agent.id, 'Progress Skill', 'body', 1);
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, agent.id, choices));
      const operationId = randomUUID();

      const res = await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow, operation_id: operationId });
      expect(res.statusCode, res.body).toBe(200);

      expect(await events(app, agent.id, operationId)).toEqual([
        { kind: 'info', msg: 'Committing 7 files to devdigest/ci from trunk', runId: expect.any(String), seq: 1, t: expect.any(String) },
        { kind: 'info', msg: 'Looking for an open pull request from devdigest/ci', runId: expect.any(String), seq: 2, t: expect.any(String) },
        { kind: 'info', msg: 'Opening a pull request into trunk', runId: expect.any(String), seq: 3, t: expect.any(String) },
        { kind: 'info', msg: 'Recording the installation', runId: expect.any(String), seq: 4, t: expect.any(String) },
        { kind: 'result', msg: 'Pull request ready: https://github.com/mock/mock/pull/1', runId: expect.any(String), seq: 5, t: expect.any(String) },
      ]);

      const { app: failing } = await build({ github: { openPullRequestError: { status: 422, message: 'Validation Failed' } } });
      const failedId = randomUUID();
      const failed = await exportCi(failing, agent.id, { ...choices, action: 'open_pr', workflow, operation_id: failedId });
      expect(failed.statusCode).toBe(502);
      const lines = await events(failing, agent.id, failedId);
      expect(lines.map((line) => line.msg)).toEqual([
        'Committing 7 files to devdigest/ci from main',
        'Looking for an open pull request from devdigest/ci',
        'Opening a pull request into main',
        'Validation Failed',
      ]);
      expect(lines.at(-1)!.kind).toBe('error');
    });

    it('answers 404 for the progress of an agent outside the workspace', async () => {
      const { app } = await build();
      const foreign = await newAgent({}, otherWorkspaceId);
      const res = await app.inject({ method: 'GET', url: `/agents/${foreign.id}/ci/export/events/${randomUUID()}` });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('refusals before either install path', () => {
    it('refuses an agent whose provider is not OpenRouter (AC-2)', async () => {
      const { app, github } = await build();
      const openRouter = await newAgent();
      const agent = await newAgent({ provider: 'openai', model: 'gpt-4.1' });
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, openRouter.id, choices));

      const responses = [
        await preview(app, agent.id, choices),
        await exportCi(app, agent.id, { ...choices, action: 'files', workflow }),
        await exportCi(app, agent.id, { ...choices, action: 'open_pr', workflow }),
      ];
      for (const res of responses) {
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().error).toMatchObject({
          code: 'agent_not_eligible',
          message: 'CI runs only OpenRouter agents. Switch this agent\'s provider to OpenRouter to export it.',
        });
      }
      expect(await installations(repo.id)).toEqual([]);
      expect(github.calls).toEqual([]);
    });

    it("replaces another agent's installation only after confirmation; the same agent needs none (AC-7, AC-33)", async () => {
      const { app, github } = await build();
      const installed = await newAgent({ name: 'Installed Agent' });
      const agent = await newAgent();
      const repo = await newRepo();
      await install(installed.id, repo);
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, agent.id, choices));

      for (const action of ['files', 'open_pr']) {
        const refused = await exportCi(app, agent.id, { ...choices, action, workflow });
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json().error).toMatchObject({
          code: 'replace_not_confirmed',
          details: { agent_id: installed.id, agent_name: 'Installed Agent' },
        });
      }
      expect((await installations(repo.id)).map((i) => i.agentId)).toEqual([installed.id]);
      expect(github.calls).toEqual([]);

      const confirmed = await exportCi(app, agent.id, { ...choices, action: 'files', workflow, confirm_replace: true });
      expect(confirmed.statusCode, confirmed.body).toBe(200);
      expect((await installations(repo.id)).map((i) => i.agentId)).toEqual([agent.id]);

      const again = await exportCi(app, agent.id, { ...choices, action: 'files', workflow });
      expect(again.statusCode, again.body).toBe(200);
      expect((await installations(repo.id)).map((i) => i.agentId)).toEqual([agent.id]);
    });

    it('refuses a target other than GitHub Actions, the only one generated (AC-4)', async () => {
      const { app, github } = await build();
      const agent = await newAgent();
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, agent.id, choices));

      for (const target of ['circle', 'jenkins', 'cli']) {
        const res = await exportCi(app, agent.id, { ...choices, action: 'files', workflow, target });
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().error.code).toBe('unsupported_target');
      }
      expect(await installations(repo.id)).toEqual([]);
      expect(github.calls).toEqual([]);
    });

    it('refuses both actions while the runner bundle is not available (AC-19)', async () => {
      const { app, github } = await build({ bundleDir: join(tmpdir(), `no-bundle-${Date.now()}`) });
      const agent = await newAgent();
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const workflow = workflowOf(await previewFiles(app, agent.id, choices));

      for (const action of ['files', 'open_pr']) {
        const res = await exportCi(app, agent.id, { ...choices, action, workflow });
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().error).toMatchObject({ code: 'runner_bundle_unavailable', message: 'Runner bundle not found' });
      }
      expect(await installations(repo.id)).toEqual([]);
      expect(github.calls).toEqual([]);
    });

    it('refuses a workflow that breaks the rules on both actions, naming each broken rule (AC-27)', async () => {
      const { app, github } = await build();
      const agent = await newAgent();
      const repo = await newRepo();
      const choices = { repo_id: repo.id, triggers: ['opened'] };
      const generatedWorkflow = workflowOf(await previewFiles(app, agent.id, choices));
      const broken: [string, string[]][] = [
        ['on: [unclosed', ['valid_yaml']],
        [generatedWorkflow.replace('  pull_request:\n', '  pull_request_target:\n'), ['no_pull_request_target']],
        [
          generatedWorkflow
            .replace('  contents: read\n', '  contents: write\n')
            .replace(/actions\/checkout@[0-9a-f]{40}/, 'actions/checkout@v4')
            .replace('run: node .devdigest/runner/index.js', 'run: echo ${{ github.event.pull_request.title }}'),
          ['permissions', 'pinned_actions', 'no_expressions_in_run'],
        ],
      ];

      for (const action of ['files', 'open_pr']) {
        for (const [workflow, rules] of broken) {
          const res = await exportCi(app, agent.id, { ...choices, action, workflow });
          expect(res.statusCode, res.body).toBe(422);
          const error = res.json().error;
          expect(error.code).toBe('workflow_rules');
          expect(error.details.map((v: { rule: string }) => v.rule)).toEqual(rules);
          for (const violation of error.details) expect(violation.message).toEqual(expect.any(String));
        }
      }
      expect(await installations(repo.id)).toEqual([]);
      expect(github.calls).toEqual([]);
    });
  });
});
