import { z } from 'zod';

/**
 * Project context: repository Markdown documents that users attach by hand to
 * an agent or a skill. Attachments store only `(repo_id, path)`; the text is
 * read at run time. Run-time records live in `trace.ts` (`ProjectContextTrace`).
 */

/** Type badge: the innermost specs/docs/insights folder, or insights for INSIGHTS.md. */
export const ProjectContextDocType = z.enum(['specs', 'docs', 'insights']);
export type ProjectContextDocType = z.infer<typeof ProjectContextDocType>;

/** One discovered document of a repository's local copy. */
export const ProjectContextDocument = z.object({
  /** Repository-relative path with `/` separators. */
  path: z.string(),
  /** File name, the last path segment. */
  name: z.string(),
  /** Containing folder; empty for the repository root. */
  folder: z.string(),
  type: ProjectContextDocType.nullable(),
  bytes: z.number().int().nonnegative(),
  /** Null when the file cannot be read as text or is over the size limit. */
  tokens: z.number().int().nonnegative().nullable(),
  /** Number of agents that use the document (directly or through an enabled skill). */
  used_by: z.number().int().nonnegative(),
});
export type ProjectContextDocument = z.infer<typeof ProjectContextDocument>;

const ListSettings = {
  /** The active patterns joined by one space. */
  pattern: z.string(),
  /** Per-run token limit for the combined documents. */
  limit_tokens: z.number().int().positive(),
};

/** Document list of one repository (`GET /repos/:id/context`, refresh). */
export const ProjectContextList = z.discriminatedUnion('status', [
  z.object({ status: z.literal('not_cloned'), ...ListSettings }),
  z.object({
    status: z.literal('ready'),
    ...ListSettings,
    /** ISO timestamp of the scan that produced the list. */
    scanned_at: z.string(),
    files: z.number().int().nonnegative(),
    tokens_total: z.number().int().nonnegative(),
    documents: z.array(ProjectContextDocument),
  }),
]);
export type ProjectContextList = z.infer<typeof ProjectContextList>;

/** One document for preview; `content` is null when it cannot be shown. */
export const ProjectContextFile = z.object({
  path: z.string(),
  content: z.string().nullable(),
  tokens: z.number().int().nonnegative().nullable(),
});
export type ProjectContextFile = z.infer<typeof ProjectContextFile>;

export const MAX_CONTEXT_ATTACHMENTS = 500;
export const MAX_CONTEXT_PATH_LENGTH = 1024;

/** Repository-relative document path as stored in an attachment. */
export const ContextAttachmentPath = z
  .string()
  .min(1)
  .max(MAX_CONTEXT_PATH_LENGTH)
  .refine((path) => !path.includes('\0'), { message: 'Path must not contain a NUL character' });

export const ContextAttachment = z.object({
  repo_id: z.string().uuid(),
  path: ContextAttachmentPath,
});
export type ContextAttachment = z.infer<typeof ContextAttachment>;

/** Ordered attachments of an agent or a skill across all repositories; order is the stored order. */
export const ContextAttachments = z.object({
  attachments: z.array(ContextAttachment).max(MAX_CONTEXT_ATTACHMENTS),
});
export type ContextAttachments = z.infer<typeof ContextAttachments>;

/** A document an agent receives through one of its enabled skills. */
export const InheritedContextAttachment = ContextAttachment.extend({
  skill_id: z.string().uuid(),
  skill_name: z.string(),
});
export type InheritedContextAttachment = z.infer<typeof InheritedContextAttachment>;

/** Agent read: its own attachments plus those inherited from enabled skills, in link order. */
export const AgentContextAttachments = ContextAttachments.extend({
  inherited: z.array(InheritedContextAttachment),
});
export type AgentContextAttachments = z.infer<typeof AgentContextAttachments>;
