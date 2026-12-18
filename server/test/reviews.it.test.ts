import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockLLMProvider, MockEmbedder, MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import { runBus } from '../src/platform/sse.js';
import * as t from '../src/db/schema.js';
import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import type { Review, RunTrace, Skill, StructuredRequest } from '@devdigest/shared';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

/**
 * A unified diff touching src/config.ts (line 11 added) so grounding can keep a
 * finding on line 11 and drop one on line 999 / a non-existent file.
 */
const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;

/** A Review fixture: one valid finding (line 11), one hallucinated (line 999). */
const REVIEW_FIXTURE: Review = {
  verdict: 'request_changes',
  summary: 'Hardcoded Stripe secret introduced.',
  score: 42,
  findings: [
    {
      id: 'f-valid',
      severity: 'CRITICAL',
      category: 'security',
      title: 'Hardcoded Stripe secret key',
      file: 'src/config.ts',
      start_line: 11,
      end_line: 11,
      rationale: 'A live Stripe key is committed in source.',
      suggestion: 'Move the key to an environment variable.',
      confidence: 0.95,
      kind: 'finding',
    },
    {
      id: 'f-halluc',
      severity: 'WARNING',
      category: 'bug',
      title: 'Phantom finding on a line not in the diff',
      file: 'src/config.ts',
      start_line: 999,
      end_line: 999,
      rationale: 'This line does not exist in the diff.',
      confidence: 0.5,
      kind: 'finding',
    },
  ],
};

