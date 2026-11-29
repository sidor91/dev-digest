import { unavailableIntent, type IntentConfidence, type IntentSnapshot, type IntentSource, type IntentTraceData, type IntentUsage, type SourceFailure } from '../domain/intent.js';

export const INTENT_PROMPT_VERSION = '2';
export const SOURCE_LIMIT = 4;
export const SOURCE_TEXT_LIMIT = 8_000;

export interface SourceCandidate {
  id: string;
  kind: 'github_issue' | 'repo_file' | 'public_page';
  label: string;
  url: string;
  required: boolean;
  fallbackBase?: boolean;
}

export type SourceRead =
  | { status: 'read'; text: string; version: string; url?: string }
  | { status: SourceFailure; reason: string };

export interface Classification {
  assessment: 'sufficient' | 'insufficient' | 'delegated';
  intent: string | null;
  in_scope: string[];
  out_of_scope: string[];
  confidence: IntentConfidence;
  reason: string | null;
  source_ids: string[];
  conflict: boolean;
}

export interface ClassificationInput {
  title: string;
  body: string;
  candidates: SourceCandidate[];
  commits: string[];
  files: string[];
  sources: { id: string; text: string }[];
}

export interface IntentCache {
  baseFingerprint: string;
  fingerprint: string;
  selected: string[];
  versions: Record<string, string>;
  discoveredLinks: string | null;
  snapshot: IntentSnapshot;
}

type Classifier = (input: ClassificationInput) => Promise<{ result: Classification } & Omit<IntentUsage, 'costSource'> & { costSource?: NonNullable<IntentUsage['costSource']> }>;

export interface IntentPreparation extends Omit<ClassificationInput, 'sources'> {
  headSha: string;
  baseSha: string | null;
  diffHash: string;
  riskAreas?: string[];
  provider: string;
  model: string;
  cached?: IntentCache;
  hash: (value: string) => string;
  getClassifier: () => Promise<Classifier>;
  discover?: () => Promise<SourceCandidate[]>;
  read: (candidate: SourceCandidate) => Promise<SourceRead>;
}

function selectCandidates(candidates: SourceCandidate[], classification: Classification, discovered: SourceCandidate[]) {
  const requested = candidates.filter((candidate) => classification.source_ids.includes(candidate.id));
  // Keep explicitly referenced requirements even if the model misses their ID.
  const required = candidates.filter((candidate) => candidate.required);
  const selected = [...new Set([...required, ...discovered, ...requested])];
  return selected.length ? selected : candidates;
}

