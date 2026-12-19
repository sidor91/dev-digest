"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { ErrorState } from "@devdigest/ui";
import { evalFailureCode, useEvalCase, useEvalCases } from "../../../../../../lib/hooks/evals";
import { CaseEditor } from "./CaseEditor";
import { EditorSkeleton } from "./NewCaseView";

/** A saved case (AC-18): its stored content in the editor, with its result in the latest stored
    run. */
export function EditCaseView({ agentId, caseId }: { agentId: string; caseId: string }) {
  const t = useTranslations("eval.caseEditor");
  const { data: saved, error, refetch } = useEvalCase(caseId);
  const { data: cases } = useEvalCases(agentId);
  const storedResult = cases?.find((item) => item.id === caseId)?.latest_result;

  if (error) {
    const reason = evalFailureCode(error) === "not_found" ? "not_found" : "unknown";
    return (
      <ErrorState
        title={t("loadError.caseTitle")}
        body={t(`loadError.${reason}`)}
        onRetry={() => void refetch()}
      />
    );
  }
  if (!saved) return <EditorSkeleton />;
  return (
    <CaseEditor
      key={saved.id}
      agentId={saved.agent_id}
      caseId={saved.id}
      initial={saved}
      storedResult={storedResult}
    />
  );
}