let repoSeq = 0;
async function setupRepoAndPr(db: PgFixture['handle']['db'], workspaceId: string) {
  const name = `payments-api-${repoSeq++}`;
  const [repo] = await db
    .insert(t.repos)
    .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}` })
    .returning();
  const [pr] = await db
    .insert(t.pullRequests)
    .values({
      workspaceId,
      repoId: repo!.id,
      number: 482,
      title: 'Add rate limiting',
      author: 'marisa.koch',
      branch: 'feat/rl',
      base: 'main',
      headSha: 'a1b2c3d4',
      additions: 1,
      deletions: 0,
      filesCount: 1,
      status: 'needs_review',
      body: 'Add rate limiting. Closes #471.',
    })
    .returning();
  // persist the patch so the reviewer can reconstruct a diff (MockGit also returns one)
  await db.insert(t.prFiles).values({
    prId: pr!.id,
    path: 'src/config.ts',
    additions: 1,
    deletions: 0,
    patch: '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,',
  });
  return { repo: repo!, pr: pr! };
}

d('A2 reviews + agents (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    await seed(pg.handle.db);
    const [ws] = await pg.handle.db.select().from(t.workspaces);
    workspaceId = ws!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  function appWith(structured: unknown, provider: 'openai' | 'anthropic' = 'openai') {
    return buildApp({
      config: config(),
      db: pg.handle.db,
      overrides: {
        secrets: new MockSecretsProvider(),
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: DIFF }),
        llm: {
          [provider]: new MockLLMProvider(provider, { structured }),
        },
      },
    });
  }

  it('agents CRUD', async () => {
    const app = await appWith(REVIEW_FIXTURE);

    const created = await app.inject({
      method: 'POST',
      url: '/agents',
      payload: {
        name: 'Test Reviewer',
        provider: 'openai',
        model: 'gpt-4.1',
        system_prompt: 'You are a reviewer.',
      },
    });
    expect(created.statusCode).toBe(201);
    const agent = created.json();
    expect(agent.version).toBe(1);

    const list = (await app.inject({ method: 'GET', url: '/agents' })).json();
    expect(list.some((a: { id: string }) => a.id === agent.id)).toBe(true);

    // a config change bumps version
    const updated = (
      await app.inject({
        method: 'PUT',
        url: `/agents/${agent.id}`,
        payload: { system_prompt: 'Updated prompt.' },
      })
    ).json();
    expect(updated.version).toBe(2);

    await app.close();
  });

  it('runs a review: map-reduce + grounding drops the hallucinated finding, keeps the valid one', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);

    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'Sec', provider: 'openai', model: 'gpt-4.1', system_prompt: 'sec' },
      })
    ).json();

    const res = await app.inject({
      method: 'POST',
      url: `/pulls/${pr.id}/review`,
      payload: { agentId: agent.id },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.runs).toHaveLength(1);

    // runReview is fire-and-forget: wait for the background run, then read the
    // persisted reviews (the POST returns runIds, not the reviews themselves).
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
    const reviews = (
      await app.inject({ method: 'GET', url: `/pulls/${pr.id}/reviews` })
    ).json();
    expect(reviews).toHaveLength(1);

    const review = reviews[0];
    expect(review.verdict).toBe('request_changes');
    // Score is derived from the GROUNDED findings, not the model's self-reported
    // 42: grounding keeps one CRITICAL (line 11) ⇒ 100 − 35 = 65.
    expect(review.score).toBe(65);
    // grounding kept only the valid finding (line 11), dropped the line-999 one
    expect(review.findings).toHaveLength(1);
    expect(review.findings[0].file).toBe('src/config.ts');
    expect(review.findings[0].start_line).toBe(11);

    // a run_traces document was written (single doc)
    const runId = body.runs[0].run_id;
    const trace = (await app.inject({ method: 'GET', url: `/runs/${runId}/trace` })).json();
    expect(trace.config.model).toBe('gpt-4.1');
    expect(trace.stats.grounding).toBe('1/2 passed');
    expect(trace.log.length).toBeGreaterThan(0);

    // agent_runs row populated for A5 to aggregate
    const [run] = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
    expect(run!.status).toBe('done');
    expect(run!.findingsCount).toBe(1);
    expect(run!.grounding).toBe('1/2 passed');

    await app.close();
  });

  it('dual-provider structured output: anthropic provider returns the same Review shape', async () => {
    const app = await appWith(REVIEW_FIXTURE, 'anthropic');
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'Claude Rev', provider: 'anthropic', model: 'claude-x', system_prompt: 'rev' },
      })
    ).json();
    await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.id } });
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
    const reviews = (
      await app.inject({ method: 'GET', url: `/pulls/${pr.id}/reviews` })
    ).json();
    expect(reviews[0].findings).toHaveLength(1);
    expect(reviews[0].model).toBe('claude-x');
    await app.close();
  });

  it('accepts known and null cost sources and rejects invalid sources in both run tables', async () => {
    const { db, sql } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const allowedSources = ['reported', 'estimated', null] as const;
    const runs = await db.insert(t.agentRuns)
      .values(allowedSources.map((costSource) => ({ workspaceId, prId: pr.id, costSource })))
      .returning({ id: t.agentRuns.id, costSource: t.agentRuns.costSource });
    const deletedRuns = await db.insert(t.deletedRunCosts)
      .values(allowedSources.map((costSource) => ({ runId: randomUUID(), workspaceId, prId: pr.id, costSource })))
      .returning({ id: t.deletedRunCosts.runId, costSource: t.deletedRunCosts.costSource });

    expect(new Set(runs.map((run) => run.costSource))).toEqual(new Set(allowedSources));
    expect(new Set(deletedRuns.map((run) => run.costSource))).toEqual(new Set(allowedSources));

    await Promise.all([
      expect(sql`update agent_runs set cost_source = 'invalid' where id = ${runs[0]!.id}`)
        .rejects.toMatchObject({ code: '23514', constraint_name: 'agent_runs_cost_source_check' }),
      expect(sql`update deleted_run_costs set cost_source = 'invalid' where run_id = ${deletedRuns[0]!.id}`)
        .rejects.toMatchObject({ code: '23514', constraint_name: 'deleted_run_costs_cost_source_check' }),
    ]);
  });

  it('keeps tracked PR spend and its completeness when runs are removed from history', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const db = pg.handle.db;
    const { repo, pr } = await setupRepoAndPr(db, workspaceId);
    const other = await setupRepoAndPr(db, workspaceId);
    const agentIds: string[] = [];
    for (const name of ['Cost reviewer A', 'Cost reviewer B']) {
      const agent = await app.inject({
        method: 'POST', url: '/agents',
        payload: { name, provider: 'openai', model: 'gpt-4.1', system_prompt: 'review' },
      });
      expect(agent.statusCode).toBe(201);
      agentIds.push(agent.json().id);
    }

    const runIds: string[] = [];
    for (const agentId of agentIds) {
      const started = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId } });
      expect(started.statusCode).toBe(200);
      const id = started.json().runs[0].run_id;
      runIds.push(id);
      await app.inject(`/runs/${id}/events`);
      await db.update(t.pullRequests).set({ headSha: 'next-commit' }).where(eq(t.pullRequests.id, pr.id));
    }

    const runId = runIds[0]!;
    const [active] = await db.insert(t.agentRuns)
      .values({ workspaceId, prId: pr.id, status: 'running' }).returning();
    const total = async () => (await app.inject(`/repos/${repo.id}/pulls`)).json()[0];
    const trace = (await app.inject(`/runs/${runId}/trace`)).json<RunTrace>();
    expect(trace.stats).toMatchObject({ cost_usd: 0.001, cost_source: 'estimated' });
    expect((await app.inject(`/pulls/${pr.id}/runs`)).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ run_id: runId, cost_usd: 0.001, cost_source: 'estimated' }),
    ]));
    expect(await total()).toMatchObject({ cost_usd: 0.002, cost_is_partial: false, cost_is_estimated: true });
    expect((await app.inject(`/repos/${other.repo.id}/pulls`)).json()[0]).toMatchObject({ cost_usd: null });

    const [unknown] = await db.insert(t.agentRuns)
      .values({ workspaceId, prId: pr.id, status: 'failed' }).returning();
    delete trace.stats.cost_usd;
    delete trace.stats.cost_source;
    await db.insert(t.runTraces).values({ runId: unknown!.id, trace });
    expect((await app.inject(`/runs/${unknown!.id}/trace`)).json().stats)
      .toMatchObject({ cost_usd: null, cost_source: null });
    expect(await total()).toMatchObject({ cost_usd: 0.002, cost_is_partial: true, cost_is_estimated: true });

    await db.insert(t.agentRuns).values({
      workspaceId, prId: other.pr.id, status: 'done', costUsd: 0, costSource: 'reported',
    });
    expect((await app.inject(`/repos/${other.repo.id}/pulls`)).json()[0])
      .toMatchObject({ cost_usd: 0, cost_is_partial: false, cost_is_estimated: false });

    const remove = (id: string) => app.inject({ method: 'DELETE', url: `/runs/${id}` });
    const concurrentDeletes = await Promise.all([remove(runId), remove(runId)]);
    expect(concurrentDeletes.map((res) => res.json().ok).sort()).toEqual([false, true]);
    for (const id of [...runIds.slice(1), unknown!.id]) {
      expect((await remove(id)).json()).toEqual({ ok: true });
    }
    expect((await remove(runId)).json()).toEqual({ ok: false });
    expect((await remove(active!.id)).json()).toEqual({ ok: false });
    expect((await app.inject(`/runs/${runId}/trace`)).statusCode).toBe(404);
    expect((await app.inject(`/pulls/${pr.id}/reviews`)).json()).toEqual([]);
    expect((await app.inject(`/pulls/${pr.id}/runs`)).json()).toMatchObject([{ run_id: active!.id }]);
    expect(await total()).toMatchObject({ cost_usd: 0.002, cost_is_partial: true, cost_is_estimated: true });
    await app.close();
  });

  it('finding actions: accept, dismiss', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'ActAgent', provider: 'openai', model: 'gpt-4.1', system_prompt: 's' },
      })
    ).json();
    await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.id } });
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
    const reviews = (
      await app.inject({ method: 'GET', url: `/pulls/${pr.id}/reviews` })
    ).json();
    const findingId = reviews[0].findings[0].id;

    const accepted = (
      await app.inject({ method: 'POST', url: `/findings/${findingId}/accept` })
    ).json();
    expect(accepted.finding.accepted_at).not.toBeNull();

    const dismissed = (
      await app.inject({ method: 'POST', url: `/findings/${findingId}/dismiss` })
    ).json();
    expect(dismissed.finding.dismissed_at).not.toBeNull();
    expect(dismissed.finding.accepted_at).toBeNull();

    await app.close();
  });

  it('SSE: /runs/:id/events streams events and completes', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'SseAgent', provider: 'openai', model: 'gpt-4.1', system_prompt: 's' },
      })
    ).json();
    // The run is synchronous; events are buffered on the bus. Subscribing after
    // the run still replays the buffer (replay-first semantics), then completes.
    const body = (
      await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.id } })
    ).json();
    const runId = body.runs[0].run_id;

    const sse = await app.inject({ method: 'GET', url: `/runs/${runId}/events` });
    expect(sse.statusCode).toBe(200);
    expect(sse.headers['content-type']).toContain('text/event-stream');
    // The replay buffer should contain our log lines as SSE `data:` frames.
    expect(sse.payload).toContain('Starting review');
    expect(sse.payload).toContain('Citation grounding');
    await app.close();
  });

  it('run all enabled agents reviews with each enabled agent', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const body = (
      await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { all: true } })
    ).json();
    // seed has 2 enabled agents; we may have created more above in this PR's ws.
    expect(body.runs.length).toBeGreaterThanOrEqual(2);
    await app.close();
  });

  it('snapshots ordered enabled skills before diff preparation and logs their metadata', async () => {
    const git = new MockGitClient({ diff: DIFF });
    const llm = new MockLLMProvider('openai', { structured: REVIEW_FIXTURE });
    const count = vi.fn((_text: string) => 17);
    let releaseDiff = () => {};
    const diffPaused = new Promise<void>((resolve) => { releaseDiff = resolve; });
    const loadDiff = git.diff.bind(git);
    vi.spyOn(git, 'diff').mockImplementationOnce(async () => {
      await diffPaused;
      return loadDiff();
    });
    const app = await buildApp({
      config: config(),
      db: pg.handle.db,
      overrides: {
        secrets: new MockSecretsProvider(),
        git,
        llm: { openai: llm, anthropic: llm, openrouter: llm },
        tokenizer: { count },
      },
    });

    const startedRunIds: string[] = [];
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    type StartedRun = { run_id: string; agent_id: string; agent_name: string };

    async function launch(payload: { all: true } | { agentId: string }): Promise<StartedRun[]> {
      const res = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload });
      expect(res.statusCode).toBe(200);
      const { runs } = res.json<{ runs: StartedRun[] }>();
      startedRunIds.push(...runs.map((run) => run.run_id));
      return runs;
    }

    async function traceFor(run: StartedRun, expectedSkillLog: string | null): Promise<RunTrace> {
      const events = await app.inject(`/runs/${run.run_id}/events`);
      expect(events.statusCode).toBe(200);
      const res = await app.inject(`/runs/${run.run_id}/trace`);
      expect(res.statusCode).toBe(200);
      const trace = res.json<RunTrace>();
      const skillLog = /^Loaded \d+ skills?\b/;
      expect(trace.log.filter(({ msg }) => skillLog.test(msg)).map(({ msg }) => msg))
        .toEqual(expectedSkillLog ? [expectedSkillLog] : []);
      if (expectedSkillLog) {
        expect(events.payload).toContain(expectedSkillLog);
      } else {
        expect(events.payload).not.toMatch(/Loaded \d+ skills?\b/);
      }
      return trace;
    }

    function userPrompts(agentName: string): string[] {
      return llm.calls
        .filter(({ method }) => method === 'completeStructured')
        .map(({ req }) => req as StructuredRequest<Review>)
        .filter((req) => req.sessionId?.endsWith(`:${agentName}`))
        .flatMap((req) => req.messages.filter(({ role }) => role === 'user').map(({ content }) => content));
    }

    async function createSkill(name: string, body: string): Promise<Skill> {
      const res = await app.inject({
        method: 'POST',
        url: '/skills',
        payload: { name, description: 'Review test coverage.', type: 'rubric', body },
      });
      expect(res.statusCode).toBe(201);
      return res.json<Skill>();
    }

    try {
      const db = pg.handle.db;
      const [first, second, empty, whitespace] = await db.insert(t.agents).values(
        ['Snapshot order', 'Snapshot shared', 'Snapshot empty', 'Snapshot whitespace'].map((name): typeof t.agents.$inferInsert => ({
          workspaceId, name, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review tests.',
          repoIntel: false,
        })),
      ).returning();
      const orderedLater = await createSkill('Old title', '  Check missing branches.\n');
      const orderedEarlier = await createSkill('Boundary', '\n    Check exact boundary values.');
      const globalPause = await createSkill('Paused', 'This globally paused text must be absent.');
      const linkPause = await createSkill('Detached instructions', 'This disabled link text must be absent.');
      await db.update(t.skills).set({ enabled: false }).where(eq(t.skills.id, globalPause.id));
      const [emptySkill, whitespaceSkill] = await db.insert(t.skills).values(
        ['', '\t\n\u00a0'].map((body, index) => ({
          workspaceId, name: `Legacy empty ${index}`, description: 'From an older catalog.',
          body, type: 'rubric' as const, source: 'manual' as const,
        })),
      ).returning();
      async function stats(skillId: string) {
        const response = await app.inject(`/skills/${skillId}/stats`);
        expect(response.statusCode, response.body).toBe(200);
        return response.json();
      }
      const previousDenominator = (await stats(emptySkill!.id)).workspace_runs_30d;

      await db.insert(t.agentSkills).values([
        { agentId: first!.id, skillId: orderedLater.id, order: 4 },
        { agentId: first!.id, skillId: emptySkill!.id, order: 2 },
        { agentId: first!.id, skillId: whitespaceSkill!.id, order: 3 },
        { agentId: first!.id, skillId: linkPause.id, order: 2, enabled: false },
        { agentId: first!.id, skillId: orderedEarlier.id, order: 1 },
        { agentId: first!.id, skillId: globalPause.id, order: 0 },
        { agentId: second!.id, skillId: orderedLater.id, order: 0 },
        { agentId: empty!.id, skillId: emptySkill!.id, order: 0 },
        { agentId: whitespace!.id, skillId: whitespaceSkill!.id, order: 0 },
      ]);

      const allRuns = await launch({ all: true });
      const firstRun = allRuns.find((run) => run.agent_id === first!.id)!;
      const secondRun = allRuns.find((run) => run.agent_id === second!.id)!;
      const emptyRun = allRuns.find((run) => run.agent_id === empty!.id)!;
      const whitespaceRun = allRuns.find((run) => run.agent_id === whitespace!.id)!;
      expect(llm.calls).toHaveLength(0);

      const edited = await app.inject({
        method: 'PATCH',
        url: `/skills/${orderedLater.id}`,
        payload: { name: 'New title', body: 'Check missing error branches.' },
      });
      expect(edited.statusCode).toBe(200);
      expect(edited.json<Skill>().version).toBe(2);
      await db.update(t.agentSkills).set({ order: 0 }).where(eq(t.agentSkills.skillId, orderedLater.id));
      releaseDiff();

      const firstSkillLog = 'Loaded 2 skills (17 tokens)';
      const [firstTrace, secondTrace, emptyTrace, whitespaceTrace] = await Promise.all([
        traceFor(firstRun, firstSkillLog),
        traceFor(secondRun, 'Loaded 1 skill (17 tokens)'),
        traceFor(emptyRun, null),
        traceFor(whitespaceRun, null),
      ]);
      const firstBlock = `## Skills / rules
