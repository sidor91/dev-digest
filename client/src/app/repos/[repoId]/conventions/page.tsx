import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { RepositoryConventions } from "./_components/ConventionsPanel";

export default async function ConventionsPage({ params }: { params: Promise<{ repoId: string }> }) {
  const { repoId } = await params;
  const t = await getTranslations("conventions.page");
  return (
    <AppShell compactOnMobile crumb={[{ label: t("crumbLab") }, { label: t("crumbConventions") }]}>
      <RepositoryConventions key={repoId} repoId={repoId} />
    </AppShell>
  );
}
