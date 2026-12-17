import { DATABASE_MIGRATION_RISK, unavailableIntent, type IntentSnapshot, type IntentTraceData, type IntentUsage, type ModelCall } from '../domain/intent.js';
import { findIntentSources, type PullSourceContext } from './intent-references.js';
import { prepareIntent, type IntentCache, type IntentPreparation } from './prepare-intent.js';
import type { RunSkill, RunSkillSnapshot } from './run-skill.js';
import type { RunContextAttachment } from '../domain/project-context.js';
import type { ObserveModelCall } from './prompt-logging.js';

export interface IntentRevision {
  title: string;
  body: string | null;
  branch: string;
  base: string;
  headSha: string;
  baseSha: string | null;
  linkedIssueNumber: number | null;
}

export interface IntentLaunchInput {
  workspaceId: string;
  prId: string;
  attempt: number;
  number: number;
  pull: IntentRevision;
  repo: { owner: string; name: string };
  diff: { raw: string; files: { path: string; additions: number; deletions: number }[] };
  diffBaseSha: string | null;
  commits: string[];
  onModelCall?: ObserveModelCall;
}

export interface PreparedIntent {
  snapshot: IntentSnapshot;
  trace: IntentTraceData;
}

export interface IntentLaunch {
  prepare(input: IntentLaunchInput): Promise<PreparedIntent>;
  load(input: IntentLaunchInput): Promise<PreparedIntent>;
}

interface IntentLaunchPorts {
  resolveClassifier(workspaceId: string): Promise<Pick<IntentPreparation, 'provider' | 'model' | 'getClassifier'>>;
  sourceReader(context: PullSourceContext): Pick<IntentPreparation, 'discover' | 'read'>;
  cache(workspaceId: string, prId: string): Promise<IntentCache | undefined>;
  finish(workspaceId: string, prId: string, attempt: number, revision: IntentRevision,
    snapshot: IntentSnapshot, cache?: IntentCache, usage?: IntentUsage): Promise<void>;
  hash: IntentPreparation['hash'];
}

export function createIntentLaunch(ports: IntentLaunchPorts): IntentLaunch {
  const run = async ({ workspaceId, prId, attempt, repo, number, pull, diff, diffBaseSha, commits, onModelCall }: IntentLaunchInput, cacheOnly: boolean) => {
      const start = Date.now();
      let result: Awaited<ReturnType<typeof prepareIntent>>;
      try {
        const context = {
          repo, number, ...pull, baseSha: diffBaseSha, body: pull.body ?? '', linkedIssue: pull.linkedIssueNumber,
        };
        const classifier = await ports.resolveClassifier(workspaceId);
        const reportedFiles = diff.files.slice(0, 35);
        result = await prepareIntent({
          ...classifier, ...ports.sourceReader(context),
          title: pull.title, body: context.body,
          headSha: pull.headSha, baseSha: diffBaseSha, diffHash: ports.hash(diff.raw),
          riskAreas: diff.files.some(({ path }) => /(?:^|\/)migrations\/.*\.sql$/i.test(path))
            ? [DATABASE_MIGRATION_RISK.label] : [],
          commits, files: reportedFiles.map(({ path, additions, deletions }) => `${path.slice(0, 200)} (+${additions}/−${deletions})`),
          filesTruncated: reportedFiles.length < diff.files.length || reportedFiles.some(({ path }) => path.length > 200),
          candidates: findIntentSources(context),
          cached: await ports.cache(workspaceId, prId).catch(() => undefined),
          cacheOnly,
          onModelCall,
          hash: ports.hash,
        });
      } catch {
        result = {
          snapshot: {
            ...unavailableIntent(), revision: { head_sha: pull.headSha, base_sha: diffBaseSha }, generated_at: new Date().toISOString(),
          },
          trace: {
            status: 'unavailable', cache_hit: false, provider: null, model: null, duration_ms: 0,
            tokens_in: 0, tokens_out: 0, cost_usd: null, cost_source: null, source_counts: {}, error: 'classifier',
          },
          cache: undefined, usage: undefined,
        };
      }
      if (!cacheOnly && !result.trace.cache_hit) {
        try {
          await ports.finish(workspaceId, prId, attempt, pull, result.snapshot, result.cache, result.usage);
        } catch {
          result.trace.error = 'persistence';
        }
      }
      result.trace.duration_ms = Date.now() - start;
      return result;
    };
  return {
    prepare: (input) => run(input, false),
    load: (input) => run(input, true),
  };
}

export interface StoredIntent {
  pullFingerprint: string;
  intentFingerprint: string | null;
  snapshot: IntentSnapshot | null;
  modelCall?: ModelCall | null;
}

export function readPullIntent(stored: StoredIntent | undefined) {
  if (!stored) return undefined;
  const { snapshot, intentFingerprint, pullFingerprint } = stored;
  if (!snapshot || (intentFingerprint !== null && intentFingerprint !== pullFingerprint)) {
    return { ...unavailableIntent(), summary: null, risk_area_details: [], status: 'not_generated' as const, reason: null };
  }
  const intent = {
    ...snapshot,
    summary: snapshot.intent,
    risk_area_details: snapshot.risk_areas.map((label) =>
      label === DATABASE_MIGRATION_RISK.label ? DATABASE_MIGRATION_RISK : { label, level: null },
    ),
  };
  if (!snapshot.generated_at && !snapshot.reason) {
    return { ...intent, reason: 'This saved Intent has an unknown revision. Update Intent to refresh it.' };
  }
  return { ...intent, model_call: stored.modelCall ?? null };
}

export interface ReviewRunTarget {
  id: string;
  provider: string;
  model: string;
}

export interface QueuedReviewRun {
  runId: string;
  /** `running` when the run got a free slot at launch, `queued` when it waits for one. */
  status: 'queued' | 'running';
  skills: RunSkillSnapshot[];
  skillsUsed: RunSkill[];
  /** Launch snapshot of the agent's project context documents in the PR's repository, in combined order. */
  contextAttachments: RunContextAttachment[];
}

export interface EnqueueOptions {
  /** Create a multi-run in the same transaction and link every run to it in target order. */
  multiRun?: boolean;
}

export type EnqueueReview = (workspaceId: string, prId: string, targets: ReviewRunTarget[], options?: EnqueueOptions) =>
  Promise<{ attempt: number; queued: QueuedReviewRun[]; multiRunId?: string } | undefined>;

export type RefreshPullDetail = (input: {
  workspaceId: string;
  prId: string;
  number: number;
  repo: { owner: string; name: string };
}) => Promise<void>;