${orderedEarlier.body}

${orderedLater.body}`;
      const secondBlock = `## Skills / rules
${orderedLater.body}`;
      expect(firstTrace.prompt_assembly.skills_tokens).toBe(17);
      expect(secondTrace.prompt_assembly.skills_tokens).toBe(17);
      expect(firstTrace.model_calls?.[0]?.blocks).toContain('skills');
      expect(secondTrace.model_calls?.[0]?.blocks).toContain('skills');
      expect(JSON.stringify(firstTrace)).not.toContain('Check exact boundary values.');
      expect(JSON.stringify(secondTrace)).not.toContain('Check missing branches.');
      expect(userPrompts(first!.name)[0]).toContain(`${firstBlock}

## Diff to review`);
      expect(userPrompts(second!.name)[0]).toContain(secondBlock);
      expect(userPrompts(first!.name)[0]).not.toContain(linkPause.body);
      expect(userPrompts(first!.name)[0]).not.toContain(globalPause.body);
      for (const [agent, skill, run, trace] of [
        [empty!, emptySkill!, emptyRun, emptyTrace],
        [whitespace!, whitespaceSkill!, whitespaceRun, whitespaceTrace],
      ] as const) {
        expect(trace.prompt_assembly.skills).toBeNull();
        expect(trace.prompt_assembly.skills_tokens).toBeUndefined();
        expect(trace.config.skills).toBeUndefined();
        expect(trace.stats.findings).toBe(1);
        expect(trace.model_calls?.[0]?.blocks).not.toContain('skills');
        expect(userPrompts(agent.name)[0]).not.toContain('## Skills / rules');
        const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, run.run_id));
        expect(row).toMatchObject({ status: 'done', skillsUsed: [], findingsCount: 1 });
        const expected = {
          runs_30d: 0, findings_30d: 0, workspace_runs_30d: previousDenominator + allRuns.length,
        };
        expect(await stats(skill.id)).toMatchObject(expected);

        // Historical rows could have recorded an enabled link even with no prompt block.
        await db.update(t.agentRuns).set({ skillsUsed: [{ id: skill.id, name: skill.name, version: 1 }] })
          .where(eq(t.agentRuns.id, run.run_id));
        expect(await stats(skill.id)).toMatchObject(expected);
      }
      expect(await stats(orderedEarlier.id)).toMatchObject({ runs_30d: 1, findings_30d: 1 });
      expect(await stats(orderedLater.id)).toMatchObject({ runs_30d: 2, findings_30d: 2 });

      const originalSnapshots = [
        { id: orderedEarlier.id, name: orderedEarlier.name, version: 1 },
        { id: orderedLater.id, name: orderedLater.name, version: 1 },
      ];
      expect(firstTrace.config.skills).toEqual(originalSnapshots);
      const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, firstRun.run_id));
      expect(row?.skillsUsed).toEqual(originalSnapshots);

      const [next] = await launch({ agentId: first!.id });
      const nextTrace = await traceFor(next!, firstSkillLog);
      const newBlock = `## Skills / rules
Check missing error branches.

${orderedEarlier.body}`;
      expect(nextTrace.prompt_assembly.skills_tokens).toBe(17);
      expect(nextTrace.model_calls?.[0]?.blocks).toContain('skills');
      expect(JSON.stringify(nextTrace)).not.toContain('Check missing error branches.');
      expect(nextTrace.config.skills).toEqual([
        { id: orderedLater.id, name: 'New title', version: 2 },
        originalSnapshots[0],
      ]);
      expect(userPrompts(first!.name)[1]).toContain(newBlock);
      expect(await traceFor(firstRun, firstSkillLog)).toEqual(firstTrace);
      for (const block of [firstBlock, secondBlock, newBlock]) {
        expect(count.mock.calls.filter(([text]) => text === block)).toHaveLength(1);
      }
    } finally {
      releaseDiff();
      await Promise.all(startedRunIds.map((id) => app.inject(`/runs/${id}/events`)));
      await app.close();
    }
  });

  it('keeps a cancelled in-flight skill run out of Stats even after its provider returns', async () => {
    const db = pg.handle.db;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const [agent] = await db.insert(t.agents).values({
      workspaceId, name: 'Cancellation reviewer', provider: 'openai', model: 'gpt-4.1',
      systemPrompt: 'Review test coverage.', repoIntel: false,
    }).returning();
    const [skill] = await db.insert(t.skills).values({
      workspaceId, name: 'Cancellation test skill', type: 'rubric', source: 'manual',
      description: 'Check boundaries.', body: 'Check exact boundary values.',
    }).returning();
    await db.insert(t.agentSkills).values({ agentId: agent!.id, skillId: skill!.id });

    const llm = new MockLLMProvider('openai', { structured: REVIEW_FIXTURE });
    let release = () => {};
    let entered = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const dispatched = new Promise<void>((resolve) => { entered = resolve; });
    const complete = llm.completeStructured.bind(llm);
    llm.completeStructured = async (request) => {
      entered();
      await held;
      return complete(request);
    };
    const app = await buildApp({
      config: config(),
      db,
      overrides: {
        secrets: new MockSecretsProvider(),
        git: new MockGitClient({ diff: DIFF }),
        llm: { openai: llm },
        tokenizer: { count: () => 10 },
      },
    });

    try {
      const started = await app.inject({
        method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent!.id },
      });
      expect(started.statusCode).toBe(200);
      const runId = started.json().runs[0].run_id;
      await dispatched;
      expect((await app.inject({ method: 'POST', url: `/runs/${runId}/cancel` })).statusCode).toBe(200);
      release();

      const trace = await vi.waitFor(async () => {
        const response = await app.inject(`/runs/${runId}/trace`);
        expect(response.statusCode).toBe(200);
        return response.json<RunTrace>();
      });
      expect(trace.model_calls?.[0]?.blocks).toContain('skills');
      expect(JSON.stringify(trace)).not.toContain(skill!.body);
      expect(trace.stats.findings).toBe(0);
      const [run] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
      expect(run?.status).toBe('cancelled');
      expect((await app.inject(`/pulls/${pr.id}/reviews`)).json()).toEqual([]);
      expect((await app.inject(`/skills/${skill!.id}/stats`)).json()).toMatchObject({
        runs_30d: 0,
        findings_30d: 0,
      });
    } finally {
      release();
      await app.close();
    }
  });

  it('marks a run failed when its trace cannot be stored and publishes no review', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { db, sql } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const [agent] = await db.insert(t.agents).values({
      workspaceId, name: 'Trace failure reviewer', provider: 'openai', model: 'gpt-4.1',
      systemPrompt: 'Review test coverage.', repoIntel: false,
    }).returning();

    await sql`
      create function reject_review_trace() returns trigger language plpgsql as $$
        begin raise exception 'Trace storage unavailable'; end
      $$
    `;
    await sql`
      create trigger reject_review_trace before insert on run_traces
      for each row when (new.trace #>> '{config,agent}' = 'Trace failure reviewer')
      execute function reject_review_trace()
    `;

    try {
      const started = await app.inject({
        method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent!.id },
      });
      expect(started.statusCode).toBe(200);
      const runId = started.json().runs[0].run_id;
      const events = await app.inject(`/runs/${runId}/events`);
      expect(events.payload).toContain('Run failed');

      const [run] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
      expect(run?.status).toBe('failed');
      expect((await app.inject(`/pulls/${pr.id}/runs/active`)).json()).toEqual([]);
      expect((await app.inject(`/pulls/${pr.id}/reviews`)).json()).toEqual([]);
      expect((await app.inject(`/runs/${runId}/trace`)).statusCode).toBe(404);
    } finally {
      await app.close();
      await sql`drop trigger reject_review_trace on run_traces`;
      await sql`drop function reject_review_trace()`;
    }
  });
});

