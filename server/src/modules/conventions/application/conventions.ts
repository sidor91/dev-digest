export type ConventionStatus = 'pending' | 'accepted' | 'rejected';

export interface RepoScope {
  workspaceId: string;
  repoId: string;
}

export interface Checkout {
  owner: string;
  name: string;
  clonePath: string | null;
}

export interface ModelCandidate {
  rule: string;
  evidence_path: string;
  evidence_snippet: string;
  confidence: number;
}

interface Evidence {
  evidencePath: string | null;
  evidenceSnippet: string | null;
  evidenceStartLine: number | null;
  evidenceEndLine: number | null;
  evidenceSha: string | null;
  confidence: number | null;
}

export interface Candidate extends Evidence {
  id: string;
  rule: string;
  status: ConventionStatus;
}

export type CandidatePatch = Partial<Pick<Candidate, 'rule' | 'status'>>;

export type GroundedCandidate = {
  rule: string;
  evidencePath: string;
  evidenceSnippet: string;
  evidenceStartLine: number;
  evidenceEndLine: number;
  evidenceSha: string;
  confidence: number;
};

export interface CandidateStore {
  nextScanOrder(): Promise<bigint>;
  checkout(scope: RepoScope): Promise<Checkout | undefined>;
  list(scope: RepoScope): Promise<Candidate[]>;
  saveScan(scope: RepoScope, scanOrder: bigint, candidates: GroundedCandidate[]): Promise<Candidate[]>;
  update(scope: RepoScope, id: string, patch: CandidatePatch): Promise<Candidate | undefined>;
}

interface ScanPorts {
  sample(repoId: string, checkout: Checkout & { clonePath: string }): Promise<{
    files: Map<string, string>;
    sha: string;
  } | null>;
  extract(workspaceId: string, files: ReadonlyMap<string, string>): Promise<ModelCandidate[]>;
}

export class ConventionScanner {
  constructor(private readonly store: CandidateStore, private readonly ports: ScanPorts) {}

  async scan(scope: RepoScope) {
    const scanOrder = await this.store.nextScanOrder();
    const checkout = await this.store.checkout(scope);
    if (!checkout) return { kind: 'not_found' } as const;
    if (!checkout.clonePath) return { kind: 'checkout_unavailable' } as const;
    const sample = await this.ports.sample(scope.repoId, { ...checkout, clonePath: checkout.clonePath });
    if (!sample) return { kind: 'checkout_unavailable' } as const;
    if (sample.files.size === 0) {
      return { kind: 'ok', candidates: await this.store.list(scope) } as const;
    }

    const output = await this.ports.extract(scope.workspaceId, sample.files);
    const grounded = new Map<string, GroundedCandidate>();
    for (const model of output) {
      if (!model.rule.trim() || model.rule.includes('\0') || !model.evidence_snippet.trim() || grounded.has(model.rule)) continue;
      const source = sample.files.get(model.evidence_path);
      const offset = source?.indexOf(model.evidence_snippet) ?? -1;
      if (source === undefined || offset < 0) continue;
      const start = 1 + countNewlines(source.slice(0, offset));
      const end = start + countNewlines(model.evidence_snippet.replace(/\r?\n$/, ''));
      grounded.set(model.rule, {
        rule: model.rule,
        evidencePath: model.evidence_path,
        evidenceSnippet: model.evidence_snippet,
        evidenceStartLine: start,
        evidenceEndLine: end,
        evidenceSha: sample.sha,
        confidence: model.confidence,
      });
    }
    const candidates = await this.store.saveScan(scope, scanOrder, [...grounded.values()]);
    return { kind: 'ok', candidates } as const;
  }
}

function countNewlines(text: string): number {
  return (text.match(/\n/g) ?? []).length;
}
