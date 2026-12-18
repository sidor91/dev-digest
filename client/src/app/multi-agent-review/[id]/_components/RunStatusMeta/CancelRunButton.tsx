/* "Cancel" for one agent run, shown only while the run is queued or running (AC-69). */
"use client";

import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { MultiRunColumn } from "@devdigest/shared";
import { isActiveRunStatus } from "@/lib/run-status";

export interface CancelRunButtonProps {
  column: Pick<MultiRunColumn, "status" | "agent_name">;
  onCancel: () => void;
}

export function CancelRunButton({ column, onCancel }: CancelRunButtonProps) {
  const t = useTranslations("runs.column");
  if (!isActiveRunStatus(column.status)) return null;

  return (
    <Button
      type="button"
      kind="secondary"
      size="sm"
      aria-label={t("cancelAgent", { agent: column.agent_name })}
      onClick={onCancel}
    >
      {t("cancel")}
    </Button>
  );
}
