/**
 * The process cache of pull request ids, as seen in the requests of
 * `get_findings`. Expected values come from plan sections 3, 4.2 (step 2), 8 and
 * 9 (T1, T12): `repo` in any case and `pr` name one entry, kept for the life of
 * the factory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi, Scripted } from '../fake-api.js';
import { SECURITY_ID } from '../fixtures/agents.js';
import {
  ARGS,
  historyFake,
  PULLS,
  READ_AGENTS,
  READ_PULLS,
  READ_REPOS,
  READ_REVIEWS,
  READ_RUNS,
  READS,
  REPOS,
  requestsOf,
  reviewRow,
  runRow,
  runUuid,
  type History,
} from '../fixtures/history.js';
import { apiPulls, apiRepos, OTHER_REPO_ID, REPO_ID, RUN_ID } from '../fixtures/reads.js';
import { violations } from '../support/allowlist.js';
import { AGENT_NOT_FOUND } from '../support/failure-texts.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type Session } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';

const INVALID_REPO =
  'The repo value is not a repository name. Take owner/name from git remote -v in the project, then call the tool again.';
const REPO_NOT_FOUND = 'This repository is not in DevDigest. Add it in DevDigest Studio, then call the tool again.';
const PULL_NOT_FOUND =
  'DevDigest does not have this pull request. Find its number with gh pr list --repo owner/name. If the number is right, check the GitHub token in DevDigest Studio. Only the 50 most recently updated or already imported pull requests are visible.';
const RUN_NOT_IN_PULL = 'This run_id does not belong to the pull request. Call get_findings without run_id.';

/** The reads of a call whose pull request id is cached. */
const CACHED = [READ_RUNS, READ_REVIEWS];
const readsOf = (pullId: string) => [`GET /pulls/${pullId}/runs`, `GET /pulls/${pullId}/reviews`];
const pullRow = (id: string, number: number) => ({ ...apiPulls[0]!, id, number });

const NOT_FOUND: Scripted = { status: 404, json: { error: { code: 'not_found', message: 'no' } } };
const SERVER_ERROR: Scripted = { status: 500, json: { error: { code: 'internal', message: 'boom' } } };

/** Answers by the id in the path, with `otherwise` for every other id. */
function byId(answers: Readonly<Record<string, unknown>>, otherwise: Scripted): Scripted {
  return {
    handler: (req, res) => {
      const found = answers[req.url!.split('/')[2]!];
      res.writeHead(found === undefined ? (otherwise.status ?? 200) : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(found ?? otherwise.json));
    },
  };
}

// The same pull request under a new id, as after the repository was added again.
const NEW_PULL_ID = 'bbbbbbbb-9999-4bbb-8bbb-bbbbbbbbbbbb';
const NEW_RUN = runRow({ run_id: runUuid(9), blockers: 4 });
const NEW_REVIEW = reviewRow({ run_id: runUuid(9), summary: 'Read under the new id.' });

/** From now on only the new id has runs and reviews. As in the real API, other ids have no runs but a 404 for reviews. */
function moveToNewId(fake: FakeApi): FakeApi {
  return fake
    .on('GET /repos/:id/pulls', { json: [pullRow(NEW_PULL_ID, ARGS.pr)] })
    .on('GET /pulls/:id/runs', byId({ [NEW_PULL_ID]: [NEW_RUN] }, { json: [] }))
    .on('GET /pulls/:id/reviews', byId({ [NEW_PULL_ID]: [NEW_REVIEW] }, NOT_FOUND));
}

const fakes: FakeApi[] = [];
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

async function newFake(history: History = {}): Promise<FakeApi> {
  const fake = historyFake(history);
  fakes.push(await fake.start());
  return fake;
}

