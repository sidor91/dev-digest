import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import * as t from '../src/db/schema.js';
import type { CiRunDraft, InstallationDraft } from '../src/modules/ci/application/ports.js';
import { AgentsRepository } from '../src/modules/agents/repository.js';
import { reviewCostsForPulls } from '../src/modules/pulls/review-costs.js';
import { listRunsForPull } from '../src/modules/reviews/repository/run.repo.js';
import { SkillsRepository } from '../src/modules/skills/infrastructure/skills-repository.js';
import { REJECTED } from '../src/modules/ci/application/collect.js';
import { DrizzleCiStore } from '../src/modules/ci/infrastructure/ci-store.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T5 storage of Export to CI (spec AC-33, AC-36, AC-42 to AC-44, AC-52, AC-67;
 * plan D4): migration 0026 and the CI store, against a real Postgres.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

suite('CI storage', () => {
  let pg: PgFixture;

  let workspaceId: string;
  let otherWorkspaceId: string;
  let agentA: string;
  let agentB: string;
  let seq = 0;

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    const workspace = async (name: string) => (await db.insert(t.workspaces).values({ name }).returning())[0]!.id;
    workspaceId = await workspace('ci');
    otherWorkspaceId = await workspace('other');
    agentA = await newAgent('Agent A');
    agentB = await newAgent('Agent B');
  });

  const newAgent = async (name: string, inWorkspace = workspaceId) =>
    (
      await pg.handle.db
        .insert(t.agents)
        .values({ workspaceId: inWorkspace, name, provider: 'openrouter', model: 'm', systemPrompt: 'p' })
        .returning()
    )[0]!.id;

  const newRepo = async (inWorkspace = workspaceId) => {
    const name = `repo-${++seq}`;
    const [repo] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId: inWorkspace, owner: 'acme', name, fullName: `acme/${name}` })
      .returning();
    return { id: repo!.id, fullName: repo!.fullName };
  };

  const store = () => new DrizzleCiStore(pg.handle.db);

  let runSeq = 7_000_000_000;

  /** A run of `installation` as the collector would store it; each call gets a new GitHub run ID. */
  const runDraft = (
    repo: { id: string; fullName: string },
    installationId: string | null,
    overrides: Partial<CiRunDraft> = {},
  ): CiRunDraft => ({
    workspaceId,
    installationId,
    repoId: repo.id,
    repoFullName: repo.fullName,
    agentId: agentA,
    agentName: 'Agent A',
    githubRunId: String(++runSeq),
    runAttempt: 1,
    commitSha: 'b'.repeat(40),
    prNumber: 42,
    prUrl: `https://github.com/${repo.fullName}/pull/42`,
    githubUrl: `https://github.com/${repo.fullName}/actions/runs/${runSeq}`,
    ranAt: '2026-12-17T10:00:00.000Z',
    verdict: 'running',
    errorReason: null,
    critical: null,
    warning: null,
    suggestion: null,
    findingsCount: null,
    costUsd: null,
    durationS: null,
    artifactAccepted: false,
    ...overrides,
  });

  const draft = (
    repo: { id: string; fullName: string },
    overrides: Partial<InstallationDraft> = {},
  ): InstallationDraft => ({
    workspaceId,
    agentId: agentA,
    repoId: repo.id,
    repoFullName: repo.fullName,
    targetType: 'gha',
    configVersion: 3,
    ciFailOn: 'warning',
    postAs: 'pr_comment',
    triggers: ['opened', 'synchronize'],
    prUrl: `https://github.com/${repo.fullName}/pull/9`,
    filesDigest: 'a'.repeat(64),
    ...overrides,
  });

  afterAll(async () => {
    await pg?.stop();
  });

  describe('migration 0026', () => {
    it('refuses to upgrade over legacy installation or run rows, deleting nothing (D4)', async () => {
      await pg.handle.db.execute(sql`create database ci_upgrade`);
      const url = new URL(pg.url);
      url.pathname = '/ci_upgrade';
      const database = createDb(url.href);
      const folder = await mkdtemp(join(tmpdir(), 'ci-migrations-'));
      try {
        const source = new URL('../src/db/migrations/', import.meta.url);
        const journal = JSON.parse(await readFile(new URL('meta/_journal.json', source), 'utf8'));
        // The database just before the CI migration: every earlier migration applied.
        const ciMigration = journal.entries.findIndex(({ tag }: { tag: string }) => tag === '0026_ci_export');
        journal.entries = journal.entries.slice(0, ciMigration);
        await mkdir(join(folder, 'meta'));
        await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
        for (const { tag } of journal.entries) {
          await copyFile(new URL(`${tag}.sql`, source), join(folder, `${tag}.sql`));
        }
        await database.db.execute(sql`create extension vector`);
        await migrate(database.db, { migrationsFolder: folder });

        // The tables exist since 0000 and nothing on main writes them; a hand-made row is legacy.
        const [workspace] = await database.db.insert(t.workspaces).values({ name: 'legacy' }).returning();
        const [agent] = await database.db
          .insert(t.agents)
          .values({ workspaceId: workspace!.id, name: 'Old', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
          .returning();
        const [installation] = await database.db.execute<{ id: string }>(sql`
          insert into ci_installations (agent_id, repo, target_type)
          values (${agent!.id}, 'acme/legacy', 'gha') returning id`);
        await database.db.execute(sql`
          insert into ci_runs (ci_installation_id, pr_number, status, source)
          values (${installation!.id}, 7, 'succeeded', 'ci'), (null, 8, 'failed', 'ci')`);
        const counts = async () => {
          const [row] = await database.db.execute<{ installations: number; runs: number }>(sql`
            select (select count(*) from ci_installations)::int as installations,
                   (select count(*) from ci_runs)::int as runs`);
          return row;
        };
        const columns = async () => {
          const found = await database.db.execute<{ column_name: string }>(
            sql`select column_name from information_schema.columns where table_name = 'ci_installations'`,
          );
          return found.map((c) => c.column_name);
        };

        const refusal = await runMigrations(url.href).then(
          () => undefined,
          (error: Error) => error,
        );

        expect(refusal, 'runMigrations must reject while legacy CI rows exist').toBeDefined();
        const { message } = refusal!.cause as Error;
        expect(message).toContain('ci_installations has 1 row');
        expect(message).toContain('ci_runs has 2 rows');
        expect(message).toMatch(/nothing was changed/i);
        expect(message).toMatch(/delete/i);
        expect(await counts()).toEqual({ installations: 1, runs: 2 });
        expect(await columns()).not.toContain('repo_id');

        await database.db.execute(sql`delete from ci_runs`);
        await database.db.execute(sql`delete from ci_installations`);
        await runMigrations(url.href);

        expect(await columns()).toContain('repo_id');
      } finally {
        await database.close();
        await rm(folder, { recursive: true, force: true });
      }
    });
  });

  describe('installations', () => {
    it('records one pending installation with its settings and lists it by agent (AC-33)', async () => {
      const repo = await newRepo();

      const { installation, replaced } = await store().replaceInstallation(draft(repo));

      expect(replaced).toBeNull();
      expect(installation).toMatchObject({
        agentId: agentA,
        agentName: 'Agent A',
        repoId: repo.id,
        repoFullName: repo.fullName,
        targetType: 'gha',
        state: 'pending',
        configVersion: 3,
        ciFailOn: 'warning',
        postAs: 'pr_comment',
        triggers: ['opened', 'synchronize'],
        prUrl: `https://github.com/${repo.fullName}/pull/9`,
        filesDigest: 'a'.repeat(64),
        lastRun: null,
      });
      expect(Date.parse(installation.installedAt)).not.toBeNaN();
      expect(await store().listInstallations(workspaceId, { agentId: agentA })).toContainEqual(installation);
      expect(await store().listInstallations(workspaceId, { agentId: agentB })).not.toContainEqual(installation);
      expect(await store().listInstallations(workspaceId, { repoId: repo.id })).toEqual([installation]);
      expect(await store().listInstallations(otherWorkspaceId)).not.toContainEqual(installation);
    });

    it('keeps the pull request link null for a zip install', async () => {
      const repo = await newRepo();

      const { installation } = await store().replaceInstallation(draft(repo, { prUrl: null }));

      expect(installation.prUrl).toBeNull();
    });

    it('replaces the installation of another agent in the same repository and says whose it was (AC-7, AC-33)', async () => {
      const repo = await newRepo();
      const first = await store().replaceInstallation(draft(repo));

      const second = await store().replaceInstallation(
        draft(repo, { agentId: agentB, ciFailOn: 'never', postAs: 'none', triggers: ['reopened'], prUrl: null }),
      );

      expect(second.replaced).toEqual({ agentId: agentA, agentName: 'Agent A' });
      expect(second.installation).toMatchObject({
        agentId: agentB,
        agentName: 'Agent B',
        ciFailOn: 'never',
        postAs: 'none',
        triggers: ['reopened'],
        state: 'pending',
      });
      expect(second.installation.id).not.toBe(first.installation.id);
      expect(await store().listInstallations(workspaceId, { repoId: repo.id })).toEqual([second.installation]);
      expect(await store().listInstallations(workspaceId, { agentId: agentA })).not.toContainEqual(
        expect.objectContaining({ repoId: repo.id }),
      );
    });

    it('ends with exactly one installation when two exports into one repository run at once', async () => {
      const repo = await newRepo();
      // A slow insert keeps the first export open while the second one starts.
      await pg.handle.db.execute(sql`
        create function ci_slow_installation_insert() returns trigger language plpgsql as
        $$ begin perform pg_sleep(0.3); return new; end $$`);
      await pg.handle.db.execute(sql`
        create trigger ci_slow_installation_insert before insert on ci_installations
        for each row execute function ci_slow_installation_insert()`);

      let results;
      try {
        results = await Promise.all([
          store().replaceInstallation(draft(repo, { agentId: agentA })),
          store().replaceInstallation(draft(repo, { agentId: agentB })),
        ]);
      } finally {
        await pg.handle.db.execute(sql`drop trigger ci_slow_installation_insert on ci_installations`);
        await pg.handle.db.execute(sql`drop function ci_slow_installation_insert()`);
      }

      const stored = await store().listInstallations(workspaceId, { repoId: repo.id });
      expect(stored).toHaveLength(1);
      expect([agentA, agentB]).toContain(stored[0]!.agentId);
      expect(results.filter((r) => r.replaced === null)).toHaveLength(1);
    });

    it('rejects values outside the closed sets and a second row per repository in the database', async () => {
      const repo = await newRepo();
      const row = {
        workspaceId,
        agentId: agentA,
        repoId: repo.id,
        repo: repo.fullName,
        targetType: 'gha' as const,
        configVersion: 1,
        ciFailOn: 'critical' as const,
        postAs: 'none' as const,
        triggers: ['opened'],
        filesDigest: 'd',
      };
      const insert = (overrides: Record<string, unknown>) =>
        pg.handle.db.insert(t.ciInstallations).values({ ...row, ...overrides } as typeof row);

      await expect(insert({ postAs: 'slack' })).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(insert({ ciFailOn: 'sometimes' })).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(insert({ triggers: [] })).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(insert({ triggers: ['opened', 'closed'] })).rejects.toMatchObject({ cause: { code: '23514' } });
      await insert({});
      await expect(insert({ agentId: agentB })).rejects.toMatchObject({ cause: { code: '23505' } });
    });
  });

  describe('runs', () => {
    it('stores a run by its GitHub run ID, lists it newest first and makes the installation active (AC-42, AC-52)', async () => {
      const repo = await newRepo();
      const { installation } = await store().replaceInstallation(draft(repo));
      expect(installation.state).toBe('pending');

      const older = runDraft(repo, installation.id, { ranAt: '2026-12-17T09:00:00.000Z', verdict: 'running' });
      const newer = runDraft(repo, installation.id, {
        ranAt: '2026-12-17T10:00:00.000Z',
        verdict: 'blocked',
        critical: 2,
        warning: 1,
        suggestion: 0,
        findingsCount: 3,
        costUsd: 0.0123,
        durationS: 41.5,
        artifactAccepted: true,
      });
      const first = await store().upsertRun(older);
      const second = await store().upsertRun(newer);

      expect(first).toMatchObject({ written: true, agentRunId: null });
      expect(second.written).toBe(true);
      const [active] = await store().listInstallations(workspaceId, { repoId: repo.id });
      expect(active).toMatchObject({
        state: 'active',
        lastRun: { verdict: 'blocked', ranAt: '2026-12-17T10:00:00.000Z', githubUrl: newer.githubUrl },
      });
      const runs = (await store().listRuns(workspaceId)).filter((run) => run.repoId === repo.id);
      expect(runs).toEqual([
        {
          id: second.id,
          installationId: installation.id,
          repoId: repo.id,
          repoFullName: repo.fullName,
          prNumber: 42,
          prTitle: null,
          prUrl: newer.prUrl,
          commitSha: 'b'.repeat(40),
          agentId: agentA,
          agentName: 'Agent A',
          verdict: 'blocked',
          errorReason: null,
          critical: 2,
          warning: 1,
          suggestion: 0,
          findingsCount: 3,
          costUsd: 0.0123,
          durationS: 41.5,
          githubUrl: newer.githubUrl,
          githubRunId: newer.githubRunId,
          ranAt: '2026-12-17T10:00:00.000Z',
        },
        expect.objectContaining({ id: first.id, verdict: 'running' }),
      ]);
    });

    it('updates the run on a re-run attempt and ignores an older attempt or a late running read (AC-36)', async () => {
      const repo = await newRepo();
      const { installation } = await store().replaceInstallation(draft(repo));
      const first = runDraft(repo, installation.id, { runAttempt: 1, verdict: 'running' });
      const rowsFor = async () =>
        (await store().listRuns(workspaceId)).filter((run) => run.githubRunId === first.githubRunId);

      await store().upsertRun(first);
      const finished = await store().upsertRun({ ...first, verdict: 'passed', critical: 0, warning: 0, suggestion: 1 });
      const late = await store().upsertRun({ ...first, verdict: 'running' });
      const rerun = await store().upsertRun({ ...first, runAttempt: 2, verdict: 'blocked', critical: 1 });
      const stale = await store().upsertRun({ ...first, runAttempt: 1, verdict: 'error', errorReason: 'old' });

      expect([finished.written, late.written, rerun.written, stale.written]).toEqual([true, false, true, false]);
      expect(new Set([finished.id, late.id, rerun.id, stale.id]).size).toBe(1);
      expect(await rowsFor()).toEqual([
        expect.objectContaining({ id: finished.id, verdict: 'blocked', critical: 1, errorReason: null }),
      ]);
      const [stored] = await pg.handle.db.execute<{ attempt: number }>(
        sql`select run_attempt as attempt from ci_runs where id = ${finished.id}`,
      );
      expect(stored!.attempt).toBe(2);
    });

    it('deletes a stored run with its agent_runs row and reports whether one existed (AC-67)', async () => {
      const repo = await newRepo();
      const agent = await newAgent('Deleter');
      const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));
      const run = runDraft(repo, installation.id, {
        agentId: agent,
        verdict: 'passed',
        findingsCount: 0,
        costUsd: 0.01,
        durationS: 3,
        artifactAccepted: true,
      });
      const { agentRunId } = await store().upsertRun(run);
      expect(agentRunId).not.toBeNull();

      expect(await store().deleteRun(workspaceId, run.githubRunId)).toBe(true);
      expect(await store().deleteRun(workspaceId, run.githubRunId)).toBe(false);
      expect(await store().deleteRun(otherWorkspaceId, run.githubRunId)).toBe(false);

      expect(await store().runState(workspaceId, run.githubRunId)).toBeNull();
      expect(await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, agentRunId!))).toEqual([]);
      expect((await store().listInstallations(workspaceId, { repoId: repo.id }))[0]!.state).toBe('pending');
    });

    it('keeps the installation pending until a real review is collected, not for the install pull request run (AC-52)', async () => {
      const state = async (repo: { id: string }) =>
        (await store().listInstallations(workspaceId, { repoId: repo.id }))[0]!.state;
      const installed = async () => {
        const repo = await newRepo();
        const { installation } = await store().replaceInstallation(draft(repo));
        return { repo, installationId: installation.id };
      };

      const inProgress = await installed();
      await store().upsertRun(runDraft(inProgress.repo, inProgress.installationId, { verdict: 'running' }));
      expect(await state(inProgress.repo)).toBe('pending');

      const cancelled = await installed();
      await store().upsertRun(
        runDraft(cancelled.repo, cancelled.installationId, { verdict: 'error', errorReason: REJECTED.missing }),
      );
      expect(await state(cancelled.repo)).toBe('pending');

      const reviewed = await installed();
      await store().upsertRun(runDraft(reviewed.repo, reviewed.installationId, { verdict: 'running' }));
      await store().upsertRun(
        runDraft(reviewed.repo, reviewed.installationId, {
          verdict: 'passed',
          critical: 0,
          warning: 0,
          suggestion: 0,
          findingsCount: 0,
          artifactAccepted: true,
        }),
      );
      expect(await state(reviewed.repo)).toBe('active');

      const blocked = await installed();
      await store().upsertRun(
        runDraft(blocked.repo, blocked.installationId, { verdict: 'blocked', critical: 1, findingsCount: 1, artifactAccepted: true }),
      );
      expect(await state(blocked.repo)).toBe('active');

      const refused = await installed();
      await store().upsertRun(
        runDraft(refused.repo, refused.installationId, { verdict: 'error', errorReason: REJECTED.commit }),
      );
      expect(await state(refused.repo)).toBe('active');
    });

    it('makes the installation active for a collected review with verdict error and no reason (AC-52)', async () => {
      // The runner's gate can trip while the installation's fail-on level does not, so an accepted artifact is `error` with a NULL reason.
      const repo = await newRepo();
      const { installation } = await store().replaceInstallation(draft(repo));
      expect(installation.state).toBe('pending');

      await store().upsertRun(
        runDraft(repo, installation.id, {
          verdict: 'error',
          errorReason: null,
          critical: 0,
          warning: 1,
          suggestion: 0,
          findingsCount: 1,
          artifactAccepted: true,
        }),
      );

      const [after] = await store().listInstallations(workspaceId, { repoId: repo.id });
      expect(after!.state).toBe('active');
    });

    it('joins the pull request title only when the pull request is imported, and imports nothing (AC-44, AC-47)', async () => {
      const repo = await newRepo();
      const { installation } = await store().replaceInstallation(draft(repo));
      await pg.handle.db.insert(t.pullRequests).values({
        workspaceId,
        repoId: repo.id,
        number: 42,
        title: 'Retry payment calls',
        author: 'dev',
        branch: 'feature/retry',
        base: 'main',
        headSha: 'c'.repeat(40),
      });
      const pullsBefore = await pg.handle.db.select().from(t.pullRequests);
      const imported = await store().upsertRun(runDraft(repo, installation.id, { prNumber: 42 }));
      const unknown = await store().upsertRun(runDraft(repo, installation.id, { prNumber: 43, prUrl: null }));

      const runs = await store().listRuns(workspaceId, { agentId: agentA });

      expect(runs.find((run) => run.id === imported.id)).toMatchObject({ prNumber: 42, prTitle: 'Retry payment calls' });
      expect(runs.find((run) => run.id === unknown.id)).toMatchObject({ prNumber: 43, prTitle: null, prUrl: null });
      expect(await pg.handle.db.select().from(t.pullRequests)).toHaveLength(pullsBefore.length);
    });

    it('filters runs by agent and workspace, and limits to the newest ones', async () => {
      const repo = await newRepo();
      const agent = await newAgent('Filtered');
      const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));
      const times = ['2026-12-10T10:00:00.000Z', '2026-12-12T10:00:00.000Z', '2026-12-11T10:00:00.000Z'];
      for (const ranAt of times) {
        await store().upsertRun(runDraft(repo, installation.id, { agentId: agent, agentName: 'Filtered', ranAt }));
      }
      const otherRepo = await newRepo(otherWorkspaceId);
      await store().upsertRun({
        ...runDraft(otherRepo, null, { agentId: null, agentName: 'Foreign' }),
        workspaceId: otherWorkspaceId,
      });

      const all = await store().listRuns(workspaceId, { agentId: agent });
      const newest = await store().listRuns(workspaceId, { agentId: agent, limit: 2 });

      expect(all.map((run) => run.ranAt)).toEqual([times[1], times[2], times[0]]);
      expect(newest.map((run) => run.ranAt)).toEqual([times[1], times[2]]);
      expect((await store().listRuns(workspaceId)).some((run) => run.agentName === 'Foreign')).toBe(false);
      expect((await store().listRuns(otherWorkspaceId)).map((run) => run.agentName)).toContain('Foreign');
    });

    it('keeps the runs of a replaced installation with the agent name recorded in them', async () => {
      const repo = await newRepo();
      const first = await store().replaceInstallation(draft(repo, { agentId: agentA }));
      const run = await store().upsertRun(runDraft(repo, first.installation.id, { verdict: 'passed' }));

      const second = await store().replaceInstallation(draft(repo, { agentId: agentB }));

      const kept = (await store().listRuns(workspaceId)).find((r) => r.id === run.id);
      expect(kept).toMatchObject({ installationId: null, agentId: agentA, agentName: 'Agent A' });
      // The new installation does not inherit the old agent's runs: it is still pending.
      expect(second.installation.state).toBe('pending');
      expect(second.installation.lastRun).toBeNull();
    });

    it('deletes the installations of a deleted agent and keeps its runs, and keeps runs of a deleted repository', async () => {
      const agent = await newAgent('Doomed');
      const repo = await newRepo();
      const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));
      const run = await store().upsertRun(runDraft(repo, installation.id, { agentId: agent, agentName: 'Doomed' }));

      await pg.handle.db.delete(t.agents).where(eq(t.agents.id, agent));

      expect(await store().listInstallations(workspaceId, { repoId: repo.id })).toEqual([]);
      expect((await store().listRuns(workspaceId)).find((r) => r.id === run.id)).toMatchObject({
        agentId: null,
        agentName: 'Doomed',
        installationId: null,
        repoId: repo.id,
      });

      await pg.handle.db.delete(t.repos).where(eq(t.repos.id, repo.id));
      expect((await store().listRuns(workspaceId)).find((r) => r.id === run.id)).toMatchObject({
        repoId: null,
        repoFullName: repo.fullName,
      });
    });

    it('leaves PR run history, PR costs, agent 7-day stats and skill stats unchanged (AC-43)', async () => {
      const { db } = pg.handle;
      const repo = await newRepo();
      const agent = await newAgent('Isolated');
      const [skill] = await db
        .insert(t.skills)
        .values({ workspaceId, name: 'Isolated skill', description: 'd', type: 'custom', source: 'manual', body: 'b' })
        .returning();
      const [pull] = await db
        .insert(t.pullRequests)
        .values({
          workspaceId,
          repoId: repo.id,
          number: 42,
          title: 'Local review',
          author: 'dev',
          branch: 'feature/x',
          base: 'main',
          headSha: 'e'.repeat(40),
        })
        .returning();
      await db.insert(t.agentRuns).values({
        workspaceId,
        agentId: agent,
        prId: pull!.id,
        status: 'done',
        source: 'local',
        costUsd: 0.1,
        skillsUsed: [{ id: skill!.id, name: 'Isolated skill', version: 1 }],
      });
      const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));
      const snapshot = async () => ({
        history: await listRunsForPull(db, workspaceId, pull!.id),
        costs: await reviewCostsForPulls(db, workspaceId, [pull!.id]),
        agent: (await new AgentsRepository(db).list(workspaceId))
          .filter((row) => row.agent.id === agent)
          .map(({ runs, avgCost, acceptRate }) => ({ runs, avgCost, acceptRate })),
        skill: await new SkillsRepository(db).stats(workspaceId, skill!.id),
      });
      const before = await snapshot();
      expect(before.agent).toEqual([{ runs: 1, avgCost: 0.1, acceptRate: null }]);
      expect(before.history).toHaveLength(1);

      for (const verdict of ['passed', 'blocked', 'error'] as const) {
        await store().upsertRun(
          runDraft(repo, installation.id, {
            agentId: agent,
            verdict,
            findingsCount: 4,
            costUsd: 9,
            durationS: 5,
            // The same pull request number as the local run, as a CI run of an imported pull request has.
            prNumber: 42,
            artifactAccepted: true,
          }),
        );
      }

      expect(await db.select().from(t.agentRuns).where(sql`source = 'ci' and agent_id = ${agent}`)).toHaveLength(3);
      expect(await snapshot()).toEqual(before);
    });

    it('rejects a verdict outside the four values in the database', async () => {
      const repo = await newRepo();
      const bad = runDraft(repo, null, { verdict: 'succeeded' as never });

      await expect(store().upsertRun(bad)).rejects.toMatchObject({ cause: { code: '23514' } });
    });

    describe('agent_runs row of an accepted run (AC-43)', () => {
      const ciAgentRuns = (agentId: string) =>
        pg.handle.db
          .select()
          .from(t.agentRuns)
          .where(sql`${t.agentRuns.agentId} = ${agentId} and ${t.agentRuns.source} = 'ci'`);
      const accepted = {
        verdict: 'blocked' as const,
        critical: 1,
        warning: 2,
        suggestion: 3,
        findingsCount: 6,
        costUsd: 0.05,
        durationS: 12.3456,
        artifactAccepted: true,
      };

      it('writes one row with source ci, no pull request, the cost, duration, findings and verdict', async () => {
        const repo = await newRepo();
        const agent = await newAgent('Accepted writer');
        const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));

        const result = await store().upsertRun(
          runDraft(repo, installation.id, { ...accepted, agentId: agent, agentName: 'Accepted writer' }),
        );

        const rows = await ciAgentRuns(agent);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: result.agentRunId,
          workspaceId,
          agentId: agent,
          prId: null,
          source: 'ci',
          status: 'blocked',
          costUsd: 0.05,
          durationMs: 12346,
          findingsCount: 6,
        });
        expect(rows[0]!.ranAt.toISOString()).toBe('2026-12-17T10:00:00.000Z');
        const [link] = await pg.handle.db.execute<{ agent_run_id: string }>(
          sql`select agent_run_id from ci_runs where id = ${result.id}`,
        );
        expect(link!.agent_run_id).toBe(result.agentRunId);
      });

      it('updates that row on a re-run and removes it when the run is no longer accepted', async () => {
        const repo = await newRepo();
        const agent = await newAgent('Accepted updater');
        const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));
        const first = runDraft(repo, installation.id, { ...accepted, agentId: agent });

        const one = await store().upsertRun(first);
        const two = await store().upsertRun({ ...first, runAttempt: 2, verdict: 'passed', costUsd: 0.07 });
        const afterRerun = await ciAgentRuns(agent);
        const three = await store().upsertRun({
          ...first,
          runAttempt: 3,
          verdict: 'error',
          errorReason: 'artifact missing',
          critical: null,
          warning: null,
          suggestion: null,
          findingsCount: null,
          costUsd: null,
          durationS: null,
          artifactAccepted: false,
        });

        expect(two.agentRunId).toBe(one.agentRunId);
        expect(afterRerun).toHaveLength(1);
        expect(afterRerun[0]).toMatchObject({ id: one.agentRunId, status: 'passed', costUsd: 0.07 });
        expect(three.agentRunId).toBeNull();
        expect(await ciAgentRuns(agent)).toHaveLength(0);
        expect(await store().runState(workspaceId, first.githubRunId)).toEqual({ verdict: 'error', runAttempt: 3 });
      });

      it('ends with one run and one agent_runs row when two collections store the same run at once (AC-36)', async () => {
        const repo = await newRepo();
        const agent = await newAgent('Accepted racer');
        const { installation } = await store().replaceInstallation(draft(repo, { agentId: agent }));
        // A slow agent_runs insert keeps the first collection open while the second one starts.
        await pg.handle.db.execute(sql`
          create function ci_slow_agent_run_insert() returns trigger language plpgsql as
          $$ begin if new.source = 'ci' then perform pg_sleep(0.3); end if; return new; end $$`);
        await pg.handle.db.execute(sql`
          create trigger ci_slow_agent_run_insert before insert on agent_runs
          for each row execute function ci_slow_agent_run_insert()`);
        const run = runDraft(repo, installation.id, { ...accepted, agentId: agent });

        let results;
        try {
          results = await Promise.all([store().upsertRun(run), store().upsertRun(run)]);
        } finally {
          await pg.handle.db.execute(sql`drop trigger ci_slow_agent_run_insert on agent_runs`);
          await pg.handle.db.execute(sql`drop function ci_slow_agent_run_insert()`);
        }

        expect(results[0].id).toBe(results[1].id);
        expect(results[0].agentRunId).toBe(results[1].agentRunId);
        expect(results[0].agentRunId).not.toBeNull();
        const runs = (await store().listRuns(workspaceId)).filter((r) => r.githubRunId === run.githubRunId);
        expect(runs).toHaveLength(1);
        expect(await ciAgentRuns(agent)).toHaveLength(1);
      });
    });
  });
});
