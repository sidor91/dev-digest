/* Route: /evals, the Eval Dashboard (EP AC-59). Thin route entry: the view lives in
   _components/EvalOverview. */
"use client";

import { useTranslations } from "next-intl";
import { AppShell } from "../../components/app-shell";
import { EvalOverview } from "./_components/EvalOverview";

export default function EvalDashboardPage() {
  const t = useTranslations("eval.page");
  return (
    <AppShell crumb={[{ label: t("crumbSkillsLab") }, { label: t("crumbEvalDashboard") }]}>
      <EvalOverview />
    </AppShell>
  );
}