export async function prepareIntent(input: IntentPreparation) {
  const start = Date.now();
  const { title, body, provider, model, headSha, baseSha, diffHash, candidates, commits, files, hash, cached } = input;
  const revision = { head_sha: headSha, base_sha: baseSha };
  const baseFingerprint = hash(JSON.stringify([
    INTENT_PROMPT_VERSION, provider, model, title, body, revision, diffHash, commits,
    candidates.map(({ kind, url, required, fallbackBase }) => [kind, url, required, fallbackBase]),
  ]));
  let discoveredLinks: string | null = null;
  let discovered: SourceCandidate[] = [];
  const discover = async () => {
    if (!input.discover) return candidates;
    const linked = await input.discover().catch(() => []);
    const alreadyListed = new Set(candidates.map(({ url }) => url));
    discovered = linked.filter(({ url }) => !alreadyListed.has(url));
    discoveredLinks = hash(JSON.stringify(linked.map(({ url }) => url)));
    return [...candidates, ...discovered];
  };
  let available = candidates;
  const zeroCost: IntentUsage = { tokensIn: 0, tokensOut: 0, costUsd: 0, costSource: 'reported' };
  let usage = zeroCost;
  let calls = 0;
  const readCache = new Map<string, Promise<SourceRead>>();
  const read = (candidate: SourceCandidate) => {
    const existing = readCache.get(candidate.id);
    if (existing) return existing;
    const task: Promise<SourceRead> = readCache.size >= SOURCE_LIMIT
      ? Promise.resolve({ status: 'limit', reason: 'Source budget reached' })
      : input.read(candidate).catch(() => ({ status: 'unavailable', reason: 'Source could not be read' }));
    readCache.set(candidate.id, task);
    return task;
  };

  const fingerprint = (selected: SourceCandidate[], reads: SourceRead[]) => hash(JSON.stringify([
    baseFingerprint, discoveredLinks,
    selected.map((candidate, index) => {
      const source = reads[index]!;
      return [candidate.id, candidate.url, source.status, source.status === 'read' ? source.version : source.reason];
    }),
  ]));

  const result = (snapshot: IntentSnapshot, cache: IntentCache | undefined, cacheHit = false, error: IntentTraceData['error'] = null) => {
    const sourceCounts: Record<string, number> = {};
    const sourceFailures: NonNullable<IntentTraceData['source_failures']> = {};
    for (const { kind, status, reason } of snapshot.sources) {
      sourceCounts[kind] = (sourceCounts[kind] ?? 0) + 1;
      if (!reason) continue;
      const failure = status === 'read' || status === 'used' ? 'inadequate' : status;
      sourceFailures[failure] = (sourceFailures[failure] ?? 0) + 1;
    }
    const trace: IntentTraceData = {
      status: snapshot.status, cache_hit: cacheHit, provider, model,
      duration_ms: Date.now() - start, tokens_in: usage.tokensIn, tokens_out: usage.tokensOut,
      cost_usd: usage.costUsd, cost_source: usage.costSource, source_counts: sourceCounts, source_failures: sourceFailures, error,
    };
    return { snapshot, cache, trace, usage: calls ? usage : undefined };
  };

  if (cached?.baseFingerprint === baseFingerprint) {
    if (cached.discoveredLinks !== null) available = await discover();
    const byId = new Map(available.map((candidate) => [candidate.id, candidate]));
    const selection = cached.selected.flatMap((id) => byId.get(id) ?? []);
    const reads = await Promise.all(selection.map(read));
    if (fingerprint(selection, reads) === cached.fingerprint) return result(cached.snapshot, cached, true);
  }

  let classifier: Classifier | undefined;
  const classify = async (sources: ClassificationInput['sources']) => {
    try {
      classifier ??= await input.getClassifier();
      calls++;
      const response = await classifier({ title, body, candidates: available, commits, files, sources });
      const price = response.costUsd;
      const costUsd = usage.costUsd === null || price === null || !Number.isFinite(price) || price < 0
        ? null : usage.costUsd + price;
      usage = {
        tokensIn: usage.tokensIn + response.tokensIn,
        tokensOut: usage.tokensOut + response.tokensOut,
        costUsd,
        costSource: costUsd === null ? null : usage.costSource === 'reported' && response.costSource === 'reported' ? 'reported' : 'estimated',
      };
      return response.result;
    } catch {
      usage = { ...usage, costUsd: null, costSource: null };
      throw new Error('Intent classifier unavailable');
    }
  };

  const timestamp = new Date().toISOString();
  let sources: IntentSource[] = [];
  try {
    const first = await classify([]);
    const sufficient = !candidates.some(({ required }) => required) && first.assessment === 'sufficient' && Boolean(first.intent?.trim()) && Boolean(body.trim());
    const hasDirectReference = candidates.some(({ required, kind }) => required || kind === 'github_issue');
    if (!sufficient && discoveredLinks === null && (!candidates.length || (first.assessment === 'insufficient' && !hasDirectReference))) {
      available = await discover();
    }
    const selected = sufficient ? [] : selectCandidates(available, first, discovered);
    const reads = await Promise.all(selected.map(read));
    const documents = selected.flatMap(({ id }, index) => {
      const source = reads[index];
      return source?.status === 'read' ? [{ id, text: source.text.slice(0, SOURCE_TEXT_LIMIT) }] : [];
    });
    const sourceRecords = (used: Set<string>) => selected.map((candidate, index): IntentSource => {
      const source = reads[index]!;
      const url = new URL(source.status === 'read' && source.url ? source.url : candidate.url);
      return {
        id: candidate.id, kind: candidate.kind, label: candidate.label,
        url: `${url.origin}${url.pathname}`,
        status: used.has(candidate.id) ? 'used' : source.status,
        reason: source.status === 'read' ? null : source.reason,
      };
    });
    sources = sourceRecords(new Set());
    const refined = documents.length ? await classify(documents) : first;
    const used = new Set(documents.filter(({ id }) => refined.source_ids.includes(id)).map(({ id }) => id));
    sources = [{ id: 'pr', kind: 'pull_request', label: body.trim() ? 'PR title and description' : 'PR title', url: null, status: 'used', reason: null }, ...sourceRecords(used)];
    const requiredSources = selected.filter((candidate) => candidate.required || first.assessment === 'delegated');
    for (const source of sources) {
      if (!requiredSources.some(({ id }) => source.id === id)) continue;
      if (source.status === 'read' || (source.status === 'used' && refined.assessment !== 'sufficient' && !refined.conflict)) {
        source.reason = 'Readable text did not resolve the requirements';
      }
    }
    const missing = sources.filter((source) =>
      source.reason !== null && requiredSources.some(({ id }) => source.id === id),
    );
    const incomplete = missing.length > 0 || (first.assessment === 'delegated' && selected.length === 0);
    const indirect = !sufficient && (refined.assessment !== 'sufficient' || used.size === 0);
    if (indirect) {
      if (commits.length) sources.push({ id: 'commits', kind: 'commits', label: 'Commit messages', url: null, status: refined.source_ids.includes('commits') ? 'used' : 'read', reason: null });
      if (files.length) sources.push({ id: 'diff', kind: 'diff', label: 'Changed file summary', url: null, status: refined.source_ids.includes('diff') ? 'used' : 'read', reason: null });
    }
    const sourceGap = missing.length
      ? missing.map((source) => `${source.label}: ${source.reason}`).join('; ')
      : incomplete ? 'The requirements refer to a document without a readable reference.' : null;
    const conflict = refined.conflict ? refined.reason || 'The sources disagree on the requirements.' : null;
    const reason = [sourceGap, conflict].filter(Boolean).join(' · ') || refined.reason ||
      (indirect ? 'The available sources provide limited evidence of the intended change.' : null);
    const snapshot: IntentSnapshot = {
      status: incomplete ? 'incomplete' : 'ready',
      intent: refined.intent?.trim() || null,
      in_scope: refined.in_scope, out_of_scope: refined.out_of_scope,
      confidence: incomplete || indirect || refined.conflict ? 'low' : refined.confidence,
      reason, sources, revision, generated_at: timestamp, provider, model,
      risk_areas: input.riskAreas ?? [],
    };

    return result(snapshot, {
      snapshot, baseFingerprint, discoveredLinks,
      fingerprint: fingerprint(selected, reads),
      selected: selected.map(({ id }) => id),
      versions: Object.fromEntries(selected.flatMap(({ id }, index) => {
        const source = reads[index]!;
        return source.status === 'read' ? [[id, source.version]] : [];
      })),
    });
  } catch {
    const snapshot = { ...unavailableIntent(), sources, revision, generated_at: timestamp, provider, model };
    return result(snapshot, undefined, false, 'classifier');
  }
}
