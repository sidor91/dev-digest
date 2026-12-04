/**
 * What `runAgentOnPull` does with a run that it has started and that does not end
 * with a review, with stub ports and a clock that the test drives. Expected
 * values come from plan section 6 (E11, E12, E14, E18) and requirement R13: no
 * failure after the POST may lead the caller to pay for a second run.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import {
  askOnce,
  expectFailure,
  NEW_RUN,
  NEXT_RUN,
  newProcess,
  type PortName,
  type Script,
  type Settled,
} from '../support/review-run-stubs.js';

const postsOf = (names: readonly PortName[]) => names.filter((name) => name === 'startReview');

describe('runAgentOnPull on how its run ended', () => {
  it.each<[string, Script, FailureKind]>([
    ['failed', { runs: ['running', 'failed'] }, 'run_failed'],
    ['was cancelled', { runs: ['running', 'cancelled'] }, 'run_cancelled'],
    ['is done without its review', { runs: ['running', 'done'], reviews: ['none'] }, 'review_deleted'],
    ['is no longer listed', { runs: ['running', 'gone'] }, 'review_deleted'],
    ['failed after a failed poll', { runs: [new Failure('server_error'), 'failed'] }, 'run_failed'],
  ])('reports a run that %s as that', async (_name, script, kind) => {
    const { error, names } = await askOnce(script);
    expectFailure(error, kind);
    expect(postsOf(names)).toHaveLength(1);
  });
});

/** Every failure of a read after the POST that polling does not tolerate. */
const FATAL: [string, Error][] = [
  ['incompatible', new Failure('incompatible')],
  ['forbidden_host', new Failure('forbidden_host')],
  ['pull_not_found', new Failure('pull_not_found')],
  ['internal', new Failure('internal')],
  ['a plain Error', new Error('SECRET-message-of-a-port')],
  ['a TypeError', new TypeError('SECRET-message-of-a-port')],
];

const SOURCES: [string, (error: Error) => Script][] = [
  ['the runs', (error) => ({ runs: ['running', error] })],
  ['the reviews of the done run', (error) => ({ runs: ['running', 'done'], reviews: [error] })],
];

const CASES = SOURCES.flatMap(([source, script]) =>
  FATAL.map(([name, error]) => [name, source, script(error)] as const),
);

/** The status is unknown, for the run `runId`, after one POST and nothing but its polls. */
function expectStatusUnknownAfterPost({ error, names }: Settled, runId: string): void {
  expectFailure(error, 'status_unknown', { runId });
  expect((error as Failure).details?.beforeStart).toBeFalsy();
  expect(postsOf(names)).toHaveLength(1);
  // No repositories, pull list or pull request: the id is not resolved again.
  for (const name of names.slice(names.indexOf('startReview') + 1)) {
    expect(['listRuns', 'listReviews']).toContain(name);
  }
}

describe('runAgentOnPull when reading its run fails', () => {
  it.each(CASES)('turns %s from %s into an unknown status with the run id', async (_name, _source, script) => {
    const outcome = await askOnce(script);
    expectStatusUnknownAfterPost(outcome, NEW_RUN);
    expect(outcome.at).toBeLessThanOrEqual(110_000);
  });

  // The cached id is the case in which `pull_not_found` could start the resolution again.
  it.each(CASES)(
    'with a cached id turns %s from %s into the same, and resolves nothing again',
    async (_name, _source, script) => {
      const stub = newProcess();
      expect((await stub.ask()).value).toMatchObject({ status: 'done', runId: NEW_RUN });

      // The stubs read the script at each call, so only the second call meets the failure.
      Object.assign(stub.script, script);
      const second = await stub.ask();
      expectStatusUnknownAfterPost(second, NEXT_RUN);
      expect(second.names.slice(0, 3)).toEqual(['listAgents', 'getPull', 'startReview']);
    },
  );
});
