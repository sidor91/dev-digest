/* Route: /multi-agent-review/[id], the results page of one multi-run (spec
   SPEC-2026-12-17-multi-agent-review, AC-46). Thin route entry: it reads the multi-run id from the
   URL; the view lives in ./_components/ResultsPage. */
"use client";

import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { AppShell } from "@/components/app-shell";
import { PageContainer } from "@/components/page-shell";
import { useMultiRun } from "@/lib/hooks/multi-run";
import { ResultsPage } from "./_components/ResultsPage/ResultsPage";

export default function MultiAgentResultsPage() {
  const t = useTranslations("runs.results");
  const { id } = useParams<{ id: string }>();
  const { data: run } = useMultiRun(id);
  const crumb = [
    { label: t("crumb"), href: "/multi-agent-review" },
    ...(run ? [{ label: `#${run.pr_number}` }] : []),
  ];

  return (
    <AppShell crumb={crumb}>
      <PageContainer>
        <ResultsPage id={id} />
      </PageContainer>
    </AppShell>
  );
}
