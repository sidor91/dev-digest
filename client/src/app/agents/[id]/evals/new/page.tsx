/* New eval case route (EP AC-10); `?finding=<id>` pre-fills the editor from that finding (AC-2). */
"use client";

import React from "react";
import { useParams, useSearchParams } from "next/navigation";
import { AppShell } from "../../../../../components/app-shell";
import { NewCaseView, useCaseCrumb } from "../_components/CaseEditor";

export default function NewEvalCasePage() {
  const { id } = useParams<{ id: string }>();
  const findingId = useSearchParams().get("finding");
  const crumb = useCaseCrumb(id, "crumbNewCase");
  return (
    <AppShell crumb={crumb}>
      <NewCaseView agentId={id} findingId={findingId} />
    </AppShell>
  );
}