/** The DIFF above plus a second file, so a map-reduce agent makes two model calls. */
const TWO_FILE_DIFF = `${DIFF}
diff --git a/src/limits.ts b/src/limits.ts
--- a/src/limits.ts
+++ b/src/limits.ts
@@ -1,2 +1,3 @@
 export const a = 1;
+export const limit = 10;
 export const b = 2;`;

/**
 * A provider whose review calls wait until the test releases them, per agent
 * (the agent name ends the review's `sessionId`). Other calls, such as the PR
 * Intent, pass straight through.
 */
function heldProvider(opts: { failFor?: string; schemaRetryFor?: string } = {}) {
  const llm = new MockLLMProvider('openai', { structured: REVIEW_FIXTURE });
  const complete = llm.completeStructured.bind(llm);
  const gates = new Map<string, { promise: Promise<void>; release: () => void }>();
  let open = false;
  const gate = (agent: string) => {
    let entry = gates.get(agent);
    if (!entry) {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => { release = resolve; });
      entry = { promise, release };
      gates.set(agent, entry);
      if (open) release();
    }
    return entry;
  };
  const state = { reviewCalls: [] as string[], repairs: [] as string[], inFlight: 0, peak: 0 };
  llm.completeStructured = async <T>(req: StructuredRequest<T>) => {
    if (req.schemaName !== 'Review') return complete(req);
    const agent = req.sessionId!.slice(req.sessionId!.lastIndexOf(':') + 1);
    state.reviewCalls.push(agent);
    state.inFlight += 1;
    state.peak = Math.max(state.peak, state.inFlight);
    try {
      if (agent === opts.failFor) throw new Error('provider down');
      await gate(agent).promise;
      if (agent === opts.schemaRetryFor) {
        // A real adapter reports a schema repair just before it sends the repair request.
        req.onSchemaRetry?.({ attempt: 2, message_characters: 400 });
        state.repairs.push(agent);
      }
      return await complete(req);
    } finally {
      state.inFlight -= 1;
    }
  };
  return {
    llm,
    state,
    release: (agent: string) => gate(agent).release(),
    releaseAll: () => {
      open = true;
      for (const entry of gates.values()) entry.release();
    },
  };
}

