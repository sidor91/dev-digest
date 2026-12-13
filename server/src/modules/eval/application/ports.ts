import type { CaseExpectation, ParsedDiff } from '../domain/case-rules.js';

/** The editable content of an eval case: what a save sends (`EvalCaseInput` without its source). */
export interface EvalCaseContent {
  name: string;
  input_diff: string;
  pr_title: string;
  pr_description: string;
  expectations: CaseExpectation[];
  expect_no_findings: boolean;
  notes: string | null;
}

/** A saved eval case. */
export interface StoredEvalCase extends EvalCaseContent {
  id: string;
  agent_id: string;
  source_finding_id: string | null;
  source_pr_id: string | null;
  created_at: Date;
  updated_at: Date;
}

/** `not_found`: the agent (insert) or the case (update) is not in the workspace. */
export type CaseWriteResult =
  | { kind: 'saved'; case: StoredEvalCase }
  | { kind: 'name_taken' }
  | { kind: 'not_found' };

/** Workspace-scoped storage of eval cases. Names are unique per agent without letter case (AC-15). */
export interface EvalCaseStore {
  /** The agent's cases, oldest first. */
  list(workspaceId: string, agentId: string): Promise<StoredEvalCase[]>;
  find(workspaceId: string, caseId: string): Promise<StoredEvalCase | undefined>;
  insert(workspaceId: string, agentId: string, content: EvalCaseContent): Promise<CaseWriteResult>;
  update(workspaceId: string, caseId: string, content: EvalCaseContent): Promise<CaseWriteResult>;
  /** False when no such case is in the workspace. */
  remove(workspaceId: string, caseId: string): Promise<boolean>;
}

/** Reads the agents module: whether an agent exists in a workspace. */
export interface EvalAgentReader {
  exists(workspaceId: string, agentId: string): Promise<boolean>;
}

/** Parses a raw unified diff; never throws. */
export type DiffParser = (raw: string) => ParsedDiff;
