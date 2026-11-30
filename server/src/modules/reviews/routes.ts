import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { PullIntent, RunRequest, SmartDiffResponse } from '@devdigest/shared';
import type { RunEvent } from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { NotFoundError } from '../../platform/errors.js';
import type { ReviewService } from './service.js';
import type { GenerateIntent } from './application/generate-intent.js';
import { createPromptAssemblyReporter, type WriteVerbosePromptLog } from './application/prompt-logging.js';
import { z } from 'zod';

/**
 * reviews module.
 *   POST   /pulls/:id/review  {agentId} | {all:true}  → run review(s); returns runs
 *   GET    /runs/:id/events                            → SSE stream of RunEvent (replay-first)
 *   GET    /runs/:id/trace                             → the single-document RunTrace
 *   GET    /pulls/:id/reviews                          → persisted reviews + findings for a PR
 *   POST   /findings/:id/(accept|dismiss)              → finding actions
 */
const FINDING_ACTIONS = ['accept', 'dismiss'] as const;
export default async function reviewsRoutes(appBase: FastifyInstance, { service, readIntent, generateIntent, readSmartDiff, writeVerbosePromptLog }: {
  service: ReviewService;
  readIntent: (workspaceId: string, prId: string) => Promise<PullIntent | undefined>;
  generateIntent: GenerateIntent;
  readSmartDiff: (workspaceId: string, prId: string) => Promise<SmartDiffResponse | undefined>;
  writeVerbosePromptLog?: WriteVerbosePromptLog;
}) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;

  app.get('/pulls/:id/smart-diff', { schema: { params: IdParams, response: { 200: SmartDiffResponse } } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const result = await readSmartDiff(workspaceId, req.params.id);
    if (!result) throw new NotFoundError('Pull request not found');
    return result;
  });

  // ---- Run a review (manual trigger) -------------------------------
  // Tight per-route limit: each call can fan out to expensive LLM runs.
  // Body stays a tolerant manual parse (both fields optional; empty body is OK).
  app.post(
    '/pulls/:id/review',
    { schema: { params: IdParams }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
    const { workspaceId } = await getContext(container, req);
    const body = RunRequest.parse(req.body ?? {});
    const targets = await service.resolveTargets(workspaceId, {
      ...(body.agentId !== undefined ? { agentId: body.agentId } : {}),
      ...(body.all !== undefined ? { all: body.all } : {}),
    });
    const { runs, reviews } = await service.runReview(
      workspaceId,
      req.params.id,
      targets,
      req.log,
    );
    return { pr_id: req.params.id, runs, reviews };
  });

  app.get('/pulls/:id/intent', { schema: { params: IdParams, response: { 200: PullIntent } } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const intent = await readIntent(workspaceId, req.params.id);
    if (!intent) throw new NotFoundError('Pull request not found');
    return intent;
  });

  app.post('/pulls/:id/intent', { schema: { params: IdParams, response: { 200: PullIntent } }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const { operation_id } = z.object({ operation_id: z.string().uuid().optional() }).parse(req.body ?? {});
    const channel = operation_id ? `intent:${workspaceId}:${req.params.id}:${operation_id}` : null;
    if (channel) container.runBus.begin(channel);
    const reportPrompt = createPromptAssemblyReporter('intent', crypto.randomUUID(), (entry, message) => {
      req.log.info(entry, message);
      if (channel) container.runBus.publish(channel, 'tool', message, entry);
    }, writeVerbosePromptLog);
    try {
      const result = await generateIntent(workspaceId, req.params.id, reportPrompt);
      if (result.status === 'not_found') throw new NotFoundError(result.entity === 'repo' ? 'Repo not found' : 'Pull request not found');
    } finally {
      if (channel) {
        container.runBus.complete(channel);
        setTimeout(() => container.runBus.disposeIfIdle(channel), 60_000).unref();
      }
    }
    const intent = await readIntent(workspaceId, req.params.id);
    if (!intent) throw new NotFoundError('Pull request not found');
    return intent;
  });

  app.get('/pulls/:id/intent/events/:operationId', { schema: { params: IdParams.extend({ operationId: z.string().uuid() }) }, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { workspaceId } = await getContext(container, req);
    if (!await readIntent(workspaceId, req.params.id)) throw new NotFoundError('Pull request not found');
    const channel = `intent:${workspaceId}:${req.params.id}:${req.params.operationId}`;
    reply.sse((async function* () {
      const queue: RunEvent[] = [];
      let resolve: (() => void) | undefined;
      let done = false;
      const stop = () => { done = true; resolve?.(); };
      reply.raw.once('close', stop);
      const timeout = setTimeout(stop, 90_000);
      const unsubscribe = container.runBus.subscribe(channel, (event) => { queue.push(event); resolve?.(); });
      const offDone = container.runBus.onDone(channel, () => { done = true; resolve?.(); });
      try {
        while (true) {
          if (!queue.length) {
            if (done) break;
            await new Promise<void>((r) => { resolve = r; });
            resolve = undefined;
            continue;
          }
          const event = queue.shift()!;
          yield { id: String(event.seq), event: event.kind, data: JSON.stringify(event) };
        }
      } finally {
        clearTimeout(timeout);
        reply.raw.off('close', stop);
        unsubscribe(); offDone();
        setTimeout(() => container.runBus.disposeIfIdle(channel), 60_000).unref();
      }
    })());
  });

  // ---- SSE: live run events (replay buffer first, then live; ends on done) -
  // No rate limit: SSE is one long-lived connection, not burst traffic.
  app.get(
    '/runs/:id/events',
    { schema: { params: IdParams }, config: { rateLimit: false } },
    async (req, reply) => {
    await getContext(container, req);
    const runId = req.params.id;

    reply.sse(
      (async function* () {
        // Bridge the in-memory RunBus to an async iterator the SSE plugin drains.
        const queue: RunEvent[] = [];
        let resolve: (() => void) | null = null;
        let done = false;

        const unsubscribe = container.runBus.subscribe(runId, (e) => {
          queue.push(e);
          resolve?.();
        });
        const offDone = container.runBus.onDone(runId, () => {
          done = true;
          resolve?.();
        });

        try {
          while (true) {
            if (queue.length === 0) {
              if (done) break;
              await new Promise<void>((r) => (resolve = r));
              resolve = null;
              continue;
            }
            const e = queue.shift()!;
            yield {
              id: String(e.seq),
              event: e.kind,
              data: JSON.stringify(e),
            };
          }
        } finally {
          unsubscribe();
          offDone();
        }
      })(),
    );
  });

  // ---- Active (in-flight) runs for a PR (server source of truth) ----------
  app.get('/pulls/:id/runs/active', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.activeRuns(workspaceId, req.params.id);
  });

  // ---- All runs for a PR (any status; the run history, incl. failures) -----
  app.get('/pulls/:id/runs', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.listRuns(workspaceId, req.params.id);
  });

  // ---- Delete one run from the history (+ its trace) ----------------------
  app.delete('/runs/:id', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const ok = await service.deleteRun(workspaceId, req.params.id);
    return { ok };
  });

  // ---- Cancel an in-flight run --------------------------------------------
  app.post('/runs/:id/cancel', { schema: { params: IdParams } }, async (req) => {
    await getContext(container, req);
    await service.cancelRun(req.params.id);
    return { ok: true };
  });

  // ---- Run trace (single document; A5 enriches with multi-agent/stats) ----
  app.get('/runs/:id/trace', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const trace = await service.getRunTrace(workspaceId, req.params.id);
    if (!trace) throw new NotFoundError('Run trace not found');
    return trace;
  });

  // ---- Reads --------------------------------------------------------------
  app.get('/pulls/:id/reviews', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.reviewsForPull(workspaceId, req.params.id);
  });

  // ---- Delete a whole review run (one agent's pass) + its findings --------
  app.delete('/reviews/:id', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const ok = await service.deleteReview(workspaceId, req.params.id);
    if (!ok) throw new NotFoundError('Review not found');
    return { ok: true };
  });

  // ---- Finding actions (accept / dismiss) ---------------------------------
  for (const action of FINDING_ACTIONS) {
    app.post(`/findings/:id/${action}`, { schema: { params: IdParams } }, async (req) => {
      const { workspaceId } = await getContext(container, req);
      const result = await service.actOnFinding(workspaceId, req.params.id, action);
      return result;
    });
  }
}
