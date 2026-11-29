export type IntentStatus = 'ready' | 'incomplete' | 'unavailable';
export type IntentConfidence = 'high' | 'medium' | 'low';
export type SourceKind = 'pull_request' | 'github_issue' | 'repo_file' | 'public_page' | 'commits' | 'diff';
export type SourceFailure = 'unavailable' | 'blocked' | 'empty' | 'limit';

export const DATABASE_MIGRATION_RISK = { label: 'Database migration files changed', level: 'medium' } as const;

export interface IntentSource {
  id: string;
  kind: SourceKind;
  label: string;
  url: string | null;
  status: 'used' | 'read' | SourceFailure;
  reason: string | null;
}

export interface IntentSnapshot {
  status: IntentStatus;
  intent: string | null;
  in_scope: string[];
  out_of_scope: string[];
  confidence: IntentConfidence | null;
  reason: string | null;
  sources: IntentSource[];
  risk_areas: string[];
  revision: { head_sha: string; base_sha: string | null } | null;
  generated_at: string | null;
  provider: string | null;
  model: string | null;
}

export interface IntentUsage {
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
  costSource: 'reported' | 'estimated' | null;
  modelCall?: ModelCall;
}

export interface ModelCall {
  model: string;
  estimated_tokens: number;
  blocks: string[];
  source_ids: string[];
}

export interface IntentTraceData {
  status: IntentStatus;
  cache_hit: boolean;
  provider: string | null;
  model: string | null;
  duration_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number | null;
  cost_source: 'reported' | 'estimated' | null;
  source_counts: Record<string, number>;
  source_failures?: Partial<Record<SourceFailure | 'inadequate', number>>;
  error: 'classifier' | 'persistence' | null;
  model_call?: ModelCall | null;
}

export function unavailableIntent(reason = 'The Intent classifier did not return a result.'): IntentSnapshot {
  return {
    status: 'unavailable', intent: null, in_scope: [], out_of_scope: [],
    confidence: null, reason, sources: [], risk_areas: [], revision: null,
    generated_at: null, provider: null, model: null,
  };
}
