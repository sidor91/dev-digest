import type { FastifyInstance } from 'fastify';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, EvalComparison } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T12 Promote (SPEC-2026-12-13-eval-pipeline, AC-53, AC-54, AC-56, and the
 * Edge case "Promote while a run of the same agent is queued or running")
 * through `buildApp` over real Postgres. Runs are written straight into the
 * tables with a chosen configuration copy; no model call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

interface RunConfigSpec {
  provider?: 'openai' | 'anthropic' | 'openrouter';
  model?: string;
  systemPrompt?: string;
  strategy?: 'single-pass' | 'map-reduce' | 'auto';
  skills?: { id: string; name: string; version: number }[];
  status?: 'queued' | 'running' | 'succeeded' | 'failed';
  startedAt?: Date;
}

suite('POST /eval-runs/:id/promote', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let foreignWorkspaceId: string;
  let count = 0;

  const db = () => pg.handle.db;

  const build = (env: Record<string, string> = {}) =>
    buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', ...env } as NodeJS.ProcessEnv),
      db: db(),
      overrides: {
        git: new MockGitClient(),
        github: new MockGitHubClient(),
        secrets: new MockSecretsProvider(),
        llm: { openrouter: new MockLLMProvider() },
      },
    });

  const insertAgent = async (ws = workspaceId) => {
    count += 1;
    const [row] = await db()
      .insert(t.agents)
      .values({
        workspaceId: ws,
        name: `Promote Reviewer ${count}`,
        provider: 'openrouter',
        model: 'current/model',
        systemPrompt: 'Current prompt.',
        strategy: 'map-reduce',
        version: 7,
      })
      .returning();
    return row!.id;
  };

  const insertSkill = async (name: string, version = 1) => {
    count += 1;
    const [row] = await db()
      .insert(t.skills)
      .values({ workspaceId, name: `${name} ${count}`, description: name, type: 'security', source: 'manual', body: `Rule ${name}.`, version })
      .returning();
    return { id: row!.id, name: row!.name, version: row!.version };
  };

  const link = (agentId: string, links: { skillId: string; enabled: boolean }[]) =>
    db()
      .insert(t.agentSkills)
      .values(links.map(({ skillId, enabled }, order) => ({ agentId, skillId, order, enabled })));

  const insertRun = async (agentId: string, spec: RunConfigSpec = {}, ws = workspaceId) => {
    const status = spec.status ?? 'succeeded';
    const config = {
      agent_version: 6,
      provider: spec.provider ?? 'anthropic',
      model: spec.model ?? 'run/model',
      system_prompt: spec.systemPrompt ?? 'Run prompt.',
      strategy: spec.strategy ?? 'single-pass',
      skills: (spec.skills ?? []).map((skill) => ({ ...skill, body: `Rule ${skill.name}.` })),
    };
    const [row] = await db()
      .insert(t.evalRuns)
      .values({
        workspaceId: ws,
        agentId,
        status,
        trials: 1,
        datasetNumber: 1,
        datasetFingerprint: 'fp-a0a0a0a0',
        caseCount: 0,
        scoringRuleVersion: 'file-line-overlap/1',
        config,
        cases: [],
        recall: 0.5,
        precision: 0.5,
        groundingPassRate: 1,
        startedAt: spec.startedAt ?? new Date(),
        finishedAt: status === 'queued' || status === 'running' ? null : new Date(),
      })
      .returning();
    return row!.id;
  };

  const promote = (runId: string, target = app) => target.inject({ method: 'POST', url: `/eval-runs/${runId}/promote` });

  /** The agent row, its links in link order, and its version snapshots: what a Promote may change. */
  const agentState = async (agentId: string) => {
    const [agent] = await db().select().from(t.agents).where(eq(t.agents.id, agentId));
    const links = await db()
      .select({ skillId: t.agentSkills.skillId, order: t.agentSkills.order, enabled: t.agentSkills.enabled })
      .from(t.agentSkills)
      .where(eq(t.agentSkills.agentId, agentId))
      .orderBy(asc(t.agentSkills.order));
    const versions = await db()
      .select({ version: t.agentVersions.version, configJson: t.agentVersions.configJson })
      .from(t.agentVersions)
      .where(eq(t.agentVersions.agentId, agentId))
      .orderBy(asc(t.agentVersions.version));
    return { agent, links, versions };
  };

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [foreign] = await db().insert(t.workspaces).values({ name: 'eval-promote-foreign' }).returning();
    foreignWorkspaceId = foreign!.id;
    app = await build();
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it("sets the run's fields and skill links in its order, enabled, and writes a new agent version (AC-53)", async () => {
    const agentId = await insertAgent();
    const [secrets, injection, extra] = [await insertSkill('Secrets', 3), await insertSkill('Injection', 2), await insertSkill('Extra')];
    // The agent now links an extra skill first and the run's second skill disabled.
    await link(agentId, [
      { skillId: extra.id, enabled: true },
      { skillId: injection.id, enabled: false },
      { skillId: secrets.id, enabled: true },
    ]);
    const runId = await insertRun(agentId, { skills: [secrets, injection] });

    const res = await promote(runId);

    // The answer is the agent with the run's provider, model, prompt and strategy, one version later.
    expect(res.statusCode, res.body).toBe(200);
    expect(Agent.parse(res.json())).toMatchObject({
      id: agentId,
      provider: 'anthropic',
      model: 'run/model',
      system_prompt: 'Run prompt.',
      strategy: 'single-pass',
      version: 8,
    });
    const state = await agentState(agentId);
    // The stored agent holds the same fields and version.
    expect(state.agent).toMatchObject({
      provider: 'anthropic',
      model: 'run/model',
      systemPrompt: 'Run prompt.',
      strategy: 'single-pass',
      version: 8,
    });
    // The links are exactly the run's skills, in the run's order, enabled; the extra link is removed.
    expect(state.links).toEqual([
      { skillId: secrets.id, order: 0, enabled: true },
      { skillId: injection.id, order: 1, enabled: true },
    ]);
    // Version 8 is snapshotted with the keys of every agent version and the run's skills in order.
    expect(state.versions).toEqual([
      {
        version: 8,
        configJson: {
          provider: 'anthropic',
          model: 'run/model',
          system_prompt: 'Run prompt.',
          output_schema: null,
          strategy: 'single-pass',
          ci_fail_on: 'critical',
          repo_intel: true,
          skills: [secrets.id, injection.id],
        },
      },
    ]);
  });

  it('refuses with 409 already_current and changes nothing when the agent already has the run configuration (AC-54)', async () => {
    const agentId = await insertAgent();
    const secrets = await insertSkill('Secrets');
    await link(agentId, [{ skillId: secrets.id, enabled: true }]);
    const older = await insertRun(agentId, { model: 'older/model', startedAt: new Date(Date.now() - 60_000) });
    const runId = await insertRun(agentId, { skills: [secrets] });
    // The first Promote applies the run; the second finds it current.
    expect((await promote(runId)).statusCode).toBe(200);
    const before = await agentState(agentId);

    const res = await promote(runId);

    // The second Promote is refused as already current.
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('already_current');
    // The agent, its links and its versions are unchanged: no version 9.
    expect(await agentState(agentId)).toEqual(before);
    // The comparison window shows the same run's button as already current, by the same rule.
    const compared = await app.inject({ method: 'GET', url: `/eval-runs/compare?base=${older}&head=${runId}` });
    expect(EvalComparison.parse(compared.json()).promote).toEqual({ base: 'available', head: 'already_current' });
  });

  it('refuses with 409 skill_missing naming the deleted skills and changes nothing (AC-56)', async () => {
    const agentId = await insertAgent();
    const [secrets, injection, kept] = [await insertSkill('Secrets'), await insertSkill('Injection'), await insertSkill('Kept')];
    await link(agentId, [{ skillId: kept.id, enabled: true }]);
    const runId = await insertRun(agentId, { skills: [secrets, kept, injection] });
    await db().delete(t.skills).where(eq(t.skills.id, injection.id));
    await db().delete(t.skills).where(eq(t.skills.id, secrets.id));
    const before = await agentState(agentId);

    const res = await promote(runId);

    // The Promote is refused and names the deleted skills as the run copied them, in the run's order.
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error).toEqual({
      code: 'skill_missing',
      message: `These skills no longer exist: ${secrets.name}, ${injection.name}`,
      details: { missing_skills: [secrets.name, injection.name] },
    });
    // The agent's fields, links and versions are unchanged.
    expect(await agentState(agentId)).toEqual(before);
  });

  it('leaves no partial change when a step after the agent update fails (AC-53)', async () => {
    const agentId = await insertAgent();
    const [secrets, extra] = [await insertSkill('Secrets'), await insertSkill('Extra')];
    await link(agentId, [{ skillId: extra.id, enabled: false }]);
    const prompt = 'Run prompt that must stay out of error bodies: sk-test-0000.';
    const runId = await insertRun(agentId, { systemPrompt: prompt, skills: [secrets] });
    const before = await agentState(agentId);
    // The version snapshot, written after the agent update and the link replacement, fails.
    await db().execute(sql.raw(`
      create function fail_promote_snapshot() returns trigger language plpgsql as $$
      begin
        if new.agent_id = '${agentId}' then raise exception 'snapshot write failed'; end if;
        return new;
      end $$;
      create trigger fail_promote_snapshot before insert on agent_versions
        for each row execute function fail_promote_snapshot();
    `));
    try {
      const res = await promote(runId);

      // The Promote fails without the run's prompt in the answer.
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain(prompt);
      // The agent's fields, version and links are as before: the earlier steps were rolled back.
      expect(await agentState(agentId)).toEqual(before);
    } finally {
      await db().execute(sql.raw(`
        drop trigger fail_promote_snapshot on agent_versions;
        drop function fail_promote_snapshot();
      `));
    }
  });

  it('leaves the configuration copy of a queued or running run of the agent as it was (Edge cases)', async () => {
    const agentId = await insertAgent();
    const finished = await insertRun(agentId, { model: 'promoted/model', startedAt: new Date(Date.now() - 60_000) });
    const running = await insertRun(agentId, { status: 'running', model: 'running/model' });
    const readConfig = async () =>
      (await db().select({ config: t.evalRuns.config }).from(t.evalRuns).where(eq(t.evalRuns.id, running)))[0]!.config;
    const copied = await readConfig();

    const res = await promote(finished);

    // Promote is allowed while the agent has a running run.
    expect(res.statusCode, res.body).toBe(200);
    // The running run keeps the configuration it copied at its start.
    expect(await readConfig()).toEqual(copied);
  });

  it('answers 404 for an unknown run and for a run of another workspace, changing nothing', async () => {
    const foreignAgent = await insertAgent(foreignWorkspaceId);
    const foreignRun = await insertRun(foreignAgent, {}, foreignWorkspaceId);
    const before = await agentState(foreignAgent);

    const [unknown, foreign] = [await promote(UNKNOWN_ID), await promote(foreignRun)];

    // Neither run is in the caller's workspace: both answer the route's own "Eval run not found".
    expect([unknown.statusCode, foreign.statusCode]).toEqual([404, 404]);
    expect([unknown.json().error.message, foreign.json().error.message]).toEqual(['Eval run not found', 'Eval run not found']);
    // The other workspace's agent is unchanged.
    expect(await agentState(foreignAgent)).toEqual(before);
  });

  it('rejects the eleventh Promote within a minute with 429 (rate limit)', async () => {
    const limited = await build({ NODE_ENV: 'production', LOG_LEVEL: 'silent' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) codes.push((await promote(UNKNOWN_ID, limited)).statusCode);

      // Ten Promotes are answered; the eleventh is limited.
      expect(codes).toEqual([...Array(10).fill(404), 429]);
    } finally {
      await limited.close();
    }
  });
});
