import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { RepositoryProjectContext } from "./_components/ProjectContextPage";

export default async function ProjectContextRoute({
  params,
}: {
  params: Promise<{ repoId: string }>;
}) {
  const { repoId } = await params;
  const t = await getTranslations("context.page");
  return (
    <AppShell
      compactOnMobile
      crumb={[{ label: t("crumbWorkspace") }, { label: t("crumbContext") }]}
    >
      <RepositoryProjectContext key={repoId} repoId={repoId} />
    </AppShell>
  );
}
