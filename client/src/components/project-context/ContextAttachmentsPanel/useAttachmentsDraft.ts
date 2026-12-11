"use client";

import { useState } from "react";
import type { ContextAttachment } from "@devdigest/shared";
import { sameAttachments } from "./helpers";

/** The save mutation a Context tab passes in; a TanStack `useMutation` result fits. */
export interface AttachmentsSaveMutation {
  mutate: (attachments: ContextAttachment[], options?: { onSuccess?: () => void }) => void;
  reset: () => void;
  isPending: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
}

/** Staged attachments of one agent or skill and the actions on them. */
export interface AttachmentsDraft {
  /** The draft when there is one, else the saved list; always every repository. */
  attachments: readonly ContextAttachment[];
  changed: boolean;
  saving: boolean;
  /** The last save succeeded and nothing was edited since. */
  saved: boolean;
  /** Message of the last failed save, until the next edit. */
  error: string | null;
  edit: (next: ContextAttachment[]) => void;
  discard: () => void;
  submit: () => void;
}

/**
 * Keeps edits to an attachment list local until Save, like the agent Skills
 * tab. A refetch of the saved list never overwrites a draft, a failed save
 * keeps it, and unmounting the tab drops it.
 */
export function useAttachmentsDraft(
  saved: readonly ContextAttachment[],
  save: AttachmentsSaveMutation,
): AttachmentsDraft {
  const [draft, setDraft] = useState<ContextAttachment[]>();
  const attachments = draft ?? saved;
  const changed = !sameAttachments(attachments, saved);

  return {
    attachments,
    changed,
    saving: save.isPending,
    saved: save.isSuccess && !changed,
    error: save.isError ? (save.error?.message ?? null) : null,
    edit(next) {
      if (save.isPending) return;
      if (save.isError || save.isSuccess) save.reset();
      setDraft(sameAttachments(next, saved) ? undefined : next);
    },
    discard() {
      if (save.isPending) return;
      save.reset();
      setDraft(undefined);
    },
    submit() {
      if (!changed || save.isPending) return;
      save.mutate(
        attachments.map(({ repo_id, path }) => ({ repo_id, path })),
        {
          onSuccess: () => setDraft(undefined),
        },
      );
    },
  };
}
