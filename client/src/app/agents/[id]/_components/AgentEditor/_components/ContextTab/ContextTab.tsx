"use client";

import { useTranslations } from "next-intl";
import { ErrorState, Skeleton } from "@devdigest/ui";
import type { AgentContextAttachments } from "@devdigest/shared";
import { ContextAttachmentsPanel, useAttachmentsDraft } from "@/components/project-context";
import { useAgentContext, useSaveAgentContext } from "@/lib/hooks/project-context";
import styles from "./context-tab.module.css";

/** Agent editor tab: the repository documents this agent sends with each review. */
export function ContextTab({ agentId }: { agentId: string }) {
  const t = useTranslations("agents.context");
  const saved = useAgentContext(agentId);

  return (
    <section className={styles.tab} aria-label={t("title")}>
      <div className={styles.heading}>
        <h2>{t("title")}</h2>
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
      {saved.data && <AgentContextEditor agentId={agentId} saved={saved.data} />}
    </section>
  );
}

/** Owns the draft, so leaving the tab or opening another agent drops unsaved edits. */
function AgentContextEditor({
  agentId,
  saved,
}: {
  agentId: string;
  saved: AgentContextAttachments;
}) {
  const t = useTranslations("agents.context");
  const draft = useAttachmentsDraft(saved.attachments, useSaveAgentContext(agentId));
  return (
    <ContextAttachmentsPanel
      draft={draft}
      inherited={saved.inherited}
      markDirect
      footer={t("footer")}
    />
  );
}
