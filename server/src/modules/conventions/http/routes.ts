import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ConventionCandidate, ConventionStatus, Skill } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { SkillRecord } from '../../skills/application/skill-store.js';
import { PostgresText, SkillFields, serializeSkill } from '../../skills/http/skill-schema.js';
import type { Candidate, CandidateStore, ConventionScanner, RepoScope } from '../application/conventions.js';
import type { ConventionSkillDraft } from '../application/skill.js';

const CandidateParams = IdParams.extend({ candidateId: z.string().uuid() });
const PatchCandidate = z.object({
  rule: z.string().trim().min(1).max(500).pipe(PostgresText).optional(),
  status: ConventionStatus.optional(),
}).strict().refine((patch) => patch.rule !== undefined || patch.status !== undefined, {
  message: 'Provide a rule or status',
});

const CreateSkill = SkillFields.omit({ type: true }).extend({
  candidate_ids: z.array(z.string().uuid()).min(1).refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    { message: 'Choose each candidate once' },
  ),
}).strict();

interface Options {
  store: CandidateStore;
  scanner: ConventionScanner;
  createSkill(scope: RepoScope, input: ConventionSkillDraft): Promise<SkillRecord | undefined>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

function serializeCandidate(candidate: Candidate): ConventionCandidate {
  return {
    id: candidate.id,
    rule: candidate.rule,
    status: candidate.status,
    confidence: candidate.confidence,
    evidence_path: candidate.evidencePath,
    evidence_snippet: candidate.evidenceSnippet,
    evidence_start_line: candidate.evidenceStartLine,
    evidence_end_line: candidate.evidenceEndLine,
    evidence_sha: candidate.evidenceSha,
  };
}

export const conventionRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { store, scanner, workspaceId, createSkill } = options;
  const path = '/repos/:id/conventions';
  const listResponse = { 200: z.array(ConventionCandidate) };

  app.get(path, { schema: { params: IdParams, response: listResponse } }, async (req) => {
    const scope = { workspaceId: await workspaceId(req), repoId: req.params.id };
    if (!(await store.checkout(scope))) throw new NotFoundError('Repository not found');
    return (await store.list(scope)).map(serializeCandidate);
  });

  app.post(`${path}/scan`, {
    schema: { params: IdParams, response: listResponse },
    config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
  }, async (req) => {
    const result = await scanner.scan({ workspaceId: await workspaceId(req), repoId: req.params.id });
    if (result.kind === 'not_found') throw new NotFoundError('Repository not found');
    if (result.kind === 'checkout_unavailable') {
      throw new AppError('checkout_unavailable', 'Repository checkout is not ready. Try again once cloning or refresh completes.', 409);
    }
    return result.candidates.map(serializeCandidate);
  });

  app.patch(`${path}/:candidateId`, {
    schema: { params: CandidateParams, body: PatchCandidate, response: { 200: ConventionCandidate } },
  }, async (req) => {
    const scope = { workspaceId: await workspaceId(req), repoId: req.params.id };
    const candidate = await store.update(scope, req.params.candidateId, req.body);
    if (!candidate) throw new NotFoundError('Convention not found');
    return serializeCandidate(candidate);
  });

  app.post(`${path}/skills`, {
    schema: { params: IdParams, body: CreateSkill, response: { 201: Skill } },
  }, async (req, reply) => {
    const scope = { workspaceId: await workspaceId(req), repoId: req.params.id };
    const { candidate_ids: candidateIds, ...fields } = req.body;
    const skill = await createSkill(scope, { ...fields, candidateIds });
    if (!skill) throw new AppError('conventions_changed', 'Some selected conventions are no longer accepted.', 409);
    return reply.code(201).send(serializeSkill(skill));
  });
};
