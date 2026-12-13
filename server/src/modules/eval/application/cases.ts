import { checkCase, type CaseIssue } from '../domain/case-rules.js';
import type {
  CaseWriteResult,
  DiffParser,
  EvalAgentReader,
  EvalCaseContent,
  EvalCaseStore,
  StoredEvalCase,
} from './ports.js';

export type SaveCaseResult = CaseWriteResult | { kind: 'invalid'; issues: CaseIssue[] };

export interface EvalCaseDeps {
  store: EvalCaseStore;
  agents: EvalAgentReader;
  parseDiff: DiffParser;
}

/**
 * Eval case management (AC-10..AC-15, AC-18, AC-19). Every call is scoped to
 * the workspace; an agent or case of another workspace is `not_found`.
 */
export class EvalCaseService {
  constructor(private readonly deps: EvalCaseDeps) {}

  /** Undefined when the agent is not in the workspace. */
  async list(workspaceId: string, agentId: string): Promise<StoredEvalCase[] | undefined> {
    if (!(await this.deps.agents.exists(workspaceId, agentId))) return undefined;
    return this.deps.store.list(workspaceId, agentId);
  }

  get(workspaceId: string, caseId: string): Promise<StoredEvalCase | undefined> {
    return this.deps.store.find(workspaceId, caseId);
  }

  async create(workspaceId: string, agentId: string, content: EvalCaseContent): Promise<SaveCaseResult> {
    if (!(await this.deps.agents.exists(workspaceId, agentId))) return { kind: 'not_found' };
    const issues = this.check(content);
    if (issues.length > 0) return { kind: 'invalid', issues };
    return this.deps.store.insert(workspaceId, agentId, content);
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

  private check(content: EvalCaseContent): CaseIssue[] {
    return checkCase(content, this.deps.parseDiff(content.input_diff));
  }
}