d('parallel review executor: limit of 4, queued runs and cancel (Testcontainers pg)', () => {
  let pg: PgFixture;
  let db: PgFixture['handle']['db'];
  let workspaceId: string;
  type StartedRun = { run_id: string; agent_id: string; agent_name: string };

  beforeAll(async () => {
    pg = await startPg();
    db = pg.handle.db;
    await seed(db);
    const [ws] = await db.select().from(t.workspaces);
    workspaceId = ws!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  function appWith(llm: MockLLMProvider, git = new MockGitClient({ diff: DIFF }), github = new MockGitHubClient()) {
    return buildApp({
      config: config(),
      db,
      overrides: { secrets: new MockSecretsProvider(), embedder: new MockEmbedder(), git, github, llm: { openai: llm } },
    });
  }

  /** Leave only these agents enabled, so `all: true` launches exactly them. */
  async function onlyAgents(names: string[], values: Partial<typeof t.agents.$inferInsert> = {}) {
    await db.update(t.agents).set({ enabled: false }).where(eq(t.agents.workspaceId, workspaceId));
    return db.insert(t.agents).values(names.map((name): typeof t.agents.$inferInsert => ({
      workspaceId, name, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review.', repoIntel: false, ...values,
    }))).returning();
  }

  async function launchAll(app: Awaited<ReturnType<typeof appWith>>, prId: string): Promise<StartedRun[]> {
    const res = await app.inject({ method: 'POST', url: `/pulls/${prId}/review`, payload: { all: true } });
    expect(res.statusCode).toBe(200);
    return res.json<{ runs: StartedRun[] }>().runs;
  }

  async function statuses(app: Awaited<ReturnType<typeof appWith>>, prId: string) {
    const runs = (await app.inject(`/pulls/${prId}/runs`)).json<{ run_id: string; status: string }[]>();
    return Object.fromEntries(runs.map(({ run_id, status }) => [run_id, status]));
  }

  const messages = (runId: string) => runBus.buffer(runId).map(({ msg }) => msg);

  async function savedTrace(app: Awaited<ReturnType<typeof appWith>>, runId: string): Promise<RunTrace> {
    return vi.waitFor(async () => {
      const res = await app.inject(`/runs/${runId}/trace`);
      expect(res.statusCode).toBe(200);
      return res.json<RunTrace>();
    }, { timeout: 10_000 });
  }

  it('reviews at most 4 agent runs at once and starts waiting runs in request order as slots free', async () => {
    const held = heldProvider();
    const git = new MockGitClient({ diff: DIFF });
    const diffLoads = vi.spyOn(git, 'diff');
    const app = await appWith(held.llm, git);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await onlyAgents(['Pool 1', 'Pool 2', 'Pool 3', 'Pool 4', 'Pool 5', 'Pool 6']);
    try {
      const runs = await launchAll(app, pr.id);
      const names = runs.map(({ agent_name }) => agent_name);
      const ids = runs.map(({ run_id }) => run_id);
      // The first 4 agent runs of the request call the model at the same time.
      await vi.waitFor(() => expect(held.state.reviewCalls).toHaveLength(4));
      expect(held.state.reviewCalls).toEqual(names.slice(0, 4));
      // The waiting runs read `queued` and the reviewing ones `running`.
      expect(await statuses(app, pr.id)).toEqual(Object.fromEntries(ids.map((id, index) => [id, index < 4 ? 'running' : 'queued'])));
      // Every waiting and reviewing run counts as active.
      expect((await app.inject(`/pulls/${pr.id}/runs/active`)).json()).toHaveLength(6);
      // A waiting run's live log says it waits for a free slot, with its place in line.
      expect(messages(ids[4]!)).toContain('Waiting for a free slot (1 of 2)');
      expect(messages(ids[5]!)).toContain('Waiting for a free slot (2 of 2)');

      held.release(names[1]!);
      // The next waiting run in request order starts as soon as one run ends.
      await vi.waitFor(() => expect(held.state.reviewCalls).toHaveLength(5));
      expect(held.state.reviewCalls[4]).toBe(names[4]);
      // It reads `running` once its review starts; the last one still waits.
      const afterOne = await statuses(app, pr.id);
      expect([afterOne[ids[4]!], afterOne[ids[5]!]]).toEqual(['running', 'queued']);

      held.releaseAll();
      const finished = await waitForPrRuns(db, pr.id, { expected: 6 });
      // Every run finishes its review.
      expect(finished.map(({ status }) => status)).toEqual(Array(6).fill('done'));
      // Never more than 4 reviews call the model at once, one call per agent.
      expect(held.state.peak).toBe(4);
      expect([...held.state.reviewCalls].sort()).toEqual([...names].sort());
      // The pull request diff is loaded once for the whole launch.
      expect(diffLoads).toHaveBeenCalledTimes(1);
      for (const id of ids) {
        const log = (await savedTrace(app, id)).log.map(({ msg }) => msg);
        const diffLine = log.findIndex((msg) => msg.startsWith('Loading PR diff'));
        // Diff and PR Intent are prepared once, before the agent's review starts.
        expect(log.filter((msg) => msg.startsWith('Checking saved PR Intent'))).toHaveLength(1);
        expect(diffLine).toBeGreaterThanOrEqual(0);
        expect(diffLine).toBeLessThan(log.findIndex((msg) => msg.startsWith('Starting review')));
      }
    } finally {
      held.releaseAll();
      await app.close();
    }
  });

  it('cancels a queued agent run without starting its review or any model call', async () => {
    const held = heldProvider();
    const app = await appWith(held.llm);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await onlyAgents(['Queue 1', 'Queue 2', 'Queue 3', 'Queue 4', 'Queue 5']);
    try {
      const runs = await launchAll(app, pr.id);
      const queued = runs[4]!;
      await vi.waitFor(() => expect(held.state.reviewCalls).toHaveLength(4));
      expect((await app.inject({ method: 'POST', url: `/runs/${queued.run_id}/cancel` })).statusCode).toBe(200);
      // The cancelled waiting run reads `cancelled` at once.
      expect((await statuses(app, pr.id))[queued.run_id]).toBe('cancelled');

      held.releaseAll();
      await waitForPrRuns(db, pr.id, { expected: 5 });
      const log = (await savedTrace(app, queued.run_id)).log.map(({ msg }) => msg);
      // Its review never starts and no model is called for it.
      expect(log.some((msg) => msg.startsWith('Starting review'))).toBe(false);
      expect(held.state.reviewCalls).not.toContain(queued.agent_name);
      // It stays cancelled while the other runs finish.
      const final = await statuses(app, pr.id);
      expect(runs.map(({ run_id }) => final[run_id])).toEqual(['done', 'done', 'done', 'done', 'cancelled']);
      // The cancel flag is dropped once the runner has handled the run.
      expect(runBus.isCancelled(queued.run_id)).toBe(false);
    } finally {
      held.releaseAll();
      await app.close();
    }
  });

  it('starts no further map call after a running agent run is cancelled and lets the others finish', async () => {
    const held = heldProvider();
    const app = await appWith(held.llm, new MockGitClient({ diff: TWO_FILE_DIFF }));
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const [split] = await onlyAgents(['Split cancel'], { strategy: 'map-reduce' });
    await db.insert(t.agents).values({
      workspaceId, name: 'Split other', provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review.', repoIntel: false,
    });
    try {
      const runs = await launchAll(app, pr.id);
      const cancelled = runs.find(({ agent_id }) => agent_id === split!.id)!;
      const other = runs.find(({ agent_id }) => agent_id !== split!.id)!;
      await vi.waitFor(() => expect(held.state.reviewCalls).toContain('Split cancel'));
      expect((await app.inject({ method: 'POST', url: `/runs/${cancelled.run_id}/cancel` })).statusCode).toBe(200);
      held.releaseAll();

      const trace = await savedTrace(app, cancelled.run_id);
      await waitForPrRuns(db, pr.id, { expected: 2 });
      // The cancelled run makes no model call after the cancel: only its first file was reviewed.
      expect(held.state.reviewCalls.filter((agent) => agent === 'Split cancel')).toHaveLength(1);
      expect(trace.log.map(({ msg }) => msg)).toContain('Run cancelled by user');
      const final = await statuses(app, pr.id);
      // It is recorded as cancelled and the other run finishes.
      expect([final[cancelled.run_id], final[other.run_id]]).toEqual(['cancelled', 'done']);
      // No review is saved for the cancelled run; the other run saves its review.
      const reviews = await db.select({ runId: t.reviews.runId }).from(t.reviews).where(eq(t.reviews.prId, pr.id));
      expect(reviews.map(({ runId }) => runId)).toEqual([other.run_id]);
      // The cancel flag is dropped after the terminal write.
      expect(runBus.isCancelled(cancelled.run_id)).toBe(false);
    } finally {
      held.releaseAll();
      await app.close();
    }
  });

  it('saves the tokens and price of the map calls that returned before a running agent run is cancelled', async () => {
    // Every review call of the mock provider uses 100 tokens in, 50 out and costs $0.001.
    const held = heldProvider();
    const app = await appWith(held.llm, new MockGitClient({ diff: TWO_FILE_DIFF }));
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await onlyAgents(['Paid cancel'], { strategy: 'map-reduce' });
    try {
      const [run] = await launchAll(app, pr.id);
      await vi.waitFor(() => expect(held.state.reviewCalls).toEqual(['Paid cancel']));
      expect((await app.inject({ method: 'POST', url: `/runs/${run!.run_id}/cancel` })).statusCode).toBe(200);
      // The first map call returns after the cancel; the second one never starts.
      held.releaseAll();

      const trace = await savedTrace(app, run!.run_id);
      const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, run!.run_id));
      // The run is cancelled after exactly one paid map call.
      expect(row!.status).toBe('cancelled');
      expect(held.state.reviewCalls).toEqual(['Paid cancel']);
      // The run row keeps the usage and price of that call.
      expect([row!.tokensIn, row!.tokensOut, row!.costUsd, row!.costSource]).toEqual([100, 50, 0.001, 'estimated']);
      // The trace explains the same usage and price.
      expect([trace.stats.tokens_in, trace.stats.tokens_out, trace.stats.cost_usd]).toEqual([100, 50, 0.001]);
    } finally {
      held.releaseAll();
      await app.close();
    }
  });

  it('saves the tokens and price of the map calls that returned before a running agent run fails', async () => {
    // Every review call of the mock provider uses 100 tokens in, 50 out and costs $0.001.
    const llm = new MockLLMProvider('openai', { structured: REVIEW_FIXTURE });
    const complete = llm.completeStructured.bind(llm);
    let reviewCalls = 0;
    llm.completeStructured = async <T>(req: StructuredRequest<T>) => {
      if (req.schemaName === 'Review' && ++reviewCalls === 2) throw new Error('provider down');
      return complete(req);
    };
    const app = await appWith(llm, new MockGitClient({ diff: TWO_FILE_DIFF }));
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await onlyAgents(['Paid failure'], { strategy: 'map-reduce' });
    try {
      const [run] = await launchAll(app, pr.id);
      const trace = await savedTrace(app, run!.run_id);
      const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, run!.run_id));
      // The run fails on its second map call.
      expect(row!.status).toBe('failed');
      expect(reviewCalls).toBe(2);
      // The run row and the trace keep the usage and price of the first call.
      expect([row!.tokensIn, row!.tokensOut, row!.costUsd, row!.costSource]).toEqual([100, 50, 0.001, 'estimated']);
      expect([trace.stats.tokens_in, trace.stats.tokens_out, trace.stats.cost_usd]).toEqual([100, 50, 0.001]);
    } finally {
      await app.close();
    }
  });

  it('sends no schema repair request after a running agent run is cancelled', async () => {
    const held = heldProvider({ schemaRetryFor: 'Retry cancel' });
    const app = await appWith(held.llm);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await onlyAgents(['Retry cancel']);
    try {
      const [run] = await launchAll(app, pr.id);
      await vi.waitFor(() => expect(held.state.reviewCalls).toEqual(['Retry cancel']));
      expect((await app.inject({ method: 'POST', url: `/runs/${run!.run_id}/cancel` })).statusCode).toBe(200);
      held.releaseAll();

      await savedTrace(app, run!.run_id);
      // The provider's schema repair is stopped before its request goes out.
      expect(held.state.repairs).toEqual([]);
      // The run is cancelled and saves no review.
      expect((await statuses(app, pr.id))[run!.run_id]).toBe('cancelled');
      expect((await app.inject(`/pulls/${pr.id}/reviews`)).json()).toEqual([]);
    } finally {
      held.releaseAll();
      await app.close();
    }
  });

  it('records one failed agent run and lets every other run of the launch finish', async () => {
    const held = heldProvider({ failFor: 'Iso broken' });
    held.releaseAll();
    const app = await appWith(held.llm);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await onlyAgents(['Iso broken', 'Iso 2', 'Iso 3', 'Iso 4', 'Iso 5']);
    try {
      const runs = await launchAll(app, pr.id);
      await waitForPrRuns(db, pr.id, { expected: 5 });
      const final = await statuses(app, pr.id);
      // The failing run is failed; the others, including the one that waited, are done.
      expect(Object.fromEntries(runs.map(({ agent_name, run_id }) => [agent_name, final[run_id]]))).toEqual({
        'Iso broken': 'failed', 'Iso 2': 'done', 'Iso 3': 'done', 'Iso 4': 'done', 'Iso 5': 'done',
      });
    } finally {
      await app.close();
    }
  });

  it('records every agent run of the launch as failed, queued ones included, when the diff cannot load', async () => {
    const held = heldProvider();
    held.releaseAll();
    const git = new MockGitClient({ diff: DIFF });
    vi.spyOn(git, 'diff').mockRejectedValue(new Error('clone missing'));
    const github = new MockGitHubClient();
    vi.spyOn(github, 'getPullRequest').mockRejectedValue(new Error('GitHub unavailable'));
    const app = await appWith(held.llm, git, github);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    await db.delete(t.prFiles).where(eq(t.prFiles.prId, pr.id));
    await onlyAgents(['Nodiff 1', 'Nodiff 2', 'Nodiff 3', 'Nodiff 4', 'Nodiff 5']);
    try {
      await launchAll(app, pr.id);
      const finished = await waitForPrRuns(db, pr.id, { expected: 5 });
      // Every run, the waiting one included, fails with the diff error.
      expect(finished.map(({ status, error }) => ({ status, error })))
        .toEqual(Array(5).fill({ status: 'failed', error: 'Failed to load PR diff' }));
      // No review calls a model.
      expect(held.state.reviewCalls).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await app.close();
    }
  });
});

