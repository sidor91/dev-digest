import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { EvalCase, EvalCaseDraft, EvalCaseInput, EvalCaseListItem, EvalCaseResult } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { EvalCaseService, SaveCaseResult } from '../application/cases.js';
import type { DraftResult, EvalCaseDraftService } from '../application/draft.js';
import type { EvalCaseContent, StoredEvalCase } from '../application/ports.js';
import type { TrialResult } from '../application/runs.js';
import type { EvalTrialService, TrialOutcome } from '../application/trial.js';
import type { CaseIssue } from '../domain/case-rules.js';

interface Options {
  cases: EvalCaseService;
  drafts: EvalCaseDraftService;
  trials: EvalTrialService;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/**
 * A trial run makes one model call, at most 5 minutes (AC-20, AC-21). The
 * editor runs it by hand, so the limit is higher than a run start's, which
 * makes a call per case and trial (EP Non-functional, Rate limits).
 */
const TRIAL_RATE_LIMIT = { max: 20, timeWindow: '1 minute' };

const AGENT_NOT_FOUND = 'Agent not found';
const CASE_NOT_FOUND = 'Eval case not found';
const NAME_TAKEN = 'A case with this name already exists for this agent';
const FINDING_NOT_FOUND = 'Finding not found';

/** The editable content of a save; the source finding is passed apart, and only a create stores it (AC-5). */
function contentOf(body: EvalCaseInput): EvalCaseContent {
  return {
    name: body.name,
    input_diff: body.input_diff,
    pr_title: body.pr_title,
    pr_description: body.pr_description,
    expectations: body.expectations,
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

/** The 422 of a case that fails the case rules, for a save and a trial run alike. */
function invalidCase(issues: CaseIssue[]): AppError {
  return new AppError('validation_error', 'The eval case is invalid', 422, issues.map(toValidationDetail));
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
      throw invalidCase(result.issues);
  }
}

/** A trial result as the API shows it; a trial run's case is never deleted. */
function toEvalCaseResult(result: TrialResult): EvalCaseResult {
  // The engine's findings pass the review contract before they reach a result.
  return { ...result, case_deleted: false } as EvalCaseResult;
}

/** Maps a trial outcome to its result, or throws the API error of EP API. */
function trialResult(outcome: TrialOutcome, notFound: string): EvalCaseResult {
  switch (outcome.kind) {
    case 'done':
      return toEvalCaseResult(outcome.result);
    case 'not_found':
      throw new NotFoundError(notFound);
    case 'invalid':
      throw invalidCase(outcome.issues);
  }
}

/** Maps a draft result to the draft, or throws the API error of EP API. */
function draftOf(result: DraftResult): EvalCaseDraft {
  switch (result.kind) {
    case 'draft':
      return result.draft;
    case 'not_found':
      throw new NotFoundError(FINDING_NOT_FOUND);
    case 'agent_missing':
      throw new AppError('agent_missing', 'The agent that produced this finding was deleted', 409);
    case 'finding_undecided':
      throw new AppError('finding_undecided', 'Accept or dismiss this finding first', 409);
  }
}

/**
 * Eval case routes (EP API). Bodies are parsed with the shared `EvalCaseInput`
 * contract (422 on failure) and then checked by the case rules (422 with
 * per-row reasons, AC-11..AC-14). A duplicate name answers 409 `name_taken`
 * (AC-15). Trial runs check their body the same way (AC-20). An agent or
 * case of another workspace answers 404.
 */
export const caseRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { cases, drafts, trials, workspaceId } = options;

  // AC-2, AC-3, AC-6..AC-9: editor content from a finding; nothing is saved.
  app.get(
    '/findings/:id/eval-case-draft',
    { schema: { params: IdParams, response: { 200: EvalCaseDraft } } },
    async (req) => draftOf(await drafts.draft(await workspaceId(req), req.params.id)),
  );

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
      const { body } = req;
      const source = body.source_finding_id ?? null;
      const result = await cases.create(await workspaceId(req), req.params.id, contentOf(body), source);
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

  // AC-20: the editor content, run once with the agent's current configuration; nothing is stored.
  app.post(
    '/agents/:id/eval-cases/trial',
    {
      schema: { params: IdParams, body: EvalCaseInput, response: { 200: EvalCaseResult } },
      config: { rateLimit: TRIAL_RATE_LIMIT },
    },
    async (req) =>
      trialResult(await trials.tryContent(await workspaceId(req), req.params.id, contentOf(req.body)), AGENT_NOT_FOUND),
  );

  // AC-21: a saved case, run once with its agent's current configuration; nothing is stored.
  app.post(
    '/eval-cases/:id/trial',
    {
      schema: { params: IdParams, response: { 200: EvalCaseResult } },
      config: { rateLimit: TRIAL_RATE_LIMIT },
    },
    async (req) => trialResult(await trials.trySaved(await workspaceId(req), req.params.id), CASE_NOT_FOUND),
  );

  app.get('/eval-cases/:id', { schema: { params: IdParams, response: { 200: EvalCase } } }, async (req) => {
    const stored = await cases.get(await workspaceId(req), req.params.id);
    if (!stored) throw new NotFoundError(CASE_NOT_FOUND);
    return toEvalCase(stored);
  });
};
