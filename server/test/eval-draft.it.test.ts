import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EvalCase, EvalCaseDraft, type EvalCaseInput } from '@devdigest/shared';
import type { UnifiedDiff } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T7 case draft from a finding (SPEC-2026-12-13-eval-pipeline, AC-1..AC-3,
 * AC-5..AC-9, Edge cases): `GET /findings/:id/eval-case-draft` and the
 * source of a saved case, through `buildApp` over real Postgres. Git is a
 * scripted mock; no model or GitHub call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

/** `src/a.ts`, whose hunk covers new-side lines 10 to 12. */
const A = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,3 @@',
  ' const a = 1;',
  '+const token = "sk-fake-0000";',
  ' const b = 2;',
].join('\n');
/** `src/b.ts`, another file of the same pull request. */
const B = ['diff --git a/src/b.ts b/src/b.ts', '--- a/src/b.ts', '+++ b/src/b.ts', '@@ -1,1 +1,1 @@', '-x', '+y'].join('\n');
/** The pull request diff `git diff` gives: `src/b.ts`, then `src/a.ts`. */
const PR_DIFF = `${B}\n${A}`;

/** A Git client whose PR diff the test sets; `null` makes `git diff` fail as on a repository that is not cloned. */
class ScriptedGit extends MockGitClient {
  diffText: string | null = PR_DIFF;

  override async diff(): Promise<UnifiedDiff> {
    if (this.diffText === null) throw new Error('fatal: not a git repository');
    return parseUnifiedDiff(this.diffText);
  }
}

interface FindingOptions {
  workspace?: string;
  agentId?: string | null;
  decision?: 'accepted' | 'dismissed' | null;
  file?: string;
  startLine?: number;
  endLine?: number;
  /** Rows of `pr_files`; a null patch is a file whose patch is not stored. */
  prFiles?: { path: string; patch: string | null }[];
}

