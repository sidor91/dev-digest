import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockSecretsProvider } from '../src/adapters/mocks.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import type { BriefFactScope, BriefPull } from '../src/modules/brief/application/ports.js';
import { readBriefDocuments } from '../src/modules/brief/infrastructure/documents.js';
import { classifyFile } from '../src/modules/reviews/domain/smart-diff/index.js';
import { loadPullRevision } from '../src/modules/reviews/repository/pull.repo.js';
import { createPullFactReader } from '../src/modules/brief/infrastructure/pull-facts.js';
import { createBlastRadiusReader } from '../src/modules/blast/composition.js';
import { UsedByStore } from '../src/modules/project-context/infrastructure/used-by-store.js';
import { createProjectContextReader } from '../src/modules/reviews/infrastructure/project-context-reader.js';
import { latestReviewFindings } from '../src/modules/reviews/infrastructure/latest-review.js';
import type { BlastResult, IndexState, RepoIntel } from '../src/modules/repo-intel/types.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T5 fact readers over real Postgres (AC-25, AC-28 sources; plan D3, D4, D8,
 * D12): the pull request's own facts from its stored revision, the findings
 * of its latest review, the attached project documents read at the head, and
 * the blast radius reader the blast route also uses.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A patch line no fact may carry: only hunk header numbers leave the stored patch (AC-24). */
const PATCH_MARKER = 'PATCH-BODY-MARKER';

/** The sources `composition.ts` injects into the pull fact reader. */
const pullFactSources = (db: Db) => ({
  loadRevision: (workspaceId: string, prId: string) => loadPullRevision(db, workspaceId, prId),
  classifyFile,
});

/** Counts characters, so the reader does not depend on the real tokenizer. */
const tokenizer = { count: (text: string) => text.length };

