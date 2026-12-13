import { checkCase, type CaseIssue } from '../domain/case-rules.js';
import type { DiffParser, EvalCaseContent, EvalCaseStore, RunConfig } from './ports.js';
import type { CaseUnderTrial, TrialResult } from './runs.js';

/** The agent's current configuration, as a run would copy it (AC-23); undefined when the agent is not in the workspace. */
export interface AgentConfigSource {
  current(workspaceId: string, agentId: string): Promise<RunConfig | undefined>;
}

/** One case-trial outside any run: `EvalRunService.runOnce`. */
export interface CaseTrialRunner {
  runOnce(config: RunConfig, subject: CaseUnderTrial): Promise<TrialResult>;
}

export type TrialOutcome =
  | { kind: 'done'; result: TrialResult }
  | { kind: 'not_found' }
  | { kind: 'invalid'; issues: CaseIssue[] };

export interface EvalTrialDeps {
  configs: AgentConfigSource;
  cases: Pick<EvalCaseStore, 'find'>;
  runner: CaseTrialRunner;
  parseDiff: DiffParser;
}

/**
 * Trial runs (AC-20, AC-21): the editor's content or a saved case, run once
 * with the agent's current configuration. Nothing is stored in runs,
 * history, trends or comparison. Every call is scoped to the workspace; an
 * agent or case of another workspace is `not_found`.
 */
export class EvalTrialService {
  constructor(private readonly deps: EvalTrialDeps) {}

  /** AC-20: the editor content, checked by the case rules as a save is; the agent is checked first. */
  async tryContent(workspaceId: string, agentId: string, content: EvalCaseContent): Promise<TrialOutcome> {
    const config = await this.deps.configs.current(workspaceId, agentId);
    if (!config) return { kind: 'not_found' };
    const issues = checkCase(content, this.deps.parseDiff(content.input_diff));
    if (issues.length > 0) return { kind: 'invalid', issues };
    return { kind: 'done', result: await this.deps.runner.runOnce(config, { ...content, id: null }) };
  }

  /** AC-21: a saved case with the current configuration of its agent. */
  async trySaved(workspaceId: string, caseId: string): Promise<TrialOutcome> {
    const saved = await this.deps.cases.find(workspaceId, caseId);
    if (!saved) return { kind: 'not_found' };
    const config = await this.deps.configs.current(workspaceId, saved.agent_id);
    if (!config) return { kind: 'not_found' };
    return { kind: 'done', result: await this.deps.runner.runOnce(config, saved) };
  }
}