/**
 * A review answer for a PR with a ready Intent: one kept finding, one the
 * grounding gate drops (line 999) and one the out-of-scope filter removes.
 */
const INTENT_REVIEW_FIXTURE = {
  ...REVIEW_FIXTURE,
  findings: [
    { ...REVIEW_FIXTURE.findings[0]!, scope: 'in_scope', issue_id: 'hardcoded-key' },
    { ...REVIEW_FIXTURE.findings[1]!, scope: 'in_scope', issue_id: 'phantom-line' },
    {
      id: 'f-outside', severity: 'SUGGESTION', category: 'style', title: 'Rename the config object',
      file: 'src/config.ts', start_line: 11, end_line: 11, rationale: 'Naming is unrelated to rate limiting.',
      confidence: 0.4, kind: 'finding', scope: 'out_of_scope', issue_id: 'config-name',
    },
  ],
};

/** The PR Intent classifier's answer, so the review runs with a ready Intent. */
const READY_INTENT = {
  assessment: 'sufficient', summary: 'Add rate limiting to the API.', in_scope: ['Rate limiting'],
  out_of_scope: [], confidence: 'high', reason: null, source_ids: [], conflict: false,
};

/** What the trace keeps for the two findings of INTENT_REVIEW_FIXTURE the engine removes. */
const EXPECTED_REMOVED = [
  {
    filter: 'grounding', file: 'src/config.ts', start_line: 999, end_line: 999,
    title: 'Phantom finding on a line not in the diff', severity: 'WARNING',
    reason: "lines 999-999 do not intersect any diff hunk in 'src/config.ts'",
  },
  {
    filter: 'out_of_scope', file: 'src/config.ts', start_line: 11, end_line: 11,
    title: 'Rename the config object', severity: 'SUGGESTION', reason: "Outside the PR Intent's scope",
  },
];

