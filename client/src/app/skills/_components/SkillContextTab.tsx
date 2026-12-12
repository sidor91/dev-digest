"use client";

import { useTranslations } from "next-intl";
import { ErrorState, Skeleton } from "@devdigest/ui";
import type { ContextAttachment } from "@devdigest/shared";
import {
  ContextAttachmentsPanel,
  serializeProjectContext,
  useAttachmentsDraft,
  type AttachmentsSaveMutation,
} from "@/components/project-context";
import { useSaveSkillContext, useSkillContext } from "@/lib/hooks/project-context";
import { useActiveRepo } from "@/lib/repo-context";
import styles from "./skills.module.css";

/** Skill editor tab: the repository documents this skill passes to every agent that uses it. */
export function SkillContextTab({ skillId }: { skillId: string }) {
  const t = useTranslations("skills.context");
  const saved = useSkillContext(skillId);
  const save = useSaveSkillContext(skillId);

  return (
    <section className={`${styles.content} ${styles.contextTab}`} aria-label={t("title")}>
      <div>
        <h3 className={styles.contextTitle}>{t("title")}</h3>
        <p className={styles.hint}>{t("hint")}</p>
      </div>
      {saved.isPending && (
        <div role="status" aria-label={t("loading")}>
          <Skeleton height={160} />
        </div>
      )}
      {saved.isError && (
        <ErrorState
          title={t("loadError")}
          body={saved.error.message}
          onRetry={() => void saved.refetch()}
        />
      )}
      {saved.data && <SkillContextEditor saved={saved.data.attachments} save={save} />}
    </section>
  );
}

/** Owns the draft, so leaving the tab or picking another skill drops unsaved edits. */
function SkillContextEditor({
  saved,
  save,
}: {
  saved: ContextAttachment[];
  save: AttachmentsSaveMutation;
}) {
  const t = useTranslations("skills.context");
  const draft = useAttachmentsDraft(saved, save);
  const { repoId } = useActiveRepo();
  const block = serializeProjectContext(
    draft.attachments.filter(({ repo_id }) => repo_id === repoId).map(({ path }) => path),
  );

  return (
    <>
      <ContextAttachmentsPanel draft={draft} />
      <section className={styles.serializes} aria-label={t("serializesAs")}>
        <h4>{t("serializesAs")}</h4>
        {block ? (
          <>
            <p className={styles.hint}>{t("serializesHint")}</p>
            <pre className="mono">{block}</pre>
          </>
        ) : (
          <p className={styles.hint}>{t("serializesEmpty")}</p>
        )}
      </section>
    </>
  );
}
