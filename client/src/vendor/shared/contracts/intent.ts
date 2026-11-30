import { z } from 'zod';

export const ModelCall = z.object({ model: z.string(), estimated_tokens: z.number().int().nonnegative(), blocks: z.array(z.string()), source_ids: z.array(z.string()) });

const IntentStatus = z.enum(['ready', 'incomplete', 'unavailable']);

const IntentSource = z.object({
  id: z.string(),
  kind: z.enum(['pull_request', 'github_issue', 'repo_file', 'public_page', 'commits', 'diff']),
  label: z.string(),
  url: z.string().nullable(),
  status: z.enum(['used', 'read', 'unavailable', 'blocked', 'empty', 'limit']),
  reason: z.string().nullable(),
});

export const PullIntent = z.object({
  status: z.union([z.literal('not_generated'), IntentStatus]),
  intent: z.string().nullable().optional(),
  summary: z.string().nullable(),
  model_call: ModelCall.nullish(),
  in_scope: z.array(z.string()),
  out_of_scope: z.array(z.string()),
  confidence: z.enum(['high', 'medium', 'low']).nullable(),
  reason: z.string().nullable(),
  sources: z.array(IntentSource),
  risk_areas: z.array(z.string()),
  risk_area_details: z.array(z.object({ label: z.string(), level: z.enum(['high', 'medium', 'low']).nullable() })).optional(),
  revision: z.object({ head_sha: z.string(), base_sha: z.string().nullable() }).nullable(),
  generated_at: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
});
export type PullIntent = z.infer<typeof PullIntent>;

export const IntentTrace = z.object({
  status: IntentStatus,
  cache_hit: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  duration_ms: z.number().int().nonnegative(),
  tokens_in: z.number().int().nonnegative(),
  tokens_out: z.number().int().nonnegative(),
  cost_usd: z.number().nonnegative().nullable(),
  cost_source: z.enum(['reported', 'estimated']).nullable(),
  source_counts: z.record(z.number().int().nonnegative()),
  source_failures: z.record(z.enum(['unavailable', 'blocked', 'empty', 'limit', 'inadequate']), z.number().int().nonnegative()).optional(),
  error: z.enum(['classifier', 'persistence']).nullable(),
  model_call: ModelCall.nullish(),
});
export type IntentTrace = z.infer<typeof IntentTrace>;
