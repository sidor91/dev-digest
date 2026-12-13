import {
  draftCaseName,
  draftExpectation,
  draftFileDiff,
  expectationKindFor,
  lineWarnings,
  type DraftWarning,
} from '../domain/case-draft.js';
import type { DiffParser, EvalAgentReader, EvalCaseContent, EvalCaseStore, EvalFindingSource } from './ports.js';

/** Editor content pre-filled from a finding; nothing is saved (EP `EvalCaseDraft`). */
export interface CaseDraft {
  agent_id: string;
  case: EvalCaseContent & { source_finding_id: string };
  warnings: DraftWarning[];
  existing_cases: { id: string; name: string }[];
}

export type DraftResult =
  | { kind: 'draft'; draft: CaseDraft }
  | { kind: 'not_found' }
  | { kind: 'agent_missing' }
  | { kind: 'finding_undecided' };

export interface EvalCaseDraftDeps {
  findings: EvalFindingSource;
  agents: EvalAgentReader;
  store: Pick<EvalCaseStore, 'list' | 'listFromFinding'>;
  parseDiff: DiffParser;
}

/**
 * A case draft from a finding (AC-2, AC-3, AC-6..AC-9). Reads only; writes
 * nothing (AC-2). The decision is read now, so a finding accepted and later
 * dismissed gives a `must_not_flag` row (spec, Edge cases).
 *
 * A deleted agent is reported before an undecided finding: deciding the
 * finding would not make a draft possible.
 */
export class EvalCaseDraftService {
  constructor(private readonly deps: EvalCaseDraftDeps) {}

  async draft(workspaceId: string, findingId: string): Promise<DraftResult> {
    const { findings, agents, store, parseDiff } = this.deps;
    const finding = await findings.find(workspaceId, findingId);
    if (!finding) return { kind: 'not_found' };
    const agentId = finding.agent_id;
    if (agentId === null || !(await agents.exists(workspaceId, agentId))) return { kind: 'agent_missing' };
    const kind = expectationKindFor(finding);
    if (kind === null) return { kind: 'finding_undecided' };
    const pull = await findings.pull(workspaceId, finding.pr_id);
    if (!pull) return { kind: 'not_found' };

    const expectation = draftExpectation(finding, kind);
    const { diff, warning } = draftFileDiff(pull.diff, finding.file);
    const [agentCases, existing] = await Promise.all([
      store.list(workspaceId, agentId),
      store.listFromFinding(workspaceId, finding.id),
    ]);
    return {
      kind: 'draft',
      draft: {
        agent_id: agentId,
        case: {
          name: draftCaseName(finding.title, agentCases.map(({ name }) => name)),
          input_diff: diff,
          pr_title: pull.title,
          pr_description: pull.description,
          expectations: [expectation],
          expect_no_findings: false,
          notes: null,
          source_finding_id: finding.id,
        },
        warnings: warning ? [warning] : lineWarnings(expectation, parseDiff(diff)),
        existing_cases: existing,
      },
    };
  }
}