suite('PR brief fact readers', () => {
  let pg: PgFixture;
  let cloneDir: string;
  let gitClient: SimpleGitClient;
  let headSha: string;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let repoId: string;
  let noCloneRepoId: string;
  let number = 0;

  const insertPull = async (values: Partial<typeof t.pullRequests.$inferInsert> = {}, repo = repoId) => {
    const [pr] = await pg.handle.db
      .insert(t.pullRequests)
      .values({
        workspaceId,
        repoId: repo,
        number: ++number,
        title: 'Retry payment calls',
        author: 'dev',
        branch: 'feature/retry',
        base: 'main',
        headSha: 'h'.repeat(40),
        baseSha: 'b'.repeat(40),
        ...values,
      })
      .returning();
    return pr!;
  };

  const scopeFor = (pr: typeof t.pullRequests.$inferSelect, owner = 'fixture', name = 'docs-repo'): BriefFactScope => {
    const pull: BriefPull = { id: pr.id, repoId: pr.repoId, owner, name, number: pr.number, headSha: pr.headSha };
    return { workspaceId, pull };
  };

  beforeAll(async () => {
    pg = await startPg();
    const db = pg.handle.db;
    const workspace = async (name: string) => (await db.insert(t.workspaces).values({ name }).returning())[0]!.id;
    // The seeded default workspace, so the blast route resolves to the same one.
    ({ workspaceId } = await seed(db));
    otherWorkspaceId = await workspace('other');

    cloneDir = await mkdtemp(join(tmpdir(), 'brief-facts-'));
    gitClient = new SimpleGitClient(cloneDir);
    const clone = gitClient.clonePathFor({ owner: 'fixture', name: 'docs-repo' });
    await mkdir(clone, { recursive: true });
    git(clone, 'init', '-q');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'user.name', 'Brief facts test');
    for (const path of ['docs/direct.md', 'docs/shared.md', 'docs/skill.md', 'docs/upper.md', 'docs/disabled-skill.md', 'docs/disabled-link.md']) {
      await mkdir(dirname(join(clone, path)), { recursive: true });
      await writeFile(join(clone, path), `# ${path} at head\n`);
    }
    git(clone, 'add', '--', '.');
    git(clone, 'commit', '-q', '-m', 'Fixture');
    headSha = git(clone, 'rev-parse', 'HEAD');

    const [repo, noClone] = await db
      .insert(t.repos)
      .values([
        { workspaceId, owner: 'fixture', name: 'docs-repo', fullName: 'fixture/docs-repo' },
        { workspaceId, owner: 'fixture', name: 'no-clone', fullName: 'fixture/no-clone' },
      ])
      .returning();
    repoId = repo!.id;
    noCloneRepoId = noClone!.id;
  });

  afterAll(async () => {
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  describe('pull request facts', () => {
    it('reads title, body, linked issue and changed files with role and line ranges, never patch text (AC-24, D3)', async () => {
      const pr = await insertPull({
        body: 'Adds a retry.',
        linkedIssueNumber: 41,
        detailHeadSha: 'h'.repeat(40),
        detailBaseSha: 'b'.repeat(40),
      });
      await pg.handle.db.insert(t.prFiles).values([
        {
          prId: pr.id,
          path: 'src/pay.ts',
          additions: 6,
          deletions: 1,
          patch: `@@ -10,2 +10,6 @@ export function pay() {\n+${PATCH_MARKER}\n@@ -40 +44,0 @@\n-gone\n@@ -50 +50 @@\n+x`,
        },
        { prId: pr.id, path: 'test/pay.test.ts', additions: 3, deletions: 0, patch: `@@ -0,0 +1,3 @@\n+${PATCH_MARKER}` },
        { prId: pr.id, path: 'README.md', additions: 2, deletions: 0, patch: null },
      ]);

      const fact = await createPullFactReader(pullFactSources(pg.handle.db))(scopeFor(pr));

      expect(fact).toEqual({
        title: 'Retry payment calls',
        body: 'Adds a retry.',
        linkedIssueNumber: 41,
        matchingDiff: true,
        changedFiles: [
          { path: 'README.md', additions: 2, deletions: 0, role: 'docs', ranges: [] },
          {
            path: 'src/pay.ts',
            additions: 6,
            deletions: 1,
            role: 'core',
            ranges: [
              { start: 10, end: 15 },
              { start: 50, end: 50 },
            ],
          },
          { path: 'test/pay.test.ts', additions: 3, deletions: 0, role: 'tests', ranges: [{ start: 1, end: 3 }] },
        ],
      });
      expect(JSON.stringify(fact)).not.toContain(PATCH_MARKER);
    });

    it('reads a pull request without a body or linked issue as null for both', async () => {
      const pr = await insertPull({ body: null, linkedIssueNumber: null });

      const fact = await createPullFactReader(pullFactSources(pg.handle.db))(scopeFor(pr));

      expect(fact).toMatchObject({ body: null, linkedIssueNumber: null, matchingDiff: true, changedFiles: [] });
    });

    it('reports a stored diff of another head as not matching, with no changed files (D8)', async () => {
      const pr = await insertPull({ detailHeadSha: 'o'.repeat(40), detailBaseSha: 'b'.repeat(40) });
      await pg.handle.db.insert(t.prFiles).values({ prId: pr.id, path: 'src/old.ts', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+x' });

      const fact = await createPullFactReader(pullFactSources(pg.handle.db))(scopeFor(pr));

      expect(fact).toMatchObject({ matchingDiff: false, changedFiles: [] });
    });

    it('reads nothing for a pull request of another workspace or one that is gone', async () => {
      const pr = await insertPull();
      const reader = createPullFactReader(pullFactSources(pg.handle.db));

      expect(await reader({ ...scopeFor(pr), workspaceId: otherWorkspaceId })).toBeUndefined();
      expect(
        await reader({ ...scopeFor(pr), pull: { ...scopeFor(pr).pull, id: '00000000-0000-4000-8000-000000000000' } }),
      ).toBeUndefined();
    });
  });

  describe('latest review findings (D12)', () => {
    const insertReview = async (prId: string, kind: 'review' | 'summary', createdAt: string, ws = workspaceId) => {
      const [review] = await pg.handle.db
        .insert(t.reviews)
        .values({ workspaceId: ws, prId, kind, createdAt: new Date(createdAt) })
        .returning();
      return review!.id;
    };
    const finding = (reviewId: string, file: string, startLine: number, severity: string, title: string) => ({
      reviewId,
      file,
      startLine,
      endLine: startLine,
      severity,
      category: 'bug',
      title,
      rationale: 'Because.',
      confidence: 0.9,
    });

    it('returns null when the pull request has no review of kind review', async () => {
      const pr = await insertPull();
      await insertReview(pr.id, 'summary', '2026-12-08T10:00:00Z');

      expect(await latestReviewFindings(pg.handle.db, workspaceId, pr.id)).toBeNull();
    });

    it('returns an empty list for a latest review without findings', async () => {
      const pr = await insertPull();
      const older = await insertReview(pr.id, 'review', '2026-12-08T09:00:00Z');
      await pg.handle.db.insert(t.findings).values(finding(older, 'src/a.ts', 3, 'WARNING', 'Old finding'));
      await insertReview(pr.id, 'review', '2026-12-08T10:00:00Z');

      expect(await latestReviewFindings(pg.handle.db, workspaceId, pr.id)).toEqual([]);
    });

    it('picks the newest review of kind review, ignoring newer summaries, most severe findings first', async () => {
      const pr = await insertPull();
      const older = await insertReview(pr.id, 'review', '2026-12-08T09:00:00Z');
      const latest = await insertReview(pr.id, 'review', '2026-12-08T10:00:00Z');
      await insertReview(pr.id, 'summary', '2026-12-08T11:00:00Z');
      await pg.handle.db.insert(t.findings).values([
        finding(older, 'src/old.ts', 1, 'CRITICAL', 'Older review'),
        finding(latest, 'src/b.ts', 9, 'SUGGESTION', 'Rename b'),
        finding(latest, 'src/a.ts', 12, 'WARNING', 'Check a'),
        finding(latest, 'src/z.ts', 4, 'CRITICAL', 'Fix z'),
        finding(latest, 'src/a.ts', 3, 'WARNING', 'Earlier in a'),
      ]);

      expect(await latestReviewFindings(pg.handle.db, workspaceId, pr.id)).toEqual([
        { file: 'src/z.ts', line: 4, severity: 'CRITICAL', title: 'Fix z' },
        { file: 'src/a.ts', line: 3, severity: 'WARNING', title: 'Earlier in a' },
        { file: 'src/a.ts', line: 12, severity: 'WARNING', title: 'Check a' },
        { file: 'src/b.ts', line: 9, severity: 'SUGGESTION', title: 'Rename b' },
      ]);
    });

    it('leaves out findings dismissed in the latest review', async () => {
      const pr = await insertPull();
      const latest = await insertReview(pr.id, 'review', '2026-12-08T10:00:00Z');
      await pg.handle.db.insert(t.findings).values([
        finding(latest, 'src/a.ts', 5, 'CRITICAL', 'Kept'),
        { ...finding(latest, 'src/b.ts', 7, 'CRITICAL', 'Dismissed'), dismissedAt: new Date('2026-12-08T10:30:00Z') },
        { ...finding(latest, 'src/c.ts', 9, 'WARNING', 'Accepted'), acceptedAt: new Date('2026-12-08T10:30:00Z') },
      ]);

      expect(await latestReviewFindings(pg.handle.db, workspaceId, pr.id)).toEqual([
        { file: 'src/a.ts', line: 5, severity: 'CRITICAL', title: 'Kept' },
        { file: 'src/c.ts', line: 9, severity: 'WARNING', title: 'Accepted' },
      ]);
    });

    it('does not read reviews of a pull request in another workspace', async () => {
      const pr = await insertPull();
      const review = await insertReview(pr.id, 'review', '2026-12-08T10:00:00Z');
      await pg.handle.db.insert(t.findings).values(finding(review, 'src/a.ts', 1, 'WARNING', 'A'));

      expect(await latestReviewFindings(pg.handle.db, otherWorkspaceId, pr.id)).toBeNull();
    });
  });

  describe('attached project documents (AC-25)', () => {
    it('lists each document of the repository once, from agents directly and through enabled links to enabled skills, read at the head', async () => {
      const db = pg.handle.db;
      const doc = (path: string, repo = repoId) => ({ repo_id: repo, path });
      const agent = async (name: string, contextAttachments: { repo_id: string; path: string }[]) =>
        (
          await db
            .insert(t.agents)
            .values({ workspaceId, name, provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'Review.', contextAttachments })
            .returning()
        )[0]!;
      const skill = async (name: string, contextAttachments: { repo_id: string; path: string }[], enabled = true) =>
        (
          await db
            .insert(t.skills)
            .values({ workspaceId, name, description: name, type: 'custom', source: 'manual', body: name, enabled, contextAttachments })
            .returning()
        )[0]!;

      const first = await agent('First', [
        doc('docs/shared.md'),
        doc('docs/direct.md'),
        // A row written outside the API may name the repository in upper case.
        doc('docs/upper.md', repoId.toUpperCase()),
        doc('docs/other-repo.md', noCloneRepoId),
      ]);
      const second = await agent('Second', [doc('docs/shared.md')]);
      const enabledSkill = await skill('Enabled', [doc('docs/skill.md'), doc('docs/shared.md')]);
      const disabledSkill = await skill('Disabled', [doc('docs/disabled-skill.md')], false);
      const disabledLink = await skill('Disabled link', [doc('docs/disabled-link.md')]);
      await db.insert(t.agentSkills).values([
        { agentId: first.id, skillId: enabledSkill.id, order: 0 },
        { agentId: second.id, skillId: disabledSkill.id, order: 0 },
        { agentId: second.id, skillId: disabledLink.id, order: 1, enabled: false },
      ]);
      // An agent of another workspace attaching the same repository is not read.
      await db.insert(t.agents).values({
        workspaceId: otherWorkspaceId,
        name: 'Foreign',
        provider: 'openai',
        model: 'gpt-4o-mini',
        systemPrompt: 'Review.',
        contextAttachments: [doc('docs/foreign.md')],
      });
      const pr = await insertPull({ headSha });
      const reads: { paths: string[]; headSha: string | null; pullNumber: number }[] = [];
      const projectReader = createProjectContextReader(gitClient, tokenizer);

      const documents = await readBriefDocuments(
        {
          usedBy: (ws, repo) => new UsedByStore(db).usedBy(ws, repo),
          read: (input) => {
            reads.push({ paths: input.paths, headSha: input.headSha, pullNumber: input.pullNumber });
            return projectReader(input);
          },
        },
        scopeFor(pr),
      );

      expect(documents).toEqual([
        { path: 'docs/direct.md', text: '# docs/direct.md at head\n' },
        { path: 'docs/shared.md', text: '# docs/shared.md at head\n' },
        { path: 'docs/skill.md', text: '# docs/skill.md at head\n' },
        { path: 'docs/upper.md', text: '# docs/upper.md at head\n' },
      ]);
      expect(reads).toEqual([
        {
          paths: ['docs/direct.md', 'docs/shared.md', 'docs/skill.md', 'docs/upper.md'],
          headSha,
          pullNumber: pr.number,
        },
      ]);
    });

    it('maps a document that cannot be read without a local copy to no text (unavailable)', async () => {
      const db = pg.handle.db;
      await db.insert(t.agents).values({
        workspaceId,
        name: 'No clone',
        provider: 'openai',
        model: 'gpt-4o-mini',
        systemPrompt: 'Review.',
        contextAttachments: [{ repo_id: noCloneRepoId, path: 'docs/guide.md' }],
      });
      const pr = await insertPull({}, noCloneRepoId);

      const documents = await readBriefDocuments(
        {
          usedBy: (ws, repo) => new UsedByStore(db).usedBy(ws, repo),
          read: createProjectContextReader(gitClient, tokenizer),
        },
        scopeFor(pr, 'fixture', 'no-clone'),
      );

      expect(documents).toEqual([
        { path: 'docs/guide.md', text: null },
        { path: 'docs/other-repo.md', text: null },
      ]);
    });

    it('reads no document and calls no reader when nothing is attached', async () => {
      const db = pg.handle.db;
      const [repo] = await db
        .insert(t.repos)
        .values({ workspaceId, owner: 'fixture', name: 'unattached', fullName: 'fixture/unattached' })
        .returning();
      const pr = await insertPull({}, repo!.id);
      let calls = 0;

      const documents = await readBriefDocuments(
        {
          usedBy: (ws, id) => new UsedByStore(db).usedBy(ws, id),
          read: async () => {
            calls += 1;
            return new Map();
          },
        },
        scopeFor(pr, 'fixture', 'unattached'),
      );

      expect(documents).toEqual([]);
      expect(calls).toBe(0);
    });
  });

  describe('blast radius reader', () => {
    it('serves the same blast radius as the blast route', async () => {
      const db = pg.handle.db;
      const pr = await insertPull({ detailHeadSha: 'h'.repeat(40), detailBaseSha: 'b'.repeat(40) });
      await db.insert(t.prFiles).values({ prId: pr.id, path: 'src/rate.ts', additions: 4, deletions: 2 });
      const answer: BlastResult = {
        changedSymbols: [{ file: 'src/rate.ts', name: 'rateLimit', kind: 'function' }],
        callers: [{ file: 'src/routes/public.ts', symbol: 'publicRouter', viaSymbol: 'rateLimit', line: 23, rank: 0.5 }],
        impactedEndpoints: ['GET /public'],
        factsByFile: { 'src/routes/public.ts': { endpoints: ['GET /public'], crons: [] } },
        degraded: false,
      };
      const calls: string[][] = [];
      const repoIntel = {
        async getBlastRadius(_repoId: string, changedFiles: string[]) {
          calls.push(changedFiles);
          return answer;
        },
        async getIndexState(id: string): Promise<IndexState> {
          return {
            repoId: id, status: 'full', filesIndexed: 2, filesSkipped: 0, durationMs: 1,
            lastIndexedSha: 'h'.repeat(40), indexerVersion: 1, updatedAt: new Date('2026-01-01T00:00:00Z'),
          };
        },
      } as unknown as RepoIntel;
      const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
      const app = await buildApp({ config, db, overrides: { secrets: new MockSecretsProvider(), repoIntel } });
      try {
        const read = await createBlastRadiusReader(app.container)(workspaceId, pr.id);
        const route = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });

        expect(read?.radius).toMatchObject({ summary: '1 symbol · 1 caller · 1 endpoint · 0 crons', degraded: false });
        expect(read?.radius).toEqual(route.json());
        expect(calls).toEqual([['src/rate.ts'], ['src/rate.ts']]);
        expect(await createBlastRadiusReader(app.container)(otherWorkspaceId, pr.id)).toBeUndefined();
      } finally {
        await app.close();
      }
    });
  });
});
