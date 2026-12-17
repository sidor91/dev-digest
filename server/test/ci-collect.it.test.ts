import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentCiOverview, CiCollectResult, CiRun } from '@devdigest/shared';
import type { WorkflowRunMeta } from '@devdigest/shared/adapters';
import { buildApp } from '../src/app.js';
import {
  MockGitHubClient,
  MockSecretsProvider,
  type MockArtifact,
  type MockGitHubOptions,
} from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { DEFAULT_WORKSPACE_NAME, SYSTEM_USER_EMAIL } from '../src/db/seed.js';
import { generateCiFiles } from '../src/modules/ci/infrastructure/ci-files.js';
import { DrizzleCiStore } from '../src/modules/ci/infrastructure/ci-store.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T7 of Export to CI (spec docs/specs/2026-12-17-export-to-ci): collection of
 * GitHub Actions runs, the runs list and the agent CI overview, through
 * `buildApp` over real Postgres with `MockGitHubClient` and
 * `MockSecretsProvider`. No real GitHub call is ever made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const GITHUB_TOKEN = 'ghp_' + 'T'.repeat(36);
const OPENROUTER_KEY = 'sk-or-v1-' + 'f'.repeat(64);
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const ARTIFACT = 'devdigest-result';

suite('CI collection', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let seq = 0;
  let runSeq = 1_000_000;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    await db.insert(t.users).values({ email: SYSTEM_USER_EMAIL, name: 'You' });
    const [ws] = await db.insert(t.workspaces).values({ name: DEFAULT_WORKSPACE_NAME }).returning();
    workspaceId = ws!.id;
  });

  // Collection covers every installation of the workspace, so each test starts with none.
  beforeEach(async () => {
    await pg.handle.db.delete(t.ciInstallations);
  });

  afterAll(async () => {
    for (const app of apps) await app.close();
    await pg?.stop();
  });

  interface Setup {
    github?: MockGitHubOptions;
    secrets?: Record<string, string>;
    client?: MockGitHubClient;
  }

  const build = async (setup: Setup = {}) => {
    const github = setup.client ?? new MockGitHubClient(setup.github ?? {});
    const app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        secrets: new MockSecretsProvider(setup.secrets ?? { GITHUB_TOKEN, OPENROUTER_API_KEY: OPENROUTER_KEY }),
        github,
      },
    });
    apps.push(app);
    return { app, github };
  };

  const newAgent = async (values: Partial<typeof t.agents.$inferInsert> = {}) => {
    const [agent] = await pg.handle.db
      .insert(t.agents)
      .values({
        workspaceId,
        name: `Security Reviewer ${++seq}`,
        provider: 'openrouter',
        model: 'anthropic/claude-sonnet-4',
        systemPrompt: 'Review for security problems.',
        ciFailOn: 'critical',
        ...values,
      })
      .returning();
    return agent!;
  };

  const newRepo = async () => {
    const name = `service-${++seq}`;
    const [repo] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}` })
      .returning();
    return repo!;
  };

  /** An installation recorded in the store, as an export would have. */
  const install = async (
    agent: { id: string; ciFailOn?: string },
    repo: { id: string; fullName: string },
    values: { ciFailOn?: 'never' | 'critical' | 'warning' | 'any'; filesDigest?: string } = {},
  ) =>
    (
      await new DrizzleCiStore(pg.handle.db).replaceInstallation({
        workspaceId,
        agentId: agent.id,
        repoId: repo.id,
        repoFullName: repo.fullName,
        targetType: 'gha',
        configVersion: 3,
        ciFailOn: values.ciFailOn ?? 'critical',
        postAs: 'github_review',
        triggers: ['opened', 'synchronize'],
        prUrl: `https://github.com/${repo.fullName}/pull/1`,
        filesDigest: values.filesDigest ?? '0'.repeat(64),
      })
    ).installation;

  const sha = (n: number) => n.toString(16).padStart(40, '0');

  /** A completed, successful pull request run of `repo`, not from a fork. */
  const workflowRun = (repoFullName: string, values: Partial<WorkflowRunMeta> = {}): WorkflowRunMeta => {
    const id = ++runSeq;
    return {
      id,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'success',
      head_sha: sha(id),
      html_url: `https://github.com/${repoFullName}/actions/runs/${id}`,
      created_at: new Date(Date.now() - (2_000_000 - id) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
      repository_full_name: repoFullName,
      repository_html_url: `https://github.com/${repoFullName}`,
      head_repository_full_name: repoFullName,
      pull_numbers: [12],
      ...values,
    };
  };

  const resultOf = (values: Record<string, unknown> = {}) => ({
    findings_count: 3,
    critical: 0,
    warning: 2,
    suggestion: 1,
    cost_usd: 0.0123,
    duration_ms: 4200,
    agent: 'Security Reviewer',
    version: '3',
    pr_number: 12,
    ...values,
  });

  const zip = (entries: Record<string, string | Uint8Array>): Uint8Array => {
    const zippable: Zippable = {};
    for (const [name, body] of Object.entries(entries)) zippable[name] = typeof body === 'string' ? strToU8(body) : body;
    return zipSync(zippable);
  };

  /** The `devdigest-result` artifact of `run`, with its metadata matching the run unless overridden. */
  const artifactFor = (
    run: WorkflowRunMeta,
    values: { result?: Record<string, unknown>; meta?: Record<string, unknown>; entries?: Record<string, string | Uint8Array> } = {},
  ): MockArtifact => ({
    id: run.id * 10,
    name: ARTIFACT,
    bytes: zip(
      values.entries ?? {
        'devdigest-result.json': JSON.stringify(resultOf(values.result)),
        'devdigest-run.json': JSON.stringify({
          commit_sha: run.head_sha,
          repository: run.repository_full_name,
          pr_number: run.pull_numbers[0] ?? 12,
          ...values.meta,
        }),
      },
    ),
  });

  const overview = async (app: FastifyInstance, agentId: string) => {
    const res = await app.inject({ method: 'GET', url: `/agents/${agentId}/ci` });
    expect(res.statusCode, res.body).toBe(200);
    return AgentCiOverview.parse(res.json());
  };

  const collectAll = async (app: FastifyInstance) => {
    const res = await app.inject({ method: 'POST', url: '/ci/runs/collect' });
    expect(res.statusCode, res.body).toBe(200);
    return CiCollectResult.parse(res.json());
  };

  const listRuns = async (app: FastifyInstance) => {
    const res = await app.inject({ method: 'GET', url: '/ci/runs' });
    expect(res.statusCode, res.body).toBe(200);
    return CiRun.array().parse(res.json());
  };

  const runOf = async (app: FastifyInstance, run: WorkflowRunMeta) =>
    (await listRuns(app)).find((r) => r.github_run_id === String(run.id));

  const agentRunsOf = (agentId: string) =>
    pg.handle.db
      .select()
      .from(t.agentRuns)
      .where(and(eq(t.agentRuns.agentId, agentId), eq(t.agentRuns.source, 'ci')));

  describe('accepted artifacts', () => {
    it('records a valid run with verdict, counts, cost, duration, links and one agent_runs row (AC-41, AC-42, AC-43)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      const installation = await install(agent, repo, { ciFailOn: 'critical' });
      const passed = workflowRun(repo.fullName);
      const blocked = workflowRun(repo.fullName, { conclusion: 'failure', pull_numbers: [13] });
      const { app } = await build({
        github: {
          runs: { [repo.fullName]: [blocked, passed] },
          artifacts: {
            [passed.id]: [artifactFor(passed)],
            [blocked.id]: [artifactFor(blocked, { result: { critical: 1 } })],
          },
        },
      });

      const collected = await collectAll(app);

      expect(collected.errors).toEqual([]);
      expect(await runOf(app, passed)).toEqual({
        id: expect.any(String),
        ci_installation_id: installation.id,
        repo_id: repo.id,
        repo: repo.fullName,
        pr_number: 12,
        pr_title: null,
        pr_url: `https://github.com/${repo.fullName}/pull/12`,
        commit_sha: passed.head_sha,
        agent_id: agent.id,
        agent: agent.name,
        verdict: 'passed',
        error_reason: null,
        critical: 0,
        warning: 2,
        suggestion: 1,
        findings_count: 3,
        cost_usd: 0.0123,
        duration_s: 4.2,
        github_url: passed.html_url,
        github_run_id: String(passed.id),
        ran_at: new Date(passed.created_at).toISOString(),
      });
      expect(await runOf(app, blocked)).toMatchObject({ verdict: 'blocked', critical: 1, pr_number: 13 });
      const agentRuns = await agentRunsOf(agent.id);
      expect(agentRuns.map((r) => [r.status, r.prId, r.findingsCount, r.costUsd, r.durationMs]).sort()).toEqual(
        [
          ['blocked', null, 3, 0.0123, 4200],
          ['passed', null, 3, 0.0123, 4200],
        ],
      );
    });

    it('shows a queued or in-progress run as running, then updates the same row when it completes (AC-36, AC-37)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const queued = workflowRun(repo.fullName, { status: 'queued', conclusion: null });
      const inProgress = workflowRun(repo.fullName, { status: 'in_progress', conclusion: null });
      const first = await build({ github: { runs: { [repo.fullName]: [inProgress, queued] } } });

      await collectAll(first.app);

      expect(await runOf(first.app, queued)).toMatchObject({ verdict: 'running', critical: null, cost_usd: null });
      expect(await runOf(first.app, inProgress)).toMatchObject({ verdict: 'running', pr_number: 12 });
      expect(first.github.calls.map((c) => c.method)).toEqual(['listWorkflowRuns']);
      expect(await agentRunsOf(agent.id)).toEqual([]);

      const done = { ...inProgress, status: 'completed', conclusion: 'success' };
      const second = await build({
        github: { runs: { [repo.fullName]: [done] }, artifacts: { [done.id]: [artifactFor(done)] } },
      });
      await collectAll(second.app);

      const rows = (await listRuns(second.app)).filter((r) => r.github_run_id === String(done.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ verdict: 'passed', findings_count: 3 });
      expect(await agentRunsOf(agent.id)).toHaveLength(1);
    });

    it('skips a stored finished run of the same attempt and reads a new attempt again (AC-36)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const run = workflowRun(repo.fullName);
      const first = await build({
        github: { runs: { [repo.fullName]: [run] }, artifacts: { [run.id]: [artifactFor(run)] } },
      });
      await collectAll(first.app);
      first.github.calls.length = 0;

      const again = await collectAll(first.app);

      expect(again.collected).toBe(0);
      expect(first.github.calls.map((c) => c.method)).toEqual(['listWorkflowRuns']);

      const rerun = { ...run, run_attempt: 2, conclusion: 'failure' };
      const second = await build({
        github: {
          runs: { [repo.fullName]: [rerun] },
          artifacts: { [run.id]: [artifactFor(rerun, { result: { critical: 2 } })] },
        },
      });
      expect((await collectAll(second.app)).collected).toBe(1);
      expect(await runOf(second.app, run)).toMatchObject({ verdict: 'blocked', critical: 2 });
      expect(await agentRunsOf(agent.id)).toMatchObject([{ status: 'blocked' }]);
    });
  });

  describe('storage', () => {
    it('keeps one row per run when two collections run at once (AC-36)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const runs = [workflowRun(repo.fullName), workflowRun(repo.fullName), workflowRun(repo.fullName)];
      const { app } = await build({
        github: {
          runs: { [repo.fullName]: runs },
          artifacts: Object.fromEntries(runs.map((run) => [run.id, [artifactFor(run)]])),
        },
      });

      await Promise.all([collectAll(app), collectAll(app)]);

      const ids = runs.map((run) => String(run.id));
      const stored = (await listRuns(app)).filter((r) => ids.includes(r.github_run_id));
      expect(stored.map((r) => r.github_run_id).sort()).toEqual([...ids].sort());
      expect(await agentRunsOf(agent.id)).toHaveLength(3);
    });

    it('stores the pull request number only, without importing it, and shows the title of an imported one (AC-44, AC-47)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      await pg.handle.db.insert(t.pullRequests).values({
        workspaceId,
        repoId: repo.id,
        number: 7,
        title: 'Imported change',
        author: 'octo',
        branch: 'feature',
        base: 'main',
        headSha: sha(7),
      });
      const imported = workflowRun(repo.fullName, { pull_numbers: [7] });
      const notImported = workflowRun(repo.fullName, { pull_numbers: [8] });
      const { app } = await build({
        github: {
          runs: { [repo.fullName]: [imported, notImported] },
          artifacts: {
            [imported.id]: [artifactFor(imported)],
            [notImported.id]: [artifactFor(notImported)],
          },
        },
      });

      await collectAll(app);

      expect(await runOf(app, imported)).toMatchObject({ pr_number: 7, pr_title: 'Imported change' });
      expect(await runOf(app, notImported)).toMatchObject({ pr_number: 8, pr_title: null });
      const pulls = await pg.handle.db.select().from(t.pullRequests).where(eq(t.pullRequests.repoId, repo.id));
      expect(pulls.map((p) => p.number)).toEqual([7]);
    });

    it('stores only links that start with https://github.com/ (AC-59)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const hostile = workflowRun(repo.fullName, {
        html_url: 'javascript:alert(1)//https://github.com/',
        repository_html_url: 'https://evil.example/acme',
      });
      const lookalike = workflowRun(repo.fullName, {
        html_url: 'https://github.com.evil.example/run',
        repository_html_url: 'http://github.com/acme',
      });
      const { app } = await build({
        github: {
          runs: { [repo.fullName]: [hostile, lookalike] },
          artifacts: { [hostile.id]: [artifactFor(hostile)], [lookalike.id]: [artifactFor(lookalike)] },
        },
      });

      await collectAll(app);

      for (const run of [hostile, lookalike]) {
        expect(await runOf(app, run)).toMatchObject({ verdict: 'passed', github_url: '', pr_url: null, pr_number: 12 });
      }
    });

    it('collects at most the 50 newest runs of the last 30 days per installation (AC-35)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const day = 24 * 60 * 60 * 1000;
      const old = workflowRun(repo.fullName, { status: 'in_progress', created_at: new Date(Date.now() - 32 * day).toISOString() });
      const recent = Array.from({ length: 55 }, () => workflowRun(repo.fullName, { status: 'in_progress', conclusion: null }));
      const { app } = await build({ github: { runs: { [repo.fullName]: [...recent.reverse(), old] } } });

      expect((await collectAll(app)).collected).toBe(50);
      expect(await runOf(app, old)).toBeUndefined();
    });

    it('does not collect the installation of a repository removed from DevDigest (AC-35)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      await pg.handle.db.delete(t.repos).where(eq(t.repos.id, repo.id));
      const { app, github } = await build({ github: { runs: { [repo.fullName]: [workflowRun(repo.fullName)] } } });

      expect(await collectAll(app)).toEqual({ collected: 0, errors: [] });
      expect(github.calls).toEqual([]);
    });
  });

  describe('rejected runs', () => {
    it('records a fork run as error without reading its artifacts, also when the head repository is unknown (AC-40)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const fork = workflowRun(repo.fullName, { head_repository_full_name: 'mallory/service', pull_numbers: [] });
      const deleted = workflowRun(repo.fullName, { head_repository_full_name: null, pull_numbers: [] });
      const sameRepoOtherCase = workflowRun(repo.fullName, { head_repository_full_name: repo.fullName.toUpperCase() });
      const { app, github } = await build({
        github: {
          runs: { [repo.fullName]: [fork, deleted, sameRepoOtherCase] },
          artifacts: {
            [fork.id]: [artifactFor(fork)],
            [deleted.id]: [artifactFor(deleted)],
            [sameRepoOtherCase.id]: [artifactFor(sameRepoOtherCase)],
          },
        },
      });

      await collectAll(app);

      for (const run of [fork, deleted]) {
        expect(await runOf(app, run)).toMatchObject({
          verdict: 'error',
          error_reason: 'Fork pull request: secrets are not available',
          pr_number: null,
          pr_url: null,
          critical: null,
          findings_count: null,
          cost_usd: null,
        });
      }
      expect(await runOf(app, sameRepoOtherCase)).toMatchObject({ verdict: 'passed' });
      expect(github.calls.map((c) => c.method).filter((m) => m !== 'listWorkflowRuns')).toEqual([
        'listRunArtifacts',
        'downloadArtifact',
      ]);
      expect(await agentRunsOf(agent.id)).toHaveLength(1);
    });

    it('records error with the reason and no counts when a check of AC-38 fails (AC-38, AC-39)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const cases: { run: WorkflowRunMeta; artifact: (run: WorkflowRunMeta) => MockArtifact; reason: string }[] = [
        {
          run: workflowRun(repo.fullName),
          artifact: (run) => artifactFor(run, { meta: { commit_sha: sha(1) } }),
          reason: "The artifact's commit does not match the run's head commit",
        },
        {
          run: workflowRun(repo.fullName),
          artifact: (run) => artifactFor(run, { meta: { repository: 'acme/other' } }),
          reason: 'The artifact names another repository',
        },
        {
          run: workflowRun(repo.fullName, {
            repository_full_name: 'acme/other',
            head_repository_full_name: 'acme/other',
          }),
          artifact: (run) => artifactFor(run, { meta: { repository: repo.fullName } }),
          reason: 'GitHub reports the run in another repository',
        },
        {
          run: workflowRun(repo.fullName),
          artifact: (run) => artifactFor(run, { result: { agent: OPENROUTER_KEY } }),
          reason: 'The artifact contains a value shaped like a secret',
        },
        {
          run: workflowRun(repo.fullName),
          artifact: (run) => ({ ...artifactFor(run), size_in_bytes: 321 * 1024 }),
          reason: 'The artifact archive is larger than 320 KB',
        },
        {
          run: workflowRun(repo.fullName),
          artifact: (run) => ({
            // Random bytes do not compress, so the zip itself is over the download cap.
            ...artifactFor(run, { entries: { 'devdigest-result.json': new Uint8Array(randomBytes(400 * 1024)) } }),
            size_in_bytes: 1000,
          }),
          reason: 'The artifact archive is larger than 320 KB',
        },
        {
          run: workflowRun(repo.fullName),
          artifact: (run) => artifactFor(run, { entries: { 'devdigest-result.json': JSON.stringify(resultOf()) } }),
          reason: 'The artifact has no devdigest-run.json',
        },
      ];
      const client = new MockGitHubClient({
        runs: { [repo.fullName]: cases.map((c) => c.run) },
        artifacts: Object.fromEntries(cases.map((c) => [c.run.id, [c.artifact(c.run)]])),
      });
      const { app } = await build({ client });

      await collectAll(app);

      for (const { run, reason } of cases) {
        expect(await runOf(app, run), reason).toMatchObject({
          verdict: 'error',
          error_reason: reason,
          critical: null,
          warning: null,
          suggestion: null,
          findings_count: null,
          cost_usd: null,
          duration_s: null,
        });
      }
      // The oversize archive by its listed size is never downloaded.
      expect(client.calls.filter((c) => c.method === 'downloadArtifact')).toHaveLength(5);
      expect(await agentRunsOf(agent.id)).toEqual([]);
    });
  });

  describe('repository failures (AC-45)', () => {
    /** GitHub answers 404 for the runs of a workflow file that is not on the default branch yet. */
    class NoWorkflowYet extends MockGitHubClient {
      override async listWorkflowRuns(...args: Parameters<MockGitHubClient['listWorkflowRuns']>): Promise<WorkflowRunMeta[]> {
        this.calls.push({ method: 'listWorkflowRuns', repo: args[0] });
        throw Object.assign(new Error('Not Found'), { status: 404 });
      }
    }

    it('reports each failing repository with its reason and still collects the others', async () => {
      const agent = await newAgent();
      const [fine, forbidden, rejected, missing, broken] = [
        await newRepo(),
        await newRepo(),
        await newRepo(),
        await newRepo(),
        await newRepo(),
      ];
      for (const repo of [fine, forbidden, rejected, missing, broken]) await install(agent, repo);
      const run = workflowRun(fine.fullName);
      const { app } = await build({
        github: {
          runs: { [fine.fullName]: [run] },
          artifacts: { [run.id]: [artifactFor(run)] },
          repoErrors: {
            [forbidden.fullName]: { status: 403, message: `Resource not accessible ${GITHUB_TOKEN}` },
            [rejected.fullName]: { status: 401, message: 'Bad credentials' },
            [missing.fullName]: { status: 404, message: 'Not Found' },
            [broken.fullName]: { status: 502, message: 'Bad gateway' },
          },
        },
      });

      const result = await collectAll(app);

      expect(result.collected).toBe(1);
      expect(result.errors.sort((a, b) => a.repo.localeCompare(b.repo))).toEqual(
        [
          { repo: forbidden.fullName, reason: 'The GitHub token has no access to Actions in this repository' },
          { repo: rejected.fullName, reason: 'GitHub rejected the token' },
          { repo: missing.fullName, reason: 'Repository not found on GitHub' },
          { repo: broken.fullName, reason: 'GitHub request failed' },
        ].sort((a, b) => a.repo.localeCompare(b.repo)),
      );
      expect(await runOf(app, run)).toMatchObject({ verdict: 'passed' });
    });

    it('reports no error for a repository whose workflow is not on the default branch yet', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const client = new NoWorkflowYet();
      const { app } = await build({ client });

      expect(await collectAll(app)).toEqual({ collected: 0, errors: [] });
      expect(client.calls.map((c) => c.method)).toEqual(['listWorkflowRuns', 'getRepository']);
    });

    it('reports every repository without calling GitHub when no token is configured', async () => {
      const agent = await newAgent();
      const [one, two] = [await newRepo(), await newRepo()];
      await install(agent, one);
      await install(agent, two);
      const { app, github } = await build({ secrets: { OPENROUTER_API_KEY: OPENROUTER_KEY } });

      const result = await collectAll(app);

      expect(result.collected).toBe(0);
      expect(result.errors.map((e) => e.reason)).toEqual([
        'GitHub token is not configured',
        'GitHub token is not configured',
      ]);
      expect(result.errors.map((e) => e.repo).sort()).toEqual([one.fullName, two.fullName].sort());
      expect(github.calls).toEqual([]);
    });
  });

  describe('agent collection', () => {
    it("collects only the agent's installations and answers 404 for an agent outside the workspace (AC-35)", async () => {
      const [agent, other] = [await newAgent(), await newAgent()];
      const [mine, theirs] = [await newRepo(), await newRepo()];
      await install(agent, mine);
      await install(other, theirs);
      const run = workflowRun(mine.fullName);
      const { app, github } = await build({
        github: {
          runs: { [mine.fullName]: [run], [theirs.fullName]: [workflowRun(theirs.fullName)] },
          artifacts: { [run.id]: [artifactFor(run)] },
        },
      });

      const res = await app.inject({ method: 'POST', url: `/agents/${agent.id}/ci/collect` });

      expect(res.statusCode, res.body).toBe(200);
      expect(CiCollectResult.parse(res.json())).toEqual({ collected: 1, errors: [] });
      expect(new Set(github.calls.map((c) => `${c.repo.owner}/${c.repo.name}`))).toEqual(new Set([mine.fullName]));
      const missing = await app.inject({ method: 'POST', url: `/agents/${UNKNOWN_ID}/ci/collect` });
      expect(missing.statusCode).toBe(404);
    });
  });

  describe('agent CI overview', () => {
    it('reports eligibility and the "Fail CI on" level, and 404 for an agent outside the workspace (AC-2, AC-55, AC-57)', async () => {
      const eligible = await newAgent({ ciFailOn: 'warning' });
      const openai = await newAgent({ provider: 'openai', model: 'gpt-4.1' });
      const { app, github } = await build();

      expect(await overview(app, eligible.id)).toEqual({
        eligible: true,
        reason: null,
        ci_fail_on: 'warning',
        installations: [],
        runs: [],
      });
      expect(await overview(app, openai.id)).toMatchObject({ eligible: false, reason: 'provider_not_openrouter' });
      expect((await app.inject({ method: 'GET', url: `/agents/${UNKNOWN_ID}/ci` })).statusCode).toBe(404);
      expect(github.calls).toEqual([]);
    });

    it('marks an installation outdated once the generated manifest or skill files change (AC-54)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      const [skill] = await pg.handle.db
        .insert(t.skills)
        .values({ workspaceId, name: 'Secrets', description: '', type: 'custom', source: 'manual', body: 'v1 body' })
        .returning();
      await pg.handle.db.insert(t.agentSkills).values({ agentId: agent.id, skillId: skill!.id, order: 1, enabled: true });
      const installed = generateCiFiles({
        agent,
        skills: [{ name: 'Secrets', body: 'v1 body' }],
        triggers: ['opened'],
        postAs: 'none',
        secretValues: [],
      });
      await install(agent, repo, { filesDigest: installed.digest });
      const { app } = await build();

      expect((await overview(app, agent.id)).installations).toMatchObject([
        { repo_id: repo.id, outdated: false, config_version: 3, state: 'pending', last_run: null },
      ]);

      await pg.handle.db.update(t.skills).set({ body: 'v2 body' }).where(eq(t.skills.id, skill!.id));
      expect((await overview(app, agent.id)).installations).toMatchObject([{ repo_id: repo.id, outdated: true }]);

      await pg.handle.db.update(t.skills).set({ body: 'v1 body' }).where(eq(t.skills.id, skill!.id));
      await pg.handle.db.update(t.agents).set({ provider: 'anthropic' }).where(eq(t.agents.id, agent.id));
      expect((await overview(app, agent.id)).installations).toMatchObject([{ repo_id: repo.id, outdated: true }]);
    });

    it('answers 200 with outdated true for an installation whose agent no longer yields a valid manifest (AC-54)', async () => {
      const agent = await newAgent({ model: '' });
      const [repo, other] = [await newRepo(), await newRepo()];
      await install(agent, repo);
      await install(agent, other);
      const { app } = await build();

      const res = await app.inject({ method: 'GET', url: `/agents/${agent.id}/ci` });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().installations).toMatchObject([{ outdated: true }, { outdated: true }]);
    });

    it('lists the active and pending installations with the last run and the 10 newest runs of the agent (AC-52, AC-53, AC-56)', async () => {
      const [agent, other] = [await newAgent(), await newAgent()];
      const [active, pending, theirs] = [await newRepo(), await newRepo(), await newRepo()];
      await install(agent, active);
      await install(agent, pending);
      await install(other, theirs);
      const runs = Array.from({ length: 12 }, () => workflowRun(active.fullName));
      const theirRun = workflowRun(theirs.fullName);
      const { app } = await build({
        github: {
          runs: { [active.fullName]: [...runs].reverse(), [theirs.fullName]: [theirRun] },
          artifacts: Object.fromEntries([...runs, theirRun].map((run) => [run.id, [artifactFor(run)]])),
        },
      });
      await collectAll(app);

      const view = await overview(app, agent.id);

      const newest = runs.at(-1)!;
      expect(view.installations.map((i) => [i.repo, i.state, i.last_run])).toEqual(
        expect.arrayContaining([
          [active.fullName, 'active', { verdict: 'passed', ran_at: new Date(newest.created_at).toISOString(), github_url: newest.html_url }],
          [pending.fullName, 'pending', null],
        ]),
      );
      expect(view.installations).toHaveLength(2);
      expect(view.installations.filter((i) => i.state === 'active')).toHaveLength(1);
      expect(view.runs.map((r) => r.github_run_id)).toEqual(
        runs.slice(-10).reverse().map((run) => String(run.id)),
      );
    });
  });

  describe('logging (spec Non-functional, AC-58)', () => {
    it('logs one line per repository with counts and reasons, and never the token, a key or artifact contents', async () => {
      const agent = await newAgent();
      const [fine, forbidden] = [await newRepo(), await newRepo()];
      await install(agent, fine);
      await install(agent, forbidden);
      const accepted = workflowRun(fine.fullName);
      const fork = workflowRun(fine.fullName, { head_repository_full_name: 'mallory/x' });
      const missingSha = workflowRun(fine.fullName);
      const marker = 'ARTIFACT-CONTENT-MARKER';
      const { app } = await build({
        github: {
          runs: { [fine.fullName]: [accepted, fork, missingSha] },
          artifacts: {
            [accepted.id]: [artifactFor(accepted, { result: { agent: marker } })],
            [missingSha.id]: [artifactFor(missingSha, { result: { agent: marker }, meta: { commit_sha: sha(2) } })],
          },
          repoErrors: { [forbidden.fullName]: { status: 403, message: `Forbidden for ${GITHUB_TOKEN}` } },
        },
      });
      const logged: unknown[][] = [];
      for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
        vi.spyOn(app.log, level).mockImplementation((...args: unknown[]) => {
          logged.push(args);
        });
      }

      const res = await app.inject({ method: 'POST', url: '/ci/runs/collect' });

      const lines = logged.filter((args) => args[1] === 'ci collection').map((args) => args[0]);
      expect(lines).toHaveLength(2);
      expect(lines).toContainEqual({
        repo: fine.fullName,
        runs: 3,
        accepted: 1,
        rejected: 2,
        reasons: ['Fork pull request: secrets are not available', "The artifact's commit does not match the run's head commit"],
        error: null,
      });
      expect(lines).toContainEqual({
        repo: forbidden.fullName,
        runs: 0,
        accepted: 0,
        rejected: 0,
        reasons: [],
        error: 'The GitHub token has no access to Actions in this repository',
      });
      for (const output of [JSON.stringify(logged), res.body, (await app.inject({ method: 'GET', url: '/ci/runs' })).body]) {
        expect(output).not.toContain(GITHUB_TOKEN);
        expect(output).not.toContain(OPENROUTER_KEY);
        expect(output).not.toContain(marker);
      }
    });
  });

  describe('runs without an artifact', () => {
    it('does not record a successful run without a live artifact and removes its stored row (AC-67)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const installRun = workflowRun(repo.fullName, { status: 'in_progress', conclusion: null });
      const expired = workflowRun(repo.fullName);
      const first = await build({ github: { runs: { [repo.fullName]: [installRun] } } });
      await collectAll(first.app);
      expect(await runOf(first.app, installRun)).toMatchObject({ verdict: 'running' });

      const done = { ...installRun, status: 'completed', conclusion: 'success' };
      const second = await build({
        github: {
          runs: { [repo.fullName]: [done, expired] },
          artifacts: { [expired.id]: [{ ...artifactFor(expired), expired: true }] },
        },
      });
      await collectAll(second.app);

      expect(await runOf(second.app, done)).toBeUndefined();
      expect(await runOf(second.app, expired)).toBeUndefined();
      expect(second.github.calls.filter((c) => c.method === 'downloadArtifact')).toEqual([]);
    });

    it('records a run that did not succeed and has no live artifact as error "artifact missing" (AC-39)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const failed = workflowRun(repo.fullName, { conclusion: 'failure' });
      const cancelled = workflowRun(repo.fullName, { conclusion: 'cancelled' });
      const { app } = await build({
        github: {
          runs: { [repo.fullName]: [failed, cancelled] },
          artifacts: { [cancelled.id]: [{ ...artifactFor(cancelled), expired: true }] },
        },
      });

      await collectAll(app);

      for (const run of [failed, cancelled]) {
        expect(await runOf(app, run)).toMatchObject({
          verdict: 'error',
          error_reason: 'The devdigest-result artifact is missing',
          findings_count: null,
        });
      }
    });

    it('keeps the installation pending while its only runs are in progress or ended without a result (AC-52)', async () => {
      const agent = await newAgent();
      const repo = await newRepo();
      await install(agent, repo);
      const installRun = workflowRun(repo.fullName, { status: 'in_progress', conclusion: null });
      const first = await build({ github: { runs: { [repo.fullName]: [installRun] } } });
      await collectAll(first.app);
      expect((await overview(first.app, agent.id)).installations).toMatchObject([{ state: 'pending' }]);

      const cancelled = { ...installRun, status: 'completed', conclusion: 'cancelled' };
      const second = await build({ github: { runs: { [repo.fullName]: [cancelled] } } });
      await collectAll(second.app);

      expect(await runOf(second.app, cancelled)).toMatchObject({ verdict: 'error' });
      expect((await overview(second.app, agent.id)).installations).toMatchObject([
        { state: 'pending', last_run: { verdict: 'error' } },
      ]);
    });
  });
});