describe.each(ERAS)('the pull id cache of get_findings over the %s protocol', (era: Era) => {
  /** A call, with the requests that this call alone sent. */
  async function ask(fake: FakeApi, session: Session, args: Record<string, unknown> = {}) {
    const before = fake.requests.length;
    const result = await call(session, 'get_findings', { ...ARGS, ...args });
    return { result, requests: requestsOf(fake).slice(before) };
  }
  async function start(history: History = {}) {
    const fake = await newFake(history);
    const factory = createServerFactory({ apiUrl: fake.url });
    return { fake, factory, session: await connect(era, factory) };
  }
  /** A session in which the id of `ARGS` is already cached. */
  async function cached() {
    const started = await start();
    const first = await ask(started.fake, started.session);
    payloadOf(first.result);
    expect(first.requests).toEqual(READS);
    return started;
  }

  describe('a later call for the same pull request', () => {
    it.each([
      ['spelled the same', 'acme/payments-api', 'acme/payments-api'],
      ['spelled in another case', 'acme/payments-api', 'ACME/Payments-API'],
      ['first spelled in mixed case', 'AcMe/PaYmEnTs-ApI', 'acme/payments-api'],
    ])('%s reads neither the repositories nor the pull requests', async (_name, first, second) => {
      const { fake, session } = await start();
      const one = await ask(fake, session, { repo: first });
      const two = await ask(fake, session, { repo: second });
      expect(two.requests).toEqual(CACHED);
      expect(payloadOf(two.result)).toStrictEqual(payloadOf(one.result));
    });

    it('still checks the agent', async () => {
      const { fake, session } = await cached();
      const known = await ask(fake, session, { agent: SECURITY_ID });
      payloadOf(known.result);
      expect(known.requests).toEqual([READ_AGENTS, ...CACHED]);

      const unknown = await ask(fake, session, { agent: '99999999-9999-4999-8999-999999999999' });
      expect(singleText(unknown.result)).toBe(AGENT_NOT_FOUND);
      expect(unknown.requests).toEqual([READ_AGENTS]);
    });

    it('uses the id also when the first call found no review', async () => {
      const { fake, session } = await start({ runs: [], reviews: [] });
      expect((await ask(fake, session)).requests).toEqual(READS);
      const two = await ask(fake, session);
      expect(two.result.isError).toBe(true);
      expect(two.requests).toEqual(CACHED);
    });

    it('uses it in every server of one factory, and not after a restart', async () => {
      const { fake, factory } = await cached();
      const sameFactory = await ask(fake, await connect(era, factory));
      expect(sameFactory.requests).toEqual(CACHED);

      const restarted = await connect(era, createServerFactory({ apiUrl: fake.url }));
      expect((await ask(fake, restarted)).requests).toEqual(READS);
    });
  });

  describe('another pull request or repository', () => {
    it('resolves another number of the same repository, and keeps both', async () => {
      const { fake, session } = await cached();
      const other = PULLS[0]!.id;
      expect((await ask(fake, session, { pr: 48 })).requests).toEqual([READ_REPOS, READ_PULLS, ...readsOf(other)]);
      expect((await ask(fake, session)).requests).toEqual(CACHED);
      expect((await ask(fake, session, { pr: 48 })).requests).toEqual(readsOf(other));
    });

    it('resolves the same number of another repository, and keeps both', async () => {
      const webPull = 'bbbbbbbb-0007-4bbb-8bbb-bbbbbbbbbbbb';
      const { fake, session } = await cached();
      fake.on('GET /repos/:id/pulls', byId({ [OTHER_REPO_ID]: [pullRow(webPull, ARGS.pr)] }, { json: PULLS }));
      expect((await ask(fake, session, { repo: 'acme/web' })).requests).toEqual([
        READ_REPOS, `GET /repos/${OTHER_REPO_ID}/pulls`, ...readsOf(webPull),
      ]);
      expect((await ask(fake, session)).requests).toEqual(CACHED);
      expect((await ask(fake, session, { repo: 'acme/web' })).requests).toEqual(readsOf(webPull));
    });

    it('does not mistake a name and a number that only read alike when joined', async () => {
      const [app, app1] = ['bbbbbbbb-0012-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-0002-4bbb-8bbb-bbbbbbbbbbbb'];
      const { fake, session } = await start();
      fake
        .on('GET /repos', {
          json: [{ ...apiRepos[0]!, name: 'app' }, { ...apiRepos[1]!, name: 'app1' }],
        })
        .on('GET /repos/:id/pulls', byId({ [REPO_ID]: [pullRow(app, 12)], [OTHER_REPO_ID]: [pullRow(app1, 2)] }, NOT_FOUND));
      expect((await ask(fake, session, { repo: 'acme/app', pr: 12 })).requests.slice(2)).toEqual(readsOf(app));
      expect((await ask(fake, session, { repo: 'acme/app1', pr: 2 })).requests).toEqual([
        READ_REPOS, `GET /repos/${OTHER_REPO_ID}/pulls`, ...readsOf(app1),
      ]);
    });
  });

  describe('a resolution that failed', () => {
    const twin = { ...apiRepos[0]!, id: 'aaaaaaaa-0009-4aaa-8aaa-aaaaaaaaaaaa', owner: 'Acme' };
    it.each<[string, string, Scripted, Scripted]>([
      ['the repository was missing', 'GET /repos', { json: [] }, { json: REPOS }],
      ['the name was ambiguous', 'GET /repos', { json: [...REPOS, twin] }, { json: REPOS }],
      ['the repository list failed', 'GET /repos', SERVER_ERROR, { json: REPOS }],
      ['the number was not listed', 'GET /repos/:id/pulls', { json: [] }, { json: PULLS }],
      ['the pull request list failed', 'GET /repos/:id/pulls', SERVER_ERROR, { json: PULLS }],
    ])('is not cached when %s, and the next success is', async (_name, route, broken, repaired) => {
      const { fake, session } = await start();
      fake.on(route, broken);
      expect((await ask(fake, session)).result.isError).toBe(true);
      fake.on(route, repaired);
      const two = await ask(fake, session);
      payloadOf(two.result);
      expect(two.requests).toEqual(READS);
      expect((await ask(fake, session)).requests).toEqual(CACHED);
    });
  });

  describe('a cached id that DevDigest no longer has', () => {
    it.each([
      ['reviews', 'GET /pulls/:id/reviews', [...CACHED]],
      ['runs', 'GET /pulls/:id/runs', [READ_RUNS]],
    ])('is resolved once more after a 404 on the %s, and the new id is kept', async (_name, route, stale) => {
      const { fake, session } = await cached();
      moveToNewId(fake);
      if (route === 'GET /pulls/:id/runs') {
        fake.on(route, byId({ [NEW_PULL_ID]: [NEW_RUN] }, NOT_FOUND));
      }
      const two = await ask(fake, session);
      expect(payloadOf(two.result)).toMatchObject({
        run_id: runUuid(9), blockers: 4, summary: 'Read under the new id.',
      });
      expect(two.requests).toEqual([...stale, READ_REPOS, READ_PULLS, ...readsOf(NEW_PULL_ID)]);
      expect(violations('get_findings', 2, fake.requests)).toEqual([]);

      const three = await ask(fake, session);
      expect(payloadOf(three.result)).toMatchObject({ run_id: runUuid(9) });
      expect(three.requests).toEqual(readsOf(NEW_PULL_ID));
    });

    it('is resolved only once: a second 404 is a missing pull request', async () => {
      const { fake, session } = await cached();
      moveToNewId(fake).on('GET /pulls/:id/reviews', NOT_FOUND);
      const two = await ask(fake, session);
      expect(two.result.isError).toBe(true);
      expect(two.result).not.toHaveProperty('structuredContent');
      expect(singleText(two.result)).toBe(PULL_NOT_FOUND);
      expect(two.requests).toEqual([...CACHED, READ_REPOS, READ_PULLS, ...readsOf(NEW_PULL_ID)]);
      expect(violations('get_findings', 2, fake.requests)).toEqual([]);
    });

    it.each<[string, string, Scripted, string, string[]]>([
      ['the number', 'GET /repos/:id/pulls', { json: [] }, PULL_NOT_FOUND, [READ_REPOS, READ_PULLS]],
      ['the repository', 'GET /repos', { json: [] }, REPO_NOT_FOUND, [READ_REPOS]],
    ])('is dropped when %s is gone as well', async (_name, route, gone, text, again) => {
      const { fake, session } = await cached();
      fake.on('GET /pulls/:id/reviews', NOT_FOUND).on(route, gone);
      const two = await ask(fake, session);
      expect(two.result.isError).toBe(true);
      expect(singleText(two.result)).toBe(text);
      expect(two.requests).toEqual([...CACHED, ...again]);

      fake
        .on('GET /repos', { json: REPOS })
        .on('GET /repos/:id/pulls', { json: PULLS })
        .on('GET /pulls/:id/reviews', { json: [reviewRow()] });
      const three = await ask(fake, session);
      expect(payloadOf(three.result)).toMatchObject({ run_id: RUN_ID });
      expect(three.requests).toEqual(READS);
    });

    it('is not retried when the id has just been resolved', async () => {
      const { fake, session } = await start();
      fake.on('GET /pulls/:id/reviews', NOT_FOUND);
      const one = await ask(fake, session);
      expect(singleText(one.result)).toBe(PULL_NOT_FOUND);
      expect(one.requests).toEqual(READS);
    });
  });

  describe('another outcome with a cached id', () => {
    it('keeps the id after a server error', async () => {
      const { fake, session } = await cached();
      fake.on('GET /pulls/:id/reviews', SERVER_ERROR);
      const two = await ask(fake, session);
      expect(two.result.isError).toBe(true);
      expect(two.requests).toEqual(CACHED);
      fake.on('GET /pulls/:id/reviews', { json: [reviewRow()] });
      expect((await ask(fake, session)).requests).toEqual(CACHED);
    });

    it('does not resolve again when there is nothing to show', async () => {
      const { fake, session } = await cached();
      fake.on('GET /pulls/:id/reviews', { json: [] });
      const two = await ask(fake, session);
      expect(two.result.isError).toBe(true);
      expect(two.requests).toEqual(CACHED);
    });

    it.each([
      ['a run_id of a wrong format', { run_id: 'latest' }, RUN_NOT_IN_PULL],
      ['an agent of a wrong format', { agent: 'Security Reviewer' }, AGENT_NOT_FOUND],
      ['a repo with a leading space', { repo: ' acme/payments-api' }, INVALID_REPO],
    ])('refuses %s before any request, as without a cache', async (_name, args, text) => {
      const { fake, session } = await cached();
      const two = await ask(fake, session, args);
      expect(singleText(two.result)).toBe(text);
      expect(two.requests).toEqual([]);
    });
  });
});
