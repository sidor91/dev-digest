/* Pure rules of the Context tabs: which rows show, in which order, and what
   counts toward the totals. The attachment list always holds every repository;
   the tabs only edit the entries of the active one. */
import type {
  ContextAttachment,
  InheritedContextAttachment,
  ProjectContextDocument,
} from "@devdigest/shared";
import type { DocumentRowDocument } from "../DocumentRow";

export interface AttachedRow {
  document: DocumentRowDocument;
  /** Index of the attachment in the full list (all repositories). */
  index: number;
  /** True when the path is no longer among the repository's documents. */
  missing: boolean;
}

/** A document an agent receives through one of its enabled skills. */
export interface InheritedRow {
  document: DocumentRowDocument;
  /** The first skill, in link order, that attaches the document. */
  skillName: string;
  missing: boolean;
}

export interface PanelRows {
  /** Attachments of the active repository in stored order. */
  attached: AttachedRow[];
  /**
   * Documents of the active repository inherited from skills and not attached
   * directly, each once, in link order. Empty for a skill.
   */
  inherited: InheritedRow[];
  /** Documents of the active repository that are neither attached nor inherited, in list order. */
  unattached: DocumentRowDocument[];
}

/** A row for an attached path the current scan no longer lists. */
function missingDocument(path: string): DocumentRowDocument {
  const slash = path.lastIndexOf("/");
  return {
    path,
    name: path.slice(slash + 1),
    folder: slash < 0 ? "" : path.slice(0, slash),
    type: null,
    tokens: null,
  };
}

/**
 * Splits the active repository's documents into rows. A direct attachment wins
 * over an inherited one for the same path, and a document inherited from
 * several skills shows once, under the first skill.
 */
export function buildRows(
  attachments: readonly ContextAttachment[],
  documents: readonly ProjectContextDocument[],
  repoId: string,
  inheritedAttachments: readonly InheritedContextAttachment[] = [],
): PanelRows {
  const byPath = new Map(documents.map((document) => [document.path, document]));
  const attached: AttachedRow[] = [];
  attachments.forEach((attachment, index) => {
    if (attachment.repo_id !== repoId) return;
    const document = byPath.get(attachment.path);
    attached.push({
      document: document ?? missingDocument(attachment.path),
      index,
      missing: !document,
    });
  });
  const shown = new Set(attached.map(({ document }) => document.path));
  const inherited: InheritedRow[] = [];
  for (const { repo_id, path, skill_name } of inheritedAttachments) {
    if (repo_id !== repoId || shown.has(path)) continue;
    shown.add(path);
    const document = byPath.get(path);
    inherited.push({
      document: document ?? missingDocument(path),
      skillName: skill_name,
      missing: !document,
    });
  }
  return { attached, inherited, unattached: documents.filter(({ path }) => !shown.has(path)) };
}

/**
 * Token total of the documents a run would get from the active repository:
 * attached and inherited rows, each document once. Missing documents and
 * unknown counts add 0.
 */
export function attachedTokens(rows: Pick<PanelRows, "attached" | "inherited">): number {
  return [...rows.attached, ...rows.inherited].reduce(
    (sum, row) => sum + (row.missing ? 0 : (row.document.tokens ?? 0)),
    0,
  );
}

/** Attachments in repositories other than the active one that the workspace still knows. */
export function countInOtherRepos(
  attachments: readonly ContextAttachment[],
  repoId: string,
  knownRepoIds: ReadonlySet<string>,
): number {
  return attachments.filter(({ repo_id }) => repo_id !== repoId && knownRepoIds.has(repo_id))
    .length;
}

/** Moves one attachment to another position of the full list; other entries keep their order. */
export function moveAttachment(
  attachments: readonly ContextAttachment[],
  from: number,
  to: number,
): ContextAttachment[] {
  const next = attachments.slice();
  const [item] = next.splice(from, 1);
  if (!item || from === to || to < 0 || to >= attachments.length) return attachments.slice();
  next.splice(to, 0, item);
  return next;
}

export function sameAttachments(
  left: readonly ContextAttachment[],
  right: readonly ContextAttachment[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) => entry.repo_id === right[index]?.repo_id && entry.path === right[index].path,
    )
  );
}
