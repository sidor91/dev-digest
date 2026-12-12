/** Where a run's attached document came from. */
export type ProjectContextOrigin = 'agent' | { skill_id: string; skill_name: string };

/** One stored attachment of an agent or a skill. */
export interface StoredContextAttachment {
  repo_id: string;
  path: string;
}

/** An enabled skill's attachments, in the order of the agent's skill links. */
export interface SkillContextAttachments {
  skill_id: string;
  skill_name: string;
  attachments: StoredContextAttachment[];
}

/** One document of a run's launch snapshot, already limited to the PR's repository. */
export interface RunContextAttachment {
  path: string;
  origin: ProjectContextOrigin;
}

/** The commit tree a document was read from. */
export type ProjectDocumentVersion = 'head' | 'working_copy';

/** The result of reading one attached document. */
export type ProjectDocumentRead =
  | {
    status: 'read';
    version: ProjectDocumentVersion;
    text: string;
    /** A count the document cannot go below, known without tokenizing. */
    minTokens: number;
    /**
     * Raw token count of `text` when it is at most `max`, or null when it is
     * larger. Counting stops once `max` is passed, so a document that cannot
     * fit costs about `max` tokens of work, not its full length.
     */
    countTokens: (max: number) => number | null;
  }
  | { status: 'missing' | 'unreadable'; version: ProjectDocumentVersion | null };

export type ProjectContextStatus = 'read' | 'missing' | 'unreadable' | 'over_limit';

/** One document's outcome in a run, in the combined order. */
export interface ProjectContextRecord {
  path: string;
  origin: ProjectContextOrigin;
  status: ProjectContextStatus;
  version: ProjectDocumentVersion | null;
  /** Raw token count of the document text; null when it was not read or counted. */
  tokens: number | null;
}

export interface ProjectContextSelection {
  records: ProjectContextRecord[];
  /** Documents to send, in the combined order. */
  included: { path: string; text: string }[];
  /** Sum of the included documents' raw token counts. */
  totalTokens: number;
}

/**
 * The launch snapshot of an agent's documents: direct attachments in their
 * order, then each enabled skill's attachments in link order. A repeated
 * document keeps only its first position. Attachments of any repository other
 * than the PR's are dropped before de-duplication, so they never take a slot.
 */
export function combineAttachments(
  input: { direct: StoredContextAttachment[]; skills: SkillContextAttachments[] },
  prRepoId: string,
): RunContextAttachment[] {
  const sources: { origin: ProjectContextOrigin; attachments: StoredContextAttachment[] }[] = [
    { origin: 'agent', attachments: input.direct },
    ...input.skills.map(({ skill_id, skill_name, attachments }) => ({
      origin: { skill_id, skill_name },
      attachments,
    })),
  ];
  // Repository IDs are UUIDs; stores and lists compare them without case.
  const prRepo = prRepoId.toLowerCase();
  const seen = new Set<string>();
  const combined: RunContextAttachment[] = [];
  for (const { origin, attachments } of sources) {
    for (const { repo_id, path } of attachments) {
      if (repo_id.toLowerCase() !== prRepo || seen.has(path)) continue;
      seen.add(path);
      combined.push({ path, origin });
    }
  }
  return combined;
}

/**
 * Walk the documents in the combined order and include each read document
 * whose raw token count still fits the per-run limit. A document that would
 * raise the total above the limit is `over_limit`; later, smaller documents
 * can still fit. A path without a read result counts as `missing`.
 * A document is counted only up to the remaining budget: one that does not
 * fit is `over_limit` and its `tokens` stay null. When even its token lower
 * bound exceeds the remaining budget, it is not counted at all.
 */
export function selectWithinLimit(
  attachments: RunContextAttachment[],
  reads: ReadonlyMap<string, ProjectDocumentRead>,
  limitTokens: number,
): ProjectContextSelection {
  const records: ProjectContextRecord[] = [];
  const included: { path: string; text: string }[] = [];
  let totalTokens = 0;
  for (const { path, origin } of attachments) {
    const read = reads.get(path) ?? { status: 'missing', version: null };
    if (read.status !== 'read') {
      records.push({ path, origin, status: read.status, version: read.version, tokens: null });
      continue;
    }
    // When even the lower bound does not fit, skip without counting: counting
    // a large untrusted document can block the process for seconds.
    if (read.minTokens > limitTokens - totalTokens) {
      records.push({ path, origin, status: 'over_limit', version: read.version, tokens: null });
      continue;
    }
    // Counting stops past the remaining budget, so a large document that
    // cannot fit is never counted in full.
    const tokens = read.countTokens(limitTokens - totalTokens);
    if (tokens === null) {
      records.push({ path, origin, status: 'over_limit', version: read.version, tokens: null });
      continue;
    }
    records.push({ path, origin, status: 'read', version: read.version, tokens });
    totalTokens += tokens;
    included.push({ path, text: read.text });
  }
  return { records, included, totalTokens };
}
