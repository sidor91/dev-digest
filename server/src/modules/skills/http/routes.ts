import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Skill, SkillStats, SkillSummary, SkillType, SkillVersion } from '@devdigest/shared';
import { NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { SkillRecord, SkillStore } from '../application/skill-store.js';

const PostgresText = z.string().refine((value) => !value.includes('\0'), {
  message: 'Text cannot contain a null character',
});

const SkillFields = z.object({
  name: z.string().trim().min(1).max(200).pipe(PostgresText),
  description: z.string().trim().min(1).max(2_000).pipe(PostgresText),
  type: SkillType,
  body: z.string().max(65_536).refine((body) => body.trim().length > 0, {
    message: 'Markdown body is required',
  }).pipe(PostgresText),
});

const CreateSkillBody = SkillFields.extend({
  source: z.enum(['manual', 'imported_file']).default('manual'),
}).strict();

const UpdateSkillBody = SkillFields.extend({ enabled: z.boolean() })
  .strict()
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Provide a field to update' });

const RestoreParams = IdParams.extend({
  version: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().max(2_147_483_647)),
});

interface SkillRoutesOptions {
  store: SkillStore;
  workspaceId: (request: FastifyRequest) => Promise<string>;
}

function serializeSkill(skill: SkillRecord): Skill {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    type: skill.type,
    source: skill.source,
    body: skill.body,
    enabled: skill.enabled,
    version: skill.version,
    evidence_files: skill.evidenceFiles,
  };
}

export const skillRoutes: FastifyPluginAsync<SkillRoutesOptions> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { store, workspaceId } = options;

  app.get('/skills', { schema: { response: { 200: z.array(Skill) } } }, async (req) =>
    (await store.list(await workspaceId(req))).map(serializeSkill),
  );

  app.get('/skills/summaries', { schema: { response: { 200: z.array(SkillSummary) } } }, async (req) =>
    store.summaries(await workspaceId(req)),
  );

  app.post('/skills', { schema: { body: CreateSkillBody, response: { 201: Skill } } }, async (req, reply) => {
    const skill = await store.create(await workspaceId(req), req.body);
    return reply.code(201).send(serializeSkill(skill));
  });

  app.get('/skills/:id', { schema: { params: IdParams, response: { 200: Skill } } }, async (req) => {
    const skill = await store.get(await workspaceId(req), req.params.id);
    if (!skill) throw new NotFoundError('Skill not found');
    return serializeSkill(skill);
  });

  app.patch(
    '/skills/:id',
    { schema: { params: IdParams, body: UpdateSkillBody, response: { 200: Skill } } },
    async (req) => {
      const skill = await store.update(await workspaceId(req), req.params.id, req.body);
      if (!skill) throw new NotFoundError('Skill not found');
      return serializeSkill(skill);
    },
  );

  app.delete('/skills/:id', { schema: { params: IdParams } }, async (req) => {
    if (!(await store.delete(await workspaceId(req), req.params.id))) {
      throw new NotFoundError('Skill not found');
    }
    return { ok: true };
  });

  app.get(
    '/skills/:id/versions',
    { schema: { params: IdParams, response: { 200: z.array(SkillVersion) } } },
    async (req) => {
      const versions = await store.versions(await workspaceId(req), req.params.id);
      if (!versions) throw new NotFoundError('Skill not found');
      return versions.map(({ version, body, createdAt }) => ({ version, body, created_at: createdAt.toISOString() }));
    },
  );

  app.post(
    '/skills/:id/versions/:version/restore',
    { schema: { params: RestoreParams, response: { 200: Skill } } },
    async (req) => {
      const skill = await store.restore(await workspaceId(req), req.params.id, req.params.version);
      if (!skill) throw new NotFoundError('Skill version not found');
      return serializeSkill(skill);
    },
  );

  app.get(
    '/skills/:id/stats',
    { schema: { params: IdParams, response: { 200: SkillStats } } },
    async (req) => {
      const stats = await store.stats(await workspaceId(req), req.params.id);
      if (!stats) throw new NotFoundError('Skill not found');
      return stats;
    },
  );
};
