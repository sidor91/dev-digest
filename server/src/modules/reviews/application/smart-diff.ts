import { classifyFile, SMART_DIFF_ROLES } from '../domain/smart-diff/index.js';

type Snapshot = { files: { path: string; additions: number; deletions: number }[]; findings: { file: string; startLine: number }[] };
export function createSmartDiff(read: (workspaceId: string, prId: string) => Promise<Snapshot | undefined>) {
  return async (workspaceId: string, prId: string) => {
    const snapshot = await read(workspaceId, prId);
    if (!snapshot) return undefined;
    return {
      groups: SMART_DIFF_ROLES.map(role => ({ role, files: snapshot.files.filter(f => classifyFile(f.path) === role).map(f => ({ ...f, finding_lines: [...new Set(snapshot.findings.filter(x => x.file === f.path).map(x => x.startLine))].sort((a, b) => a - b) })) })),
      split_suggestion: { too_big: false, total_lines: snapshot.files.reduce((sum, f) => sum + f.additions + f.deletions, 0), proposed_splits: [] },
    };
  };
}
