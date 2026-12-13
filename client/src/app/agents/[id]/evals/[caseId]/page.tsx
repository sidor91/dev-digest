/* Saved eval case route (EP AC-18). */
"use client";

import React from "react";
import { useParams } from "next/navigation";
import { AppShell } from "../../../../../components/app-shell";
import { EditCaseView, useCaseCrumb } from "../_components/CaseEditor";

export default function EvalCasePage() {
  const { id, caseId } = useParams<{ id: string; caseId: string }>();
  const crumb = useCaseCrumb(id, "crumbEvalCase");
  return (
    <AppShell crumb={crumb}>
      <EditCaseView agentId={id} caseId={caseId} />
    </AppShell>
  );
}