/** A provider key and response body that must never reach a failure reason. */
const PROVIDER_SECRET = 'sk-or-v1-secret-key-from-provider-error';

d('run trace: removed findings and failure reason (Testcontainers pg)', () => {
  let pg: PgFixture;
  let db: PgFixture['handle']['db'];
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    db = pg.handle.db;
    await seed(db);
    const [ws] = await db.select().from(t.workspaces);
    workspaceId = ws!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  function appWith(reviewer: MockLLMProvider) {
    return buildApp({
      config: config(),
      db,
      overrides: {
        secrets: new MockSecretsProvider(),
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: DIFF }),
        llm: { openai: reviewer, openrouter: new MockLLMProvider('openai', { structured: READY_INTENT }) },
      },
    });
  }

  async function addAgent(name: string) {
    const [agent] = await db.insert(t.agents).values({
      workspaceId, name, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review.', repoIntel: false,
    }).returning();
    return agent!;
  }

  /** Generate the PR Intent first, so the review reads it and applies the out-of-scope filter. */
  async function launch(app: Awaited<ReturnType<typeof appWith>>, prId: string, agentId: string): Promise<string> {
    expect((await app.inject({ method: 'POST', url: `/pulls/${prId}/intent` })).statusCode).toBe(200);
    const res = await app.inject({ method: 'POST', url: `/pulls/${prId}/review`, payload: { agentId } });
    expect(res.statusCode).toBe(200);
    return res.json<{ runs: { run_id: string }[] }>().runs[0]!.run_id;
  }

  async function savedTrace(app: Awaited<ReturnType<typeof appWith>>, runId: string): Promise<RunTrace> {
    return vi.waitFor(async () => {
      const res = await app.inject(`/runs/${runId}/trace`);
      expect(res.statusCode).toBe(200);
      return res.json<RunTrace>();
    }, { timeout: 10_000 });
  }

  async function runRow(runId: string) {
    const [run] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
    return run!;
  }

  it('saves every removed finding with its filter and reason in the trace of a finished run', async () => {
    const app = await appWith(new MockLLMProvider('openai', { structured: INTENT_REVIEW_FIXTURE }));
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const agent = await addAgent('Removed done');
    try {
      const runId = await launch(app, pr.id, agent.id);
      await waitForPrRuns(db, pr.id, { expected: 1 });
      const trace = await savedTrace(app, runId);
      // The run finishes with the one finding that survived both filters.
      expect((await runRow(runId)).status).toBe('done');
      expect(trace.stats.findings).toBe(1);
      // The grounding drop and the out-of-scope finding are saved with filter, reason, location, title and severity.
      expect(trace.removed_findings).toEqual(EXPECTED_REMOVED);
    } finally {
      await app.close();
    }
  });

  it('saves the removed findings when the run is cancelled after its review returned', async () => {
    const reviewer = new MockLLMProvider('openai', { structured: INTENT_REVIEW_FIXTURE });
    const complete = reviewer.completeStructured.bind(reviewer);
    let entered = () => {};
    let release = () => {};
    const reviewStarted = new Promise<void>((resolve) => { entered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    reviewer.completeStructured = async <T>(req: StructuredRequest<T>) => {
      entered();
      await held;
      return complete(req);
    };
    const app = await appWith(reviewer);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const agent = await addAgent('Removed cancel');
    try {
      const runId = await launch(app, pr.id, agent.id);
      await reviewStarted;
      expect((await app.inject({ method: 'POST', url: `/runs/${runId}/cancel` })).statusCode).toBe(200);
      release();
      const trace = await savedTrace(app, runId);
      // The run stays cancelled and saves no review.
      expect((await runRow(runId)).status).toBe('cancelled');
      expect((await runRow(runId)).error).toBe('Cancelled by user');
      expect((await app.inject(`/pulls/${pr.id}/reviews`)).json()).toEqual([]);
      // The findings the returned review removed are still in its trace.
      expect(trace.removed_findings).toEqual(EXPECTED_REMOVED);
    } finally {
      release();
      await app.close();
    }
  });

  it('saves the removed findings and a safe reason when the finished review cannot be stored', async () => {
    const app = await appWith(new MockLLMProvider('openai', { structured: INTENT_REVIEW_FIXTURE }));
    const { sql } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const agent = await addAgent('Removed store failure');
    // Reject only the successful run's trace (it counts kept findings); the failure trace still saves.
    await sql.unsafe(`
      create function reject_finished_trace() returns trigger language plpgsql as $$
        begin raise exception 'Trace storage unavailable for ${PROVIDER_SECRET}'; end
      $$
    `);
    await sql`
      create trigger reject_finished_trace before insert on run_traces
      for each row when (new.trace #>> '{config,agent}' = 'Removed store failure' and new.trace #>> '{stats,findings}' <> '0')
      execute function reject_finished_trace()
    `;
    try {
      const runId = await launch(app, pr.id, agent.id);
      await waitForPrRuns(db, pr.id, { expected: 1 });
      const trace = await savedTrace(app, runId);
      const run = await runRow(runId);
      // The run fails with the generic reason and no database text.
      expect(run.status).toBe('failed');
      expect(run.error).toBe('Review failed');
      // The removed findings of the returned review are kept in the failure trace.
      expect(trace.removed_findings).toEqual(EXPECTED_REMOVED);
    } finally {
      await app.close();
      await sql`drop trigger reject_finished_trace on run_traces`;
      await sql`drop function reject_finished_trace()`;
    }
  });

  it('saves "Insufficient provider credit (HTTP 402)" when the provider answers 402', async () => {
    const reviewer = new MockLLMProvider('openai', { structured: INTENT_REVIEW_FIXTURE });
    reviewer.completeStructured = async () => {
      throw OpenAI.APIError.generate(
        402,
        { error: { message: `Key ${PROVIDER_SECRET} has no credit`, prompt: 'diff --git a/src/config.ts' } },
        `402 Key ${PROVIDER_SECRET} has no credit`,
        {},
      );
    };
    const app = await appWith(reviewer);
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const agent = await addAgent('Credit failure');
    try {
      const runId = await launch(app, pr.id, agent.id);
      await waitForPrRuns(db, pr.id, { expected: 1 });
      const trace = await savedTrace(app, runId);
      // The run row and the PR run history carry the fixed reason with the provider's status.
      expect((await runRow(runId)).error).toBe('Insufficient provider credit (HTTP 402)');
      const history = (await app.inject(`/pulls/${pr.id}/runs`)).json<{ run_id: string; status: string; error: string }[]>();
      expect(history.find(({ run_id }) => run_id === runId)).toMatchObject({
        status: 'failed', error: 'Insufficient provider credit (HTTP 402)',
      });
      // The live log names the same reason, and no provider text is stored anywhere in the trace.
      expect(trace.log.map(({ msg }) => msg)).toContain('Run failed: Insufficient provider credit (HTTP 402)');
      expect(JSON.stringify(trace)).not.toContain(PROVIDER_SECRET);
      // A review that never returned removed nothing.
      expect(trace.removed_findings ?? []).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
