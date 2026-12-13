import type { DraftFinding, PullDiff } from '../domain/case-draft.js';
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

/** The finding and pull request a case was made from (AC-5). */
export interface CaseSource {
  finding_id: string;
  pr_id: string;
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
  /** Stores the case with its source finding and pull request, or with none. */
  insert(
    workspaceId: string,
    agentId: string,
    content: EvalCaseContent,
    source: CaseSource | null,
  ): Promise<CaseWriteResult>;
  /** The workspace's cases made from the finding, oldest first (AC-9). */
  listFromFinding(workspaceId: string, findingId: string): Promise<{ id: string; name: string }[]>;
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

/** A finding of the workspace, with its pull request and the agent of its review. */
export interface SourceFinding extends DraftFinding {
  id: string;
  pr_id: string;
  /** The review's agent; null when the review has none. It may name a deleted agent (no FK). */
  agent_id: string | null;
}

/** A pull request's title, description and current diff. */
export interface SourcePull {
  title: string;
  description: string;
  diff: PullDiff;
}

/** Reads the reviews and pulls data a case draft is made from (spec, Case from a finding). */
export interface EvalFindingSource {
  /** Undefined when the finding is not in the workspace or the id is not a finding id. */
  find(workspaceId: string, findingId: string): Promise<SourceFinding | undefined>;
  /** Undefined when the pull request is not in the workspace. Never throws for a diff that cannot be loaded. */
  pull(workspaceId: string, prId: string): Promise<SourcePull | undefined>;
}
