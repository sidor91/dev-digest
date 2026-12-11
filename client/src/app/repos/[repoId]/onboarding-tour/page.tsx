import { OnboardingTourPage } from "./_components/OnboardingTourPage";

/** Thin route: the client entry owns the shell, the breadcrumb, and the data. */
export default async function OnboardingTourRoute({
  params,
}: {
  params: Promise<{ repoId: string }>;
}) {
  const { repoId } = await params;
  return <OnboardingTourPage key={repoId} repoId={repoId} />;
}
