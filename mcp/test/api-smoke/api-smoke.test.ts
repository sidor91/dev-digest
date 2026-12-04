import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { cleanupAll } from '../support/stdio.js';
import { connect } from './connect.js';
import { admit } from './guard.js';
import {
  endsAKeylessRunAsFailed,
  explainsUnknownValues,
  givesNoConventions,
  givesTheSeededReview,
  listsTheSeededAgents,
  RUN_TIMEOUT_MS,
  saysBlastRadiusIsNotImplemented,
  type Smoke,
} from './scenarios.js';

// The built command over stdio against a real, seeded DevDigest API without any
// key. Only `npm run test:api` enables it, and the guard admits only CI.
const enabled = process.env.DEVDIGEST_API_SMOKE === '1';

describe.skipIf(!enabled)('API smoke over a seeded DevDigest API', { timeout: 60_000 }, () => {
  let client: Client | undefined;
  let smoke: Smoke;

  beforeAll(async () => {
    // First, so that a refusal comes before any server or request.
    const apiUrl = await admit(process.env);
    ({ client, smoke } = await connect(apiUrl));
  }, 30_000);

  afterAll(async () => {
    await client?.close();
    cleanupAll();
  });

  it('lists the seeded agents with the six documented fields', () => listsTheSeededAgents(smoke));
  it('gives the seeded review of pull request 482', () => givesTheSeededReview(smoke));
  it('gives no conventions and says what to do', () => givesNoConventions(smoke));
  it('answers get_blast_radius as not implemented', () => saysBlastRadiusIsNotImplemented(smoke));
  it('explains an unknown repository, pull request, agent and run', () => explainsUnknownValues(smoke));
  // Last: it adds a run.
  it('ends a run without keys as failed, and lists exactly that run', () => endsAKeylessRunAsFailed(smoke), RUN_TIMEOUT_MS);
});
