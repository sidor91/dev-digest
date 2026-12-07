import { z } from 'zod';

// Only the consumed fields. Zod strips the rest, so prompts and provider
// settings never leave the adapter.
export const agentListSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    model: z.string(),
    enabled: z.boolean(),
    stats_7d: z.object({ avg_cost_usd: z.number().nullable() }),
  }),
);

// An id that can reach a path or an error text: 8-4-4-4-12 hex, any version.
export const idSchema = z.guid();

export const repoListSchema = z.array(z.object({ id: idSchema, owner: z.string(), name: z.string() }));

export const pullListSchema = z.array(z.object({ id: idSchema, number: z.int() }));

export const pullDetailSchema = z.object({
  id: idSchema,
  number: z.int(),
  head_sha: z.string(),
  commits: z.array(z.object({ sha: z.string(), committed_at: z.string().nullish() })),
});

export const runListSchema = z.array(
  z.object({
    run_id: idSchema,
    agent_id: z.string().nullable(),
    agent_name: z.string().nullable(),
    status: z.string().nullable(),
    ran_at: z.string().nullable(),
    score: z.int().nullable(),
    blockers: z.int().nullable(),
  }),
);

export const reviewListSchema = z.array(
  z.object({
    run_id: idSchema.nullable(),
    agent_id: z.string().nullable(),
    agent_name: z.string().nullable(),
    kind: z.string(),
    verdict: z.enum(['request_changes', 'approve', 'comment']).nullable(),
    summary: z.string().nullable(),
    score: z.int().nullable(),
    created_at: z.string(),
    findings: z.array(
      z.object({
        severity: z.enum(['CRITICAL', 'WARNING', 'SUGGESTION']),
        category: z.string(),
        file: z.string(),
        start_line: z.int(),
        end_line: z.int(),
        title: z.string(),
        rationale: z.string(),
        suggestion: z.string().nullable(),
        confidence: z.number(),
        dismissed_at: z.string().nullable(),
      }),
    ),
  }),
);

// Only the run id is required, so that a started run is not lost over another field.
export const startedReviewSchema = z.object({ runs: z.tuple([z.object({ run_id: idSchema })]) });

export const conventionListSchema = z.array(
  z.object({
    rule: z.string(),
    status: z.enum(['pending', 'accepted', 'rejected']),
    evidence_path: z.string().nullable(),
    evidence_start_line: z.int().nullable(),
    evidence_end_line: z.int().nullable(),
  }),
);

// `GET /pulls/:id/blast` keeps the route's field names, because the tool returns the map as it is.
export const blastRadiusSchema = z.object({
  changed_symbols: z.array(z.object({ name: z.string(), file: z.string(), kind: z.string() })),
  downstream: z.array(
    z.object({
      symbol: z.string(),
      callers: z.array(z.object({ name: z.string(), file: z.string(), line: z.int() })),
      endpoints_affected: z.array(z.string()),
      crons_affected: z.array(z.string()),
    }),
  ),
  summary: z.string(),
  degraded: z.boolean().optional(),
  reason: z.enum(['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data']).optional(),
  link_sha: z.string().optional(),
});
