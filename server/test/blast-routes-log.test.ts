import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { blastRoutes } from '../src/modules/blast/http/routes.js';
import type { BlastRadiusRead } from '../src/modules/blast/application/get-blast-radius.js';

const READY_LINE = 'blast radius read from the ready index';
const PR_ID = '3f2b8c1e-7a4d-4e6b-9c1a-5d2e8f0a1b34';

function read(overrides: Partial<BlastRadiusRead['radius']>, status: 'full' | 'partial' | 'none' = 'full'): BlastRadiusRead {
  return {
    radius: {
      changed_symbols: [{ name: 'rateLimit', file: 'src/rate.ts', kind: 'function' }],
      downstream: [
        {
          symbol: 'rateLimit',
          callers: [{ name: 'publicRouter', file: 'src/routes/public.ts', line: 23 }],
          endpoints_affected: [],
          crons_affected: [],
        },
      ],
      summary: '1 changed symbol reaches 1 caller',
      degraded: false,
      link_sha: 'abc123',
      ...overrides,
    },
    index: { status: status as BlastRadiusRead['index']['status'], lastIndexedSha: 'abc123' },
    callers: 1,
  };
}

async function logsFor(blast: BlastRadiusRead) {
  const lines: Record<string, unknown>[] = [];
  const stream = { write: (line: string) => void lines.push(JSON.parse(line)) };
  const app = Fastify({ logger: { level: 'info', stream } });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(blastRoutes, { getBlastRadius: async () => blast, workspaceId: async () => 'ws' });
  try {
    const res = await app.inject({ method: 'GET', url: `/pulls/${PR_ID}/blast` });
    expect(res.statusCode).toBe(200);
  } finally {
    await app.close();
  }
  return lines;
}

describe('blast route log line', () => {
  it.each(['flag_off', 'no_data'] as const)(
    'logs a degraded line with the reason, not the ready-index line, for a %s read',
    async (reason) => {
      const lines = await logsFor(read({ degraded: true, reason }));
      expect(lines.filter((l) => l.msg === READY_LINE)).toEqual([]);
      const degraded = lines.filter((l) => typeof l.msg === 'string' && /degraded/i.test(l.msg));
      expect(degraded).toHaveLength(1);
      expect(degraded[0]).toMatchObject({ reason });
    },
  );

  it('still logs the ready-index line with status, sha and callers for a healthy read', async () => {
    const lines = await logsFor(read({}));
    const ready = lines.filter((l) => l.msg === READY_LINE);
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ indexStatus: 'full', indexedSha: 'abc123', callers: 1 });
    expect(lines.filter((l) => typeof l.msg === 'string' && /degraded/i.test(l.msg))).toEqual([]);
  });
});