suite('eval case draft from a finding', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let foreignWorkspaceId: string;
  const git = new ScriptedGit();
  let count = 0;

  const db = () => pg.handle.db;

  const insertAgent = async (workspace = workspaceId) => {
    count += 1;
    const [row] = await db()
      .insert(t.agents)
      .values({ workspaceId: workspace, name: `Draft Reviewer ${count}`, provider: 'openrouter', model: 'm', systemPrompt: 'p' })
      .returning();
    return row!.id;
  };

  /** A pull request with one review finding of `agentId`, decided as asked. */
  const insertFinding = async ({
    workspace = workspaceId,
    agentId,
    decision = 'accepted',
    file = 'src/a.ts',
    startLine = 11,
    endLine = 11,
    prFiles = [],
  }: FindingOptions = {}) => {
    count += 1;
    const agent = agentId === undefined ? await insertAgent(workspace) : agentId;
    const [repo] = await db()
      .insert(t.repos)
      .values({ workspaceId: workspace, owner: 'acme', name: `draft-${count}`, fullName: `acme/draft-${count}`, clonePath: `/c/draft-${count}` })
      .returning();
    const [pr] = await db()
      .insert(t.pullRequests)
      .values({
        workspaceId: workspace,
        repoId: repo!.id,
        number: count,
        title: 'Add the payments client',
        body: 'Adds a client for the payments API.',
        author: 'a',
        branch: 'feature',
        base: 'main',
        headSha: 'h'.repeat(40),
        filesCount: prFiles.length,
      })
      .returning();
    if (prFiles.length > 0) await db().insert(t.prFiles).values(prFiles.map((row) => ({ prId: pr!.id, ...row })));
    const [review] = await db()
      .insert(t.reviews)
      .values({ workspaceId: workspace, prId: pr!.id, agentId: agent, kind: 'review' })
      .returning();
    const decidedAt = new Date('2026-12-10T10:00:00Z');
    const [finding] = await db()
      .insert(t.findings)
      .values({
        reviewId: review!.id,
        file,
        startLine,
        endLine,
        severity: 'CRITICAL',
        category: 'security',
        title: 'Hard-coded token',
        rationale: 'A live key in source.',
        confidence: 0.9,
        acceptedAt: decision === 'accepted' ? decidedAt : null,
        dismissedAt: decision === 'dismissed' ? decidedAt : null,
      })
      .returning();
    // `agentId` is empty for a review without an agent; such a finding is only drafted, never saved.
    return { agentId: agent ?? '', prId: pr!.id, findingId: finding!.id };
  };

  const draft = (findingId: string) => app.inject({ method: 'GET', url: `/findings/${findingId}/eval-case-draft` });
  const create = (agentId: string, body: EvalCaseInput) =>
    app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: body });
  const caseCount = async () => (await db().select({ n: sql<number>`count(*)::int` }).from(t.evalCases))[0]!.n;

  /** The draft's case as a save body. */
  const saveBody = (body: EvalCaseDraft, overrides: Partial<EvalCaseInput> = {}): EvalCaseInput => ({ ...body.case, ...overrides });

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [foreign] = await db().insert(t.workspaces).values({ name: 'eval-draft-foreign' }).returning();
    foreignWorkspaceId = foreign!.id;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: db(),
      overrides: { git, github: new MockGitHubClient(), secrets: new MockSecretsProvider() },
    });
  });

  beforeEach(() => {
    git.diffText = PR_DIFF;
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it('pre-fills a case from an accepted finding and saves nothing (AC-2)', async () => {
    const { agentId, findingId } = await insertFinding({ decision: 'accepted' });
    const before = await caseCount();

    const res = await draft(findingId);

    // An accepted finding gives a draft.
    expect(res.statusCode, res.body).toBe(200);
    // The draft is for the finding's agent: its title as the name, its file's diff, the PR meta and one must_find row.
    expect(EvalCaseDraft.parse(res.json())).toEqual({
      agent_id: agentId,
      case: {
        name: 'Hard-coded token',
        input_diff: A,
        pr_title: 'Add the payments client',
        pr_description: 'Adds a client for the payments API.',
        expectations: [
          { kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11, severity: 'CRITICAL', category: 'security', title: 'Hard-coded token' },
        ],
        expect_no_findings: false,
        notes: null,
        source_finding_id: findingId,
      },
      warnings: [],
      existing_cases: [],
    });
    // Opening the draft stores no eval case.
    expect(await caseCount()).toBe(before);
  });

  it('pre-fills a must_not_flag row from a dismissed finding (AC-3)', async () => {
    const { findingId } = await insertFinding({ decision: 'dismissed' });

    const res = await draft(findingId);

    // A dismissed finding gives one must_not_flag row at its place.
    expect(res.statusCode, res.body).toBe(200);
    expect(EvalCaseDraft.parse(res.json()).case.expectations).toEqual([
      { kind: 'must_not_flag', file: 'src/a.ts', start_line: 11, end_line: 11, severity: 'CRITICAL', category: 'security', title: 'Hard-coded token' },
    ]);
  });

  it('answers 409 finding_undecided for a finding neither accepted nor dismissed (AC-1)', async () => {
    const { findingId } = await insertFinding({ decision: null });

    const res = await draft(findingId);

    // An undecided finding cannot become a case yet.
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('finding_undecided');
  });

  it.each([
    ['a deleted agent', 'deleted'],
    ['no agent on the review', 'none'],
  ] as const)('answers 409 agent_missing for a finding of %s (AC-7)', async (_label, kind) => {
    const { agentId, findingId } = await insertFinding({ agentId: kind === 'none' ? null : undefined });
    if (kind === 'deleted') await db().delete(t.agents).where(eq(t.agents.id, agentId));

    const res = await draft(findingId);

    // The agent that produced the finding no longer exists.
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('agent_missing');
  });

  it('pre-fills from the decision at the moment it is opened; a case saved earlier does not change (Edge cases)', async () => {
    const { agentId, findingId } = await insertFinding({ decision: 'accepted' });
    const first = EvalCaseDraft.parse((await draft(findingId)).json());
    const saved = EvalCase.parse((await create(agentId, saveBody(first))).json());

    const dismissed = await app.inject({ method: 'POST', url: `/findings/${findingId}/dismiss` });
    expect(dismissed.statusCode, dismissed.body).toBe(200);
    const second = EvalCaseDraft.parse((await draft(findingId)).json());

    // After the dismissal the draft has a must_not_flag row.
    expect(second.case.expectations.map(({ kind }) => kind)).toEqual(['must_not_flag']);
    // The case saved from the accepted finding keeps its must_find row.
    const reread = EvalCase.parse((await app.inject({ method: 'GET', url: `/eval-cases/${saved.id}` })).json());
    expect(reread.expectations.map(({ kind }) => kind)).toEqual(['must_find']);
  });

  it('warns file_not_in_diff with an empty diff when the pull request no longer changes the file (AC-6)', async () => {
    const { findingId } = await insertFinding({ file: 'src/gone.ts' });

    const body = EvalCaseDraft.parse((await draft(findingId)).json());

    // The draft names the missing file through the warning and opens with an empty diff.
    expect([body.case.input_diff, body.warnings]).toEqual(['', ['file_not_in_diff']]);
  });

  it('warns lines_outside_hunks when the finding\'s lines touch no hunk of its file (AC-6)', async () => {
    const { findingId } = await insertFinding({ startLine: 1, endLine: 3 });

    const body = EvalCaseDraft.parse((await draft(findingId)).json());

    // The file's diff is pre-filled, with a warning about the lines.
    expect([body.case.input_diff, body.warnings]).toEqual([A, ['lines_outside_hunks']]);
  });

  it('opens with an empty diff and diff_unavailable when the repository is not cloned and no patch is stored (AC-8)', async () => {
    git.diffText = null;
    const { findingId } = await insertFinding();

    const res = await draft(findingId);

    // Without a clone and without stored patches the editor opens with an empty diff to paste into.
    expect(res.statusCode, res.body).toBe(200);
    const body = EvalCaseDraft.parse(res.json());
    expect([body.case.input_diff, body.warnings]).toEqual(['', ['diff_unavailable']]);
  });

  it('opens with an empty diff and diff_unavailable when the file is stored without a patch (AC-8)', async () => {
    git.diffText = null;
    const { findingId } = await insertFinding({ prFiles: [{ path: 'src/a.ts', patch: null }] });

    const body = EvalCaseDraft.parse((await draft(findingId)).json());

    // A file of the pull request without a stored patch has no diff to show.
    expect([body.case.input_diff, body.warnings]).toEqual(['', ['diff_unavailable']]);
  });

  it('takes the file\'s diff from the stored patch when the repository is not cloned', async () => {
    git.diffText = null;
    const patch = ['@@ -10,2 +10,3 @@', ' const a = 1;', '+const token = "sk-fake-0000";', ' const b = 2;'].join('\n');
    const { findingId } = await insertFinding({ prFiles: [{ path: 'src/a.ts', patch }, { path: 'src/b.ts', patch: '@@ -1 +1 @@\n-x\n+y' }] });

    const body = EvalCaseDraft.parse((await draft(findingId)).json());

    // The stored patch of the finding's file becomes the draft diff, without the other file.
    expect([body.case.input_diff, body.warnings]).toEqual([A, []]);
  });

  it('lists the cases made from the finding and still allows saving a new one (AC-9)', async () => {
    const { agentId, findingId } = await insertFinding();
    const first = EvalCase.parse((await create(agentId, saveBody(EvalCaseDraft.parse((await draft(findingId)).json())))).json());

    const res = await draft(findingId);

    // The draft links the case already made from this finding.
    const body = EvalCaseDraft.parse(res.json());
    expect(body.existing_cases).toEqual([{ id: first.id, name: 'Hard-coded token' }]);
    // A second case from the same finding can be saved as drafted.
    const second = await create(agentId, saveBody(body));
    expect(second.statusCode, second.body).toBe(201);
    expect(EvalCase.parse(second.json()).name).toBe('Hard-coded token (2)');
  });

  it.each([
    ['an unknown finding', async () => UNKNOWN_ID],
    ['a finding of another workspace', async () => (await insertFinding({ workspace: foreignWorkspaceId })).findingId],
  ])('answers 404 for %s', async (_label, findingId) => {
    const res = await draft(await findingId());

    // A finding outside the workspace is not found.
    expect(res.statusCode, res.body).toBe(404);
  });

  it('answers 422 for a finding id that is not a UUID', async () => {
    // A malformed id is refused by the route's parameter schema.
    expect((await draft('not-a-uuid')).statusCode).toBe(422);
  });

  it('stores a case saved from a draft with its source finding and pull request (AC-5)', async () => {
    const { agentId, prId, findingId } = await insertFinding();
    const body = EvalCaseDraft.parse((await draft(findingId)).json());

    const res = await create(agentId, saveBody(body));

    // The case is saved for the finding's agent with references to the finding and its pull request.
    expect(res.statusCode, res.body).toBe(201);
    const saved = EvalCase.parse(res.json());
    expect([saved.agent_id, saved.source_finding_id, saved.source]).toEqual([agentId, findingId, { finding_id: findingId, pr_id: prId }]);
    // The references are stored with the case.
    const [row] = await db().select().from(t.evalCases).where(eq(t.evalCases.id, saved.id));
    expect([row!.sourceFindingId, row!.sourcePrId]).toEqual([findingId, prId]);
  });

  it('keeps a case\'s source when it is edited', async () => {
    const { agentId, prId, findingId } = await insertFinding();
    const body = EvalCaseDraft.parse((await draft(findingId)).json());
    const saved = EvalCase.parse((await create(agentId, saveBody(body))).json());

    const res = await app.inject({
      method: 'PUT',
      url: `/eval-cases/${saved.id}`,
      payload: saveBody(body, { name: 'Renamed', source_finding_id: null }),
    });

    // An edit changes the content, not where the case came from.
    expect(res.statusCode, res.body).toBe(200);
    expect(EvalCase.parse(res.json()).source).toEqual({ finding_id: findingId, pr_id: prId });
  });

  it.each([
    ['a finding of another workspace', async () => (await insertFinding({ workspace: foreignWorkspaceId })).findingId],
    ['an unknown finding', async () => UNKNOWN_ID],
    ['a source id that is not a UUID', async () => 'not-a-uuid'],
  ])('saves a case whose source is %s without a source', async (_label, sourceId) => {
    const { agentId, findingId } = await insertFinding();
    const body = EvalCaseDraft.parse((await draft(findingId)).json());

    const res = await create(agentId, saveBody(body, { name: `No source ${count}`, source_finding_id: await sourceId() }));

    // The case is saved, and a finding the workspace cannot see is not referenced.
    expect(res.statusCode, res.body).toBe(201);
    expect([EvalCase.parse(res.json()).source_finding_id, EvalCase.parse(res.json()).source]).toEqual([null, null]);
  });

  it('saves a case without a source when its finding is deleted while the case is being saved (AC-5)', async () => {
    const { agentId, findingId } = await insertFinding();
    const body = EvalCaseDraft.parse((await draft(findingId)).json());
    // The finding disappears after the save resolved it and before the row is written.
    await db().execute(sql`
      create function eval_draft_delete_source() returns trigger language plpgsql as $$
      begin
        delete from findings where id = new.source_finding_id;
        return new;
      end $$`);
    await db().execute(sql`
      create trigger eval_draft_delete_source before insert on eval_cases
      for each row execute function eval_draft_delete_source()`);
    try {
      const res = await create(agentId, saveBody(body, { name: 'Saved during a delete' }));

      // The case is still saved for the agent, without the vanished source.
      expect(res.statusCode, res.body).toBe(201);
      expect(EvalCase.parse(res.json()).source).toBeNull();
    } finally {
      await db().execute(sql`drop trigger eval_draft_delete_source on eval_cases`);
      await db().execute(sql`drop function eval_draft_delete_source()`);
    }
  });
});
