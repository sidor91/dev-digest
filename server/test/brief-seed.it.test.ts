import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrBrief, PrBriefState } from '@devdigest/shared';
import type { GitHubClient, LLMProvider, StructuredRequest, StructuredResult } from '@devdigest/shared/adapters';
import { buildApp } from '../src/app.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import type { BriefDraft } from '../src/modules/brief/application/ports.js';
import type { RepoIntel } from '../src/modules/repo-intel/types.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T7 (AC-50, server half): the default seed stores one demo brief for
 * `acme/payments-api` #482 that `GET /pulls/:id/brief` serves without a model
 * call, and a later seed never overwrites a brief written by a generation.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

/** The seeded PR #482: its head, changed files, and the start lines of its seeded findings. */
const SEEDED_HEAD = 'a1b2c3d4e5f6';
const SEEDED_FILES = ['src/middleware/ratelimit.ts', 'src/api/public/webhooks.ts', 'src/config.ts', 'src/api/users.ts'];
const SEEDED_FINDING_LINES = [
  { file: 'src/config.ts', line: 12 },
  { file: 'src/api/users.ts', line: 45 },
];

const GENERATED: BriefDraft = {
  summary: 'A brief written by a real generation.',
  risks: [],
  review_focus: [],
};

/** Counts model calls; answers every brief request with `GENERATED`. */
class CountingLlm implements LLMProvider {
  readonly id = 'openai' as const;
  calls = 0;
  listModels = async () => [];
  embed = async () => [];
  complete = async (): Promise<never> => {
    throw new Error('complete is not used by the brief');
  };
  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.calls += 1;
    return {
      data: GENERATED as T,
      model: req.model,
      tokensIn: 900,
      tokensOut: 80,
      costUsd: 0.001,
      raw: '{}',
      attempts: 1,
    };
  }
}

suite('Seeded PR brief', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let cloneDir: string;
  let prId: string;
  const llm = new CountingLlm();
  const githubCalls: string[] = [];

  const github = new Proxy({} as GitHubClient, {
    get: (_target, key) => async () => {
      githubCalls.push(String(key));
      throw new Error('GitHub is offline in this test');
    },
  });
  // The blast reader fails, so a generation records the blast radius as unavailable.
  const repoIntel = new Proxy({} as RepoIntel, {
    get: () => async () => {
      throw new Error('no index in this test');
    },
  });

  const readState = async () => {
    const res = await app.inject({ method: 'GET', url: `/pulls/${prId}/brief` });
    expect(res.statusCode, res.body).toBe(200);
    return PrBriefState.parse(res.json());
  };

  beforeAll(async () => {
    pg = await startPg();
    cloneDir = await mkdtemp(join(tmpdir(), 'brief-seed-it-'));
    const { workspaceId } = await seed(pg.handle.db);
    const [pr] = await pg.handle.db
      .select({ id: t.pullRequests.id })
      .from(t.pullRequests)
      .innerJoin(t.repos, eq(t.repos.id, t.pullRequests.repoId))
      .where(
        and(
          eq(t.pullRequests.workspaceId, workspaceId),
          eq(t.repos.fullName, 'acme/payments-api'),
          eq(t.pullRequests.number, 482),
        ),
      );
    prId = pr!.id;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', DEVDIGEST_CLONE_DIR: cloneDir } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        secrets: new MockSecretsProvider(),
        github,
        git: new SimpleGitClient(cloneDir),
        repoIntel,
        llm: { openai: llm },
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  it('serves the seeded brief for PR #482 at the seeded head without a model call', async () => {
    const state = await readState();

    expect(state.out_of_date).toBe(false);
    expect(state.generating).toBe(false);
    const brief = PrBrief.parse(state.brief);
    expect(brief.head_sha).toBe(SEEDED_HEAD);
    expect(brief.summary.trim().length).toBeGreaterThan(0);

    // Risk areas: at most three, each citing only seeded changed files.
    expect(brief.risks.risks.length).toBeGreaterThan(0);
    expect(brief.risks.risks.length).toBeLessThanOrEqual(3);
    for (const risk of brief.risks.risks) {
      expect(risk.file_refs.length).toBeGreaterThan(0);
      for (const ref of risk.file_refs) expect(SEEDED_FILES).toContain(ref);
    }

    // Review focus: the seeded files have no patch, so only finding lines are valid (D7, D15).
    expect(brief.review_focus.map(({ file, line }) => ({ file, line }))).toEqual(SEEDED_FINDING_LINES);
    for (const item of brief.review_focus) expect(item.reason.trim().length).toBeGreaterThan(0);

    expect(llm.calls).toBe(0);
    expect(githubCalls).toEqual([]);
  });

  it('records the blast radius as used and degraded, as a generation with an empty map does', async () => {
    const brief = PrBrief.parse((await readState()).brief);

    // A degraded map is used AND named missing `degraded:<reason>` (plan Q3).
    expect(brief.inputs.used).toContainEqual({ input: 'blast_radius', cut: false });
    expect(brief.inputs.missing).toContainEqual({ input: 'blast_radius', reason: 'degraded:no_data' });
    expect(brief.blast).toEqual({
      changed_symbols: [],
      downstream: [],
      summary: '0 symbols \u00b7 0 callers \u00b7 0 endpoints \u00b7 0 crons',
      degraded: true,
      reason: 'no_data',
      link_sha: SEEDED_HEAD,
    });
  });

  it('keeps a brief written by a generation when the seed runs again', async () => {
    const res = await app.inject({ method: 'POST', url: `/pulls/${prId}/brief` });
    expect(res.statusCode, res.body).toBe(200);
    expect(llm.calls).toBe(1);
    const generated = PrBriefState.parse(res.json()).brief!;
    expect(generated.summary).toBe(GENERATED.summary);

    await seed(pg.handle.db);

    const state = await readState();
    expect(state.brief).toEqual(generated);
    const rows = await pg.handle.db.select().from(t.prBrief).where(eq(t.prBrief.prId, prId));
    expect(rows).toHaveLength(1);
  });
});
