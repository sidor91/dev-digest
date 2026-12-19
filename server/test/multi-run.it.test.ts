import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { and, count, desc, eq, inArray, max } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { createMultiRunStore } from '../src/modules/reviews/infrastructure/multi-run-store.js';
import { MockLLMProvider, MockEmbedder, MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import type {
  MultiRunLaunchResponse, MultiRunRead, Review, RunTrace, StructuredRequest,
} from '@devdigest/shared';

/**
 * Multi-run launch, results read and latest (SPEC-2026-12-17-multi-agent-review,
 * plan T6): AC-1 to AC-9, AC-18 to AC-22, AC-25, AC-68, and the read-level
 * part of AC-23.
 */
const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = (env: Record<string, string> = {}) =>
  loadConfig({ ...process.env, NODE_ENV: 'test', ...env } as NodeJS.ProcessEnv);

/** A diff that adds line 11 of src/config.ts, so grounding keeps findings on that line. */
const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;

const finding = (id: string, severity: 'CRITICAL' | 'WARNING' | 'SUGGESTION', title: string): Review['findings'][number] => ({
  id,
  severity,
  category: 'security',
  title,
  file: 'src/config.ts',
  start_line: 11,
  end_line: 11,
  rationale: `${title}.`,
  suggestion: 'Move the key to an environment variable.',
  confidence: 0.9,
  kind: 'finding',
});

const review = (findings: Review['findings'], summary = 'Reviewed.'): Review => ({
  verdict: findings.length ? 'request_changes' : 'approve',
  summary,
  score: findings.length ? 40 : 95,
  findings,
});

/** The default answer: one critical finding on the added line. */
const CRITICAL_REVIEW = review([finding('f-critical', 'CRITICAL', 'Hardcoded Stripe secret key')], 'Secret committed.');

/**
 * A provider that answers each agent's review with that agent's fixture and
 * holds every review call until the test releases it, so a test can read runs
 * while they are still running.
 */
function scriptedProvider(byAgent: Record<string, Review> = {}, { hold = false } = {}) {
  const llm = new MockLLMProvider('openai', { structured: CRITICAL_REVIEW });
  const complete = llm.completeStructured.bind(llm);
  const reviewCalls: string[] = [];
  const gates = new Map<string, () => void>();
  const waiting = new Map<string, Promise<void>>();
  let open = !hold;
  const gate = (agent: string) => {
    if (!waiting.has(agent)) {
      waiting.set(agent, new Promise<void>((resolve) => gates.set(agent, resolve)));
      if (open) gates.get(agent)!();
    }
    return waiting.get(agent)!;
  };
  llm.completeStructured = async <T>(req: StructuredRequest<T>) => {
    if (req.schemaName !== 'Review') return complete(req);
    const agent = req.sessionId!.slice(req.sessionId!.lastIndexOf(':') + 1);
    reviewCalls.push(agent);
    await gate(agent);
    const fixture = byAgent[agent];
    if (!fixture) return complete(req);
    const scripted = new MockLLMProvider('openai', { structured: fixture });
    return scripted.completeStructured(req);
  };
  return {
    llm,
    reviewCalls,
    release: (agent: string) => { gate(agent); gates.get(agent)!(); },
    releaseAll: () => { open = true; for (const agent of [...gates.keys()]) gates.get(agent)!(); },
  };
}

let seq = 0;

d('multi-run launch, results read and latest (Testcontainers pg)', () => {
  let pg: PgFixture;
  let db: PgFixture['handle']['db'];
  let workspaceId: string;
  let otherWorkspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    db = pg.handle.db;
    await seed(db);
    const [ws] = await db.select().from(t.workspaces);
    workspaceId = ws!.id;
    const [other] = await db.insert(t.workspaces).values({ name: 'Other workspace' }).returning();
    otherWorkspaceId = other!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  type App = Awaited<ReturnType<typeof buildApp>>;

  function appWith(llm: MockLLMProvider = scriptedProvider().llm, env: Record<string, string> = {}) {
    return buildApp({
      config: config(env),
      db,
      overrides: {
        secrets: new MockSecretsProvider(),
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: DIFF }),
        github: new MockGitHubClient(),
        llm: { openai: llm },
      },
    });
  }

  async function pull(ws = workspaceId) {
    seq += 1;
    const name = `multi-run-${seq}`;
    const [repo] = await db.insert(t.repos)
      .values({ workspaceId: ws, owner: 'acme', name, fullName: `acme/${name}` })
      .returning();
    const [pr] = await db.insert(t.pullRequests).values({
      workspaceId: ws, repoId: repo!.id, number: 480 + seq, title: `Add rate limiting ${seq}`, author: 'marisa.koch',
      branch: 'feat/rl', base: 'main', headSha: 'a1b2c3d4', additions: 1, deletions: 0, filesCount: 1, status: 'needs_review',
    }).returning();
    await db.insert(t.prFiles).values({
      prId: pr!.id, path: 'src/config.ts', additions: 1, deletions: 0,
      patch: '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,',
    });
    return pr!;
  }

  async function agents(names: string[], values: Partial<typeof t.agents.$inferInsert> = {}) {
    return db.insert(t.agents).values(names.map((name): typeof t.agents.$inferInsert => ({
      workspaceId, name, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review.', repoIntel: false, ...values,
    }))).returning();
  }

  /** Unique agent names, so the scripted provider can tell this test's agents apart. */
  const names = (...labels: string[]) => {
    seq += 1;
    return labels.map((label) => `${label} ${seq}`);
  };

  const launch = (app: App, prId: string, payload?: unknown) =>
    app.inject({ method: 'POST', url: `/pulls/${prId}/multi-agent-run`, ...(payload === undefined ? {} : { payload: payload as object }) });

  const readRun = (app: App, id: string) => app.inject(`/multi-agent-runs/${id}`);

  async function rowCounts() {
    const [multi] = await db.select({ n: count() }).from(t.multiAgentRuns);
    const [runs] = await db.select({ n: count() }).from(t.agentRuns);
    return { multiRuns: multi!.n, agentRuns: runs!.n };
  }

  /** Waits until every agent run of the multi-run has ended and returns the read. */
  async function readEnded(app: App, id: string): Promise<MultiRunRead> {
    return vi.waitFor(async () => {
      const res = await readRun(app, id);
      expect(res.statusCode).toBe(200);
      const body = res.json<MultiRunRead>();
      expect(body.in_progress).toBe(false);
      return body;
    }, { timeout: 10_000, interval: 50 });
  }

  async function trace(app: App, runId: string): Promise<RunTrace> {
    return vi.waitFor(async () => {
      const res = await app.inject(`/runs/${runId}/trace`);
      expect(res.statusCode).toBe(200);
      return res.json<RunTrace>();
    }, { timeout: 10_000 });
  }

  // ---- Launch ---------------------------------------------------------------

  it('AC-1: creates one multi-run with one linked agent run per agent and answers with every run before any run finishes', async () => {
    const provider = scriptedProvider({}, { hold: true });
    const app = await appWith(provider.llm);
    const pr = await pull();
    const created = await agents(names('Launch A', 'Launch B', 'Launch C', 'Launch D', 'Launch E'));
    try {
      const res = await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) });
      const body = res.json<MultiRunLaunchResponse>();
      const rows = await db.select().from(t.agentRuns).where(eq(t.agentRuns.prId, pr.id));

      // The launch answers 200 with the multi-run id and the pull request id.
      expect(res.statusCode).toBe(200);
      expect(body).toMatchObject({ id: expect.any(String), pr_id: pr.id });
      // Each agent has its run id, agent id, agent name and status, in request order:
      // the first 4 take the free slots and the fifth waits.
      expect(body.runs.map(({ agent_id, agent_name, status }) => ({ agent_id, agent_name, status }))).toEqual(
        created.map(({ id, name }, index) => ({ agent_id: id, agent_name: name, status: index < 4 ? 'running' : 'queued' })),
      );
      // No agent run had finished when the launch answered.
      expect(rows.map(({ status }) => status).sort()).toEqual(['queued', 'running', 'running', 'running', 'running']);
      // One multi-run exists for the pull request, and every agent run is linked to it in request order.
      const multi = await db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.prId, pr.id));
      expect(multi.map(({ id, workspaceId: ws }) => ({ id, ws }))).toEqual([{ id: body.id, ws: workspaceId }]);
      const linked = Object.fromEntries(rows.map((row) => [row.id, { multiRunId: row.multiRunId, position: row.multiRunPosition }]));
      expect(body.runs.map(({ run_id }) => linked[run_id])).toEqual(
        body.runs.map((_, position) => ({ multiRunId: body.id, position })),
      );
    } finally {
      provider.releaseAll();
      await waitForPrRuns(db, pr.id, { expected: 5 });
      await app.close();
    }
  });

  it('AC-2: still creates a multi-run when one agent is named', async () => {
    const app = await appWith();
    const pr = await pull();
    const [agent] = await agents(names('Single'));
    try {
      const res = await launch(app, pr.id, { agent_ids: [agent!.id] });
      const body = res.json<MultiRunLaunchResponse>();
      // One multi-run with one agent run.
      expect(res.statusCode).toBe(200);
      expect(body.runs).toEqual([{ run_id: expect.any(String), agent_id: agent!.id, agent_name: agent!.name, status: 'running' }]);
      const runs = await waitForPrRuns(db, pr.id, { expected: 1 });
      expect(runs.map(({ multiRunId }) => multiRunId)).toEqual([body.id]);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['no body', undefined],
    ['an empty object', {}],
    ['an empty list', { agent_ids: [] }],
    ['a string instead of a list', { agent_ids: 'abc' }],
    ['a null list', { agent_ids: null }],
  ])('AC-3: answers 400 invalid_run_request and creates nothing for %s', async (_label, payload) => {
    const app = await appWith();
    const pr = await pull();
    try {
      const before = await rowCounts();
      const res = await launch(app, pr.id, payload);
      // A missing or empty agent list is an invalid run request.
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'invalid_run_request' } });
      // No multi-run and no agent run is created.
      expect(await rowCounts()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it('AC-4: answers 404 "Agent not found" and creates nothing when any value is not an agent of the workspace', async () => {
    const app = await appWith();
    const pr = await pull();
    const [known] = await agents(names('Known'));
    const [foreign] = await db.insert(t.agents).values({
      workspaceId: otherWorkspaceId, name: 'Foreign', provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review.',
    }).returning();
    try {
      for (const unknown of [randomUUID(), 'not-a-uuid', foreign!.id, "'; drop table agents; --"]) {
        const before = await rowCounts();
        const res = await launch(app, pr.id, { agent_ids: [known!.id, unknown] });
        // An unknown id, a value that is not a UUID, and an agent of another workspace are all "Agent not found".
        expect({ unknown, status: res.statusCode, message: res.json().error?.message }).toEqual({ unknown, status: 404, message: 'Agent not found' });
        // No multi-run and no agent run is created.
        expect(await rowCounts()).toEqual(before);
      }
    } finally {
      await app.close();
    }
  });

  it('AC-3: answers 400 invalid_run_request and creates nothing for more than 50 agent ids', async () => {
    const app = await appWith();
    const pr = await pull();
    try {
      const before = await rowCounts();
      const res = await launch(app, pr.id, { agent_ids: Array.from({ length: 51 }, () => randomUUID()) });
      // The list is refused before any agent lookup, not answered as "Agent not found".
      expect({ status: res.statusCode, code: res.json().error?.code }).toEqual({ status: 400, code: 'invalid_run_request' });
      expect(await rowCounts()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it('AC-5: creates one agent run for an agent named more than once', async () => {
    const app = await appWith();
    const pr = await pull();
    const [first, second] = await agents(names('Dup A', 'Dup B'));
    try {
      const res = await launch(app, pr.id, { agent_ids: [first!.id, second!.id, first!.id, first!.id.toUpperCase()] });
      // Each distinct agent runs once, in the order of its first mention.
      expect(res.statusCode).toBe(200);
      expect(res.json<MultiRunLaunchResponse>().runs.map(({ agent_id }) => agent_id)).toEqual([first!.id, second!.id]);
      expect(await waitForPrRuns(db, pr.id, { expected: 2 })).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('AC-6: answers 404 "Pull request not found" and creates no multi-run for a pull request outside the workspace', async () => {
    const app = await appWith();
    const [agent] = await agents(names('No PR'));
    const foreignPr = await pull(otherWorkspaceId);
    try {
      for (const prId of [randomUUID(), foreignPr.id]) {
        const before = await rowCounts();
        const res = await launch(app, prId, { agent_ids: [agent!.id] });
        // A missing pull request and one of another workspace are not found.
        expect({ status: res.statusCode, message: res.json().error?.message }).toEqual({ status: 404, message: 'Pull request not found' });
        // No multi-run and no agent run is created.
        expect(await rowCounts()).toEqual(before);
      }
    } finally {
      await app.close();
    }
  });

  it('AC-7: runs a disabled agent like an enabled one', async () => {
    const app = await appWith();
    const pr = await pull();
    const [disabled] = await agents(names('Disabled'), { enabled: false });
    try {
      const res = await launch(app, pr.id, { agent_ids: [disabled!.id] });
      // The disabled agent is launched and reviews to the end.
      expect(res.statusCode).toBe(200);
      const read = await readEnded(app, res.json<MultiRunLaunchResponse>().id);
      expect(read.columns.map(({ agent_id, status }) => ({ agent_id, status }))).toEqual([{ agent_id: disabled!.id, status: 'done' }]);
      expect(read.columns[0]!.findings).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('AC-8: answers the eleventh launch within a minute with 429 and starts no run', async () => {
    const limited = await appWith(undefined, { NODE_ENV: 'production', LOG_LEVEL: 'silent' });
    const pr = await pull();
    try {
      const before = await rowCounts();
      const codes: number[] = [];
      // An invalid body is counted by the limit but starts no run.
      for (let i = 0; i < 11; i += 1) codes.push((await launch(limited, pr.id, { agent_ids: [] })).statusCode);
      // Ten launches are answered; the eleventh is limited.
      expect(codes).toEqual([...Array(10).fill(400), 429]);
      // No run starts.
      expect(await rowCounts()).toEqual(before);
    } finally {
      await limited.close();
    }
  });

  it('AC-9: POST /pulls/:id/review keeps its response and creates no multi-run', async () => {
    const app = await appWith();
    const pr = await pull();
    const [agent] = await agents(names('Single review'));
    try {
      const res = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent!.id } });
      // The response keeps its shape: the pull request id, the runs and the empty reviews list.
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        pr_id: pr.id, runs: [{ run_id: expect.any(String), agent_id: agent!.id, agent_name: agent!.name }], reviews: [],
      });
      const runs = await waitForPrRuns(db, pr.id, { expected: 1 });
      // The agent run belongs to no multi-run, and the pull request has none.
      expect(runs.map(({ multiRunId, multiRunPosition }) => ({ multiRunId, multiRunPosition }))).toEqual([{ multiRunId: null, multiRunPosition: null }]);
      expect(await db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.prId, pr.id))).toEqual([]);
    } finally {
      await app.close();
    }
  });

  // ---- Results read ---------------------------------------------------------

  it('AC-18, AC-20, AC-25: reads the pull request, columns, clusters with takes and totals of an ended multi-run', async () => {
    const [critical, warning, silent] = names('Critic', 'Warner', 'Silent');
    const provider = scriptedProvider({
      [critical!]: CRITICAL_REVIEW,
      [warning!]: review([finding('f-warning', 'WARNING', 'Stripe secret key hardcoded in config')], 'Key in config.'),
      [silent!]: review([], 'Looks fine.'),
    });
    const app = await appWith(provider.llm);
    const pr = await pull();
    const created = await agents([critical!, warning!, silent!]);
    try {
      const launched = (await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) })).json<MultiRunLaunchResponse>();
      const read = await readEnded(app, launched.id);
      const runIds = launched.runs.map(({ run_id }) => run_id);
      const rows = await db.select().from(t.agentRuns).where(inArray(t.agentRuns.id, runIds));
      const row = (runId: string) => rows.find(({ id }) => id === runId)!;
      const [multi] = await db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.id, launched.id));

      // The read names the pull request and the launch time.
      expect(read).toMatchObject({
        id: launched.id, pr_id: pr.id, pr_number: pr.number, pr_title: pr.title,
        ran_at: multi!.ranAt.toISOString(), in_progress: false, agent_count: 3,
      });
      // One column per agent run, in request order, with the agent's stored result.
      expect(read.columns.map((column) => ({ ...column, findings: column.findings.map(({ title }) => title) }))).toEqual(
        launched.runs.map(({ run_id }, index) => ({
          run_id,
          agent_id: created[index]!.id,
          agent_name: created[index]!.name,
          provider: 'openai',
          model: 'gpt-4.1',
          status: 'done',
          verdict: index === 2 ? 'approve' : 'request_changes',
          score: row(run_id).score,
          summary: ['Secret committed.', 'Key in config.', 'Looks fine.'][index],
          duration_ms: row(run_id).durationMs,
          tokens_in: row(run_id).tokensIn,
          tokens_out: row(run_id).tokensOut,
          cost_usd: row(run_id).costUsd,
          cost_source: row(run_id).costSource,
          error: null,
          findings: [['Hardcoded Stripe secret key'], ['Stripe secret key hardcoded in config'], []][index],
        })),
      );
      // The two similar findings on the same line form one cluster, titled by the highest severity.
      expect(read.clusters).toHaveLength(1);
      const [cluster] = read.clusters;
      expect(cluster).toMatchObject({
        file: 'src/config.ts', start_line: 11, end_line: 11, severity: 'CRITICAL', title: 'Hardcoded Stripe secret key',
      });
      // Every original finding stays in the cluster with its agent, agent run and all its fields (AC-25).
      const saved = await db.select().from(t.findings).innerJoin(t.reviews, eq(t.reviews.id, t.findings.reviewId))
        .where(inArray(t.reviews.runId, runIds));
      expect(cluster!.findings).toEqual(launched.runs.slice(0, 2).map(({ run_id }, index) => {
        const { findings: f } = saved.find(({ reviews }) => reviews.runId === run_id)!;
        return {
          id: f.id, review_id: f.reviewId, agent_id: created[index]!.id, run_id,
          severity: f.severity, category: f.category, title: f.title, file: f.file,
          start_line: f.startLine, end_line: f.endLine, rationale: f.rationale, suggestion: f.suggestion,
          confidence: f.confidence, kind: 'finding', trifecta_components: null, evidence: null,
          accepted_at: null, dismissed_at: null,
        };
      }));
      // The cluster key is its smallest finding id.
      expect(cluster!.key).toBe([...cluster!.findings.map(({ id }) => id)].sort()[0]);
      // Every agent has one take; the silent agent did not flag it, so the cluster is a conflict.
      expect(cluster!.takes).toEqual([
        { run_id: runIds[0], agent_id: created[0]!.id, agent_name: created[0]!.name, take: 'CRITICAL' },
        { run_id: runIds[1], agent_id: created[1]!.id, agent_name: created[1]!.name, take: 'WARNING' },
        { run_id: runIds[2], agent_id: created[2]!.id, agent_name: created[2]!.name, take: 'did_not_flag' },
      ]);
      expect(cluster!.conflict).toBe(true);

      // AC-20 totals: wall time from the launch to the last finish, summed tokens, and known costs plus the shared Intent once.
      const [{ last }] = await db.select({ last: max(t.agentRuns.finishedAt) }).from(t.agentRuns).where(inArray(t.agentRuns.id, runIds));
      const traces = await Promise.all(runIds.map((runId) => trace(app, runId)));
      const paidIntent = traces.find(({ intent }) => intent && !intent.cache_hit && intent.cost_usd !== null)?.intent?.cost_usd ?? 0;
      const runCost = rows.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
      expect(read.totals).toEqual({
        wall_time_ms: new Date(last!).getTime() - multi!.ranAt.getTime(),
        tokens_in: rows.reduce((sum, { tokensIn }) => sum + (tokensIn ?? 0), 0),
        tokens_out: rows.reduce((sum, { tokensOut }) => sum + (tokensOut ?? 0), 0),
        cost_usd: expect.closeTo(runCost + paidIntent, 10),
        cost_partial: false,
      });
    } finally {
      await app.close();
    }
  });

  it('AC-21: reports a multi-run in progress with no wall time and totals over the ended runs only', async () => {
    const [fast, slow] = names('Fast', 'Slow');
    const provider = scriptedProvider({}, { hold: true });
    const app = await appWith(provider.llm);
    const pr = await pull();
    const created = await agents([fast!, slow!]);
    try {
      const launched = (await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) })).json<MultiRunLaunchResponse>();
      await vi.waitFor(() => expect(provider.reviewCalls).toHaveLength(2));
      provider.release(fast!);
      await waitForPrRuns(db, pr.id, { expected: 1 });
      const [ended] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, launched.runs[0]!.run_id));
      const read = (await readRun(app, launched.id)).json<MultiRunRead>();

      // The multi-run is in progress and has no wall time.
      expect(read.in_progress).toBe(true);
      expect(read.totals.wall_time_ms).toBeNull();
      // Tokens count the ended run only.
      expect([read.totals.tokens_in, read.totals.tokens_out]).toEqual([ended!.tokensIn, ended!.tokensOut]);
      // The running agent's column reads running, and its take on the cluster is pending.
      expect(read.columns.map(({ status }) => status)).toEqual(['done', 'running']);
      expect(read.clusters.map(({ takes }) => takes.map(({ take }) => take))).toEqual([['CRITICAL', 'pending']]);
    } finally {
      provider.releaseAll();
      await waitForPrRuns(db, pr.id, { expected: 2 });
      await app.close();
    }
  });

  it('AC-16, AC-21: keeps a multi-run in progress after a running run is cancelled until its runner saves the in-flight call', async () => {
    const [cancelled] = names('Cancelled mid-call');
    const provider = scriptedProvider({}, { hold: true });
    const app = await appWith(provider.llm);
    const pr = await pull();
    const created = await agents([cancelled!]);
    try {
      const launched = (await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) })).json<MultiRunLaunchResponse>();
      const runId = launched.runs[0]!.run_id;
      await vi.waitFor(() => expect(provider.reviewCalls).toEqual([cancelled]));
      expect((await app.inject({ method: 'POST', url: `/runs/${runId}/cancel` })).statusCode).toBe(200);
      const during = (await readRun(app, launched.id)).json<MultiRunRead>();

      // While the cancelled run's model call is still out, the multi-run is in progress with no wall time.
      expect({ in_progress: during.in_progress, wall_time_ms: during.totals.wall_time_ms }).toEqual({ in_progress: true, wall_time_ms: null });

      provider.releaseAll();
      const after = await readEnded(app, launched.id);
      const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
      const [multi] = await db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.id, launched.id));

      // Once the runner saves it, the cancelled column carries the returned call's tokens and cost.
      expect(after.columns.map(({ status, tokens_in, tokens_out, cost_usd }) => ({ status, tokens_in, tokens_out, cost_usd }))).toEqual([
        { status: 'cancelled', tokens_in: 100, tokens_out: 50, cost_usd: row!.costUsd },
      ]);
      expect(row!.costUsd).toBeGreaterThan(0);
      // The totals include that call, and the wall time ends at the runner's write.
      expect(after.totals).toMatchObject({
        tokens_in: 100,
        tokens_out: 50,
        cost_usd: expect.closeTo(row!.costUsd!, 10),
        wall_time_ms: row!.finishedAt!.getTime() - multi!.ranAt.getTime(),
      });
    } finally {
      provider.releaseAll();
      await waitForPrRuns(db, pr.id, { expected: 1 });
      await app.close();
    }
  });

  it('AC-15, AC-21: saves a queued run cancelled before it started as ended at once, with no model call', async () => {
    const provider = scriptedProvider({}, { hold: true });
    const app = await appWith(provider.llm);
    const pr = await pull();
    const created = await agents(names('Slot A', 'Slot B', 'Slot C', 'Slot D', 'Waiting'));
    try {
      const launched = (await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) })).json<MultiRunLaunchResponse>();
      const queued = launched.runs[4]!;
      expect(queued.status).toBe('queued');
      await vi.waitFor(() => expect(provider.reviewCalls).toHaveLength(4));
      expect((await app.inject({ method: 'POST', url: `/runs/${queued.run_id}/cancel` })).statusCode).toBe(200);
      const during = (await readRun(app, launched.id)).json<MultiRunRead>();

      // The cancelled queued run reads as ended with the cancel: no duration to wait for, no tokens, no cost.
      expect(during.columns[4]).toMatchObject({ status: 'cancelled', duration_ms: 0, tokens_in: 0, tokens_out: 0, cost_usd: null });

      provider.releaseAll();
      const after = await readEnded(app, launched.id);
      // Its review never called a model, and its column keeps the values saved at the cancel.
      expect(provider.reviewCalls).toHaveLength(4);
      expect(after.columns[4]).toMatchObject({ status: 'cancelled', duration_ms: 0, tokens_in: 0, tokens_out: 0, cost_usd: null });
    } finally {
      provider.releaseAll();
      await waitForPrRuns(db, pr.id, { expected: 5 });
      await app.close();
    }
  });

  it('AC-17, AC-21: ends a cancelled run at the next API start when its runner died before saving it', async () => {
    const [orphan] = names('Cancelled then restarted');
    const provider = scriptedProvider({}, { hold: true });
    const app = await appWith(provider.llm);
    let restarted: App | undefined;
    const pr = await pull();
    const created = await agents([orphan!]);
    try {
      const launched = (await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) })).json<MultiRunLaunchResponse>();
      const runId = launched.runs[0]!.run_id;
      await vi.waitFor(() => expect(provider.reviewCalls).toEqual([orphan]));
      expect((await app.inject({ method: 'POST', url: `/runs/${runId}/cancel` })).statusCode).toBe(200);
      // A new API process starts on the same database while the old runner never saved the cancelled run.
      restarted = await appWith();
      const read = (await readRun(restarted, launched.id)).json<MultiRunRead>();
      const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
      const [multi] = await db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.id, launched.id));

      // The multi-run is no longer in progress, and its wall time ends at the cancel.
      expect({ in_progress: read.in_progress, wall_time_ms: read.totals.wall_time_ms }).toEqual({
        in_progress: false, wall_time_ms: row!.finishedAt!.getTime() - multi!.ranAt.getTime(),
      });
      // The run stays cancelled with the time it ran until the cancel, and no usage is invented for it.
      expect(read.columns).toMatchObject([{
        status: 'cancelled', error: 'Cancelled by user', tokens_in: null, tokens_out: null, cost_usd: null,
        duration_ms: row!.durationMs,
      }]);
      // Postgres rounds the microsecond difference, while a JS Date drops each stamp's microseconds,
      // so the saved duration may differ from the Date difference by 1 ms.
      expect(Math.abs(row!.durationMs! - (row!.finishedAt!.getTime() - row!.ranAt!.getTime()))).toBeLessThanOrEqual(1);
    } finally {
      provider.releaseAll();
      await vi.waitFor(async () => {
        const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.prId, pr.id));
        expect(row!.tokensIn).toBe(100);
      }, { timeout: 10_000, interval: 50 });
      await restarted?.close();
      await app.close();
    }
  });

  it('AC-19: answers 404 for an unknown id, a non-UUID id and a multi-run of another workspace', async () => {
    const app = await appWith();
    const foreignPr = await pull(otherWorkspaceId);
    const [foreign] = await db.insert(t.multiAgentRuns).values({ workspaceId: otherWorkspaceId, prId: foreignPr.id }).returning();
    try {
      for (const id of [randomUUID(), 'not-a-uuid', foreign!.id]) {
        const res = await readRun(app, id);
        // Each is not found by the read handler, and the answer holds no query text.
        expect({ id, status: res.statusCode, message: res.json().error?.message }).toEqual({ id, status: 404, message: 'Multi-run not found' });
        expect(res.body).not.toMatch(/select|multi_agent_runs/i);
      }
    } finally {
      await app.close();
    }
  });

  it('AC-23: a cluster never joins findings of another multi-run on the same pull request', async () => {
    const [first, second] = names('Round 1', 'Round 2');
    const app = await appWith();
    const pr = await pull();
    const created = await agents([first!, second!]);
    try {
      const one = (await launch(app, pr.id, { agent_ids: [created[0]!.id] })).json<MultiRunLaunchResponse>();
      await readEnded(app, one.id);
      const two = (await launch(app, pr.id, { agent_ids: [created[1]!.id] })).json<MultiRunLaunchResponse>();
      const read = await readEnded(app, two.id);
      // The second multi-run sees only its own agent's finding, though the first found the same problem.
      expect(read.clusters.map(({ findings }) => findings.map(({ run_id }) => run_id))).toEqual([[two.runs[0]!.run_id]]);
      expect(read.clusters[0]!.takes.map(({ agent_id }) => agent_id)).toEqual([created[1]!.id]);
    } finally {
      await app.close();
    }
  });

  it('AC-25: a cluster finding shows a prior accept as its action status', async () => {
    const app = await appWith();
    const pr = await pull();
    const [agent] = await agents(names('Acceptor'));
    try {
      const launched = (await launch(app, pr.id, { agent_ids: [agent!.id] })).json<MultiRunLaunchResponse>();
      const before = await readEnded(app, launched.id);
      const findingId = before.clusters[0]!.findings[0]!.id;
      expect((await app.inject({ method: 'POST', url: `/findings/${findingId}/accept` })).statusCode).toBe(200);
      const after = (await readRun(app, launched.id)).json<MultiRunRead>();
      // The accepted finding reads accepted in its cluster and in its column.
      expect(after.clusters[0]!.findings[0]!.accepted_at).toEqual(expect.any(String));
      expect(after.columns[0]!.findings[0]!.accepted_at).toEqual(expect.any(String));
    } finally {
      await app.close();
    }
  });

  it('AC-68: leaves a deleted agent run out of the columns, takes and totals', async () => {
    const app = await appWith();
    const pr = await pull();
    const created = await agents(names('Kept', 'Deleted run'));
    try {
      const launched = (await launch(app, pr.id, { agent_ids: created.map(({ id }) => id) })).json<MultiRunLaunchResponse>();
      const full = await readEnded(app, launched.id);
      const deleted = launched.runs[1]!.run_id;
      expect((await app.inject({ method: 'DELETE', url: `/runs/${deleted}` })).json()).toEqual({ ok: true });
      const read = (await readRun(app, launched.id)).json<MultiRunRead>();
      const kept = full.columns[0]!;

      // Only the remaining agent run has a column.
      expect(read.columns.map(({ run_id }) => run_id)).toEqual([launched.runs[0]!.run_id]);
      expect(read.agent_count).toBe(1);
      // No cluster holds a take or a finding of the deleted run.
      expect(read.clusters.flatMap(({ takes }) => takes.map(({ run_id }) => run_id))).toEqual([kept.run_id]);
      expect(read.clusters.flatMap(({ findings }) => findings.map(({ run_id }) => run_id))).toEqual([kept.run_id]);
      // Totals count the remaining run only.
      expect([read.totals.tokens_in, read.totals.tokens_out]).toEqual([kept.tokens_in, kept.tokens_out]);
    } finally {
      await app.close();
    }
  });

  it('A8: names a deleted agent by its trace, or "Deleted agent" when the run has no trace', async () => {
    const app = await appWith();
    const pr = await pull();
    const [agent] = await agents(names('Retired'));
    try {
      const launched = (await launch(app, pr.id, { agent_ids: [agent!.id] })).json<MultiRunLaunchResponse>();
      await readEnded(app, launched.id);
      await trace(app, launched.runs[0]!.run_id);
      expect((await app.inject({ method: 'DELETE', url: `/agents/${agent!.id}` })).statusCode).toBe(200);
      // A run of the same multi-run whose agent is gone and that has no trace.
      await db.insert(t.agentRuns).values({
        workspaceId, prId: pr.id, status: 'cancelled', multiRunId: launched.id, multiRunPosition: 1, finishedAt: new Date(),
      });
      const read = (await readRun(app, launched.id)).json<MultiRunRead>();

      // The deleted agent's column keeps the name saved in its trace, with no agent id.
      expect(read.columns.map(({ agent_id, agent_name, status }) => ({ agent_id, agent_name, status }))).toEqual([
        { agent_id: null, agent_name: agent!.name, status: 'done' },
        { agent_id: null, agent_name: 'Deleted agent', status: 'cancelled' },
      ]);
      // The takes use the same names.
      expect(read.clusters[0]!.takes.map(({ agent_name, take }) => ({ agent_name, take }))).toEqual([
        { agent_name: agent!.name, take: 'CRITICAL' },
        { agent_name: 'Deleted agent', take: 'failed' },
      ]);
    } finally {
      await app.close();
    }
  });

  it('reads a multi-run of 500 findings within 1 second', async () => {
    const app = await appWith();
    const pr = await pull();
    const created = await agents(names('Load 1', 'Load 2', 'Load 3', 'Load 4', 'Load 5'));
    const [multi] = await db.insert(t.multiAgentRuns).values({ workspaceId, prId: pr.id }).returning();
    for (const [position, agent] of created.entries()) {
      const [run] = await db.insert(t.agentRuns).values({
        workspaceId, prId: pr.id, agentId: agent.id, status: 'done', multiRunId: multi!.id, multiRunPosition: position,
        tokensIn: 100, tokensOut: 50, costUsd: 0.001, costSource: 'reported', finishedAt: new Date(),
      }).returning();
      const [saved] = await db.insert(t.reviews).values({
        workspaceId, prId: pr.id, agentId: agent.id, runId: run!.id, kind: 'review', verdict: 'comment', summary: 's', score: 50,
      }).returning();
      await db.insert(t.findings).values(Array.from({ length: 100 }, (_, index) => ({
        reviewId: saved!.id, file: `src/file-${index % 10}.ts`, startLine: index, endLine: index + 5,
        severity: ['CRITICAL', 'WARNING', 'SUGGESTION'][(index + position) % 3]!, category: 'bug',
        title: `Missing null check in handler ${index % 7} branch`, rationale: 'r', confidence: 0.5,
      })));
    }
    try {
      const started = performance.now();
      const res = await readRun(app, multi!.id);
      const elapsed = performance.now() - started;
      const read = res.json<MultiRunRead>();
      // Every one of the 500 findings is read into a cluster.
      expect(res.statusCode).toBe(200);
      expect(read.clusters.reduce((sum, { findings }) => sum + findings.length, 0)).toBe(500);
      // The read answers within 1 second on the local stack.
      expect(elapsed).toBeLessThan(1000);
    } finally {
      await app.close();
    }
  });

  /** A multi-run of two agents whose second agent saved a finding with a category outside the contract, next to a valid one. */
  async function seedMultiRunWithOddCategory() {
    const pr = await pull();
    const created = await agents(names('Readable', 'Odd'));
    const [multi] = await db.insert(t.multiAgentRuns).values({ workspaceId, prId: pr.id }).returning();
    const oddFindingIds: string[] = [];
    for (const [position, agent] of created.entries()) {
      const [run] = await db.insert(t.agentRuns).values({
        workspaceId, prId: pr.id, agentId: agent.id, status: 'done', multiRunId: multi!.id, multiRunPosition: position,
        tokensIn: 10, tokensOut: 5, costUsd: 0.001, costSource: 'reported', finishedAt: new Date(),
      }).returning();
      const [row] = await db.insert(t.reviews).values({
        workspaceId, prId: pr.id, agentId: agent.id, runId: run!.id, kind: 'review', verdict: 'comment', summary: 's', score: 50,
      }).returning();
      await db.insert(t.findings).values({
        reviewId: row!.id, file: 'src/a.ts', startLine: 1, endLine: 2, severity: 'WARNING', category: 'bug', title: `Valid ${position}`, rationale: 'r', confidence: 0.5,
      });
      if (position === 1) {
        const odd = await db.insert(t.findings).values({
          reviewId: row!.id, file: 'src/b.ts', startLine: 3, endLine: 4, severity: 'WARNING', category: 'not-a-category', title: 'Odd category', rationale: 'r', confidence: 0.5,
        }).returning({ id: t.findings.id });
        oddFindingIds.push(odd[0]!.id);
      }
    }
    return { multiId: multi!.id, oddFindingIds };
  }

  it('still answers 200 and leaves out a saved finding the contract cannot describe', async () => {
    const app = await appWith();
    const { multiId } = await seedMultiRunWithOddCategory();
    try {
      const res = await readRun(app, multiId);
      expect(res.statusCode).toBe(200);
      const read = res.json<MultiRunRead>();
      // Both columns remain; the finding the contract cannot describe is the only one left out.
      expect(read.columns.map((column) => column.findings.map(({ title }) => title))).toEqual([['Valid 0'], ['Valid 1']]);
      expect(read.clusters.flatMap(({ findings }) => findings.map(({ title }) => title)).sort()).toEqual(['Valid 0', 'Valid 1']);
    } finally {
      await app.close();
    }
  });

  it('warns once through the given logger with the multi-run, the finding and the field that failed, for a finding the contract cannot describe', async () => {
    const { multiId, oddFindingIds } = await seedMultiRunWithOddCategory();
    const log = { warn: vi.fn() };

    const stored = await createMultiRunStore(db).load(workspaceId, multiId, log);

    // The finding outside the contract is the only one left out of the stored runs.
    expect(stored!.runs.map((run) => run.findings.map(({ title }) => title))).toEqual([['Valid 0'], ['Valid 1']]);
    // One warning names the multi-run and the finding, and the first issue starts with the failing field.
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      { multiRunId: multiId, findingId: oddFindingIds[0], issues: [expect.stringMatching(/^category: /)] },
      'multi-run read left out a finding outside the contract',
    );
  });

  it('does not warn when every saved finding is valid', async () => {
    const { multiId } = await seedMultiRunWithOddCategory();
    await db.delete(t.findings).where(eq(t.findings.category, 'not-a-category'));
    const log = { warn: vi.fn() };

    const stored = await createMultiRunStore(db).load(workspaceId, multiId, log);

    // Every finding is valid, so nothing is left out and nothing is reported.
    expect(stored!.runs.map((run) => run.findings.length)).toEqual([1, 1]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  // ---- Latest ---------------------------------------------------------------

  it('AC-22: returns the newest multi-run of a pull request, and 404 when it has none or does not exist', async () => {
    const app = await appWith();
    const pr = await pull();
    const [agent] = await agents(names('Latest'));
    const latest = () => app.inject(`/pulls/${pr.id}/multi-agent-runs/latest`);
    try {
      // A pull request without multi-runs has no latest one.
      expect((await latest()).statusCode).toBe(404);
      const older = (await launch(app, pr.id, { agent_ids: [agent!.id] })).json<MultiRunLaunchResponse>();
      await readEnded(app, older.id);
      const newer = (await launch(app, pr.id, { agent_ids: [agent!.id] })).json<MultiRunLaunchResponse>();
      await readEnded(app, newer.id);
      const newest = await db.select({ id: t.multiAgentRuns.id }).from(t.multiAgentRuns)
        .where(and(eq(t.multiAgentRuns.prId, pr.id))).orderBy(desc(t.multiAgentRuns.ranAt)).limit(1);
      // The newest multi-run is the one launched last.
      expect(newest).toEqual([{ id: newer.id }]);
      expect((await latest()).json()).toEqual({ id: newer.id });
      // A pull request that does not exist in the workspace is not found.
      const foreignPr = await pull(otherWorkspaceId);
      for (const prId of [randomUUID(), foreignPr.id]) {
        const res = await app.inject(`/pulls/${prId}/multi-agent-runs/latest`);
        expect({ status: res.statusCode, message: res.json().error?.message }).toEqual({ status: 404, message: 'Pull request not found' });
      }
    } finally {
      await app.close();
    }
  });
});
