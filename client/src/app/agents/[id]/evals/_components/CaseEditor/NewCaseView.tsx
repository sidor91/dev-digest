"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { ErrorState, Skeleton } from "@devdigest/ui";
import { evalFailureCode, useEvalCaseDraft } from "../../../../../../lib/hooks/evals";
import { CaseEditor } from "./CaseEditor";
import type { CaseContent } from "./helpers";
import { s } from "./styles";

const EMPTY_CASE: CaseContent = {
  name: "",
  input_diff: "",
  pr_title: "",
  pr_description: "",
  expectations: [],
  expect_no_findings: false,
  notes: null,
  source_finding_id: null,
};

/** The reasons a draft can be refused with that the page names; others read as `unknown`. */
const DRAFT_FAILURES = ["finding_undecided", "agent_missing", "not_found"] as const;

/** A new case (AC-10): an empty editor, or with `findingId` one pre-filled from that finding
    (AC-2, AC-3, AC-6, AC-8, AC-9). Nothing is saved until Save (AC-4). */
export function NewCaseView({ agentId, findingId }: { agentId: string; findingId: string | null }) {
  if (!findingId) return <CaseEditor agentId={agentId} initial={EMPTY_CASE} />;
  return <DraftCaseEditor findingId={findingId} />;
}

function DraftCaseEditor({ findingId }: { findingId: string }) {
  const t = useTranslations("eval.caseEditor");
  const { data: draft, error, refetch } = useEvalCaseDraft(findingId);

  if (error) {
    const code = evalFailureCode(error);
    const reason = DRAFT_FAILURES.find((known) => known === code) ?? "unknown";
    return (
      <ErrorState
        title={t("loadError.draftTitle")}
        body={t(`loadError.${reason}`)}
        onRetry={() => void refetch()}
      />
    );
  }
  if (!draft) return <EditorSkeleton />;
  return (
    <CaseEditor
      key={findingId}
      agentId={draft.agent_id}
      initial={draft.case}
      draftWarnings={draft.warnings}
      existingCases={draft.existing_cases}
    />
  );
}

export function EditorSkeleton() {
  const t = useTranslations("eval.caseEditor");
  return (
    <div style={s.page} aria-busy="true" aria-label={t("loading")}>
      <Skeleton height={24} width={240} />
      <Skeleton height={320} />
    </div>
  );
}
