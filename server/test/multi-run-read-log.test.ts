import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { createReadMultiRun, type ReadLog, type StoredMultiRun } from '../src/modules/reviews/application/multi-run.js';
import { multiRunRoutes } from '../src/modules/reviews/http/multi-run-routes.js';

/**
 * The multi-run read reports a saved finding it had to leave out through a
 * logger handed down from the route to the store's `load`. These tests pin
 * that hand-off: the store's own `warn` call is pinned in multi-run.it.test.ts.
 */
const WORKSPACE = 'ws-1';
const MULTI_RUN_ID = '3f2b8c1e-7a4d-4e6b-9c1a-5d2e8f0a1b34';

const stored = (): StoredMultiRun<{ title: string }> => ({
  id: MULTI_RUN_ID,
  pr_id: '9a1c2d3e-4b5f-4a6b-8c7d-0e1f2a3b4c5d',
  pr_number: 481,
  pr_title: 'Add rate limiting',
  ran_at: new Date('2026-01-01T00:00:00Z'),
  runs: [],
});

function stubLog(): ReadLog & { warn: ReturnType<typeof vi.fn> } {
  return { warn: vi.fn() };
}

describe('createReadMultiRun log hand-off', () => {
  it('passes the logger it was given on to the load port, with the workspace and the multi-run id', async () => {
    const load = vi.fn(async () => stored());
    const log = stubLog();

    await createReadMultiRun({ load })(WORKSPACE, MULTI_RUN_ID, log);

    // The store can only warn about a bad finding when the use case hands it the same logger.
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(WORKSPACE, MULTI_RUN_ID, log);
  });

  it('loads without a logger when the caller gives none', async () => {
    const load = vi.fn(async () => stored());

    await createReadMultiRun({ load })(WORKSPACE, MULTI_RUN_ID);

    // The logger is optional: the load port is still called, with no logger.
    expect(load).toHaveBeenCalledWith(WORKSPACE, MULTI_RUN_ID, undefined);
  });

  it('answers undefined without loading when the id is not a UUID', async () => {
    const load = vi.fn(async () => stored());

    const view = await createReadMultiRun({ load })(WORKSPACE, 'not-a-uuid', stubLog());

    // A malformed id is not found, and Postgres is never asked to compare it with a uuid column.
    expect(view).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('answers undefined when the multi-run is absent', async () => {
    const view = await createReadMultiRun({ load: async () => undefined })(WORKSPACE, MULTI_RUN_ID, stubLog());

    // An absent multi-run is not found.
    expect(view).toBeUndefined();
  });
});

describe('GET /multi-agent-runs/:id log hand-off', () => {
  it('hands the request logger to the read, so a warning from the store reaches the server log', async () => {
    const lines: Record<string, unknown>[] = [];
    const stream = { write: (line: string) => void lines.push(JSON.parse(line)) };
    const app = Fastify({ logger: { level: 'info', stream } });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    // The real use case with a stub load that warns the way the store does.
    const read = createReadMultiRun({
      load: async (_workspaceId, id, log) => {
        log?.warn({ multiRunId: id, findingId: 'f-1', issues: ['category: Invalid option'] }, 'multi-run read left out a finding outside the contract');
        return stored();
      },
    });
    await app.register(multiRunRoutes, {
      workspaceId: async () => WORKSPACE,
      read,
      launch: async () => ({ kind: 'agent_not_found' }),
      latest: async () => ({ kind: 'none' }),
    });
    try {
      const res = await app.inject(`/multi-agent-runs/${MULTI_RUN_ID}`);
      // The read itself still succeeds.
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
    }

    const warnings = lines.filter((line) => line.msg === 'multi-run read left out a finding outside the contract');
    // The warning reaches the server log once, as a warning, with the ids that locate the bad finding.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 40, multiRunId: MULTI_RUN_ID, findingId: 'f-1' });
  });
});
