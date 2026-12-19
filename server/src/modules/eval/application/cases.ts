import { checkCase, type CaseIssue } from '../domain/case-rules.js';
import type { CaseRunResult } from '../domain/history.js';
import type {
  CaseSource,
  CaseWriteResult,
  DiffParser,
  EvalAgentReader,
  EvalCaseContent,
  EvalCaseStore,
  EvalFindingSource,
  StoredEvalCase,
} from './ports.js';

export type SaveCaseResult = CaseWriteResult | { kind: 'invalid'; issues: CaseIssue[] };

/** A saved case with its result in the agent's latest finished run (AC-57). */
export type ListedEvalCase = StoredEvalCase & { latest_result: CaseRunResult };

/** Each case's result in the agent's latest finished run (AC-57). */
export interface CaseResultReader {
  caseResults(workspaceId: string, agentId: string, caseIds: readonly string[]): Promise<Map<string, CaseRunResult>>;
}

export interface EvalCaseDeps {
  store: EvalCaseStore;
  results: CaseResultReader;
  agents: EvalAgentReader;
  findings: Pick<EvalFindingSource, 'find'>;
  parseDiff: DiffParser;
}

/**
 * Eval case management (AC-10..AC-15, AC-18, AC-19). Every call is scoped to
 * the workspace; an agent or case of another workspace is `not_found`.
 */
export class EvalCaseService {
  constructor(private readonly deps: EvalCaseDeps) {}

  /** The agent's cases with their latest results (AC-57); undefined when the agent is not in the workspace. */
  async list(workspaceId: string, agentId: string): Promise<ListedEvalCase[] | undefined> {
    if (!(await this.deps.agents.exists(workspaceId, agentId))) return undefined;
    const stored = await this.deps.store.list(workspaceId, agentId);
    const results = await this.deps.results.caseResults(workspaceId, agentId, stored.map((item) => item.id));
    return stored.map((item) => ({ ...item, latest_result: results.get(item.id) ?? 'not_run' }));
  }

  get(workspaceId: string, caseId: string): Promise<StoredEvalCase | undefined> {
    return this.deps.store.find(workspaceId, caseId);
  }

  /**
   * AC-5: a case saved from a draft keeps references to its source finding
   * and the finding's pull request. A source the workspace cannot see, such
   * as a finding deleted since the draft or one of another workspace, is not
   * referenced, and the case is still saved.
   */
  async create(
    workspaceId: string,
    agentId: string,
    content: EvalCaseContent,
    sourceFindingId: string | null = null,
  ): Promise<SaveCaseResult> {
    if (!(await this.deps.agents.exists(workspaceId, agentId))) return { kind: 'not_found' };
    const issues = this.check(content);
    if (issues.length > 0) return { kind: 'invalid', issues };
    return this.deps.store.insert(workspaceId, agentId, content, await this.source(workspaceId, sourceFindingId));
  }

  async update(workspaceId: string, caseId: string, content: EvalCaseContent): Promise<SaveCaseResult> {
    // A case of another workspace answers not_found before its body is judged.
    if (!(await this.deps.store.find(workspaceId, caseId))) return { kind: 'not_found' };
    const issues = this.check(content);
    if (issues.length > 0) return { kind: 'invalid', issues };
    return this.deps.store.update(workspaceId, caseId, content);
  }

  /** AC-19: removes the case; run results that used it keep their copy. False when it is not in the workspace. */
  remove(workspaceId: string, caseId: string): Promise<boolean> {
    return this.deps.store.remove(workspaceId, caseId);
  }

  private async source(workspaceId: string, findingId: string | null): Promise<CaseSource | null> {
    if (findingId === null) return null;
    const finding = await this.deps.findings.find(workspaceId, findingId);
    return finding ? { finding_id: finding.id, pr_id: finding.pr_id } : null;
  }

  private check(content: EvalCaseContent): CaseIssue[] {
    return checkCase(content, this.deps.parseDiff(content.input_diff));
  }
}
