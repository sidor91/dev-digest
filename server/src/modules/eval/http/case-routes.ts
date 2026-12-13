import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { EvalCase, EvalCaseInput, EvalCaseListItem } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { EvalCaseService, SaveCaseResult } from '../application/cases.js';
import type { EvalCaseContent, StoredEvalCase } from '../application/ports.js';
import type { CaseExpectation, CaseIssue } from '../domain/case-rules.js';

interface Options {
  cases: EvalCaseService;
  workspaceId(request: FastifyRequest): Promise<string>;
}

const AGENT_NOT_FOUND = 'Agent not found';
const CASE_NOT_FOUND = 'Eval case not found';
const NAME_TAKEN = 'A case with this name already exists for this agent';

/**
 * The parsed rows of a body. The runtime schema keeps every expectation field,
 * but the contract's inferred type has only the two line fields: its
 * `withOrderedLines` helper types the refined schema by its constraint.
 * Remove the cast once `contracts/eval.ts` infers the full row.
 */
function expectationsOf(body: EvalCaseInput): CaseExpectation[] {
  return body.expectations as unknown as CaseExpectation[];
}

/** The editable content of a save; `source_finding_id` is not stored by these routes. */
function contentOf(body: EvalCaseInput): EvalCaseContent {
  return {
    name: body.name,
    input_diff: body.input_diff,
    pr_title: body.pr_title,
    pr_description: body.pr_description,
    expectations: expectationsOf(body),
    expect_no_findings: body.expect_no_findings,
    notes: body.notes ?? null,
  };
}

export function toEvalCase(stored: StoredEvalCase): EvalCase {
  const { source_finding_id, source_pr_id, created_at, updated_at, ...rest } = stored;
  return {
    ...rest,
    source_finding_id,
    source: source_finding_id && source_pr_id ? { finding_id: source_finding_id, pr_id: source_pr_id } : null,
    created_at: created_at.toISOString(),
    updated_at: updated_at.toISOString(),
  };
}

/**
 * One entry of a 422 body's `details`, in the shape the Zod request validation
 * of `buildApp` uses, so the editor reads both kinds of 422 the same way:
 * `instancePath` names the field or row (`/expectations/2/file`), `keyword`
 * the reason code, and `params.conflicts_with` the other row of AC-14.
 */
function toValidationDetail(issue: CaseIssue) {
  return {
    instancePath: `/${issue.path.join('/')}`,
    keyword: issue.code,
    message: issue.message,
    params: issue.conflicts_with === undefined ? {} : { conflicts_with: issue.conflicts_with },
  };
}

/** Maps a save result to the case, or throws the API error of EP API. */
function savedCase(result: SaveCaseResult, notFound: string): EvalCase {
  switch (result.kind) {
    case 'saved':
      return toEvalCase(result.case);
    case 'not_found':
      throw new NotFoundError(notFound);
    case 'name_taken':
      throw new AppError('name_taken', NAME_TAKEN, 409);
    case 'invalid':
      throw new AppError('validation_error', 'The eval case is invalid', 422, result.issues.map(toValidationDetail));
  }
}

/**
 * Eval case routes (EP API). Bodies are parsed with the shared `EvalCaseInput`
 * contract (422 on failure) and then checked by the case rules (422 with
 * per-row reasons, AC-11..AC-14). A duplicate name answers 409 `name_taken`
 * (AC-15). An agent or case of another workspace answers 404.
 */
export const caseRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { cases, workspaceId } = options;

  app.get(
    '/agents/:id/eval-cases',
    { schema: { params: IdParams, response: { 200: z.array(EvalCaseListItem) } } },
    async (req) => {
      const stored = await cases.list(await workspaceId(req), req.params.id);
      if (!stored) throw new NotFoundError(AGENT_NOT_FOUND);
      // Run results arrive with the runs (T11); until then every case is not run.
      return stored.map((item) => ({ ...toEvalCase(item), latest_result: 'not_run' as const }));
    },
  );

  app.post(
    '/agents/:id/eval-cases',
    { schema: { params: IdParams, body: EvalCaseInput, response: { 201: EvalCase } } },
    async (req, reply) => {
      const result = await cases.create(await workspaceId(req), req.params.id, contentOf(req.body));
      const saved = savedCase(result, AGENT_NOT_FOUND);
      return reply.status(201).send(saved);
    },
  );

  app.put(
    '/eval-cases/:id',
    { schema: { params: IdParams, body: EvalCaseInput, response: { 200: EvalCase } } },
    async (req) => {
      const result = await cases.update(await workspaceId(req), req.params.id, contentOf(req.body));
      return savedCase(result, CASE_NOT_FOUND);
    },
  );

  app.delete(
    '/eval-cases/:id',
    { schema: { params: IdParams, response: { 200: z.object({ ok: z.literal(true) }) } } },
    async (req) => {
      if (!(await cases.remove(await workspaceId(req), req.params.id))) throw new NotFoundError(CASE_NOT_FOUND);
      return { ok: true as const };
    },
  );

  app.get('/eval-cases/:id', { schema: { params: IdParams, response: { 200: EvalCase } } }, async (req) => {
    const stored = await cases.get(await workspaceId(req), req.params.id);
    if (!stored) throw new NotFoundError(CASE_NOT_FOUND);
    return toEvalCase(stored);
  });
};
