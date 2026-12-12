import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { PrBriefState } from '@devdigest/shared';
import { AppError } from '../src/platform/errors.js';
import { briefRoutes } from '../src/modules/brief/http/routes.js';
import { BRIEF_ERROR_MESSAGES, type BriefFailureCode, type StoredBrief } from '../src/modules/brief/application/ports.js';
import type { BriefScope, BriefState, GenerateBriefResult } from '../src/modules/brief/application/pr-brief.js';

/**
 * T6 route mapping without Docker (plan D10): each service result becomes its
 * status and API error envelope. The envelope handler mirrors the `AppError`
 * branch of `buildApp`'s error handler; `brief.it.test.ts` checks the real one.
 */

const PR_ID = '3f2b8c1e-7a4d-4e6b-9c1a-5d2e8f0a1b34';
const url = `/pulls/${PR_ID}/brief`;

const BRIEF: StoredBrief = {
  summary: 'Adds a retry to payment calls.',
  risks: { risks: [] },
  review_focus: [{ file: 'src/pay.ts', line: 12, reason: 'Retry loop.' }],
  intent: null,
  blast: null,
  history: { history: [] },
  inputs: { used: [{ input: 'description', cut: false }], missing: [{ input: 'intent', reason: 'not_generated' }] },
  head_sha: 'a'.repeat(40),
  generated_at: '2026-12-08T10:00:00.000Z',
  model: 'fixture-model',
  tokens_in: 1200,
  tokens_out: 300,
  cost_usd: 0.01,
};

const STATE: BriefState = { brief: BRIEF, out_of_date: false, generating: false };

interface Fakes {
  readBrief?: (scope: BriefScope) => Promise<BriefState | undefined>;
  generate?: (scope: BriefScope) => Promise<GenerateBriefResult>;
}

async function appWith(fakes: Fakes) {
  const scopes: BriefScope[] = [];
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler((err, _req, reply) => {
    if ((err as { validation?: unknown }).validation) {
      return reply.status(422).send({ error: { code: 'validation_error', message: 'Request validation failed' } });
    }
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    return reply.status(500).send({ error: { code: 'internal_error', message: 'Internal error' } });
  });
  await app.register(briefRoutes, {
    readBrief: async (scope) => {
      scopes.push(scope);
      return (fakes.readBrief ?? (async () => STATE))(scope);
    },
    generate: async (scope) => {
      scopes.push(scope);
      return (fakes.generate ?? (async () => ({ kind: 'generated', state: STATE })))(scope);
    },
    workspaceId: async () => 'ws-1',
  });
  return { app, scopes };
}

describe('PR brief routes', () => {
  it('GET answers 200 with the brief state for the request workspace and pull request', async () => {
    const { app, scopes } = await appWith({ readBrief: async () => ({ ...STATE, out_of_date: true }) });
    try {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, res.body).toBe(200);
      expect(PrBriefState.parse(res.json())).toEqual({ ...STATE, out_of_date: true });
      expect(scopes).toEqual([{ workspaceId: 'ws-1', prId: PR_ID }]);
    } finally {
      await app.close();
    }
  });

  it('GET answers 200 with no brief yet', async () => {
    const { app } = await appWith({ readBrief: async () => ({ brief: null, out_of_date: false, generating: true }) });
    try {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ brief: null, out_of_date: false, generating: true });
    } finally {
      await app.close();
    }
  });

  it('GET answers 404 not_found for an unknown pull request (AC-22)', async () => {
    const { app } = await appWith({ readBrief: async () => undefined });
    try {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'not_found' } });
    } finally {
      await app.close();
    }
  });

  it('GET and POST answer 422 for an id that is not a uuid and call no service', async () => {
    const { app, scopes } = await appWith({});
    try {
      expect((await app.inject({ method: 'GET', url: '/pulls/abc/brief' })).statusCode).toBe(422);
      expect((await app.inject({ method: 'POST', url: '/pulls/abc/brief' })).statusCode).toBe(422);
      expect(scopes).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('POST answers 200 with the new brief state (AC-4, AC-11)', async () => {
    const { app, scopes } = await appWith({});
    try {
      const res = await app.inject({ method: 'POST', url });
      expect(res.statusCode, res.body).toBe(200);
      expect(PrBriefState.parse(res.json())).toEqual(STATE);
      expect(scopes).toEqual([{ workspaceId: 'ws-1', prId: PR_ID }]);
    } finally {
      await app.close();
    }
  });

  it('POST answers 404 not_found for an unknown pull request (AC-22)', async () => {
    const { app } = await appWith({ generate: async () => ({ kind: 'not_found' }) });
    try {
      const res = await app.inject({ method: 'POST', url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'not_found' } });
    } finally {
      await app.close();
    }
  });

  it('POST answers 409 already_generating while a generation runs (AC-18)', async () => {
    const { app } = await appWith({ generate: async () => ({ kind: 'already_generating' }) });
    try {
      const res = await app.inject({ method: 'POST', url });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        error: { code: 'already_generating', message: BRIEF_ERROR_MESSAGES.already_generating },
      });
    } finally {
      await app.close();
    }
  });

  it.each([
    ['missing_api_key', 400],
    ['provider_error', 502],
    ['timeout', 504],
    ['invalid_output', 502],
    ['internal', 500],
  ] as [BriefFailureCode, number][])(
    'POST answers a %s failure with status %i and the fixed message (AC-20, AC-21)',
    async (code, status) => {
      const { app } = await appWith({
        generate: async () => ({ kind: 'failed', failure: { code, message: BRIEF_ERROR_MESSAGES[code] } }),
      });
      try {
        const res = await app.inject({ method: 'POST', url });
        expect(res.statusCode).toBe(status);
        expect(res.json()).toEqual({ error: { code, message: BRIEF_ERROR_MESSAGES[code] } });
      } finally {
        await app.close();
      }
    },
  );
});
