import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { ConfigureRun } from "./_components/ConfigureRun";

/* Route: /multi-agent-review (Configure run). Thin entry: the shell with its breadcrumb and the
   Configure run screen, which owns its data and state. */
export default async function MultiAgentReviewPage() {
  const t = await getTranslations("runs.page");
  return (
    <AppShell crumb={[{ label: t("crumb") }, { label: t("configure.crumb") }]}>
      <ConfigureRun />
    </AppShell>
  );
}
